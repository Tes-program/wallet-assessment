import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { Response } from 'express';
import { CreateTransferDto } from './create-transfer.dto';
import { TransfersService } from './transfers.service';

// Production: the auth layer supplies the caller's customer id. POST must check
// that it owns the source wallet; GET that it owns either side of the transfer.
@Controller('transfers')
export class TransfersController {
  constructor(private readonly transfers: TransfersService) {}

  /** 201 for a new transfer, 200 when an identical request is replayed. */
  @Post()
  async create(@Body() dto: CreateTransferDto, @Res({ passthrough: true }) res: Response) {
    const { transfer, created } = await this.transfers.create(dto);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return transfer;
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.transfers.findById(id);
  }
}
