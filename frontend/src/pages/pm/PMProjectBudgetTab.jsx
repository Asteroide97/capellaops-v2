import { useEffect, useMemo, useRef, useState } from "react";
import {
  BadgeDollarSign,
  Calculator,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Factory,
  PackageOpen,
  Plus,
  RefreshCw,
  TriangleAlert,
  Upload,
} from "lucide-react";

import {
  approvePmBudget,
  bulkAddPmBudgetItems,
  cancelPmBudget,
  createPmBudgetIndirect,
  createPmBudgetItem,
  createPmBudgetItemLabor,
  createPmBudgetItemMaterial,
  createPmBudgetItemPrerequisite,
  createPmProjectBudget,
  deactivatePmBudgetIndirect,
  deactivatePmBudgetItem,
  deactivatePmBudgetItemLabor,
  deactivatePmBudgetItemMaterial,
  deletePmBudgetItemPrerequisite,
  getMaterials,
  getPmProjectBudget,
  getPmProjectBudgetVsActual,
  getPmProjectCosts,
  getPmProjectBaselineReadiness,
  listPmProjectBaselines,
  createPmProjectBaseline,
  listPmProjectMembers,
  listPmBudgetImports,
  refreshPmProjectBudget,
  updatePmBudget,
  updatePmBudgetIndirect,
  updatePmBudgetItem,
  updatePmBudgetItemLabor,
  updatePmBudgetItemMaterial,
} from "../../api/client";
import {
  ActionButton,
  DataCard,
  DataTable,
  EmptyState,
  Field,
  FormGrid,
  MetricCard,
  ModalShell,
  StatusBadge,
  formatMoney,
  formatNumber,
  safeDisplayText,
} from "../inventory/shared";
import { formatPercent, normalizePmCopy, pmRateRoleOptions } from "./shared";
import PMBudgetPlanPreviewModal from "./PMBudgetPlanPreviewModal";
import PMBudgetSpreadsheetTable from "./PMBudgetSpreadsheetTable";
import PMBudgetImportWizard from "./PMBudgetImportWizard";


const defaultBudgetForm = {
  nombre: "Presupuesto base",
  moneda: "MXN",
  indirectos_pct: "0",
  notas: "",
};

const defaultItemForm = {
  parent_id: "",
  codigo: "",
  nombre: "",
  descripcion: "",
  tipo: "partida",
  unidad: "",
  cantidad: "1",
  margen_pct: "0",
  precio_unitario_manual: "",
  orden: "0",
  fecha_inicio_sugerida: "",
  fecha_fin_sugerida: "",
  duracion_dias_sugerida: "",
  responsable_sugerido_usuario_id: "",
  notas_planificacion: "",
  prerequisite_ids: [],
};

const defaultMaterialForm = {
  material_id: "",
  material_nombre_snapshot: "",
  material_sku_snapshot: "",
  unidad: "",
  cantidad_por_unidad: "0",
  costo_unitario: "",
  proveedor_nombre_snapshot: "",
};

const defaultLaborForm = {
  rol: "",
  descripcion: "",
  horas_por_unidad: "0",
  tarifa_hora: "",
};

const defaultIndirectForm = {
  nombre: "",
  tipo: "monto",
  porcentaje: "",
  monto: "0",
};

const defaultLoadErrors = {
  budget: "",
  costs: "",
  vsActual: "",
  materials: "",
  members: "",
};

const budgetStatusLabels = {
  borrador: "Borrador",
  aprobado: "Aprobado",
  sustituido: "Sustituido",
  cancelado: "Cancelado",
};

const itemTypeLabels = {
  capitulo: "Capítulo",
  partida: "Partida",
};

const indirectTypeLabels = {
  porcentaje: "Porcentaje",
  monto: "Monto fijo",
};

const budgetGuideSteps = [
  {
    key: "base",
    title: "Paso 1: Presupuesto base",
    note: "Crea el presupuesto del proyecto y define moneda, margen e indirectos generales.",
  },
  {
    key: "items",
    title: "Paso 2: Capítulos y partidas",
    note: "Organiza el presupuesto por capítulos y partidas.",
  },
  {
    key: "breakdown",
    title: "Paso 3: Desglose de costo",
    note: "Agrega materiales y mano de obra a cada partida.",
  },
  {
    key: "indirects",
    title: "Paso 4: Indirectos y margen",
    note: "Agrega gastos generales, administración, fletes u otros costos.",
  },
  {
    key: "actual",
    title: "Paso 5: Comparativo real",
    note: "Compara presupuesto contra costos reales del proyecto.",
  },
];


function getBudgetStatusTone(status) {
  const normalized = String(status || "").toLowerCase();
  if (normalized === "aprobado") {
    return "success";
  }
  if (normalized === "cancelado") {
    return "danger";
  }
  if (normalized === "sustituido") {
    return "warning";
  }
  return "neutral";
}


function getItemTypeTone(type) {
  return type === "capitulo" ? "info" : "neutral";
}


function numericValue(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}


