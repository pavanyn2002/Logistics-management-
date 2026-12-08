export interface AppConfig {
  env: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  accessTtlSec: number;
  refreshTtlSec: number;
  dataKey: Buffer;
  corsOrigins: string[];
  storageDir: string;
  maxUploadBytes: number;
  otpDevEcho: boolean;
  /** Demo mode (simulated drivers, Admin → Demo): only on an install with no real customers (DEMO_MODE=true). */
  demoMode: boolean;
  trustProxyHops: number;
  /** Public address of the web app, used to build tracking links in messages. */
  publicBaseUrl: string;
  rateLimit: { globalPerMin: number; platformPerKeyPerMin: number; enabled: boolean };
  /** Native push to the driver app through the Expo push service (NATIVE_PUSH=expo); off when null. */
  nativePush: { url: string; accessToken: string | null } | null;
  /** Web Push keys (VAPID); without them push is off. Generate once per install: `npx web-push generate-vapid-keys`. */
  vapid: { publicKey: string; privateKey: string; subject: string } | null;
  /** The VROOM route planner (vroom-express), e.g. http://vroom:3000; the built-in planner when unset (PRD RTS-4). */
  routePlannerUrl: string | null;
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const v = env[key];
  if (!v) throw new Error(`Missing required environment variable ${key}`);
  return v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = (env.NODE_ENV ?? 'development') as AppConfig['env'];
  if (!['development', 'test', 'production'].includes(nodeEnv)) {
    throw new Error(`NODE_ENV must be development, test or production`);
  }
  const jwtSecret = required(env, 'JWT_SECRET');
  if (jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
  const dataKey = Buffer.from(required(env, 'DATA_ENCRYPTION_KEY'), 'base64');
  if (dataKey.length !== 32) throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  const otpDevEcho = env.OTP_DEV_ECHO === 'true';
  if (nodeEnv === 'production' && otpDevEcho) {
    throw new Error('OTP_DEV_ECHO must not be enabled in production');
  }
  if (nodeEnv === 'production' && /change-me|dev-only/i.test(jwtSecret)) {
    throw new Error('JWT_SECRET looks like a placeholder; generate a real one');
  }
  if (env.NATIVE_PUSH && env.NATIVE_PUSH !== 'expo') throw new Error('NATIVE_PUSH must be "expo" or unset');
  const vapidSet = [env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY].filter(Boolean).length;
  if (vapidSet === 1) throw new Error('Set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, or neither');
  if (vapidSet === 2 && !/^(mailto:|https:\/\/)/.test(env.VAPID_SUBJECT ?? '')) {
    throw new Error('VAPID_SUBJECT must be a mailto: or https:// address when push is set up');
  }
  const routePlannerUrl = env.ROUTE_PLANNER_URL?.trim() || null;
  if (routePlannerUrl && !/^https?:\/\/[^\s]+$/.test(routePlannerUrl)) throw new Error('ROUTE_PLANNER_URL must be an http:// or https:// address');
  const publicBaseUrl = (env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '');
  // Tracking links in messages and the page a payment checkout returns to are built on it: a value without its scheme
  // (app.example.com) would make links nobody can open.
  if (publicBaseUrl && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(publicBaseUrl)) throw new Error('PUBLIC_BASE_URL must be an http:// or https:// address, or unset');
  return {
    env: nodeEnv,
    port: Number(env.PORT ?? 3000),
    databaseUrl: required(env, 'DATABASE_URL'),
    redisUrl: required(env, 'REDIS_URL'),
    jwtSecret,
    accessTtlSec: Number(env.ACCESS_TOKEN_TTL_SEC ?? 900),
    refreshTtlSec: Number(env.REFRESH_TOKEN_TTL_SEC ?? 60 * 60 * 24 * 14),
    dataKey,
    corsOrigins: (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    storageDir: env.STORAGE_DIR ?? './storage',
    maxUploadBytes: Number(env.MAX_UPLOAD_BYTES ?? 8 * 1024 * 1024),
    otpDevEcho,
    demoMode: env.DEMO_MODE === 'true',
    trustProxyHops: Number(env.TRUST_PROXY_HOPS ?? 1),
    publicBaseUrl,
    rateLimit: {
      globalPerMin: Number(env.RATE_LIMIT_GLOBAL_PER_MIN ?? 600),
      platformPerKeyPerMin: Number(env.RATE_LIMIT_PLATFORM_PER_MIN ?? 300),
      enabled: env.RATE_LIMIT_ENABLED !== 'false',
    },
    nativePush: env.NATIVE_PUSH === 'expo' ? { url: 'https://exp.host/--/api/v2/push/send', accessToken: env.EXPO_ACCESS_TOKEN || null } : null,
    vapid: vapidSet === 2 ? { publicKey: env.VAPID_PUBLIC_KEY!, privateKey: env.VAPID_PRIVATE_KEY!, subject: env.VAPID_SUBJECT! } : null,
    routePlannerUrl: routePlannerUrl?.replace(/\/+$/, '') ?? null,
  };
}

export const CONFIG = Symbol('CONFIG');
