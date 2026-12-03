import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  blockLot,
  getLotBlockHistory,
  LOT_BLOCK_REASON_LABEL,
  LOT_BLOCK_REASONS,
  unblockLot,
  type Lot,
  type LotBlockReason,
} from "../../api/lots";
import { useToast } from "../../design-system/toast";
import { getFriendlyApiError } from "../../utils/apiError";
import { fmtDateTime } from "../../utils/dateFormat";

/**
 * Bloquear o liberar un lote para salidas. Bloquear pide motivo (y nota si es
 * "Otro"); liberar pide el porqué. Las dos cosas quedan en la bitácora del
 * lote, que se muestra abajo.
 */
export default function LotBlockModal({ lot, onClose }: { lot: Lot; onClose: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const bloqueado = lot.status === "BLOQUEADO";

  const [reason, setReason] = useState<LotBlockReason>("CALIDAD");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const historyQ = useQuery({
    queryKey: ["lot-block-history", lot.id],
    queryFn: () => getLotBlockHistory(lot.id),
  });

  const mut = useMutation({
    mutationFn: () => bloqueado
      ? unblockLot(lot.id, note.trim())
      : blockLot(lot.id, { reason, note: note.trim() || undefined }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["lots"] });
      void queryClient.invalidateQueries({ queryKey: ["lot-block-history", lot.id] });
      // Cambia cuánto stock es despachable: Stock actual, KPIs y Lotes bloqueados.
      void queryClient.invalidateQueries({ queryKey: ["stock"] });
      void queryClient.invalidateQueries({ queryKey: ["kpis"] });
      void queryClient.invalidateQueries({ queryKey: ["reports", "blocked-lots"] });
      toast.success(bloqueado ? `Lote ${lot.lotCode} liberado` : `Lote ${lot.lotCode} bloqueado para salidas`);
      onClose();
    },
    onError: (err) => setError(getFriendlyApiError(err)),
  });

  const notaObligatoria = bloqueado || reason === "OTRO";
  const puedeConfirmar = !mut.isPending && (!notaObligatoria || note.trim().length >= 3);

  function confirmar(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!puedeConfirmar) return;
    mut.mutate();
  }

  const labelStyle: React.CSSProperties = { display: "block", fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", marginBottom: 4 };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width: "100%", maxWidth: 520 }} role="dialog" aria-labelledby="lot-block-title">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 12 }}>
          <div>
            <h3 id="lot-block-title" style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>
              {bloqueado ? "Liberar lote" : "Bloquear lote para salidas"}
            </h3>
            <p style={{ margin: "3px 0 0", fontSize: 13, color: "var(--muted)" }}>
              <strong style={{ color: "var(--text)" }}>{lot.lotCode}</strong>
              {lot.product && <> · {lot.product.code} {lot.product.description}</>}
            </p>
          </div>
          <button onClick={onClose} aria-label="Cerrar"
            style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "var(--muted)", lineHeight: 1 }}>×</button>
        </div>

        {bloqueado ? (
          <div style={{ background: "var(--badge-adjout-bg)", border: "1px solid var(--badge-adjout-border)", color: "var(--badge-adjout-text)", borderRadius: 8, padding: "8px 12px", fontSize: 13, marginBottom: 12 }}>
            Bloqueado por <strong>{LOT_BLOCK_REASON_LABEL[lot.blockedReason as LotBlockReason] ?? "motivo sin registrar"}</strong>
            {lot.blockedNote && <> — {lot.blockedNote}</>}
            {lot.blockedAt && <> · desde {fmtDateTime(lot.blockedAt)}</>}
          </div>
        ) : (
          <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
            Mientras esté bloqueado, el lote no se puede despachar por ninguna vía (salida manual, FEFO ni remito).
            Sí se puede transferir —por ejemplo a cuarentena— y dar de baja con un ajuste de salida.
          </p>
        )}

        <form onSubmit={confirmar} style={{ display: "grid", gap: 12 }}>
          {!bloqueado && (
            <div>
              <label htmlFor="lot-block-reason" style={labelStyle}>Motivo *</label>
              <select id="lot-block-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value as LotBlockReason)}>
                {LOT_BLOCK_REASONS.map((r) => <option key={r} value={r}>{LOT_BLOCK_REASON_LABEL[r]}</option>)}
              </select>
            </div>
          )}
          <div>
            <label htmlFor="lot-block-note" style={labelStyle}>
              {bloqueado ? "¿Por qué se libera? *" : `Nota${notaObligatoria ? " *" : " (opcional)"}`}
            </label>
            <textarea id="lot-block-note" className="input" rows={2} maxLength={500} value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={bloqueado ? "Ej.: Calidad aprobó el lote" : "Ej.: Retenido por laboratorio hasta el análisis"} />
          </div>

          {error && <div className="form-error" role="alert">{error}</div>}

          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={onClose}>Cancelar</button>
            <button type="submit" className="btn btn--primary" disabled={!puedeConfirmar}
              style={bloqueado ? undefined : { background: "var(--danger)", borderColor: "var(--danger)" }}>
              {mut.isPending ? "Guardando..." : bloqueado ? "Liberar lote" : "Bloquear lote"}
            </button>
          </div>
        </form>

        <div style={{ marginTop: 16, borderTop: "1px solid var(--border)", paddingTop: 10 }}>
          <div style={labelStyle}>Historial de bloqueos</div>
          {historyQ.isLoading ? (
            <p style={{ fontSize: 12, color: "var(--muted)", margin: 0 }}>Cargando…</p>
          ) : (historyQ.data ?? []).length === 0 ? (
            <p style={{ fontSize: 12, color: "var(--muted)", margin: 0 }}>Este lote nunca se bloqueó.</p>
          ) : (
            <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 6, maxHeight: 180, overflowY: "auto" }}>
              {historyQ.data!.map((h) => (
                <li key={h.id} style={{ fontSize: 12 }}>
                  <span style={{ fontWeight: 700, color: h.eventType === "LOTE_BLOQUEADO" ? "var(--danger)" : "var(--success)" }}>
                    {h.eventType === "LOTE_BLOQUEADO" ? "Bloqueado" : "Liberado"}
                  </span>
                  <span style={{ color: "var(--muted)" }}> · {fmtDateTime(h.createdAt)}{h.username ? ` · ${h.username}` : ""}</span>
                  <div style={{ color: "var(--text-variant)" }}>{h.description}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
