import type { DataSource } from 'typeorm';
import type { WarehouseScope } from '../warehouses/warehouse-access.service';
import { LOT_STATUS_BLOCKED } from '../lots/lot-block';
import { roundQuantity, sumQuantities } from '../../common/quantity';

/*
 * Consultas de stock bloqueado (bloqueo de lote, fase 2): lo que alimenta la
 * columna "Bloqueado" de Stock actual, los KPIs del Dashboard y el reporte de
 * Lotes bloqueados. Van aparte de ReportsService, que ya está en su tope de
 * tamaño.
 */

const num = (value: unknown) => Number(value) || 0;

/**
 * Stock en lotes BLOQUEADO por material y ubicación: suma de los palets vivos
 * de esos lotes. Sólo los palets ubicados — uno sin ubicación no pertenece a
 * ningún depósito y tampoco figura en `stocks` con ubicación.
 */
export async function queryBlockedStockByPosition(dataSource: DataSource, scope: WarehouseScope, locationId?: string) {
  const params: unknown[] = [LOT_STATUS_BLOCKED];
  let filtro = '';
  if (scope) { params.push(scope); filtro += ` AND loc."warehouseId" = ANY($${params.length})`; }
  if (locationId) { params.push(locationId); filtro += ` AND pa."currentLocationId" = $${params.length}`; }
  const filas = (await dataSource.query(
    `SELECT l."productId" AS "productId", pa."currentLocationId" AS "locationId", SUM(pa.quantity) AS quantity
       FROM pallets pa
       JOIN lots l ON l.id = pa."lotId"
       JOIN locations loc ON loc.id = pa."currentLocationId"
      WHERE l.status = $1 AND pa.status NOT IN ('EXITED', 'EMPTY') AND pa.quantity > 0${filtro}
      GROUP BY l."productId", pa."currentLocationId"`,
    params,
  )) as Array<{ productId: string; locationId: string; quantity: string }>;
  return filas.map((f) => ({ productId: f.productId, locationId: f.locationId, quantity: num(f.quantity) }));
}

/**
 * Lotes bloqueados, con su motivo, quién y desde cuándo, y el stock que tienen
 * en el alcance. Con un depósito elegido sólo aparecen los que tienen palets
 * ahí; sin alcance (ADMIN global) aparecen todos, aun sin stock.
 * Ordenados por antigüedad del bloqueo: los más viejos primero, que son los
 * que más probablemente estén olvidados.
 */
export async function queryBlockedLots(dataSource: DataSource, scope: WarehouseScope = null) {
  const params: unknown[] = [LOT_STATUS_BLOCKED];
  let enAlcance = 'TRUE';
  if (scope) { params.push(scope); enAlcance = `loc."warehouseId" = ANY($2)`; }
  const filas = (await dataSource.query(
    `SELECT l.id, l."lotCode", l."sapLot", l."fechaVencimiento",
            l."blockedReason", l."blockedNote", l."blockedAt",
            u.username AS "blockedBy",
            p.id AS "productId", p.code AS "productCode", p.description AS "productDescription",
            p."unitOfMeasure",
            COALESCE(SUM(pa.quantity) FILTER (WHERE pa.id IS NOT NULL AND ${enAlcance}), 0) AS quantity,
            COUNT(pa.id) FILTER (WHERE ${enAlcance}) AS pallets,
            STRING_AGG(DISTINCT loc.code, ', ') FILTER (WHERE ${enAlcance}) AS locations
       FROM lots l
       JOIN products p ON p.id = l."productId"
       LEFT JOIN users u ON u.id = l."blockedById"
       LEFT JOIN pallets pa ON pa."lotId" = l.id AND pa.status NOT IN ('EXITED', 'EMPTY') AND pa.quantity > 0
       LEFT JOIN locations loc ON loc.id = pa."currentLocationId"
      WHERE l.status = $1
      GROUP BY l.id, p.id, u.username
      ${scope ? `HAVING COUNT(pa.id) FILTER (WHERE ${enAlcance}) > 0` : ''}
      ORDER BY l."blockedAt" ASC NULLS FIRST, l."lotCode" ASC`,
    params,
  )) as Array<Record<string, unknown>>;

  const hoy = Date.now();
  return filas.map((f) => {
    const desde = f.blockedAt ? new Date(f.blockedAt as string) : null;
    return {
      lotId: f.id as string,
      lotCode: f.lotCode as string,
      sapLot: (f.sapLot as string | null) ?? null,
      fechaVencimiento: (f.fechaVencimiento as string | null) ?? null,
      blockedReason: (f.blockedReason as string | null) ?? null,
      blockedNote: (f.blockedNote as string | null) ?? null,
      blockedAt: desde,
      blockedBy: (f.blockedBy as string | null) ?? null,
      // Días bloqueado; null si se bloqueó antes de registrar la fecha.
      daysBlocked: desde ? Math.floor((hoy - desde.getTime()) / 86_400_000) : null,
      material: {
        id: f.productId as string,
        code: f.productCode as string,
        description: f.productDescription as string,
        unitOfMeasure: (f.unitOfMeasure as string | null) ?? null,
      },
      quantity: num(f.quantity),
      pallets: num(f.pallets),
      locations: (f.locations as string | null) ?? null,
    };
  });
}

/** Índices del stock bloqueado: por posición (`material|ubicación`), por material, y el total. */
export function indexBlockedStock(rows: Array<{ productId: string; locationId: string; quantity: number }>) {
  const porPosicion = new Map<string, number>();
  const porMaterial = new Map<string, number>();
  for (const b of rows) {
    porPosicion.set(`${b.productId}|${b.locationId}`, b.quantity);
    porMaterial.set(b.productId, roundQuantity((porMaterial.get(b.productId) ?? 0) + b.quantity));
  }
  return { porPosicion, porMaterial, total: sumQuantities(rows.map((b) => b.quantity)) };
}
