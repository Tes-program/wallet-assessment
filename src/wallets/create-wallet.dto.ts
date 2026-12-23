import { IsUUID } from 'class-validator';

export class CreateWalletDto {
  @IsUUID()
  customerId: string;
}
