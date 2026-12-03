/**
 * Bloqueo de lote, fase 2: visibilidad.
 *
 * Stock actual separa lo bloqueado de lo disponible, los KPIs cuentan los
 * lotes bloqueados y el reporte los lista con motivo, quién y su stock.
 *
 * Requiere la base de docker-compose.test.yml levantada.
 */
import { DataSource } from 'typeorm';
import { MovementsService } from '../src/modules/movements/movements.service';
import { DocumentSequenceService } from '../src/modules/movements/document-sequence.service';
import { PilasService } from '../src/modules/pilas/pilas.service';
import { UploadsService } from '../src/modules/uploads/uploads.service';
import { LotBlockService } from '../src/modules/lots/lot-block.service';
import { ReportsService } from '../src/modules/reports/reports.service';
import { Attachment } from '../src/modules/uploads/entities/attachment.entity';
import { DocumentEvent } from '../src/modules/uploads/entities/document-event.entity';
import { Lot } from '../src/modules/lots/entities/lot.entity';
import { Location } from '../src/modules/locations/entities/location.entity';
import { Warehouse } from '../src/modules/warehouses/entities/warehouse.entity';
import { SapStockSnapshot } from '../src/modules/reports/entities/sap-stock.entity';
import type { EventsGateway } from '../src/modules/events/events.gateway';
import type { CacheService } from '../src/modules/cache/cache.service';
import { createAccessService, createTestDataSource, grantWarehouse, resetDb, seedBasics, TEST_USER_ID, type Basics } from './test-datasource';

const noopEvents = { emitMovementCreated() {}, emitStockUpdated() {}, emitAdjustmentsChanged() {} } as unknown as EventsGateway;
// Sin caché: cada consulta calcula de nuevo.
const noCache = { get: async () => null, set: async () => {}, delPattern: async () => {} } as unknown as CacheService;

let ds: DataSource;
let movements: MovementsService;
let blocks: LotBlockService;
let reports: ReportsService;
let base: Basics;

beforeAll(async () => {
  ds = createTestDataSource();
  await ds.initialize();
  const uploads = new UploadsService(ds.getRepository(Attachment), ds.getRepository(DocumentEvent));
  movements = new MovementsService(
    ds, noopEvents, noCache, new DocumentSequenceService(), uploads, new PilasService(), createAccessService(ds),
  );
  blocks = new LotBlockService(ds, uploads);
  reports = new ReportsService(ds, ds.getRepository(SapStockSnapshot), noCache);
}, 60_000);

afterAll(async () => {
  if (ds?.isInitialized) await ds.destroy();
});

beforeEach(async () => {
  await resetDb(ds);
  base = await seedBasics(ds);
});

async function entrada(lotCode: string, cantidades: number[], locationId = base.location.id, warehouseId = base.warehouse.id) {
  await movements.create({
    type: 'ENTRY', productId: base.product.id, warehouseId, locationId,
    palletItems: cantidades.map((quantity) => ({ lotCode, quantity, fechaVencimiento: '2027-01-01' })),
  }, TEST_USER_ID);
  return ds.getRepository(Lot).findOneOrFail({ where: { productId: base.product.id, lotCode } });
}

const scope = () => [base.warehouse.id];

