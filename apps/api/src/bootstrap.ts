import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule } from './app.module';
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
  app.enableCors({ origin: config.corsOrigins.length ? config.corsOrigins : false, credentials: false, maxAge: 600 });
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();
  return app;
}
