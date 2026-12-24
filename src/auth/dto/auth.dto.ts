import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDefined,
  IsEmail,
  IsIn,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { LocationDto } from '../../common/location.dto';
import type { UserRole } from '../../generated/prisma/client';

/** ADMIN is missing on purpose: admins are created with `npm run admin:create`. */
export const SELF_REGISTER_ROLES = ['CUSTOMER', 'RESTAURANT', 'RIDER'] as const;

const normaliseEmail = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class RegisterDto {
  @ApiProperty({ example: 'asha@example.com' })
  @Transform(normaliseEmail)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ example: 'a-long-passphrase', minLength: 8, maxLength: 128 })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @ApiProperty({ example: 'Asha' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @ApiProperty({ enum: SELF_REGISTER_ROLES, example: 'CUSTOMER' })
  @IsIn(SELF_REGISTER_ROLES)
  role!: (typeof SELF_REGISTER_ROLES)[number];

  @ApiPropertyOptional({
    type: LocationDto,
    description: 'Required for RESTAURANT. Default drop-off point for CUSTOMER.',
  })
  @ValidateIf((dto: RegisterDto) => dto.role === 'RESTAURANT' || dto.location !== undefined)
  @IsDefined({ message: 'location is required for a restaurant' })
  @ValidateNested()
  @Type(() => LocationDto)
  location?: LocationDto;
}

export class LoginDto {
  @ApiProperty({ example: 'asha@example.com' })
  @Transform(normaliseEmail)
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'a-long-passphrase' })
  @IsString()
  @MaxLength(128)
  password!: string;
}

export class UserDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'asha@example.com' })
  email!: string;

  @ApiProperty({ example: 'Asha' })
  name!: string;

  @ApiProperty({ enum: ['CUSTOMER', 'RESTAURANT', 'RIDER', 'ADMIN'] })
  role!: UserRole;
}

export class SessionDto {
  @ApiProperty({ description: 'Send as: Authorization: Bearer <token>' })
  token!: string;

  @ApiProperty({ example: 86400, description: 'Seconds until the token expires' })
  expires_in!: number;

  @ApiProperty({ type: UserDto })
  user!: UserDto;
}