function getErrorMessage(error, fallback) {
  if (typeof error?.message === "string" && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  return fallback;
}


function buildBudgetForm(budget, fallbackName) {
  if (!budget) {
    return {
      ...defaultBudgetForm,
      nombre: fallbackName || defaultBudgetForm.nombre,
    };
  }
  return {
    nombre: budget.nombre ?? fallbackName ?? defaultBudgetForm.nombre,
    moneda: budget.moneda ?? "MXN",
    indirectos_pct: budget.indirectos_pct ?? "0",
    notas: budget.notas ?? "",
  };
}


function buildItemForm(item) {
  if (!item) {
    return defaultItemForm;
  }
  return {
    parent_id: item.parent_id ?? "",
    codigo: item.codigo ?? "",
    nombre: item.nombre ?? "",
    descripcion: item.descripcion ?? "",
    tipo: item.tipo ?? "partida",
    unidad: item.unidad ?? "",
    cantidad: item.cantidad ?? "1",
    margen_pct: item.margen_pct ?? "0",
    precio_unitario_manual: item.precio_unitario_manual ?? "",
    orden: item.orden ?? "0",
    fecha_inicio_sugerida: item.fecha_inicio_sugerida ?? "",
    fecha_fin_sugerida: item.fecha_fin_sugerida ?? "",
    duracion_dias_sugerida: item.duracion_dias_sugerida ?? "",
    responsable_sugerido_usuario_id: item.responsable_sugerido_usuario_id ?? "",
    notas_planificacion: item.notas_planificacion ?? "",
    prerequisite_ids: Array.isArray(item.prerequisites)
      ? item.prerequisites
        .map((prerequisite) => prerequisite.prerequisito_partida_id)
        .filter(Boolean)
      : [],
  };
}

function hasPlanningData(item) {
  return Boolean(
    item?.fecha_inicio_sugerida
    || item?.fecha_fin_sugerida
    || item?.duracion_dias_sugerida
    || item?.responsable_sugerido_usuario_id
    || item?.notas_planificacion
    || (item?.prerequisites?.length ?? 0) > 0
    || (item?.prerequisite_ids?.length ?? 0) > 0,
  );
}

function formatProjectMemberLabel(member) {
  const name = safeDisplayText(member?.nombre_snapshot, "");
  const email = safeDisplayText(member?.email, "");
  if (name && email) {
    return `${name} · ${email}`;
  }
  return name || email || "Miembro sin nombre";
}


function buildMaterialForm(component) {
  if (!component) {
    return defaultMaterialForm;
  }
  return {
    material_id: component.material_id ?? "",
    material_nombre_snapshot: component.material_nombre_snapshot ?? "",
    material_sku_snapshot: component.material_sku_snapshot ?? "",
    unidad: component.unidad ?? "",
    cantidad_por_unidad: component.cantidad_por_unidad ?? "0",
    costo_unitario: component.costo_unitario ?? "",
    proveedor_nombre_snapshot: component.proveedor_nombre_snapshot ?? "",
  };
}


function buildLaborForm(component) {
  if (!component) {
    return defaultLaborForm;
  }
  return {
    rol: component.rol ?? "",
    descripcion: component.descripcion ?? "",
    horas_por_unidad: component.horas_por_unidad ?? "0",
    tarifa_hora: component.tarifa_hora ?? "",
  };
}


function buildIndirectForm(indirect) {
  if (!indirect) {
    return defaultIndirectForm;
  }
  return {
    nombre: indirect.nombre ?? "",
    tipo: indirect.tipo ?? "monto",
    porcentaje: indirect.porcentaje ?? "",
    monto: indirect.monto ?? "0",
  };
}


function buildTree(activeItems) {
  const chapters = activeItems
    .filter((item) => item.tipo === "capitulo")
    .sort((left, right) => Number(left.orden ?? 0) - Number(right.orden ?? 0));
  return {
    chapters: chapters.map((chapter) => ({
      chapter,
      items: activeItems
        .filter((item) => item.tipo === "partida" && item.parent_id === chapter.id)
        .sort((left, right) => Number(left.orden ?? 0) - Number(right.orden ?? 0)),
    })),
    looseItems: activeItems
      .filter((item) => item.tipo === "partida" && !item.parent_id)
      .sort((left, right) => Number(left.orden ?? 0) - Number(right.orden ?? 0)),
  };
}

function getBudgetItemTotals(item) {
  const cost = numericValue(item?.subtotal_costo);
  const sale = numericValue(item?.subtotal_venta);
  return {
    cost,
    sale,
    margin: sale - cost,
  };
}

function getChapterDisplayTotals(chapter, chapterItems) {
  const fallbackTotals = getBudgetItemTotals(chapter);
  if (!chapterItems.length) {
    return fallbackTotals;
  }
  const cost = chapterItems.reduce((sum, item) => sum + numericValue(item?.subtotal_costo), 0);
  const sale = chapterItems.reduce((sum, item) => sum + numericValue(item?.subtotal_venta), 0);
  return {
    cost,
    sale,
    margin: sale - cost,
  };
}


export default function PMProjectBudgetTab({
  autoReviewStructure = false,
  autoValidateBaseline = false,
  canManage = false,
  empresaId,
  onChanged,
  onOpenBaseline,
  onAutoReviewOpened,
  onAutoValidationOpened,
  onOpenOverview,
  onOpenWorkPlan,
  projectEditable = true,
  project,
  projectId,
  token,
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [bundle, setBundle] = useState(null);
  const [budgetSummary, setBudgetSummary] = useState(null);
  const [budgetVsActual, setBudgetVsActual] = useState(null);
  const [loadErrors, setLoadErrors] = useState(defaultLoadErrors);
  const [materialsCatalog, setMaterialsCatalog] = useState([]);
  const [activeBudgetModal, setActiveBudgetModal] = useState("");
  const [isPlanPreviewOpen, setIsPlanPreviewOpen] = useState(false);
  const [baselineList, setBaselineList] = useState([]);
  const [baselineDialogOpen, setBaselineDialogOpen] = useState(false);
  const [baselineDialogStep, setBaselineDialogStep] = useState("review");
  const [baselineReadiness, setBaselineReadiness] = useState(null);
  const [baselineDialogLoading, setBaselineDialogLoading] = useState(false);
  const [baselineCreating, setBaselineCreating] = useState(false);
  const [baselineDialogError, setBaselineDialogError] = useState("");
  const [baselineName, setBaselineName] = useState("Línea base inicial");
  const [budgetViewMode, setBudgetViewMode] = useState("spreadsheet");
  const [importWizardOpen, setImportWizardOpen] = useState(false);
  const [budgetImportSessions, setBudgetImportSessions] = useState([]);
  const [confirmDraftBudget, setConfirmDraftBudget] = useState(false);
  const [createdBaseline, setCreatedBaseline] = useState(null);
  const autoSetupActionHandled = useRef(false);

  const [editingBudget, setEditingBudget] = useState(null);
  const [editingItem, setEditingItem] = useState(null);
  const [editingMaterial, setEditingMaterial] = useState(null);
  const [editingLabor, setEditingLabor] = useState(null);
  const [editingIndirect, setEditingIndirect] = useState(null);

  const [budgetForm, setBudgetForm] = useState(defaultBudgetForm);
  const [itemForm, setItemForm] = useState(defaultItemForm);
  const [materialForm, setMaterialForm] = useState(defaultMaterialForm);
  const [laborForm, setLaborForm] = useState(defaultLaborForm);
  const [indirectForm, setIndirectForm] = useState(defaultIndirectForm);
  const [selectedItemId, setSelectedItemId] = useState(null);
  const [projectMembers, setProjectMembers] = useState([]);
  const [itemPlanningExpanded, setItemPlanningExpanded] = useState(false);
  const [prerequisiteSearch, setPrerequisiteSearch] = useState("");

  const budget = bundle?.budget ?? null;
  const summary = budgetSummary ?? bundle?.summary ?? null;
  const vsActual = budgetVsActual ?? bundle?.vs_actual ?? null;
  const budgetContext = bundle?.budget_context ?? summary?.budget_context ?? vsActual?.budget_context ?? null;
  const hasDetailedBudget = Boolean(budgetContext?.has_detailed_budget);
  const hasActiveBudgetItems = Boolean(budgetContext?.has_active_items);
  const budgetLoadError = loadErrors.budget;
  const pendingBudgetImport = budgetImportSessions.find((session) => ["review", "ready", "importing"].includes(session.status));
  const costsLoadError = loadErrors.costs || loadErrors.vsActual;
  const items = useMemo(() => budget?.items ?? [], [budget]);
  const indirects = useMemo(() => budget?.indirects ?? [], [budget]);
  const activeItems = useMemo(() => items.filter((item) => item.activo), [items]);
  const activeProjectMembers = useMemo(
    () => projectMembers.filter((member) => member?.activo && member?.usuario_id),
    [projectMembers],
  );
  const chapterOptions = useMemo(
    () => activeItems.filter((item) => item.tipo === "capitulo"),
    [activeItems],
  );
  const chapterOptionsById = useMemo(
    () => new Map(chapterOptions.map((chapter) => [chapter.id, chapter])),
    [chapterOptions],
  );
  const budgetTree = useMemo(() => buildTree(activeItems), [activeItems]);
  const selectedBudgetItem = useMemo(
    () => activeItems.find((item) => item.id === selectedItemId) ?? activeItems.find((item) => item.tipo === "partida") ?? activeItems[0] ?? null,
    [activeItems, selectedItemId],
  );
  const selectedOperationalItem = selectedBudgetItem?.tipo === "partida" ? selectedBudgetItem : null;
  const projectBudgetBase = numericValue(project?.presupuesto_estimado);
  const canEditBudget = canManage && projectEditable;
  const budgetCalculatedCost = numericValue(budget?.total_costo ?? summary?.presupuesto_detallado_costo);
  const unpriced = hasDetailedBudget && budgetCalculatedCost === 0;
  const budgetSaleTotal = numericValue(
    budget?.total_venta ?? summary?.presupuesto_detallado_venta ?? budgetContext?.detailed_budget_total,
  );
  const budgetEstimatedMargin = numericValue(budget?.margen_estimado ?? summary?.margen_estimado);
  const projectActualCost = numericValue(vsActual?.costo_real_total ?? summary?.costo_total_real);
  const comparisonBudget = numericValue(
    vsActual?.comparison_budget ?? (hasDetailedBudget ? budgetCalculatedCost : budgetContext?.reference_budget ?? projectBudgetBase),
  );
  const varianceAgainstActual = numericValue(vsActual?.variacion ?? (comparisonBudget - projectActualCost));
  const selectedOperationalItemMarginAmount = numericValue(selectedOperationalItem?.subtotal_venta) - numericValue(selectedOperationalItem?.subtotal_costo);
  const hasGeneratedPlan = Number(project?.task_stats?.total ?? 0) > 0;
  const activeBaseline = baselineList.find((item) => item.estatus === "activa") ?? null;
  const prerequisiteCatalog = useMemo(
    () => activeItems
      .filter((item) => item.tipo === "partida" && item.id !== editingItem?.id)
      .map((item) => {
        const chapter = chapterOptionsById.get(item.parent_id);
        const chapterLabel = chapter
          ? safeDisplayText(chapter.codigo ? `${chapter.codigo} · ${chapter.nombre}` : chapter.nombre)
          : "Sin capitulo";
        const itemLabel = safeDisplayText(item.codigo ? `${item.codigo} · ${item.nombre}` : item.nombre);
        return {
          id: item.id,
          label: itemLabel,
          chapterLabel,
          searchableText: `${itemLabel} ${chapterLabel}`.toLowerCase(),
        };
      }),
    [activeItems, chapterOptionsById, editingItem?.id],
  );
  const selectedPrerequisiteIds = useMemo(
    () => (Array.isArray(itemForm.prerequisite_ids) ? itemForm.prerequisite_ids : []),
    [itemForm.prerequisite_ids],
  );
  const prerequisiteCatalogById = useMemo(
    () => new Map(prerequisiteCatalog.map((option) => [option.id, option])),
    [prerequisiteCatalog],
  );
  const selectedPrerequisiteOptions = useMemo(
    () => selectedPrerequisiteIds
      .map((itemId) => prerequisiteCatalogById.get(itemId))
      .filter(Boolean),
    [prerequisiteCatalogById, selectedPrerequisiteIds],
  );
  const filteredPrerequisiteOptions = useMemo(() => {
    const search = prerequisiteSearch.trim().toLowerCase();
    return prerequisiteCatalog.filter((option) => (
      !selectedPrerequisiteIds.includes(option.id)
      && (!search || option.searchableText.includes(search))
    ));
  }, [prerequisiteCatalog, prerequisiteSearch, selectedPrerequisiteIds]);
  const isChapterForm = itemForm.tipo === "capitulo";
  const itemModalTitle = editingItem
    ? isChapterForm ? "Editar capitulo" : "Editar partida"
    : isChapterForm ? "Agregar capitulo" : "Agregar partida";
  const itemModalSubtitle = isChapterForm
    ? "Organiza el presupuesto en grandes frentes de trabajo."
    : "Registra una partida operativa para despues agregar materiales y mano de obra.";
  const budgetGuideSteps = useMemo(() => (
    [
      {
        key: "budget",
        number: "1",
        title: "Presupuesto",
        note: budget ? "Base economica capturada." : "Crea o configura el presupuesto del trabajo.",
        statusLabel: budget ? "Completado" : "Pendiente",
        tone: budget ? "success" : "neutral",
        state: budget ? "complete" : "current",
      },
      {
        key: "review",
        number: "2",
        title: "Revisar estructura",
        note: budget ? "Valida capitulos, partidas y vinculos antes de generar tareas." : "Disponible cuando exista un presupuesto.",
        statusLabel: budget ? "Disponible" : "Pendiente",
        tone: budget ? "info" : "neutral",
        state: budget ? "available" : "pending",
      },
      {
        key: "plan",
        number: "3",
        title: "Generar plan",
        note: hasGeneratedPlan ? "Ya existen tareas ligadas al plan de trabajo." : "Genera tareas desde las partidas del presupuesto.",
        statusLabel: hasGeneratedPlan ? "Completado" : budget ? "Siguiente" : "Pendiente",
        tone: hasGeneratedPlan ? "success" : budget ? "warning" : "neutral",
        state: hasGeneratedPlan ? "complete" : budget ? "current" : "pending",
      },
      {
        key: "schedule",
        number: "4",
        title: "Configurar fechas y responsables",
        note: hasGeneratedPlan ? "Asigna fechas, responsables y dependencias desde Plan de trabajo." : "Se habilita despues de generar el plan.",
        statusLabel: hasGeneratedPlan ? "Siguiente" : "Posterior",
        tone: hasGeneratedPlan ? "warning" : "neutral",
        state: hasGeneratedPlan ? "current" : "upcoming",
      },
      {
        key: "baseline",
        number: "5",
        title: "Crear linea base",
        note: activeBaseline
          ? "El estado actual quedó guardado como referencia de control."
          : !budget
            ? "Primero configura un presupuesto detallado."
            : !hasGeneratedPlan
              ? "Genera tareas y configura el cronograma antes de validar."
              : "Valida el cronograma y crea la referencia de control explícitamente.",
        statusLabel: activeBaseline ? "Creada" : !budget || !hasGeneratedPlan ? "Bloqueado" : baselineReadiness?.ready ? "Listo" : "Requiere revisión",
        tone: activeBaseline || baselineReadiness?.ready ? "success" : !budget || !hasGeneratedPlan ? "neutral" : "warning",
        state: activeBaseline ? "complete" : !budget || !hasGeneratedPlan ? "upcoming" : "current",
      },
    ]
  ), [activeBaseline, baselineReadiness?.ready, budget, hasGeneratedPlan]);

  async function loadBudgetTab({ background = false } = {}) {
    if (!token || !empresaId || !projectId) {
      return;
    }
    if (!background) {
      setLoading(true);
    }
    setLoadErrors(defaultLoadErrors);
    try {
      const [budgetResult, costsResult, vsActualResult, materialsResult, membersResult, importSessionsResult] = await Promise.allSettled([
        getPmProjectBudget({ projectId, token, empresaId }),
        getPmProjectCosts({ projectId, token, empresaId }),
        getPmProjectBudgetVsActual({ projectId, token, empresaId }),
        getMaterials({ token, empresaId, filters: { activo: true, limit: 200, offset: 0 } }),
        listPmProjectMembers({ projectId, token, empresaId }),
        listPmBudgetImports({ projectId, token, empresaId }),
      ]);

      const nextLoadErrors = { ...defaultLoadErrors };

      if (budgetResult.status === "fulfilled") {
        const budgetResponse = budgetResult.value;
        setBundle(budgetResponse);
        setSelectedItemId((current) => {
          const nextItems = budgetResponse?.budget?.items?.filter((item) => item.activo) ?? [];
          if (current && nextItems.some((item) => item.id === current)) {
            return current;
          }
          return nextItems.find((item) => item.tipo === "partida")?.id ?? nextItems[0]?.id ?? null;
        });
      } else {
        nextLoadErrors.budget = getErrorMessage(
          budgetResult.reason,
          "No se pudo cargar la estructura del presupuesto detallado.",
        );
        if (!background) {
          setBundle(null);
        }
      }

      if (costsResult.status === "fulfilled") {
        setBudgetSummary(costsResult.value);
      } else {
        nextLoadErrors.costs = getErrorMessage(
          costsResult.reason,
          "No se pudo cargar el resumen de costos del proyecto.",
        );
        if (!background) {
          setBudgetSummary(null);
        }
      }

      if (vsActualResult.status === "fulfilled") {
        setBudgetVsActual(vsActualResult.value);
      } else {
        nextLoadErrors.vsActual = getErrorMessage(
          vsActualResult.reason,
          "No se pudo cargar el comparativo real del presupuesto.",
        );
        if (!background) {
          setBudgetVsActual(null);
        }
      }

      if (materialsResult.status === "fulfilled") {
        setMaterialsCatalog(materialsResult.value?.items ?? []);
      } else {
        nextLoadErrors.materials = getErrorMessage(
          materialsResult.reason,
          "No se pudo cargar el catálogo de materiales para este presupuesto.",
        );
        if (!background) {
          setMaterialsCatalog([]);
        }
      }

      if (membersResult.status === "fulfilled") {
        setProjectMembers(membersResult.value?.items ?? []);
      } else {
        nextLoadErrors.members = getErrorMessage(
          membersResult.reason,
          "No se pudieron cargar los responsables disponibles del proyecto.",
        );
        if (!background) {
          setProjectMembers([]);
        }
      }

      setBudgetImportSessions(importSessionsResult.status === "fulfilled" && Array.isArray(importSessionsResult.value)
        ? importSessionsResult.value
        : []);

      setLoadErrors(nextLoadErrors);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadBudgetTab();
    refreshBaselineList();
  }, [token, empresaId, projectId]);

  function notifyChanged() {
    onChanged?.();
  }

  async function refreshBaselineList() {
    if (!token || !empresaId || !projectId) return [];
    try {
      const result = await listPmProjectBaselines({ projectId, token, empresaId });
      const rows = Array.isArray(result) ? result : [];
      setBaselineList(rows);
      return rows;
    } catch {
      return baselineList;
    }
  }

  async function handleValidateBaseline() {
    setBaselineDialogOpen(true);
    setBaselineDialogStep("review");
    setBaselineDialogLoading(true);
    setBaselineDialogError("");
    setConfirmDraftBudget(false);
    setCreatedBaseline(null);
    try {
      const readiness = await getPmProjectBaselineReadiness({ projectId, token, empresaId });
      setBaselineReadiness(readiness);
      await refreshBaselineList();
    } catch (requestError) {
      setBaselineDialogError(getErrorMessage(requestError, "No se pudo validar el plan."));
    } finally {
      setBaselineDialogLoading(false);
    }
  }

  useEffect(() => {
    if (loading || !budget?.id || autoSetupActionHandled.current) return;
    if (autoReviewStructure) {
      autoSetupActionHandled.current = true;
      setIsPlanPreviewOpen(true);
      onAutoReviewOpened?.();
    } else if (autoValidateBaseline) {
      autoSetupActionHandled.current = true;
      onAutoValidationOpened?.();
      handleValidateBaseline();
    }
  }, [autoReviewStructure, autoValidateBaseline, budget?.id, loading]);

  async function handleCreateBaseline() {
    if (!baselineReadiness?.ready || !baselineReadiness?.readiness_token || baselineCreating) return;
    if (baselineReadiness?.budget_context?.budget_status === "borrador" && !confirmDraftBudget) return;
    setBaselineCreating(true);
    setBaselineDialogError("");
    try {
      const created = await createPmProjectBaseline({
        projectId,
        token,
        empresaId,
        payload: {
          nombre: baselineName.trim() || "Línea base inicial",
          descripcion: "Creada después de validar el plan operativo.",
          es_principal: true,
          confirm: true,
          expected_readiness_token: baselineReadiness.readiness_token,
          confirm_presupuesto_borrador: confirmDraftBudget,
        },
      });
      setCreatedBaseline(created);
      setBaselineDialogStep("success");
      setBaselineList((current) => [created, ...current.filter((item) => item.id !== created?.id)]);
      setSuccess("Línea base creada.");
      notifyChanged();
      await refreshBaselineList();
    } catch (requestError) {
      const message = getErrorMessage(requestError, "No se pudo crear la línea base.");
      setBaselineDialogError(message);
      if (message.includes("El plan cambió desde la última revisión")) {
        setBaselineReadiness(null);
        setBaselineDialogStep("review");
      }
    } finally {
      setBaselineCreating(false);
    }
  }

  function closeBaselineDialog() {
    if (baselineCreating || baselineDialogLoading) return;
    setBaselineDialogOpen(false);
  }

  function closeBudgetModal() {
    if (saving) {
      return;
    }
    setActiveBudgetModal("");
    setEditingBudget(null);
    setEditingItem(null);
    setEditingMaterial(null);
    setEditingLabor(null);
    setEditingIndirect(null);
    setBudgetForm(defaultBudgetForm);
    setItemForm(defaultItemForm);
    setMaterialForm(defaultMaterialForm);
    setLaborForm(defaultLaborForm);
    setIndirectForm(defaultIndirectForm);
    setItemPlanningExpanded(false);
    setPrerequisiteSearch("");
  }

  function openBudgetModal(type, payload = null, event = null) {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    setError("");
    setSuccess("");

    if (!canEditBudget) {
      setError("No tienes permiso para editar el presupuesto de este proyecto.");
      return;
    }

    if (type !== "budget" && !budget?.id) {
      setError("Primero crea el presupuesto del proyecto.");
      return;
    }

    if ((type === "material" || type === "labor") && !selectedOperationalItem && !payload) {
      setError("Primero crea o selecciona una partida.");
      return;
    }

    setEditingBudget(null);
    setEditingItem(null);
    setEditingMaterial(null);
    setEditingLabor(null);
    setEditingIndirect(null);

    if (type === "budget") {
      const targetBudget = payload ?? budget ?? null;
      setEditingBudget(targetBudget);
      setBudgetForm(buildBudgetForm(targetBudget, targetBudget?.nombre ?? "Presupuesto base"));
      setActiveBudgetModal("budget");
      return;
    }

    if (type === "chapter" || type === "item") {
      const targetItem = payload ?? null;
      const nextItemForm = targetItem
        ? buildItemForm(targetItem)
        : {
          ...defaultItemForm,
          tipo: type === "chapter" ? "capitulo" : "partida",
          parent_id: type === "item" ? chapterOptions[0]?.id ?? "" : "",
        };
      setEditingItem(targetItem);
      setItemForm(nextItemForm);
      setItemPlanningExpanded(Boolean(targetItem ? hasPlanningData(targetItem) : false));
      setPrerequisiteSearch("");
      setActiveBudgetModal(type);
      return;
    }

    if (type === "material") {
      setEditingMaterial(payload ?? null);
      setMaterialForm(payload ? buildMaterialForm(payload) : defaultMaterialForm);
      setActiveBudgetModal("material");
      return;
    }

    if (type === "labor") {
      setEditingLabor(payload ?? null);
      setLaborForm(payload ? buildLaborForm(payload) : defaultLaborForm);
      setActiveBudgetModal("labor");
      return;
    }

    if (type === "indirect") {
      setEditingIndirect(payload ?? null);
      setIndirectForm(payload ? buildIndirectForm(payload) : defaultIndirectForm);
      setActiveBudgetModal("indirect");
    }
  }

  function closeItemModal() {
    closeBudgetModal();
  }

  function closeMaterialModal() {
    closeBudgetModal();
  }

  function closeLaborModal() {
    closeBudgetModal();
  }

  function closeIndirectModal() {
    closeBudgetModal();
  }

  function openCreateBudgetModal(event) {
    openBudgetModal("budget", null, event);
  }

  function openEditBudgetModal(event) {
    openBudgetModal("budget", budget, event);
  }

  function openPlanPreview() {
    if (!budget?.id) {
      return;
    }
    setIsPlanPreviewOpen(true);
  }

  function closePlanPreview() {
    setIsPlanPreviewOpen(false);
  }

  async function handlePlanApplied() {
    await loadBudgetTab({ background: true });
    await onChanged?.();
  }

  function openCreateItemModal(type = "partida", event = null) {
    openBudgetModal(type === "capitulo" ? "chapter" : "item", null, event);
  }

  function openEditItemModal(item, event = null) {
    openBudgetModal(item?.tipo === "capitulo" ? "chapter" : "item", item, event);
  }

  function openCreateMaterialModal(event) {
    openBudgetModal("material", null, event);
  }

  function openEditMaterialModal(component, event = null) {
    openBudgetModal("material", component, event);
  }

  function openCreateLaborModal(event) {
    openBudgetModal("labor", null, event);
  }

  function openEditLaborModal(component, event = null) {
    openBudgetModal("labor", component, event);
  }

  function openCreateIndirectModal(event) {
    openBudgetModal("indirect", null, event);
  }

  function openEditIndirectModal(indirect, event = null) {
    openBudgetModal("indirect", indirect, event);
  }

  function addPrerequisiteToForm(itemId) {
    if (!itemId) {
      return;
    }
    setItemForm((current) => ({
      ...current,
      prerequisite_ids: Array.from(new Set([...(current.prerequisite_ids ?? []), itemId])),
    }));
    setPrerequisiteSearch("");
  }

  function removePrerequisiteFromForm(itemId) {
    setItemForm((current) => ({
      ...current,
      prerequisite_ids: (current.prerequisite_ids ?? []).filter((value) => value !== itemId),
    }));
  }

  async function handleQuickCreateBudget({ useProjectBase = false } = {}) {
    if (!canEditBudget) {
      setError("No tienes permiso para editar el presupuesto de este proyecto.");
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await createPmProjectBudget({
        projectId,
        token,
        empresaId,
        payload: {
          nombre: "Presupuesto base",
          moneda: "MXN",
          indirectos_pct: 0,
          utilidad_pct: 0,
          notas: useProjectBase && Number(project?.presupuesto_estimado ?? 0) > 0
            ? "Inicializado desde el presupuesto base del proyecto."
            : "",
        },
      });
      setSuccess(useProjectBase ? "Presupuesto creado usando el presupuesto base del proyecto." : "Presupuesto creado.");
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo crear el presupuesto."));
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveBudget(event) {
    event.preventDefault();
    if (!canEditBudget) {
      setError("No tienes permiso para editar el presupuesto de este proyecto.");
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      const payload = {
        nombre: budgetForm.nombre.trim() || "Presupuesto base",
        moneda: (budgetForm.moneda || "MXN").trim().toUpperCase(),
        indirectos_pct: numericValue(budgetForm.indirectos_pct),
        utilidad_pct: 0,
        notas: budgetForm.notas.trim() || null,
      };
      if (editingBudget?.id) {
        await updatePmBudget({ budgetId: editingBudget.id, token, empresaId, payload });
        setSuccess("Presupuesto actualizado.");
      } else {
        await createPmProjectBudget({ projectId, token, empresaId, payload });
        setSuccess("Presupuesto creado.");
      }
      closeBudgetModal();
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo guardar el presupuesto."));
    } finally {
      setSaving(false);
    }
  }

  async function handleApproveBudget() {
    if (!canEditBudget) {
      setError("No tienes permiso para aprobar el presupuesto de este proyecto.");
      return;
    }
    if (!budget?.id) {
      return;
    }
    if (activeItems.filter((item) => item.tipo === "partida").length === 0) {
      setError("Agrega al menos una partida antes de aprobar.");
      return;
    }
    if (!window.confirm("Se aprobará el presupuesto activo del proyecto. ¿Continuar?")) {
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await approvePmBudget({ budgetId: budget.id, token, empresaId });
      setSuccess("Presupuesto aprobado.");
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo aprobar el presupuesto."));
    } finally {
      setSaving(false);
    }
  }

  async function handleCancelBudget() {
    if (!canEditBudget) {
      setError("No tienes permiso para cancelar el presupuesto de este proyecto.");
      return;
    }
    if (!budget?.id || !window.confirm("El presupuesto se marcará como cancelado. ¿Continuar?")) {
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await cancelPmBudget({ budgetId: budget.id, token, empresaId });
      setSuccess("Presupuesto cancelado.");
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo cancelar el presupuesto."));
    } finally {
      setSaving(false);
    }
  }

  async function handleRefreshBudget() {
    if (!projectId) {
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await refreshPmProjectBudget({ projectId, token, empresaId });
      setSuccess("Totales del presupuesto actualizados.");
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudieron refrescar los totales."));
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveItem(event) {
    event.preventDefault();
    if (!canEditBudget) {
      setError("No tienes permiso para editar partidas en este proyecto.");
      return;
    }
    if (!budget?.id) {
      setError("Primero crea el presupuesto del proyecto.");
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      const payload = {
        parent_id: itemForm.tipo === "capitulo" ? null : itemForm.parent_id || null,
        codigo: itemForm.codigo.trim() || null,
        nombre: itemForm.nombre.trim(),
        descripcion: itemForm.descripcion.trim() || null,
        tipo: itemForm.tipo,
        unidad: itemForm.tipo === "capitulo" ? null : itemForm.unidad.trim() || null,
        cantidad: itemForm.tipo === "capitulo" ? Math.max(1, numericValue(itemForm.cantidad || 1)) : numericValue(itemForm.cantidad),
        margen_pct: numericValue(itemForm.margen_pct),
        precio_unitario_manual: itemForm.precio_unitario_manual === "" ? null : numericValue(itemForm.precio_unitario_manual),
        fecha_inicio_sugerida: itemForm.fecha_inicio_sugerida || null,
        fecha_fin_sugerida: itemForm.fecha_fin_sugerida || null,
        duracion_dias_sugerida: itemForm.tipo === "capitulo" || itemForm.duracion_dias_sugerida === ""
          ? null
          : Math.max(1, Math.trunc(numericValue(itemForm.duracion_dias_sugerida))),
        responsable_sugerido_usuario_id: itemForm.tipo === "capitulo"
          ? null
          : itemForm.responsable_sugerido_usuario_id || null,
        notas_planificacion: itemForm.notas_planificacion.trim() || null,
        orden: Math.max(0, Math.trunc(numericValue(itemForm.orden))),
      };
      let response;
      if (editingItem?.id) {
        response = await updatePmBudgetItem({ itemId: editingItem.id, token, empresaId, payload });
        setSuccess(editingItem.tipo === "capitulo" ? "Capítulo actualizado." : "Partida actualizada.");
      } else {
        response = await createPmBudgetItem({ budgetId: budget.id, token, empresaId, payload });
        setSuccess(itemForm.tipo === "capitulo" ? "Capítulo agregado." : "Partida agregada.");
      }
      const targetItemId = response?.id ?? editingItem?.id;
      const currentPrerequisites = Array.isArray(editingItem?.prerequisites) ? editingItem.prerequisites : [];
      const currentPrerequisiteIds = new Set(currentPrerequisites.map((entry) => entry.prerequisito_partida_id).filter(Boolean));
      const desiredPrerequisiteIds = itemForm.tipo === "partida"
        ? Array.from(new Set((itemForm.prerequisite_ids ?? []).filter(Boolean)))
        : [];

      for (const prerequisite of currentPrerequisites) {
        if (!desiredPrerequisiteIds.includes(prerequisite.prerequisito_partida_id)) {
          await deletePmBudgetItemPrerequisite({
            itemId: targetItemId,
            prerequisiteId: prerequisite.id,
            token,
            empresaId,
          });
        }
      }

      for (const prerequisiteItemId of desiredPrerequisiteIds) {
        if (!currentPrerequisiteIds.has(prerequisiteItemId)) {
          await createPmBudgetItemPrerequisite({
            itemId: targetItemId,
            token,
            empresaId,
            payload: {
              prerequisito_partida_id: prerequisiteItemId,
              tipo_dependencia: "finish_to_start",
              desfase_dias: 0,
            },
          });
        }
      }

      closeItemModal();
      await loadBudgetTab({ background: true });
      setSelectedItemId(response?.id ?? selectedItemId);
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo guardar la partida."));
    } finally {
      setSaving(false);
    }
  }

  async function handleSpreadsheetCellUpdate(item, field, value) {
    if (!item?.id || !canEditBudget) return;
    setError(""); setSuccess("");
    try {
      await updatePmBudgetItem({ itemId: item.id, token, empresaId, payload: { [field]: value } });
      setSuccess("Cambios guardados.");
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo guardar el cambio."));
      throw requestError;
    }
  }

  async function handlePasteBudgetRows(rows) {
    if (!budget?.id || !canEditBudget) throw new Error("Primero crea un presupuesto editable.");
    setSaving(true); setError(""); setSuccess("");
    try {
      await bulkAddPmBudgetItems({ budgetId: budget.id, token, empresaId, items: rows.map((row, index) => ({
        parent_id: null,
        codigo: row.codigo || null,
        nombre: row.nombre,
        descripcion: null,
        unidad: row.unidad || null,
        cantidad: row.cantidad,
        precio_unitario_manual: row.precio_unitario_manual,
        orden: activeItems.length + index,
      })) });
      setSuccess(`${rows.length} filas agregadas al presupuesto.`);
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudieron agregar todas las filas."));
      throw requestError;
    } finally { setSaving(false); }
  }

  async function handleImportCompleted() {
    await loadBudgetTab({ background: true });
    await onChanged?.();
  }

  async function handleDeactivateItem(item) {
    if (!canEditBudget) {
      setError("No tienes permiso para editar partidas en este proyecto.");
      return;
    }
    if (!item?.id || !window.confirm("La partida se desactivará del presupuesto activo. ¿Continuar?")) {
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await deactivatePmBudgetItem({ itemId: item.id, token, empresaId });
      setSuccess(item.tipo === "capitulo" ? "Capítulo desactivado." : "Partida desactivada.");
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo desactivar la partida."));
    } finally {
      setSaving(false);
    }
  }

  function handleCatalogMaterialChange(materialId) {
    const nextMaterial = materialsCatalog.find((material) => material.id === materialId);
    if (!nextMaterial) {
      setMaterialForm((current) => ({ ...current, material_id: "" }));
      return;
    }
    setMaterialForm((current) => ({
      ...current,
      material_id: nextMaterial.id,
      material_nombre_snapshot: nextMaterial.nombre ?? current.material_nombre_snapshot,
      material_sku_snapshot: nextMaterial.sku ?? current.material_sku_snapshot,
      unidad: nextMaterial.unidad ?? current.unidad,
      costo_unitario: current.costo_unitario === "" ? nextMaterial.costo_promedio_actual ?? nextMaterial.costo_unitario ?? "" : current.costo_unitario,
    }));
  }

  async function handleSaveMaterial(event) {
    event.preventDefault();
    if (!canEditBudget) {
      setError("No tienes permiso para editar materiales presupuestados en este proyecto.");
      return;
    }
    if (!selectedOperationalItem?.id) {
      setError("Primero crea o selecciona una partida.");
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      const payload = {
        material_id: materialForm.material_id || null,
        material_nombre_snapshot: materialForm.material_nombre_snapshot.trim() || null,
        material_sku_snapshot: materialForm.material_sku_snapshot.trim() || null,
        unidad: materialForm.unidad.trim() || null,
        cantidad_por_unidad: numericValue(materialForm.cantidad_por_unidad),
        costo_unitario: materialForm.costo_unitario === "" ? null : numericValue(materialForm.costo_unitario),
        proveedor_nombre_snapshot: materialForm.proveedor_nombre_snapshot.trim() || null,
      };
      if (editingMaterial?.id) {
        await updatePmBudgetItemMaterial({ componentId: editingMaterial.id, token, empresaId, payload });
        setSuccess("Material actualizado.");
      } else {
        await createPmBudgetItemMaterial({ itemId: selectedOperationalItem.id, token, empresaId, payload });
        setSuccess("Material agregado a la partida.");
      }
      closeMaterialModal();
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo guardar el material."));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeactivateMaterial(component) {
    if (!canEditBudget) {
      setError("No tienes permiso para editar materiales presupuestados en este proyecto.");
      return;
    }
    if (!component?.id || !window.confirm("El material se quitará del desglose de costo. ¿Continuar?")) {
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await deactivatePmBudgetItemMaterial({ componentId: component.id, token, empresaId });
      setSuccess("Material quitado de la partida.");
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo quitar el material."));
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveLabor(event) {
    event.preventDefault();
    if (!canEditBudget) {
      setError("No tienes permiso para editar la mano de obra presupuestada en este proyecto.");
      return;
    }
    if (!selectedOperationalItem?.id) {
      setError("Primero crea o selecciona una partida.");
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      const payload = {
        rol: laborForm.rol || null,
        descripcion: laborForm.descripcion.trim() || null,
        horas_por_unidad: numericValue(laborForm.horas_por_unidad),
        tarifa_hora: laborForm.tarifa_hora === "" ? null : numericValue(laborForm.tarifa_hora),
      };
      if (editingLabor?.id) {
        await updatePmBudgetItemLabor({ componentId: editingLabor.id, token, empresaId, payload });
        setSuccess("Mano de obra actualizada.");
      } else {
        await createPmBudgetItemLabor({ itemId: selectedOperationalItem.id, token, empresaId, payload });
        setSuccess("Mano de obra agregada a la partida.");
      }
      closeLaborModal();
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo guardar la mano de obra."));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeactivateLabor(component) {
    if (!canEditBudget) {
      setError("No tienes permiso para editar la mano de obra presupuestada en este proyecto.");
      return;
    }
    if (!component?.id || !window.confirm("La mano de obra se quitará del desglose de costo. ¿Continuar?")) {
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await deactivatePmBudgetItemLabor({ componentId: component.id, token, empresaId });
      setSuccess("Mano de obra quitada de la partida.");
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo quitar la mano de obra."));
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveIndirect(event) {
    event.preventDefault();
    if (!canEditBudget) {
      setError("No tienes permiso para editar costos indirectos en este proyecto.");
      return;
    }
    if (!budget?.id) {
      setError("Primero crea el presupuesto del proyecto.");
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      const payload = {
        nombre: indirectForm.nombre.trim(),
        tipo: indirectForm.tipo,
        porcentaje: indirectForm.tipo === "porcentaje" ? numericValue(indirectForm.porcentaje) : null,
        monto: indirectForm.tipo === "monto" ? numericValue(indirectForm.monto) : 0,
      };
      if (editingIndirect?.id) {
        await updatePmBudgetIndirect({ indirectId: editingIndirect.id, token, empresaId, payload });
        setSuccess("Costo indirecto actualizado.");
      } else {
        await createPmBudgetIndirect({ budgetId: budget.id, token, empresaId, payload });
        setSuccess("Costo indirecto agregado.");
      }
      closeIndirectModal();
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo guardar el costo indirecto."));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeactivateIndirect(indirect) {
    if (!canEditBudget) {
      setError("No tienes permiso para editar costos indirectos en este proyecto.");
      return;
    }
    if (!indirect?.id || !window.confirm("El costo indirecto se quitará del presupuesto activo. ¿Continuar?")) {
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await deactivatePmBudgetIndirect({ indirectId: indirect.id, token, empresaId });
      setSuccess("Costo indirecto desactivado.");
      await loadBudgetTab({ background: true });
      notifyChanged();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "No se pudo desactivar el costo indirecto."));
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className="screen-center">Cargando presupuesto...</div>;
  }

  return (
    <div className="inventory-content-grid pm-budget-stack">
      {(error || success) && (
        <div className={`inventory-form-note ${error ? "inventory-form-note-danger" : "inventory-form-note-success"}`}>
          <strong>{error ? "No se pudo completar la operación" : "Operación completada"}</strong>
          <p className="table-note">{error || success}</p>
        </div>
      )}

      {budgetCalculatedCost > 0 && projectActualCost > budgetCalculatedCost ? (
        <div className="inventory-form-note inventory-form-note-danger">
          <strong>Presupuesto superado</strong>
          <p className="table-note">El costo real ya rebasa el presupuesto detallado del proyecto.</p>
        </div>
      ) : null}

      <section className="pm-budget-guide-flow">
        {budgetGuideSteps.map((step) => (
          <article className={`pm-budget-guide-step is-${step.state}`} key={step.key}>
            <span className="pm-budget-guide-step-index">{step.number}</span>
            <div className="pm-budget-guide-step-copy">
              <strong>{step.title}</strong>
              <span>{step.note}</span>
            </div>
            <StatusBadge tone={step.tone}>{step.statusLabel}</StatusBadge>
            {step.key === "baseline" ? (
              <ActionButton
                disabled={baselineDialogLoading || baselineCreating || !budget || !hasGeneratedPlan}
                onClick={activeBaseline ? onOpenBaseline : handleValidateBaseline}
                type="button"
              >
                {activeBaseline ? "Ver línea base" : "Validar plan"}
              </ActionButton>
            ) : null}
          </article>
        ))}
      </section>

      <DataCard
        actions={(
          <div className="inventory-actions inventory-actions-wrap">
            {!budget ? (
              <>
                <ActionButton disabled={saving || !canEditBudget} icon={<Upload size={16} strokeWidth={1.9} />} onClick={() => setImportWizardOpen(true)} type="button">
                  {pendingBudgetImport ? "Continuar importación" : "Importar Excel"}
                </ActionButton>
                {pendingBudgetImport ? null : (
                <ActionButton disabled={saving || !canEditBudget} icon={<Plus size={16} strokeWidth={1.9} />} onClick={() => handleQuickCreateBudget()} tone="primary" type="button">
                  Crear manualmente
                </ActionButton>
                )}
              </>
            ) : (
              <>
                <ActionButton disabled={saving || !budget} icon={<ClipboardList size={16} strokeWidth={1.9} />} onClick={openPlanPreview} type="button">
                  Revisar estructura
                </ActionButton>
                <ActionButton disabled={!canEditBudget} onClick={openEditBudgetModal} type="button">
                  Editar
                </ActionButton>
                <ActionButton disabled={saving || budget.estatus === "aprobado" || !canEditBudget} onClick={handleApproveBudget} tone="primary" type="button">
                  Aprobar presupuesto
                </ActionButton>
                <ActionButton disabled={saving || budget.estatus === "cancelado" || !canEditBudget} onClick={handleCancelBudget} tone="danger" type="button">
                  Cancelar
                </ActionButton>
              </>
            )}
            <ActionButton disabled={saving || !budget} icon={<RefreshCw size={16} strokeWidth={1.9} />} onClick={handleRefreshBudget} type="button">
              Actualizar totales
            </ActionButton>
          </div>
        )}
        subtitle="Crea el presupuesto y define la base económica del proyecto."
        title="Presupuesto del proyecto"
      >
        {budgetLoadError ? <div className="inventory-inline-error">{normalizePmCopy(budgetLoadError)}</div> : null}
        {!budget && !budgetLoadError ? (
          <EmptyState
            action={(
              <div className="inventory-actions inventory-actions-wrap">
                <ActionButton disabled={saving || !canEditBudget} onClick={() => handleQuickCreateBudget()} tone="primary" type="button">
                  Crear presupuesto detallado
                </ActionButton>
                <ActionButton
                  disabled={saving || !canEditBudget}
                  onClick={() => handleQuickCreateBudget({ useProjectBase: true })}
                  type="button"
                >
                  Usar presupuesto base del proyecto
                </ActionButton>
              </div>
            )}
            compact
            note={`Presupuesto de referencia: ${formatMoney(budgetContext?.reference_budget ?? project?.presupuesto_estimado ?? 0)}. Todavía no existe un presupuesto detallado. Crea capítulos y partidas para construir la base económica del proyecto.`}
            title="Todavía no existe un presupuesto detallado"
          />
        ) : !budget ? (
          <EmptyState
            compact
            note="Intenta actualizar nuevamente para recuperar la estructura del presupuesto."
            title="No se pudo cargar el presupuesto detallado"
          />
        ) : (
          <div className="pm-budget-header-stack">
            <div className="pm-budget-header-grid">
            <div className="pm-project-header-item">
              <span>Nombre</span>
              <strong>{safeDisplayText(budget.nombre)}</strong>
            </div>
            <div className="pm-project-header-item">
              <span>Versión</span>
              <strong>{formatNumber(budget.version ?? 1)}</strong>
            </div>
            <div className="pm-project-header-item">
              <span>Estatus</span>
              <strong>
                <StatusBadge tone={getBudgetStatusTone(budget.estatus)}>
                  {budgetStatusLabels[budget.estatus] ?? safeDisplayText(budget.estatus)}
                </StatusBadge>
              </strong>
            </div>
            <div className="pm-project-header-item">
              <span>Moneda</span>
              <strong>{safeDisplayText(budget.moneda, "MXN")}</strong>
            </div>
            <div className="pm-project-header-item">
              <span>Indirectos base</span>
              <strong>{formatPercent(budget.indirectos_pct ?? 0)}</strong>
            </div>
            <div className="pm-project-header-item">
              <span>Aprobación</span>
              <strong>{budget.aprobado_at ? "Aprobado" : "Pendiente"}</strong>
            </div>
            </div>

            {budget.estatus === "borrador" ? (
              <p className="table-note pm-budget-preview-entry-note">
                Puedes revisar la estructura ahora, pero todavia puede cambiar mientras el presupuesto siga en borrador.
              </p>
            ) : null}
          </div>
        )}
      </DataCard>

      <section className="inventory-metric-grid inventory-metric-grid-6">
        <MetricCard icon={<BadgeDollarSign size={18} strokeWidth={1.9} />} label="Presupuesto base" meta="Referencia del proyecto" tone="neutral" value={formatMoney(projectBudgetBase)} />
        <MetricCard
          icon={<BadgeDollarSign size={18} strokeWidth={1.9} />}
          label="Costo calculado"
          meta={hasDetailedBudget ? "Partidas + indirectos" : "Sin presupuesto detallado"}
          tone="info"
          value={unpriced ? "Sin definir" : formatMoney(budgetCalculatedCost)}
        />
        <MetricCard
          icon={<BadgeDollarSign size={18} strokeWidth={1.9} />}
          label="Precio de venta"
          meta={hasDetailedBudget ? "Total venta" : "Sin presupuesto detallado"}
          tone="success"
          value={formatMoney(budgetSaleTotal)}
        />
        <MetricCard icon={<Calculator size={18} strokeWidth={1.9} />} label="Margen estimado" meta="Venta - costo" tone={budgetEstimatedMargin < 0 ? "danger" : "warning"} value={unpriced ? "Pendiente" : formatMoney(budgetEstimatedMargin)} />
        <MetricCard icon={<Factory size={18} strokeWidth={1.9} />} label="Costo real actual" meta="Materiales + horas" tone="danger" value={formatMoney(projectActualCost)} />
        <MetricCard
          icon={<TriangleAlert size={18} strokeWidth={1.9} />}
          label="Variación contra real"
          meta={hasDetailedBudget ? "Costo calculado - costo real" : "Presupuesto de referencia - costo real"}
          tone={unpriced ? "neutral" : varianceAgainstActual < 0 ? "danger" : "success"}
          value={unpriced ? "Pendiente" : formatMoney(varianceAgainstActual)}
        />
      </section>

      <div className="inventory-content-grid inventory-content-grid-2 pm-budget-workspace">
        <DataCard
          actions={(
            <div className="inventory-actions inventory-actions-wrap">
              {canEditBudget ? (
                <>
                  <ActionButton disabled={!budget} icon={<Plus size={16} strokeWidth={1.9} />} onClick={(event) => openCreateItemModal("capitulo", event)} type="button">
                    Agregar capítulo
                  </ActionButton>
                  <ActionButton disabled={!budget} icon={<Plus size={16} strokeWidth={1.9} />} onClick={(event) => openCreateItemModal("partida", event)} tone="primary" type="button">
                    Agregar partida
                  </ActionButton>
                </>
              ) : null}
            </div>
          )}
          subtitle="Organiza el presupuesto por capítulos y partidas."
          title="Estructura del presupuesto"
        >
          {!budget && !budgetLoadError ? (
            <EmptyState
              action={canEditBudget ? <div className="inventory-actions inventory-actions-wrap">{pendingBudgetImport
                ? <ActionButton onClick={() => setImportWizardOpen(true)} tone="primary" type="button">Continuar revisión</ActionButton>
                : <><ActionButton onClick={() => setImportWizardOpen(true)} type="button">Importar Excel</ActionButton><ActionButton onClick={() => handleQuickCreateBudget()} tone="primary" type="button">Crear manualmente</ActionButton></>}</div> : null}
              compact
              note={pendingBudgetImport ? "Hay una importación pendiente. Continúa la revisión guardada antes de iniciar otra." : "Todavía no existe un presupuesto detallado. Puedes capturarlo en Capella o importar el Excel que ya utilizas."}
              title={pendingBudgetImport ? "Importación pendiente" : "Sin presupuesto detallado"}
            />
          ) : !budget ? (
            <EmptyState compact note="Intenta actualizar nuevamente." title="No se pudo cargar la estructura" />
          ) : activeItems.length === 0 ? (
            <EmptyState
              action={canEditBudget ? (
                <div className="inventory-actions inventory-actions-wrap">
                  <ActionButton onClick={(event) => openCreateItemModal("capitulo", event)} type="button">
                    Agregar capítulo
                  </ActionButton>
                  <ActionButton onClick={(event) => openCreateItemModal("partida", event)} tone="primary" type="button">
                    Agregar primera partida
                  </ActionButton>
                </div>
              ) : null}
              compact
              note="Todavía no hay capítulos ni partidas."
              title="Sin estructura"
            />
          ) : (
            <>
              <div className="pm-budget-view-switch" role="tablist" aria-label="Vista de presupuesto">
                <button aria-selected={budgetViewMode === "spreadsheet"} className={budgetViewMode === "spreadsheet" ? "is-active" : ""} onClick={() => setBudgetViewMode("spreadsheet")} role="tab" type="button">Presupuesto</button>
                <button aria-selected={budgetViewMode === "tree"} className={budgetViewMode === "tree" ? "is-active" : ""} onClick={() => setBudgetViewMode("tree")} role="tab" type="button">Estructura</button>
              </div>
              {budgetViewMode === "spreadsheet" ? (
                <PMBudgetSpreadsheetTable canEdit={canEditBudget} chapters={chapterOptions} items={activeItems} onPasteRows={handlePasteBudgetRows} onSelectItem={setSelectedItemId} onUpdateCell={handleSpreadsheetCellUpdate} />
              ) : <div className="pm-budget-tree">
              {budgetTree.chapters.map(({ chapter, items: chapterItems }) => {
                const chapterTotals = getChapterDisplayTotals(chapter, chapterItems);
                return (
                <div className="pm-budget-tree-group" key={chapter.id}>
                  <div className={`pm-budget-tree-node is-chapter ${selectedBudgetItem?.id === chapter.id ? "is-selected" : ""}`}>
                    <button className="pm-budget-tree-button" onClick={() => setSelectedItemId(chapter.id)} type="button">
                      <div className="pm-budget-tree-copy">
                        <strong>{safeDisplayText(chapter.codigo ? `${chapter.codigo} · ${chapter.nombre}` : chapter.nombre)}</strong>
                        <span>{itemTypeLabels[chapter.tipo]}</span>
                        <span className="pm-budget-tree-summary">
                          Costo {formatMoney(chapterTotals.cost)} · Venta {formatMoney(chapterTotals.sale)} · Margen {formatMoney(chapterTotals.margin)}
                        </span>
                      </div>
                    </button>
                    {canEditBudget ? (
                      <div className="table-actions">
                        <ActionButton onClick={(event) => openEditItemModal(chapter, event)} size="sm" type="button">
                          Editar
                        </ActionButton>
                        <ActionButton onClick={() => handleDeactivateItem(chapter)} size="sm" tone="danger" type="button">
                          Desactivar
                        </ActionButton>
                      </div>
                    ) : null}
                  </div>

                  {chapterItems.length === 0 ? (
                    <div className="pm-budget-tree-empty">Este capítulo todavía no tiene partidas.</div>
                  ) : (
                    <div className="pm-budget-tree-children">
                      {chapterItems.map((item) => (
                        <div className={`pm-budget-tree-node ${selectedBudgetItem?.id === item.id ? "is-selected" : ""}`} key={item.id}>
                          <button className="pm-budget-tree-button" onClick={() => setSelectedItemId(item.id)} type="button">
                            <div className="pm-budget-tree-copy">
                              <strong>{safeDisplayText(item.codigo ? `${item.codigo} · ${item.nombre}` : item.nombre)}</strong>
                              <span>
                                Cantidad {formatNumber(item.cantidad ?? 0)} · Unidad {safeDisplayText(item.unidad, "Sin unidad")}
                              </span>
                              <span className="pm-budget-tree-summary">
                                Costo {formatMoney(getBudgetItemTotals(item).cost)} · Venta {formatMoney(getBudgetItemTotals(item).sale)} · Margen {formatMoney(getBudgetItemTotals(item).margin)}
                              </span>
                            </div>
                            <StatusBadge tone={getItemTypeTone(item.tipo)}>{itemTypeLabels[item.tipo] ?? safeDisplayText(item.tipo)}</StatusBadge>
                          </button>
                          {canEditBudget ? (
                            <div className="table-actions">
                              <ActionButton onClick={(event) => openEditItemModal(item, event)} size="sm" type="button">
                                Editar
                              </ActionButton>
                              <ActionButton onClick={() => handleDeactivateItem(item)} size="sm" tone="danger" type="button">
                                Desactivar
                              </ActionButton>
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                );
              })}

              {budgetTree.looseItems.length > 0 ? (
                <div className="pm-budget-tree-group">
                  <div className="pm-budget-tree-group-label">Partidas sin capítulo</div>
                  <div className="pm-budget-tree-children">
                    {budgetTree.looseItems.map((item) => (
                      <div className={`pm-budget-tree-node ${selectedBudgetItem?.id === item.id ? "is-selected" : ""}`} key={item.id}>
                        <button className="pm-budget-tree-button" onClick={() => setSelectedItemId(item.id)} type="button">
                          <div className="pm-budget-tree-copy">
                            <strong>{safeDisplayText(item.codigo ? `${item.codigo} · ${item.nombre}` : item.nombre)}</strong>
                            <span>
                              Cantidad {formatNumber(item.cantidad ?? 0)} · Unidad {safeDisplayText(item.unidad, "Sin unidad")}
                            </span>
                            <span className="pm-budget-tree-summary">
                              Costo {formatMoney(getBudgetItemTotals(item).cost)} · Venta {formatMoney(getBudgetItemTotals(item).sale)} · Margen {formatMoney(getBudgetItemTotals(item).margin)}
                            </span>
                          </div>
                        </button>
                        {canEditBudget ? (
                          <div className="table-actions">
                            <ActionButton onClick={(event) => openEditItemModal(item, event)} size="sm" type="button">
                              Editar
                            </ActionButton>
                            <ActionButton onClick={() => handleDeactivateItem(item)} size="sm" tone="danger" type="button">
                              Desactivar
                            </ActionButton>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
              </div>}
            </>
          )}
        </DataCard>

        <div className="pm-budget-side-stack">
          <DataCard
          actions={(
            <div className="inventory-actions inventory-actions-wrap">
              {canEditBudget ? (
                <>
                  <ActionButton disabled={!selectedOperationalItem} icon={<Plus size={16} strokeWidth={1.9} />} onClick={openCreateMaterialModal} type="button">
                    Agregar material
                  </ActionButton>
                  <ActionButton disabled={!selectedOperationalItem} icon={<Plus size={16} strokeWidth={1.9} />} onClick={openCreateLaborModal} tone="primary" type="button">
                    Agregar mano de obra
                  </ActionButton>
                </>
              ) : null}
              </div>
            )}
            subtitle={selectedOperationalItem
              ? "Agrega los materiales y la mano de obra necesarios para calcular el costo unitario. También conocido como APU."
              : "Selecciona una partida para revisar su desglose de costo."}
            title={selectedOperationalItem ? `Desglose de costos de la partida · ${safeDisplayText(selectedOperationalItem.nombre)}` : "Desglose de costos de la partida"}
          >
            {!budget && !budgetLoadError ? (
              <EmptyState compact note="Primero crea el presupuesto del proyecto." title="Sin presupuesto" />
            ) : !budget ? (
              <EmptyState compact note="Intenta actualizar nuevamente." title="No se pudo cargar el presupuesto" />
            ) : !selectedOperationalItem ? (
              <EmptyState
                action={canEditBudget ? (
                  <ActionButton onClick={(event) => openCreateItemModal("partida", event)} tone="primary" type="button">
                    Agregar partida
                  </ActionButton>
                ) : null}
                compact
                note="Selecciona una partida para agregar materiales y mano de obra."
                title="Sin partida seleccionada"
              />
            ) : (
              <div className="pm-budget-apu-stack">
                <div className="inventory-metric-grid inventory-metric-grid-3">
                  <MetricCard icon={<PackageOpen size={18} strokeWidth={1.9} />} label="Costo unitario" meta="Materiales + mano de obra" tone="info" value={formatMoney(selectedOperationalItem.costo_unitario ?? 0)} />
                  <MetricCard icon={<BadgeDollarSign size={18} strokeWidth={1.9} />} label="Precio unitario" meta="Venta por unidad" tone="success" value={formatMoney(selectedOperationalItem.precio_unitario ?? 0)} />
                  <MetricCard icon={<Calculator size={18} strokeWidth={1.9} />} label="Margen aplicado (%)" meta="Porcentaje configurado" tone="warning" value={formatPercent(selectedOperationalItem.margen_pct ?? 0)} />
                  <MetricCard icon={<BadgeDollarSign size={18} strokeWidth={1.9} />} label="Margen en pesos" meta="Venta - costo" tone={selectedOperationalItemMarginAmount < 0 ? "danger" : "success"} value={numericValue(selectedOperationalItem.subtotal_costo) === 0 ? "Pendiente" : formatMoney(selectedOperationalItemMarginAmount)} />
                  <MetricCard icon={<ClipboardList size={18} strokeWidth={1.9} />} label="Cantidad" meta="Volumen de partida" tone="neutral" value={formatNumber(selectedOperationalItem.cantidad ?? 0)} />
                  <MetricCard icon={<Factory size={18} strokeWidth={1.9} />} label="Costo de la partida" meta="Cantidad × costo unitario" tone="info" value={formatMoney(selectedOperationalItem.subtotal_costo ?? 0)} />
                  <MetricCard icon={<BadgeDollarSign size={18} strokeWidth={1.9} />} label="Venta de la partida" meta="Cantidad × precio unitario" tone="success" value={formatMoney(selectedOperationalItem.subtotal_venta ?? 0)} />
                </div>

                <DataCard subtitle="Materiales requeridos por unidad de esta partida." title="Materiales de la partida">
                  {(selectedOperationalItem.materials?.length ?? 0) === 0 ? (
                    <EmptyState compact note="Sin materiales en esta partida." title="Sin materiales" />
                  ) : (
                    <DataTable className="pm-mobile-rows" columns={["Material", "Cantidad por unidad", "Costo unitario", "Total", "Acciones"]}>
                      <tbody>
                        {selectedOperationalItem.materials.map((component) => (
                          <tr key={component.id}>
                            <td data-label="Material">
                              <div className="inventory-cell-main">{safeDisplayText(component.material_nombre_snapshot)}</div>
                              <div className="inventory-cell-sub">{safeDisplayText(component.material_sku_snapshot, "Sin SKU")}</div>
                            </td>
                            <td data-label="Cantidad por unidad">{formatNumber(component.cantidad_por_unidad ?? 0)}</td>
                            <td data-label="Costo unitario">{formatMoney(component.costo_unitario ?? 0)}</td>
                            <td data-label="Total">{formatMoney(component.costo_total ?? 0)}</td>
                            <td data-label="Acciones">
                              {canEditBudget ? (
                                <div className="table-actions">
                                  <ActionButton onClick={(event) => openEditMaterialModal(component, event)} size="sm" type="button">
                                    Editar
                                  </ActionButton>
                                  <ActionButton onClick={() => handleDeactivateMaterial(component)} size="sm" tone="danger" type="button">
                                    Quitar
                                  </ActionButton>
                                </div>
                              ) : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </DataTable>
                  )}
                </DataCard>

                <DataCard subtitle="Horas y tarifa estimadas por unidad de esta partida." title="Mano de obra de la partida">
                  {(selectedOperationalItem.labor_components?.length ?? 0) === 0 ? (
                    <EmptyState compact note="Sin mano de obra en esta partida." title="Sin mano de obra" />
                  ) : (
                    <DataTable className="pm-mobile-rows" columns={["Rol / descripción", "Horas por unidad", "Tarifa por hora", "Total", "Acciones"]}>
                      <tbody>
                        {selectedOperationalItem.labor_components.map((component) => (
                          <tr key={component.id}>
                            <td data-label="Rol / descripción">
                              <div className="inventory-cell-main">{safeDisplayText(component.rol, "Sin rol")}</div>
                              <div className="inventory-cell-sub">{safeDisplayText(component.descripcion, "Sin descripción")}</div>
                            </td>
                            <td data-label="Horas por unidad">{formatNumber(component.horas_por_unidad ?? 0)}</td>
                            <td data-label="Tarifa por hora">{formatMoney(component.tarifa_hora ?? 0)}</td>
                            <td data-label="Total">{formatMoney(component.costo_total ?? 0)}</td>
                            <td data-label="Acciones">
                              {canEditBudget ? (
                                <div className="table-actions">
                                  <ActionButton onClick={(event) => openEditLaborModal(component, event)} size="sm" type="button">
                                    Editar
                                  </ActionButton>
                                  <ActionButton onClick={() => handleDeactivateLabor(component)} size="sm" tone="danger" type="button">
                                    Quitar
                                  </ActionButton>
                                </div>
                              ) : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </DataTable>
                  )}
                </DataCard>
              </div>
            )}
          </DataCard>

          <DataCard
          actions={(
            canEditBudget ? (
              <ActionButton disabled={!budget} icon={<Plus size={16} strokeWidth={1.9} />} onClick={openCreateIndirectModal} tone="primary" type="button">
                Agregar indirecto
              </ActionButton>
            ) : null
          )}
            subtitle="Agrega gastos generales del proyecto: administración, fletes, supervisión, herramientas, viáticos u otros."
            title="Costos indirectos"
          >
            {(indirects?.length ?? 0) === 0 ? (
              <EmptyState compact note="Sin costos indirectos." title="Sin costos indirectos" />
            ) : (
              <DataTable className="pm-mobile-rows" columns={["Concepto", "Tipo", "Valor", "Monto calculado", "Acciones"]}>
                <tbody>
                  {indirects.map((indirect) => (
                    <tr key={indirect.id}>
                      <td data-label="Concepto">{safeDisplayText(indirect.nombre)}</td>
                      <td data-label="Tipo">{indirectTypeLabels[indirect.tipo] ?? safeDisplayText(indirect.tipo)}</td>
                      <td data-label="Valor">{indirect.tipo === "porcentaje" ? formatPercent(indirect.porcentaje ?? 0) : formatMoney(indirect.monto ?? 0)}</td>
                      <td data-label="Monto calculado">{formatMoney(indirect.monto ?? 0)}</td>
                      <td data-label="Acciones">
                        {canEditBudget ? (
                          <div className="table-actions">
                            <ActionButton onClick={(event) => openEditIndirectModal(indirect, event)} size="sm" type="button">
                              Editar
                            </ActionButton>
                            <ActionButton onClick={() => handleDeactivateIndirect(indirect)} size="sm" tone="danger" type="button">
                              Quitar
                            </ActionButton>
                          </div>
                        ) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            )}
          </DataCard>

          <DataCard subtitle="Compara presupuesto detallado contra costos reales acumulados del proyecto." title="Comparativo real">
            {costsLoadError ? <div className="inventory-inline-error">{normalizePmCopy(costsLoadError)}</div> : null}
            <div className="pm-detail-list">
              <div className="pm-detail-list-item">
                <div>
                  <strong>{hasDetailedBudget ? "Presupuesto detallado" : "Presupuesto de referencia"}</strong>
                  <span>{hasDetailedBudget ? "Fuente económica activa del proyecto" : "Referencia guardada en el proyecto"}</span>
                </div>
                <strong>{formatMoney(hasDetailedBudget ? budgetCalculatedCost : budgetContext?.reference_budget ?? projectBudgetBase)}</strong>
              </div>
              <div className="pm-detail-list-item">
                <div>
                  <strong>Costo calculado</strong>
                  <span>{hasDetailedBudget ? "Presupuesto detallado activo" : "Presupuesto de referencia"}</span>
                </div>
                <strong>{unpriced ? "Sin definir" : formatMoney(comparisonBudget)}</strong>
              </div>
              <div className="pm-detail-list-item">
                <div>
                  <strong>Real materiales</strong>
                  <span>Consumo acumulado</span>
                </div>
                <strong>{formatMoney(vsActual?.costo_materiales_real ?? 0)}</strong>
              </div>
              <div className="pm-detail-list-item">
                <div>
                  <strong>Real horas</strong>
                  <span>Labor acumulada</span>
                </div>
                <strong>{formatMoney(vsActual?.costo_horas_real ?? 0)}</strong>
              </div>
              <div className="pm-detail-list-item">
                <div>
                  <strong>Real total</strong>
                  <span>Materiales + horas</span>
                </div>
                <strong>{formatMoney(vsActual?.costo_real_total ?? 0)}</strong>
              </div>
              <div className="pm-detail-list-item">
                <div>
                  <strong>Variación</strong>
                  <span>{hasDetailedBudget ? "Costo calculado - costo real" : "Referencia - costo real"}</span>
                </div>
                <strong>{unpriced ? "Pendiente" : formatMoney(varianceAgainstActual)}</strong>
              </div>
              <div className="pm-detail-list-item">
                <div>
                  <strong>Consumo del presupuesto</strong>
                  <span>Porcentaje usado hasta hoy</span>
                </div>
                <strong>{unpriced ? "Pendiente" : formatPercent(vsActual?.porcentaje_consumido ?? 0)}</strong>
              </div>
            </div>
          </DataCard>
        </div>
      </div>

      <ModalShell
        footer={(
          <div className="inventory-actions inventory-actions-wrap">
            <ActionButton disabled={saving} onClick={closeBudgetModal} type="button">
              Cancelar
            </ActionButton>
            <ActionButton disabled={saving} form="pm-budget-form" tone="primary" type="submit">
              {saving ? "Guardando..." : editingBudget ? "Guardar cambios" : "Crear presupuesto"}
            </ActionButton>
          </div>
        )}
        onClose={closeBudgetModal}
        open={activeBudgetModal === "budget"}
        subtitle="Crea el presupuesto del proyecto y define moneda, margen e indirectos generales."
        title={editingBudget ? "Editar presupuesto" : "Crear presupuesto"}
      >
        <form className="inventory-modal-form" id="pm-budget-form" onSubmit={handleSaveBudget}>
          <FormGrid columns={2}>
            <Field label="Nombre del presupuesto">
              <input
                onChange={(event) => setBudgetForm((current) => ({ ...current, nombre: event.target.value }))}
                required
                value={budgetForm.nombre}
              />
            </Field>
            <Field label="Moneda">
              <input
                maxLength={8}
                onChange={(event) => setBudgetForm((current) => ({ ...current, moneda: event.target.value }))}
                value={budgetForm.moneda}
              />
            </Field>
            <Field label="Indirectos generales %">
              <input
                min="0"
                onChange={(event) => setBudgetForm((current) => ({ ...current, indirectos_pct: event.target.value }))}
                step="0.01"
                type="number"
                value={budgetForm.indirectos_pct}
              />
            </Field>
            <Field label="Notas">
              <textarea
                onChange={(event) => setBudgetForm((current) => ({ ...current, notas: event.target.value }))}
                rows={4}
                value={budgetForm.notas}
              />
            </Field>
          </FormGrid>
        </form>
      </ModalShell>

      <ModalShell
        footer={(
          <div className="inventory-actions inventory-actions-wrap">
            <ActionButton disabled={saving} onClick={closeItemModal} type="button">
              Cancelar
            </ActionButton>
            <ActionButton disabled={saving} form="pm-budget-item-form" tone="primary" type="submit">
              {saving ? "Guardando..." : editingItem ? "Guardar cambios" : itemForm.tipo === "capitulo" ? "Crear capítulo" : "Crear partida"}
            </ActionButton>
          </div>
        )}
        onClose={closeItemModal}
        open={activeBudgetModal === "chapter" || activeBudgetModal === "item"}
        subtitle={itemModalSubtitle}
        title={itemModalTitle}
      >
        <form className="inventory-modal-form" id="pm-budget-item-form" onSubmit={handleSaveItem}>
          {editingItem?.linked_task_id ? (
            <div className="inventory-form-note inventory-form-note-warning">
              <strong>La partida ya tiene una tarea operativa</strong>
              <p className="table-note">
                Esta partida ya esta ligada a {safeDisplayText(editingItem.linked_task_title, "una tarea operativa")}. Los cambios de planificacion no sobrescribiran automaticamente fechas, responsable ni dependencias existentes.
              </p>
            </div>
          ) : null}

          <FormGrid columns={2}>
            <Field label="Tipo">
              <select
                onChange={(event) => setItemForm((current) => ({
                  ...current,
                  tipo: event.target.value,
                  parent_id: event.target.value === "capitulo" ? "" : current.parent_id,
                  unidad: event.target.value === "capitulo" ? "" : current.unidad,
                  duracion_dias_sugerida: event.target.value === "capitulo" ? "" : current.duracion_dias_sugerida,
                  responsable_sugerido_usuario_id: event.target.value === "capitulo" ? "" : current.responsable_sugerido_usuario_id,
                  prerequisite_ids: event.target.value === "capitulo" ? [] : (current.prerequisite_ids ?? []),
                }))}
                value={itemForm.tipo}
              >
                <option value="capitulo">Capítulo</option>
                <option value="partida">Partida</option>
              </select>
            </Field>
            <Field label="Código opcional">
              <input onChange={(event) => setItemForm((current) => ({ ...current, codigo: event.target.value }))} value={itemForm.codigo} />
            </Field>
            <Field label="Capítulo padre">
              <select
                disabled={isChapterForm}
                onChange={(event) => setItemForm((current) => ({ ...current, parent_id: event.target.value }))}
                value={itemForm.parent_id}
              >
                <option value="">Sin capítulo</option>
                {chapterOptions
                  .filter((option) => option.id !== editingItem?.id)
                  .map((option) => (
                    <option key={option.id} value={option.id}>
                      {safeDisplayText(option.codigo ? `${option.codigo} · ${option.nombre}` : option.nombre)}
                    </option>
                  ))}
              </select>
            </Field>
            <Field label={isChapterForm ? "Nombre del capitulo" : "Nombre de la partida"}>
              <input onChange={(event) => setItemForm((current) => ({ ...current, nombre: event.target.value }))} required value={itemForm.nombre} />
            </Field>
            <Field label="Descripción opcional">
              <textarea onChange={(event) => setItemForm((current) => ({ ...current, descripcion: event.target.value }))} rows={4} value={itemForm.descripcion} />
            </Field>
            <Field label="Unidad">
              <input disabled={isChapterForm} onChange={(event) => setItemForm((current) => ({ ...current, unidad: event.target.value }))} value={itemForm.unidad} />
            </Field>
            <Field label="Cantidad">
              <input min="0" onChange={(event) => setItemForm((current) => ({ ...current, cantidad: event.target.value }))} step="0.01" type="number" value={itemForm.cantidad} />
            </Field>
            <Field label="Margen esperado %">
              <input min="0" onChange={(event) => setItemForm((current) => ({ ...current, margen_pct: event.target.value }))} step="0.01" type="number" value={itemForm.margen_pct} />
            </Field>
            <Field label="Precio unitario manual opcional">
              <input min="0" onChange={(event) => setItemForm((current) => ({ ...current, precio_unitario_manual: event.target.value }))} step="0.01" type="number" value={itemForm.precio_unitario_manual} />
            </Field>
            <Field label="Orden">
              <input min="0" onChange={(event) => setItemForm((current) => ({ ...current, orden: event.target.value }))} step="1" type="number" value={itemForm.orden} />
            </Field>
          </FormGrid>

          <section className="pm-budget-planning-card">
            <button
              className="pm-budget-planning-toggle"
              onClick={() => setItemPlanningExpanded((current) => !current)}
              type="button"
            >
              <div className="pm-budget-planning-toggle-copy">
                <strong>{isChapterForm ? "Planificacion objetivo - opcional" : "Planificacion inicial - opcional"}</strong>
                <span>
                  {isChapterForm
                    ? "Estas fechas sirven como referencia para validar las partidas del capitulo. El capitulo no genera una tarea independiente."
                    : "Al generar el plan de trabajo, estos datos se usaran para crear la tarea inicial. Despues podras ajustarlos desde Plan de trabajo o Gantt."}
                </span>
              </div>
              {itemPlanningExpanded ? <ChevronDown size={16} strokeWidth={1.9} /> : <ChevronRight size={16} strokeWidth={1.9} />}
            </button>

            {itemPlanningExpanded ? (
              <div className="pm-budget-planning-body">
                <FormGrid columns={2}>
                  <Field label={isChapterForm ? "Inicio objetivo" : "Inicio sugerido"}>
                    <input
                      onChange={(event) => setItemForm((current) => ({ ...current, fecha_inicio_sugerida: event.target.value }))}
                      type="date"
                      value={itemForm.fecha_inicio_sugerida}
                    />
                  </Field>
                  <Field label={isChapterForm ? "Fin objetivo" : "Fin sugerido"}>
                    <input
                      onChange={(event) => setItemForm((current) => ({ ...current, fecha_fin_sugerida: event.target.value }))}
                      type="date"
                      value={itemForm.fecha_fin_sugerida}
                    />
                  </Field>

                  {!isChapterForm ? (
                    <>
                      <Field label="Duracion estimada (dias)">
                        <input
                          min="1"
                          onChange={(event) => setItemForm((current) => ({ ...current, duracion_dias_sugerida: event.target.value }))}
                          step="1"
                          type="number"
                          value={itemForm.duracion_dias_sugerida}
                        />
                      </Field>
                      <Field label="Responsable sugerido">
                        <select
                          onChange={(event) => setItemForm((current) => ({ ...current, responsable_sugerido_usuario_id: event.target.value }))}
                          value={itemForm.responsable_sugerido_usuario_id}
                        >
                          <option value="">Sin responsable</option>
                          {activeProjectMembers.map((member) => (
                            <option key={member.id} value={member.usuario_id ?? ""}>
                              {formatProjectMemberLabel(member)}
                            </option>
                          ))}
                        </select>
                      </Field>
                    </>
                  ) : null}

                  <Field label="Notas de planificacion">
                    <textarea
                      onChange={(event) => setItemForm((current) => ({ ...current, notas_planificacion: event.target.value }))}
                      rows={3}
                      value={itemForm.notas_planificacion}
                    />
                  </Field>
                </FormGrid>

                {!isChapterForm ? (
                  <div className="pm-budget-prerequisite-picker">
                    <div className="pm-budget-prerequisite-head">
                      <strong>Requisitos previos</strong>
                      <span>Selecciona otras partidas del mismo presupuesto que deban completarse antes.</span>
                    </div>

                    {selectedPrerequisiteOptions.length ? (
                      <div className="pm-budget-chip-list">
                        {selectedPrerequisiteOptions.map((option) => (
                          <div className="pm-budget-chip" key={option.id}>
                            <div className="pm-budget-chip-copy">
                              <strong>{option.label}</strong>
                              <span>{option.chapterLabel}</span>
                            </div>
                            <button onClick={() => removePrerequisiteFromForm(option.id)} type="button">
                              Quitar
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="table-note">No hay requisitos previos seleccionados.</p>
                    )}

                    {prerequisiteCatalog.length === 0 ? (
                      <p className="table-note">Agrega otras partidas para poder definir requisitos previos.</p>
                    ) : (
                      <>
                        <Field label="Buscar partida">
                          <input
                            onChange={(event) => setPrerequisiteSearch(event.target.value)}
                            placeholder="Codigo, nombre o capitulo"
                            value={prerequisiteSearch}
                          />
                        </Field>
                        <div className="pm-budget-prerequisite-results">
                          {filteredPrerequisiteOptions.length ? (
                            filteredPrerequisiteOptions.slice(0, 8).map((option) => (
                              <button
                                className="pm-budget-prerequisite-option"
                                key={option.id}
                                onClick={() => addPrerequisiteToForm(option.id)}
                                type="button"
                              >
                                <strong>{option.label}</strong>
                                <span>{option.chapterLabel}</span>
                              </button>
                            ))
                          ) : (
                            <p className="table-note">No hay partidas disponibles con ese filtro.</p>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        </form>
      </ModalShell>

      <ModalShell
        footer={(
          <div className="inventory-actions inventory-actions-wrap">
            <ActionButton disabled={saving} onClick={closeMaterialModal} type="button">
              Cancelar
            </ActionButton>
            <ActionButton disabled={saving} form="pm-budget-material-form" tone="primary" type="submit">
              {saving ? "Guardando..." : editingMaterial ? "Guardar cambios" : "Agregar material"}
            </ActionButton>
          </div>
        )}
        onClose={closeMaterialModal}
        open={activeBudgetModal === "material"}
        subtitle="Agrega materiales necesarios para calcular el costo unitario de la partida."
        title={editingMaterial ? "Editar material" : "Agregar material"}
      >
        <form className="inventory-modal-form" id="pm-budget-material-form" onSubmit={handleSaveMaterial}>
          <FormGrid columns={2}>
            <Field label="Buscar material del catálogo">
              <select onChange={(event) => handleCatalogMaterialChange(event.target.value)} value={materialForm.material_id}>
                <option value="">Captura manual</option>
                {materialsCatalog.map((material) => (
                  <option key={material.id} value={material.id}>
                    {safeDisplayText(material.sku ? `${material.sku} · ${material.nombre}` : material.nombre)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Nombre del material">
              <input
                onChange={(event) => setMaterialForm((current) => ({ ...current, material_nombre_snapshot: event.target.value }))}
                required={!materialForm.material_id}
                value={materialForm.material_nombre_snapshot}
              />
            </Field>
            <Field label="SKU opcional">
              <input onChange={(event) => setMaterialForm((current) => ({ ...current, material_sku_snapshot: event.target.value }))} value={materialForm.material_sku_snapshot} />
            </Field>
            <Field label="Unidad">
              <input onChange={(event) => setMaterialForm((current) => ({ ...current, unidad: event.target.value }))} value={materialForm.unidad} />
            </Field>
            <Field label="Cantidad por unidad">
              <input min="0" onChange={(event) => setMaterialForm((current) => ({ ...current, cantidad_por_unidad: event.target.value }))} step="0.0001" type="number" value={materialForm.cantidad_por_unidad} />
            </Field>
            <Field label="Costo unitario">
              <input min="0" onChange={(event) => setMaterialForm((current) => ({ ...current, costo_unitario: event.target.value }))} step="0.0001" type="number" value={materialForm.costo_unitario} />
            </Field>
            <Field label="Proveedor opcional">
              <input onChange={(event) => setMaterialForm((current) => ({ ...current, proveedor_nombre_snapshot: event.target.value }))} value={materialForm.proveedor_nombre_snapshot} />
            </Field>
          </FormGrid>
        </form>
      </ModalShell>

      <ModalShell
        footer={(
          <div className="inventory-actions inventory-actions-wrap">
            <ActionButton disabled={saving} onClick={closeLaborModal} type="button">
              Cancelar
            </ActionButton>
            <ActionButton disabled={saving} form="pm-budget-labor-form" tone="primary" type="submit">
              {saving ? "Guardando..." : editingLabor ? "Guardar cambios" : "Agregar mano de obra"}
            </ActionButton>
          </div>
        )}
        onClose={closeLaborModal}
        open={activeBudgetModal === "labor"}
        subtitle="Agrega horas estimadas y tarifa para calcular el costo unitario de la partida."
        title={editingLabor ? "Editar mano de obra" : "Agregar mano de obra"}
      >
        <form className="inventory-modal-form" id="pm-budget-labor-form" onSubmit={handleSaveLabor}>
          <FormGrid columns={2}>
            <Field label="Rol o perfil">
              <select onChange={(event) => setLaborForm((current) => ({ ...current, rol: event.target.value }))} value={laborForm.rol}>
                <option value="">Sin rol</option>
                {pmRateRoleOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Descripción">
              <input onChange={(event) => setLaborForm((current) => ({ ...current, descripcion: event.target.value }))} value={laborForm.descripcion} />
            </Field>
            <Field label="Horas por unidad">
              <input min="0" onChange={(event) => setLaborForm((current) => ({ ...current, horas_por_unidad: event.target.value }))} step="0.0001" type="number" value={laborForm.horas_por_unidad} />
            </Field>
            <Field label="Tarifa por hora">
              <input min="0" onChange={(event) => setLaborForm((current) => ({ ...current, tarifa_hora: event.target.value }))} step="0.0001" type="number" value={laborForm.tarifa_hora} />
            </Field>
          </FormGrid>
        </form>
      </ModalShell>

      <ModalShell
        footer={(
          <div className="inventory-actions inventory-actions-wrap">
            <ActionButton disabled={baselineCreating || baselineDialogLoading} onClick={closeBaselineDialog} type="button">
              {baselineDialogStep === "success" ? "Cerrar" : "Cancelar"}
            </ActionButton>
            {baselineDialogStep === "review" && !baselineReadiness?.blocking_issues?.length ? (
              <ActionButton
                disabled={baselineDialogLoading || baselineCreating || !baselineReadiness?.ready || (baselineReadiness?.budget_context?.budget_status === "borrador" && !confirmDraftBudget)}
                onClick={() => setBaselineDialogStep("confirm")}
                tone="primary"
                type="button"
              >
                Continuar
              </ActionButton>
            ) : null}
            {baselineDialogStep === "review" && baselineReadiness?.blocking_issues?.length ? (
              <ActionButton disabled={baselineCreating || baselineDialogLoading} onClick={() => {
                closeBaselineDialog();
                if (baselineReadiness.recommended_next_step === "configure_budget") return;
                if (baselineReadiness.blocking_issues.some((issue) => issue.code === "open_alert")) {
                  onOpenOverview?.();
                  return;
                }
                onOpenWorkPlan?.();
              }} type="button">
                {baselineReadiness.recommended_next_step === "configure_budget"
                  ? "Revisar presupuesto"
                  : baselineReadiness.blocking_issues.some((issue) => issue.code === "open_alert")
                    ? "Ir a Vista general"
                    : "Ir a Plan de trabajo"}
              </ActionButton>
            ) : null}
            {baselineDialogStep === "confirm" ? (
              <ActionButton disabled={baselineCreating || !baselineReadiness?.readiness_token} onClick={handleCreateBaseline} tone="primary" type="button">
                {baselineCreating ? "Creando..." : "Crear línea base"}
              </ActionButton>
            ) : null}
            {baselineDialogStep === "success" && createdBaseline?.id ? (
              <ActionButton disabled={baselineCreating} onClick={() => { closeBaselineDialog(); onOpenBaseline?.(); }} tone="primary" type="button">
                Ver línea base
              </ActionButton>
            ) : null}
          </div>
        )}
        onClose={closeBaselineDialog}
        open={baselineDialogOpen}
        size="large"
        subtitle="Revisa que el cronograma y el presupuesto estén listos antes de congelar esta referencia."
        title={baselineDialogStep === "success" ? "Línea base creada" : "Validación del plan"}
      >
        {baselineDialogError ? <div className="inventory-inline-error">{normalizePmCopy(baselineDialogError)}</div> : null}
        {baselineDialogLoading ? <p className="table-note">Revisando tareas, fechas, vínculos y presupuesto...</p> : null}
        {!baselineDialogLoading && baselineReadiness && baselineDialogStep !== "success" ? (
          <div className="pm-baseline-readiness">
            <div className="pm-baseline-readiness-summary">
              <MetricCard label="Tareas" value={formatNumber(baselineReadiness.summary?.total_tasks ?? 0)} />
              <MetricCard label="Sin fechas" value={formatNumber(baselineReadiness.summary?.tasks_without_dates ?? 0)} />
              <MetricCard label="Sin responsable" value={formatNumber(baselineReadiness.summary?.tasks_without_responsible ?? 0)} />
              <MetricCard label="Bloqueadas" value={formatNumber(baselineReadiness.summary?.blocked_tasks ?? 0)} />
              <MetricCard label="Conflictos" value={formatNumber(baselineReadiness.summary?.dependency_conflicts ?? 0)} />
              <MetricCard label="Alertas abiertas" value={formatNumber(baselineReadiness.summary?.open_alerts ?? 0)} />
            </div>
            <div className="pm-baseline-readiness-budget">
              <strong>Presupuesto {safeDisplayText(baselineReadiness.budget_context?.budget_status, "no disponible")}</strong>
              <span>Versión {baselineReadiness.budget_context?.budget_version ?? "—"}</span>
              <span>Costo planificado: {baselineReadiness.budget_context?.planned_cost == null ? "—" : formatMoney(baselineReadiness.budget_context.planned_cost)}</span>
              <span>Venta planificada: {baselineReadiness.budget_context?.planned_sale == null ? "—" : formatMoney(baselineReadiness.budget_context.planned_sale)}</span>
            </div>
            <p className="table-note">Ruta crítica: {formatNumber(baselineReadiness.critical_path?.length ?? 0)} tareas · Fuera de secuencia: {formatNumber(baselineReadiness.summary?.out_of_sequence ?? 0)}</p>
            {baselineReadiness.blocking_issues?.length ? (
              <section className="pm-baseline-readiness-issues is-blocking">
                <h4>Bloqueos</h4>
                <ul>{baselineReadiness.blocking_issues.map((issue, index) => <li key={`${issue.code}-${issue.reference_id ?? issue.task_id ?? index}`}>{safeDisplayText(issue.message)}</li>)}</ul>
              </section>
            ) : <div className="inventory-form-note inventory-form-note-success"><strong>Sin bloqueos</strong><p className="table-note">El plan puede pasar a confirmación de línea base.</p></div>}
            {baselineReadiness.warnings?.length ? (
              <section className="pm-baseline-readiness-issues is-warning">
                <h4>Advertencias</h4>
                <ul>{baselineReadiness.warnings.map((issue, index) => <li key={`${issue.code}-${issue.reference_id ?? issue.task_id ?? index}`}>{safeDisplayText(issue.message)}</li>)}</ul>
              </section>
            ) : null}
            {baselineReadiness.budget_context?.budget_status === "borrador" ? (
              <label className="inventory-checkbox pm-baseline-draft-confirm">
                <input checked={confirmDraftBudget} onChange={(event) => setConfirmDraftBudget(event.target.checked)} type="checkbox" />
                Entiendo que el presupuesto está en borrador.
              </label>
            ) : null}
          </div>
        ) : null}
        {!baselineDialogLoading && baselineDialogStep === "confirm" && baselineReadiness ? (
          <div className="pm-baseline-confirmation">
            <p>Crear la línea base congelará el estado actual del cronograma y presupuesto como referencia de control. Las tareas seguirán siendo editables, pero sus cambios se medirán contra esta línea base.</p>
            <FormGrid columns={2}>
              <Field label="Nombre de la línea base"><input onChange={(event) => setBaselineName(event.target.value)} value={baselineName} /></Field>
              <Field label="Presupuesto / versión"><input readOnly value={`${safeDisplayText(baselineReadiness.budget_context?.budget_status)} · v${baselineReadiness.budget_context?.budget_version ?? "—"}`} /></Field>
              <Field label="Tareas incluidas"><input readOnly value={formatNumber(baselineReadiness.summary?.total_tasks ?? 0)} /></Field>
              <Field label="Costo planificado"><input readOnly value={baselineReadiness.budget_context?.planned_cost == null ? "—" : formatMoney(baselineReadiness.budget_context.planned_cost)} /></Field>
            </FormGrid>
            <p className="table-note">El snapshot se tomará al confirmar la creación.</p>
          </div>
        ) : null}
        {baselineDialogStep === "success" && createdBaseline ? (
          <div className="inventory-form-note inventory-form-note-success">
            <strong>{safeDisplayText(createdBaseline.nombre, "Línea base")}</strong>
            <p className="table-note">Versión {createdBaseline.version} · {safeDisplayText(createdBaseline.created_at)} · {formatNumber(createdBaseline.tasks?.length ?? baselineReadiness?.summary?.total_tasks ?? 0)} tareas incluidas · Presupuesto {safeDisplayText(baselineReadiness?.budget_context?.budget_status, "vigente")} v{baselineReadiness?.budget_context?.budget_version ?? "—"}.</p>
          </div>
        ) : null}
      </ModalShell>

      <ModalShell
        footer={(
          <div className="inventory-actions inventory-actions-wrap">
            <ActionButton disabled={saving} onClick={closeIndirectModal} type="button">
              Cancelar
            </ActionButton>
            <ActionButton disabled={saving} form="pm-budget-indirect-form" tone="primary" type="submit">
              {saving ? "Guardando..." : editingIndirect ? "Guardar cambios" : "Agregar indirecto"}
            </ActionButton>
          </div>
        )}
        onClose={closeIndirectModal}
        open={activeBudgetModal === "indirect"}
        subtitle="Agrega gastos generales, administración, fletes, supervisión u otros costos del proyecto."
        title={editingIndirect ? "Editar costo indirecto" : "Agregar costo indirecto"}
      >
        <form className="inventory-modal-form" id="pm-budget-indirect-form" onSubmit={handleSaveIndirect}>
          <FormGrid columns={2}>
            <Field label="Nombre del costo">
              <input onChange={(event) => setIndirectForm((current) => ({ ...current, nombre: event.target.value }))} required value={indirectForm.nombre} />
            </Field>
            <Field label="Tipo">
              <select onChange={(event) => setIndirectForm((current) => ({ ...current, tipo: event.target.value }))} value={indirectForm.tipo}>
                <option value="monto">Monto fijo</option>
                <option value="porcentaje">Porcentaje</option>
              </select>
            </Field>
            <Field label="Porcentaje">
              <input
                disabled={indirectForm.tipo !== "porcentaje"}
                min="0"
                onChange={(event) => setIndirectForm((current) => ({ ...current, porcentaje: event.target.value }))}
                step="0.01"
                type="number"
                value={indirectForm.porcentaje}
              />
            </Field>
            <Field label="Monto">
              <input
                disabled={indirectForm.tipo !== "monto"}
                min="0"
                onChange={(event) => setIndirectForm((current) => ({ ...current, monto: event.target.value }))}
                step="0.01"
                type="number"
                value={indirectForm.monto}
              />
            </Field>
          </FormGrid>
        </form>
      </ModalShell>

      <PMBudgetPlanPreviewModal
        budgetId={budget?.id ?? ""}
        budgetStatus={budget?.estatus ?? ""}
        empresaId={empresaId}
        onApplied={handlePlanApplied}
        onClose={closePlanPreview}
        onOpenWorkPlan={onOpenWorkPlan}
        open={isPlanPreviewOpen}
        token={token}
      />
      <PMBudgetImportWizard
        empresaId={empresaId}
        onClose={() => setImportWizardOpen(false)}
        onContinuePlanning={onOpenWorkPlan}
        onImported={handleImportCompleted}
        open={importWizardOpen}
        projectId={projectId}
        token={token}
      />
    </div>
  );
}
