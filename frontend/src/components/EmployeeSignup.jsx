import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { getRecaptchaToken, isRecaptchaEnabled } from "../lib/recaptcha";

export default function EmployeeSignup({ onBack }) {
  const { registerVerify } = useAuth();
  const navigate = useNavigate();
  const [pending, setPending] = useState(null);
  const [details, setDetails] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setError("");
    setBusy(true);
    try {
      if (pending) {
        if (fields.password !== fields.confirm) throw new Error("Las contraseñas no coinciden.");
        await registerVerify({
          password: fields.password,
          pending_id: pending.pending_id, invitation_token: pending.token, code: fields.code,
        });
        navigate("/", { replace: true });
        return;
      }
      setDetails({ email: fields.email, nombre: fields.nombre, invitation_token: fields.invitation_token });
      const recaptcha = await getRecaptchaToken("register_start");
      if (isRecaptchaEnabled() && (!recaptcha || recaptcha.length <= 20)) {
        throw new Error("No se pudo verificar reCAPTCHA. Inténtalo de nuevo.");
      }
      const token = fields.invitation_token.trim();
      const result = await apiRequest("/auth/employee/start", {
        method: "POST",
        body: {
          invitation_token: token, email: fields.email.trim(), nombre_completo: fields.nombre.trim(),
          recaptcha_token: recaptcha,
        },
      });
      setPending({ ...result, token });
    } catch (err) {
      setError(err.message || "No pudimos completar el registro. Inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="auth-card" onSubmit={submit} aria-busy={busy}>
      <h2>{pending ? "Confirma tu correo" : "Únete a tu empresa"}</h2>
      {pending ? (
        <div key="email" style={{ display: "grid", gap: "0.8rem" }}>
          <p>Enviamos un código a {pending.masked_email}. Al confirmar te unirás a {pending.company_name}.</p>
          <label>Código del correo
            <input name="code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required />
          </label>
          <label>Contraseña de al menos 8 caracteres
            <input name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={128} />
          </label>
          <label>Confirma tu contraseña
            <input name="confirm" type="password" autoComplete="new-password" required minLength={8} maxLength={128} />
          </label>
        </div>
      ) : (
        <div key="details" style={{ display: "grid", gap: "0.8rem" }}>
          <p>Usa el correo y el código de tu invitación. Si ya tienes cuenta, inicia sesión y acepta la invitación desde el panel.</p>
          <label>Código de invitación
            <input name="invitation_token" defaultValue={details.invitation_token || ""} required autoComplete="off" spellCheck={false} minLength={32} maxLength={64} />
          </label>
          <label>Correo invitado<input name="email" defaultValue={details.email || ""} type="email" autoComplete="email" required /></label>
          <label>Nombre completo<input name="nombre" defaultValue={details.nombre || ""} autoComplete="name" required minLength={2} maxLength={160} /></label>

        </div>
      )}
      {error && <p role="alert" className="field-error">{error}</p>}
      <button type="submit" disabled={busy} className="primary-button">
        {busy ? "Procesando…" : pending ? "Aceptar invitación y crear cuenta" : "Enviar código por correo"}
      </button>
      {pending && <button type="button" disabled={busy} className="link-button"
        onClick={() => { setPending(null); setError(""); }}>Corregir datos o solicitar otro código</button>}
      <button type="button" disabled={busy} className="ghost-button" onClick={onBack}>Volver al inicio de sesión</button>
    </form>
  );
}
