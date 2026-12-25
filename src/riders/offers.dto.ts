import { ApiProperty } from '@nestjs/swagger';

export class OfferDto {
  @ApiProperty({ format: 'uuid' })
  offer_id!: string;

  @ApiProperty({ format: 'uuid' })
  order_id!: string;
}

export class OfferListDto {
  @ApiProperty({ type: [OfferDto] })
  offers!: OfferDto[];
}

export class OfferAnswerDto extends OfferDto {
  @ApiProperty({ format: 'uuid' })
  rider_id!: string;

  @ApiProperty({ enum: ['ACCEPTED', 'REJECTED'] })
  status!: 'ACCEPTED' | 'REJECTED';
}
