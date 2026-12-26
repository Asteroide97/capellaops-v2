import { getRecaptchaToken } from "../lib/recaptcha";
import { useMemo, useRef, useState } from "react";
import { VerificationTime, useVerificationTime } from "../components/VerificationTime";
import { entryFlow } from "../lib/verification";
import { Link, useLocation, useNavigate } from "react-router-dom";

import {
  completePasswordReset,
  startPasswordReset,
  verifyPasswordReset,
} from "../api/client";
import EmployeeSignup from "../components/EmployeeSignup";
import { useAuth } from "../auth/AuthContext";


const RESET_START_MESSAGE = "Si los datos coinciden, enviaremos un código de verificación.";


function buildInitialResetForm(email = "") {
  return {
    email,
    phoneDigits: "",
    code: "",
    newPassword: "",
    confirmPassword: "",
  };
}


function getResetErrorMessage(step, error) {
  if (step === 1) {
    return "No pudimos continuar en este momento. Revisa los datos e intenta nuevamente.";
  }

  if (step === 2) {
    return "No pudimos verificar el código. Revisa los datos y usa el último correo o solicita un código nuevo.";
  }

  if (error?.status === 400) {
    return "No se pudo actualizar la contraseña. Solicita un código nuevo e inténtalo otra vez.";
  }

  return "No se pudo actualizar la contraseña en este momento. Intenta nuevamente.";
}


export default function LoginPage() {
  const entry = entryFlow(useLocation().hash);
  const [loginSuccess, setLoginSuccess] = useState("");

  // Reusing an open login tab can change only the hash. Reset private form
  // state on each flow change, keeping the password reset confirmation.
  return (
    <AccessForm key={entry} entry={entry} loginSuccess={loginSuccess} setLoginSuccess={setLoginSuccess} />
  );
}

