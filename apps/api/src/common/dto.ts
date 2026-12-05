import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min, ValidateIf } from 'class-validator';

export class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize: number = 50;
}

export const paging = (q: PageQuery) => ({ skip: (q.page - 1) * q.pageSize, take: q.pageSize });

export const MAX_PAISE = 2_000_000_000;

/**
 * For a field of a base DTO shared by a create and an update form: optional on the update, required on a form class
 * that sets `static readonly creating = true`. Plain IsOptional() cannot be undone by a subclass, so a create form
 * that inherits it would accept the field left out and fail later in the database (bug log 223).
 */
export const OptionalOnUpdate = () =>
  ValidateIf((o: object, value: unknown) => value !== undefined || (o.constructor as { creating?: boolean }).creating === true);

/**
 * A field that may be left out but is never null: IsOptional() lets null through too, and a null for a column that is
 * NOT NULL fails in the database instead of answering 400.
 */
export const OmitOrSet = () => ValidateIf((_o: object, value: unknown) => value !== undefined);

/** Normalise an Indian mobile number to 10 digits; returns null if it is not one. */
export function normalisePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  const ten = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits.length === 11 && digits.startsWith('0') ? digits.slice(1) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

export const normaliseRegNo = (raw: string): string => raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
