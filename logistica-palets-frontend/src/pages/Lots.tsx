import { Fragment, useMemo, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { deleteLot, listLots, lotBlockSummary, updateLot, type Lot } from "../api/lots";
import LotBlockModal from "../components/lots/LotBlockModal";
import SearchField from "../design-system/SearchField";
import { matchesInventorySearch } from "../utils/inventorySearch";
import { INVENTORY_SEARCH } from "../utils/searchFields";
import { getAllPalletsByLot, type LotPallet } from "../api/pallets";
import { listLocations } from "../api/locations";
import { useActiveWarehouseId } from "../contexts/WarehouseContext";
import { useAuth } from "../auth/AuthContext";
import { can } from "../auth/permissions";
import { useToast } from "../design-system/toast";
import { getFriendlyApiError } from "../utils/apiError";
import { Paginador } from "../components/Paginador";
import { usePaginacionLocal } from "../hooks/usePaginacionLocal";
import { daysUntil, fmtDateShort, formatDateOnly } from "../utils/dateFormat";

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="13" height="13" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
      style={{ transition: "transform 0.15s ease", transform: open ? "rotate(90deg)" : "rotate(0deg)", display: "block" }}
      aria-hidden="true"
    >
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

function PalletStatusBadge({ status }: { status: string }) {
  const cls: Record<string, string> = {
    AVAILABLE: "badge badge--entry",
    BLOCKED: "badge badge--adj-out",
    DAMAGED: "badge badge--exit",
    IN_TRANSIT: "badge badge--transfer",
    EXITED: "badge",
  };
  const label: Record<string, string> = {
    AVAILABLE: "Disponible",
    BLOCKED: "Bloqueado",
    DAMAGED: "Dañado",
    IN_TRANSIT: "En tránsito",
    EXITED: "Despachado",
  };
  return <span className={cls[status] ?? "badge"}>{label[status] ?? status}</span>;
}

function ExpiryBadge({ fecha }: { fecha?: string | null }) {
  const d = daysUntil(fecha);
  if (d == null) return null;

  let color: string;
  let bg: string;
  let border: string;
  let label: string;

  if (d < 0) {
    color = "var(--danger)"; bg = "rgba(239,68,68,0.12)"; border = "rgba(239,68,68,0.35)";
    label = `Vencido (${Math.abs(d)}d)`;
  } else if (d === 0) {
    color = "var(--danger)"; bg = "rgba(239,68,68,0.12)"; border = "rgba(239,68,68,0.35)";
    label = "¡Vence hoy!";
  } else if (d <= 15) {
    color = "var(--danger)"; bg = "rgba(239,68,68,0.10)"; border = "rgba(239,68,68,0.28)";
    label = `${d}d`;
  } else if (d <= 60) {
    color = "var(--warning)"; bg = "rgba(245,158,11,0.10)"; border = "rgba(245,158,11,0.28)";
    label = `${d}d`;
  } else {
    color = "var(--success)"; bg = "rgba(16,185,129,0.10)"; border = "rgba(16,185,129,0.25)";
    label = `${d}d`;
  }

  return (
    <span
      style={{
        display: "inline-flex", alignItems: "center", gap: 4,
        padding: "2px 7px", borderRadius: 999, fontSize: 11, fontWeight: 700,
        color, background: bg, border: `1px solid ${border}`, whiteSpace: "nowrap",
      }}
      aria-label={`${d < 0 ? "Vencido hace" : "Vence en"} ${Math.abs(d)} días`}
    >
      {d <= 15 && d >= 0 && (
        <span style={{ width: 5, height: 5, borderRadius: "50%", background: color, display: "inline-block", flexShrink: 0 }} aria-hidden="true" />
      )}
      {label}
    </span>
  );
}

function expiryRowStyle(fecha?: string | null): React.CSSProperties {
  const d = daysUntil(fecha);
  if (d == null) return {};
  if (d < 0) return { background: "rgba(239,68,68,0.05)" };
  if (d <= 15) return { background: "rgba(239,68,68,0.04)" };
  if (d <= 60) return { background: "rgba(245,158,11,0.03)" };
  return {};
}

function ExpandedPalletsRow({ lotId, locationMap, colCount }: { lotId: string; locationMap: Record<string, string>; colCount: number }) {
  const { data: pallets = [], isLoading } = useQuery({
    queryKey: ["pallets", "by-lot", lotId],
    queryFn: () => getAllPalletsByLot(lotId),
    staleTime: 60_000,
  });

  const active = pallets.filter((p: LotPallet) => p.status !== "EXITED");
  const exited = pallets.filter((p: LotPallet) => p.status === "EXITED");

  return (
    <tr>
      <td colSpan={colCount} style={{ padding: 0, background: "var(--bg-base)", borderBottom: "1px solid var(--border)" }}>
        {isLoading ? (
          <div style={{ padding: "14px 48px", color: "var(--muted)", fontSize: 13 }} aria-busy="true">
            Cargando pallets…
          </div>
        ) : (
          <div style={{ padding: "14px 24px 18px 52px" }}>
            {active.length > 0 && (
              <div style={{ marginBottom: exited.length > 0 ? 20 : 0 }}>
                <div style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--muted)", marginBottom: 8, display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--success)", display: "inline-block" }} aria-hidden="true" />
                  Pallets activos
                  <span className="badge" style={{ fontWeight: 700 }}>{active.length}</span>
                </div>
                <table className="table" style={{ fontSize: 12 }} aria-label="Pallets activos">
                  <thead>
                    <tr>
                      <th scope="col">Pallet</th>
                      <th scope="col" style={{ textAlign: "right" }}>Cantidad</th>
                      <th scope="col">Estado</th>
                      <th scope="col">Ubicación</th>
                      <th scope="col">Ingreso</th>
                    </tr>
                  </thead>
                  <tbody>
                    {active.map((p) => (
                      <tr key={p.id}>
                        <td style={{ fontFamily: "monospace", fontWeight: 600, letterSpacing: 0 }}>{p.code}</td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{p.quantity.toLocaleString("es-PY")}</td>
                        <td><PalletStatusBadge status={p.status} /></td>
                        <td style={{ color: "var(--text-variant)" }}>
                          {p.currentLocationId
                            ? (locationMap[p.currentLocationId] ?? <span style={{ fontFamily: "monospace", fontSize: 11, color: "var(--muted)" }}>{p.currentLocationId.slice(0, 8)}…</span>)
                            : <span style={{ color: "var(--muted)" }}>—</span>}
                        </td>
                        <td style={{ color: "var(--muted)", fontVariantNumeric: "tabular-nums" }}>{fmtDateShort(p.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {exited.length > 0 && (
              <div>
                <div style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--muted)", marginBottom: 8, display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--muted)", display: "inline-block" }} aria-hidden="true" />
                  Despachados
                  <span className="badge" style={{ fontWeight: 700 }}>{exited.length}</span>
                </div>
                <table className="table" style={{ fontSize: 12, opacity: 0.55 }} aria-label="Pallets despachados">
                  <thead>
                    <tr>
                      <th scope="col">Pallet</th>
                      <th scope="col" style={{ textAlign: "right" }}>Cantidad</th>
                      <th scope="col">Estado</th>
                      <th scope="col">Ingreso</th>
                      <th scope="col">Salida</th>
                    </tr>
                  </thead>
                  <tbody>
                    {exited.map((p) => (
                      <tr key={p.id}>
                        <td style={{ fontFamily: "monospace", textDecoration: "line-through", color: "var(--muted)", letterSpacing: 0 }}>{p.code}</td>
                        <td style={{ textAlign: "right", color: "var(--muted)", fontVariantNumeric: "tabular-nums", textDecoration: "line-through" }}>{p.quantity.toLocaleString("es-PY")}</td>
                        <td><span className="badge">Despachado</span></td>
                        <td style={{ color: "var(--muted)", fontVariantNumeric: "tabular-nums" }}>{fmtDateShort(p.createdAt)}</td>
                        <td style={{ fontVariantNumeric: "tabular-nums" }}>
                          {p.exitedAt
                            ? <span style={{ color: "var(--danger)", fontWeight: 600 }}>{fmtDateShort(p.exitedAt)}</span>
                            : <span style={{ color: "var(--muted)" }}>—</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {pallets.length === 0 && (
              <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>Sin pallets registrados para este lote.</p>
            )}
          </div>
        )}
      </td>
    </tr>
  );
}

type EditForm = {
  lotCode: string;
  sapLot: string;
  fechaVencimiento: string;
  fechaFabricacion: string;
  proveedor: string;
};

export default function LotsPage() {
  const { user } = useAuth();
  // Permisos efectivos, no el rol pelado: así un operador al que le tildaron
  // "Lotes → Editar" ve el botón (ver `auth/permissions.ts`).
  const allowEdit = can(user, "lots", "update");
  const allowDelete = can(user, "lots", "remove");
  const allowBlock = can(user, "lots", "approve");
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [soloBloqueados, setSoloBloqueados] = useState(false);
  const [blockingLot, setBlockingLot] = useState<Lot | null>(null);
  const [expandedLotId, setExpandedLotId] = useState<string | null>(null);

  const [editingLot, setEditingLot] = useState<Lot | null>(null);
  const [editForm, setEditForm] = useState<EditForm>({ lotCode: "", sapLot: "", fechaVencimiento: "", fechaFabricacion: "", proveedor: "" });

  // Lotes y ubicaciones son del depósito activo.
  const activeWarehouseId = useActiveWarehouseId();
  const scoped = !!activeWarehouseId;

  const [lotsQ, locationsQ] = useQueries({
    queries: [
      {
        queryKey: ["lots", activeWarehouseId],
        queryFn: () => listLots(undefined, undefined, false, activeWarehouseId),
        enabled: scoped,
      },
      {
        queryKey: ["locations", activeWarehouseId],
        queryFn: () => listLocations(activeWarehouseId),
        enabled: scoped,
      },
    ],
  });

  const isLoading = lotsQ.isLoading || locationsQ.isLoading;
  const isError = lotsQ.isError;

  const locationMap = useMemo<Record<string, string>>(() => {
    const m: Record<string, string> = {};
    for (const l of locationsQ.data ?? []) m[l.id] = l.code;
    return m;
  }, [locationsQ.data]);

  const filtered = useMemo(
    () => (lotsQ.data ?? []).filter((i) => matchesInventorySearch(i, search) && (!soloBloqueados || i.status === "BLOQUEADO")),
    [lotsQ.data, search, soloBloqueados],
  );
  const bloqueadosCount = useMemo(() => (lotsQ.data ?? []).filter((i) => i.status === "BLOQUEADO").length, [lotsQ.data]);

  // Render de a 50 filas: la tabla metía la lista entera en el DOM.
  const { visibles: filasVisibles, info: paginaInfo, setPagina } = usePaginacionLocal(filtered);

  const updateMut = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Parameters<typeof updateLot>[1] }) =>
      updateLot(id, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["lots"] });
      toast.success("Lote actualizado");
      setEditingLot(null);
    },
    onError: (err) => toast.error(getFriendlyApiError(err)),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteLot(id),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["lots"] });
      // El backend archiva en vez de borrar cuando el lote tiene pallets o
      // movimientos: sin este aviso, el lote sigue en la lista y parece que
      // la eliminación falló.
      toast.success(
        res.deactivated
          ? "Lote archivado. Se conserva porque tiene movimientos registrados."
          : "Lote eliminado",
      );
    },
    onError: (err) => toast.error(getFriendlyApiError(err)),
  });

  const saving = updateMut.isPending || deleteMut.isPending;

  function openEdit(lot: Lot) {
    setEditingLot(lot);
    setEditForm({
      lotCode: lot.lotCode,
      sapLot: lot.sapLot ?? "",
      fechaVencimiento: lot.fechaVencimiento ?? "",
      fechaFabricacion: lot.fechaFabricacion ?? "",
      proveedor: lot.proveedor ?? "",
    });
  }

  function handleUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!editingLot || !editForm.lotCode.trim()) return;
    updateMut.mutate({
      id: editingLot.id,
      payload: {
        lotCode: editForm.lotCode.trim(),
        // Material sin Lote SAP: no se manda el campo (el backend lo rechazaría).
        sapLot: editingLot.product?.usesSapLot === false ? undefined : editForm.sapLot.trim() || undefined,
        fechaVencimiento: editForm.fechaVencimiento || undefined,
        fechaFabricacion: editForm.fechaFabricacion || undefined,
        proveedor: editForm.proveedor.trim() || undefined,
      },
    });
  }

  function handleDelete(item: Lot) {
    if (!allowDelete) return;
    if (!window.confirm(`Eliminar lote ${item.lotCode}?`)) return;
    deleteMut.mutate(item.id);
  }

  function handleToggle(id: string) {
    setExpandedLotId((current) => (current === id ? null : id));
  }

  const COL_COUNT = 8;

  return (
    <div>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ fontSize: 26, fontWeight: 900, letterSpacing: -0.5, marginBottom: 4 }}>Lotes</h1>
        <p style={{ color: "var(--muted)", fontSize: 14 }}>
          Consultá, filtrá y editá lotes de inventario. Los lotes se crean automáticamente al registrar entradas en Movimientos.
        </p>
      </div>

      {/* Edit modal */}
      {blockingLot && <LotBlockModal lot={blockingLot} onClose={() => setBlockingLot(null)} />}

      {editingLot && (
        <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && setEditingLot(null)}>
          <div className="modal" style={{ width: "100%", maxWidth: 480, overflowY: "auto", maxHeight: "90vh" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800 }}>Editar lote</h3>
              <button onClick={() => setEditingLot(null)} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "var(--muted)", lineHeight: 1 }}>×</button>
            </div>
            <div style={{ background: "var(--bg)", borderRadius: 8, padding: "8px 12px", marginBottom: 14, fontSize: 13, color: "var(--muted)" }}>
              <strong style={{ color: "var(--text)" }}>{editingLot.product?.code}</strong>
              {editingLot.product?.description && <span> · {editingLot.product.description}</span>}
            </div>
            <form onSubmit={handleUpdate} style={{ display: "grid", gap: 10 }}>
              <div>
                <label style={{ display: "block", fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", marginBottom: 3 }}>
                  Código de lote *
                </label>
                <input
                  className="input"
                  value={editForm.lotCode}
                  onChange={(e) => setEditForm((f) => ({ ...f, lotCode: e.target.value }))}
                  required
                  style={{ fontWeight: 700 }}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", marginBottom: 3 }}>
                  Lote SAP
                </label>
                {/* Material configurado sin Lote SAP: el backend rechaza asignarle
                    uno, así que no se ofrece el campo. El valor histórico, si el
                    lote lo tiene, se sigue mostrando. */}
                {editingLot.product?.usesSapLot === false ? (
                  <div
                    className="input"
                    style={{ fontFamily: "monospace", color: "var(--muted)", display: "flex", alignItems: "center" }}
                    title="El material no utiliza Lote SAP."
                  >
                    {editingLot.sapLot ?? "—"}
                  </div>
                ) : (
                  <input
                    className="input"
                    value={editForm.sapLot}
                    onChange={(e) => setEditForm((f) => ({ ...f, sapLot: e.target.value }))}
                    placeholder="Ej: Z052608201"
                    style={{ fontFamily: "monospace" }}
                  />
                )}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <div>
                  <label style={{ display: "block", fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", marginBottom: 3 }}>
                    F. Fabricación
                  </label>
                  <input className="input" type="date" value={editForm.fechaFabricacion} onChange={(e) => setEditForm((f) => ({ ...f, fechaFabricacion: e.target.value }))} />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", marginBottom: 3 }}>
                    F. Vencimiento
                  </label>
                  <input className="input" type="date" value={editForm.fechaVencimiento} onChange={(e) => setEditForm((f) => ({ ...f, fechaVencimiento: e.target.value }))} />
                </div>
              </div>
              <div>
                <label style={{ display: "block", fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", marginBottom: 3 }}>
                  Proveedor
                </label>
                <input className="input" value={editForm.proveedor} onChange={(e) => setEditForm((f) => ({ ...f, proveedor: e.target.value }))} placeholder="Opcional" />
              </div>
              <div style={{ display: "flex", gap: 10, marginTop: 4 }}>
                <button className="btn btn--primary" type="submit" disabled={saving || !editForm.lotCode.trim()}>
                  {updateMut.isPending ? "Guardando..." : "Guardar cambios"}
                </button>
                <button type="button" className="btn" onClick={() => setEditingLot(null)}>Cancelar</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Filters */}
      <section className="card" style={{ marginBottom: 12 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <SearchField value={search} onChange={(value) => { setSearch(value); setPagina(1); }} label="Buscar lotes"
            placeholder={INVENTORY_SEARCH.placeholder} title={INVENTORY_SEARCH.title} />
          {search && (
            <button className="btn" onClick={() => setSearch("")}>Limpiar</button>
          )}
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, color: soloBloqueados ? "var(--danger)" : "var(--muted)", cursor: "pointer" }}>
            <input type="checkbox" checked={soloBloqueados} onChange={(e) => { setSoloBloqueados(e.target.checked); setPagina(1); }} />
            Solo bloqueados{bloqueadosCount > 0 ? ` (${bloqueadosCount})` : ""}
          </label>
          <span style={{ fontSize: 13, color: "var(--muted)", marginLeft: "auto" }}>
            {filtered.length} lote{filtered.length !== 1 ? "s" : ""}
          </span>
        </div>
      </section>

      {isLoading && <p aria-busy="true" style={{ color: "var(--muted)", fontSize: 14 }}>Cargando…</p>}
      {isError && (
        <p className="form-error" role="alert">
          No se pudo cargar.
          <button className="btn btn--primary" onClick={() => lotsQ.refetch()} style={{ marginLeft: 8 }}>Reintentar</button>
        </p>
      )}

      {!isLoading && !isError && (
        filtered.length === 0 ? (
          <div className="empty">
            <p className="empty__title">{search.trim() ? "Sin coincidencias" : "Sin lotes"}</p>
            <p className="empty__desc">{search.trim() ? "Probá con otro código, producto o lote." : "Los lotes se crean automáticamente al registrar entradas en el módulo de Movimientos."}</p>
          </div>
        ) : (
          <div className="card" style={{ padding: 0, overflow: "hidden" }}>
            <table className="table" aria-label="Lista de lotes">
              <thead>
                <tr>
                  <th scope="col" style={{ width: 36 }} />
                  <th scope="col">Lote proveedor</th>
                  <th scope="col">Lote SAP</th>
                  <th scope="col">Material</th>
                  <th scope="col">F. Fabricación</th>
                  <th scope="col">F. Vencimiento</th>
                  <th scope="col">En stock</th>
                  <th scope="col" style={{ width: 200 }} />
                </tr>
              </thead>
              <tbody>
                {filasVisibles.map((item) => {
                  const isOpen = expandedLotId === item.id;
                  return (
                    <Fragment key={item.id}>
                      <tr
                        style={{ cursor: "pointer", ...expiryRowStyle(item.fechaVencimiento) }}
                        onClick={() => handleToggle(item.id)}
                        aria-expanded={isOpen}
                      >
                        <td style={{ paddingLeft: 14, paddingRight: 0 }}>
                          <span style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, borderRadius: "var(--radius-sm)", background: isOpen ? "var(--primary-light)" : undefined, color: isOpen ? "var(--primary-text)" : "var(--muted)" }}>
                            <ChevronIcon open={isOpen} />
                          </span>
                        </td>
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span style={{ fontWeight: 600 }}>{item.lotCode}</span>
                            {item.status === "BLOQUEADO" && (
                              <span title={`Bloqueado para salidas: ${lotBlockSummary(item)}`}
                                style={{ fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 999, background: "rgba(239,68,68,0.10)", color: "var(--danger)", border: "1px solid rgba(239,68,68,0.30)", whiteSpace: "nowrap" }}>
                                Bloqueado
                              </span>
                            )}
                            {item.status === "PENDING_REGULARIZATION" && (
                              <span style={{ fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 999, background: "rgba(245,158,11,0.10)", color: "var(--warning)", border: "1px solid rgba(245,158,11,0.28)", whiteSpace: "nowrap" }}>
                                Pend. regularizar
                              </span>
                            )}
                            {/* Un lote archivado sigue en la lista —su historia se
                                conserva—, así que necesita distinguirse a simple
                                vista de uno operativo. */}
                            {item.status === "ARCHIVED" && (
                              <span style={{ fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 999, background: "var(--surface-2, rgba(120,120,120,0.10))", color: "var(--muted)", border: "1px solid rgba(120,120,120,0.28)", whiteSpace: "nowrap" }}>
                                Archivado
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          {item.sapLot
                            ? <span style={{ fontSize: 12, fontWeight: 600, fontFamily: "monospace", color: "var(--primary-text)" }}>{item.sapLot}</span>
                            : <span style={{ color: "var(--muted)", fontSize: 12 }}>—</span>}
                        </td>
                        <td style={{ fontSize: 12 }}>
                          <strong>{item.product?.code ?? "—"}</strong>
                          <span style={{ color: "var(--muted)", marginLeft: 6 }}>{item.product?.description ?? ""}</span>
                        </td>
                        <td style={{ fontSize: 12, color: "var(--muted)" }}>
                          {item.fechaFabricacion
                            ? formatDateOnly(item.fechaFabricacion)
                            : <span style={{ color: "var(--muted)" }}>—</span>}
                        </td>
                        <td style={{ fontSize: 12 }}>
                          {item.fechaVencimiento
                            ? (
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <span style={{ fontVariantNumeric: "tabular-nums", color: "var(--text-variant)" }}>
                                  {formatDateOnly(item.fechaVencimiento)}
                                </span>
                                <ExpiryBadge fecha={item.fechaVencimiento} />
                              </div>
                            )
                            : <span style={{ color: "var(--muted)" }}>—</span>}
                        </td>
                        <td style={{ fontWeight: 700 }}>
                          <span style={{ color: item.stockActual <= 0 ? "var(--danger)" : "inherit" }}>
                            {item.stockActual.toLocaleString("es-PY")}
                          </span>
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                            {allowEdit && (
                              <button
                                className="btn"
                                style={{ fontSize: 12, padding: "2px 10px", height: 28 }}
                                onClick={() => openEdit(item)}
                                disabled={saving}
                                aria-label={`Editar lote ${item.lotCode}`}
                              >
                                Editar
                              </button>
                            )}
                            {allowBlock && (item.status === "BLOQUEADO" || item.status === "NORMAL" || !item.status) && (
                              <button
                                className="btn"
                                style={{ fontSize: 12, padding: "2px 10px", height: 28, color: item.status === "BLOQUEADO" ? "var(--success)" : "var(--danger)" }}
                                onClick={() => setBlockingLot(item)}
                                aria-label={`${item.status === "BLOQUEADO" ? "Liberar" : "Bloquear"} lote ${item.lotCode}`}
                              >
                                {item.status === "BLOQUEADO" ? "Liberar" : "Bloquear"}
                              </button>
                            )}
                            {allowDelete && (
                              <button
                                className="btn"
                                style={{ fontSize: 12, padding: "2px 10px", height: 28, color: "var(--danger)" }}
                                onClick={() => handleDelete(item)}
                                disabled={saving}
                                aria-label={`Eliminar lote ${item.lotCode}`}
                              >
                                Eliminar
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {isOpen && <ExpandedPalletsRow lotId={item.id} locationMap={locationMap} colCount={COL_COUNT} />}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      )}

      <Paginador info={paginaInfo} onPagina={setPagina} etiqueta="lotes" />
    </div>
  );
}
