import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { LIST_CUT_HEADER } from './common/list-cut';
import { AppConfig, CONFIG } from './config';

/** Builds the HTTP application with every production safeguard. Tests use this too, so they exercise the real thing. */
export async function createApp(): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    // Keeps each request's raw bytes (req.rawBody) for checking signed carrier callbacks.
    rawBody: true,
    logger: process.env.NODE_ENV === 'test' ? ['error'] : undefined });
  const config = app.get<AppConfig>(CONFIG);

  // Behind nginx, the client address is in X-Forwarded-For; trust exactly the configured number of proxies.
  app.set('trust proxy', config.trustProxyHops);
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, crossOriginResourcePolicy: { policy: 'same-site' } }));
  app.useBodyParser('json', { limit: '256kb' });
  app.useBodyParser('urlencoded', { limit: '64kb', extended: false });
  // The checkout slot picker runs on stores' own sites: its calls answer any origin, and the picker key's list of sites
  // decides (EmbedService). Every other route keeps the configured origins.
  // A console served from another origin reads the "list was cut" header only if it is exposed.
  const staffCors = { origin: config.corsOrigins.length ? config.corsOrigins : false, credentials: false, maxAge: 600, exposedHeaders: [LIST_CUT_HEADER] };
  const embedCors = { origin: true, methods: ['GET', 'POST', 'DELETE'], credentials: false, maxAge: 600 };
  app.enableCors((req: { url?: string }, cb: (err: Error | null, options: object) => void) => cb(null, req.url?.startsWith('/api/v1/embed/') ? embedCors : staffCors));
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();
  return app;
}
