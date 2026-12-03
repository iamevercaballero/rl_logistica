import { useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import BlockedLotsTab from "../components/reports/BlockedLotsTab";
import {
  fmtDate,
  fmtDateTime,
  todayInputValue,
  shiftInputValue,
  startOfMonthInputValue,
  startOfWeekInputValue,
} from "../utils/dateFormat";
import { useTableSort, sortArrow } from "../hooks/useTableSort";
import ExpandableText from "../design-system/ExpandableText";
import SearchField from "../design-system/SearchField";
import { INVENTORY_SEARCH, MOVEMENT_SEARCH } from "../utils/searchFields";
import SearchableSelect from "../design-system/SearchableSelect";
import { matchesInventorySearch } from "../utils/inventorySearch";
import { sapLotApplies } from "./movementFormModel";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getDailyStockReport,
  getFreshnessReport,
  getMovementsReport,
  getStockReport,
  getTraceReport,
  getOccupancy,
  getRotation,
  getDwellTime,
  type StockItemRow,
} from "../api/reports";
import { getMovements, regularizeMovement } from "../api/movements";
import { listLots } from "../api/lots";
import { warehouseLabel } from "../api/warehouses";
import { useActiveWarehouseId, useWarehouse } from "../contexts/WarehouseContext";
import { listProducts } from "../api/products";
import { useToast } from "../design-system/toast";
import { getFriendlyApiError } from "../utils/apiError";
import { DataTable, createColumnHelper } from "../design-system/DataTable";
import { exportStockPDF, exportMovementsPDF, exportDailyStockPDF, exportEntradasPDF, exportSalidasPDF, exportLotesPDF, exportTrazabilidadPDF } from "../lib/exportPdf";
import { exportStockExcel, exportMovementsExcel, exportDailyStockExcel, exportEntradasExcel, exportSalidasExcel, exportLotesExcel, exportTrazabilidadExcel, exportFreshnessExcel } from "../lib/exportExcel";
import { exportSalidasCsv } from "../lib/exportCsv";
import { paginaEntradas, paginaMovimientos, paginaSalidas, useExportCompleto } from "./reportsExport";
import ExportButton from "./ExportButton";
import { DOCUMENTO_MATERIAL_PENDING } from "../lib/salidasExportRows";

/* ── DataTable column defs for stock tab ──────────────────────────────────── */
const stockColHelper = createColumnHelper<StockItemRow>();
const STOCK_COLUMNS = [
  stockColHelper.accessor((r) => `${r.material.code} · ${r.material.description}`, {
    id: "material",
    header: "Material",
    cell: (info) => {
      const r = info.row.original;
      return (
        <span>
          <strong>{r.material.code}</strong>
          <span style={{ color: "var(--muted)", marginLeft: 4 }}>· {r.material.description}</span>
        </span>
      );
    },
  }),
  stockColHelper.accessor((r) => r.warehouse?.name ?? "-", {
    id: "deposito",
    header: "Depósito",
  }),
  stockColHelper.accessor((r) => r.location?.code ?? "-", {
    id: "ubicacion",
    header: "Ubicación",
    meta: { align: "center" as const },
  }),
  stockColHelper.accessor("currentQuantity", {
    header: "Cantidad",
    meta: { align: "right" as const },
    cell: (info) => {
      const r = info.row.original;
      return `${info.getValue().toLocaleString("es-PY")} ${r.material.unitOfMeasure ?? ""}`.trim();
    },
  }),
  // Lo bloqueado no se puede despachar: se muestra aparte del disponible.
  stockColHelper.accessor((r) => r.blockedQuantity ?? 0, {
    id: "bloqueado",
    header: "Bloqueado",
    meta: { align: "right" as const },
    cell: (info) => info.getValue() > 0
      ? <span style={{ color: "var(--danger)", fontWeight: 700 }} title="En lotes bloqueados: no se puede despachar">{info.getValue().toLocaleString("es-PY")}</span>
      : <span style={{ color: "var(--muted)" }}>—</span>,
  }),
  stockColHelper.accessor((r) => r.availableQuantity ?? r.currentQuantity, {
    id: "disponible",
    header: "Disponible",
    meta: { align: "right" as const },
    cell: (info) => <strong>{info.getValue().toLocaleString("es-PY")}</strong>,
  }),
  stockColHelper.accessor("updatedAt", {
    header: "Actualizado",
    meta: { align: "right" as const, noFilter: true },
    cell: (info) => (
      <span style={{ color: "var(--muted)", fontSize: 12 }}>
        {fmtDateTime(info.getValue())}
      </span>
    ),
  }),
];

const MOVE_LABEL: Record<string, string> = {
  ENTRY: "Entrada",
  EXIT: "Salida",
  TRANSFER: "Transferencia",
  ADJUSTMENT_IN: "Ajuste entrada",
  ADJUSTMENT_OUT: "Ajuste salida",
};

const MOVE_BADGE: Record<string, string> = {
  ENTRY: "badge badge--entry",
  EXIT: "badge badge--exit",
  TRANSFER: "badge badge--transfer",
  ADJUSTMENT_IN: "badge badge--adj-in",
  ADJUSTMENT_OUT: "badge badge--adj-out",
};

/**
 * Badge de anulación — mismo criterio en todas las pestañas de Reportes: un
 * movimiento anulado sigue apareciendo en el historial (no se oculta, es
 * información de auditoría), pero queda marcado para no confundirse con una
 * entrada/salida oficial vigente. VOID_PENDING (anulación solicitada, todavía
 * sin aprobar) es distinto de VOIDED (ya confirmada) — el stock recién se
 * corrige cuando pasa a VOIDED.
 */
function VoidBadge({ voidStatus }: { voidStatus?: "NONE" | "VOID_PENDING" | "VOIDED" }) {
  if (voidStatus === "VOIDED") return <span className="badge badge--estado-cancelado">Anulado</span>;
  if (voidStatus === "VOID_PENDING") return <span className="badge badge--estado-pendiente">Anulación pendiente</span>;
  return null;
}

type Tab = "stock" | "movimientos" | "lotes" | "bloqueados" | "entradas" | "diario" | "salidas" | "trazabilidad" | "frescura" | "almacen";

type MovementFilters = {
  warehouseId: string;
  productId: string;
  type: "" | "ENTRY" | "EXIT" | "TRANSFER" | "ADJUSTMENT_IN" | "ADJUSTMENT_OUT";
  dateFrom: string;
  dateTo: string;
  search: string;
};

const initialFilters: MovementFilters = {
  warehouseId: "", productId: "", type: "", dateFrom: "", dateTo: "", search: "",
};

type RegPayload = {
  reason: string; documentNumber: string; supplier: string; carrier: string;
  driver: string; destination: string; notes: string; sapLot: string;
  fechaVencimiento: string; fechaFabricacion: string; proveedor: string;
};

const emptyReg: RegPayload = {
  reason: "", documentNumber: "", supplier: "", carrier: "",
  driver: "", destination: "", notes: "", sapLot: "",
  fechaVencimiento: "", fechaFabricacion: "", proveedor: "",
};

