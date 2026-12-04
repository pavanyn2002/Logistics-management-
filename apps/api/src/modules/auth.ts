import { Body, Controller, Get, HttpCode, Inject, Injectable, Ip, Post, Put, UnauthorizedException } from '@nestjs/common';
import { OtpPurpose, Role, User } from '@prisma/client';
import { IsEmail, IsIn, IsOptional, IsString, Length, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { AnyUser, AuthUser, CurrentUser, Public, Roles, signAccessToken } from '../common/auth';
import { hashPassword, randomOtp, randomToken, safeEqual, sha256, verifyPassword } from '../common/crypto';
import { normalisePhone } from '../common/dto';
import { DomainError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit, RateLimiter } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { LANGUAGES, Language } from '../domain/languages';
import { Notifier } from './notify';
import { PushService } from './push';

/** The messages that carry a one-time code. */
type CodeKind = 'LOGIN_CODE' | 'BOOKING_CODE' | 'DELIVERY_CODE';

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

@Injectable()
export class OtpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: Notifier,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Creates a one-time code, invalidating earlier ones for the same phone, purpose and reference. The code comes back only
   * with OTP_DEV_ECHO, or to demo mode's simulated driver (`reveal`, honoured only with DEMO_MODE); never over HTTP otherwise.
   */
  async issue(phone: string, purpose: OtpPurpose, refId: string, kind: CodeKind, params: Record<string, string> = {}, language?: Language, opts: { reveal?: boolean } = {}): Promise<string | undefined> {
    const code = randomOtp();
    await this.prisma.$transaction([
      this.prisma.otpChallenge.updateMany({ where: { phone, purpose, refId, consumedAt: null }, data: { consumedAt: new Date() } }),
      this.prisma.otpChallenge.create({
        data: { phone, purpose, refId, codeHash: sha256(`${phone}:${purpose}:${refId}:${code}`), expiresAt: new Date(Date.now() + OTP_TTL_MS) },
      }),
    ]);
    await this.notifier.send(kind, phone, { ...params, code }, { type: 'OTP', id: purpose }, language);
    return this.config.otpDevEcho || (opts.reveal && this.config.demoMode) ? code : undefined;
  }

  /** `consume: false` checks the code (a wrong one still counts as a try) and leaves it usable. */
  async verify(phone: string, purpose: OtpPurpose, refId: string, code: string, opts: { consume?: boolean } = {}): Promise<boolean> {
    const challenge = await this.prisma.otpChallenge.findFirst({
      where: { phone, purpose, refId, consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!challenge || challenge.attempts >= OTP_MAX_ATTEMPTS) return false;
    const ok = safeEqual(challenge.codeHash, sha256(`${phone}:${purpose}:${refId}:${code}`));
    if (!ok) {
      await this.prisma.otpChallenge.update({ where: { id: challenge.id }, data: { attempts: { increment: 1 } } });
      return false;
    }
    if (opts.consume === false) return true;
    // Consume atomically so one code cannot be used twice by parallel requests.
    const consumed = await this.prisma.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: new Date() } });
    return consumed.count === 1;
  }
}

const publicUser = (u: User) => ({ id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, partyId: u.partyId, language: u.language });

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private invalid() {
    return new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Incorrect login details' });
  }

  async issueTokens(user: User, familyId: string = randomUUID()) {
    const refreshToken = randomToken(48);
    await this.prisma.refreshToken.create({
      data: { userId: user.id, tokenHash: sha256(refreshToken), familyId, expiresAt: new Date(Date.now() + this.config.refreshTtlSec * 1000) },
    });
    const authUser: AuthUser = { id: user.id, role: user.role, partyId: user.partyId, name: user.name };
    return { accessToken: signAccessToken(authUser, this.config), refreshToken, expiresIn: this.config.accessTtlSec, user: publicUser(user) };
  }

  async login(email: string, password: string, ip: string) {
    const key = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email: key } });
    // Always run a hash comparison so response time does not reveal whether the account exists.
    const ok = await verifyPassword(password, user?.passwordHash ?? 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==');
    if (!user || !ok || !user.active) throw this.invalid();
    // Only failures count towards the lockout: someone who logs in correctly several times is not an attacker.
    await this.limiter.reset(`login-email-ip:${key}|${ip}`);
    return this.issueTokens(user);
  }

  async refresh(refreshToken: string) {
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha256(refreshToken) }, include: { user: true } });
    if (!row) throw this.invalid();
    if (row.revokedAt) {
      // A used token came back: assume it was stolen and end every session in this chain.
      await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
      await PushService.forgetDevices(this.prisma, [row.userId]);
      throw this.invalid();
    }
    if (row.expiresAt.getTime() < Date.now() || !row.user.active) throw this.invalid();
    const revoked = await this.prisma.refreshToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (revoked.count !== 1) throw this.invalid();
    return this.issueTokens(row.user, row.familyId);
  }

  /** Ends the session; with `pushEndpoint`, this browser also stops getting the login's push notifications. */
  async logout(refreshToken: string, pushEndpoint?: string) {
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha256(refreshToken) } });
    if (row) await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (row && pushEndpoint) await this.prisma.pushSubscription.deleteMany({ where: { endpoint: pushEndpoint, userId: row.userId } });
    return { ok: true };
  }

  async requestOtp(rawPhone: string, language?: Language) {
    const phone = normalisePhone(rawPhone);
    if (!phone) throw new DomainError('BAD_PHONE', 'Enter a valid 10-digit mobile number', 400);
    const user = await this.prisma.user.findUnique({ where: { phone } });
    // Same answer whether or not the number is registered, so numbers cannot be probed.
    if (!user || !user.active || (user.role !== Role.DRIVER && user.role !== Role.SUPPLIER)) return { sent: true };
    const devCode = await this.otp.issue(phone, 'LOGIN', '', 'LOGIN_CODE', {}, language);
    return { sent: true, ...(devCode ? { devCode } : {}) };
  }

  async verifyOtp(rawPhone: string, code: string) {
    const phone = normalisePhone(rawPhone);
    if (!phone) throw this.invalid();
    const user = await this.prisma.user.findUnique({ where: { phone } });
    // Booking customers sign in through /booking/auth, with codes of their own.
    if (!user || !user.active || (user.role !== Role.DRIVER && user.role !== Role.SUPPLIER)) throw this.invalid();
    if (!(await this.otp.verify(phone, 'LOGIN', '', code))) throw this.invalid();
    return this.issueTokens(user);
  }

  async me(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user || !user.active) throw this.invalid();
    return publicUser(user);
  }

  /**
   * The language a person reads the app and their messages in (PRD CTL-7). For someone who is their own account (a
   * driver, an individual customer) it is the account's language too; a company's language stays as staff set it.
   */
  async setLanguage(id: string, language: Language | null) {
    const user = await this.prisma.user.findUnique({ where: { id }, include: { party: { select: { id: true, kind: true } } } });
    if (!user || !user.active) throw this.invalid();
    const updated = await this.prisma.$transaction(async (tx) => {
      // The person's other logins follow, as when staff change it on the party.
      if (user.party?.kind === 'PERSON') {
        await tx.party.update({ where: { id: user.party.id }, data: { preferredLanguage: language } });
        await tx.user.updateMany({ where: { partyId: user.party.id, id: { not: id } }, data: { language } });
      }
      return tx.user.update({ where: { id }, data: { language } });
    });
    return publicUser(updated);
  }

  async changePassword(id: string, current: string, next: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user || !(await verifyPassword(current, user.passwordHash))) throw this.invalid();
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id }, data: { passwordHash: await hashPassword(next) } }),
      this.prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
      this.prisma.deviceToken.deleteMany({ where: { userId: id } }),
      this.prisma.pushSubscription.deleteMany({ where: { userId: id } }),
    ]);
    return { ok: true };
  }
}

