import { loadConfig } from '../config';
import { Prisma } from '@prisma/client';
import { redact } from './audit.interceptor';
import { conflict, statusOf } from './errors';
import { capList, cutAt, markCut } from './list-cut';
import { keepStoredCredentials, maskCredentials } from './mask';
import { decryptField, encryptField, hashPassword, randomOtp, safeEqual, verifyPassword } from './crypto';
import { plainToInstance } from 'class-transformer';
import { IsString, MinLength, validateSync } from 'class-validator';
import { OptionalOnUpdate, normalisePhone, normaliseRegNo } from './dto';
import { RateLimiter } from './rate-limit';
import { sniffType } from '../modules/documents';

describe('fields shared by a create and an update form', () => {
  class Fields { @OptionalOnUpdate() @IsString() @MinLength(2) name?: string; }
  class Create extends Fields { static readonly creating = true; }
  class Update extends Fields {}
  const errors = (cls: new () => object, body: object) => validateSync(plainToInstance(cls, body)).map((e) => e.property);

  it('are required on the create form, which inherits them', () => {
    expect(errors(Create, {})).toEqual(['name']);
    expect(errors(Create, { name: 'Hebbal' })).toEqual([]);
  });
  it('may be left out of an update, but not sent empty or null', () => {
    expect(errors(Update, {})).toEqual([]);
    expect(errors(Update, { name: 'x' })).toEqual(['name']);
    expect(errors(Update, { name: null })).toEqual(['name']);
  });
});

describe('carrier credentials on saving', () => {
  const stored = { authToken: 'secret-token-1234', environment: 'test', callbackUrl: 'https://x.example/cb?apikey=k1' };

  it('keeps a stored credential left out or sent back masked, and drops other settings left out', () => {
    expect(keepStoredCredentials(stored, { environment: 'live' })).toEqual({ config: { authToken: 'secret-token-1234', environment: 'live' } });
    expect(keepStoredCredentials(stored, maskCredentials(stored))).toEqual({ config: stored });
    expect(keepStoredCredentials(stored, { authToken: 'new-token-9999' })).toEqual({ config: { authToken: 'new-token-9999' } });
  });

  it('refuses a masked value with nothing stored behind it', () => {
    expect(keepStoredCredentials({}, { authToken: '…1234' })).toEqual({ maskedKey: 'authToken' });
    expect(keepStoredCredentials({ environment: 'test' }, { callbackUrl: 'https://x.example/cb?…' })).toEqual({ maskedKey: 'callbackUrl' });
  });
});

