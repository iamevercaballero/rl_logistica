/**
 * Bloqueo de lote (fase 1).
 *
 * El estado BLOQUEADO existía en `lots.status` pero ninguna salida lo
 * respetaba. Estos tests fijan las reglas:
 *   - frena toda salida: manual por palet, FEFO automático y remito;
 *   - frena corregir una salida para sacar MÁS;
 *   - deja transferir (a cuarentena) y dar de baja por ajuste de salida;
 *   - bloquear y liberar exigen motivo y dejan rastro en la bitácora;
 *   - el PATCH genérico ya no sirve de atajo.
 *
 * Requiere la base de docker-compose.test.yml levantada.
 */
import { DataSource } from 'typeorm';
import { BadRequestException } from '@nestjs/common';
import { MovementsService } from '../src/modules/movements/movements.service';
import { DocumentSequenceService } from '../src/modules/movements/document-sequence.service';
import { PilasService } from '../src/modules/pilas/pilas.service';
import { UploadsService } from '../src/modules/uploads/uploads.service';
import { LotsService } from '../src/modules/lots/lots.service';
import { LotBlockService } from '../src/modules/lots/lot-block.service';
import { Attachment } from '../src/modules/uploads/entities/attachment.entity';
import { DocumentEvent } from '../src/modules/uploads/entities/document-event.entity';
import { Lot } from '../src/modules/lots/entities/lot.entity';
import { Pallet } from '../src/modules/pallets/entities/pallet.entity';
import { Product } from '../src/modules/products/entities/product.entity';
import { Location } from '../src/modules/locations/entities/location.entity';
import type { EventsGateway } from '../src/modules/events/events.gateway';
import type { CacheService } from '../src/modules/cache/cache.service';
import { createAccessService, createTestDataSource, resetDb, seedBasics, TEST_USER_ID, type Basics } from './test-datasource';

const noopEvents = { emitMovementCreated() {}, emitStockUpdated() {}, emitAdjustmentsChanged() {} } as unknown as EventsGateway;
const noopCache = { delPattern: async () => {} } as unknown as CacheService;

let ds: DataSource;
let movements: MovementsService;
let lots: LotsService;
let blocks: LotBlockService;
let base: Basics;

beforeAll(async () => {
  ds = createTestDataSource();
  await ds.initialize();
  const uploads = new UploadsService(ds.getRepository(Attachment), ds.getRepository(DocumentEvent));
  movements = new MovementsService(
    ds, noopEvents, noopCache, new DocumentSequenceService(), uploads, new PilasService(), createAccessService(ds),
  );
  lots = new LotsService(ds.getRepository(Lot), ds.getRepository(Product), ds.getRepository(Pallet));
  blocks = new LotBlockService(ds, uploads);
}, 60_000);

afterAll(async () => {
  if (ds?.isInitialized) await ds.destroy();
});

beforeEach(async () => {
  await resetDb(ds);
  base = await seedBasics(ds);
});

/** Entrada de un lote con dos palets de 50; devuelve el lote y sus palets. */
async function entrada(lotCode = 'LB-1', vence = '2027-01-01') {
  await movements.create({
    type: 'ENTRY', productId: base.product.id, warehouseId: base.warehouse.id, locationId: base.location.id,
    palletItems: [
      { lotCode, quantity: 50, fechaVencimiento: vence },
      { lotCode, quantity: 50, fechaVencimiento: vence },
    ],
  }, TEST_USER_ID);
  const lot = await ds.getRepository(Lot).findOneOrFail({ where: { productId: base.product.id, lotCode } });
  const pallets = await ds.getRepository(Pallet).find({ where: { lotId: lot.id }, order: { code: 'ASC' } });
  return { lot, pallets };
}

const recargar = (id: string) => ds.getRepository(Lot).findOneOrFail({ where: { id } });