function AccessForm({ entry, loginSuccess, setLoginSuccess }) {
  const navigate = useNavigate();
  const { login } = useAuth();
  const [view, setView] = useState(entry);
  const clock = useVerificationTime();
  const resetLock = useRef(false);
  const [form, setForm] = useState({
    email: "",
    password: "",
    empresa_id: "",
  });
  const [resetForm, setResetForm] = useState(buildInitialResetForm());
  const [resetStep, setResetStep] = useState(entry === "reset" ? 2 : 1);
  const [resetToken, setResetToken] = useState("");
  const [companies, setCompanies] = useState([]);
  const [loginError, setLoginError] = useState("");
  const [resetError, setResetError] = useState("");
  const [resetNotice, setResetNotice] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);

  const resetSteps = useMemo(
    () => [
      { id: 1, label: "Datos" },
      { id: 2, label: "Código" },
      { id: 3, label: "Nueva contraseña" },
    ],
    [],
  );

  async function handleSubmit(event) {
    event.preventDefault();
    setLoginLoading(true);
    setLoginError("");
    setLoginSuccess("");

    try {
      await login({
        email: form.email.trim(),
        password: form.password,
        empresa_id: form.empresa_id.trim() || null,
      });
      navigate("/");
    } catch (submitError) {
      if (submitError.detail?.code === "select_company" && Array.isArray(submitError.detail.companies)) {
        setCompanies(submitError.detail.companies);
        setForm(current => ({ ...current, empresa_id: "" }));
      } else {
        setLoginError(submitError.message);
      }
    } finally {
      setLoginLoading(false);
    }
  }

  function openResetFlow() {
    setCompanies([]);
    setForm(current => ({ ...current, password: "", empresa_id: "" }));
    setView("reset");
    setResetStep(1);
    setResetToken("");
    setResetError("");
    setResetNotice("");
    setLoginError("");
    setLoginSuccess("");
    setResetForm((current) => ({
      ...buildInitialResetForm(form.email.trim() || current.email),
      phoneDigits: current.phoneDigits,
    }));
  }

  function returnToLogin(message = "") {
    if (entry !== "login") navigate("/login", { replace: true });
    clock.clear();
    setView("login");
    setResetStep(1);
    setResetToken("");
    setResetError("");
    setResetNotice("");
    setResetLoading(false);
    setForm((current) => ({
      ...current,
      email: resetForm.email.trim() || current.email,
      password: "",
    }));
    setLoginSuccess(message);
  }

  async function handleResetSubmit(event, resend = false) {
    event.preventDefault();
    if (resetLock.current || (resend && clock.cooldown > 0)) return;
    resetLock.current = true;
    setResetLoading(true);
    setResetError("");

    try {
      if (resetStep === 1 || resend) {
        const cleanPhone = resetForm.phoneDigits.trim();
        const recaptcha = await getRecaptchaToken("password_reset");
        const response = await startPasswordReset({
          email: resetForm.email.trim(),
          recaptcha_token: recaptcha,
          phone: cleanPhone,
        });
        setResetToken("");
        setResetForm((current) => ({
          ...current,
          phoneDigits: cleanPhone,
          code: "",
        }));
        clock.start(response);
        setResetNotice(response.message || RESET_START_MESSAGE);
        setResetStep(2);
        return;
      }

      if (resetStep === 2) {
        const response = await verifyPasswordReset({
          email: resetForm.email.trim(),
          phone: resetForm.phoneDigits,
          code: resetForm.code.trim(),
        });
        clock.clear();
        setResetToken(response.reset_token);
        setResetNotice("Código validado. Ahora captura tu nueva contraseña.");
        setResetStep(3);
        return;
      }

      if (resetForm.newPassword.length < 8) {
        setResetError("La nueva contraseña debe tener al menos 8 caracteres.");
        return;
      }

      if (resetForm.newPassword !== resetForm.confirmPassword) {
        setResetError("La confirmacion de la contraseña no coincide.");
        return;
      }

      await completePasswordReset({
        reset_token: resetToken,
        new_password: resetForm.newPassword,
      });
      setResetForm(buildInitialResetForm(resetForm.email.trim()));
      returnToLogin("Contraseña actualizada. Ya puedes iniciar sesión.");
    } catch (submitError) {
      setResetError(getResetErrorMessage(resetStep, submitError));
    } finally {
      resetLock.current = false;
      setResetLoading(false);
    }
  }

  function updateResetField(field, value) {
    setResetForm((current) => ({
      ...current,
      [field]: value,
    }));
  }

  function renderStepIndicator() {
    return (
      <div className="auth-step-list" aria-label="Pasos para recuperar la contraseña">
        {resetSteps.map((step) => {
          const statusClass =
            step.id === resetStep ? "is-active" : step.id < resetStep ? "is-complete" : "";
          return (
            <span key={step.id} className={`auth-step-chip ${statusClass}`.trim()}>
              {step.id}. {step.label}
            </span>
          );
        })}
      </div>
    );
  }

  return (
    <div className="auth-shell">
      <section className="auth-hero">
        <p className="eyebrow">Capella Ops V2</p>
        <h1>Controla tu operación en un solo lugar</h1>
        <p>Accede a tus módulos de operación, ventas, inventario y proyectos desde una sola plataforma.</p>
      </section>

      {view === "employee" ? (
        <EmployeeSignup resume={entry === "employee"} onBack={() => returnToLogin()} />
      ) : view === "login" ? (
        <form className="auth-card" onSubmit={handleSubmit}>
          <div className="auth-card-header">
            <div>
              <h2>Iniciar sesión</h2>
              <p>Ingresa con tu correo y contraseña.</p>
            </div>
          </div>

          {loginSuccess ? <p className="form-success auth-success-banner">{loginSuccess}</p> : null}

          <label>
            Correo
            <input
              autoComplete="email"
              disabled={loginLoading} onChange={event => { setCompanies([]); setForm({ ...form, email: event.target.value, empresa_id: "" }); }}
              required
              type="email"
              value={form.email}
            />
          </label>

          <label>
            Contraseña
            <input
              autoComplete="current-password"
              minLength={8}
              disabled={loginLoading} onChange={event => { setCompanies([]); setForm({ ...form, password: event.target.value, empresa_id: "" }); }}
              required
              type="password"
              value={form.password}
            />
          </label>

            {companies.length > 0 && (
              <label>
                Selecciona la empresa
                <select required value={form.empresa_id} disabled={loginLoading}
                  onChange={event => setForm({ ...form, empresa_id: event.target.value })}>
                  <option value="">Elige una empresa</option>
                  {companies.map(item => <option value={item.id} key={item.id}>{item.name} · {item.slug}</option>)}
                </select>
              </label>
            )}

          <div className="auth-inline-actions">
            <button className="link-button auth-inline-link" onClick={openResetFlow} type="button">
              Olvidé mi contraseña
            </button>
          </div>

          {loginError ? <p className="form-error">{loginError}</p> : null}

          <button className="primary-button" disabled={loginLoading} type="submit">
            {loginLoading ? "Ingresando..." : "Entrar"}
          </button>

          <div className="auth-link">
            <button type="button" className="link-button" onClick={() => setView("employee")}>
              Aceptar invitación y crear mi cuenta
            </button>
          </div>
          <p className="auth-link">
            ¿Administras un negocio? <Link to="/registro">Crear empresa</Link>
          </p>
        </form>
      ) : (
        <form className="auth-card" onSubmit={handleResetSubmit}>
          <div className="auth-card-header">
            <div>
              <h2>Recuperar contraseña</h2>
              <p>Te ayudaremos a verificar tu identidad por correo y definir una nueva contraseña.</p>
            </div>
            {renderStepIndicator()}
          </div>

          <div className="security-note">
            <strong>Privacidad</strong>
            <span>Por seguridad, este flujo no confirma si el correo o el teléfono pertenecen a una cuenta.</span>
          </div>

          {resetStep === 1 || (resetStep === 2 && clock.expires === null) ? (
            <div className="auth-form-section">
              <div className="auth-form-section-header">
                <h3>{resetStep === 2 ? "Continuar con el código recibido" : "Datos de acceso"}</h3>
                <p>Escribe tu correo. Si antes verificaste tu cuenta por celular, agrega también el número registrado.</p>
              </div>

              <label>
                Correo
                <input
                  autoComplete="email"
                  onChange={(event) => updateResetField("email", event.target.value)}
                  required
                  type="email"
                  value={resetForm.email}
                />
              </label>

              <details open={Boolean(resetForm.phoneDigits) || undefined}>
                <summary>¿Verificaste tu cuenta con el celular?</summary>
                <label>Teléfono registrado con prefijo de país
                  <input autoComplete="tel" inputMode="tel" type="tel" maxLength={32}
                    onChange={event => updateResetField("phoneDigits", event.target.value)}
                    value={resetForm.phoneDigits} placeholder="+52 000 000 0000" />
                  <span className="field-hint">Solo para la primera recuperación de una cuenta anterior. El código llegará por correo.</span>
                </label>
              </details>
            </div>
          ) : null}

          {resetStep === 2 ? (
            <div className="auth-form-section">
              <div className="auth-form-section-header">
                <h3>Código de verificación</h3>
                <p>Escribe el código recibido en tu correo. Revisa también la carpeta de spam.</p>
              </div>

              {clock.expires !== null && <p>Correo de recuperación · {resetForm.email}</p>}
              <VerificationTime clock={clock} />
              <label>
                Código de seis dígitos
                <input
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  minLength={6}
                  inputMode="numeric"
                  maxLength={6}
                  onChange={(event) => updateResetField("code", event.target.value.replace(/\D/g, ""))}
                  placeholder="123456"
                  required
                  type="text"
                  value={resetForm.code}
                />
              </label>
            </div>
          ) : null}

          {resetStep === 3 ? (
            <div className="auth-form-section">
              <div className="auth-form-section-header">
                <h3>Nueva contraseña</h3>
                <p>Define una nueva contraseña para tu cuenta.</p>
              </div>

              <label>
                Nueva contraseña
                <input
                  autoComplete="new-password"
                  minLength={8}
                  onChange={(event) => updateResetField("newPassword", event.target.value)}
                  required
                  type="password"
                  value={resetForm.newPassword}
                />
              </label>

              <label>
                Confirmar nueva contraseña
                <input
                  autoComplete="new-password"
                  minLength={8}
                  onChange={(event) => updateResetField("confirmPassword", event.target.value)}
                  required
                  type="password"
                  value={resetForm.confirmPassword}
                />
              </label>
            </div>
          ) : null}

          {resetNotice ? <p className="form-success auth-success-banner">{resetNotice}</p> : null}
          {resetError ? <p className="form-error">{resetError}</p> : null}

          <div className="auth-inline-actions">
            <button className="ghost-button" disabled={resetLoading} onClick={() => returnToLogin()} type="button">
              Volver a iniciar sesión
            </button>

            {resetStep === 2 && clock.expires !== null && (
              <button type="button" className="ghost-button" disabled={resetLoading || clock.cooldown > 0}
                onClick={event => handleResetSubmit(event, true)}>
                {clock.cooldown > 0 ? `Reenviar código en ${clock.cooldown}s` : "Reenviar código"}
              </button>
            )}
            {resetStep > 1 ? (
              <button
                className="ghost-button"
                disabled={resetLoading}
                onClick={() => {
                  setResetStep(1);
                  clock.clear();
                  setResetForm(buildInitialResetForm(resetForm.email));
                  setResetError("");
                  setResetNotice("");
                  setResetToken("");
                }}
                type="button"
              >
                {resetStep === 2 && clock.expires !== null ? "Cambiar datos" : "Solicitar un nuevo código"}
              </button>
            ) : null}

            <button className="primary-button" disabled={resetLoading} type="submit">
              {resetLoading
                ? "Procesando..."
                : resetStep === 1
                  ? "Enviar código"
                  : resetStep === 2
                    ? "Verificar código"
                    : "Actualizar contraseña"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
