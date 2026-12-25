import { useEffect, useMemo, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import {
  BarChart3,
  Building2,
  ChevronDown,
  FolderKanban,
  LayoutDashboard,
  ReceiptText,
  ShieldCheck,
  Users,
} from "lucide-react";

import { specialistPages } from "../lib/staffOperations";
import { useAuth } from "../auth/AuthContext";
import { inventoryModuleIcon, inventoryNavItems } from "../pages/inventory/navigation";
import { isPmPath, pmModuleIcon, pmNavItems, resolvePmNavKey } from "../pages/pm/navigation";
import { posModuleIcon, posNavItems } from "../pages/pos/navigation";


const ICON_SIZE = 16;
const ICON_STROKE = 1.9;

const moduleIconMap = {
  billing_pending: ReceiptText,
  crm: Users,
  inventory: inventoryModuleIcon,
  pm: pmModuleIcon,
  pos: posModuleIcon,
  superadmin: ShieldCheck,
};


function NavIcon({ icon: Icon, className = "nav-icon" }) {
  if (!Icon) {
    return null;
  }

  return <Icon className={className} size={ICON_SIZE} strokeWidth={ICON_STROKE} />;
}


function NavLabel({ icon, label, child = false }) {
  return (
    <span title={label} className={`nav-item-content ${child ? "nav-item-content-child" : ""}`}>
      <NavIcon className={child ? "nav-icon nav-icon-child" : "nav-icon"} icon={icon} />
      <span className={child ? "nav-text nav-text-child" : "nav-text"}>{label}</span>
    </span>
  );
}


export default function Sidebar({ compact = false, expand }) {
  const { empresa, permissions, modules, impersonation } = useAuth();
  const location = useLocation();
  const canManageCompanyUsers = permissions.includes("users.manage");
  const [inventoryExpanded, setInventoryExpanded] = useState(location.pathname.startsWith("/inventario"));
  const [pmExpanded, setPmExpanded] = useState(isPmPath(location.pathname));
  const [posExpanded, setPosExpanded] = useState(location.pathname.startsWith("/pos"));
  const [companyExpanded, setCompanyExpanded] = useState(location.pathname.startsWith("/empresa"));
  const getNavClass = ({ isActive }) => (isActive ? "nav-item active" : "nav-item");
  const currentPmView = resolvePmNavKey(location.pathname, location.search);
  const currentPosView = (() => {
    if (!location.pathname.startsWith("/pos")) {
      return "";
    }
    const view = new URLSearchParams(location.search).get("view");
    return view || "sell";
  })();

  useEffect(() => {
    if (location.pathname.startsWith("/inventario")) {
      setInventoryExpanded(true);
    }
    if (isPmPath(location.pathname)) {
      setPmExpanded(true);
    }
    if (location.pathname.startsWith("/pos")) {
      setPosExpanded(true);
    }
    if (location.pathname.startsWith("/empresa")) {
      setCompanyExpanded(true);
    }
  }, [location.pathname]);

  const canAccessBillingQueue = permissions.includes("billing.queue");

  const visibleModules = useMemo(
    () => modules.filter((module) => module.visible_in_sidebar && module.enabled &&
        (module.name === "superadmin" ? !impersonation : module.name === "billing_pending"
          ? canAccessBillingQueue : permissions.includes(module.name + ".manage"))),
    [modules, permissions, impersonation, canAccessBillingQueue],
  );

  return (
    <aside className="sidebar">
      <div className="brand-card">
        <div className="brand-mark">CO</div>
        <div>
          <h2>Capella Ops</h2>
          <p>{empresa?.slug ?? "multiempresa"}</p>
        </div>
      </div>

      <nav className="nav-stack" aria-label="Navegación principal">
        <NavLink className={getNavClass} to="/">
          <NavLabel icon={LayoutDashboard} label="Inicio" />
        </NavLink>

        {permissions.includes("stock.read") && (
          <NavLink end className={getNavClass} to="/operacion"><NavLabel icon={inventoryModuleIcon} label="Existencias" /></NavLink>
        )}
        {permissions.includes("stock.receive") && (
          <NavLink className={getNavClass} to="/operacion/recepcion"><NavLabel icon={ReceiptText} label="Recibir compras" /></NavLink>
        )}
        {permissions.includes("pos.sell") && (
          <NavLink className={getNavClass} to="/operacion/venta"><NavLabel icon={posModuleIcon} label="Vender" /></NavLink>
        )}
        {specialistPages.filter(page => permissions.includes(page.permission)).map(page =>
          <NavLink key={page.path} className={getNavClass} to={page.path}>
            <NavLabel icon={({ buying: ReceiptText, report: BarChart3, commercial: Users, projects: FolderKanban })[page.resource]} label={page.name} />
          </NavLink>)}
        {visibleModules.map((module) => {
          const moduleIcon = moduleIconMap[module.name];

          if (module.name === "inventory" && module.enabled && module.route) {
            const isInventoryActive = location.pathname.startsWith("/inventario");

            return (
              <div className="nav-group" key={module.name}>
                <button
                  className={`nav-item nav-toggle ${isInventoryActive ? "active" : ""}`}
                  aria-expanded={!compact && inventoryExpanded}
                  onClick={() => { if (compact) expand(); setInventoryExpanded(compact || !inventoryExpanded); }}
                  type="button"
                >
                  <NavLabel icon={moduleIcon} label={module.name === "pm" ? "Gestión de proyectos" : module.label} />
                  <ChevronDown
                    aria-hidden="true"
                    className={`nav-toggle-icon ${inventoryExpanded ? "expanded" : ""}`}
                    size={16}
                    strokeWidth={ICON_STROKE}
                  />
                </button>

                {!compact && inventoryExpanded ? (
                  <div className="nav-children">
                    {inventoryNavItems.filter((item) => item.key !== "proyectos" || permissions.includes("pm.manage")).map((item) => (
                      <NavLink
                        className={({ isActive }) => (isActive ? "nav-child nav-child-active" : "nav-child")}
                        key={item.key}
                        to={item.path}
                      >
                        <NavLabel child icon={item.icon} label={item.label} />
                      </NavLink>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          }

          if (module.name === "pos" && module.enabled && module.route) {
            const isPosActive = location.pathname.startsWith("/pos");

            return (
              <div className="nav-group" key={module.name}>
                <button
                  className={`nav-item nav-toggle ${isPosActive ? "active" : ""}`}
                  aria-expanded={!compact && posExpanded}
                  onClick={() => { if (compact) expand(); setPosExpanded(compact || !posExpanded); }}
                  type="button"
                >
                  <NavLabel icon={moduleIcon} label={module.name === "pm" ? "Gestión de proyectos" : module.label} />
                  <ChevronDown
                    aria-hidden="true"
                    className={`nav-toggle-icon ${posExpanded ? "expanded" : ""}`}
                    size={16}
                    strokeWidth={ICON_STROKE}
                  />
                </button>

                {!compact && posExpanded ? (
                  <div className="nav-children">
                    {posNavItems.filter((item) => item.key !== "invoicing" || canAccessBillingQueue).map((item) => {
                      const isActive = isPosActive && currentPosView === item.view;
                      return (
                        <Link
                          className={isActive ? "nav-child nav-child-active" : "nav-child"}
                          key={item.key}
                          to={item.path}
                        >
                          <NavLabel child icon={item.icon} label={item.label} />
                        </Link>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          }

          if (module.name === "pm" && module.enabled && module.route) {
            const isPmActive = isPmPath(location.pathname);

            return (
              <div className="nav-group" key={module.name}>
                <button
                  className={`nav-item nav-toggle ${isPmActive ? "active" : ""}`}
                  aria-expanded={!compact && pmExpanded}
                  onClick={() => { if (compact) expand(); setPmExpanded(compact || !pmExpanded); }}
                  type="button"
                >
                  <NavLabel icon={moduleIcon} label={module.name === "pm" ? "Gestión de proyectos" : module.label} />
                  <ChevronDown
                    aria-hidden="true"
                    className={`nav-toggle-icon ${pmExpanded ? "expanded" : ""}`}
                    size={16}
                    strokeWidth={ICON_STROKE}
                  />
                </button>

                {!compact && pmExpanded ? (
                  <div className="nav-children">
                    {pmNavItems.map((item) => {
                      const isActive = isPmActive && currentPmView === item.key;
                      return (
                        <Link
                          className={isActive ? "nav-child nav-child-active" : "nav-child"}
                          key={item.key}
                          to={item.path}
                        >
                          <NavLabel child icon={item.icon} label={item.label} />
                        </Link>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          }

          if (module.name === "billing_pending" && canAccessBillingQueue) {
            return (
              <NavLink className={getNavClass} key={module.name} to={module.route || "/facturacion-pendiente"}>
                <NavLabel icon={moduleIcon} label={module.name === "pm" ? "Gestión de proyectos" : module.label} />
              </NavLink>
            );
          }

          if (module.enabled && module.route) {
            return (
              <NavLink className={getNavClass} key={module.name} to={module.route}>
                <NavLabel icon={moduleIcon} label={module.name === "pm" ? "Gestión de proyectos" : module.label} />
              </NavLink>
            );
          }

          return (
            <div className="nav-item disabled" key={module.name}>
              <NavLabel icon={moduleIcon} label={module.name === "pm" ? "Gestión de proyectos" : module.label} />
              {module.pending ? <span className="pill">Pendiente</span> : null}
            </div>
          );
        })}

        {permissions.includes("company.read") && (
        <div className="nav-group">
          <button
            className={`nav-item nav-toggle ${location.pathname.startsWith("/empresa") ? "active" : ""}`}
            aria-expanded={!compact && companyExpanded}
                  onClick={() => { if (compact) expand(); setCompanyExpanded(compact || !companyExpanded); }}
            type="button"
          >
            <NavLabel icon={Building2} label="Empresa" />
            <ChevronDown
              aria-hidden="true"
              className={`nav-toggle-icon ${companyExpanded ? "expanded" : ""}`}
              size={16}
              strokeWidth={ICON_STROKE}
            />
          </button>

          {!compact && companyExpanded ? (
            <div className="nav-children">
              <Link
                className={location.pathname === "/empresa/perfil" ? "nav-child nav-child-active" : "nav-child"}
                to="/empresa/perfil"
              >
                <NavLabel child icon={Building2} label="Perfil" />
              </Link>
              {canManageCompanyUsers ? (
                <Link
                  className={location.pathname === "/empresa/usuarios" ? "nav-child nav-child-active" : "nav-child"}
                  to="/empresa/usuarios"
                >
                  <NavLabel child icon={Users} label="Usuarios" />
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
        )}
      </nav>
    </aside>
  );
}
