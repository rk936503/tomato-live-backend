import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDefined,
  IsInt,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaymentStatus } from '../generated/prisma/client';

export const PAYMENT_SUCCEEDED = 'payment.succeeded';

export class PaymentDataDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  order_id!: string;

  @ApiProperty({ example: 100, description: "Paise. Must equal the order's total" })
  @IsInt()
  @Min(1)
  amount!: number;
}

export class PaymentWebhookDto {
  @ApiProperty({ example: 'evt_1001', description: 'Unique per event. Used to detect replays' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  id!: string;

  @ApiProperty({ example: PAYMENT_SUCCEEDED })
  @IsString()
  @MaxLength(100)
  type!: string;

  /** Other event types may carry other data, and are ignored anyway. */
  @ApiProperty({ type: PaymentDataDto })
  @ValidateIf((event: PaymentWebhookDto) => event.type === PAYMENT_SUCCEEDED)
  @IsDefined()
  @ValidateNested()
  @Type(() => PaymentDataDto)
  data!: PaymentDataDto;
}

export class WebhookResultDto {
  @ApiProperty({
    enum: ['processed', 'already_paid', 'ignored'],
    description:
      'already_paid: a different event had already paid this order. ignored: event type not used',
  })
  result!: 'processed' | 'already_paid' | 'ignored';

  @ApiPropertyOptional({ enum: PaymentStatus, example: 'PAID' })
  payment_status?: PaymentStatus;
}
