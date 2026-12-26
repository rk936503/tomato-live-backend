import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AppException } from '../common/app.exception';
import type { LocationDto } from '../common/location.dto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { riderChannel } from '../tracking/tracking.publisher';

/** A rider who has not sent a location for this long is offline. */
export const OFFLINE_AFTER_MS = 60_000;
/** PostgreSQL gets at most one point per rider in this time. */
const HISTORY_INTERVAL_SECONDS = 30;

/** Sorted set used by Redis GEO: rider ID -> position. */
export const POSITIONS_KEY = 'riders:positions';
/** Sorted set: rider ID -> time of the last ping, in milliseconds. */
export const LAST_SEEN_KEY = 'riders:last-seen';

/**
 * Forgets offline riders. A script runs without interruption, so a ping can
 * never arrive between finding a silent rider and removing them.
 */
const REMOVE_OFFLINE_SCRIPT = `
  local silent = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', '(' .. ARGV[1])
  for _, rider in ipairs(silent) do
    redis.call('ZREM', KEYS[1], rider)
    redis.call('ZREM', KEYS[2], rider)
  end
  return #silent
`;

export interface NearbyRider {
  id: string;
  distanceMeters: number;
}

export interface RiderPosition extends LocationDto {
  seenAt: Date;
}

@Injectable()
export class RiderLocationService {
  private readonly logger = new Logger(RiderLocationService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
  ) {}

  /** Handles one ping: two small Redis writes, and only sometimes PostgreSQL. */
  async record(riderId: string, { lat, lng }: LocationDto): Promise<RiderPosition> {
    const seenAt = new Date(); // server time: a rider's clock may be wrong
    await this.sampleHistory(riderId, lat, lng, seenAt);
    await this.redis.client
      .multi()
      .geoadd(POSITIONS_KEY, lng, lat, riderId)
      .zadd(LAST_SEEN_KEY, seenAt.getTime(), riderId)
      // Reaches customers who are watching this rider. Costs nothing if nobody is.
      .publish(riderChannel(riderId), JSON.stringify({ lat, lng, at: seenAt.getTime() }))
      .exec();
    return { lat, lng, seenAt };
  }

  /** Online riders within the radius, nearest first. Does not check capacity. */
  async findNearest(center: LocationDto, radiusKm: number): Promise<NearbyRider[]> {
    await this.redis.client.eval(
      REMOVE_OFFLINE_SCRIPT,
      2,
      POSITIONS_KEY,
      LAST_SEEN_KEY,
      Date.now() - OFFLINE_AFTER_MS,
    );
    const rows = (await this.redis.client.geosearch(
      POSITIONS_KEY,
      'FROMLONLAT',
      center.lng,
      center.lat,
      'BYRADIUS',
      radiusKm,
      'km',
      'ASC',
      'WITHDIST',
    )) as [string, string][];
    return rows.map(([id, km]) => ({ id, distanceMeters: Math.round(Number(km) * 1000) }));
  }

  /** The current position, or null if the rider is offline. Never an old one. */
  async getPosition(riderId: string): Promise<RiderPosition | null> {
    const [positions, lastSeen] = await Promise.all([
      this.redis.client.geopos(POSITIONS_KEY, riderId),
      this.redis.client.zscore(LAST_SEEN_KEY, riderId),
    ]);
    const position = positions[0];
    if (!position || !lastSeen || Date.now() - Number(lastSeen) > OFFLINE_AFTER_MS) return null;
    return {
      lng: Number(position[0]),
      lat: Number(position[1]),
      seenAt: new Date(Number(lastSeen)),
    };
  }

  private async sampleHistory(
    riderId: string,
    lat: number,
    lng: number,
    recordedAt: Date,
  ): Promise<void> {
    const key = `riders:sampled:${riderId}`;
    // SET ... NX succeeds only for the first ping in each interval.
    const due = await this.redis.client.set(key, '1', 'EX', HISTORY_INTERVAL_SECONDS, 'NX');
    if (!due) return;
    try {
      await this.prisma.riderLocationHistory.create({ data: { riderId, lat, lng, recordedAt } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        // The token is valid but the account was deleted. Never show it on the map.
        await this.redis.client.del(key);
        throw new AppException(HttpStatus.NOT_FOUND, 'RIDER_NOT_FOUND', 'Rider not found');
      }
      // History is optional. A slow database must not stop live tracking.
      this.logger.warn(`Location history not saved: ${(error as Error).message}`);
    }
  }
}
