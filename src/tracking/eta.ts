import type { LocationDto } from '../common/location.dto';
import type { OrderStatus } from '../generated/prisma/client';

/*
 * ETA approximation:
 *   straight-line distance × 1.3 (roads are not straight) ÷ 20 km/h (city traffic).
 * Before pickup the rider first goes to the restaurant, then to the customer.
 * It does not know about real roads, traffic or waiting time.
 */
const ROAD_FACTOR = 1.3;
const SPEED_METERS_PER_SECOND = 20_000 / 3600;
const EARTH_RADIUS_METERS = 6_371_000;

export function distanceMeters(a: LocationDto, b: LocationDto): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(h));
}

export interface Route {
  status: OrderStatus;
  restaurant: LocationDto;
  dropoff: LocationDto;
}

/** Seconds until delivery, from the rider's real position. */
export function etaSeconds(rider: LocationDto, { status, restaurant, dropoff }: Route): number {
  const meters =
    status === 'PICKED_UP'
      ? distanceMeters(rider, dropoff)
      : distanceMeters(rider, restaurant) + distanceMeters(restaurant, dropoff);
  return Math.round((meters * ROAD_FACTOR) / SPEED_METERS_PER_SECOND);
}
