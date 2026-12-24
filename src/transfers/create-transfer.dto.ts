import { Transform } from 'class-transformer';
import { IsInt, IsUUID, Matches, Max, Min } from 'class-validator';

// PostgreSQL treats UUIDs as case-insensitive; compare them the same way in code.
const lowercase = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value);

export class CreateTransferDto {
  @Transform(lowercase)
  @IsUUID()
  sourceWalletId: string;

  @Transform(lowercase)
  @IsUUID()
  destinationWalletId: string;

  /** Kobo. A JSON string such as "100" is rejected, not converted. */
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  amount: number;

  /** 1-100 printable ASCII characters. Control characters (including NUL) are rejected. */
  @Matches(/^[\x20-\x7E]{1,100}$/)
  reference: string;
}
