import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Expose, Transform, type TransformFnParams } from 'class-transformer';
import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { OrderStatus } from '../generated/prisma/client';
import { DELAY_REASONS, type DelayReason } from './delay';

/** The brief does not name the fields, so other common names are accepted too. */
const firstOf =
  (...names: string[]) =>
  ({ value, obj }: TransformFnParams): unknown =>
    value ?? names.map((name) => (obj as Record<string, unknown>)[name]).find((v) => v != null);

export class AskDto {
  @ApiProperty({ example: 'Where is my order?', maxLength: 500, description: '"message" also works' })
  @Expose()
  @Transform(firstOf('message', 'query', 'text'))
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  question!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Defaults to the newest unfinished order, or else the newest one',
  })
  @Expose()
  @Transform(firstOf('orderId'))
  @IsOptional()
  @IsUUID()
  order_id?: string;
}

export class DelayDto {
  @ApiProperty({ example: true })
  is_late!: boolean;

  @ApiProperty({ example: 12 })
  minutes_late!: number;

  @ApiProperty({ enum: DELAY_REASONS, nullable: true, description: 'Null when not late' })
  reason!: DelayReason | null;

  @ApiProperty({ enum: DELAY_REASONS, nullable: true, description: 'The stage in progress' })
  waiting_for!: DelayReason | null;
}

export class RiderLocationDto {
  @ApiProperty({ example: 30.7333 })
  lat!: number;

  @ApiProperty({ example: 76.7794 })
  lng!: number;

  @ApiProperty({ example: 7 })
  eta_minutes!: number;
}

export class AskResultDto {
  @ApiProperty({ example: 'Your rider has your food and should arrive in about 7 minutes.' })
  answer!: string;

  @ApiProperty({
    enum: ['ai', 'fallback'],
    description: 'fallback: a plain answer from the same data, without the LLM',
  })
  source!: 'ai' | 'fallback';

  @ApiProperty({ type: [String], example: ['getOrderStatus', 'getRiderLocation'] })
  tools_used!: string[];

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  order_id!: string | null;

  @ApiProperty({ enum: OrderStatus, nullable: true, description: 'From the database' })
  status!: OrderStatus | null;

  @ApiProperty({ type: RiderLocationDto, nullable: true, description: 'Null when not available' })
  rider_location!: RiderLocationDto | null;

  @ApiProperty({ type: DelayDto, nullable: true })
  delay!: DelayDto | null;
}

export class LateOrderDto extends DelayDto {
  @ApiProperty({ format: 'uuid' })
  order_id!: string;

  @ApiProperty({ format: 'uuid' })
  restaurant_id!: string;

  @ApiProperty({ enum: OrderStatus })
  status!: OrderStatus;
}

export class LateOrdersDto {
  @ApiProperty({ example: { RIDER_ASSIGNMENT_DELAY: 3, RESTAURANT_PREPARATION_DELAY: 1 } })
  by_reason!: Partial<Record<DelayReason, number>>;

  @ApiProperty({ type: [LateOrderDto] })
  orders!: LateOrderDto[];
}
