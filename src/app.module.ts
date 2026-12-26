import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module';
import { ConfigModule } from './config/config.module';
import { EvalModule } from './eval/eval.module';
import { HealthModule } from './health/health.module';
import { RiderLocationModule } from './locations/rider-location.module';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { RestaurantsModule } from './restaurants/restaurants.module';
import { RidersModule } from './riders/riders.module';
import { SupportModule } from './support/support.module';
import { TrackingModule } from './tracking/tracking.module';
import { UsersModule } from './users/users.module';

/** Root module of the API process. */
@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    RedisModule,
    AuthModule,
    UsersModule,
    RestaurantsModule,
    OrdersModule,
    PaymentsModule,
    RiderLocationModule,
    RidersModule,
    TrackingModule,
    SupportModule,
    EvalModule,
    HealthModule,
  ],
})
export class AppModule {}
