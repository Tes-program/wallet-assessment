import { Controller, Headers, Logger, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { Request, Response } from 'express';
import { WebhooksService } from './webhooks.service';

@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(private readonly webhooks: WebhooksService) {}

  @Post('paymentx')
  async paymentx(
    @Req() req: Request,
    @Headers('x-paymentx-signature') signature: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    // app.setup.ts leaves the body on this path as the exact bytes received.
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!this.webhooks.isAuthentic(body, signature)) {
      this.logger.warn('Rejected a PaymentX request with a missing or invalid signature');
      throw new UnauthorizedException('Invalid signature');
    }
    const { httpStatus, ...result } = await this.webhooks.handle(body);
    res.status(httpStatus);
    return result;
  }
}
