import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LotsService } from './lots.service';
import { LotsController } from './lots.controller';
import { Lot } from './entities/lot.entity';
import { Product } from '../products/entities/product.entity';
import { Pallet } from '../pallets/entities/pallet.entity';
import { UploadsModule } from '../uploads/uploads.module';
import { LotBlockService } from './lot-block.service';

@Module({
  imports: [TypeOrmModule.forFeature([Lot, Product, Pallet]), UploadsModule],
  controllers: [LotsController],
  providers: [LotsService, LotBlockService],
})
export class LotsModule {}