describe('bloquear y liberar', () => {
  it('bloquear guarda motivo, nota, quién y cuándo, y lo deja en la bitácora', async () => {
    const { lot } = await entrada();

    await blocks.block(lot.id, { reason: 'CALIDAD', note: 'Etiquetas mal impresas' }, TEST_USER_ID);

    const l = await recargar(lot.id);
    expect(l.status).toBe('BLOQUEADO');
    expect(l.blockedReason).toBe('CALIDAD');
    expect(l.blockedNote).toBe('Etiquetas mal impresas');
    expect(l.blockedById).toBe(TEST_USER_ID);
    expect(l.blockedAt).toBeInstanceOf(Date);

    const historial = await blocks.history(lot.id);
    expect(historial).toHaveLength(1);
    expect(historial[0].eventType).toBe('LOTE_BLOQUEADO');
    expect(historial[0].description).toContain('Calidad');
    expect(historial[0].username).toBe('operador.test');
  });

  it('liberar vuelve a NORMAL, limpia el bloqueo vigente y deja el porqué', async () => {
    const { lot } = await entrada();
    await blocks.block(lot.id, { reason: 'RECLAMO' }, TEST_USER_ID);

    await blocks.unblock(lot.id, { note: 'Calidad aprobó el lote' }, TEST_USER_ID);

    const l = await recargar(lot.id);
    expect(l.status).toBe('NORMAL');
    expect(l.blockedReason).toBeNull();
    expect(l.blockedById).toBeNull();
    const historial = await blocks.history(lot.id);
    expect(historial.map((h) => h.eventType)).toEqual(['LOTE_LIBERADO', 'LOTE_BLOQUEADO']);
  });

  it('no bloquea dos veces, ni libera lo que no está bloqueado', async () => {
    const { lot } = await entrada();
    await expect(blocks.unblock(lot.id, { note: 'nada' }, TEST_USER_ID)).rejects.toBeInstanceOf(BadRequestException);
    await blocks.block(lot.id, { reason: 'CALIDAD' }, TEST_USER_ID);
    await expect(blocks.block(lot.id, { reason: 'CALIDAD' }, TEST_USER_ID)).rejects.toThrow(/ya está bloqueado/);
  });

  it('un lote pendiente de regularización no se bloquea encima: liberarlo saltearía la regularización', async () => {
    const { lot } = await entrada();
    await ds.getRepository(Lot).update(lot.id, { status: 'PENDING_REGULARIZATION' });
    await expect(blocks.block(lot.id, { reason: 'CALIDAD' }, TEST_USER_ID)).rejects.toThrow(/pendiente de regularización/);
  });

  it('el PATCH genérico no puede liberar un lote bloqueado', async () => {
    const { lot } = await entrada();
    await blocks.block(lot.id, { reason: 'CALIDAD' }, TEST_USER_ID);
    await expect(lots.update(lot.id, { status: 'NORMAL' })).rejects.toThrow(/usá "Liberar"/);
    expect((await recargar(lot.id)).status).toBe('BLOQUEADO');
  });

  it('el PATCH genérico sigue editando otros datos de un lote bloqueado', async () => {
    const { lot } = await entrada();
    await blocks.block(lot.id, { reason: 'CALIDAD' }, TEST_USER_ID);
    await lots.update(lot.id, { fechaVencimiento: '2027-06-30' });
    const l = await recargar(lot.id);
    expect(l.status).toBe('BLOQUEADO');
    expect(l.fechaVencimiento).toBe('2027-06-30');
  });
});

