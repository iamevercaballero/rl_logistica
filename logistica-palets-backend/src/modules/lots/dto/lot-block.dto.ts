import { IsIn, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { lotBlockReasons, type LotBlockReason } from '../lot-block';

export class BlockLotDto {
  @IsIn(lotBlockReasons, { message: `El motivo debe ser uno de: ${lotBlockReasons.join(', ')}.` })
  reason: LotBlockReason;

  /** Obligatoria con el motivo OTRO: sin ella el bloqueo no dice nada. */
  @ValidateIf((dto: BlockLotDto) => dto.reason === 'OTRO' || dto.note !== undefined)
  @IsString()
  @MinLength(3, { message: 'Contá brevemente por qué se bloquea (al menos 3 caracteres).' })
  @MaxLength(500)
  note?: string;
}

export class UnblockLotDto {
  /** Por qué se libera: queda en la bitácora del lote. */
  @IsString()
  @MinLength(3, { message: 'Contá brevemente por qué se libera (al menos 3 caracteres).' })
  @MaxLength(500)
  note: string;
}
