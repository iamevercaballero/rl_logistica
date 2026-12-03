import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Patch,
  Delete,
  Query,
  Req,
  UseGuards,
  HttpCode,
  ParseUUIDPipe,
} from '@nestjs/common';
import { Request } from 'express';
import { LotsService } from './lots.service';
import { CreateLotDto } from './dto/create-lot.dto';
import { UpdateLotDto } from './dto/update-lot.dto';
import {
  WarehouseAccessService,
  type AccessUser,
  type WarehouseScope,
} from '../warehouses/warehouse-access.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/roles/roles.guard';
import { Roles } from '../auth/roles/roles.decorator';
import { PermissionGuard } from '../permissions/guards/permission.guard';
import { RequirePermission } from '../permissions/decorators/require-permission.decorator';
import { LotsQueryDto } from './dto/lots-query.dto';
import { LotBlockService } from './lot-block.service';
import { BlockLotDto, UnblockLotDto } from './dto/lot-block.dto';

type AuthedRequest = Request & { user: AccessUser };
const OptionalUuid = new ParseUUIDPipe({ optional: true });

@UseGuards(JwtAuthGuard, RolesGuard, PermissionGuard)
@Controller('lots')
export class LotsController {
  constructor(
    private readonly service: LotsService,
    private readonly access: WarehouseAccessService,
    private readonly blocks: LotBlockService,
  ) {}

  private async scopeOf(req: AuthedRequest, warehouseId?: string): Promise<WarehouseScope> {
    const { warehouseIds } = await this.access.resolveQueryScope(req.user, warehouseId);
    return warehouseIds;
  }

  @Get()
  @Roles('ADMIN', 'MANAGER', 'OPERATOR', 'AUDITOR')
  @RequirePermission('lots', 'read')
  async findAll(@Req() req: AuthedRequest, @Query() query: LotsQueryDto) {
    return this.service.findAll(
      query.productId,
      query.sapLot,
      query.includePallets === 'true',
      await this.scopeOf(req, query.warehouseId),
      query,
    );
  }

  /** FEFO: lotes con stock disponible ordenados por vencimiento próximo.
   *  Filtra por productId, sapLot, o locationId (para selección de pallets en transferencias). */
  @Get('fefo')
  @Roles('ADMIN', 'MANAGER', 'OPERATOR', 'AUDITOR')
  @RequirePermission('lots', 'read')
  async fefo(
    @Req() req: AuthedRequest,
    @Query('productId') productId?: string,
    @Query('sapLot') sapLot?: string,
    @Query('locationId') locationId?: string,
    @Query('warehouseId', OptionalUuid) warehouseId?: string,
  ) {
    return this.service.findFefo(productId, sapLot, locationId, await this.scopeOf(req, warehouseId));
  }

  @Get(':id')
  @Roles('ADMIN', 'MANAGER', 'OPERATOR', 'AUDITOR')
  @RequirePermission('lots', 'read')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.findOne(id);
  }

  /*
   * Alta, edición y baja de lotes: el rol deja pasar a OPERATOR y decide el
   * permiso fino. Por defecto la plantilla de OPERATOR no trae `lots:*` de
   * escritura, así que esto no habilita a nadie por sí solo — habilita que
   * tildarlo en la pestaña Permisos sirva para algo. Antes el `@Roles` lo
   * cortaba antes de mirar el permiso y el tilde quedaba muerto.
   *
   * Las variantes de mantenimiento (`:id/reconcile`, `reconcile-all`) siguen
   * siendo ADMIN/MANAGER: recalculan stock en masa, no son edición de ficha.
   */
  @Post()
  @Roles('ADMIN', 'MANAGER', 'OPERATOR')
  @RequirePermission('lots', 'create')
  create(@Body() dto: CreateLotDto) {
    return this.service.create(dto);
  }

  @Patch(':id')
  @Roles('ADMIN', 'MANAGER', 'OPERATOR')
  @RequirePermission('lots', 'update')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLotDto) {
    return this.service.update(id, dto);
  }

  @Delete(':id')
  @Roles('ADMIN', 'MANAGER', 'OPERATOR')
  @RequirePermission('lots', 'remove')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(id);
  }

  /**
   * Bloquea el lote para salidas, con motivo. Permiso `lots.approve`
   * ("Bloquear / liberar"): por defecto ADMIN y MANAGER, y se le puede dar a un
   * operador desde Permisos — por eso `@Roles` lo incluye como techo.
   */
  @Post(':id/block')
  @HttpCode(200)
  @Roles('ADMIN', 'MANAGER', 'OPERATOR')
  @RequirePermission('lots', 'approve')
  block(@Param('id', ParseUUIDPipe) id: string, @Body() dto: BlockLotDto, @Req() req: AuthedRequest) {
    return this.blocks.block(id, dto, req.user.userId);
  }

  /** Libera un lote bloqueado, con el porqué. Mismo permiso que bloquear. */
  @Post(':id/unblock')
  @HttpCode(200)
  @Roles('ADMIN', 'MANAGER', 'OPERATOR')
  @RequirePermission('lots', 'approve')
  unblock(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UnblockLotDto, @Req() req: AuthedRequest) {
    return this.blocks.unblock(id, dto, req.user.userId);
  }

  /** Bloqueos y liberaciones del lote. Lo ve quien puede ver lotes. */
  @Get(':id/block-history')
  @Roles('ADMIN', 'MANAGER', 'OPERATOR', 'AUDITOR')
  @RequirePermission('lots', 'read')
  blockHistory(@Param('id', ParseUUIDPipe) id: string) {
    return this.blocks.history(id);
  }

  /** Reconcilia stockActual de un lote específico desde sus pallets reales. */
  @Post(':id/reconcile')
  @HttpCode(200)
  @Roles('ADMIN', 'MANAGER')
  @RequirePermission('lots', 'update')
  reconcile(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.reconcileStock(id);
  }

  /** Reconcilia stockActual de todos los lotes (o de un producto). Solo reporta correcciones. */
  @Post('reconcile-all')
  @HttpCode(200)
  @Roles('ADMIN', 'MANAGER')
  @RequirePermission('lots', 'update')
  reconcileAll(@Query('productId') productId?: string) {
    return this.service.reconcileAllStocks(productId);
  }
}
