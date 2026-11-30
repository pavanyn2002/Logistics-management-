import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createApp } from './bootstrap';
import { AppConfig, CONFIG } from './config';
import { SeedService } from './modules/seed.service';

async function main() {
  const app = await createApp();
  const config = app.get<AppConfig>(CONFIG);
  await app.get(SeedService).run();
  await app.listen(config.port, '0.0.0.0');
  new Logger('Main').log(`API listening on port ${config.port} (${config.env})`);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Failed to start:', err);
  process.exit(1);
});
