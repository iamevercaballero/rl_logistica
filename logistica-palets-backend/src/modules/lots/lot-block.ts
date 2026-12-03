/**
 * Bloqueo de lote: reglas compartidas entre Lotes (que bloquea y libera) y
 * Movimientos (que hace cumplir el bloqueo en las salidas).
 *
 * Un lote BLOQUEADO no puede despacharse por ninguna vía de salida (manual,
 * FEFO automático o remito). Sí se puede transferir —para llevarlo a la zona
 * de cuarentena—, darlo de baja por un ajuste de salida aprobado (merma,
 * rotura, destrucción) y anular la entrada que lo creó.
 */
export const LOT_STATUS_BLOCKED = 'BLOQUEADO';

export const lotBlockReasons = ['CALIDAD', 'RECLAMO', 'VENCIMIENTO', 'INVESTIGACION', 'OTRO'] as const;
export type LotBlockReason = (typeof lotBlockReasons)[number];

export const LOT_BLOCK_REASON_LABEL: Record<LotBlockReason, string> = {
  CALIDAD: 'Calidad',
  RECLAMO: 'Reclamo de cliente',
  VENCIMIENTO: 'Vencimiento',
  INVESTIGACION: 'Investigación',
  OTRO: 'Otro',
};

export function lotBlockReasonLabel(reason?: string | null): string {
  return (reason && LOT_BLOCK_REASON_LABEL[reason as LotBlockReason]) || 'sin motivo registrado';
}

/**
 * Mensaje para quien intenta despachar un lote bloqueado: qué lote, por qué y
 * qué hacer. `bloqueadoPor` es el nombre de usuario, si se pudo resolver.
 */
export function lotBlockedExitMessage(
  lot: { lotCode: string; blockedReason?: string | null; blockedNote?: string | null },
  bloqueadoPor?: string | null,
): string {
  const motivo = lotBlockReasonLabel(lot.blockedReason);
  const nota = lot.blockedNote?.trim() ? ` — ${lot.blockedNote.trim()}` : '';
  const quien = bloqueadoPor ? ` por ${bloqueadoPor}` : '';
  return (
    `El lote "${lot.lotCode}" está bloqueado${quien} (${motivo}${nota}) y no se puede despachar. ` +
    `Si ya se puede liberar, hacelo desde Lotes.`
  );
}
