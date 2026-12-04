import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';

const FIRST_RETRY_MS = 3_000;
const MAX_RETRY_MS = 60_000;

/** The delay before the next try: doubling from 3 s up to a minute, so a server that is down is not hammered. */
export const retryDelay = (failures: number): number => Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1));

/**
 * Live status and position of the account's bookings (`docs/BOOKING_API.md`, live updates): a one-use ticket, then an
 * event stream; each event reloads the bookings on screen. A dropped stream gets a new ticket after a pause.
 */
export function useLiveBookings(enabled: boolean): { live: boolean; position: { orderId: string; lat: number; lng: number; at: string } | null } {
  const queryClient = useQueryClient();
  const [live, setLive] = useState(false);
  const [position, setPosition] = useState<{ orderId: string; lat: number; lng: number; at: string } | null>(null);

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let stopped = false;
    const reload = () => void queryClient.invalidateQueries({ queryKey: ['booking-orders'] });

    const retry = () => {
      source?.close();
      source = null;
      setLive(false);
      if (stopped) return;
      failures += 1;
      timer = setTimeout(() => void open(), retryDelay(failures));
    };

    async function open() {
      try {
        const { ticket } = await api.post<{ ticket: string }>('/stream/tickets');
        if (stopped) return;
        source = new EventSource(`/api/v1/stream?ticket=${encodeURIComponent(ticket)}`);
        source.addEventListener('ready', () => {
          failures = 0;
          setLive(true);
          reload();
        });
        source.addEventListener('trip', reload);
        source.addEventListener('position', (e) => {
          try {
            const data = JSON.parse((e as MessageEvent<string>).data) as { orderId: string; lat: number; lng: number; at: string };
            if (typeof data.lat === 'number' && typeof data.lng === 'number') setPosition(data);
          } catch {
            /* a malformed event is ignored */
          }
        });
        // The server ends streams after 30 minutes; any end or error opens a new one with a new ticket.
        source.onerror = retry;
      } catch {
        retry();
      }
    }

    void open();
    return () => {
      stopped = true;
      clearTimeout(timer);
      source?.close();
    };
  }, [enabled, queryClient]);

  return { live, position };
}
