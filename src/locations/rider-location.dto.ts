import { ApiProperty } from '@nestjs/swagger';
import { Expose, Transform, type TransformFnParams } from 'class-transformer';
import { IsNumber, Max, Min } from 'class-validator';

/** Redis GEO uses the Web Mercator map, which stops at this latitude. */
const MAX_LATITUDE = 85.05112878;

/** Uses the longer field name when the short one is missing. */
const orField =
  (name: string) =>
  ({ value, obj }: TransformFnParams): unknown =>
    value ?? (obj as Record<string, unknown>)[name];

export class PingDto {
  @ApiProperty({ example: 30.7333, minimum: -MAX_LATITUDE, maximum: MAX_LATITUDE, description: '"latitude" also works' })
  @Expose()
  @Transform(orField('latitude'))
  @IsNumber()
  @Min(-MAX_LATITUDE)
  @Max(MAX_LATITUDE)
  lat!: number;

  @ApiProperty({ example: 76.7794, minimum: -180, maximum: 180, description: '"longitude" also works' })
  @Expose()
  @Transform(orField('longitude'))
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;
}

export class PingResultDto {
  @ApiProperty({ format: 'uuid' })
  rider_id!: string;

  @ApiProperty({ example: 30.7333 })
  lat!: number;

  @ApiProperty({ example: 76.7794 })
  lng!: number;

  @ApiProperty({ format: 'date-time' })
  last_seen_at!: string;
}
