import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDefined, IsInt, IsOptional, Max, Min, ValidateNested } from 'class-validator';
import { LocationDto } from '../common/location.dto';

const MAX_ACTORS = 500;

export class CreateActorsDto {
  @ApiProperty({ example: 10, minimum: 0, maximum: MAX_ACTORS })
  @IsInt()
  @Min(0)
  @Max(MAX_ACTORS)
  riders: number = 0;

  @ApiProperty({ example: 5, minimum: 0, maximum: MAX_ACTORS })
  @IsInt()
  @Min(0)
  @Max(MAX_ACTORS)
  restaurants: number = 0;

  @ApiProperty({ example: 10, minimum: 0, maximum: MAX_ACTORS })
  @IsInt()
  @Min(0)
  @Max(MAX_ACTORS)
  customers: number = 0;

  @ApiProperty({ type: LocationDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => LocationDto)
  near!: LocationDto;

  @ApiPropertyOptional({ example: 2, default: 2, minimum: 1, maximum: 50 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  rider_capacity: number = 2;
}

export class ActorDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'JWT for this actor' })
  token!: string;
}

export class RiderActorDto extends ActorDto {
  @ApiProperty({ example: 2 })
  capacity!: number;
}

export class ActorsDto {
  @ApiProperty({ type: [RiderActorDto] })
  riders!: RiderActorDto[];

  @ApiProperty({ type: [ActorDto] })
  restaurants!: ActorDto[];

  @ApiProperty({ type: [ActorDto] })
  customers!: ActorDto[];
}
