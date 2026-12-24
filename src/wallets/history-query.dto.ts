import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

// Query strings are text. Convert only plain digits; anything else stays text and fails IsInt.
const digits = ({ value }: { value: unknown }) =>
  typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;

const WITH_TIME_ZONE = /T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;

export class HistoryQueryDto {
  /** debit = outgoing, credit = incoming. */
  @IsOptional()
  @IsIn(['debit', 'credit'])
  type?: 'debit' | 'credit';

  @IsOptional()
  @IsIn(['transfer', 'deposit'])
  transactionType?: 'transfer' | 'deposit';

  /** Inclusive. Requires a time zone, e.g. 2026-01-31T00:00:00Z. */
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(WITH_TIME_ZONE)
  from?: string;

  /** Exclusive, so that consecutive ranges do not overlap. */
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(WITH_TIME_ZONE)
  to?: string;

  @IsOptional()
  @Transform(digits)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  minAmount?: number;

  @IsOptional()
  @Transform(digits)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  maxAmount?: number;

  @Transform(digits)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}
