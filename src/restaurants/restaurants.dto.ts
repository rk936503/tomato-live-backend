import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

/** ₹1,00,000 in paise. Catches typing mistakes. */
export const MAX_PRICE = 10_000_000;

export class CreateMenuItemDto {
  @ApiProperty({ example: 'Paneer Tikka' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @ApiProperty({ example: 24900, description: 'Paise. 24900 is ₹249.00' })
  @IsInt()
  @Min(1)
  @Max(MAX_PRICE)
  price!: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  available?: boolean;
}

export class UpdateMenuItemDto extends PartialType(CreateMenuItemDto, {
  // Without this, null would skip validation and reach the database.
  skipNullProperties: false,
}) {}

export class MenuItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Paneer Tikka' })
  name!: string;

  @ApiProperty({ example: 24900, description: 'Paise' })
  price!: number;

  @ApiProperty()
  available!: boolean;
}

export class MenuDto {
  @ApiProperty({ type: [MenuItemDto] })
  items!: MenuItemDto[];
}

export class RestaurantDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Sector 17 Kitchen' })
  name!: string;

  @ApiProperty({ example: 30.7333 })
  lat!: number;

  @ApiProperty({ example: 76.7794 })
  lng!: number;
}

export class RestaurantListDto {
  @ApiProperty({ type: [RestaurantDto] })
  restaurants!: RestaurantDto[];
}
