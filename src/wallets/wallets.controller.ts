import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CreateWalletDto } from './create-wallet.dto';
import { HistoryQueryDto } from './history-query.dto';
import { WalletsService } from './wallets.service';

// Production: the auth layer supplies the caller's customer id, and every
// route here must check that the wallet belongs to that customer.
@Controller('wallets')
export class WalletsController {
  constructor(private readonly wallets: WalletsService) {}

  @Post()
  create(@Body() dto: CreateWalletDto) {
    return this.wallets.create(dto.customerId);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.wallets.findById(id);
  }

  @Get(':id/transactions')
  history(@Param('id', ParseUUIDPipe) id: string, @Query() query: HistoryQueryDto) {
    return this.wallets.history(id, query);
  }

  @Get(':id/balance')
  async balance(@Param('id', ParseUUIDPipe) id: string) {
    const wallet = await this.wallets.findById(id);
    return { walletId: wallet.id, currency: wallet.currency, balance: wallet.balance };
  }
}
