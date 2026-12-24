import InvitationEntry from "../components/InvitationEntry";
import { Link } from "react-router-dom";

import commercial from "../commercial.json";
import { roleLabel, specialistPages } from "../lib/staffOperations";
import { useAuth } from "../auth/AuthContext";


export default function DashboardPage() {
  const { empresa, membership, modules, permissions, onboardingMessage, requiresFirstWarehouse, user } = useAuth();

  return (
    <section className="dashboard-stack">
      {requiresFirstWarehouse ? (
        <div className="feature-card warning">
          <div className="feature-header">
            <p className="eyebrow">Configuración inicial</p>
            <h2>Crea tu primer almacén</h2>
            <p>{onboardingMessage || "Crea tu primer almacén para comenzar."}</p>
          </div>
          <Link className="primary-link" to="/configuracion-inicial/almacen">
            Crear primer almacén
          </Link>
        </div>
      ) : null}

      <div className="hero-card">
        <div>
          <p className="eyebrow">Resumen operativo</p>
          <h2>Bienvenido a tu centro multiempresa</h2>
          <p>
            Consulta tu plan y los módulos disponibles para tu empresa.
          </p>
        </div>

        <div className="hero-grid">
          <article className="metric-card">
            <span>Plan</span>
            <strong>{commercial.plans.find((plan) => plan.code === empresa?.plan_code)?.name ?? empresa?.plan_code}</strong>
          </article>
          <article className="metric-card">
            <span>Estatus</span>
            <strong>{empresa?.access_status}</strong>
          </article>
          <article className="metric-card">
            <span>Rol</span>
            <strong>{roleLabel(membership?.role)}</strong>
          </article>
          <article className="metric-card">
            <span>Usuario</span>
            <strong>{user?.is_superadmin ? "Superadmin" : "Cliente"}</strong>
          </article>
        </div>
      </div>

      {specialistPages.filter(page => permissions.includes(page.permission)).map(page =>
        <div key={page.path} className="ops-actions"><Link className="primary-link" to={page.path}>{page.name}</Link></div>)}
      {permissions.includes("stock.read") && !membership?.warehouse_ids?.length &&
        <p role="status">Solicita al administrador que te asigne un almacén para comenzar.</p>}
      {permissions.includes("stock.read") && (
        <div className="ops-actions">
          <Link className="primary-link" to="/operacion">Consultar existencias</Link>
          {permissions.includes("stock.receive") && <Link className="primary-link" to="/operacion/recepcion">Recibir compras</Link>}
          {permissions.includes("pos.sell") && <Link className="primary-link" to="/operacion/venta">Vender</Link>}
        </div>
      )}
      {!permissions.length && !user?.is_superadmin && <p role="status">No tienes operaciones disponibles. Consulta al propietario para revisar tu acceso.</p>}
      <InvitationEntry />
      <div className="module-board">
        {modules.filter((item) => item.enabled).map((module) => (
          <article className="module-card" key={module.name}>
            <div className="module-card-top">
              <h3>{module.label}</h3>
              <span className={`status-badge ${module.enabled ? "enabled" : "pending"}`}>
                {module.pending ? "Solo solicitudes" : module.enabled ? "Activo" : "Bloqueado"}
              </span>
            </div>
            <p>{module.name === "billing_pending" ? "El timbrado de CFDI no está disponible." : module.description}</p>
            {module.reason ? <small>{module.reason}</small> : null}
          </article>
        ))}
      </div>
    </section>
  );
}
