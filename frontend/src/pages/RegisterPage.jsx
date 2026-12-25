import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import commercial from "../commercial.json";
import { registrationPlans } from "../lib/registrationPlans";
import { useAuth } from "../auth/AuthContext";
import { getRecaptchaToken, hasRecaptchaSiteKey, isRecaptchaEnabled } from "../lib/recaptcha";


const STEP_EMPRESA = "empresa";
const STEP_ADMIN = "admin";
const STEP_PLAN = "plan";
const STEP_VERIFY = "verify";

const stepSequence = [STEP_EMPRESA, STEP_ADMIN, STEP_PLAN];
const stepMeta = {
  [STEP_EMPRESA]: {
    index: 1,
    title: "Datos de empresa",
    description: "Captura solo la información básica de tu operación para iniciar la prueba.",
  },
  [STEP_ADMIN]: {
    index: 2,
    title: "Administrador principal",
    description: "Define la cuenta que configurará la empresa y recibirá acceso completo.",
  },
  [STEP_PLAN]: {
    index: 3,
    title: "Plan inicial y verificación",
    description: "Elige un plan inicial y valida la solicitud antes de enviar el código SMS.",
  },
};

const heroSteps = [
  {
    key: STEP_EMPRESA,
    title: "Empresa",
    description: "Captura los datos básicos de tu operación.",
  },
  {
    key: STEP_ADMIN,
    title: "Administrador",
    description: "Crea el acceso principal de la empresa.",
  },
  {
    key: STEP_PLAN,
    title: "Verificación SMS",
    description: "Confirmamos tu teléfono antes de activar la prueba.",
  },
];

const planOptions = registrationPlans(commercial);

const countryOptions = [
  { value: "mx", label: "México (+52)", countryCode: "+52", placeholder: "8117777777" },
  { value: "us_ca", label: "Estados Unidos / Canadá (+1)", countryCode: "+1", placeholder: "2125550123" },
  { value: "es", label: "España (+34)", countryCode: "+34", placeholder: "600111222" },
  { value: "co", label: "Colombia (+57)", countryCode: "+57", placeholder: "3001234567" },
  { value: "ar", label: "Argentina (+54)", countryCode: "+54", placeholder: "91123456789" },
  { value: "cl", label: "Chile (+56)", countryCode: "+56", placeholder: "912345678" },
  { value: "pe", label: "Perú (+51)", countryCode: "+51", placeholder: "912345678" },
  { value: "br", label: "Brasil (+55)", countryCode: "+55", placeholder: "11987654321" },
  { value: "other", label: "Otro", countryCode: "", placeholder: "5512345678" },
];

const companyValidationFields = ["empresa_nombre", "empresa_email_contacto"];
const adminValidationFields = ["nombre_completo", "email", "country_code", "phone_number", "password", "confirm_password"];
const planValidationFields = ["plan_code"];
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;


function normalizeCountryCodeInput(value) {
  const digits = value.replace(/\D/g, "");
  return digits ? `+${digits}` : "";
}


function cleanPhoneNumber(value) {
  return value.replace(/\D/g, "");
}


function normalizeOptionalText(value) {
  const trimmed = String(value || "").trim();
  return trimmed || null;
}


function normalizeRequiredText(value) {
  return String(value || "").trim();
}


function isValidEmail(value) {
  return emailPattern.test(String(value || "").trim());
}


function translateRegisterError(message) {
  const source = String(message || "").trim();
  const normalized = source.toLowerCase();

  if (!source) {
    return "No se pudo completar el registro.";
  }
  if (normalized.includes("value is not a valid email address")) {
    return "Revisa el correo. Debe tener formato nombre@dominio.com.";
  }
  if (normalized.includes("ya existe un usuario con ese correo")) {
    return "Este correo ya está registrado. Inicia sesión o usa otro correo.";
  }
  if (normalized.includes("este telefono ya esta registrado") || normalized.includes("este teléfono ya está registrado")) {
    return "Este teléfono ya está registrado.";
  }
  if (normalized.includes("numero de telefono invalido") || normalized.includes("número de teléfono inválido")) {
    return "Revisa el teléfono. Debe incluir 10 dígitos o el formato válido de tu país.";
  }
  if (normalized.includes("no se pudo conectar con el backend")) {
    return "El servidor tardó demasiado en responder. Intenta nuevamente.";
  }
  if (normalized.includes("codigo incorrecto") || normalized.includes("código incorrecto")) {
    return "El código no es correcto. Revisa el SMS e intenta nuevamente.";
  }
  if (normalized.includes("el codigo expiro") || normalized.includes("el código expiró")) {
    return "El código venció. Solicita uno nuevo.";
  }
  if (normalized.includes("demasiados intentos")) {
    return "Demasiados intentos. Solicita un nuevo código.";
  }
  if (normalized.includes("recaptcha")) {
    return source;
  }

  return source;
}


