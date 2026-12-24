import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../common/app.exception';
import type { LocationDto } from '../common/location.dto';
import { Prisma, type User, type UserRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface NewUser {
  email: string;
  passwordHash: string | null;
  name: string;
  role: UserRole;
  location?: LocationDto;
}

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  /** Creates the user and its role profile together (Prisma uses one transaction). */
  async create({ location, ...user }: NewUser): Promise<User> {
    try {
      return await this.prisma.user.create({ data: { ...user, ...profileFor(user.role, location) } });
    } catch (error) {
      // The unique index decides, so two simultaneous sign-ups cannot both win.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppException(HttpStatus.CONFLICT, 'EMAIL_TAKEN', 'This email is already registered');
      }
      throw error;
    }
  }

  findByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { email } });
  }

  findById(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }
}

function profileFor(role: UserRole, location?: LocationDto): Partial<Prisma.UserCreateInput> {
  switch (role) {
    case 'CUSTOMER':
      return { customer: { create: { defaultLat: location?.lat, defaultLng: location?.lng } } };
    case 'RESTAURANT':
      if (!location) throw new Error('A restaurant needs a location');
      return { restaurant: { create: { lat: location.lat, lng: location.lng } } };
    case 'RIDER':
      return { rider: { create: {} } };
    case 'ADMIN':
      return {};
  }
}
