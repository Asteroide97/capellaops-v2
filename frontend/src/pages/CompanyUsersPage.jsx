import { emptyFilters, matchesMember, restrictions, warehouseSummary } from "../lib/team";
import { notifyAccessChange } from "../auth/accessWatch";
import "./team.css";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  apiRequest,
  deactivateCompanyUser,
  inviteCompanyUser,
  listCompanyUsers,
  updateCompanyUser,
} from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { canManageTarget, roles, roleLabel as getRoleLabel, scopedRole } from "../lib/staffOperations";
import FeaturePlaceholder from "../components/FeaturePlaceholder";
import {
  ActionButton,
  DataCard,
  DataTable,
  EmptyState,
  Field,
  FormGrid,
  StatusBadge,
  safeDisplayText,
} from "./inventory/shared";

const defaultInviteForm = {
  full_name: "",
  email: "",
  role: "user", warehouse_ids: [],
};

function TeamDrawer({ open, title, subtitle, children, footer, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const node = ref.current;
    node.showModal();
    return () => node.close();
  }, [open]);
  if (!open) return null;
  return <dialog className="team-drawer" ref={ref} aria-label={title}
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="inventory-modal-shell">
      <div className="inventory-modal-header">
        <div><h3>{title}</h3><p className="table-note">{subtitle}</p></div>
        <ActionButton type="button" size="sm" onClick={onClose}>Cerrar</ActionButton>
      </div>
      <div className="inventory-modal-body">{children}</div>
      {footer && <div className="inventory-modal-footer">{footer}</div>}
    </div>
  </dialog>;
}

function WarehousePicker({ role, warehouses, ids, onChange }) {
  if (!scopedRole(role)) return <p className="table-note">{role === "admin" ?
    "Admin tiene acceso a la operación de todos los almacenes." : "Este rol no opera almacenes."}</p>;
  return <fieldset className="staff-grants">
    <legend>Almacenes autorizados · {ids.length} de {warehouses.length}</legend>
    {!warehouses.length && <p>No hay almacenes activos.</p>}
    {warehouses.map(w => <label key={w.id}>
      <input type="checkbox" checked={ids.includes(w.id)}
        onChange={e => onChange(e.target.checked ? [...ids, w.id] : ids.filter(id => id !== w.id))} />
      <span>{w.nombre} · {w.codigo}</span>
    </label>)}
    {!ids.length && <p role="status">Sin asignación, la persona no podrá consultar ni operar ningún almacén.</p>}
  </fieldset>;
}

const inviteMessages = {

  linked_existing_user: "El usuario existente fue vinculado a esta empresa.",
  already_member: "Este correo ya pertenece a esta empresa.",
};

function formatLimit(current, max) {
  if (max === null || max === undefined) {
    return `${current} / Ilimitado`;
  }
  return `${current} / ${max}`;
}

function formatPlanLabel(planCode) {
  const map = {
    basico: "Plan Básico",
    pro: "Plan Pro",
    total: "Plan Total",
  };
  return map[String(planCode ?? "").toLowerCase()] ?? "Plan";
}

function formatOptionalDateTime(value) {
  if (!value) {
    return "-";
  }

  return new Intl.DateTimeFormat("es-MX", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));
}

function getRoleTone(role) {
  const normalized = String(role ?? "").toLowerCase();
  if (normalized === "owner") {
    return "success";
  }
  if (normalized === "admin") {
    return "info";
  }
  if (normalized === "almacenista") {
    return "warning";
  }
  return "neutral";
}

function pastScope(role, ids, warehouses) {
  if (!scopedRole(role)) return warehouseSummary({ role }, warehouses);
  if (!Array.isArray(ids)) return "Sin registro de almacenes";
  return ids.map(id => warehouses.find(w => w.id === id)?.nombre || "Almacén no disponible").join(", ") || "Sin asignación";
}

function RoleSummary({ role }) {
  return <div className="team-role" aria-live="polite">
    <strong>{getRoleLabel(role)}</strong>
    <p>{roles.find(r => r.value === role)?.detail}</p>
    <small>{restrictions[role]}</small>
  </div>;
}