describe('un lote bloqueado no sale', () => {
  it('salida manual por palet: rechazada, con el motivo y quién lo bloqueó, y sin tocar stock', async () => {
    const { lot, pallets } = await entrada();
    await blocks.block(lot.id, { reason: 'CALIDAD', note: 'Retenido por laboratorio' }, TEST_USER_ID);

    await expect(movements.create({
      type: 'EXIT', productId: base.product.id, warehouseId: base.warehouse.id,
      palletItems: [{ palletId: pallets[0].id, quantity: 10 }],
    }, TEST_USER_ID)).rejects.toThrow(/LB-1.*bloqueado por operador\.test.*Calidad — Retenido por laboratorio/);

    expect((await recargar(lot.id)).stockActual).toBe(100);
    expect((await ds.getRepository(Pallet).findOneByOrFail({ id: pallets[0].id })).quantity).toBe(50);
  });

  it('FEFO automático saltea el lote bloqueado aunque venza primero', async () => {
    const bloqueado = await entrada('LB-VIEJO', '2026-12-31');
    const sano = await entrada('LB-NUEVO', '2027-12-31');
    await blocks.block(bloqueado.lot.id, { reason: 'VENCIMIENTO' }, TEST_USER_ID);

    await movements.create({
      type: 'EXIT', productId: base.product.id, warehouseId: base.warehouse.id, quantity: 30,
    }, TEST_USER_ID);

    expect((await recargar(bloqueado.lot.id)).stockActual).toBe(100);
    expect((await recargar(sano.lot.id)).stockActual).toBe(70);
  });

  it('FEFO automático no despacha si sólo queda stock bloqueado', async () => {
    const { lot } = await entrada();
    await blocks.block(lot.id, { reason: 'CALIDAD' }, TEST_USER_ID);

    await expect(movements.create({
      type: 'EXIT', productId: base.product.id, warehouseId: base.warehouse.id, quantity: 10,
    }, TEST_USER_ID)).rejects.toBeInstanceOf(BadRequestException);
    expect((await recargar(lot.id)).stockActual).toBe(100);
  });

  it('remito de salida: se rechaza entero aunque otra línea sea de un lote sano', async () => {
    const bloqueado = await entrada('LB-MALO');
    const sano = await entrada('LB-BUENO');
    await blocks.block(bloqueado.lot.id, { reason: 'RECLAMO' }, TEST_USER_ID);

    await expect(movements.createDocument({
      type: 'EXIT',
      lines: [{
        productId: base.product.id,
        palletItems: [
          { palletId: sano.pallets[0].id, quantity: 10 },
          { palletId: bloqueado.pallets[0].id, quantity: 10 },
        ],
      }],
    }, TEST_USER_ID)).rejects.toThrow(/LB-MALO.*bloqueado/);

    expect((await recargar(sano.lot.id)).stockActual).toBe(100);
    expect((await recargar(bloqueado.lot.id)).stockActual).toBe(100);
  });

  it('corregir una salida para sacar MÁS de un lote bloqueado se rechaza; para sacar menos, no', async () => {
    const { lot, pallets } = await entrada();
    const salida = await movements.create({
      type: 'EXIT', productId: base.product.id, warehouseId: base.warehouse.id,
      palletItems: [{ palletId: pallets[0].id, quantity: 20 }],
    }, TEST_USER_ID);
    await blocks.block(lot.id, { reason: 'CALIDAD' }, TEST_USER_ID);

    await expect(movements.requestQuantityEdit(salida.movementId, {
      reason: 'Salieron 25',
      lots: [{ lotId: lot.id, palletEdits: [{ palletId: pallets[0].id, newQuantity: 25 }] }],
    }, TEST_USER_ID)).rejects.toThrow(/bloqueado/);

    const menos = await movements.requestQuantityEdit(salida.movementId, {
      reason: 'Salieron 15',
      lots: [{ lotId: lot.id, palletEdits: [{ palletId: pallets[0].id, newQuantity: 15 }] }],
    }, TEST_USER_ID);
    expect(menos.requests).toHaveLength(1);
  });

  it('liberado, vuelve a salir normalmente', async () => {
    const { lot, pallets } = await entrada();
    await blocks.block(lot.id, { reason: 'CALIDAD' }, TEST_USER_ID);
    await blocks.unblock(lot.id, { note: 'Liberado por calidad' }, TEST_USER_ID);

    await movements.create({
      type: 'EXIT', productId: base.product.id, warehouseId: base.warehouse.id,
      palletItems: [{ palletId: pallets[0].id, quantity: 10 }],
    }, TEST_USER_ID);
    expect((await recargar(lot.id)).stockActual).toBe(90);
  });
});

describe('lo que un lote bloqueado sí permite', () => {
  it('transferirlo a otra ubicación (p. ej. cuarentena)', async () => {
    const { lot, pallets } = await entrada();
    const cuarentena = await ds.getRepository(Location).save(
      ds.getRepository(Location).create({ code: 'Q-1', type: 'RACK', warehouse: base.warehouse, active: true }),
    );
    await blocks.block(lot.id, { reason: 'CALIDAD' }, TEST_USER_ID);

    await movements.create({
      type: 'TRANSFER', productId: base.product.id,
      fromLocationId: base.location.id, toLocationId: cuarentena.id,
      palletItems: [{ palletId: pallets[0].id, quantity: 50 }],
    }, TEST_USER_ID);

    const p = await ds.getRepository(Pallet).findOneByOrFail({ id: pallets[0].id });
    expect(p.currentLocationId).toBe(cuarentena.id);
    expect((await recargar(lot.id)).status).toBe('BLOQUEADO');
  });

  it('darlo de baja con un ajuste de salida (merma, destrucción)', async () => {
    const { lot, pallets } = await entrada();
    await blocks.block(lot.id, { reason: 'CALIDAD' }, TEST_USER_ID);

    await movements.create({
      type: 'ADJUSTMENT_OUT', productId: base.product.id, warehouseId: base.warehouse.id,
      adjustmentReason: 'MERMA',
      palletItems: [{ palletId: pallets[0].id, quantity: 50 }],
    }, TEST_USER_ID);

    expect((await recargar(lot.id)).stockActual).toBe(50);
  });
});

describe('palets retenidos', () => {
  it('un palet BLOCKED o DAMAGED mandado directo a una salida se rechaza', async () => {
    const { pallets } = await entrada();
    await ds.getRepository(Pallet).update(pallets[0].id, { status: 'BLOCKED' });
    await ds.getRepository(Pallet).update(pallets[1].id, { status: 'DAMAGED' });

    for (const [p, texto] of [[pallets[0], /bloqueado/], [pallets[1], /dañado/]] as const) {
      await expect(movements.create({
        type: 'EXIT', productId: base.product.id, warehouseId: base.warehouse.id,
        palletItems: [{ palletId: p.id, quantity: 10 }],
      }, TEST_USER_ID)).rejects.toThrow(texto);
    }
  });
});