/** Resalta las coincidencias de `query` dentro de `text` */
function HighlightMatch({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>;
  const regex = new RegExp(`(${query.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi");
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, i) =>
        regex.test(part) ? (
          <mark key={i} style={{ background: "rgba(59,130,246,0.25)", color: "inherit", borderRadius: 2, padding: "0 1px" }}>
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

export default function ReportsPage() {
  // Día de hoy en Asunción: con toISOString() el filtro arrancaba en el día
  // siguiente para cualquier consulta hecha después de las 21:00.
  const today = todayInputValue();
  const { toast } = useToast();
  const qc = useQueryClient();

  // El Dashboard puede abrir una pestaña puntual (p. ej. Lotes bloqueados).
  const pestanaPedida = (useLocation().state as { tab?: Tab } | null)?.tab;
  const [activeTab, setActiveTab] = useState<Tab>(pestanaPedida ?? "stock");

  // Historial tab
  const [filters, setFilters] = useState<MovementFilters>(initialFilters);
  const [appliedFilters, setAppliedFilters] = useState<MovementFilters>(initialFilters);
  const [movPage, setMovPage] = useState(1);
  const [movLimit, setMovLimit] = useState(20);
  const [datePreset, setDatePreset] = useState("");

  // Lotes tab
  const [lotSearch, setLotSearch] = useState("");
  const [lotApplied, setLotApplied] = useState<string | null>(null);

  // Entradas tab
  const [entSearch, setEntSearch] = useState("");
  const [entDateFrom, setEntDateFrom] = useState("");
  const [entDateTo, setEntDateTo] = useState("");
  const [entDatePreset, setEntDatePreset] = useState("");
  const [entApplied, setEntApplied] = useState({ search: "", dateFrom: "", dateTo: "" });
  const [entPage, setEntPage] = useState(1);
  const [entLimit, setEntLimit] = useState(20);

  // Salidas tab
  const [salSearch, setSalSearch] = useState("");
  const [salDateFrom, setSalDateFrom] = useState("");
  const [salDateTo, setSalDateTo] = useState("");
  const [salDatePreset, setSalDatePreset] = useState("");
  const [salDocumentoMaterialStatus, setSalDocumentoMaterialStatus] = useState<"" | "PENDING" | "COMPLETED">("");
  const [salApplied, setSalApplied] = useState({ search: "", dateFrom: "", dateTo: "", documentoMaterialStatus: "" as "" | "PENDING" | "COMPLETED" });
  const [salPage, setSalPage] = useState(1);
  const [salLimit, setSalLimit] = useState(20);

  // Regularization modal (used from Entradas tab)
  const [regModal, setRegModal] = useState<{ id: string; label: string } | null>(null);
  const [regForm, setRegForm] = useState<RegPayload>(emptyReg);
  const [regError, setRegError] = useState("");

  // Trace tab
  const [traceMaterialId, setTraceMaterialId] = useState("");
  const [traceApplied, setTraceApplied] = useState("");

  // Frescura tab
  const [freshnessSearch, setFreshnessSearch] = useState("");
  const [freshnessApplied, setFreshnessApplied] = useState("");

  // Daily tab
  const [dailyDateFrom, setDailyDateFrom] = useState(today);
  const [dailyDateTo, setDailyDateTo] = useState(today);
  const [dailyDatePreset, setDailyDatePreset] = useState("hoy");
  const [dailySearch, setDailySearch] = useState("");

  // ── Catalog queries ───────────────────────────────────────────────────────

  const [productsQ] = useQueries({
    queries: [
      { queryKey: ["products"],   queryFn: () => listProducts(),   staleTime: 5 * 60_000 },
    ],
  });

  // Todos los reportes van contra el depósito activo: no hay un selector de
  // depósito por reporte, el contexto ya lo define el header. El id va también
  // en la query key para que al cambiar de depósito no se vea nada del anterior.
  const { activeWarehouse } = useWarehouse();
  const activeWarehouseId = useActiveWarehouseId();
  const scoped = !!activeWarehouseId;

  // ── Data queries ──────────────────────────────────────────────────────────

  const stockQ = useQuery({
    queryKey: ["stock", "report", activeWarehouseId],
    queryFn: () => getStockReport(activeWarehouseId),
    enabled: scoped,
  });

  const movementsQ = useQuery({
    queryKey: ["movements", "report", activeWarehouseId, { page: movPage, limit: movLimit, ...appliedFilters }],
    queryFn: () => getMovementsReport({
      page: movPage, limit: movLimit,
      warehouseId: activeWarehouseId,
      productId:   appliedFilters.productId   || undefined,
      type:        appliedFilters.type        || undefined,
      dateFrom:    appliedFilters.dateFrom    || undefined,
      dateTo:      appliedFilters.dateTo      || undefined,
      search:      appliedFilters.search.trim() || undefined,
    }),
    enabled: scoped,
    placeholderData: (prev) => prev,
  });

  const lotsQ = useQuery({
    queryKey: ["lots", "search", activeWarehouseId],
    queryFn:  () => listLots(undefined, undefined, false, activeWarehouseId),
    enabled:  lotApplied !== null && scoped,
  });

  const entQ = useQuery({
    queryKey: ["movements", "entradas", activeWarehouseId, { page: entPage, limit: entLimit, ...entApplied }],
    queryFn:  () => getMovements({
      type: "ENTRY", page: entPage, limit: entLimit,
      warehouseId: activeWarehouseId,
      search: entApplied.search.trim() || undefined,
      dateFrom:  entApplied.dateFrom  || undefined,
      dateTo:    entApplied.dateTo    || undefined,
    }),
    enabled:  activeTab === "entradas" && scoped,
    placeholderData: (prev) => prev,
  });

  const salQ = useQuery({
    queryKey: ["movements", "salidas", activeWarehouseId, { page: salPage, limit: salLimit, ...salApplied }],
    queryFn:  () => getMovements({
      type: "EXIT", page: salPage, limit: salLimit,
      warehouseId: activeWarehouseId,
      search: salApplied.search.trim() || undefined,
      dateFrom:  salApplied.dateFrom  || undefined,
      dateTo:    salApplied.dateTo    || undefined,
      documentoMaterialStatus: salApplied.documentoMaterialStatus || undefined,
    }),
    enabled:  activeTab === "salidas" && scoped,
    placeholderData: (prev) => prev,
  });

  const dailyQ = useQuery({
    queryKey: ["reports", "daily-stock", activeWarehouseId, dailyDateFrom, dailyDateTo],
    queryFn:  () => getDailyStockReport({
      dateFrom: dailyDateFrom, dateTo: dailyDateTo, warehouseId: activeWarehouseId,
    }),
    enabled: scoped,
  });

  const traceQ = useQuery({
    queryKey: ["reports", "trace", activeWarehouseId, traceApplied],
    queryFn:  () => getTraceReport(traceApplied, activeWarehouseId),
    enabled:  !!traceApplied && scoped,
    staleTime: 30_000,
  });

  const freshnessQ = useQuery({
    queryKey: ["reports", "freshness", activeWarehouseId],
    queryFn:  () => getFreshnessReport(undefined, activeWarehouseId),
    enabled:  activeTab === "frescura" && scoped,
    staleTime: 60_000,
  });

  // ── KPIs de almacén (ocupación / rotación / dwell-time) ───────────────────
  const occupancyQ = useQuery({
    queryKey: ["reports", "occupancy", activeWarehouseId],
    queryFn:  () => getOccupancy(activeWarehouseId),
    enabled:  activeTab === "almacen" && scoped,
    staleTime: 30_000,
  });
  const rotationQ = useQuery({
    queryKey: ["reports", "rotation", activeWarehouseId],
    queryFn:  () => getRotation({ warehouseId: activeWarehouseId }),
    enabled:  activeTab === "almacen" && scoped,
    staleTime: 60_000,
  });
  const dwellQ = useQuery({
    queryKey: ["reports", "dwell-time", activeWarehouseId],
    queryFn:  () => getDwellTime(activeWarehouseId),
    enabled:  activeTab === "almacen" && scoped,
    staleTime: 60_000,
  });

  // ── Mutations ─────────────────────────────────────────────────────────────

  const regularizeMut = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Parameters<typeof regularizeMovement>[1] }) =>
      regularizeMovement(id, payload),
    onSuccess: () => {
      toast.success("Movimiento regularizado.");
      setRegModal(null);
      setRegForm(emptyReg);
      setRegError("");
      void qc.invalidateQueries({ queryKey: ["movements"] });
      void qc.invalidateQueries({ queryKey: ["kpis"] });
    },
    onError: (err) => setRegError(getFriendlyApiError(err)),
  });

  // ── Exportar el reporte completo ──────────────────────────────────────────

  /* Los botones de PDF/Excel/CSV exportaban la página que se estaba viendo, así
     que un reporte de varias páginas salía partido en un archivo por página.
     `useExportCompleto` recorre el listado entero antes de armar el archivo. */
  const exportCtx = useExportCompleto();

  /* Cada uno repite los filtros de su query: el export tiene que traer
     exactamente lo que el usuario está mirando, pero completo. */
  const leerMovimientos = paginaMovimientos(activeWarehouseId, appliedFilters);
  const leerEntradas    = paginaEntradas(activeWarehouseId, entApplied);
  const leerSalidas     = paginaSalidas(activeWarehouseId, salApplied);

  // ── Derived ───────────────────────────────────────────────────────────────

  const products     = productsQ.data  ?? [];
  const stock        = stockQ.data     ?? null;
  const movements    = movementsQ.data?.data ?? [];
  const movMeta      = movementsQ.data?.meta ?? { page: movPage, limit: movLimit, total: 0, totalPages: 1 };
  const lotResults   = useMemo(() => lotApplied === null ? [] : (lotsQ.data ?? []).filter((r) => matchesInventorySearch(r, lotApplied)), [lotsQ.data, lotApplied]);
  const entries      = entQ.data?.data ?? [];
  const entMeta      = entQ.data?.meta ?? { page: entPage, limit: entLimit, total: 0, totalPages: 1 };
  const salMovements = salQ.data?.data ?? [];
  const salMeta      = salQ.data?.meta ?? { page: salPage, limit: salLimit, total: 0, totalPages: 1 };
  const dailyStock   = useMemo(() => dailyQ.data ?? [], [dailyQ.data]);
  const traceResult  = traceQ.data ?? null;
  const freshnessData = useMemo(() => (freshnessQ.data ?? []).filter((r) => matchesInventorySearch(r, freshnessApplied)), [freshnessQ.data, freshnessApplied]);

  // Filtrado de Control diario por búsqueda de producto (client-side)
  const dailyStockFiltered = useMemo(() => {
    const q = dailySearch.trim().toLowerCase();
    if (!q) return dailyStock;
    return dailyStock.filter(
      (r) =>
        r.material.code.toLowerCase().includes(q) ||
        r.material.description.toLowerCase().includes(q),
    );
  }, [dailyStock, dailySearch]);

  // ── Column sorting (client-side, per tab) ─────────────────────────────────
  const freshnessSort = useTableSort(freshnessData, "diasRestantes");
  const lotsSort    = useTableSort(lotResults,   "lotCode");
  const entradasSort = useTableSort(entries,     "date");
  const salidasSort  = useTableSort(salMovements,"date");
  const dailySort    = useTableSort(dailyStockFiltered, "material.code");
  const movSort      = useTableSort(movements,   "date");

  const tabs: { key: Tab; label: string }[] = [
    { key: "stock",        label: "Stock actual"     },
    { key: "movimientos",  label: "Historial"        },
    { key: "lotes",        label: "Lotes & SAP"      },
    { key: "bloqueados",   label: "Lotes bloqueados" },
    { key: "entradas",     label: "Entradas"         },
    { key: "diario",       label: "Control diario"   },
    { key: "salidas",      label: "Salidas"          },
    { key: "trazabilidad", label: "Trazabilidad"     },
    { key: "frescura",     label: "Control Frescura" },
    { key: "almacen",      label: "KPIs Almacén"     },
  ];

  // ── Helpers ───────────────────────────────────────────────────────────────

  function applyDatePreset(preset: string) {
    setDatePreset(preset);
    const today = todayInputValue();
    const aplicar = (dateFrom: string, dateTo: string) => aplicarHistorial({ dateFrom, dateTo });
    if (preset === "hoy") {
      setFilters((p) => ({ ...p, dateFrom: today, dateTo: today }));
      aplicar(today, today);
    } else if (preset === "ayer") {
      const ayer = shiftInputValue(today, -1);
      setFilters((p) => ({ ...p, dateFrom: ayer, dateTo: ayer }));
      aplicar(ayer, ayer);
    } else if (preset === "semana") {
      setFilters((p) => ({ ...p, dateFrom: startOfWeekInputValue(today), dateTo: today }));
      aplicar(startOfWeekInputValue(today), today);
    } else if (preset === "mes") {
      setFilters((p) => ({ ...p, dateFrom: startOfMonthInputValue(today), dateTo: today }));
      aplicar(startOfMonthInputValue(today), today);
    } else if (preset === "30dias") {
      setFilters((p) => ({ ...p, dateFrom: shiftInputValue(today, -30), dateTo: today }));
      aplicar(shiftInputValue(today, -30), today);
    } else if (preset === "todo") {
      setFilters((p) => ({ ...p, dateFrom: "", dateTo: "" }));
      aplicar("", "");
    }
  }

  function applyDailyDatePreset(preset: string) {
    setDailyDatePreset(preset);
    const t = todayInputValue();
    if (preset === "hoy")    { setDailyDateFrom(t); setDailyDateTo(t); }
    else if (preset === "ayer") { const d = shiftInputValue(t, -1); setDailyDateFrom(d); setDailyDateTo(d); }
    else if (preset === "semana") { setDailyDateFrom(startOfWeekInputValue(t)); setDailyDateTo(t); }
    else if (preset === "mes")   { setDailyDateFrom(startOfMonthInputValue(t)); setDailyDateTo(t); }
    else if (preset === "30dias"){ setDailyDateFrom(shiftInputValue(t, -30)); setDailyDateTo(t); }
  }

  /*
   * Los filtros que NO son texto se aplican al cambiarlos. Un `select` no se
   * "termina de escribir": esperar a que aprieten Buscar dejaba la pantalla
   * mostrando otra cosa que la que decía el filtro. El texto va aparte, con su
   * propio retraso (ver `SearchField`).
   */
  function aplicarEntradas(cambios: Partial<typeof entApplied>) {
    setEntApplied((a) => ({ ...a, ...cambios }));
    setEntPage(1);
  }
  function aplicarSalidas(cambios: Partial<typeof salApplied>) {
    setSalApplied((a) => ({ ...a, ...cambios }));
    setSalPage(1);
  }
  function aplicarHistorial(cambios: Partial<MovementFilters>) {
    setAppliedFilters((a) => ({ ...a, ...cambios }));
    setMovPage(1);
  }

  function applyEntDatePreset(preset: string) {
    setEntDatePreset(preset);
    const today = todayInputValue();
    let desde = entDateFrom;
    let hasta = entDateTo;
    if (preset === "hoy")         { desde = today; hasta = today; }
    else if (preset === "ayer")   { desde = shiftInputValue(today, -1); hasta = desde; }
    else if (preset === "semana") { desde = startOfWeekInputValue(today); hasta = today; }
    else if (preset === "mes")    { desde = startOfMonthInputValue(today); hasta = today; }
    else if (preset === "30dias") { desde = shiftInputValue(today, -30); hasta = today; }
    else if (preset === "todo")   { desde = ""; hasta = ""; }
    setEntDateFrom(desde); setEntDateTo(hasta);
    aplicarEntradas({ dateFrom: desde, dateTo: hasta });
  }

  function applySalDatePreset(preset: string) {
    setSalDatePreset(preset);
    const today = todayInputValue();
    let desde = salDateFrom;
    let hasta = salDateTo;
    if (preset === "hoy")         { desde = today; hasta = today; }
    else if (preset === "ayer")   { desde = shiftInputValue(today, -1); hasta = desde; }
    else if (preset === "semana") { desde = startOfWeekInputValue(today); hasta = today; }
    else if (preset === "mes")    { desde = startOfMonthInputValue(today); hasta = today; }
    else if (preset === "30dias") { desde = shiftInputValue(today, -30); hasta = today; }
    else if (preset === "todo")   { desde = ""; hasta = ""; }
    setSalDateFrom(desde); setSalDateTo(hasta);
    aplicarSalidas({ dateFrom: desde, dateTo: hasta });
  }

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ fontSize: 26, fontWeight: 900, letterSpacing: -0.5, marginBottom: 4 }}>Reportes</h1>
        <p style={{ color: "var(--muted)", fontSize: 14, marginBottom: 0 }}>
          Stock real, trazabilidad, lotes SAP, pendientes de regularización y control diario.
        </p>
      </div>

      <div className="tabs" role="tablist" aria-label="Secciones de reportes">
        {tabs.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={activeTab === t.key}
            className={`tab${activeTab === t.key ? " tab--active" : ""}`}
            onClick={() => setActiveTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── Tab: Stock actual ── */}
      {activeTab === "stock" && (
        <section className="card" aria-label="Stock actual por depósito">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12, marginBottom: 16 }}>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800 }}>Stock actual</h3>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {/* El depósito no se elige por reporte: lo define el selector global. */}
              <span className="badge" title="Depósito activo de la sesión">
                {warehouseLabel(activeWarehouse)}
              </span>
              {stock && (
                <>
                  <button
                    className="btn"
                    onClick={() => exportStockPDF(stock.items, `stock-${todayInputValue()}`)}
                    title="Exportar PDF"
                  >
                     PDF
                  </button>
                  <button
                    className="btn"
                    onClick={() => void exportStockExcel(stock.items, `stock-${todayInputValue()}`)}
                    title="Exportar Excel"
                  >
                     Excel
                  </button>
                </>
              )}
            </div>
          </div>

          {stockQ.isLoading && <p style={{ color: "var(--muted)", fontSize: 14 }} aria-busy="true">Cargando...</p>}
          {stockQ.isError && (
            <div className="form-error" role="alert" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <span>No se pudo cargar el stock.</span>
              <button className="btn btn--primary" onClick={() => stockQ.refetch()}>Reintentar</button>
            </div>
          )}

          {stock && (
            <>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
                <span className="badge">Materiales: <strong>{stock.totalMaterials}</strong></span>
                <span className="badge">Posiciones: <strong>{stock.stockRows}</strong></span>
                <span className="badge">Cantidad total: <strong>{stock.totalQuantity.toLocaleString("es-PY")}</strong></span>
                {(stock.totalBlocked ?? 0) > 0 && (
                  <button type="button" className="badge" onClick={() => setActiveTab("bloqueados")}
                    title="Ver los lotes bloqueados" style={{ cursor: "pointer", color: "var(--danger)", borderColor: "var(--danger)" }}>
                    Bloqueado: <strong>{stock.totalBlocked!.toLocaleString("es-PY")}</strong> →
                  </button>
                )}
              </div>
              <DataTable
                data={stock.items}
                columns={STOCK_COLUMNS}
                enableSorting
                enableFiltering
                enableColumnVisibility
                enableExport
                exportFilename={`stock-${todayInputValue()}`}
                maxHeight={480}
                emptyMessage="Sin posiciones de stock"
                caption="Stock actual por depósito"
              />
            </>
          )}
        </section>
      )}

      {/* ── Tab: Historial de movimientos ── */}
      {activeTab === "movimientos" && (
        <section className="card">
          <h3 style={{ marginTop: 0, fontSize: 15, fontWeight: 800, marginBottom: 16 }}>Historial de movimientos</h3>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
            {/* El depósito no se elige por reporte: lo define el selector global. */}
            <span className="badge" title="Depósito activo de la sesión">
              {warehouseLabel(activeWarehouse)}
            </span>
            <SearchField value={filters.search} label="Buscar movimientos"
              placeholder={MOVEMENT_SEARCH.placeholder} title={MOVEMENT_SEARCH.title}
              onChange={(search) => setFilters((p) => ({ ...p, search }))}
              onSearch={(search) => { setAppliedFilters({ ...filters, search }); setMovPage(1); }} />
            <select className="input" value={filters.type} aria-label="Tipo de movimiento"
              onChange={(e) => { const type = e.target.value as MovementFilters["type"]; setFilters((p) => ({ ...p, type })); aplicarHistorial({ type }); }}>
              <option value="">Todos los tipos</option>
              <option value="ENTRY">Entrada</option>
              <option value="EXIT">Salida</option>
              <option value="TRANSFER">Transferencia</option>
              <option value="ADJUSTMENT_IN">Ajuste entrada</option>
              <option value="ADJUSTMENT_OUT">Ajuste salida</option>
            </select>
            <select
              className="input"
              value={datePreset}
              aria-label="Período"
              onChange={(e) => {
                const v = e.target.value;
                if (v === "personalizado") { setDatePreset("personalizado"); }
                else applyDatePreset(v);
              }}
            >
              <option value="">Período</option>
              <option value="hoy">Hoy</option>
              <option value="ayer">Ayer</option>
              <option value="semana">Esta semana</option>
              <option value="mes">Este mes</option>
              <option value="30dias">Últimos 30 días</option>
              <option value="todo">Todo</option>
              <option value="personalizado">Personalizado…</option>
            </select>
            {datePreset === "personalizado" && (
              <>
                <input className="input" type="date" value={filters.dateFrom} aria-label="Desde"
                  onChange={(e) => { const dateFrom = e.target.value; setFilters((p) => ({ ...p, dateFrom })); aplicarHistorial({ dateFrom }); }} />
                <input className="input" type="date" value={filters.dateTo} aria-label="Hasta"
                  onChange={(e) => { const dateTo = e.target.value; setFilters((p) => ({ ...p, dateTo })); aplicarHistorial({ dateTo }); }} />
              </>
            )}
            <button className="btn btn--primary" onClick={() => { setAppliedFilters(filters); setMovPage(1); }}>
              Buscar
            </button>
            <button className="btn" onClick={() => { setFilters(initialFilters); setAppliedFilters(initialFilters); setMovPage(1); setDatePreset(""); }}>
              Limpiar
            </button>
            {movements.length > 0 && (
              <>
                <ExportButton id="mov-pdf" etiqueta=" PDF" total={movMeta.total} nombre="filas" ctx={exportCtx}
                  leer={leerMovimientos} escribir={(f) => exportMovementsPDF(f, `movimientos-${todayInputValue()}`)} />
                <ExportButton id="mov-excel" etiqueta=" Excel" total={movMeta.total} nombre="filas" ctx={exportCtx}
                  leer={leerMovimientos} escribir={(f) => exportMovementsExcel(f, `movimientos-${todayInputValue()}`)} />
              </>
            )}
          </div>

          {movementsQ.isLoading && <p style={{ color: "var(--muted)", fontSize: 14 }} aria-busy="true">Cargando...</p>}
          {movementsQ.isError && (
            <div className="form-error" role="alert">No se pudo cargar el historial.</div>
          )}

          {!movementsQ.isLoading && movements.length === 0 && !movementsQ.isError ? (
            <p style={{ color: "var(--muted)" }}>No hay registros</p>
          ) : movements.length > 0 && (
            <>
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => movSort.handleSort("createdAt")}>Fecha y hora{sortArrow(movSort.sortConfig, "createdAt")}</th>
                    <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => movSort.handleSort("type")}>Tipo{sortArrow(movSort.sortConfig, "type")}</th>
                    <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => movSort.handleSort("material.code")}>Material{sortArrow(movSort.sortConfig, "material.code")}</th>
                    <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => movSort.handleSort("quantity")}>Cantidad{sortArrow(movSort.sortConfig, "quantity")}</th>
                    <th scope="col">Ubicación</th>
                    <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => movSort.handleSort("lotCode")}>Lote{sortArrow(movSort.sortConfig, "lotCode")}</th>
                    <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => movSort.handleSort("pallets")}>Pallets{sortArrow(movSort.sortConfig, "pallets")}</th>
                    <th scope="col">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {movSort.sortedData.flatMap((m) => {
                    const rows = (m.lotsDetail && m.lotsDetail.length > 0)
                      ? m.lotsDetail.map((ld) => ({ lot: ld.lotCode, pallets: ld.pallets, quantity: ld.quantity }))
                      : [{ lot: m.lotCode ?? null, pallets: m.pallets ?? null, quantity: m.quantity }];
                    const voided = m.voidStatus === "VOIDED";
                    return rows.map((r, i) => (
                      <tr key={`${m.id}-${m.date}-${i}`} style={voided ? { opacity: 0.6 } : undefined}>
                        <td style={{ color: "var(--muted)", fontSize: 12 }}>{fmtDateTime(m.createdAt ?? m.date)}</td>
                        <td><span className={MOVE_BADGE[m.type] ?? "badge"}>{MOVE_LABEL[m.type] ?? m.type}</span></td>
                        <td><strong>{m.material.code}</strong> · {m.material.description}</td>
                        <td style={{ textDecoration: voided ? "line-through" : undefined }}>{r.quantity.toLocaleString("es-PY")}</td>
                        <td style={{ fontSize: 12 }}>
                          {m.type === "TRANSFER"
                            ? `${m.from?.locationCode ?? "-"} → ${m.to?.locationCode ?? "-"}`
                            : `${m.warehouse?.name ?? "-"} / ${m.location?.code ?? "-"}`}
                        </td>
                        <td style={{ color: "var(--muted)", fontSize: 12 }}>{r.lot ?? "-"}</td>
                        <td style={{ color: "var(--muted)", fontSize: 12, textAlign: "right" }}>{r.pallets != null ? r.pallets : "-"}</td>
                        <td><VoidBadge voidStatus={m.voidStatus} /></td>
                      </tr>
                    ));
                  })}
                </tbody>
              </table>
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12 }}>
                <button className="btn" disabled={movementsQ.isFetching || movMeta.page <= 1}
                  onClick={() => setMovPage((p) => p - 1)}>
                  Anterior
                </button>
                <span style={{ fontSize: 13, color: "var(--muted)" }}>
                  Página {movMeta.page} de {movMeta.totalPages}
                  {" · "}{movMeta.total} registros
                </span>
                <button className="btn" disabled={movementsQ.isFetching || movMeta.page >= movMeta.totalPages}
                  onClick={() => setMovPage((p) => p + 1)}>
                  Siguiente
                </button>
                <select className="input" value={movLimit} aria-label="Registros por página"
                  onChange={(e) => { setMovLimit(Number(e.target.value)); setMovPage(1); }}>
                  <option value={10}>10 / pág.</option>
                  <option value={20}>20 / pág.</option>
                  <option value={50}>50 / pág.</option>
                </select>
              </div>
            </>
          )}
        </section>
      )}

      {/* ── Tab: Lotes & SAP ── */}
      {activeTab === "lotes" && (
        <section className="card">
          <h3 style={{ marginTop: 0, fontSize: 15, fontWeight: 800, marginBottom: 4 }}>Consulta de lotes y materiales</h3>
          <p style={{ color: "var(--muted)", fontSize: 13, marginBottom: 16 }}>
            Buscá por código o descripción del material, lote proveedor o lote SAP.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
            <SearchField value={lotSearch} onChange={setLotSearch} label="Buscar lotes y materiales"
              placeholder={INVENTORY_SEARCH.placeholder} title={INVENTORY_SEARCH.title}
              onSearch={(search) => setLotApplied(search.trim())} />
            <button className="btn btn--primary"
              onClick={() => setLotApplied(lotSearch.trim())}>
              Buscar
            </button>
            <button className="btn" onClick={() => { setLotSearch(""); setLotApplied(null); }}>
              Limpiar
            </button>
            {lotApplied !== null && lotResults.length > 0 && (
              <>
                <button className="btn" onClick={() => exportLotesPDF(lotResults, `lotes-${todayInputValue()}`)} title="Exportar PDF"> PDF</button>
                <button className="btn" onClick={() => void exportLotesExcel(lotResults, `lotes-${todayInputValue()}`)} title="Exportar Excel"> Excel</button>
              </>
            )}
          </div>

          {lotsQ.isError && (
            <p className="form-error" role="alert" style={{ fontSize: 13 }}>
              {getFriendlyApiError(lotsQ.error)}
            </p>
          )}
          {lotApplied === null && (
            <p style={{ color: "var(--muted)" }}>Ingresá un código, producto o lote y presioná Enter o Buscar. Dejá el campo vacío para ver todos.</p>
          )}
          {lotsQ.isLoading && <p style={{ color: "var(--muted)", fontSize: 14 }} aria-busy="true">Buscando...</p>}
          {lotApplied !== null && !lotsQ.isLoading && lotResults.length === 0 && !lotsQ.isError && (
            <p style={{ color: "var(--muted)" }}>No se encontraron lotes con esos criterios.</p>
          )}
          {lotResults.length > 0 && (
            <table className="table">
              <thead>
                <tr>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => lotsSort.handleSort("lotCode")}>Código lote{sortArrow(lotsSort.sortConfig, "lotCode")}</th>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => lotsSort.handleSort("sapLot")}>Lote SAP{sortArrow(lotsSort.sortConfig, "sapLot")}</th>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => lotsSort.handleSort("product.code")}>Material{sortArrow(lotsSort.sortConfig, "product.code")}</th>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => lotsSort.handleSort("fechaVencimiento")}>Vencimiento{sortArrow(lotsSort.sortConfig, "fechaVencimiento")}</th>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => lotsSort.handleSort("fechaFabricacion")}>Fabricación{sortArrow(lotsSort.sortConfig, "fechaFabricacion")}</th>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => lotsSort.handleSort("proveedor")}>Proveedor lote{sortArrow(lotsSort.sortConfig, "proveedor")}</th>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => lotsSort.handleSort("stockActual")}>Stock{sortArrow(lotsSort.sortConfig, "stockActual")}</th>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => lotsSort.handleSort("status")}>Estado{sortArrow(lotsSort.sortConfig, "status")}</th>
                </tr>
              </thead>
              <tbody>
                {lotsSort.sortedData.map((lot) => (
                  <tr key={lot.id} style={lot.status === "PENDING_REGULARIZATION" ? { background: "var(--badge-adjout-bg)" } : {}}>
                    <td><strong>{lot.lotCode}</strong></td>
                    <td style={{ fontFamily: "monospace", fontSize: 13 }}>
                      {lot.sapLot ?? <span style={{ color: "var(--muted)" }}>—</span>}
                    </td>
                    <td>
                      {lot.product
                        ? <><strong>{lot.product.code}</strong> · {lot.product.description}</>
                        : <span style={{ color: "var(--muted)", fontSize: 12 }}>{lot.productId}</span>}
                    </td>
                    <td style={{ color: "var(--muted)", fontSize: 12 }}>
                      {fmtDate(lot.fechaVencimiento)}
                    </td>
                    <td style={{ color: "var(--muted)", fontSize: 12 }}>
                      {fmtDate(lot.fechaFabricacion)}
                    </td>
                    <td style={{ fontSize: 12 }}>{lot.proveedor ?? "—"}</td>
                    <td>
                      <strong>{lot.stockActual.toLocaleString("es-PY")}</strong>
                      {(lot.availablePalletsCount ?? 0) > 0 && (
                        <span style={{ color: "var(--muted)", fontSize: 11, marginLeft: 6 }}>
                          ({lot.availablePalletsCount} palet{lot.availablePalletsCount !== 1 ? "s" : ""})
                        </span>
                      )}
                      {(lot.exitedPalletsCount ?? 0) > 0 && (
                        <span style={{ color: "var(--muted)", fontSize: 10, marginLeft: 4 }}>
                          · {lot.exitedPalletsCount} despachado{lot.exitedPalletsCount !== 1 ? "s" : ""}
                        </span>
                      )}
                    </td>
                    <td>
                      {lot.status === "PENDING_REGULARIZATION"
                        ? <span className="badge badge--adj-out">Pendiente</span>
                        : <span className="badge">Normal</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {/* ── Tab: Entradas ── */}
      {activeTab === "entradas" && (
        <section className="card">
          <h3 style={{ marginTop: 0, fontSize: 15, fontWeight: 800, marginBottom: 16 }}>Reporte de entradas</h3>

          {/* Filtros */}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
            <SearchField value={entSearch} onChange={setEntSearch} label="Buscar entradas"
              placeholder={MOVEMENT_SEARCH.placeholder} title={MOVEMENT_SEARCH.title}
              onSearch={(search) => { setEntApplied({ search, dateFrom: entDateFrom, dateTo: entDateTo }); setEntPage(1); }} />
            <select className="input" value={entDatePreset} aria-label="Período"
              onChange={(e) => {
                const v = e.target.value;
                if (v === "personalizado") setEntDatePreset("personalizado");
                else applyEntDatePreset(v);
              }}>
              <option value="">Período</option>
              <option value="hoy">Hoy</option>
              <option value="ayer">Ayer</option>
              <option value="semana">Esta semana</option>
              <option value="mes">Este mes</option>
              <option value="30dias">Últimos 30 días</option>
              <option value="todo">Todo</option>
              <option value="personalizado">Personalizado…</option>
            </select>
            {entDatePreset === "personalizado" && (
              <>
                <input className="input" type="date" value={entDateFrom} aria-label="Desde"
                  onChange={(e) => { setEntDateFrom(e.target.value); aplicarEntradas({ dateFrom: e.target.value }); }} />
                <input className="input" type="date" value={entDateTo} aria-label="Hasta"
                  onChange={(e) => { setEntDateTo(e.target.value); aplicarEntradas({ dateTo: e.target.value }); }} />
              </>
            )}
            <button className="btn btn--primary" onClick={() => {
              setEntApplied({ search: entSearch, dateFrom: entDateFrom, dateTo: entDateTo });
              setEntPage(1);
            }}>Buscar</button>
            <button className="btn" onClick={() => {
              setEntSearch(""); setEntDateFrom(""); setEntDateTo(""); setEntDatePreset("");
              setEntApplied({ search: "", dateFrom: "", dateTo: "" });
              setEntPage(1);
            }}>Limpiar</button>
            {entries.length > 0 && (
              <>
                <ExportButton id="ent-pdf" etiqueta=" PDF" total={entMeta.total} nombre="entradas" ctx={exportCtx}
                  leer={leerEntradas} escribir={(f) => exportEntradasPDF(f, `entradas-${todayInputValue()}`)} />
                <ExportButton id="ent-excel" etiqueta=" Excel" total={entMeta.total} nombre="entradas" ctx={exportCtx}
                  leer={leerEntradas} escribir={(f) => exportEntradasExcel(f, `entradas-${todayInputValue()}`)} />
              </>
            )}
          </div>

          {entQ.isLoading && <p style={{ color: "var(--muted)", fontSize: 14 }} aria-busy="true">Cargando...</p>}
          {entQ.isError && <div className="form-error" role="alert">No se pudo cargar el reporte.</div>}

          {!entQ.isLoading && entries.length === 0 && !entQ.isError && (
            <p style={{ color: "var(--muted)" }}>No hay entradas para los filtros aplicados.</p>
          )}

          {entries.length > 0 && (
            <>
              <div style={{ overflowX: "auto" }}>
                <table className="table" style={{ minWidth: 1170 }}>
                  <thead>
                    <tr>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => entradasSort.handleSort("createdAt")}>Fecha y hora{sortArrow(entradasSort.sortConfig, "createdAt")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => entradasSort.handleSort("material.code")}>Material{sortArrow(entradasSort.sortConfig, "material.code")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => entradasSort.handleSort("lotCode")}>Lote{sortArrow(entradasSort.sortConfig, "lotCode")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => entradasSort.handleSort("sapLot")}>Lote SAP{sortArrow(entradasSort.sortConfig, "sapLot")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => entradasSort.handleSort("documentNumber")}>MIC/Factura/Remito{sortArrow(entradasSort.sortConfig, "documentNumber")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => entradasSort.handleSort("quantity")}>Cantidad{sortArrow(entradasSort.sortConfig, "quantity")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => entradasSort.handleSort("material.unitOfMeasure")}>Unidad{sortArrow(entradasSort.sortConfig, "material.unitOfMeasure")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => entradasSort.handleSort("pallets")}>Pallets{sortArrow(entradasSort.sortConfig, "pallets")}</th>
                      <th scope="col">Depósito / Ubic.</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => entradasSort.handleSort("supplier")}>Proveedor{sortArrow(entradasSort.sortConfig, "supplier")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => entradasSort.handleSort("carrier")}>Transportista{sortArrow(entradasSort.sortConfig, "carrier")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => entradasSort.handleSort("driver")}>Chofer{sortArrow(entradasSort.sortConfig, "driver")}</th>
                      <th scope="col">Notas</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => entradasSort.handleSort("status")}>Estado{sortArrow(entradasSort.sortConfig, "status")}</th>
                      <th scope="col" />
                    </tr>
                  </thead>
                  <tbody>
                    {entradasSort.sortedData.flatMap((m) => {
                      // Un lote SAP legado (de antes de que el depósito o el material se
                      // reconfiguraran) no debe mostrarse como si siguiera vigente — misma
                      // regla que en la etiqueta de pallet.
                      const showSapLot = sapLotApplies(m.warehouse, m.material);
                      const rows = (m.lotsDetail && m.lotsDetail.length > 0)
                        ? m.lotsDetail.map((ld) => ({ lot: ld.lotCode, sapLot: showSapLot ? (ld.sapLot ?? null) : null, pallets: ld.pallets, quantity: ld.quantity }))
                        : [{ lot: m.lotCode ?? null, sapLot: showSapLot ? (m.sapLot ?? null) : null, pallets: m.pallets ?? null, quantity: m.quantity }];
                      const voided = m.voidStatus === "VOIDED";
                      return rows.map((r, i) => (
                      <tr key={`${m.id}-${i}`} style={voided ? { opacity: 0.6 } : m.status === "PENDING_REGULARIZATION" ? { background: "var(--badge-adjout-bg)" } : {}}>
                        <td style={{ color: "var(--muted)", fontSize: 12, whiteSpace: "nowrap" }}>
                          {fmtDateTime(m.createdAt ?? m.date)}
                        </td>
                        <td><strong>{m.material.code}</strong><span style={{ color: "var(--muted)", marginLeft: 4 }}>· {m.material.description}</span></td>
                        <td style={{ fontSize: 12 }}>{r.lot ?? "—"}</td>
                        <td style={{ fontFamily: "monospace", fontSize: 12 }}>{r.sapLot ?? "—"}</td>
                        <td style={{ fontSize: 12, color: "var(--muted)" }}>{m.documentNumber ?? "—"}</td>
                        <td style={{ fontWeight: 600, textAlign: "right", textDecoration: voided ? "line-through" : undefined }}>{r.quantity.toLocaleString("es-PY")}</td>
                        <td style={{ color: "var(--muted)", fontSize: 12 }}>{m.material.unitOfMeasure ?? "—"}</td>
                        <td style={{ textAlign: "center" }}>{r.pallets != null ? r.pallets : "—"}</td>
                        <td style={{ fontSize: 12 }}>
                          {m.warehouse?.name ?? "—"}{m.location?.code ? ` / ${m.location.code}` : ""}
                        </td>
                        <td style={{ fontSize: 12 }}>{m.supplier ?? "—"}</td>
                        <td style={{ fontSize: 12 }}>{m.carrier ?? "—"}</td>
                        <td style={{ fontSize: 12 }}>{m.driver ?? "—"}</td>
                        <td style={{ fontSize: 12, color: "var(--muted)", maxWidth: 220, minWidth: 140 }}>
                          <ExpandableText value={m.notes} label="la nota" />
                        </td>
                        <td>
                          {voided
                            ? <VoidBadge voidStatus={m.voidStatus} />
                            : m.status === "PENDING_REGULARIZATION"
                            ? <span className="badge badge--adj-out">Pendiente</span>
                            : <span className="badge badge--entry">Normal</span>}
                        </td>
                        <td>
                          {m.status === "PENDING_REGULARIZATION" && !voided && (
                            <button
                              className="btn btn--primary"
                              style={{ fontSize: 12, padding: "4px 10px", whiteSpace: "nowrap" }}
                              onClick={() => {
                                setRegModal({ id: m.id, label: `${m.material.code} · ${fmtDate(m.date)}` });
                                setRegForm(emptyReg);
                                setRegError("");
                              }}
                            >
                              Regularizar
                            </button>
                          )}
                        </td>
                      </tr>
                      ));
                    })}
                  </tbody>
                </table>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12 }}>
                <button className="btn" disabled={entQ.isFetching || entMeta.page <= 1} onClick={() => setEntPage((p) => p - 1)}>Anterior</button>
                <span style={{ fontSize: 13, color: "var(--muted)" }}>Página {entMeta.page} de {entMeta.totalPages} · {entMeta.total} registros</span>
                <button className="btn" disabled={entQ.isFetching || entMeta.page >= entMeta.totalPages} onClick={() => setEntPage((p) => p + 1)}>Siguiente</button>
                <select className="input" value={entLimit} aria-label="Registros por página"
                  onChange={(e) => { setEntLimit(Number(e.target.value)); setEntPage(1); }}>
                  <option value={10}>10 / pág.</option>
                  <option value={20}>20 / pág.</option>
                  <option value={50}>50 / pág.</option>
                </select>
              </div>
            </>
          )}
        </section>
      )}

      {/* ── Tab: Control diario ── */}
      {activeTab === "diario" && (
        <section className="card">
          {/* Header + controles de período */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12, marginBottom: 12 }}>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800 }}>Control de stock</h3>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <select className="input" value={dailyDatePreset} aria-label="Período"
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "personalizado") setDailyDatePreset("personalizado");
                  else applyDailyDatePreset(v);
                }}>
                <option value="hoy">Hoy</option>
                <option value="ayer">Ayer</option>
                <option value="semana">Esta semana</option>
                <option value="mes">Este mes</option>
                <option value="30dias">Últimos 30 días</option>
                <option value="personalizado">Personalizado…</option>
              </select>
              {dailyDatePreset === "personalizado" && (
                <>
                  <input className="input" type="date" value={dailyDateFrom} aria-label="Desde"
                    onChange={(e) => setDailyDateFrom(e.target.value)} />
                  <input className="input" type="date" value={dailyDateTo} aria-label="Hasta"
                    onChange={(e) => setDailyDateTo(e.target.value)} />
                </>
              )}
              {dailyStockFiltered.length > 0 && (
                <>
                  <button className="btn" onClick={() => {
                    const label = dailyDateFrom === dailyDateTo ? dailyDateFrom : `${dailyDateFrom} a ${dailyDateTo}`;
                    exportDailyStockPDF(dailyStockFiltered, label, `control-diario-${dailyDateFrom}`);
                  }} title="Exportar PDF"> PDF</button>
                  <button className="btn" onClick={() => {
                    const label = dailyDateFrom === dailyDateTo ? dailyDateFrom : `${dailyDateFrom} a ${dailyDateTo}`;
                    void exportDailyStockExcel(dailyStockFiltered, label, `control-diario-${dailyDateFrom}`);
                  }} title="Exportar Excel"> Excel</button>
                </>
              )}
            </div>
          </div>

          {/* Buscador de producto */}
          {dailyStock.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
              <div style={{ position: "relative", flex: "1 1 300px", maxWidth: 400 }}>
                <svg
                  width="13" height="13" viewBox="0 0 24 24" fill="none"
                  stroke="var(--muted)" strokeWidth="2"
                  style={{ position: "absolute", left: 9, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }}
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
                </svg>
                <input
                  className="input"
                  value={dailySearch}
                  onChange={(e) => setDailySearch(e.target.value)}
                  placeholder="Buscar por código o descripción de material…"
                  aria-label="Buscar material en control diario"
                  style={{ paddingLeft: 30, paddingRight: dailySearch ? 28 : 10, width: "100%", boxSizing: "border-box" }}
                />
                {dailySearch && (
                  <button
                    type="button"
                    onClick={() => setDailySearch("")}
                    aria-label="Limpiar búsqueda"
                    style={{
                      position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)",
                      background: "none", border: "none", cursor: "pointer", color: "var(--muted)", padding: 2,
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                      <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                    </svg>
                  </button>
                )}
              </div>
              <span style={{ fontSize: 12, color: "var(--muted)", whiteSpace: "nowrap" }}>
                {dailySearch
                  ? `${dailyStockFiltered.length} de ${dailyStock.length} material${dailyStock.length !== 1 ? "es" : ""}`
                  : `${dailyStock.length} material${dailyStock.length !== 1 ? "es" : ""}`}
              </span>
            </div>
          )}

          {dailyQ.isLoading && <p style={{ color: "var(--muted)", fontSize: 14 }} aria-busy="true">Cargando...</p>}
          {!dailyQ.isLoading && dailyStock.length === 0 ? (
            <p style={{ color: "var(--muted)" }}>Sin registros para el período seleccionado.</p>
          ) : dailyStockFiltered.length === 0 && dailySearch ? (
            <p style={{ color: "var(--muted)" }}>
              Ningún material coincide con "<strong>{dailySearch}</strong>".
              <button className="btn" style={{ marginLeft: 10, fontSize: 12 }} onClick={() => setDailySearch("")}>
                Limpiar filtro
              </button>
            </p>
          ) : dailyStockFiltered.length > 0 && (
            <table className="table">
              <thead>
                <tr>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => dailySort.handleSort("material.code")}>Material{sortArrow(dailySort.sortConfig, "material.code")}</th>
                  <th scope="col">UM</th>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => dailySort.handleSort("stockInicial")}>Stock inicial{sortArrow(dailySort.sortConfig, "stockInicial")}</th>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => dailySort.handleSort("entradas")}>Entradas{sortArrow(dailySort.sortConfig, "entradas")}</th>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => dailySort.handleSort("salidas")}>Salidas{sortArrow(dailySort.sortConfig, "salidas")}</th>
                  <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => dailySort.handleSort("stockFinal")}>Stock final{sortArrow(dailySort.sortConfig, "stockFinal")}</th>
                </tr>
              </thead>
              <tbody>
                {dailySort.sortedData.map((row) => (
                  <tr key={`${row.date}-${row.material.id}`}>
                    <td>
                      <strong>{row.material.code}</strong>
                      {" · "}
                      {dailySearch ? (
                        <HighlightMatch text={row.material.description} query={dailySearch} />
                      ) : row.material.description}
                    </td>
                    <td style={{ color: "var(--muted)", fontSize: 12 }}>{row.material.unitOfMeasure ?? "—"}</td>
                    <td>{row.stockInicial.toLocaleString("es-PY")}</td>
                    <td style={{ color: "var(--success)", fontWeight: row.entradas > 0 ? 700 : 400 }}>
                      {row.entradas > 0 ? `+${row.entradas.toLocaleString("es-PY")}` : "0"}
                    </td>
                    <td style={{ color: "var(--danger)", fontWeight: row.salidas > 0 ? 700 : 400 }}>
                      {row.salidas > 0 ? `-${row.salidas.toLocaleString("es-PY")}` : "0"}
                    </td>
                    <td style={{ fontWeight: 700 }}>{row.stockFinal.toLocaleString("es-PY")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {/* ── Tab: Salidas ── */}
      {activeTab === "salidas" && (
        <section className="card">
          <h3 style={{ marginTop: 0, fontSize: 15, fontWeight: 800, marginBottom: 16 }}>Reporte de salidas</h3>

          {/* Filtros */}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
            <SearchField value={salSearch} onChange={setSalSearch} label="Buscar salidas"
              placeholder={MOVEMENT_SEARCH.placeholder} title={MOVEMENT_SEARCH.title}
              onSearch={(search) => { setSalApplied({ search, dateFrom: salDateFrom, dateTo: salDateTo, documentoMaterialStatus: salDocumentoMaterialStatus }); setSalPage(1); }} />
            <select className="input" value={salDatePreset} aria-label="Período"
              onChange={(e) => {
                const v = e.target.value;
                if (v === "personalizado") setSalDatePreset("personalizado");
                else applySalDatePreset(v);
              }}>
              <option value="">Período</option>
              <option value="hoy">Hoy</option>
              <option value="ayer">Ayer</option>
              <option value="semana">Esta semana</option>
              <option value="mes">Este mes</option>
              <option value="30dias">Últimos 30 días</option>
              <option value="todo">Todo</option>
              <option value="personalizado">Personalizado…</option>
            </select>
            {salDatePreset === "personalizado" && (
              <>
                <input className="input" type="date" value={salDateFrom} aria-label="Desde"
                  onChange={(e) => { setSalDateFrom(e.target.value); aplicarSalidas({ dateFrom: e.target.value }); }} />
                <input className="input" type="date" value={salDateTo} aria-label="Hasta"
                  onChange={(e) => { setSalDateTo(e.target.value); aplicarSalidas({ dateTo: e.target.value }); }} />
              </>
            )}
            <select
              className="input"
              value={salDocumentoMaterialStatus}
              aria-label="Estado de Documento Material"
              onChange={(e) => { const documentoMaterialStatus = e.target.value as "" | "PENDING" | "COMPLETED"; setSalDocumentoMaterialStatus(documentoMaterialStatus); aplicarSalidas({ documentoMaterialStatus }); }}
            >
              <option value="">Todos los documentos SAP</option>
              <option value="PENDING">Documento Material pendiente</option>
              <option value="COMPLETED">Documento Material completo</option>
            </select>
            <button className="btn btn--primary" onClick={() => {
              setSalApplied({ search: salSearch, dateFrom: salDateFrom, dateTo: salDateTo, documentoMaterialStatus: salDocumentoMaterialStatus });
              setSalPage(1);
            }}>Buscar</button>
            <button className="btn" onClick={() => {
              setSalSearch(""); setSalDateFrom(""); setSalDateTo(""); setSalDatePreset(""); setSalDocumentoMaterialStatus("");
              setSalApplied({ search: "", dateFrom: "", dateTo: "", documentoMaterialStatus: "" });
              setSalPage(1);
            }}>Limpiar</button>
            {salMovements.length > 0 && (
              <>
                <ExportButton id="sal-pdf" etiqueta=" PDF" total={salMeta.total} nombre="salidas" ctx={exportCtx}
                  leer={leerSalidas} escribir={(f) => exportSalidasPDF(f, `salidas-${todayInputValue()}`)} />
                <ExportButton id="sal-excel" etiqueta=" Excel" total={salMeta.total} nombre="salidas" ctx={exportCtx}
                  leer={leerSalidas} escribir={(f) => exportSalidasExcel(f, `salidas-${todayInputValue()}`)} />
                <ExportButton id="sal-csv" etiqueta=" CSV" total={salMeta.total} nombre="salidas" ctx={exportCtx}
                  leer={leerSalidas} escribir={(f) => exportSalidasCsv(f, `salidas-${todayInputValue()}`)} />
              </>
            )}
          </div>

          {salQ.isLoading && <p style={{ color: "var(--muted)", fontSize: 14 }} aria-busy="true">Cargando...</p>}
          {salQ.isError && <div className="form-error" role="alert">No se pudo cargar el reporte.</div>}

          {!salQ.isLoading && salMovements.length === 0 && !salQ.isError && (
            <p style={{ color: "var(--muted)" }}>No hay salidas para los filtros aplicados.</p>
          )}

          {salMovements.length > 0 && (
            <>
              <div style={{ overflowX: "auto" }}>
                <table className="table" style={{ minWidth: 1190 }}>
                  <thead>
                    <tr>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => salidasSort.handleSort("createdAt")}>Fecha y hora{sortArrow(salidasSort.sortConfig, "createdAt")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => salidasSort.handleSort("material.code")}>Material{sortArrow(salidasSort.sortConfig, "material.code")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => salidasSort.handleSort("lotCode")}>Lote{sortArrow(salidasSort.sortConfig, "lotCode")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => salidasSort.handleSort("sapLot")}>Lote SAP{sortArrow(salidasSort.sortConfig, "sapLot")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => salidasSort.handleSort("documentoMaterial")}>Documento Material{sortArrow(salidasSort.sortConfig, "documentoMaterial")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => salidasSort.handleSort("quantity")}>Cantidad{sortArrow(salidasSort.sortConfig, "quantity")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => salidasSort.handleSort("material.unitOfMeasure")}>Unidad{sortArrow(salidasSort.sortConfig, "material.unitOfMeasure")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => salidasSort.handleSort("pallets")}>Pallets{sortArrow(salidasSort.sortConfig, "pallets")}</th>
                      <th scope="col">Desde</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => salidasSort.handleSort("destination")}>Destino{sortArrow(salidasSort.sortConfig, "destination")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => salidasSort.handleSort("carrier")}>Transportista{sortArrow(salidasSort.sortConfig, "carrier")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => salidasSort.handleSort("driver")}>Chofer{sortArrow(salidasSort.sortConfig, "driver")}</th>
                      <th scope="col">Notas</th>
                      <th scope="col">Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {salidasSort.sortedData.flatMap((m) => {
                      // Un lote SAP legado no debe mostrarse como si siguiera vigente —
                      // misma regla que en la etiqueta de pallet.
                      const showSapLot = sapLotApplies(m.warehouse, m.material);
                      const rows = (m.lotsDetail && m.lotsDetail.length > 0)
                        ? m.lotsDetail.map((ld) => ({ lot: ld.lotCode, sapLot: showSapLot ? (ld.sapLot ?? null) : null, pallets: ld.pallets, quantity: ld.quantity }))
                        : [{ lot: m.lotCode ?? null, sapLot: showSapLot ? (m.sapLot ?? null) : null, pallets: m.pallets ?? null, quantity: m.quantity }];
                      const voided = m.voidStatus === "VOIDED";
                      return rows.map((r, i) => (
                      <tr key={`${m.id}-${i}`} style={voided ? { opacity: 0.6 } : undefined}>
                        <td style={{ color: "var(--muted)", fontSize: 12, whiteSpace: "nowrap" }}>
                          {fmtDateTime(m.createdAt ?? m.date)}
                        </td>
                        <td><strong>{m.material.code}</strong><span style={{ color: "var(--muted)", marginLeft: 4 }}>· {m.material.description}</span></td>
                        <td style={{ fontSize: 12 }}>{r.lot ?? "—"}</td>
                        <td style={{ fontFamily: "monospace", fontSize: 12 }}>{r.sapLot ?? "—"}</td>
                        <td style={{ fontFamily: "monospace", fontSize: 12 }}>
                          {m.documentoMaterial?.trim() ? m.documentoMaterial : (
                            <span className="badge badge--estado-pendiente">{DOCUMENTO_MATERIAL_PENDING}</span>
                          )}
                        </td>
                        <td style={{ fontWeight: 600, textAlign: "right", textDecoration: voided ? "line-through" : undefined }}>{r.quantity.toLocaleString("es-PY")}</td>
                        <td style={{ color: "var(--muted)", fontSize: 12 }}>{m.material.unitOfMeasure ?? "—"}</td>
                        <td style={{ textAlign: "center" }}>{r.pallets != null ? r.pallets : "—"}</td>
                        <td style={{ fontSize: 12 }}>
                          {m.warehouse?.name ?? m.from?.warehouseName ?? "—"}{(m.location?.code ?? m.from?.locationCode) ? ` / ${m.location?.code ?? m.from?.locationCode}` : ""}
                        </td>
                        <td style={{ fontSize: 12 }}>{m.destination ?? "—"}</td>
                        <td style={{ fontSize: 12 }}>{m.carrier ?? "—"}</td>
                        <td style={{ fontSize: 12 }}>{m.driver ?? "—"}</td>
                        <td style={{ fontSize: 12, color: "var(--muted)", maxWidth: 220, minWidth: 140 }}>
                          <ExpandableText value={m.notes} label="la nota" />
                        </td>
                        <td><VoidBadge voidStatus={m.voidStatus} /></td>
                      </tr>
                      ));
                    })}
                  </tbody>
                </table>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12 }}>
                <button className="btn" disabled={salQ.isFetching || salMeta.page <= 1} onClick={() => setSalPage((p) => p - 1)}>Anterior</button>
                <span style={{ fontSize: 13, color: "var(--muted)" }}>Página {salMeta.page} de {salMeta.totalPages} · {salMeta.total} registros</span>
                <button className="btn" disabled={salQ.isFetching || salMeta.page >= salMeta.totalPages} onClick={() => setSalPage((p) => p + 1)}>Siguiente</button>
                <select className="input" value={salLimit} aria-label="Registros por página"
                  onChange={(e) => { setSalLimit(Number(e.target.value)); setSalPage(1); }}>
                  <option value={10}>10 / pág.</option>
                  <option value={20}>20 / pág.</option>
                  <option value={50}>50 / pág.</option>
                </select>
              </div>
            </>
          )}
        </section>
      )}

      {/* ── Tab: Trazabilidad ── */}
      {activeTab === "trazabilidad" && (
        <section className="card">
          <h3 style={{ marginTop: 0, fontSize: 15, fontWeight: 800, marginBottom: 16 }}>Trazabilidad por material</h3>
          <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
            <SearchableSelect options={products} value={products.find((p) => p.id === traceMaterialId) ?? null}
              onChange={(p) => setTraceMaterialId(p?.id ?? "")} getKey={(p) => p.id}
              getLabel={(p) => p.code} getDescription={(p) => p.description}
              placeholder="Buscar código o producto…" ariaLabel="Buscar material para trazabilidad"
              style={{ flex: "1 1 240px", maxWidth: 440 }} />
            <button
              className="btn btn--primary"
              onClick={() => setTraceApplied(traceMaterialId)}
              disabled={!traceMaterialId}
            >
              Buscar trazabilidad
            </button>
            {traceResult && traceResult.history.length > 0 && (
              <>
                <button className="btn" onClick={() => exportTrazabilidadPDF(traceResult.material.code, traceResult.history, `trazabilidad-${traceResult.material.code}`)} title="Exportar PDF"> PDF</button>
                <button className="btn" onClick={() => void exportTrazabilidadExcel(traceResult.material.code, traceResult.history, `trazabilidad-${traceResult.material.code}`)} title="Exportar Excel"> Excel</button>
              </>
            )}
          </div>

          {traceQ.isError && (
            <p className="form-error" role="alert" style={{ fontSize: 13 }}>
              {getFriendlyApiError(traceQ.error)}
            </p>
          )}
          {traceQ.isLoading && <p style={{ color: "var(--muted)", fontSize: 14 }} aria-busy="true">Buscando...</p>}
          {!traceApplied && (
            <p style={{ color: "var(--muted)", marginBottom: 0 }}>
              Seleccioná un material para ver su historial completo de movimientos.
            </p>
          )}
          {traceResult && traceResult.history.length === 0 && (
            <p style={{ color: "var(--muted)", marginBottom: 0 }}>Sin registros para este material.</p>
          )}
          {traceResult && traceResult.history.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {traceResult.history.map((event) => (
                <div
                  key={event.movementId}
                  style={{
                    borderLeft: `3px solid ${
                      event.voidStatus === "VOIDED" ? "var(--border)" :
                      event.type === "ENTRY"    ? "var(--success)" :
                      event.type === "EXIT"     ? "var(--danger)"  :
                      event.type === "TRANSFER" ? "var(--primary)" :
                      "var(--border)"
                    }`,
                    paddingLeft: 14, paddingTop: 4, paddingBottom: 4,
                    opacity: event.voidStatus === "VOIDED" ? 0.6 : 1,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                    <span className={MOVE_BADGE[event.type] ?? "badge"}>
                      {MOVE_LABEL[event.type] ?? event.type}
                    </span>
                    <strong style={{ textDecoration: event.voidStatus === "VOIDED" ? "line-through" : undefined }}>
                      {event.quantity.toLocaleString("es-PY")}
                    </strong>
                    <span style={{ color: "var(--muted)", fontSize: 12 }}>
                      {fmtDateTime(event.at)}
                    </span>
                    <VoidBadge voidStatus={event.voidStatus} />
                  </div>
                  <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 12, color: "var(--muted)" }}>
                    {event.documentNumber && (
                      <span>MIC/Fac/Rem.: <strong style={{ color: "var(--text)" }}>{event.documentNumber}</strong></span>
                    )}
                    {event.type === "EXIT" && (
                      <span>Documento Material: <strong style={{ color: "var(--text)" }}>{event.documentoMaterial?.trim() || DOCUMENTO_MATERIAL_PENDING}</strong></span>
                    )}
                    <span>Origen: {event.fromWarehouseName || event.warehouseName || "-"} / {event.fromLocationCode || "-"}</span>
                    <span>Destino: {event.toWarehouseName || event.destination || event.warehouseName || "-"} / {event.toLocationCode || event.locationCode || "-"}</span>
                    {event.notes && <span>Notas: {event.notes}</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* ── Tab: Control de Frescura ── */}
      {activeTab === "frescura" && (
        <section className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12, marginBottom: 16 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800 }}>Control de Frescura</h3>
              <p style={{ color: "var(--muted)", fontSize: 13, marginTop: 4, marginBottom: 0 }}>
                Lotes con fecha de vencimiento vigente, ordenados por proximidad de vencimiento.
              </p>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {freshnessData.length > 0 && (
                <button
                  className="btn"
                  onClick={() => void exportFreshnessExcel(freshnessData, `control-frescura-${todayInputValue()}`)}
                  title="Exportar Excel"
                >
                   Excel
                </button>
              )}
            </div>
          </div>

          {/* Filtros */}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
            <SearchField value={freshnessSearch} onChange={setFreshnessSearch} label="Buscar frescura por material o lote"
              placeholder={INVENTORY_SEARCH.placeholder} title={INVENTORY_SEARCH.title}
              onSearch={(search) => setFreshnessApplied(search.trim())} />
            <button
              className="btn btn--primary"
              onClick={() => setFreshnessApplied(freshnessSearch.trim())}
            >
              Buscar
            </button>
            <button
              className="btn"
              onClick={() => { setFreshnessSearch(""); setFreshnessApplied(""); }}
            >
              Limpiar
            </button>
          </div>

          {/* Leyenda semáforo */}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
            {([
              { bg: "rgba(220,38,38,0.18)", text: "#f87171", label: "Vencido" },
              { bg: "rgba(202,138,4,0.12)", text: "#d97706", label: "≤ 30 días" },
              { bg: "rgba(217,119,6,0.18)", text: "#fbbf24", label: "≤ 60 días" },
              { bg: "rgba(34,197,94,0.12)", text: "#4ade80", label: "> 60 días" },
            ] as const).map((s) => (
              <span key={s.label} style={{
                background: s.bg, color: s.text, border: `1px solid ${s.bg}`,
                borderRadius: 6, padding: "2px 10px", fontSize: 12, fontWeight: 600,
              }}>
                {s.label}
              </span>
            ))}
          </div>

          {freshnessQ.isLoading && <p style={{ color: "var(--muted)", fontSize: 14 }} aria-busy="true">Cargando...</p>}
          {freshnessQ.isError && <div className="form-error" role="alert">No se pudo cargar el reporte de frescura.</div>}
          {!freshnessQ.isLoading && freshnessData.length === 0 && !freshnessQ.isError && (
            <p style={{ color: "var(--muted)" }}>{freshnessApplied ? "No se encontraron lotes con esos criterios." : "No hay lotes con fecha de vencimiento registrada y stock disponible."}</p>
          )}

          {freshnessData.length > 0 && (
            <>
              <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                <span className="badge">Total lotes: <strong>{freshnessData.length}</strong></span>
                <span className="badge" style={{ background: "rgba(220,38,38,0.18)", color: "#f87171" }}>
                  Vencidos: <strong>{freshnessData.filter(r => r.diasRestantes < 0).length}</strong>
                </span>
                <span className="badge" style={{ background: "rgba(202,138,4,0.12)", color: "#d97706" }}>
                  Críticos (≤30d): <strong>{freshnessData.filter(r => r.diasRestantes >= 0 && r.diasRestantes <= 30).length}</strong>
                </span>
              </div>
              <div style={{ overflowX: "auto" }}>
                <table className="table" style={{ minWidth: 1000 }}>
                  <thead>
                    <tr>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => freshnessSort.handleSort("product.code")}>Código{sortArrow(freshnessSort.sortConfig, "product.code")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => freshnessSort.handleSort("product.description")}>Material{sortArrow(freshnessSort.sortConfig, "product.description")}</th>
                      <th scope="col">UM</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => freshnessSort.handleSort("lotCode")}>Lote{sortArrow(freshnessSort.sortConfig, "lotCode")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => freshnessSort.handleSort("sapLot")}>Lote SAP{sortArrow(freshnessSort.sortConfig, "sapLot")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => freshnessSort.handleSort("stockActual")}>Cantidad{sortArrow(freshnessSort.sortConfig, "stockActual")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => freshnessSort.handleSort("fechaVencimiento")}>F. Vencimiento{sortArrow(freshnessSort.sortConfig, "fechaVencimiento")}</th>
                      <th scope="col" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => freshnessSort.handleSort("diasRestantes")}>Días restantes{sortArrow(freshnessSort.sortConfig, "diasRestantes")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {freshnessSort.sortedData.map((r) => {
                      const rowBg =
                        r.diasRestantes < 0 ? "rgba(220,38,38,0.13)" :
                        r.diasRestantes <= 30 ? "rgba(202,138,4,0.13)" :
                        r.diasRestantes <= 60 ? "rgba(217,119,6,0.08)" : undefined;
                      const diasColor =
                        r.diasRestantes < 0 ? "#f87171" :
                        r.diasRestantes <= 30 ? "#d97706" :
                        r.diasRestantes <= 60 ? "#fbbf24" : "#4ade80";
                      return (
                        <tr key={r.lotId} style={rowBg ? { background: rowBg } : {}}>
                          <td style={{ fontFamily: "monospace", fontSize: 13 }}><strong>{r.product.code}</strong></td>
                          <td style={{ fontSize: 13 }}>{r.product.description}</td>
                          <td style={{ color: "var(--muted)", fontSize: 12, textAlign: "center" }}>{r.product.unitOfMeasure ?? "—"}</td>
                          <td style={{ fontSize: 12 }}>{r.lotCode}</td>
                          {/* Solo el material decide acá: esta consulta puede sumar stock de
                              varios depósitos del alcance del usuario en una sola fila, así que
                              no hay un único depósito contra el cual chequear. */}
                          <td style={{ fontFamily: "monospace", fontSize: 12, color: "var(--muted)" }}>
                            {sapLotApplies(undefined, r.product) ? (r.sapLot ?? "—") : "—"}
                          </td>
                          <td style={{ fontWeight: 600, textAlign: "right" }}>{r.stockActual.toLocaleString("es-PY")}</td>
                          <td style={{ fontSize: 12 }}>{fmtDate(r.fechaVencimiento)}</td>
                          <td style={{ fontWeight: 700, color: diasColor, textAlign: "right" }}>
                            {r.diasRestantes < 0 ? `${r.diasRestantes}` : `+${r.diasRestantes}`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {/* ── Regularization modal ── */}
      {regModal && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Regularizar movimiento"
          onClick={(e) => {
            if (e.target === e.currentTarget && !regularizeMut.isPending) {
              setRegModal(null); setRegForm(emptyReg); setRegError("");
            }
          }}
        >
          <div className="modal" style={{ maxWidth: 540 }}>
            <h3 style={{ marginTop: 0, fontSize: 15, fontWeight: 800, marginBottom: 2 }}>Regularizar movimiento</h3>
            <p style={{ color: "var(--muted)", fontSize: 12, marginBottom: 20 }}>{regModal.label}</p>

            <div style={{
              background: "var(--badge-adjout-bg)",
              border: "1px solid var(--badge-adjout-border)",
              borderRadius: 8,
              padding: "10px 14px",
              marginBottom: 16,
              fontSize: 12,
              color: "var(--badge-adjout-text)",
            }}>
              Solo se registran los campos que se modifiquen. Cada cambio queda en el log de auditoría.
            </div>

            <div style={{ display: "grid", gap: 10 }}>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, display: "block", marginBottom: 4 }}>
                  Motivo de regularización <span style={{ color: "var(--danger)" }}>*</span>
                </label>
                <textarea
                  className="input"
                  rows={2}
                  placeholder="Describir el motivo del cambio..."
                  value={regForm.reason}
                  onChange={(e) => setRegForm((p) => ({ ...p, reason: e.target.value }))}
                  style={{ resize: "vertical" }}
                  aria-required="true"
                />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                {(
                  [
                    ["documentNumber",  "N° MIC/Factura/Remito",   "text"],
                    ["supplier",        "Proveedor",        "text"],
                    ["carrier",         "Transportista",    "text"],
                    ["driver",          "Conductor",        "text"],
                    ["destination",     "Destino",          "text"],
                    ["sapLot",          "Lote SAP",         "text"],
                    ["fechaVencimiento","Fecha vencimiento","date"],
                    ["fechaFabricacion","Fecha fabricación","date"],
                  ] as [keyof RegPayload, string, string][]
                ).map(([field, label, type]) => (
                  <div key={field}>
                    <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 3 }}>{label}</label>
                    <input
                      className="input"
                      type={type}
                      placeholder={field === "sapLot" ? "ej. Z051308201" : label}
                      value={regForm[field]}
                      onChange={(e) => setRegForm((p) => ({ ...p, [field]: e.target.value }))}
                      style={field === "sapLot" ? { fontFamily: "monospace" } : {}}
                    />
                  </div>
                ))}
              </div>

              <div>
                <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 3 }}>Proveedor del lote</label>
                <input className="input" placeholder="Proveedor del lote" value={regForm.proveedor}
                  onChange={(e) => setRegForm((p) => ({ ...p, proveedor: e.target.value }))} />
              </div>

              <div>
                <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 3 }}>Notas adicionales</label>
                <textarea className="input" rows={2} placeholder="Observaciones..." value={regForm.notes}
                  onChange={(e) => setRegForm((p) => ({ ...p, notes: e.target.value }))}
                  style={{ resize: "vertical" }} />
              </div>
            </div>

            {regError && (
              <p className="form-error" role="alert" style={{ fontSize: 13, marginTop: 10, marginBottom: 0 }}>
                {regError}
              </p>
            )}

            <div style={{ display: "flex", gap: 8, marginTop: 20 }}>
              <button
                className="btn btn--primary"
                disabled={regularizeMut.isPending}
                onClick={() => {
                  if (!regModal) return;
                  if (!regForm.reason.trim()) { setRegError("El motivo es obligatorio."); return; }
                  setRegError("");
                  regularizeMut.mutate({
                    id: regModal.id,
                    payload: {
                      reason:           regForm.reason,
                      documentNumber:   regForm.documentNumber   || undefined,
                      supplier:         regForm.supplier         || undefined,
                      carrier:          regForm.carrier          || undefined,
                      driver:           regForm.driver           || undefined,
                      destination:      regForm.destination      || undefined,
                      notes:            regForm.notes            || undefined,
                      sapLot:           regForm.sapLot           || undefined,
                      fechaVencimiento: regForm.fechaVencimiento || undefined,
                      fechaFabricacion: regForm.fechaFabricacion || undefined,
                      proveedor:        regForm.proveedor        || undefined,
                    },
                  });
                }}
              >
                {regularizeMut.isPending ? "Guardando..." : "Confirmar regularización"}
              </button>
              <button
                className="btn"
                disabled={regularizeMut.isPending}
                onClick={() => { setRegModal(null); setRegForm(emptyReg); setRegError(""); }}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Tab: KPIs de Almacén (ocupación / rotación / dwell-time) ── */}
      {activeTab === "bloqueados" && <BlockedLotsTab />}

      {activeTab === "almacen" && (
        <div style={{ display: "grid", gap: 22 }}>

          {/* ── Ocupación ── */}
          <section>
            <h3 style={{ fontSize: 15, fontWeight: 800, margin: "0 0 10px" }}>Ocupación</h3>
            {occupancyQ.isLoading ? (
              <p style={{ color: "var(--muted)", fontSize: 13 }}>Cargando ocupación…</p>
            ) : !occupancyQ.data ? (
              <p className="form-error">No se pudo cargar.</p>
            ) : (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 12 }}>
                  {[
                    { label: "Ocupación (ubic.)", value: `${occupancyQ.data.totals.locationOccupancyPct}%` },
                    { label: "Ocupadas", value: occupancyQ.data.totals.occupiedLocations.toLocaleString("es-PY") },
                    { label: "Libres", value: occupancyQ.data.totals.freeLocations.toLocaleString("es-PY") },
                    { label: "Pallets almacenados", value: occupancyQ.data.totals.palletsStored.toLocaleString("es-PY") },
                    { label: "Ocupación (capacidad)", value: occupancyQ.data.totals.capacityOccupancyPct != null ? `${occupancyQ.data.totals.capacityOccupancyPct}%` : "—" },
                  ].map((k) => (
                    <div key={k.label} style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 8, padding: "10px 14px" }}>
                      <div style={{ fontSize: 10, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase" }}>{k.label}</div>
                      <div style={{ fontSize: 22, fontWeight: 900, marginTop: 2 }}>{k.value}</div>
                    </div>
                  ))}
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Depósito</th><th style={{ textAlign: "right" }}>Ubicaciones</th>
                        <th style={{ textAlign: "right" }}>Ocupadas</th><th style={{ textAlign: "right" }}>Libres</th>
                        <th style={{ textAlign: "right" }}>Pallets</th><th style={{ textAlign: "right" }}>Capacidad</th>
                        <th style={{ minWidth: 160 }}>Ocupación</th>
                      </tr>
                    </thead>
                    <tbody>
                      {occupancyQ.data.warehouses.map((w) => (
                        <tr key={w.warehouseId}>
                          <td style={{ fontWeight: 600 }}>{w.warehouseName}</td>
                          <td style={{ textAlign: "right" }}>{w.totalLocations.toLocaleString("es-PY")}</td>
                          <td style={{ textAlign: "right" }}>{w.occupiedLocations.toLocaleString("es-PY")}</td>
                          <td style={{ textAlign: "right" }}>{w.freeLocations.toLocaleString("es-PY")}</td>
                          <td style={{ textAlign: "right" }}>{w.palletsStored.toLocaleString("es-PY")}</td>
                          <td style={{ textAlign: "right" }}>{w.capacityPallets > 0 ? w.capacityPallets.toLocaleString("es-PY") : "—"}</td>
                          <td>
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                              <div style={{ flex: 1, height: 8, borderRadius: 99, background: "var(--panel-hi)", overflow: "hidden" }}>
                                <div style={{ width: `${w.locationOccupancyPct}%`, height: "100%", background: w.locationOccupancyPct >= 90 ? "var(--warning)" : "var(--primary)" }} />
                              </div>
                              <span style={{ fontSize: 12, fontWeight: 700, minWidth: 34, textAlign: "right" }}>{w.locationOccupancyPct}%</span>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* ── Rotación ── */}
          <section>
            <h3 style={{ fontSize: 15, fontWeight: 800, margin: "0 0 4px" }}>Rotación</h3>
            <p style={{ fontSize: 12, color: "var(--muted)", margin: "0 0 10px" }}>
              Últimos 30 días · salidas vs stock actual (turnover = veces que rotó respecto a lo que hay hoy).
            </p>
            {rotationQ.isLoading ? (
              <p style={{ color: "var(--muted)", fontSize: 13 }}>Cargando rotación…</p>
            ) : !rotationQ.data ? (
              <p className="form-error">No se pudo cargar.</p>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 14 }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", marginBottom: 6 }}>
                    Mayor rotación (top movers)
                  </div>
                  {rotationQ.data.topMovers.length === 0 ? (
                    <p style={{ fontSize: 13, color: "var(--muted)" }}>Sin salidas en el período.</p>
                  ) : (
                    <table className="table">
                      <thead><tr><th>Material</th><th style={{ textAlign: "right" }}>Salidas</th><th style={{ textAlign: "right" }}>Stock</th><th style={{ textAlign: "right" }}>Turnover</th></tr></thead>
                      <tbody>
                        {rotationQ.data.topMovers.map((r) => (
                          <tr key={r.productId}>
                            <td><strong>{r.productCode}</strong><span style={{ color: "var(--muted)", marginLeft: 6, fontSize: 12 }}>{r.productDescription}</span></td>
                            <td style={{ textAlign: "right", fontWeight: 700 }}>{r.exitUnits.toLocaleString("es-PY")}</td>
                            <td style={{ textAlign: "right" }}>{r.currentStock.toLocaleString("es-PY")}</td>
                            <td style={{ textAlign: "right", fontWeight: 700 }} title={r.turnover === null ? "Stock agotado en el período" : undefined}>{r.turnover === null ? "∞" : r.turnover}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "var(--badge-adjout-text)", textTransform: "uppercase", marginBottom: 6 }}>
                    Stock estancado (sin salidas)
                  </div>
                  {rotationQ.data.deadStock.length === 0 ? (
                    <p style={{ fontSize: 13, color: "var(--muted)" }}>Sin mercadería estancada. </p>
                  ) : (
                    <table className="table">
                      <thead><tr><th>Material</th><th style={{ textAlign: "right" }}>Stock parado</th></tr></thead>
                      <tbody>
                        {rotationQ.data.deadStock.map((r) => (
                          <tr key={r.productId}>
                            <td><strong>{r.productCode}</strong><span style={{ color: "var(--muted)", marginLeft: 6, fontSize: 12 }}>{r.productDescription}</span></td>
                            <td style={{ textAlign: "right", fontWeight: 700, color: "var(--badge-adjout-text)" }}>{r.currentStock.toLocaleString("es-PY")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* ── Dwell-time / antigüedad ── */}
          <section>
            <h3 style={{ fontSize: 15, fontWeight: 800, margin: "0 0 4px" }}>Antigüedad de pallets (dwell-time)</h3>
            <p style={{ fontSize: 12, color: "var(--muted)", margin: "0 0 10px" }}>
              Cuánto llevan los pallets en stock. Los pallet-días acumulados son la base para facturar almacenaje.
            </p>
            {dwellQ.isLoading ? (
              <p style={{ color: "var(--muted)", fontSize: 13 }}>Cargando antigüedad…</p>
            ) : !dwellQ.data ? (
              <p className="form-error">No se pudo cargar.</p>
            ) : (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 12 }}>
                  {[
                    { label: "Pallets en stock", value: dwellQ.data.summary.totalPallets.toLocaleString("es-PY") },
                    { label: "Antigüedad prom.", value: `${dwellQ.data.summary.avgAgeDays} d` },
                    { label: "Pallet-días acum.", value: dwellQ.data.summary.totalPalletDays.toLocaleString("es-PY") },
                  ].map((k) => (
                    <div key={k.label} style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 8, padding: "10px 14px" }}>
                      <div style={{ fontSize: 10, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase" }}>{k.label}</div>
                      <div style={{ fontSize: 22, fontWeight: 900, marginTop: 2 }}>{k.value}</div>
                    </div>
                  ))}
                </div>
                {/* Buckets de antigüedad */}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8, marginBottom: 14 }}>
                  {[
                    { label: "0–7 días", value: dwellQ.data.summary.buckets.d0_7, color: "var(--success)" },
                    { label: "8–30 días", value: dwellQ.data.summary.buckets.d8_30, color: "var(--primary)" },
                    { label: "31–90 días", value: dwellQ.data.summary.buckets.d31_90, color: "var(--warning)" },
                    { label: "90+ días", value: dwellQ.data.summary.buckets.d90plus, color: "var(--danger)" },
                  ].map((b) => (
                    <div key={b.label} style={{ border: `1px solid var(--border)`, borderLeft: `3px solid ${b.color}`, borderRadius: 8, padding: "8px 12px" }}>
                      <div style={{ fontSize: 11, color: "var(--muted)" }}>{b.label}</div>
                      <div style={{ fontSize: 18, fontWeight: 900, color: b.color }}>{b.value.toLocaleString("es-PY")}</div>
                    </div>
                  ))}
                </div>
                {dwellQ.data.oldest.length > 0 && (
                  <div style={{ overflowX: "auto" }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", marginBottom: 6 }}>Pallets más antiguos</div>
                    <table className="table">
                      <thead>
                        <tr><th>Pallet</th><th>Material</th><th>Lote</th><th>Ubicación</th><th style={{ textAlign: "right" }}>Cant.</th><th style={{ textAlign: "right" }}>Días</th></tr>
                      </thead>
                      <tbody>
                        {dwellQ.data.oldest.map((p) => (
                          <tr key={p.id}>
                            <td style={{ fontFamily: "monospace", fontWeight: 600 }}>{p.code}</td>
                            <td>{p.productCode}<span style={{ color: "var(--muted)", marginLeft: 6, fontSize: 12 }}>{p.productDescription}</span></td>
                            <td style={{ fontFamily: "monospace", fontSize: 12 }}>{p.lotCode}</td>
                            <td style={{ fontSize: 12, color: "var(--muted)" }}>{p.warehouseName ?? "—"}{p.locationCode ? ` / ${p.locationCode}` : ""}</td>
                            <td style={{ textAlign: "right" }}>{p.quantity.toLocaleString("es-PY")}</td>
                            <td style={{ textAlign: "right", fontWeight: 700, color: p.ageDays > 90 ? "var(--danger)" : p.ageDays > 30 ? "var(--warning)" : "var(--text)" }}>{p.ageDays}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </section>

        </div>
      )}
    </div>
  );
}
