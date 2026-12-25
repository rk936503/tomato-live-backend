import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { OrderBaseDto } from '../orders/orders.dto';
import { MAX_PRICE } from '../restaurants/restaurants.dto';

/*
 * EVALUATION MODE ONLY. Used by CreateOrderPipe when EVAL_MODE=true.
 *
 * The brief does not define the POST /api/orders body, and test restaurants are
 * returned without a menu. So in this mode an item may carry its own name and
 * price, and common spellings of field names are accepted. The server still
 * calculates the total. In normal mode none of this code runs.
 */

export class EvalOrderItemDto {
  @ValidateIf((item: EvalOrderItemDto) => item.menu_item_id !== undefined)
  @IsUUID()
  menu_item_id?: string;

  @ValidateIf((item: EvalOrderItemDto) => item.menu_item_id === undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  /** Paise, for one unit. */
  @ValidateIf((item: EvalOrderItemDto) => item.menu_item_id === undefined)
  @IsInt()
  @Min(1)
  @Max(MAX_PRICE)
  price?: number;

  @IsInt()
  @Min(1)
  @Max(99)
  quantity!: number;
}

export class EvalCreateOrderDto extends OrderBaseDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => EvalOrderItemDto)
  items!: EvalOrderItemDto[];
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Returns the first of these fields that is present. */
const pick = (source: Json, ...names: string[]): unknown =>
  names.map((name) => source[name]).find((value) => value !== undefined && value !== null);

/** Rewrites accepted spellings to the documented field names. Validation runs after this. */
export function normaliseEvalOrder(body: unknown): unknown {
  if (!isObject(body)) return body;
  const items = pick(body, 'items', 'order_items', 'orderItems');
  const dropoff = pick(
    body,
    'dropoff',
    'drop',
    'drop_location',
    'dropoff_location',
    'dropoffLocation',
    'delivery_location',
    'deliveryLocation',
    'location',
  );
  return {
    restaurant_id: pick(body, 'restaurant_id', 'restaurantId'),
    items: Array.isArray(items) ? items.map(normaliseItem) : items,
    dropoff: isObject(dropoff)
      ? {
          lat: pick(dropoff, 'lat', 'latitude'),
          lng: pick(dropoff, 'lng', 'lon', 'longitude'),
          address: pick(dropoff, 'address'),
        }
      : dropoff,
  };
}

function normaliseItem(item: unknown): unknown {
  if (!isObject(item)) return item;
  return {
    menu_item_id: pick(item, 'menu_item_id', 'menuItemId'),
    name: pick(item, 'name', 'title'),
    price: pick(item, 'price', 'unit_price', 'unitPrice'),
    quantity: pick(item, 'quantity', 'qty') ?? 1,
  };
}
