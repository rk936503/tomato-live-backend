import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { TokenService } from '../auth/token.service';
import type { LocationDto } from '../common/location.dto';
import type { UserRole } from '../generated/prisma/client';
import { RiderLocationService } from '../locations/rider-location.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorDto, ActorsDto, CreateActorsDto } from './eval.dto';

const METERS_PER_DEGREE = 111_200;

/** Prices in paise. */
const MENU = [
  { name: 'Paneer Tikka', price: 24900 },
  { name: 'Dal Makhani', price: 19900 },
  { name: 'Butter Naan', price: 4900 },
];

/** Creates ordinary users for automated tests. Used only when EVAL_MODE=true. */
@Injectable()
export class EvalService {
  private readonly logger = new Logger(EvalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly locations: RiderLocationService,
  ) {}

  /**
   * - Restaurants are exactly at `near`, with a small menu.
   * - Customers have a default drop-off point 1 to 3 km away.
   * - Riders start online within 2 km, as if each had sent one ping. After 60
   *   seconds without a real ping they go offline, like any other rider.
   */
  async createActors(request: CreateActorsDto): Promise<ActorsDto> {
    const { near, rider_capacity: capacity } = request;
    const newIds = (count: number) => Array.from({ length: count }, () => randomUUID());
    const riders = newIds(request.riders);
    const restaurants = newIds(request.restaurants);
    const customers = newIds(request.customers);

    const users = (ids: string[], role: UserRole) =>
      ids.map((id, i) => ({
        id,
        email: `eval-${id}@eval.invalid`,
        name: `Eval ${role.toLowerCase()} ${i + 1}`,
        role, // no password, so nobody can log in to these accounts
      }));
    await this.prisma.$transaction([
      this.prisma.user.createMany({
        data: [
          ...users(riders, 'RIDER'),
          ...users(restaurants, 'RESTAURANT'),
          ...users(customers, 'CUSTOMER'),
        ],
      }),
      this.prisma.rider.createMany({ data: riders.map((id) => ({ id, capacity })) }),
      this.prisma.restaurant.createMany({
        data: restaurants.map((id) => ({ id, lat: near.lat, lng: near.lng })),
      }),
      this.prisma.menuItem.createMany({
        data: restaurants.flatMap((restaurantId) => MENU.map((item) => ({ ...item, restaurantId }))),
      }),
      this.prisma.customer.createMany({
        data: customers.map((id) => {
          const home = randomPoint(near, 1_000, 3_000);
          return { id, defaultLat: home.lat, defaultLng: home.lng };
        }),
      }),
    ]);
    await Promise.all(riders.map((id) => this.locations.record(id, randomPoint(near, 100, 2_000))));

    this.logger.log(
      `Created ${riders.length} riders, ${restaurants.length} restaurants, ${customers.length} customers`,
    );
    const actors = (ids: string[], role: UserRole): Promise<ActorDto[]> =>
      Promise.all(ids.map(async (id) => ({ id, token: await this.tokens.sign({ id, role }) })));
    return {
      riders: (await actors(riders, 'RIDER')).map((rider) => ({ ...rider, capacity })),
      restaurants: await actors(restaurants, 'RESTAURANT'),
      customers: await actors(customers, 'CUSTOMER'),
    };
  }
}

/** A random point between the two distances, kept inside the valid map range. */
function randomPoint(center: LocationDto, minMeters: number, maxMeters: number): LocationDto {
  const meters = minMeters + Math.random() * (maxMeters - minMeters);
  const angle = Math.random() * 2 * Math.PI;
  const lat = center.lat + (Math.cos(angle) * meters) / METERS_PER_DEGREE;
  const lng =
    center.lng +
    (Math.sin(angle) * meters) / (METERS_PER_DEGREE * Math.cos((center.lat * Math.PI) / 180));
  return { lat: clamp(lat, 85), lng: clamp(lng, 180) };
}

const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));
