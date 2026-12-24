import { Transform } from 'class-transformer';
import { IsEmail, IsString, Length, Matches, MaxLength } from 'class-validator';

// PostgreSQL cannot store NUL, and other control characters have no place in a name or email.
const NO_CONTROL_CHARACTERS = /^\P{Cc}*$/u;

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateCustomerDto {
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  @Matches(NO_CONTROL_CHARACTERS, { message: 'name must not contain control characters' })
  name: string;

  @Transform(trim)
  @IsEmail()
  @Matches(NO_CONTROL_CHARACTERS, { message: 'email must not contain control characters' })
  @MaxLength(254)
  email: string;
}
