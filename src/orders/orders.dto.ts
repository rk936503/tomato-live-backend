import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { LocationDto } from '../common/location.dto';
import { OrderStatus, PaymentStatus } from '../generated/prisma/client';

export class DropoffDto extends LocationDto {
  @ApiPropertyOptional({ example: 'House 12, Sector 22' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;
}

/** Fields shared by the normal and evaluation request formats. */
export class OrderBaseDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  restaurant_id!: string;

  @ApiPropertyOptional({
    type: DropoffDto,
    description: "Defaults to the customer's registered location",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => DropoffDto)
  dropoff?: DropoffDto;
}

export class OrderItemRequestDto {
  @ApiProperty({ format: 'uuid', description: 'From GET /api/restaurants/{id}/menu' })
  @IsUUID()
  menu_item_id!: string;

  @ApiProperty({ example: 2, minimum: 1, maximum: 99 })
  @IsInt()
  @Min(1)
  @Max(99)
  quantity!: number;
}

export class CreateOrderDto extends OrderBaseDto {
  @ApiProperty({ type: [OrderItemRequestDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => OrderItemRequestDto)
  items!: OrderItemRequestDto[];
}

export class ChangeStatusDto {
  @ApiProperty({ enum: OrderStatus, example: 'ACCEPTED' })
  @IsIn(Object.values(OrderStatus))
  status!: OrderStatus;
}

export class OrderItemDto {
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  menu_item_id!: string | null;

  @ApiProperty({ example: 'Paneer Tikka' })
  name!: string;

  @ApiProperty({ example: 2 })
  quantity!: number;

  @ApiProperty({ example: 24900, description: 'Paise' })
  unit_price!: number;
}

export class OrderDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: OrderStatus, example: 'PLACED' })
  status!: OrderStatus;

  @ApiProperty({ example: 49800, description: 'Paise. Calculated by the server' })
  total!: number;

  @ApiProperty({ enum: PaymentStatus, example: 'PENDING' })
  payment_status!: PaymentStatus;

  @ApiProperty({ format: 'uuid' })
  customer_id!: string;

  @ApiProperty({ format: 'uuid' })
  restaurant_id!: string;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  rider_id!: string | null;

  @ApiProperty({ type: [OrderItemDto] })
  items!: OrderItemDto[];

  @ApiProperty({ type: DropoffDto })
  dropoff!: { lat: number; lng: number; address: string | null };

  @ApiProperty({ format: 'date-time' })
  created_at!: string;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  accepted_at!: string | null;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  ready_at!: string | null;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  picked_up_at!: string | null;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  delivered_at!: string | null;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  cancelled_at!: string | null;
}
