import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfig, CONFIG } from '../config';

/**
 * Sends SMS/WhatsApp-style messages. Delivery goes to a webhook you control (NOTIFY_WEBHOOK_URL),
 * which forwards to whichever SMS or WhatsApp gateway you have a contract with.
 */
@Injectable()
export class Notifier {
  private readonly logger = new Logger('Notifier');
  readonly sent: Array<{ to: string; message: string }> = [];

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  async send(to: string, message: string): Promise<boolean> {
    if (this.config.env === 'test') {
      this.sent.push({ to, message });
      return true;
    }
    const url = process.env.NOTIFY_WEBHOOK_URL;
    if (!url) {
      if (this.config.env === 'production') {
        this.logger.error(`Message to ******${to.slice(-4)} NOT delivered: NOTIFY_WEBHOOK_URL is not configured`);
      } else {
        this.logger.log(`[dev] message to ${to}: ${message}`);
      }
      return false;
    }
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.NOTIFY_WEBHOOK_TOKEN ?? ''}` },
        body: JSON.stringify({ to, message }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) this.logger.error(`Notification webhook returned ${res.status}`);
      return res.ok;
    } catch (err) {
      this.logger.error(`Notification webhook failed: ${(err as Error).message}`);
      return false;
    }
  }
}
