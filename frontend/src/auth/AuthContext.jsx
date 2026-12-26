import { createContext, useContext, useEffect, useRef, useState } from "react";

import { apiRequest, getInventoryOnboardingStatus } from "../api/client";
import { watchAccess } from "./accessWatch";

const AuthContext = createContext(null);
const ACCESS_WARNING = "No se pudo actualizar tu acceso. Revisa tu conexión o consulta al propietario.";
const TOKEN_KEY = "capella_ops_token";
const EMPRESA_KEY = "capella_ops_empresa_id";
const ORIGINAL_SUPERADMIN_TOKEN_KEY = "capella_ops_original_superadmin_token";
const ORIGINAL_SUPERADMIN_EMPRESA_KEY = "capella_ops_original_superadmin_empresa_id";

const DEFAULT_ONBOARDING = {
  requiresFirstWarehouse: false,
  warehousesCount: 0,
  message: "",
};


function buildOnboardingState(payload = DEFAULT_ONBOARDING) {
  return {
    requiresFirstWarehouse: Boolean(payload.requires_first_warehouse ?? payload.requiresFirstWarehouse),
    warehousesCount: payload.warehouses_count ?? payload.warehousesCount ?? 0,
    message: payload.message ?? "",
  };
}


export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => window.localStorage.getItem(TOKEN_KEY));
  const [empresaId, setEmpresaId] = useState(() => window.localStorage.getItem(EMPRESA_KEY));
  const [user, setUser] = useState(null);
  const [empresa, setEmpresa] = useState(null);
  const [membership, setMembership] = useState(null);
  const [empresas, setEmpresas] = useState([]);
  const [modules, setModules] = useState([]);
  const [permissions, setPermissions] = useState([]);
  const generation = useRef(0);
  const [accessRevision, setAccessRevision] = useState(0);
  const [accessOffline, setAccessOffline] = useState(false);
  const accessCheck = useRef(null);
  const [limits, setLimits] = useState(null);
  const [impersonation, setImpersonation] = useState(false);
  const [impersonatedBy, setImpersonatedBy] = useState(null);
  const [impersonationEndsAt, setImpersonationEndsAt] = useState(null);
  const [inventoryOnboarding, setInventoryOnboarding] = useState(DEFAULT_ONBOARDING);
  const [notice, setNotice] = useState("");
  const [ready, setReady] = useState(false);

  function persistSession(nextToken, nextEmpresaId) {
    window.localStorage.setItem(TOKEN_KEY, nextToken);
    window.localStorage.setItem(EMPRESA_KEY, nextEmpresaId);
    generation.current += 1;
    setPermissions([]);
    setModules([]);
    setInventoryOnboarding(DEFAULT_ONBOARDING);
    setAccessOffline(false);
    setToken(nextToken);
    setEmpresaId(nextEmpresaId);
  }

  function persistOriginalSuperadminSession(currentToken, currentEmpresaId) {
    window.localStorage.setItem(ORIGINAL_SUPERADMIN_TOKEN_KEY, currentToken);
    window.localStorage.setItem(ORIGINAL_SUPERADMIN_EMPRESA_KEY, currentEmpresaId);
  }

  function clearOriginalSuperadminSession() {
    window.localStorage.removeItem(ORIGINAL_SUPERADMIN_TOKEN_KEY);
    window.localStorage.removeItem(ORIGINAL_SUPERADMIN_EMPRESA_KEY);
  }

  function clearSession() {
    window.localStorage.removeItem(TOKEN_KEY);
    window.localStorage.removeItem(EMPRESA_KEY);
    clearOriginalSuperadminSession();
    setToken(null);
    setEmpresaId(null);
    setUser(null);
    setEmpresa(null);
    setMembership(null);
    setEmpresas([]);
    generation.current += 1;
    setPermissions([]);
    setModules([]);
    setLimits(null);
    setImpersonation(false);
    setImpersonatedBy(null);
    setImpersonationEndsAt(null);
    setInventoryOnboarding(buildOnboardingState());
    setNotice("");
  }

  async function hydrateSession(activeToken, activeEmpresaId, background = false) {
    const current = ++generation.current;
    let me;
    try {
      me = await apiRequest("/me", { token: activeToken, empresaId: activeEmpresaId });
    } catch (error) {
      if (current !== generation.current) return;
      if (error?.status === 401 || error?.status === 403) {
        setPermissions([]);
        setModules([]);
        setInventoryOnboarding(DEFAULT_ONBOARDING);
      }
      throw error;
    }

    if (current !== generation.current) return;
    setAccessOffline(false);
    setNotice(previous => previous === ACCESS_WARNING ? "" : previous);
    setAccessRevision(n => n + 1);
    setPermissions(me.permissions ?? []);
    setUser(me.user);
    setEmpresa(me.empresa);
    setMembership(me.membership);
    setEmpresas(me.empresas);
    setModules(me.modules ?? []);
    setLimits(me.limits ?? null);
    setImpersonation(Boolean(me.impersonation));
    setImpersonatedBy(me.impersonated_by ?? null);
    setImpersonationEndsAt(me.impersonation_ends_at ?? null);
    // Periodic checks do not reset a valid onboarding session or refetch setup on every tick.
    if (background && permissions.includes("inventory.manage") && me.permissions?.includes("inventory.manage")) return;
    setInventoryOnboarding(buildOnboardingState());

    const inventoryModule = (me.modules ?? []).find(
      (module) => module.name === "inventory" && module.enabled,
    );
    const shouldCheckOnboarding = Boolean(inventoryModule) && me.permissions?.includes("inventory.manage") && !me.user.is_superadmin;
    if (shouldCheckOnboarding) {
      try {
        const nextOnboarding = await getInventoryOnboardingStatus({
          token: activeToken,
          empresaId: activeEmpresaId,
        });
        if (current !== generation.current) return;
        setInventoryOnboarding(buildOnboardingState(nextOnboarding));
      } catch (error) {
        if (current !== generation.current) return;
        if (error?.status === 401) {
          throw error;
        }

        setInventoryOnboarding(buildOnboardingState());
        setNotice("No se pudo validar el estado inicial de inventario.");
      }
    }
  }

  async function login(credentials) {
    const response = await apiRequest("/auth/login", {
      method: "POST",
      body: credentials,
    });

    setNotice("");
    persistSession(response.access_token, response.empresa.id);
    await hydrateSession(response.access_token, response.empresa.id);
  }

  async function registerStart(payload) {
    const requestBody = {
      empresa_nombre: payload.empresa_nombre,
      empresa_razon_social: payload.empresa_razon_social,
      empresa_rfc: payload.empresa_rfc,
      empresa_giro: payload.empresa_giro,
      empresa_telefono: payload.empresa_telefono,
      empresa_email_contacto: payload.empresa_email_contacto,
      empresa_pais: payload.empresa_pais,
      empresa_estado: payload.empresa_estado,
      empresa_ciudad: payload.empresa_ciudad,
      empresa_direccion: payload.empresa_direccion,
      nombre_completo: payload.nombre_completo,
      email: payload.email,
      password: payload.password,
      plan_code: payload.plan_code,
      recaptcha_token: payload.recaptcha_token,
    };

    return apiRequest("/auth/register/start", {
      method: "POST",
      body: requestBody,
    });
  }

  async function registerVerify(payload) {
    const employee = Boolean(payload.invitation_token);
    const response = await apiRequest(employee ? "/auth/employee/verify" : "/auth/register/verify", {
      method: "POST",
      body: {
        ...(employee ? { invitation_token: payload.invitation_token, password: payload.password } : { campaign: payload.campaign }),
        ...(employee && payload.email ? { email: payload.email } : { pending_id: payload.pending_id }),
        code: payload.code,
      },
    });

    setNotice(employee ? "Invitación aceptada. Tu cuenta está activa." : "");
    persistSession(response.access_token, response.empresa.id);
    await hydrateSession(response.access_token, response.empresa.id);
  }

  function switchCompany(nextEmpresaId) {
    if (!token || !nextEmpresaId || impersonation || nextEmpresaId === empresaId) return;
    setReady(false);
    setEmpresa(null);
    setMembership(null);
    setLimits(null);
    persistSession(token, nextEmpresaId);
  }

  async function refreshSession(nextEmpresaId = empresaId) {
    if (!token || !nextEmpresaId) {
      return;
    }

    await hydrateSession(token, nextEmpresaId);
  }

  async function startImpersonationSession(nextSession) {
    if (!token || !empresaId) {
      throw new Error("No hay una sesión base para iniciar la impersonación.");
    }

    if (!impersonation) {
      persistOriginalSuperadminSession(token, empresaId);
    }

    persistSession(nextSession.access_token, nextSession.empresa_id);
    await hydrateSession(nextSession.access_token, nextSession.empresa_id);
    setNotice("Impersonación iniciada.");
  }

  async function exitImpersonation() {
    const originalToken = window.localStorage.getItem(ORIGINAL_SUPERADMIN_TOKEN_KEY);
    const originalEmpresaId = window.localStorage.getItem(ORIGINAL_SUPERADMIN_EMPRESA_KEY);

    if (!originalToken || !originalEmpresaId) {
      throw new Error("No hay una impersonación activa.");
    }

    clearOriginalSuperadminSession();
    persistSession(originalToken, originalEmpresaId);
    await hydrateSession(originalToken, originalEmpresaId);
    setNotice("Impersonación finalizada.");
  }

  function dismissNotice() {
    setNotice("");
  }

  function logout() {
    clearSession();
  }

  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      if (!token || !empresaId) {
        setReady(true);
        return;
      }

      try {
        await hydrateSession(token, empresaId);
      } catch (error) {
        if (!cancelled) {
          if (error?.status === 401) {
            clearSession();
          } else {
            setNotice(error?.message ?? "No se pudo actualizar la sesión actual.");
          }
        }
      } finally {
        if (!cancelled) {
          setReady(true);
        }
      }
    }

    bootstrap();

    return () => {
      cancelled = true;
    };
  }, [token, empresaId]);

  useEffect(() => {
    if (!ready && !token) {
      setReady(true);
    }
  }, [ready, token]);

  useEffect(() => {
    if (!ready || !token || !empresaId) return;
    let active = true;
    function checkMembership() {
      if (!active) return;
      return hydrateSession(token, empresaId, true).catch(error => {
        if (!active) return;
        if (error?.status === 401) clearSession();
        else {
          setAccessOffline(true);
          setNotice(ACCESS_WARNING);
        }
      });
    }
    accessCheck.current = checkMembership;
    const stopWatching = watchAccess(empresaId, checkMembership,
      membership?.role !== "owner" && !user?.is_superadmin);
    const raw = empresa?.trial_ends_at || "";
    const utcEnd = /(?:Z|[+-]\d\d:\d\d)$/i.test(raw) ? raw : raw + "Z";
    const remaining = Date.parse(utcEnd) - Date.now();
    const timer = empresa?.access_status === "trial" && remaining > 0 && remaining < 2147480000
      ? window.setTimeout(checkMembership, remaining + 250) : null;
    return () => {
      active = false;
      accessCheck.current = null;
      stopWatching();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [ready, token, empresaId, empresa?.access_status, empresa?.trial_ends_at,
      membership?.role, user?.is_superadmin, permissions.includes("inventory.manage")]);

  const value = {
    token,
    empresaId,
    user,
    empresa,
    membership,
    empresas,
    modules,
    permissions,
    limits,
    ready,
    impersonation,
    impersonatedBy,
    impersonationEndsAt,
    requiresFirstWarehouse: inventoryOnboarding.requiresFirstWarehouse,
    warehousesCount: inventoryOnboarding.warehousesCount,
    onboardingMessage: inventoryOnboarding.message,
    notice,
    login,
    registerStart,
    registerVerify,
    refreshSession,
    accessRevision,
    accessOffline,
    recheckAccess: () => accessCheck.current?.(),
    switchCompany,
    startImpersonationSession,
    exitImpersonation,
    dismissNotice,
    logout,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}


export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error("useAuth debe usarse dentro de AuthProvider.");
  }

  return context;
}