describe('Stock actual separa bloqueado de disponible', () => {
  it('sin lotes bloqueados, todo es disponible', async () => {
    await entrada('L-OK', [40, 60]);
    const r = await reports.stock({}, scope());
    expect(r.totalBlocked).toBe(0);
    const [fila] = r.items as Array<{ currentQuantity: number; blockedQuantity: number; availableQuantity: number }>;
    expect(fila).toMatchObject({ currentQuantity: 100, blockedQuantity: 0, availableQuantity: 100 });
  });

  it('un lote bloqueado en la misma ubicación descuenta del disponible de esa fila', async () => {
    await entrada('L-OK', [30]);
    const malo = await entrada('L-MALO', [50, 20]);
    await blocks.block(malo.id, { reason: 'CALIDAD' }, TEST_USER_ID);

    const r = await reports.stock({}, scope());
    expect(r.totalQuantity).toBe(100);
    expect(r.totalBlocked).toBe(70);
    const [fila] = r.items as Array<{ currentQuantity: number; blockedQuantity: number; availableQuantity: number }>;
    expect(fila).toMatchObject({ currentQuantity: 100, blockedQuantity: 70, availableQuantity: 30 });
    expect(r.byMaterial[0].blockedQuantity).toBe(70);
  });

  it('el bloqueado se ubica en su fila: otra ubicación del mismo material no se ve afectada', async () => {
    const otra = await ds.getRepository(Location).save(
      ds.getRepository(Location).create({ code: 'B-1', type: 'RACK', warehouse: base.warehouse, active: true }),
    );
    await entrada('L-OK', [40], otra.id);
    const malo = await entrada('L-MALO', [25]);
    await blocks.block(malo.id, { reason: 'RECLAMO' }, TEST_USER_ID);

    const r = await reports.stock({}, scope());
    const filas = r.items as Array<{ location: { code: string }; blockedQuantity: number; availableQuantity: number }>;
    const a1 = filas.find((f) => f.location.code === 'A-1')!;
    const b1 = filas.find((f) => f.location.code === 'B-1')!;
    expect(a1).toMatchObject({ blockedQuantity: 25, availableQuantity: 0 });
    expect(b1).toMatchObject({ blockedQuantity: 0, availableQuantity: 40 });
  });

  it('liberar devuelve todo a disponible', async () => {
    const malo = await entrada('L-MALO', [50]);
    await blocks.block(malo.id, { reason: 'CALIDAD' }, TEST_USER_ID);
    await blocks.unblock(malo.id, { note: 'ok calidad' }, TEST_USER_ID);
    expect((await reports.stock({}, scope())).totalBlocked).toBe(0);
  });
});

describe('KPIs del Dashboard', () => {
  it('cuentan los lotes bloqueados con stock y cuánto suman', async () => {
    await entrada('L-OK', [10]);
    const a = await entrada('L-A', [15, 5]);
    const b = await entrada('L-B', [30]);
    await blocks.block(a.id, { reason: 'CALIDAD' }, TEST_USER_ID);
    await blocks.block(b.id, { reason: 'VENCIMIENTO' }, TEST_USER_ID);

    const k = await reports.kpis({}, scope());
    expect(k.blockedLots).toBe(2);
    expect(k.blockedQuantity).toBe(50);
  });
});

describe('reporte de lotes bloqueados', () => {
  it('lista motivo, nota, quién, desde cuándo, stock, palets y ubicaciones', async () => {
    const malo = await entrada('L-MALO', [50, 20]);
    await blocks.block(malo.id, { reason: 'CALIDAD', note: 'Retenido por laboratorio' }, TEST_USER_ID);

    const [fila] = await reports.blockedLots(scope());
    expect(fila).toMatchObject({
      lotCode: 'L-MALO', blockedReason: 'CALIDAD', blockedNote: 'Retenido por laboratorio',
      blockedBy: 'operador.test', quantity: 70, pallets: 2, locations: 'A-1', daysBlocked: 0,
    });
    expect(fila.material.code).toBe('P-TEST');
  });

  it('con un depósito elegido, sólo muestra los lotes con palets en ese depósito', async () => {
    const otro = await ds.getRepository(Warehouse).save(
      ds.getRepository(Warehouse).create({ name: 'Depósito 2', documentCode: '02', active: true }),
    );
    const locOtro = await ds.getRepository(Location).save(
      ds.getRepository(Location).create({ code: 'Z-1', type: 'RACK', warehouse: otro, active: true }),
    );
    await grantWarehouse(ds, otro.id);
    const aca = await entrada('L-ACA', [10]);
    const alla = await entrada('L-ALLA', [10], locOtro.id, otro.id);
    await blocks.block(aca.id, { reason: 'CALIDAD' }, TEST_USER_ID);
    await blocks.block(alla.id, { reason: 'CALIDAD' }, TEST_USER_ID);

    expect((await reports.blockedLots([base.warehouse.id])).map((f) => f.lotCode)).toEqual(['L-ACA']);
    expect((await reports.blockedLots([otro.id])).map((f) => f.lotCode)).toEqual(['L-ALLA']);
    // Sin alcance (ADMIN global) aparecen los dos.
    expect((await reports.blockedLots(null)).map((f) => f.lotCode).sort()).toEqual(['L-ACA', 'L-ALLA']);
  });

  it('un lote liberado ya no aparece', async () => {
    const malo = await entrada('L-MALO', [10]);
    await blocks.block(malo.id, { reason: 'OTRO', note: 'revisión' }, TEST_USER_ID);
    await blocks.unblock(malo.id, { note: 'listo' }, TEST_USER_ID);
    expect(await reports.blockedLots(scope())).toEqual([]);
  });
});
