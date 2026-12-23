import { Module } from '@nestjs/common';
import { CustomersController } from './customers/customers.controller';
import { CustomersService } from './customers/customers.service';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';
import { WalletsController } from './wallets/wallets.controller';
import { WalletsService } from './wallets/wallets.service';

@Module({
  imports: [DatabaseModule],
  controllers: [CustomersController, WalletsController, HealthController],
  providers: [CustomersService, WalletsService],
})
export class AppModule {}
