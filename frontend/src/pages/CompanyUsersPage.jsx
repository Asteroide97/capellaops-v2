import { useEffect, useMemo, useState } from "react";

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
  MetricCard,
  ModalShell,
  PageHeader,
  ResultMeta,
  StatusBadge,
  safeDisplayText,
} from "./inventory/shared";

const defaultInviteForm = {
  full_name: "",
  email: "",
  role: "user", warehouse_ids: [],
};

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
    basico: "Plan Basico",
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

function getPlanUsersMeta(planCode, maxUsers) {
  if (maxUsers === null || maxUsers === undefined) {
    return `${formatPlanLabel(planCode)} | Usuarios ilimitados`;
  }
  return `${formatPlanLabel(planCode)} | ${maxUsers} incluidos`;
}

export default function CompanyUsersPage() {
  const { empresa, empresaId, limits, permissions, refreshSession, token, user } = useAuth();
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
  function warehouseLabel(item) {
    return warehouses.filter(w => item.warehouse_ids?.includes(w.id)).map(w => w.nombre).join(", ") || "Sin almacén asignado";
  }

  async function loadCompanyUsers() {
    const response = await listCompanyUsers({ token, empresaId });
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
  }, [token, empresaId, canManage]);

  const currentLimits = meta.limits ?? limits;
  const members = useMemo(() => items.filter((item) => item.kind === "member"), [items]);
  const pendingInvitations = useMemo(
    () => items.filter((item) => item.kind === "invitation"),
    [items],
  );
  const activeMembers = useMemo(() => members.filter((item) => item.is_active), [members]);
  const activeRoles = useMemo(() => {
    const roleSet = new Set(activeMembers.map((item) => getRoleLabel(item.role)));
    return Array.from(roleSet);
  }, [activeMembers]);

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
        setIssued({ ...response, email: item.email });
      } else {
        setSuccess("Invitación cancelada. El código anterior ya no se puede usar.");
        await loadCompanyUsers();
      }
    } catch (err) {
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
    setSubmitting(true);
    resetFeedback();

    try {
      const response = await inviteCompanyUser({
        token,
        empresaId,
        payload: inviteForm,
      });
      setSuccess(inviteMessages[response.status] ?? response.message);
      setInviteForm(defaultInviteForm);
      setInviteModalOpen(false);
      await syncUsersState();
    } catch (requestError) {
      setError(requestError.message || "No se pudo registrar la invitacion.");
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
      setSuccess(response.message || "Rol actualizado correctamente.");
      setRoleTarget(null);
      await syncUsersState();
    } catch (requestError) {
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
      setSuccess(response.message || "Estado actualizado correctamente.");
      setStatusTarget(null);
      await syncUsersState();
    } catch (requestError) {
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

  if (loading) {
    return <div className="screen-center">Cargando usuarios de la empresa...</div>;
  }

  return (
    <div className="inventory-shell inventory-screen company-users-screen">
      <PageHeader
        eyebrow="Empresa"
        title="Usuarios"
        subtitle="Administra los miembros vinculados a la empresa activa."
        actions={
          <ActionButton
            disabled={isUserLimitReached || submitting}
            onClick={openInviteModal}
            tone="primary"
            type="button"
          >
            Invitar usuario
          </ActionButton>
        }
        meta={
          <div className="inventory-inline-meta">
            <StatusBadge tone="info">{formatPlanLabel(meta.plan_code || empresa?.plan_code)}</StatusBadge>
            <span className="table-note">
              Usuarios: {formatLimit(currentLimits?.usuarios_actuales ?? 0, currentLimits?.max_usuarios)}
            </span>
          </div>
        }
      />

      {(error || success) && (
        <div className={`inventory-form-note ${error ? "inventory-form-note-danger" : "inventory-form-note-success"}`}>
          <strong>{error ? "No se pudo completar la accion" : "Operacion completada"}</strong>
          <p className="table-note">{error || success}</p>
        </div>
      )}

      {issued && <ModalShell open title="Código de invitación" onClose={() => setIssued(null)}
        subtitle={issued.email} footer={<ActionButton type="button" onClick={() => setIssued(null)}>Cerrar</ActionButton>}>
        <div className="inventory-modal-form">
          <p>Entrega este código solo a la persona invitada. Debe iniciar sesión con el correo indicado y elegir «Aceptar invitación» en su panel.</p>
          <input aria-label="Código de invitación" readOnly value={issued.code} onFocus={e => e.target.select()} />
          <p>Se muestra una sola vez y vence el {formatOptionalDateTime(issued.expires_at)}. No se ha enviado ningún correo.</p>
        </div>
      </ModalShell>}
      <section className="inventory-metric-grid inventory-metric-grid-4 company-users-summary-grid">
        <MetricCard
          icon="USR"
          label="Usuarios del plan"
          meta="Usuarios activos"
          tone="success"
          value={formatLimit(currentLimits?.usuarios_actuales ?? 0, currentLimits?.max_usuarios)}
        />
        <MetricCard
          icon="PLN"
          label="Limite del plan"
          meta={getPlanUsersMeta(meta.plan_code || empresa?.plan_code, currentLimits?.max_usuarios)}
          tone="info"
          value={formatPlanLabel(meta.plan_code || empresa?.plan_code)}
        />
        <MetricCard
          icon="INV"
          label="Invitaciones pendientes"
          meta="Pendientes de activacion"
          tone="warning"
          value={pendingInvitations.length}
        />
        <MetricCard
          icon="ROL"
          label="Roles activos"
          meta={activeRoles.length > 0 ? activeRoles.join(" | ") : "Sin roles activos"}
          tone="neutral"
          value={activeRoles.length}
        />
      </section>

      <DataCard title="Permisos de cada rol" subtitle="Las funciones también dependen del plan contratado.">
        <div className="ops-roles">
          {roles.map(r => <div key={r.value}><strong>{r.label}</strong><p>{r.detail}</p></div>)}
        </div>
      </DataCard>
      <DataCard
        title="Capacidad del plan"
        subtitle="El propietario ocupa un lugar del plan."
      >
        {currentLimits?.max_usuarios === null || currentLimits?.max_usuarios === undefined ? (
          <div className="inventory-form-note inventory-form-note-success">
            <strong>Usuarios ilimitados en este plan.</strong>
            <p className="table-note">Puedes seguir vinculando miembros sin tope numerico configurado.</p>
          </div>
        ) : isUserLimitReached ? (
          <div className="inventory-form-note inventory-form-note-warning">
            <strong>Limite alcanzado</strong>
            <p className="table-note">
              Tu plan permite hasta {currentLimits.max_usuarios} usuarios. Actualiza tu plan para invitar mas.
            </p>
          </div>
        ) : (
          <div className="inventory-form-note">
            <strong>Cupo disponible</strong>
            <p className="table-note">
              Aun puedes agregar {Math.max(0, currentLimits.max_usuarios - currentLimits.usuarios_actuales)} usuario(s)
              en este plan.
            </p>
          </div>
        )}
      </DataCard>

      <DataCard
        actions={
          <ActionButton disabled={loading || submitting} onClick={loadCompanyUsers} size="sm" type="button">
            Actualizar
          </ActionButton>
        }
        subtitle="Usuarios con acceso a esta empresa."
        title="Miembros de la empresa"
      >
        <ResultMeta label="miembros" loaded={members.length} total={members.length} />
        {members.length === 0 ? (
          <EmptyState
            note="El propietario ocupa un lugar del plan."
            title="No hay miembros adicionales."
          />
        ) : (
          <DataTable columns={["Usuario", "Rol", "Estado", "Ultimo acceso", "Acciones"]}>
            <tbody>
              {members.map((item) => {
                const isOwner = item.role === "owner";
                const isSelf = item.usuario_id === user?.id;
                const canChangeRole = canManageTarget(permissions, item, user?.id);
                const canToggleState = canChangeRole;

                return (
                  <tr key={item.id}>
                    <td>
                      <div className="inventory-cell-main">{safeDisplayText(item.full_name, "Sin nombre")}</div>
                      <div className="inventory-cell-sub">{safeDisplayText(item.email)}</div>
                    </td>
                    <td>
                      <StatusBadge tone={getRoleTone(item.role)}>{getRoleLabel(item.role)}</StatusBadge>
                      {scopedRole(item.role) && <div className="inventory-cell-sub">{warehouseLabel(item)}</div>}
                    </td>
                    <td>
                      <StatusBadge tone={item.is_active ? "success" : "neutral"}>
                        {item.is_active ? "Activo" : "Inactivo"}
                      </StatusBadge>
                    </td>
                    <td>{formatOptionalDateTime(item.last_login_at)}</td>
                    <td>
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

      {pendingInvitations.length > 0 ? (
        <DataCard
          subtitle="Invitaciones registradas para incorporarse a esta empresa."
          title="Invitaciones pendientes"
        >
          <ResultMeta
            label="invitaciones"
            loaded={pendingInvitations.length}
            total={pendingInvitations.length}
          />
          <DataTable columns={["Correo", "Rol", "Fecha", "Estado", "Acciones"]}>
            <tbody>
              {pendingInvitations.map((item) => (
                <tr key={item.id}>
                  <td>
                    <div className="inventory-cell-main">{safeDisplayText(item.email)}</div>
                    <div className="inventory-cell-sub">{safeDisplayText(item.full_name, "Invitacion sin nombre")}</div>
                  </td>
                  <td>
                    <StatusBadge tone={getRoleTone(item.role)}>{getRoleLabel(item.role)}</StatusBadge>
                      {scopedRole(item.role) && <div className="inventory-cell-sub">{warehouseLabel(item)}</div>}
                  </td>
                  <td>{formatOptionalDateTime(item.created_at)}</td>
                  <td>
                    <StatusBadge tone="warning">Pendiente</StatusBadge>
                  </td>
                  <td>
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

      <ModalShell
        footer={
          <div className="inventory-actions inventory-actions-wrap">
            <ActionButton disabled={submitting} onClick={closeInviteModal} type="button">
              Cancelar
            </ActionButton>
            <ActionButton
              disabled={submitting || isUserLimitReached || !validRole(inviteForm.role)}
              form="company-user-invite-form"
              tone="primary"
              type="submit"
            >
              {submitting ? "Registrando..." : "Registrar invitacion"}
            </ActionButton>
          </div>
        }
        onClose={closeInviteModal}
        open={inviteModalOpen}
        size="medium"
        subtitle="Los usuarios invitados se vinculan a esta empresa. No se crea una empresa nueva."
        title="Invitar usuario"
      >
        <form className="inventory-modal-form" id="company-user-invite-form" onSubmit={handleInviteSubmit}>
          <div className="inventory-form-note">
            <strong>Vinculacion a empresa existente</strong>
            <p className="table-note">
              Una cuenta existente sin invitación pendiente se vincula al guardar. Para una cuenta nueva, genera un código y entrégalo a la persona invitada.
            </p>
          </div>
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
          </FormGrid>
          <WarehousePicker role={inviteForm.role} warehouses={warehouses} ids={inviteForm.warehouse_ids}
            onChange={warehouse_ids => setInviteForm(current => ({ ...current, warehouse_ids }))} />
          {error && <p role="alert">{error}</p>}
        </form>
      </ModalShell>

      <ModalShell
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
        size="medium"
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
          <WarehousePicker role={roleValue} warehouses={warehouses} ids={grants} onChange={setGrants} />
          {error && <p role="alert">{error}</p>}
        </form>
      </ModalShell>

      <ModalShell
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
                  ? "Confirmar desactivacion"
                  : "Confirmar reactivacion"}
            </ActionButton>
          </div>
        }
        onClose={closeStatusModal}
        open={Boolean(statusTarget)}
        size="medium"
        subtitle={
          statusTarget?.is_active
            ? "Se retirarán el acceso y todas las asignaciones de almacén."
            : "El usuario volvera a tener acceso a esta empresa."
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
              ? "Este usuario perdera acceso a la empresa. Continuar?"
              : "Este usuario recuperara acceso a la empresa. Continuar?"}
          </p>
        </div>
      </ModalShell>
    </div>
  );
}