class LoginDto {
  @IsEmail() @MaxLength(200) email: string;
  @IsString() @MinLength(1) @MaxLength(200) password: string;
}
class RefreshDto {
  @IsString() @Length(20, 200) refreshToken: string;
}
class LogoutDto extends RefreshDto {
  @IsOptional() @IsString() @Length(10, 1000) pushEndpoint?: string;
}
class OtpRequestDto {
  @IsString() @Length(10, 15) phone: string;
  /** The language the app is in: the code is sent in it. */
  @IsOptional() @IsIn([...LANGUAGES]) language?: Language;
}
class OtpVerifyDto {
  @IsString() @Length(10, 15) phone: string;
  @IsString() @Length(6, 6) code: string;
}
class LanguageDto {
  /** null: the install's default. */
  @ValidateIf((o: LanguageDto) => o.language !== null) @IsIn([...LANGUAGES]) language: Language | null;
}
export class ChangePasswordDto {
  @IsString() @MaxLength(200) currentPassword: string;
  @IsString() @MinLength(12) @MaxLength(200) newPassword: string;
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  // Five tries per account from one address; thirty per account overall, so a stranger who knows an
  // email cannot lock its owner out with a handful of bad guesses, but a distributed attack is still capped.
  @RateLimit(
    { name: 'login-ip', limit: 20, windowSec: 900 },
    { name: 'login-email-ip', limit: 5, windowSec: 900, by: 'body', field: 'email', perIp: true },
    { name: 'login-email', limit: 30, windowSec: 900, by: 'body', field: 'email' },
  )
  login(@Body() dto: LoginDto, @Ip() ip: string) {
    return this.auth.login(dto.email, dto.password, ip);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  // Every page load or new tab costs one refresh, and a whole office can share one address, so this is loose.
  // The token itself is 384 random bits; guessing is not the threat this guards against.
  @RateLimit({ name: 'refresh-ip', limit: 1500, windowSec: 900 })
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  logout(@Body() dto: LogoutDto) {
    return this.auth.logout(dto.refreshToken, dto.pushEndpoint);
  }

  @Public()
  @Post('otp/request')
  @HttpCode(200)
  @RateLimit({ name: 'otp-req-ip', limit: Number(process.env.RATE_LIMIT_OTP_PER_IP ?? 30), windowSec: 600 }, { name: 'otp-req-phone', limit: 3, windowSec: 600, by: 'body', field: 'phone' })
  requestOtp(@Body() dto: OtpRequestDto) {
    return this.auth.requestOtp(dto.phone, dto.language);
  }

  @Public()
  @Post('otp/verify')
  @HttpCode(200)
  @RateLimit({ name: 'otp-verify-ip', limit: 2 * Number(process.env.RATE_LIMIT_OTP_PER_IP ?? 30), windowSec: 600 }, { name: 'otp-verify-phone', limit: 8, windowSec: 600, by: 'body', field: 'phone' })
  verifyOtp(@Body() dto: OtpVerifyDto) {
    return this.auth.verifyOtp(dto.phone, dto.code);
  }

  @AnyUser()
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id);
  }

  @Roles(...Object.values(Role))
  @Put('me/language')
  setLanguage(@CurrentUser() user: AuthUser, @Body() dto: LanguageDto) {
    return this.auth.setLanguage(user.id, dto.language);
  }

  @AnyUser()
  @Post('change-password')
  @HttpCode(200)
  @RateLimit({ name: 'change-password', limit: 5, windowSec: 900, by: 'user' })
  changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(user.id, dto.currentPassword, dto.newPassword);
  }
}
