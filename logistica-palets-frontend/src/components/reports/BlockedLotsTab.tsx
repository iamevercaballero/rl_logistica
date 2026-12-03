import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getBlockedLots, type BlockedLotRow } from "../../api/reports";
import { LOT_BLOCK_REASON_LABEL, type Lot, type LotBlockReason } from "../../api/lots";
import { useActiveWarehouseId } from "../../contexts/WarehouseContext";
import { useAuth } from "../../auth/AuthContext";
import { can } from "../../auth/permissions";
import { fmtDateTime, formatDateOnly, todayInputValue } from "../../utils/dateFormat";
import { exportBlockedLotsExcel } from "../../lib/exportExcel";
import { exportBlockedLotsPDF } from "../../lib/exportPdf";
import LotBlockModal from "../lots/LotBlockModal";

/** Desde cuántos días un bloqueo se resalta: probablemente quedó olvidado. */
const DIAS_BLOQUEO_LARGO = 30;

/**
 * Reportes → Lotes bloqueados: qué está retenido, por qué, quién lo retuvo y
 * desde cuándo, con el stock que tiene en el depósito activo. Los más viejos
 * primero. Quien puede bloquear también puede liberar desde acá.
 */
export default function BlockedLotsTab() {
  const activeWarehouseId = useActiveWarehouseId();
  const { user } = useAuth();
  const puedeLiberar = can(user, "lots", "approve");
  const [liberando, setLiberando] = useState<Lot | null>(null);

  const q = useQuery({
    queryKey: ["reports", "blocked-lots", activeWarehouseId],
    queryFn: () => getBlockedLots(activeWarehouseId),
    enabled: !!activeWarehouseId,
    staleTime: 30_000,
  });
  const filas = q.data ?? [];
  const nombre = `lotes-bloqueados-${todayInputValue()}`;

  const comoLote = (f: BlockedLotRow): Lot => ({
    id: f.lotId, lotCode: f.lotCode, productId: f.material.id, stockActual: f.quantity, status: "BLOQUEADO",
    blockedReason: f.blockedReason, blockedNote: f.blockedNote, blockedAt: f.blockedAt,
    product: { id: f.material.id, code: f.material.code, description: f.material.description },
  });

  return (
    <section className="card" aria-label="Lotes bloqueados">
      {liberando && <LotBlockModal lot={liberando} onClose={() => { setLiberando(null); void q.refetch(); }} />}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12, marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800 }}>Lotes bloqueados</h3>
          <p style={{ margin: "3px 0 0", fontSize: 13, color: "var(--muted)" }}>
            No se pueden despachar hasta liberarlos. Los bloqueos de más de {DIAS_BLOQUEO_LARGO} días se resaltan.
          </p>
        </div>
        {filas.length > 0 && (
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" onClick={() => exportBlockedLotsPDF(filas, nombre)} title="Exportar PDF">PDF</button>
            <button className="btn" onClick={() => void exportBlockedLotsExcel(filas, nombre)} title="Exportar Excel">Excel</button>
          </div>
        )}
      </div>

      {q.isLoading && <p style={{ color: "var(--muted)", fontSize: 14 }} aria-busy="true">Cargando...</p>}
      {q.isError && (
        <div className="form-error" role="alert" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span>No se pudo cargar.</span>
          <button className="btn btn--primary" onClick={() => q.refetch()}>Reintentar</button>
        </div>
      )}
      {q.data && filas.length === 0 && (
        <p style={{ color: "var(--muted)", fontSize: 14 }}>No hay lotes bloqueados en este depósito.</p>
      )}

      {filas.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table className="table" style={{ minWidth: 980 }}>
            <thead>
              <tr>
                <th scope="col">Lote</th>
                <th scope="col">Material</th>
                <th scope="col">Motivo</th>
                <th scope="col">Bloqueado por</th>
                <th scope="col">Desde</th>
                <th scope="col" style={{ textAlign: "right" }}>Stock</th>
                <th scope="col" style={{ textAlign: "center" }}>Palets</th>
                <th scope="col">Ubicaciones</th>
                {puedeLiberar && <th scope="col" />}
              </tr>
            </thead>
            <tbody>
              {filas.map((f) => {
                const largo = f.daysBlocked !== null && f.daysBlocked >= DIAS_BLOQUEO_LARGO;
                return (
                  <tr key={f.lotId}>
                    <td>
                      <strong>{f.lotCode}</strong>
                      {f.sapLot && <div style={{ fontSize: 11, fontFamily: "monospace", color: "var(--muted)" }}>{f.sapLot}</div>}
                      {f.fechaVencimiento && <div style={{ fontSize: 11, color: "var(--muted)" }}>Vence {formatDateOnly(f.fechaVencimiento)}</div>}
                    </td>
                    <td style={{ fontSize: 12 }}>
                      <strong>{f.material.code}</strong>
                      <span style={{ color: "var(--muted)", marginLeft: 4 }}>{f.material.description}</span>
                    </td>
                    <td style={{ fontSize: 12, maxWidth: 260 }}>
                      <span style={{ fontWeight: 700, color: "var(--danger)" }}>
                        {LOT_BLOCK_REASON_LABEL[f.blockedReason as LotBlockReason] ?? "Sin motivo registrado"}
                      </span>
                      {f.blockedNote && <div style={{ color: "var(--muted)" }}>{f.blockedNote}</div>}
                    </td>
                    <td style={{ fontSize: 12 }}>{f.blockedBy ?? "—"}</td>
                    <td style={{ fontSize: 12, whiteSpace: "nowrap" }}>
                      {f.blockedAt ? fmtDateTime(f.blockedAt) : "—"}
                      {f.daysBlocked !== null && (
                        <div style={{ color: largo ? "var(--warning)" : "var(--muted)", fontWeight: largo ? 700 : 400 }}>
                          {f.daysBlocked === 0 ? "hoy" : `hace ${f.daysBlocked} día${f.daysBlocked !== 1 ? "s" : ""}`}
                        </div>
                      )}
                    </td>
                    <td style={{ textAlign: "right", fontWeight: 700, whiteSpace: "nowrap" }}>
                      {f.quantity.toLocaleString("es-PY")} <span style={{ fontWeight: 400, color: "var(--muted)", fontSize: 12 }}>{f.material.unitOfMeasure ?? ""}</span>
                    </td>
                    <td style={{ textAlign: "center" }}>{f.pallets}</td>
                    <td style={{ fontSize: 12 }}>{f.locations ?? "—"}</td>
                    {puedeLiberar && (
                      <td>
                        <button className="btn" style={{ fontSize: 12, padding: "2px 10px", color: "var(--success)" }}
                          onClick={() => setLiberando(comoLote(f))} aria-label={`Liberar lote ${f.lotCode}`}>
                          Liberar
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
