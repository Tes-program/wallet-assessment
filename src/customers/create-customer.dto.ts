import { Transform } from 'class-transformer';
import { IsEmail, IsString, Length, MaxLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateCustomerDto {
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name: string;

  @Transform(trim)
  @IsEmail()
  @MaxLength(254)
  email: string;
}
