import { api } from "./client";
import type { LotPallet } from "./pallets";
import type { Paginado } from "./products";

export type Lot = {
  id: string;
  lotCode: string;
  productId: string;
  fechaVencimiento?: string | null;
  fechaFabricacion?: string | null;
  proveedor?: string | null;
  sapLot?: string | null;
  stockActual: number;
  status?: string;
  /** Bloqueo vigente (sólo con status BLOQUEADO). Ver `blockLot`. */
  blockedReason?: string | null;
  blockedNote?: string | null;
  blockedAt?: string | null;
  blockedById?: string | null;
  product?: { id: string; code: string; description: string; usesSapLot?: boolean };
  /** Pallets — embebidos en FEFO siempre; en `/lots` solo si se pide includePallets=true */
  pallets?: LotPallet[];
  /** Conteos siempre incluidos en `/lots` (no en FEFO) */
  availablePalletsCount?: number;
  exitedPalletsCount?: number;
  totalPalletsCount?: number;
};

/** Genera el lote SAP del día: letra-año + mes + día + 08201 (A=2001, ..., Z=2026) */
export function generateSapLot(date = new Date()): string {
  const letter = String.fromCharCode(65 + (date.getFullYear() - 2001));
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${letter}${mm}${dd}08201`;
}

export async function listLots(productId?: string, sapLot?: string, includePallets = false, warehouseId?: string): Promise<Lot[]> {
  const { data } = await api.get<Lot[]>("/lots", {
    params: {
      ...(productId ? { productId } : {}),
      ...(sapLot ? { sapLot } : {}),
      ...(includePallets ? { includePallets: "true" } : {}),
      ...(warehouseId ? { warehouseId } : {}),
    },
  });
  return data;
}

/**
 * Lotes de a una página. El backend pagina sólo si recibe `page` o `limit`;
 * sin eso devuelve todo, que es lo que siguen usando los selectores.
 */
export async function listLotsPage(
  page: number,
  limit = 50,
  filtros: { productId?: string; sapLot?: string; warehouseId?: string } = {},
): Promise<Paginado<Lot>> {
  const { data } = await api.get<Paginado<Lot>>("/lots", {
    params: {
      page,
      limit,
      ...(filtros.productId ? { productId: filtros.productId } : {}),
      ...(filtros.sapLot ? { sapLot: filtros.sapLot } : {}),
      ...(filtros.warehouseId ? { warehouseId: filtros.warehouseId } : {}),
    },
  });
  return data;
}

/** Lotes disponibles ordenados por FEFO. Filtra por productId, sapLot, locationId o combinaciones. */
export async function fefoLots(productId?: string, sapLot?: string, locationId?: string, warehouseId?: string): Promise<Lot[]> {
  const { data } = await api.get<Lot[]>("/lots/fefo", {
    params: {
      ...(productId ? { productId } : {}),
      ...(sapLot ? { sapLot } : {}),
      ...(locationId ? { locationId } : {}),
      ...(warehouseId ? { warehouseId } : {}),
    },
  });
  return data;
}

export async function createLot(payload: {
  lotCode: string;
  productId: string;
  fechaVencimiento?: string;
  fechaFabricacion?: string;
  proveedor?: string;
  sapLot?: string;
}): Promise<Lot> {
  const { data } = await api.post<Lot>("/lots", payload);
  return data;
}

export async function updateLot(
  id: string,
  payload: Partial<{
    lotCode: string;
    fechaVencimiento: string;
    fechaFabricacion: string;
    proveedor: string;
    sapLot: string;
  }>,
): Promise<Lot> {
  const { data } = await api.patch<Lot>(`/lots/${id}`, payload);
  return data;
}

/** Motivos de bloqueo — espejo de `lot-block.ts` del backend. */
export const LOT_BLOCK_REASONS = ["CALIDAD", "RECLAMO", "VENCIMIENTO", "INVESTIGACION", "OTRO"] as const;
export type LotBlockReason = (typeof LOT_BLOCK_REASONS)[number];
export const LOT_BLOCK_REASON_LABEL: Record<LotBlockReason, string> = {
  CALIDAD: "Calidad",
  RECLAMO: "Reclamo de cliente",
  VENCIMIENTO: "Vencimiento",
  INVESTIGACION: "Investigación",
  OTRO: "Otro",
};

/** Texto corto del bloqueo vigente de un lote, para badges y avisos. */
export function lotBlockSummary(lot: Pick<Lot, "blockedReason" | "blockedNote">): string {
  const motivo = LOT_BLOCK_REASON_LABEL[lot.blockedReason as LotBlockReason] ?? "motivo sin registrar";
  return lot.blockedNote?.trim() ? `${motivo} — ${lot.blockedNote.trim()}` : motivo;
}

/** Bloquea el lote para salidas. Requiere el permiso Lotes → Bloquear / liberar. */
export async function blockLot(id: string, payload: { reason: LotBlockReason; note?: string }) {
  const { data } = await api.post(`/lots/${id}/block`, payload);
  return data;
}

export async function unblockLot(id: string, note: string) {
  const { data } = await api.post(`/lots/${id}/unblock`, { note });
  return data;
}

export type LotBlockHistoryEntry = {
  id: string;
  eventType: "LOTE_BLOQUEADO" | "LOTE_LIBERADO";
  description: string;
  username: string | null;
  createdAt: string;
};

export async function getLotBlockHistory(id: string): Promise<LotBlockHistoryEntry[]> {
  const { data } = await api.get<LotBlockHistoryEntry[]>(`/lots/${id}/block-history`);
  return data;
}

/**
 * Un lote con pallets o movimientos no se borra: el backend lo archiva y devuelve
 * `deactivated: true` con el motivo. Es la misma forma que usa Materiales.
 */
export type DeleteLotResult = {
  deleted: boolean;
  deactivated: boolean;
  id: string;
  reason?: string;
};

export async function deleteLot(id: string): Promise<DeleteLotResult> {
  const { data } = await api.delete<DeleteLotResult>(`/lots/${id}`);
  return data;
}