function CopyInvitation({ issued }) {
  const [message, setMessage] = useState("");
  async function copy(full) {
    const text = full ? `Te invito a ${issued.company}. En ${window.location.origin}/login elige «Aceptar invitación y crear mi cuenta» con ${issued.email}. Si ya tienes cuenta, entra y elige «Aceptar invitación». Código privado: ${issued.code}. Vence el ${formatOptionalDateTime(issued.expires_at)}.` : issued.code;
    try {
      await navigator.clipboard.writeText(text);
      setMessage(full ? "Invitación copiada" : "Código copiado");
    } catch {
      setMessage("Selecciona y copia el código manualmente.");
    }
  }
  return <div className="inventory-actions inventory-actions-wrap">
    <ActionButton type="button" onClick={() => copy(true)}>Copiar invitación</ActionButton>
    <ActionButton type="button" onClick={() => copy(false)}>Copiar código</ActionButton>
    <span role="status">{message}</span>
  </div>;
}

export default function CompanyUsersPage() {
  const { empresa, empresaId, limits, permissions, refreshSession, recheckAccess, token, user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [inviteForm, setInviteForm] = useState(defaultInviteForm);
  const [items, setItems] = useState([]);
  const [meta, setMeta] = useState({
    plan_code: empresa?.plan_code ?? "",
    limits,
  });
  const [issued, setIssued] = useState(null);
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [roleTarget, setRoleTarget] = useState(null);
  const [roleValue, setRoleValue] = useState("user");
  const [statusTarget, setStatusTarget] = useState(null);

  const canManage = permissions.includes("users.manage");
  const managesAdmins = permissions.includes("admins.manage");
  const [grants, setGrants] = useState([]);
  const warehouses = meta.warehouses ?? [];
  const availableRoles = roles.filter(row => meta.assignable_roles?.includes(row.value)
    && (row.value !== "admin" || managesAdmins));
  const validRole = code => availableRoles.some(row => row.value === code);
  const [tab, setTab] = useState("members");
  const [filters, setFilters] = useState(emptyFilters);
  const [step, setStep] = useState(1);
  const [history, setHistory] = useState(null);
  const historyRequest = useRef(0);
  const teamRequest = useRef(0);
  const [unavailable, setUnavailable] = useState(false);

  function discardTeam(err) {
    ++teamRequest.current;
    ++historyRequest.current;
    setUnavailable(true);
    setItems([]);
    setMeta({});
    setHistory(null);
    setIssued(null);
    setRoleTarget(null);
    setStatusTarget(null);
    setGrants([]);
    setInviteModalOpen(false);
    setInviteForm(defaultInviteForm);
    setSuccess("");
    setFilters(emptyFilters);
    if ([401, 403].includes(err?.status)) recheckAccess();
  }
  const filter = key => ({ value: filters[key], onChange: event =>
    setFilters({ ...filters, [key]: event.target.value }) });

  async function showHistory(item) {
    const seq = ++historyRequest.current;
    setHistory({ item });
    try {
      const entries = await apiRequest("/company/users/" + item.id + "/history", { token, empresaId });
      if (historyRequest.current === seq) setHistory({ item, entries });
    } catch (err) {
      if (historyRequest.current !== seq) return;
      if ([401, 403].includes(err.status)) discardTeam(err);
      else setHistory({ item, error: true });
    }
  }

  async function loadCompanyUsers() {
    const seq = ++teamRequest.current;
    let response;
    try {
      response = await listCompanyUsers({ token, empresaId });
    } catch (err) {
      if (teamRequest.current !== seq) return;
      discardTeam(err);
      throw err;
    }
    if (teamRequest.current !== seq) return;
    setUnavailable(false);
    setError("");
    setItems(response.items ?? []);
    setMeta({
      plan_code: response.plan_code, warehouses: response.warehouses, assignable_roles: response.assignable_roles,
      limits: response.limits,
    });
  }

  useEffect(() => {
    async function bootstrap() {
      if (!token || !empresaId || !canManage) {
        setLoading(false);
        return;
      }

      setLoading(true);
      setError("");
      try {
        await loadCompanyUsers();
      } catch (requestError) {
        setError(requestError.message || "No se pudieron cargar los usuarios de la empresa.");
      } finally {
        setLoading(false);
      }
    }

    bootstrap();
    return () => { ++teamRequest.current; ++historyRequest.current; };
  }, [token, empresaId, canManage]);

  const currentLimits = meta.limits ?? limits;
  const members = useMemo(() => items.filter((item) => item.kind === "member"), [items]);
  const pendingInvitations = useMemo(
    () => items.filter((item) => item.kind === "invitation"),
    [items],
  );
  const filtered = members.filter(item => matchesMember(item, filters));
  const used = currentLimits?.usuarios_actuales ?? 0;
  const max = currentLimits?.max_usuarios;
  const free = max == null ? null : Math.max(0, max - used);

  const isUserLimitReached =
    currentLimits?.max_usuarios !== null &&
    currentLimits?.max_usuarios !== undefined &&
    (currentLimits?.usuarios_actuales ?? 0) >= currentLimits.max_usuarios;

  async function manageInvitation(item, operation) {
    if (submitting) return;
    resetFeedback();
    setSubmitting(true);
    try {
      const response = await apiRequest("/company/invitations/" + item.id + "/" + operation,
        { token, empresaId, method: "POST" });
      if (operation === "code") {
        setIssued({ ...response, email: item.email, company: empresa.name });
      } else {
        setSuccess("Invitación cancelada. El código anterior ya no se puede usar.");
        await loadCompanyUsers();
      }
    } catch (err) {
      if ([401, 403].includes(err.status)) discardTeam(err);
      setError(err.message || "No se pudo actualizar la invitación.");
    } finally {
      setSubmitting(false);
    }
  }

  function resetFeedback() {
    setIssued(null);
    setError("");
    setSuccess("");
  }

  function openInviteModal() {
    resetFeedback();
    setInviteForm({ ...defaultInviteForm, role: validRole("user") ? "user" : availableRoles[0]?.value ?? "" });
    setStep(1);
    setInviteModalOpen(true);
  }

  function closeInviteModal() {
    if (submitting) {
      return;
    }

    setInviteModalOpen(false);
    setInviteForm(defaultInviteForm);
  }

  function openRoleModal(item) {
    resetFeedback();
    setRoleTarget(item);
    setRoleValue(item.role ?? "user");
    setGrants(warehouses.filter(w => item.warehouse_ids?.includes(w.id)).map(w => w.id));
  }

  function closeRoleModal() {
    if (submitting) {
      return;
    }

    setRoleTarget(null);
    setRoleValue("user");
  }

  function openStatusModal(item) {
    resetFeedback();
    setGrants([]);
    setStatusTarget(item);
  }

  function closeStatusModal() {
    if (submitting) {
      return;
    }

    setStatusTarget(null);
  }

  async function syncUsersState() {
    await loadCompanyUsers();
    await refreshSession();
  }

  async function handleInviteSubmit(event) {
    event.preventDefault();
    if (!inviteForm.email.trim() || submitting || isUserLimitReached || !validRole(inviteForm.role)) return;
    if (step < 3) {
      setStep(step + 1);
      return;
    }
    setSubmitting(true);
    resetFeedback();

    try {
      const response = await inviteCompanyUser({
        token,
        empresaId,
        payload: inviteForm,
      });
      setFilters(emptyFilters);
      setTab(response.status === "invited" ? "pending" : "members");
      setSuccess(inviteMessages[response.status] ?? response.message);
      setInviteForm(defaultInviteForm);
      setInviteModalOpen(false);
      await syncUsersState();
    } catch (requestError) {
      if ([401, 403].includes(requestError.status)) discardTeam(requestError);
      setError(requestError.message || "No se pudo registrar la invitación.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRoleSubmit(event) {
    event.preventDefault();
    if (!roleTarget || !validRole(roleValue)) {
      return;
    }

    setSubmitting(true);
    resetFeedback();

    try {
      const response = await updateCompanyUser({
        membershipId: roleTarget.id,
        token,
        empresaId,
        payload: { role: roleValue, warehouse_ids: grants },
      });
      notifyAccessChange(empresaId);
      setSuccess(response.message || "Rol actualizado correctamente.");
      setRoleTarget(null);
      await syncUsersState();
    } catch (requestError) {
      if ([401, 403].includes(requestError.status)) discardTeam(requestError);
      setError(requestError.message || "No se pudo actualizar el rol.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusSubmit() {
    if (!statusTarget) {
      return;
    }

    setSubmitting(true);
    resetFeedback();

    try {
      const response = statusTarget.is_active
        ? await deactivateCompanyUser({
            membershipId: statusTarget.id,
            token,
            empresaId,
          })
        : await updateCompanyUser({
            membershipId: statusTarget.id,
            token,
            empresaId,
            payload: { is_active: true, warehouse_ids: grants },
          });
      notifyAccessChange(empresaId);
      setSuccess(response.message || "Estado actualizado correctamente.");
      setStatusTarget(null);
      await syncUsersState();
    } catch (requestError) {
      if ([401, 403].includes(requestError.status)) discardTeam(requestError);
      setError(requestError.message || "No se pudo actualizar el estado del usuario.");
    } finally {
      setSubmitting(false);
    }
  }

  if (!canManage) {
    return (
      <FeaturePlaceholder
        title="Usuarios de empresa"
        subtitle="Solo el propietario y los administradores pueden gestionar usuarios."
        items={["Invitaciones", "Roles", "Limites por plan", "Membresias activas"]}
        note="El backend tambien valida este permiso."
        tone="warning"
      />
    );
  }

  if (unavailable) {
    return <section role="alert" className="ops-note">
      No se pudo comprobar el acceso al equipo. Los datos se ocultaron.
      <button type="button" onClick={() => loadCompanyUsers().catch(() => setUnavailable(true))}>Reintentar</button>
    </section>;
  }

  if (loading) {
    return <div className="screen-center">Cargando usuarios de la empresa...</div>;
  }

  return (
    <div className="inventory-shell inventory-screen company-users-screen">
      <div className="team-heading">
        <div>
          <h2>Usuarios y permisos</h2>
          <p>{formatPlanLabel(meta.plan_code)} · {formatLimit(used, max)} usuarios
            {free !== null && (free ? ` · ${free} ${free === 1 ? "lugar disponible" : "lugares disponibles"}` : " · Límite alcanzado")}
          </p>
        </div>
        <ActionButton disabled={isUserLimitReached || submitting || !availableRoles.length}
          onClick={openInviteModal} tone="primary" type="button">Invitar usuario</ActionButton>
      </div>
      <div className="team-tabs" role="group" aria-label="Gestión de usuarios">
        {[["members", `Usuarios (${members.length})`], ["pending", `Invitaciones (${pendingInvitations.length})`],
          ["roles", "Roles y permisos"]].map(([key, label]) =>
          <button type="button" key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>)}
      </div>
      {(error || success) && (
        <div className={`inventory-form-note ${error ? "inventory-form-note-danger" : "inventory-form-note-success"}`}>
          <strong>{error ? "No se pudo completar la acción" : "Operación completada"}</strong>
          <p className="table-note">{error || success}</p>
        </div>
      )}

      {issued && <TeamDrawer open title="Código de invitación" onClose={() => setIssued(null)}
        subtitle={issued.email} footer={<ActionButton type="button" onClick={() => setIssued(null)}>Cerrar</ActionButton>}>
        <div className="inventory-modal-form">
          <p>Entrega este código solo a la persona invitada. Si es nueva, debe elegir «Aceptar invitación y crear mi cuenta» al iniciar sesión y usar el correo invitado. Si ya tiene cuenta, puede aceptar desde su panel.</p>
          <input aria-label="Código de invitación" readOnly value={issued.code} onFocus={e => e.target.select()} />
          <CopyInvitation issued={issued} />
          <p>Se muestra una sola vez y vence el {formatOptionalDateTime(issued.expires_at)}. No se ha enviado ningún correo.</p>
        </div>
      </TeamDrawer>}
      {tab === "roles" && (
      <DataCard title="Permisos de cada rol" subtitle="Las funciones también dependen del plan contratado.">
        <div className="ops-roles">
          {roles.map(r => <div key={r.value}><strong>{r.label}</strong><p>{r.detail}</p></div>)}
        </div>
      </DataCard>
      )}
      {tab === "members" && (
      <DataCard
        actions={
          <ActionButton disabled={loading || submitting} onClick={() => loadCompanyUsers().catch(() => setError("No se pudo actualizar el equipo."))} size="sm" type="button">
            Actualizar
          </ActionButton>
        }
        subtitle="El propietario ocupa un lugar del plan."
        title="Miembros de la empresa"
      >
        <div className="team-filters">
          <input type="search" placeholder="Buscar por nombre o correo" aria-label="Buscar por nombre o correo" {...filter("query")} />
          <select aria-label="Filtrar por rol" {...filter("role")}><option value="">Todos los roles</option>
            {roles.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}</select>
          <select aria-label="Filtrar por almacén" {...filter("warehouse")}><option value="">Todos los almacenes</option>
            {warehouses.map(w => <option key={w.id} value={w.id}>{w.nombre}</option>)}</select>
          <select aria-label="Filtrar por estado" {...filter("status")}><option value="">Todos los estados</option>
            <option value="active">Activos</option><option value="inactive">Inactivos</option></select>
        </div>
        {Object.values(filters).some(Boolean) && <button type="button" className="link-button"
          onClick={() => setFilters(emptyFilters)}>Limpiar filtros</button>}
        {filtered.length === 0 ? (
          <EmptyState note="Ajusta los filtros o invita a un miembro." title="Sin coincidencias" />
        ) : (
          <DataTable columns={["Usuario", "Rol", "Almacenes", "Estado", "Último acceso", "Acciones"]}>
            <tbody>
              {filtered.map((item) => {
                const isOwner = item.role === "owner";
                const isSelf = item.usuario_id === user?.id;
                const canChangeRole = canManageTarget(permissions, item, user?.id);
                const canToggleState = canChangeRole;

                return (
                  <tr key={item.id}>
                    <td data-label="Usuario">
                      <div className="inventory-cell-main">{safeDisplayText(item.full_name, "Sin nombre")}</div>
                      <div className="inventory-cell-sub">{safeDisplayText(item.email)}</div>
                    </td>
                    <td data-label="Rol">
                      <StatusBadge tone={getRoleTone(item.role)}>{getRoleLabel(item.role)}</StatusBadge>
                    </td>
                    <td data-label="Almacenes">{warehouseSummary(item, warehouses)}</td>
                    <td data-label="Estado">
                      <StatusBadge tone={item.is_active ? "success" : "neutral"}>
                        {item.is_active ? "Activo" : "Inactivo"}
                      </StatusBadge>
                    </td>
                    <td data-label="Último acceso">{formatOptionalDateTime(item.last_login_at)}</td>
                    <td data-label="Acciones">
                      <div className="company-users-row-actions">
                        {canChangeRole ? (
                          <ActionButton onClick={() => openRoleModal(item)} size="sm" type="button">
                            Rol y almacenes
                          </ActionButton>
                        ) : null}
                        {canToggleState ? (
                          <ActionButton
                            onClick={() => openStatusModal(item)}
                            size="sm"
                            tone={item.is_active ? "danger" : "primary"}
                            type="button"
                          >
                            {item.is_active ? "Desactivar" : "Reactivar"}
                          </ActionButton>
                        ) : null}
                        {canChangeRole && <ActionButton type="button" size="sm" onClick={() => showHistory(item)}>Historial</ActionButton>}
                        {isOwner ? <span className="table-note">Propietario</span> : null}
                        {isSelf ? <span className="table-note">Tu acceso actual</span> : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        )}
      </DataCard>

      )}
      {tab === "pending" && !pendingInvitations.length && <EmptyState title="Sin invitaciones pendientes" note="Aquí aparecerán los accesos por activar." />}
      {tab === "pending" && pendingInvitations.length > 0 ? (
        <DataCard
          subtitle="Invitaciones registradas para incorporarse a esta empresa."
          title="Invitaciones pendientes"
        >
          <DataTable columns={["Correo", "Rol", "Almacenes", "Fecha", "Estado", "Acciones"]}>
            <tbody>
              {pendingInvitations.map((item) => (
                <tr key={item.id}>
                  <td data-label="Correo">
                    <div className="inventory-cell-main">{safeDisplayText(item.email)}</div>
                    <div className="inventory-cell-sub">{safeDisplayText(item.full_name, "Invitación sin nombre")}</div>
                  </td>
                  <td data-label="Rol">
                    <StatusBadge tone={getRoleTone(item.role)}>{getRoleLabel(item.role)}</StatusBadge>
                    </td>
                    <td data-label="Almacenes">{warehouseSummary(item, warehouses)}</td>
                  <td data-label="Fecha">{formatOptionalDateTime(item.created_at)}</td>
                  <td data-label="Estado">
                    <StatusBadge tone="warning">Pendiente</StatusBadge>
                  </td>
                  <td data-label="Acciones">
                    <div className="company-users-row-actions">
                      <ActionButton disabled={submitting || !validRole(item.role) || isUserLimitReached}
                        onClick={() => manageInvitation(item, "code")} size="sm" type="button">
                        Generar código
                      </ActionButton>
                      <ActionButton disabled={submitting || (item.role === "admin" && !managesAdmins)}
                        onClick={() => manageInvitation(item, "cancel")} size="sm" type="button">
                        Cancelar invitación
                      </ActionButton>
                    </div>
                    <div className="inventory-cell-sub">Un código nuevo invalida el anterior. Se entrega por separado.</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        </DataCard>
      ) : null}

      {history && <TeamDrawer open title="Historial de permisos" subtitle={history.item.full_name || history.item.email}
        onClose={() => { ++historyRequest.current; setHistory(null); }}>
        {history.error ? <p role="alert">No se pudo consultar el historial.</p> :
          !history.entries ? <p role="status">Consultando cambios…</p> :
          !history.entries.length ? <p>Sin cambios de permisos registrados.</p> : <>
            <p>Últimos 20 cambios registrados</p>
            {history.entries.map((entry, index) => <div className="team-role" key={index}>
              <small>{formatOptionalDateTime(entry.at)}</small>
              <p>{{"company.user.update": "Permisos actualizados", "company.user.deactivate": "Acceso desactivado",
                "company.user.reactivate": "Acceso reactivado", "company.user.link_existing": "Cuenta vinculada"}[entry.action]}</p>
              {entry.previous_role && <p>Antes · {getRoleLabel(entry.previous_role)} · {pastScope(entry.previous_role, entry.previous_warehouse_ids, warehouses)}</p>}
              <p>{getRoleLabel(entry.role)} · {entry.active === false || entry.action === "company.user.deactivate" ?
                "Sin acceso" : pastScope(entry.role, entry.warehouse_ids, warehouses)}</p>
            </div>)}
          </>}
      </TeamDrawer>}

      <TeamDrawer
        footer={
          <div className="inventory-actions inventory-actions-wrap">
            {step > 1 && <ActionButton type="button" disabled={submitting} onClick={() => { setError(""); setStep(step - 1); }}>Atrás</ActionButton>}
            <ActionButton disabled={submitting} onClick={closeInviteModal} type="button">
              Cancelar
            </ActionButton>
            <ActionButton
              disabled={submitting || isUserLimitReached || !validRole(inviteForm.role)}
              form="company-user-invite-form"
              tone="primary"
              type="submit"
            >
              {submitting ? "Registrando…" : step === 3 ? "Confirmar acceso" : "Continuar"}
            </ActionButton>
          </div>
        }
        onClose={closeInviteModal}
        open={inviteModalOpen}
        subtitle={`Paso ${step} de 3 · ${["Datos del empleado", "Rol y permisos", "Almacenes y confirmación"][step - 1]}`}
        title="Invitar usuario"
      >
        <form className="inventory-modal-form" id="company-user-invite-form" onSubmit={handleInviteSubmit}>
          {step === 1 && (
          <FormGrid>
            <Field label="Nombre">
              <input
                onChange={(event) => setInviteForm((current) => ({ ...current, full_name: event.target.value }))}
                placeholder="Nombre del usuario"
                type="text"
                value={inviteForm.full_name}
              />
            </Field>
            <Field label="Correo">
              <input
                onChange={(event) => setInviteForm((current) => ({ ...current, email: event.target.value }))}
                placeholder="usuario@empresa.com"
                required
                type="email"
                value={inviteForm.email}
              />
            </Field>
          </FormGrid>)}
          {step === 2 && <>
            <Field hint="Rol operativo dentro de la empresa." label="Rol" span={2}>
              <select
                onChange={(event) => setInviteForm((current) => ({ ...current, role: event.target.value, warehouse_ids: [] }))}
                value={inviteForm.role}
              >
                {availableRoles.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
            <RoleSummary role={inviteForm.role} />
          </>}
          {step === 3 && <>
            <strong>{inviteForm.email} · {getRoleLabel(inviteForm.role)}</strong>
            <p>Empresa · {empresa.name}</p>
          <WarehousePicker role={inviteForm.role} warehouses={warehouses} ids={inviteForm.warehouse_ids}
            onChange={warehouse_ids => setInviteForm(current => ({ ...current, warehouse_ids }))} />
            <p className="table-note">Una cuenta existente sin invitación pendiente tendrá acceso al confirmar. Para una cuenta nueva, genera y comparte el código desde Invitaciones.</p>
          </>}
          {error && <p role="alert">{error}</p>}
        </form>
      </TeamDrawer>

      <TeamDrawer
        footer={
          <div className="inventory-actions inventory-actions-wrap">
            <ActionButton disabled={submitting} onClick={closeRoleModal} type="button">
              Cancelar
            </ActionButton>
            <ActionButton disabled={submitting || !validRole(roleValue)} form="company-user-role-form" tone="primary" type="submit">
              {submitting ? "Guardando..." : "Guardar permisos"}
            </ActionButton>
          </div>
        }
        onClose={closeRoleModal}
        open={Boolean(roleTarget)}
        subtitle="Actualiza el rol operativo del miembro dentro de la empresa activa."
        title="Rol y almacenes"
      >
        <form className="inventory-modal-form" id="company-user-role-form" onSubmit={handleRoleSubmit}>
          <div className="inventory-form-note">
            <strong>{safeDisplayText(roleTarget?.full_name, "Usuario")}</strong>
            <p className="table-note">{safeDisplayText(roleTarget?.email)}</p>
          </div>
          <Field label="Nuevo rol">
            <select onChange={(event) => {setRoleValue(event.target.value); setGrants([]);}} value={roleValue}>
              {!validRole(roleValue) && <option disabled value={roleValue}>Elige un rol disponible</option>}
              {availableRoles.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
          <RoleSummary role={roleValue} />
          <WarehousePicker role={roleValue} warehouses={warehouses} ids={grants} onChange={setGrants} />
          {error && <p role="alert">{error}</p>}
        </form>
      </TeamDrawer>

      <TeamDrawer
        footer={
          <div className="inventory-actions inventory-actions-wrap">
            <ActionButton disabled={submitting} onClick={closeStatusModal} type="button">
              Cancelar
            </ActionButton>
            <ActionButton
              disabled={submitting}
              onClick={handleStatusSubmit}
              tone={statusTarget?.is_active ? "danger" : "primary"}
              type="button"
            >
              {submitting
                ? "Procesando..."
                : statusTarget?.is_active
                  ? "Confirmar desactivación"
                  : "Confirmar reactivación"}
            </ActionButton>
          </div>
        }
        onClose={closeStatusModal}
        open={Boolean(statusTarget)}
        subtitle={
          statusTarget?.is_active
            ? "Se retirarán el acceso y todas las asignaciones de almacén."
            : "El usuario volverá a tener acceso a esta empresa."
        }
        title={statusTarget?.is_active ? "Desactivar usuario" : "Reactivar usuario"}
      >
        <div className="inventory-modal-form">
          {statusTarget && !statusTarget.is_active && <WarehousePicker role={statusTarget.role} warehouses={warehouses} ids={grants} onChange={setGrants} />}
          {error && <p role="alert">{error}</p>}
          <div className={`inventory-form-note ${statusTarget?.is_active ? "inventory-form-note-warning" : "inventory-form-note-success"}`}>
            <strong>{safeDisplayText(statusTarget?.full_name, "Usuario")}</strong>
            <p className="table-note">{safeDisplayText(statusTarget?.email)}</p>
          </div>
          <p className="table-note">
            {statusTarget?.is_active
              ? "Este usuario perderá acceso a la empresa. ¿Continuar?"
              : "Este usuario recuperará acceso a la empresa. ¿Continuar?"}
          </p>
        </div>
      </TeamDrawer>
    </div>
  );
}
