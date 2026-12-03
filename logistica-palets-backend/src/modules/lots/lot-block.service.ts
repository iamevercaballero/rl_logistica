import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { CacheService } from '../cache/cache.service';
import { EventsGateway } from '../events/events.gateway';
import { DataSource } from 'typeorm';
import { Lot, LOT_STATUS_ARCHIVED } from './entities/lot.entity';
import { DocumentEvent } from '../uploads/entities/document-event.entity';
import { UploadsService } from '../uploads/uploads.service';
import { User } from '../users/entities/user.entity';
import { LOT_STATUS_BLOCKED, lotBlockReasonLabel, type LotBlockReason } from './lot-block';

/**
 * Bloquear y liberar lotes, con motivo y rastro en la bitácora.
 *
 * Va aparte de `LotsService` a propósito: el cambio de estado genérico
 * (`PATCH /lots/:id`) ya no puede bloquear ni liberar, así que la única vía es
 * esta, que exige motivo y deja quién y cuándo.
 */
@Injectable()
export class LotBlockService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly uploads: UploadsService,
    @Optional() private readonly cache?: CacheService,
    @Optional() private readonly events?: EventsGateway,
  ) {}

  /**
   * Bloquear o liberar cambia cuánto stock es despachable: el reporte de Stock
   * y los KPIs (cacheados 30-60 s) tienen que dejar de mostrar lo viejo, y los
   * dashboards abiertos refrescarse. El lote no es de un depósito, así que se
   * invalida todo.
   */
  private avisarCambioDeStock(): void {
    void this.cache?.delPattern('stock:warehouse:*');
    void this.cache?.delPattern('kpis:warehouse:*');
    this.events?.emitStockUpdated({ warehouseId: null });
  }

  async block(lotId: string, dto: { reason: LotBlockReason; note?: string }, userId: string) {
    const note = dto.note?.trim() || null;
    return this.dataSource.transaction(async (manager) => {
      // FOR UPDATE: una salida del mismo lote en curso termina antes, o espera
      // a que el bloqueo quede escrito y lo ve (ver `updateLotStock`).
      const lot = await manager
        .getRepository(Lot)
        .createQueryBuilder('lot')
        .setLock('pessimistic_write')
        .where('lot.id = :id', { id: lotId })
        .getOne();
      if (!lot) throw new NotFoundException('Lote no encontrado');

      if (lot.status === LOT_STATUS_BLOCKED) {
        throw new BadRequestException(`El lote "${lot.lotCode}" ya está bloqueado.`);
      }
      if (lot.status === LOT_STATUS_ARCHIVED) {
        throw new BadRequestException(`El lote "${lot.lotCode}" está archivado: no tiene stock que bloquear.`);
      }
      if (lot.status === 'PENDING_REGULARIZATION') {
        // Ya está frenado para salidas. Bloquearlo encima haría que liberarlo lo
        // dejara NORMAL, salteando la regularización pendiente.
        throw new BadRequestException(
          `El lote "${lot.lotCode}" está pendiente de regularización y ya no puede despacharse. ` +
            `Regularizalo primero y después, si hace falta, bloquealo.`,
        );
      }

      const estadoAnterior = lot.status;
      lot.status = LOT_STATUS_BLOCKED;
      lot.blockedReason = dto.reason;
      lot.blockedNote = note;
      lot.blockedAt = new Date();
      lot.blockedById = userId;
      await manager.getRepository(Lot).save(lot);

      await this.uploads.log({
        entityType: 'LOT', entityId: lot.id, eventType: 'LOTE_BLOQUEADO',
        description: `Lote ${lot.lotCode} bloqueado — ${lotBlockReasonLabel(dto.reason)}${note ? `: ${note}` : ''}`,
        userId, entityCode: lot.lotCode, manager,
        metadata: { reason: dto.reason, note, estadoAnterior, productId: lot.productId },
      });

      return this.vista(lot);
    }).then((r) => { this.avisarCambioDeStock(); return r; });
  }

  async unblock(lotId: string, dto: { note: string }, userId: string) {
    const note = dto.note.trim();
    return this.dataSource.transaction(async (manager) => {
      const lot = await manager
        .getRepository(Lot)
        .createQueryBuilder('lot')
        .setLock('pessimistic_write')
        .where('lot.id = :id', { id: lotId })
        .getOne();
      if (!lot) throw new NotFoundException('Lote no encontrado');
      if (lot.status !== LOT_STATUS_BLOCKED) {
        throw new BadRequestException(`El lote "${lot.lotCode}" no está bloqueado.`);
      }

      const bloqueo = { reason: lot.blockedReason ?? null, note: lot.blockedNote ?? null, desde: lot.blockedAt ?? null };
      lot.status = 'NORMAL';
      lot.blockedReason = null;
      lot.blockedNote = null;
      lot.blockedAt = null;
      lot.blockedById = null;
      await manager.getRepository(Lot).save(lot);

      await this.uploads.log({
        entityType: 'LOT', entityId: lot.id, eventType: 'LOTE_LIBERADO',
        description: `Lote ${lot.lotCode} liberado — ${note}`,
        userId, entityCode: lot.lotCode, manager,
        metadata: { note, bloqueo, productId: lot.productId },
      });

      return this.vista(lot);
    }).then((r) => { this.avisarCambioDeStock(); return r; });
  }

  /** Bloqueos y liberaciones del lote, del más reciente al más viejo. */
  async history(lotId: string) {
    const exists = await this.dataSource.getRepository(Lot).exists({ where: { id: lotId } });
    if (!exists) throw new NotFoundException('Lote no encontrado');
    // La bitácora guarda el id del usuario; el nombre se resuelve acá.
    const eventos = await this.dataSource
      .getRepository(DocumentEvent)
      .createQueryBuilder('e')
      .leftJoin(User, 'u', 'u.id = e."userId"')
      .select(['e.id AS id', 'e.eventType AS "eventType"', 'e.description AS description', 'e.createdAt AS "createdAt"'])
      .addSelect('COALESCE(u.username, e.username)', 'username')
      .where('e.entityType = :t AND e.entityId = :id', { t: 'LOT', id: lotId })
      .orderBy('e.createdAt', 'DESC')
      .limit(100)
      .getRawMany<{ id: string; eventType: string; description: string; createdAt: Date; username: string | null }>();
    return eventos.map((e) => ({ ...e, username: e.username ?? null }));
  }

  /** Usuario que bloqueó, para mostrarlo sin un join en cada listado. */
  async blockedByName(userId?: string | null): Promise<string | null> {
    if (!userId) return null;
    const u = await this.dataSource.getRepository(User).findOne({ where: { id: userId }, select: { id: true, username: true } });
    return u?.username ?? null;
  }

  private vista(lot: Lot) {
    return {
      id: lot.id,
      lotCode: lot.lotCode,
      status: lot.status,
      blockedReason: lot.blockedReason ?? null,
      blockedNote: lot.blockedNote ?? null,
      blockedAt: lot.blockedAt ?? null,
      blockedById: lot.blockedById ?? null,
    };
  }
}
