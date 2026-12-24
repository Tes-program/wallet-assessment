import { Module } from '@nestjs/common';
import { CustomersController } from './customers/customers.controller';
import { CustomersService } from './customers/customers.service';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';
import { TransfersController } from './transfers/transfers.controller';
import { TransfersService } from './transfers/transfers.service';
import { WebhooksController } from './webhooks/webhooks.controller';
import { WebhooksService } from './webhooks/webhooks.service';
import { WalletsController } from './wallets/wallets.controller';
import { WalletsService } from './wallets/wallets.service';

@Module({
  imports: [DatabaseModule],
  controllers: [CustomersController, WalletsController, HealthController, TransfersController, WebhooksController],
  providers: [CustomersService, WalletsService, TransfersService, WebhooksService],
})
export class AppModule {}
