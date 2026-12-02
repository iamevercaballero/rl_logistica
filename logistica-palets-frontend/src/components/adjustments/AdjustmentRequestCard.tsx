import { useState } from "react";
import AdjustmentLinesDetail from "./AdjustmentLinesDetail";
import type { AdjustmentRequest } from "../../api/adjustments";
import { formatDateOnly } from "../../utils/dateFormat";

/*
 * Tarjeta de una solicitud de ajuste (RLAI/RLAO) en la pestaña Solicitudes de
 * Diferencia de inventario. Se separó de la página cuando el formulario y el
 * listado pasaron a pestañas distintas.
 */

const STATUS_LABEL: Record<string, string> = {
  BORRADOR: "Borrador",
  PENDIENTE_APROBACION: "Pendiente aprobación",
  APROBADO: "Aprobado",
  RECHAZADO: "Rechazado",
};
const STATUS_COLOR: Record<string, string> = {
  BORRADOR: "var(--muted)",
  PENDIENTE_APROBACION: "var(--warning)",
  APROBADO: "var(--success)",
  RECHAZADO: "var(--danger)",
};

// ── Tarjeta de solicitud ─────────────────────────────────────────────────────
export default function AdjustmentRequestCard({ adj, canApprove, rejectingId, rejectReason, onApprove, onStartReject, onConfirmReject, onCancelReject, onRejectReasonChange, onCancel, onLog, onSubmitDraft, approving, rejecting, submittingDraft }: {
  adj: AdjustmentRequest; canApprove: boolean;
  rejectingId: string | null; rejectReason: string;
  onApprove: () => void; onStartReject: () => void; onConfirmReject: () => void; onCancelReject: () => void;
  onRejectReasonChange: (v: string) => void; onCancel: () => void; onLog: () => void; onSubmitDraft: () => void;
  approving: boolean; rejecting: boolean; submittingDraft: boolean;
}) {
  const approvalBlocked = adj.approvalBlockedReason ?? null;
  const isPending = adj.status === "PENDIENTE_APROBACION";
  /*
   * El detalle arranca abierto en las que esperan aprobación: es justo lo que
   * hay que mirar para decidir, y tenerlo detrás de un clic hacía que se
   * aprobara viendo nada más que el número de la solicitud.
   */
  const [verDetalle, setVerDetalle] = useState(isPending);
  const isDraft = adj.status === "BORRADOR";
  const isEditable = adj.status === "BORRADOR" || adj.status === "RECHAZADO";
  const isRejecting = rejectingId === adj.id;

  return (
    <div style={{ border: `1.5px solid ${isPending ? "var(--warning)" : "var(--border)"}`, borderRadius: 10, padding: "10px 14px", background: "var(--bg)" }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontWeight: 800, fontSize: 14 }}>{adj.code}</span>
            <span className="badge" style={{ fontSize: 10, background: adj.type === "ADJUSTMENT_IN" ? "var(--success)" : "var(--danger)", color: "#fff" }}>
              {adj.type === "ADJUSTMENT_IN" ? "ENTRADA" : "SALIDA"}
            </span>
            <span style={{ fontSize: 12, fontWeight: 700, color: STATUS_COLOR[adj.status] ?? "var(--muted)" }}>{STATUS_LABEL[adj.status] ?? adj.status}</span>
            <span className="badge" style={{ fontSize: 11 }}>{adj.reason.replace(/_/g, " ")}</span>
          </div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4, display: "flex", gap: 12, flexWrap: "wrap" }}>
            <span>{formatDateOnly(adj.createdAt)}</span>
            <span>{adj.totalLines} material{adj.totalLines !== 1 ? "es" : ""}</span>
            <span style={{ fontWeight: 700 }}>{adj.totalQuantity.toLocaleString("es-PY")} unid.</span>
            {adj.notes && <span style={{ fontStyle: "italic" }}>"{adj.notes}"</span>}
          </div>
          {adj.rejectReason && (
            <div style={{ fontSize: 12, color: "var(--danger)", marginTop: 4 }}>⚠ Rechazado: {adj.rejectReason}</div>
          )}
          {isPending && canApprove && approvalBlocked && (
            <div style={{ fontSize: 12, color: "var(--warning)", marginTop: 4 }}>⊘ {approvalBlocked}</div>
          )}
        </div>
        <div style={{ display: "flex", gap: 8, flexShrink: 0, flexWrap: "wrap" }}>
          <button
            className="btn"
            style={{ fontSize: 12, padding: "5px 10px" }}
            onClick={() => setVerDetalle((v) => !v)}
            aria-expanded={verDetalle}
            title={verDetalle ? "Ocultar qué se ajusta" : "Ver qué se ajusta"}
          >
            {verDetalle ? "▲ Detalle" : "▼ Detalle"}
          </button>
          <button className="btn" style={{ fontSize: 12, padding: "5px 10px" }} onClick={onLog} title="Ver bitácora y adjuntos"></button>
          {isDraft && (
            <button className="btn btn--primary" style={{ fontSize: 12 }} onClick={onSubmitDraft} disabled={submittingDraft}>
              {submittingDraft ? "Enviando..." : "Enviar a aprobación"}
            </button>
          )}
          {isPending && canApprove && !isRejecting && (
            <>
              {/* El rechazo sigue disponible para el creador: devuelve la solicitud
                  a borrador, no mueve stock. Lo que la segregacion bloquea es aprobar. */}
              <button className="btn btn--primary" style={{ fontSize: 12 }} onClick={onApprove}
                disabled={approving || !!approvalBlocked} title={approvalBlocked ?? undefined}>
                {approving ? "Aprobando..." : "✓ Aprobar"}</button>
              <button className="btn" style={{ fontSize: 12, color: "var(--danger)" }} onClick={onStartReject}>✕ Rechazar</button>
            </>
          )}
          {isEditable && (
            <button className="btn" style={{ fontSize: 12, color: "var(--danger)" }} onClick={onCancel}>Anular</button>
          )}
        </div>
      </div>
      {isRejecting && (
        <div style={{ marginTop: 10, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input className="input" style={{ flex: 1, minWidth: 200 }} placeholder="Motivo del rechazo *"
            value={rejectReason} onChange={(e) => onRejectReasonChange(e.target.value)} autoFocus />
          <button className="btn btn--primary" style={{ fontSize: 12, color: "var(--danger)", borderColor: "var(--danger)" }}
            onClick={onConfirmReject} disabled={!rejectReason.trim() || rejecting}>{rejecting ? "Rechazando..." : "Confirmar rechazo"}</button>
          <button className="btn" style={{ fontSize: 12 }} onClick={onCancelReject}>Cancelar</button>
        </div>
      )}
      {verDetalle && <AdjustmentLinesDetail requestId={adj.id} type={adj.type} />}
    </div>
  );
}
