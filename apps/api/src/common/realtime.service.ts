import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type Redis from 'ioredis';
import { AppConfig, CONFIG } from '../config';
import { RedisService } from './redis.service';

/** One real-time message: an event name and a small payload, usually a hint to reload something. */
export interface RtEvent {
  event: string;
  data: Record<string, unknown>;
}

export type RtListener = (e: RtEvent) => void;

/**
 * Real-time fan-out between API replicas (TRD 16.4). A message published on any replica reaches every replica through
 * one Redis pub/sub channel, and each replica hands it to its own listeners (open streams) by topic. Topics:
 * `staff`, `party:<id>` (a driver, supplier or customer account), `trip:<id>` (its public tracking link).
 *
 * Delivery is best effort. Messages are hints ("this changed"): clients reload the resource when one arrives and
 * whenever they reconnect, so a lost message costs a refresh, never a wrong screen.
 */
@Injectable()
export class RealtimeService implements OnModuleDestroy {
  private readonly logger = new Logger('Realtime');
  private readonly listeners = new Map<string, Set<RtListener>>();
  private readonly channel: string;
  private sub: Redis | null = null;
  private subscribing: Promise<void> | null = null;

  constructor(
    private readonly redis: RedisService,
    @Inject(CONFIG) config: AppConfig,
  ) {
    // Pub/sub channels are shared by every database on a Redis server: keep installs' environments apart.
    this.channel = `lms:rt:${config.env}`;
  }

  async publish(topics: string[], event: string, data: Record<string, unknown>): Promise<void> {
    try {
      await this.redis.client.publish(this.channel, JSON.stringify({ topics, event, data }));
    } catch (err) {
      this.logger.warn(`Real-time message not sent: ${(err as Error).message}`);
    }
  }

  /** Hands a message to this replica's listeners only (for events every replica finds itself). */
  deliverLocal(topics: string[], e: RtEvent) {
    // One account can be named twice (an owner-driver is a trip's driver and its supplier): tell it once.
    for (const topic of new Set(topics)) {
      for (const listener of this.listeners.get(topic) ?? []) {
        try {
          listener(e);
        } catch (err) {
          this.logger.warn(`Real-time listener failed: ${(err as Error).message}`);
        }
      }
    }
  }

  /** Listens on a topic; resolves once messages from other replicas will arrive. Returns the way to stop. */
  async subscribe(topic: string, listener: RtListener): Promise<() => void> {
    await this.ensureSubscribed();
    const set = this.listeners.get(topic) ?? new Set<RtListener>();
    set.add(listener);
    this.listeners.set(topic, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(topic);
    };
  }

  private ensureSubscribed(): Promise<void> {
    let sub: Redis | null = null;
    this.subscribing ??= (async () => {
      sub = this.redis.client.duplicate({ enableOfflineQueue: true });
      sub.on('error', (err) => this.logger.warn(`Real-time subscriber: ${err.message}`));
      sub.on('message', (_channel: string, raw: string) => {
        try {
          const msg = JSON.parse(raw) as { topics: string[]; event: string; data: Record<string, unknown> };
          this.deliverLocal(msg.topics, { event: msg.event, data: msg.data });
        } catch (err) {
          this.logger.warn(`Real-time message unreadable: ${(err as Error).message}`);
        }
      });
      await sub.subscribe(this.channel);
      this.sub = sub;
    })().catch((err) => {
      // A failed attempt must not leave a connection reconnecting forever; the next stream tries afresh.
      (sub as Redis | null)?.disconnect();
      this.subscribing = null;
      throw err;
    });
    return this.subscribing;
  }

  onModuleDestroy() {
    this.sub?.disconnect();
  }
}
