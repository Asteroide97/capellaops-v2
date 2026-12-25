import { useEffect, useRef, useState } from "react";
import { Menu, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import Sidebar from "./Sidebar";


export default function AppLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const drawer = useRef(null);
  const [compact, setCompact] = useState(() => typeof window !== "undefined" &&
    window.matchMedia("(max-width: 1100px)").matches);
  useEffect(() => {
    const tablet = window.matchMedia("(max-width: 1100px)");
    const phone = window.matchMedia("(max-width: 800px)");
    function resize() {
      setCompact(tablet.matches);
      drawer.current?.close();
    }
    tablet.addEventListener("change", resize);
    phone.addEventListener("change", resize);
    return () => {
      tablet.removeEventListener("change", resize);
      phone.removeEventListener("change", resize);
    };
  }, []);
  useEffect(() => {
    drawer.current?.close();
  }, [location.key]);
  const {
    dismissNotice,
    empresa,
    exitImpersonation,
    impersonation,
    permissions,
    notice,
    logout,
    user,
  } = useAuth();
  const canManageCompanyUsers = permissions.includes("users.manage");

  async function handleExitImpersonation() {
    try {
      await exitImpersonation();
      navigate("/superadmin");
    } catch {
      navigate("/superadmin");
    }
  }

  return (
    <div className={compact ? "app-shell app-compact" : "app-shell"}>
      <div className="desktop-menu">
        <Sidebar compact={compact} expand={() => setCompact(false)} />
      </div>
      <dialog className="mobile-menu" ref={drawer} aria-label="Menú principal"
        onClick={e => { if (e.target === e.currentTarget || e.target.closest("a")) drawer.current.close(); }}>
        <button className="menu-control dismiss-menu" type="button" aria-label="Cerrar menú"
          onClick={() => drawer.current.close()}><X size={20} /></button>
        <Sidebar />
      </dialog>

      <div className="app-content">
        <div className="app-content-shell">
          {impersonation ? (
            <div className="impersonation-banner">
              <div>
                <strong>
                  Estás impersonando a {user?.full_name} en {empresa?.name}.
                </strong>
              </div>
              <button className="ghost-button" onClick={handleExitImpersonation} type="button">
                Salir de impersonación
              </button>
            </div>
          ) : null}

          {notice ? (
            <div className="feature-card setup-inline-card">
              <div className="setup-inline-row">
                <span>{notice}</span>
                <button className="link-button" onClick={dismissNotice} type="button">
                  Cerrar
                </button>
              </div>
            </div>
          ) : null}

          <header className="topbar">
            <button className="menu-control mobile-trigger" type="button" aria-label="Abrir menú"
              onClick={() => drawer.current.showModal()}><Menu size={21} /></button>
            <button className="menu-control desktop-trigger" type="button" aria-expanded={!compact}
              aria-label={compact ? "Expandir menú" : "Contraer menú"} onClick={() => setCompact(!compact)}>
              {compact ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}
            </button>
            <div className="topbar-main">
              <p className="eyebrow">Capella Ops</p>
              <h1>{empresa?.nombre_comercial || empresa?.name || "Panel principal"}</h1>
            </div>

            <div className="topbar-actions">
              {canManageCompanyUsers ? (
                <button className="ghost-button" onClick={() => navigate("/empresa/usuarios")} type="button">
                  Usuarios
                </button>
              ) : null}

              <div className="user-chip">
                <strong>{user?.full_name}</strong>
                <span>{user?.email}</span>
              </div>

              <button className="ghost-button" onClick={logout} type="button">
                Cerrar sesión
              </button>
            </div>
          </header>

          <main className="page-container">
            <Outlet />
          </main>
        </div>
      </div>
    </div>
  );
}