export default function RegisterPage() {
  const [campaign] = useState(() => {
    if (navigator.doNotTrack === "1" || navigator.globalPrivacyControl) return undefined;
    return new URLSearchParams(window.location.hash.slice(1)).get("campaign")?.slice(0, 80);
  });
  const navigate = useNavigate();
  const { registerStart, registerVerify } = useAuth();
  const [currentStep, setCurrentStep] = useState(STEP_EMPRESA);
  const [countrySelection, setCountrySelection] = useState("mx");
  const [showOptionalCompanyDetails, setShowOptionalCompanyDetails] = useState(false);
  const [showPasswords, setShowPasswords] = useState(false);
  const [form, setForm] = useState({
    empresa_nombre: "",
    empresa_razon_social: "",
    empresa_rfc: "",
    empresa_giro: "",
    empresa_telefono: "",
    empresa_email_contacto: "",
    empresa_pais: "México",
    empresa_estado: "",
    empresa_ciudad: "",
    empresa_direccion: "",
    nombre_completo: "",
    email: "",
    country_code: "+52",
    phone_number: "",
    password: "",
    confirm_password: "",
    plan_code: "basico",
  });
  const [verification, setVerification] = useState({
    pending_id: "",
    masked_phone: "",
    code: "",
  });
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});
  const [loading, setLoading] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(null);
  const [secondsLeft, setSecondsLeft] = useState(0);

  const recaptchaEnabled = useMemo(() => isRecaptchaEnabled(), []);
  const recaptchaConfigured = useMemo(() => hasRecaptchaSiteKey(), []);
  const selectedCountryOption = useMemo(
    () => countryOptions.find((option) => option.value === countrySelection) ?? countryOptions[0],
    [countrySelection],
  );
  const activeHeroStep = currentStep === STEP_VERIFY ? STEP_PLAN : currentStep;
  const verificationPhonePreview = verification.masked_phone || `${normalizeCountryCodeInput(form.country_code)} ${cleanPhoneNumber(form.phone_number)}`.trim();
  const currentWizardMeta = stepMeta[currentStep === STEP_VERIFY ? STEP_PLAN : currentStep];
  const hasCompanyOptionalValues = Boolean(
    normalizeRequiredText(form.empresa_razon_social) ||
      normalizeRequiredText(form.empresa_rfc) ||
      normalizeRequiredText(form.empresa_telefono) ||
      normalizeRequiredText(form.empresa_email_contacto) ||
      normalizeRequiredText(form.empresa_direccion),
  );

  useEffect(() => {
    if (!cooldownUntil) {
      setSecondsLeft(0);
      return undefined;
    }

    const timer = window.setInterval(() => {
      const nextSeconds = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
      setSecondsLeft(nextSeconds);
      if (nextSeconds === 0) {
        window.clearInterval(timer);
      }
    }, 250);

    return () => window.clearInterval(timer);
  }, [cooldownUntil]);

  useEffect(() => {
    if (hasCompanyOptionalValues) {
      setShowOptionalCompanyDetails(true);
    }
  }, [hasCompanyOptionalValues]);

  function replaceFieldErrors(fields, nextErrors) {
    setFieldErrors((current) => {
      const next = { ...current };
      fields.forEach((field) => {
        delete next[field];
      });
      return { ...next, ...nextErrors };
    });
  }

  function clearFieldError(field) {
    setFieldErrors((current) => {
      if (!current[field] && !(field === "password" || field === "confirm_password")) {
        return current;
      }
      const next = { ...current };
      delete next[field];
      if (field === "password" || field === "confirm_password") {
        delete next.password;
        delete next.confirm_password;
      }
      return next;
    });
  }

  function updateForm(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
    clearFieldError(field);
  }

  function validateCompanyStep() {
    const nextErrors = {};
    const contactEmail = normalizeRequiredText(form.empresa_email_contacto);

    if (!normalizeRequiredText(form.empresa_nombre)) {
      nextErrors.empresa_nombre = "Escribe el nombre comercial o de la empresa.";
    }
    if (contactEmail && !isValidEmail(contactEmail)) {
      nextErrors.empresa_email_contacto = "Revisa el correo. Debe tener formato nombre@dominio.com.";
    }

    replaceFieldErrors(companyValidationFields, nextErrors);
    return Object.keys(nextErrors).length === 0;
  }

  function validateAdminStep() {
    const nextErrors = {};
    const adminEmail = normalizeRequiredText(form.email);
    const phoneDigits = cleanPhoneNumber(form.phone_number);
    const countryCode = normalizeCountryCodeInput(form.country_code);

    if (!normalizeRequiredText(form.nombre_completo)) {
      nextErrors.nombre_completo = "Escribe el nombre completo del administrador.";
    }
    if (!adminEmail) {
      nextErrors.email = "Escribe el correo del administrador.";
    } else if (!isValidEmail(adminEmail)) {
      nextErrors.email = "Revisa el correo. Debe tener formato nombre@dominio.com.";
    }
    if (!countryCode) {
      nextErrors.country_code = "Escribe un código de país válido.";
    }
    if (!phoneDigits) {
      nextErrors.phone_number = "Revisa el teléfono. Debe incluir 10 dígitos.";
    } else if (["mx", "us_ca"].includes(countrySelection) && phoneDigits.length !== 10) {
      nextErrors.phone_number = "Revisa el teléfono. Debe incluir 10 dígitos.";
    } else if (phoneDigits.length < 8) {
      nextErrors.phone_number = "Revisa el teléfono. Debe incluir un número válido.";
    }
    if (!form.password) {
      nextErrors.password = "Escribe una contraseña.";
    } else if (form.password.length < 8) {
      nextErrors.password = "La contraseña debe tener al menos 8 caracteres.";
    }
    if (!form.confirm_password) {
      nextErrors.confirm_password = "Confirma tu contraseña.";
    } else if (form.password !== form.confirm_password) {
      nextErrors.confirm_password = "Las contraseñas no coinciden.";
    }

    replaceFieldErrors(adminValidationFields, nextErrors);
    return Object.keys(nextErrors).length === 0;
  }

  function validatePlanStep() {
    const nextErrors = {};

    if (!form.plan_code) {
      nextErrors.plan_code = "Selecciona un plan inicial.";
    }

    replaceFieldErrors(planValidationFields, nextErrors);
    return Object.keys(nextErrors).length === 0;
  }

  function validateStep(stepKey) {
    if (stepKey === STEP_EMPRESA) {
      return validateCompanyStep();
    }
    if (stepKey === STEP_ADMIN) {
      return validateAdminStep();
    }
    if (stepKey === STEP_PLAN) {
      return validatePlanStep();
    }
    return true;
  }

  function buildRegisterPayload() {
    const countryCode = normalizeCountryCodeInput(form.country_code);
    const phoneNumber = cleanPhoneNumber(form.phone_number);

    if (!countryCode || !phoneNumber) {
      throw new Error("Revisa el teléfono. Debe incluir 10 dígitos o el formato válido de tu país.");
    }

    return {
      empresa_nombre: normalizeRequiredText(form.empresa_nombre),
      empresa_razon_social: normalizeOptionalText(form.empresa_razon_social),
      empresa_rfc: normalizeOptionalText(form.empresa_rfc)?.toUpperCase() ?? null,
      empresa_giro: normalizeOptionalText(form.empresa_giro),
      empresa_telefono: normalizeOptionalText(form.empresa_telefono),
      empresa_email_contacto: normalizeOptionalText(form.empresa_email_contacto),
      empresa_pais: normalizeOptionalText(form.empresa_pais),
      empresa_estado: normalizeOptionalText(form.empresa_estado),
      empresa_ciudad: normalizeOptionalText(form.empresa_ciudad),
      empresa_direccion: normalizeOptionalText(form.empresa_direccion),
      nombre_completo: normalizeRequiredText(form.nombre_completo),
      email: normalizeRequiredText(form.email),
      country_code: countryCode,
      phone_number: phoneNumber,
      password: form.password,
      plan_code: form.plan_code,
    };
  }

  async function submitRegisterStart() {
    setLoading(true);
    setError("");
    setMessage("");

    try {
      const payload = buildRegisterPayload();
      const recaptchaToken = await getRecaptchaToken("register_start");
      if (recaptchaEnabled && (typeof recaptchaToken !== "string" || recaptchaToken.length <= 20)) {
        throw new Error("No se pudo completar reCAPTCHA. Recarga la página e intenta nuevamente.");
      }

      const response = await registerStart({
        ...payload,
        recaptcha_token: recaptchaToken,
      });

      setVerification({
        pending_id: response.pending_id,
        masked_phone: response.masked_phone,
        code: "",
      });
      setCurrentStep(STEP_VERIFY);
      setMessage(response.message);
      setCooldownUntil(Date.now() + response.cooldown_seconds * 1000);
    } catch (submitError) {
      if (import.meta.env.DEV) {
        console.warn("[register] register_start_failed", submitError);
      }
      const nextMessage = submitError instanceof Error ? submitError.message : "";
      setError(translateRegisterError(nextMessage || "No se pudo enviar el código SMS."));
    } finally {
      setLoading(false);
    }
  }

  function handleStepNavigation(targetStep) {
    if (targetStep === currentStep) {
      return;
    }

    if (currentStep === STEP_VERIFY) {
      setCurrentStep(targetStep);
      setError("");
      return;
    }

    const currentIndex = stepSequence.indexOf(currentStep);
    const targetIndex = stepSequence.indexOf(targetStep);

    if (targetIndex <= currentIndex) {
      setCurrentStep(targetStep);
      setError("");
      return;
    }

    if (targetIndex === currentIndex + 1 && validateStep(currentStep)) {
      setCurrentStep(targetStep);
      setError("");
      setMessage("");
    }
  }

  function handleBack() {
    if (currentStep === STEP_ADMIN) {
      setCurrentStep(STEP_EMPRESA);
    } else if (currentStep === STEP_PLAN) {
      setCurrentStep(STEP_ADMIN);
    }
    setError("");
    setMessage("");
  }

  async function handleWizardSubmit(event) {
    event.preventDefault();
    setError("");
    setMessage("");

    if (currentStep === STEP_EMPRESA) {
      if (validateCompanyStep()) {
        setCurrentStep(STEP_ADMIN);
      }
      return;
    }

    if (currentStep === STEP_ADMIN) {
      if (validateAdminStep()) {
        setCurrentStep(STEP_PLAN);
      }
      return;
    }

    if (currentStep === STEP_PLAN) {
      if (!validatePlanStep()) {
        return;
      }
      await submitRegisterStart();
    }
  }

  async function handleVerify(event) {
    event.preventDefault();
    if (verification.code.trim().length !== 6) {
      setError("Ingresa el código de 6 dígitos.");
      return;
    }

    setLoading(true);
    setError("");
    setMessage("");

    try {
      await registerVerify({
        campaign,
        pending_id: verification.pending_id,
        code: verification.code,
      });
      const plan = commercial.plans.find(item => item.code === form.plan_code)?.code ?? null;
      window.dispatchEvent(new CustomEvent("capella:trial", { detail: { plan } }));
      navigate("/");
    } catch (submitError) {
      const nextMessage = submitError instanceof Error ? submitError.message : "";
      setError(translateRegisterError(nextMessage));
    } finally {
      setLoading(false);
    }
  }

  async function handleResendCode() {
    await submitRegisterStart();
  }

  function renderStepPills() {
    const currentIndex = currentStep === STEP_VERIFY ? stepSequence.length - 1 : stepSequence.indexOf(currentStep);

    return (
      <div className="register-stepper" aria-label="Flujo de registro">
        {stepSequence.map((stepKey, index) => {
          const isActive = currentStep === STEP_VERIFY ? stepKey === STEP_PLAN : stepKey === currentStep;
          const isComplete = currentStep === STEP_VERIFY ? index < stepSequence.length - 1 : index < currentIndex;
          return (
            <button
              key={stepKey}
              className={`register-step-pill${isActive ? " is-active" : ""}${isComplete ? " is-complete" : ""}`}
              onClick={() => handleStepNavigation(stepKey)}
              type="button"
            >
              {index + 1}. {heroSteps[index].title}
            </button>
          );
        })}
      </div>
    );
  }

  function renderCompanyStep() {
    return (
      <>
        <section className="register-section">
          <div className="auth-form-section-header">
            <h3>Datos de empresa</h3>
            <p>Empieza con lo esencial. Los datos fiscales o de contacto pueden quedar para después.</p>
          </div>

          <label>
            Nombre comercial / empresa
            <input
              onChange={(event) => updateForm("empresa_nombre", event.target.value)}
              required
              type="text"
              value={form.empresa_nombre}
            />
            {fieldErrors.empresa_nombre ? <span className="field-error">{fieldErrors.empresa_nombre}</span> : null}
          </label>

          <label>
            Giro / industria
            <input onChange={(event) => updateForm("empresa_giro", event.target.value)} type="text" value={form.empresa_giro} />
          </label>

          <div className="split-fields">
            <label>
              País
              <input onChange={(event) => updateForm("empresa_pais", event.target.value)} type="text" value={form.empresa_pais} />
            </label>

            <label>
              Estado
              <input onChange={(event) => updateForm("empresa_estado", event.target.value)} type="text" value={form.empresa_estado} />
            </label>

            <label>
              Ciudad
              <input onChange={(event) => updateForm("empresa_ciudad", event.target.value)} type="text" value={form.empresa_ciudad} />
            </label>
          </div>
        </section>

        <section className="register-optional-panel">
          <button
            aria-expanded={showOptionalCompanyDetails}
            className="ghost-button register-optional-toggle"
            onClick={() => setShowOptionalCompanyDetails((current) => !current)}
            type="button"
          >
            {showOptionalCompanyDetails ? "Ocultar" : "Mostrar"} datos fiscales y de contacto opcionales
          </button>

          {showOptionalCompanyDetails ? (
            <div className="register-optional-panel-body">
              <div className="split-fields">
                <label>
                  Razón social
                  <input
                    onChange={(event) => updateForm("empresa_razon_social", event.target.value)}
                    type="text"
                    value={form.empresa_razon_social}
                  />
                </label>

                <label>
                  RFC
                  <input
                    onChange={(event) => updateForm("empresa_rfc", event.target.value.toUpperCase())}
                    type="text"
                    value={form.empresa_rfc}
                  />
                </label>
              </div>

              <div className="split-fields">
                <label>
                  Teléfono de empresa
                  <input onChange={(event) => updateForm("empresa_telefono", event.target.value)} type="text" value={form.empresa_telefono} />
                </label>

                <label>
                  Email de contacto
                  <input
                    autoComplete="email"
                    onChange={(event) => updateForm("empresa_email_contacto", event.target.value)}
                    placeholder="opcional@empresa.com"
                    type="text"
                    value={form.empresa_email_contacto}
                  />
                  <div className="field-support">
                    {fieldErrors.empresa_email_contacto ? (
                      <span className="field-error">{fieldErrors.empresa_email_contacto}</span>
                    ) : (
                      <span className="field-hint">Si lo dejas vacío, usaremos el correo del administrador.</span>
                    )}
                  </div>
                </label>
              </div>

              <label>
                Dirección
                <textarea onChange={(event) => updateForm("empresa_direccion", event.target.value)} rows={3} value={form.empresa_direccion} />
              </label>
            </div>
          ) : (
            <p className="field-hint">Puedes completar esta información ahora o después.</p>
          )}
        </section>
      </>
    );
  }

  function renderAdminStep() {
    return (
      <section className="register-section">
        <div className="auth-form-section-header">
          <h3>Administrador principal</h3>
          <p>Esta persona tendrá acceso completo para configurar la empresa.</p>
        </div>

        <label>
          Nombre completo
          <input
            onChange={(event) => updateForm("nombre_completo", event.target.value)}
            required
            type="text"
            value={form.nombre_completo}
          />
          {fieldErrors.nombre_completo ? <span className="field-error">{fieldErrors.nombre_completo}</span> : null}
        </label>

        <label>
          Correo
          <input
            autoComplete="email"
            onChange={(event) => updateForm("email", event.target.value)}
            required
            type="text"
            value={form.email}
          />
          {fieldErrors.email ? <span className="field-error">{fieldErrors.email}</span> : null}
        </label>

        <div className="split-fields">
          <label>
            País / código de país
            <select
              onChange={(event) => {
                const nextValue = event.target.value;
                const nextOption = countryOptions.find((option) => option.value === nextValue) ?? countryOptions[0];
                setCountrySelection(nextValue);
                updateForm("country_code", nextOption.countryCode);
              }}
              value={countrySelection}
            >
              {countryOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          {countrySelection === "other" ? (
            <label>
              Código manual
              <input
                inputMode="tel"
                maxLength={6}
                onChange={(event) => updateForm("country_code", normalizeCountryCodeInput(event.target.value))}
                placeholder="+502"
                required
                type="text"
                value={form.country_code}
              />
              {fieldErrors.country_code ? <span className="field-error">{fieldErrors.country_code}</span> : null}
            </label>
          ) : null}
        </div>

        <label>
          Teléfono
          <input
            autoComplete="tel-national"
            inputMode="tel"
            maxLength={20}
            onChange={(event) => updateForm("phone_number", cleanPhoneNumber(event.target.value))}
            placeholder={selectedCountryOption.placeholder}
            required
            type="text"
            value={form.phone_number}
          />
          {fieldErrors.phone_number ? <span className="field-error">{fieldErrors.phone_number}</span> : null}
        </label>

        <div className="register-password-grid">
          <label className="register-password-field">
            Contraseña
            <div className="password-field">
              <input
                autoComplete="new-password"
                minLength={8}
                onChange={(event) => updateForm("password", event.target.value)}
                required
                type={showPasswords ? "text" : "password"}
                value={form.password}
              />
              <button className="password-toggle" onClick={() => setShowPasswords((current) => !current)} type="button">
                {showPasswords ? "Ocultar" : "Mostrar"}
              </button>
            </div>
            <div className="field-support">
              {fieldErrors.password ? (
                <span className="field-error">{fieldErrors.password}</span>
              ) : (
                <span className="field-hint">Mínimo 8 caracteres.</span>
              )}
            </div>
          </label>

          <label className="register-password-field">
            Confirmar contraseña
            <div className="password-field">
              <input
                autoComplete="new-password"
                minLength={8}
                onChange={(event) => updateForm("confirm_password", event.target.value)}
                required
                type={showPasswords ? "text" : "password"}
                value={form.confirm_password}
              />
              <button className="password-toggle" onClick={() => setShowPasswords((current) => !current)} type="button">
                {showPasswords ? "Ocultar" : "Mostrar"}
              </button>
            </div>
            <div className="field-support">
              {fieldErrors.confirm_password ? (
                <span className="field-error">{fieldErrors.confirm_password}</span>
              ) : (
                <span className="field-hint register-placeholder-hint">Confirma la misma contraseña.</span>
              )}
            </div>
          </label>
        </div>
      </section>
    );
  }

  function renderPlanStep() {
    return (
      <section className="register-section">
        <div className="auth-form-section-header">
          <h3>Plan inicial y verificación</h3>
          <p>La prueba de {commercial.trialDays} días comienza cuando verificas tu teléfono por SMS. El timbrado de CFDI no está incluido. Si deseas contratar, un asesor te ayudará a elegir el pago mensual o anual.</p>
        </div>

        <div className="register-plan-grid" role="group" aria-label="Plan inicial">
          {planOptions.map((plan) => {
            const selected = form.plan_code === plan.value;
            return (
              <button
                key={plan.value}
                aria-pressed={selected}
                className={`register-plan-card${selected ? " is-selected" : ""}`}
                onClick={() => updateForm("plan_code", plan.value)}
                type="button"
              >
                <strong>{plan.label}</strong>
                <span>{plan.note}</span>
                <span>{plan.capacity}</span>
                <span>{plan.price}</span>
                <span>{plan.annualPrice}</span>
              </button>
            );
          })}
        </div>
        <p>Precios en USD con IVA incluido. El total anual incluye un {commercial.annualDiscount} % de descuento sobre 12 meses y se redondea al centavo más cercano. El propietario cuenta como usuario.</p>
        {fieldErrors.plan_code ? <span className="field-error">{fieldErrors.plan_code}</span> : null}

        <div className="security-note">
          <strong>Protección automática</strong>
          <span>
            {!recaptchaEnabled
              ? "reCAPTCHA está desactivado temporalmente en el frontend para pruebas."
              : recaptchaConfigured
                ? "Validamos la solicitud antes de enviar el código SMS."
                : "reCAPTCHA no está configurado."}
          </span>
        </div>
      </section>
    );
  }

  function renderWizardActions() {
    return (
      <div className="register-form-actions">
        {currentStep !== STEP_EMPRESA ? (
          <button className="ghost-button" onClick={handleBack} type="button">
            Atrás
          </button>
        ) : (
          <span />
        )}

        {currentStep === STEP_PLAN ? (
          <button className="primary-button" disabled={loading} type="submit">
            {loading ? "Enviando código..." : "Enviar código por SMS"}
          </button>
        ) : (
          <button className="primary-button" type="submit">
            Continuar
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="auth-shell">
      <section className="auth-hero">
        <p className="eyebrow">Registro de empresa</p>
        <h1>Prueba Capella Ops gratis por {commercial.trialDays} días</h1>
        <p>
          Elige un plan según los almacenes, usuarios y funciones que necesita tu equipo.
        </p>
        <div className="security-note auth-hero-note">
          <strong>La empresa se crea hasta confirmar el código SMS.</strong>
          <span>En ese momento comienzan tus {commercial.trialDays} días de prueba.</span>
        </div>

        <div className="auth-hero-list">
          {heroSteps.map((item) => (
            <div
              key={item.key}
              className={`auth-hero-list-item${activeHeroStep === item.key ? " is-active" : ""}${stepSequence.indexOf(activeHeroStep) > stepSequence.indexOf(item.key) ? " is-complete" : ""}`}
            >
              <strong>{item.title}</strong>
              <span>{item.description}</span>
            </div>
          ))}
        </div>
      </section>

      {currentStep === STEP_VERIFY ? (
        <form className="auth-card" onSubmit={handleVerify}>
          <div className="auth-card-header">
            <div>
              <p className="eyebrow">Verificación SMS</p>
              <h2>Verifica tu teléfono</h2>
              <p>Enviamos un código SMS a {verificationPhonePreview}.</p>
            </div>
            {renderStepPills()}
          </div>

          <div className="register-verification-summary">
            <div className="register-summary-card">
              <span>Empresa</span>
              <strong>{form.empresa_nombre}</strong>
            </div>
            <div className="register-summary-card">
              <span>Administrador</span>
              <strong>{form.nombre_completo}</strong>
            </div>
            <div className="register-summary-card">
              <span>Teléfono</span>
              <strong>{verificationPhonePreview}</strong>
            </div>
          </div>

          <div className="security-note">
            <strong>Último paso</strong>
            <span>Al confirmar este código se creará la empresa con el plan {planOptions.find((plan) => plan.value === form.plan_code)?.label} y comenzará la prueba de {commercial.trialDays} días.</span>
          </div>

          <label>
            Código de verificación
            <input
              inputMode="numeric"
              maxLength={6}
              minLength={6}
              onChange={(event) =>
                setVerification((current) => ({
                  ...current,
                  code: event.target.value.replace(/\D/g, "").slice(0, 6),
                }))
              }
              pattern="[0-9]{6}"
              placeholder="123456"
              required
              type="text"
              value={verification.code}
            />
          </label>

          {error ? <p className="form-error">{error}</p> : null}
          {message ? <p className="form-success">{message}</p> : null}

          <div className="register-form-actions">
            <button
              className="ghost-button"
              disabled={loading || secondsLeft > 0}
              onClick={handleResendCode}
              type="button"
            >
              {secondsLeft > 0 ? `Reenviar código en ${secondsLeft}s` : "Reenviar código"}
            </button>

            <button className="primary-button" disabled={loading} type="submit">
              {loading ? "Verificando..." : "Verificar y crear empresa"}
            </button>
          </div>

          <button
            className="link-button"
            onClick={() => {
              setCurrentStep(STEP_ADMIN);
              setError("");
              setMessage("");
            }}
            type="button"
          >
            Cambiar teléfono
          </button>
        </form>
      ) : (
        <form className="auth-card register-card" onSubmit={handleWizardSubmit}>
          <div className="auth-card-header">
            <div>
              <p className="eyebrow">Paso {currentWizardMeta.index} de 3</p>
              <h2>{currentWizardMeta.title}</h2>
              <p>{currentWizardMeta.description}</p>
            </div>
            {renderStepPills()}
          </div>

          {currentStep === STEP_EMPRESA ? renderCompanyStep() : null}
          {currentStep === STEP_ADMIN ? renderAdminStep() : null}
          {currentStep === STEP_PLAN ? renderPlanStep() : null}

          {error ? <p className="form-error">{error}</p> : null}
          {message ? <p className="form-success">{message}</p> : null}

          {renderWizardActions()}

          <p className="auth-link">
            ¿Ya tienes usuario? <Link to="/login">Iniciar sesión</Link>
          </p>
        </form>
      )}
    </div>
  );
}
