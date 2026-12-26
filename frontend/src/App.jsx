import { Link, Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { entryFlow } from "./lib/verification";

import { useAuth } from "./auth/AuthContext";
import AppLayout from "./components/AppLayout";
import FeaturePlaceholder from "./components/FeaturePlaceholder";
import BillingPendingPage from "./pages/BillingPendingPage";
import CompanyProfilePage from "./pages/CompanyProfilePage";
import CompanyUsersPage from "./pages/CompanyUsersPage";
import CrmPage from "./pages/CrmPage";
import DashboardPage from "./pages/DashboardPage";
import FirstWarehouseSetupPage from "./pages/FirstWarehouseSetupPage";
import LoginPage from "./pages/LoginPage";
import NotFoundPage from "./pages/NotFoundPage";
import OperationsPage from "./pages/OperationsPage";
import SpecialistPage from "./pages/SpecialistPage";
import { specialistPages } from "./lib/staffOperations";
import PosPage from "./pages/PosPage";
import RegisterPage from "./pages/RegisterPage";
import SuperadminPage from "./pages/SuperadminPage";
import PMDashboardPage from "./pages/pm/PMDashboardPage";
import PMExecutiveReportPage from "./pages/pm/PMExecutiveReportPage";
import PMProjectDetailPage from "./pages/pm/PMProjectDetailPage";
import PMPublicPortalPage from "./pages/pm/PMPublicPortalPage";
import PMProjectsPage from "./pages/pm/PMProjectsPage";
import PMRatesPage from "./pages/pm/PMRatesPage";
import PMSimpleSchedulePage from "./pages/pm/PMSimpleSchedulePage";
import PMSimpleWorkProgressPage from "./pages/pm/PMSimpleWorkProgressPage";
import AssetsPage from "./pages/inventory/AssetsPage";
import InventoryLayout from "./pages/inventory/InventoryLayout";
import InventoryReportsPage from "./pages/inventory/InventoryReportsPage";
import InventorySummaryPage from "./pages/inventory/InventorySummaryPage";
import KardexPage from "./pages/inventory/KardexPage";
import MaterialsPage from "./pages/inventory/MaterialsPage";
import MovementsPage from "./pages/inventory/MovementsPage";
import ProjectsInventoryPage from "./pages/inventory/ProjectsInventoryPage";
import PurchaseOrdersPage from "./pages/inventory/PurchaseOrdersPage";
import RequisitionsPage from "./pages/inventory/RequisitionsPage";
import SuppliersPage from "./pages/inventory/SuppliersPage";
import TransfersPage from "./pages/inventory/TransfersPage";
import WarehousesPage from "./pages/inventory/WarehousesPage";
import WorkOrdersPage from "./pages/inventory/WorkOrdersPage";


function ProtectedRoute() {
  const location = useLocation();
  const { token, ready, requiresFirstWarehouse } = useAuth();
  const setupPath = "/configuracion-inicial/almacen";

  if (!ready) {
    return <div className="screen-center">Cargando sesión...</div>;
  }

  if (!token) {
    return <Navigate to="/login" replace />;
  }

  const isSetupRoute = location.pathname === setupPath;
  if (requiresFirstWarehouse && !isSetupRoute) {
    return <Navigate to={setupPath} replace />;
  }

  if (!requiresFirstWarehouse && isSetupRoute) {
    return <Navigate to="/" replace />;
  }

  return <Outlet />;
}


function PublicOnlyRoute({ children }) {
  const location = useLocation();
  const flow = entryFlow(location.hash);
  const { token, ready } = useAuth();

  if (!ready) {
    return <div className="screen-center">Cargando...</div>;
  }

  if (token && location.pathname === "/login" && flow !== "login") {
    return <main className="screen-center"><section className="auth-card">
      <h2>Ya hay una sesión abierta</h2>
      <p>Para usar tu código, regresa a la pestaña donde lo solicitaste o abre el enlace del correo en una ventana privada.</p>
      <Link to="/">Volver a mi cuenta</Link>
    </section></main>;
  }

  if (token) {
    return <Navigate to="/" replace />;
  }

  return children;
}


function ModuleRoute({ children, moduleName, permission }) {
  const { modules, permissions, ready, impersonation, user, empresaId, membership, accessOffline, recheckAccess } = useAuth();
  const location = useLocation();

  if (!ready) return <div className="screen-center">Cargando módulo...</div>;
  if (accessOffline && ["users.manage", "projects.edit", "crm.sales", "reports.read", "purchases.prepare",
    "stock.read", "stock.receive", "pos.sell"].includes(permission)) {
    return <section role="alert" className="ops-note">
      No se pudo confirmar tu acceso. <button type="button" onClick={recheckAccess}>Verificar acceso</button>
    </section>;
  }
  const module = modules.find((item) => item.name === moduleName);
  const canRender = moduleName === "superadmin"
    ? module?.enabled && user?.is_superadmin && !impersonation
    : permissions.includes(permission ?? (moduleName + ".manage")) && (!moduleName || module?.enabled);

  const invoiceView = moduleName === "pos" &&
    ["billing", "invoicing"].includes(new URLSearchParams(location.search).get("view"));
  if (!canRender || (invoiceView && !permissions.includes("billing.queue"))) {
    return (
      <FeaturePlaceholder
        title="Acceso restringido"
        subtitle="Esta sección no está disponible para tu cuenta."
        items={["Rol asignado", "Plan contratado", "Vigencia de la cuenta"]}
        note="Consulta al propietario de la empresa si necesitas acceso."
        tone="warning"
      />
    );
  }

  return <section className="permission-view" key={[empresaId, user?.id, membership?.role, membership?.warehouse_ids?.slice().sort().join(","), permissions.join(",")].join(":")}>{children}</section>;
}


export default function App() {
  return (
    <Routes>
      <Route
        path="/login"
        element={
          <PublicOnlyRoute>
            <LoginPage />
          </PublicOnlyRoute>
        }
      />
      <Route
        path="/registro"
        element={
          <PublicOnlyRoute>
            <RegisterPage />
          </PublicOnlyRoute>
        }
      />
      <Route path="/portal/pm/:token" element={<PMPublicPortalPage />} />

      <Route element={<ProtectedRoute />}>
        <Route path="/configuracion-inicial/almacen" element={<ModuleRoute permission="inventory.manage"><FirstWarehouseSetupPage /></ModuleRoute>} />

        <Route element={<AppLayout />}>
          <Route index element={<DashboardPage />} />
          {specialistPages.map(page => <Route key={page.path} path={page.path}
            element={<ModuleRoute permission={page.permission}><SpecialistPage key={page.path} page={page} /></ModuleRoute>} />)}
          <Route path="/operacion" element={<ModuleRoute permission="stock.read"><OperationsPage mode="stock" /></ModuleRoute>} />
          <Route path="/operacion/venta" element={<ModuleRoute permission="pos.sell"><OperationsPage mode="sale" /></ModuleRoute>} />
          <Route path="/operacion/recepcion" element={<ModuleRoute permission="stock.receive"><OperationsPage mode="receive" /></ModuleRoute>} />
          <Route
            path="/inventario"
            element={
              <ModuleRoute moduleName="inventory">
                <InventoryLayout />
              </ModuleRoute>
            }
          >
            <Route index element={<Navigate replace to="/inventario/resumen" />} />
            <Route path="resumen" element={<InventorySummaryPage />} />
            <Route path="almacenes" element={<WarehousesPage />} />
            <Route path="materiales" element={<MaterialsPage />} />
            <Route path="movimientos" element={<MovementsPage />} />
            <Route path="kardex" element={<KardexPage />} />
            <Route path="traspasos" element={<TransfersPage />} />
            <Route path="proveedores" element={<SuppliersPage />} />
            <Route path="ordenes-compra" element={<PurchaseOrdersPage />} />
            <Route path="requisiciones" element={<RequisitionsPage />} />
            <Route path="proyectos" element={<ModuleRoute moduleName="pm"><ProjectsInventoryPage /></ModuleRoute>} />
            <Route path="equipos" element={<AssetsPage />} />
            <Route path="ordenes-trabajo" element={<WorkOrdersPage />} />
            <Route path="reportes" element={<InventoryReportsPage />} />
          </Route>
          <Route
            path="/empresa/perfil"
            element={<ModuleRoute permission="company.read"><CompanyProfilePage /></ModuleRoute>}
          />
          <Route
            path="/empresa/usuarios"
            element={<ModuleRoute permission="users.manage"><CompanyUsersPage /></ModuleRoute>}
          />
          <Route
            path="/pos"
            element={
              <ModuleRoute moduleName="pos">
                <PosPage />
              </ModuleRoute>
            }
          />
          <Route
            path="/crm"
            element={
              <ModuleRoute moduleName="crm">
                <CrmPage />
              </ModuleRoute>
            }
          />
          <Route
            path="/pm"
            element={
              <ModuleRoute moduleName="pm">
                <PMSimpleSchedulePage />
              </ModuleRoute>
            }
          />
          <Route
            path="/pm/dashboard"
            element={
              <ModuleRoute moduleName="pm">
                <PMDashboardPage />
              </ModuleRoute>
            }
          />
          <Route
            path="/pm/projects"
            element={
              <ModuleRoute moduleName="pm">
                <PMProjectsPage />
              </ModuleRoute>
            }
          />
          <Route
            path="/pm/reports/executive"
            element={
              <ModuleRoute moduleName="pm">
                <PMExecutiveReportPage />
              </ModuleRoute>
            }
          />
          <Route
            path="/pm/work-progress"
            element={
              <ModuleRoute moduleName="pm">
                <PMSimpleWorkProgressPage />
              </ModuleRoute>
            }
          />
          <Route
            path="/pm/projects/:id"
            element={
              <ModuleRoute moduleName="pm">
                <PMProjectDetailPage />
              </ModuleRoute>
            }
          />
          <Route
            path="/pm/rates"
            element={
              <ModuleRoute moduleName="pm">
                <PMRatesPage />
              </ModuleRoute>
            }
          />
          <Route
            path="/facturacion-pendiente"
            element={
              <ModuleRoute permission="billing.queue" moduleName="billing_pending">
                <BillingPendingPage />
              </ModuleRoute>
            }
          />
          <Route path="/superadmin" element={<ModuleRoute moduleName="superadmin"><SuperadminPage /></ModuleRoute>} />
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
