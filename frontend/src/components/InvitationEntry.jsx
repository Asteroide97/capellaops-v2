import { useState } from "react";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import "../pages/operations.css";

export default function InvitationEntry() {
  const { token, empresaId, user, switchCompany, impersonation } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [joined, setJoined] = useState(null);
  if (impersonation) return null;
  async function accept(event) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const code = form.elements.namedItem("invitation").value.trim();
    setBusy(true);
    setError("");
    try {
      const result = await apiRequest("/company/invitations/accept", {
        token, empresaId, method: "POST", body: { invitation_token: code },
      });
      form.reset();
      setJoined(result.empresa_id);
    } catch (err) {
      setError(err.message || "No se pudo confirmar la invitación.");
    } finally {
      setBusy(false);
    }
  }
  return <details className="ops-panel">
    <summary>Aceptar invitación</summary>
    {joined ? <div>
      <p role="status">Invitación aceptada. Tu cuenta quedó vinculada.</p>
      <button type="button" className="primary-button" onClick={() => switchCompany(joined)}>Entrar a la empresa</button>
    </div> :
      <form className="inventory-modal-form" onSubmit={accept}>
        <p>Usa el código privado que te entregó el administrador para {user?.email}. Solo acepta invitaciones de empresas que reconozcas.</p>
        <label>Código de invitación
          <input name="invitation" autoComplete="off" spellCheck={false} required maxLength={64} />
        </label>
        <button type="submit" className="primary-button" disabled={busy}>{busy ? "Validando…" : "Aceptar y vincular mi cuenta"}</button>
      </form>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