describe('crypto', () => {
  it('hashes and verifies passwords, with a fresh salt each time', async () => {
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    expect(a).not.toBe(b);
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('wrong', a)).toBe(false);
    expect(await verifyPassword('x', null)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });

  it('encrypts fields and detects tampering', () => {
    const key = Buffer.alloc(32, 1);
    const enc = encryptField('1234567890', key);
    expect(enc).not.toContain('1234567890');
    expect(decryptField(enc, key)).toBe('1234567890');
    expect(encryptField('1234567890', key)).not.toBe(enc);
    const raw = Buffer.from(enc, 'base64');
    raw[raw.length - 1] ^= 1;
    expect(() => decryptField(raw.toString('base64'), key)).toThrow();
    expect(() => decryptField(enc, Buffer.alloc(32, 2))).toThrow();
  });

  it('makes 6-digit codes and compares safely', () => {
    for (let i = 0; i < 50; i++) expect(randomOtp()).toMatch(/^[0-9]{6}$/);
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('input normalisation', () => {
  it('accepts Indian mobile numbers in common formats and rejects others', () => {
    expect(normalisePhone('9876543210')).toBe('9876543210');
    expect(normalisePhone('+91 98765 43210')).toBe('9876543210');
    expect(normalisePhone('09876543210')).toBe('9876543210');
    expect(normalisePhone('1234567890')).toBeNull();
    expect(normalisePhone('98765')).toBeNull();
  });

  it('normalises registration numbers', () => {
    expect(normaliseRegNo('mh 12 ab-1234')).toBe('MH12AB1234');
  });

  it('recognises file types from content, not name', () => {
    expect(sniffType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))?.mime).toBe('image/jpeg');
    expect(sniffType(Buffer.from('%PDF-1.7'))?.mime).toBe('application/pdf');
    expect(sniffType(Buffer.from('<html><script>'))).toBeNull();
    expect(sniffType(Buffer.from('MZ\x90\x00'))).toBeNull();
  });
});

describe('audit redaction', () => {
  it('removes secrets at any depth and leaves the rest', () => {
    const out = redact({ email: 'a@b.c', password: 'x', nested: { otp: '123456', keep: 1, list: [{ bankAccount: '111' }] } });
    expect(out).toEqual({ email: 'a@b.c', password: '[redacted]', nested: { otp: '[redacted]', keep: 1, list: [{ bankAccount: '[redacted]' }] } });
  });
});

describe('the status an error is answered and audited with', () => {
  const db = (code: string) => new Prisma.PrismaClientKnownRequestError('x', { code, clientVersion: 'test' });
  it('is the mapped status for database errors the filter maps', () => {
    expect(statusOf(db('P2002'))).toBe(409);
    expect(statusOf(db('P2025'))).toBe(404);
    expect(statusOf(db('P2003'))).toBe(422);
    expect(statusOf(db('P2010'))).toBe(500);
  });
  it('is the status of an HTTP or body-parser error, and 500 for anything else', () => {
    expect(statusOf(conflict('STALE_TRIP', 'x'))).toBe(409);
    expect(statusOf(Object.assign(new Error('too large'), { status: 413 }))).toBe(413);
    expect(statusOf(new Error('boom'))).toBe(500);
    expect(statusOf(undefined)).toBe(500);
  });
});

describe('a list read up to a limit', () => {
  it('is whole when the extra row was not there', () => {
    const rows = [1, 2, 3];
    expect(capList(rows, 3)).toBe(rows);
    expect(cutAt(capList(rows, 3))).toBeNull();
    expect(cutAt(capList([], 3))).toBeNull();
  });
  it('keeps the first rows and is marked with the limit when there were more', () => {
    const kept = capList([1, 2, 3, 4], 3);
    expect(kept).toEqual([1, 2, 3]);
    expect(cutAt(kept)).toBe(3);
    // The mark is not part of the answer's JSON.
    expect(JSON.stringify(kept)).toBe('[1,2,3]');
  });
  it('marks an answer that is not an array, and nothing else', () => {
    expect(cutAt(markCut({ items: [] }, 500))).toBe(500);
    expect(cutAt({ items: [] })).toBeNull();
    expect(cutAt(null)).toBeNull();
    expect(cutAt('text')).toBeNull();
  });
});

describe('rate limiter fallback', () => {
  it('counts within a window and resets after it', () => {
    const limiter = new RateLimiter({ client: {} } as never);
    const t0 = 1_000_000;
    expect(limiter.hitLocal('k', 10, t0).count).toBe(1);
    expect(limiter.hitLocal('k', 10, t0 + 5000).count).toBe(2);
    expect(limiter.hitLocal('other', 10, t0 + 5000).count).toBe(1);
    expect(limiter.hitLocal('k', 10, t0 + 10_001).count).toBe(1);
  });

  it('falls back to local counters when Redis fails', async () => {
    const limiter = new RateLimiter({ client: { eval: () => Promise.reject(new Error('down')) } } as never);
    expect((await limiter.hit('x', 60)).count).toBe(1);
    expect((await limiter.hit('x', 60)).count).toBe(2);
  });
});

describe('configuration', () => {
  const base = { NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(40), DATA_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), DATABASE_URL: 'postgresql://x', REDIS_URL: 'redis://x' };

  it('loads a valid production configuration', () => {
    expect(loadConfig(base).env).toBe('production');
  });

  it('refuses to start with weak or missing secrets', () => {
    expect(() => loadConfig({ ...base, JWT_SECRET: 'short' })).toThrow(/32 characters/);
    expect(() => loadConfig({ ...base, JWT_SECRET: 'dev-only-secret-change-me-dev-only-secret-change-me' })).toThrow(/placeholder/);
    expect(() => loadConfig({ ...base, DATA_ENCRYPTION_KEY: 'abc' })).toThrow(/32 bytes/);
    expect(() => loadConfig({ ...base, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
  });

  it('turns native push on only for the Expo service', () => {
    expect(loadConfig(base).nativePush).toBeNull();
    expect(loadConfig({ ...base, NATIVE_PUSH: 'expo', EXPO_ACCESS_TOKEN: 'tok' }).nativePush).toEqual({ url: 'https://exp.host/--/api/v2/push/send', accessToken: 'tok' });
    expect(loadConfig({ ...base, NATIVE_PUSH: 'expo' }).nativePush).toMatchObject({ accessToken: null });
    expect(() => loadConfig({ ...base, NATIVE_PUSH: 'firebase' })).toThrow(/NATIVE_PUSH/);
  });

  it('takes the public address with its scheme only, and without a trailing slash', () => {
    expect(loadConfig(base).publicBaseUrl).toBe('');
    expect(loadConfig({ ...base, PUBLIC_BASE_URL: 'https://app.example.com/' }).publicBaseUrl).toBe('https://app.example.com');
    expect(loadConfig({ ...base, PUBLIC_BASE_URL: 'http://localhost:5173' }).publicBaseUrl).toBe('http://localhost:5173');
    expect(() => loadConfig({ ...base, PUBLIC_BASE_URL: 'app.example.com' })).toThrow(/PUBLIC_BASE_URL/);
  });

  it('refuses to echo OTPs in production', () => {
    expect(() => loadConfig({ ...base, OTP_DEV_ECHO: 'true' })).toThrow(/OTP_DEV_ECHO/);
  });
});
