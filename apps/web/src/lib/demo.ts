/** Demo mode (task L26): simulated drivers that take offers and drive trips, for showing the platform without a fleet. */

export const DEMO_MAX_DRIVERS = 20;
export const DEMO_DEFAULT_DRIVERS = 5;

export interface DemoDriverRow {
  partyId: string;
  name: string;
  online: boolean;
  position: { lat: number; lng: number } | null;
  trip: { id: string; tripNo: string; status: string } | null;
}

export interface DemoStatus {
  allowed: boolean;
  running: boolean;
  cityId?: string;
  vehicleType?: string;
  drivers: DemoDriverRow[];
  startedAt?: string;
}

/** What a start answers: the status, and the drivers that could not go online, with why. */
export interface DemoStarted extends DemoStatus {
  skipped: Array<{ name: string; reason: string }>;
}

/** The message after a start: how many are online, and the first reason one was left out. */
export function startedMessage(r: DemoStarted): string {
  const online = r.drivers.filter((d) => d.online).length;
  if (!r.skipped.length) return `Demo drivers online: ${online}`;
  return `Demo drivers online: ${online}; ${r.skipped.length} could not go online (${r.skipped[0].name}: ${r.skipped[0].reason})`;
}

export interface DemoForm {
  drivers: string;
  vehicleType: string;
  cityId: string;
}

export type DemoBody = { drivers: number; vehicleType?: string; cityId?: string };

/** The start request from the form, or why it cannot be sent. Empty choices are left to the server's defaults. */
export function demoBody(f: DemoForm): { body: DemoBody | null; errors: Partial<Record<keyof DemoForm, string>> } {
  const text = f.drivers.trim();
  const n = Number(text);
  if (!/^\d+$/.test(text) || n < 1 || n > DEMO_MAX_DRIVERS) return { body: null, errors: { drivers: `Between 1 and ${DEMO_MAX_DRIVERS} drivers` } };
  return {
    body: { drivers: n, ...(f.vehicleType ? { vehicleType: f.vehicleType } : {}), ...(f.cityId ? { cityId: f.cityId } : {}) },
    errors: {},
  };
}

/** How many demo drivers are online and how many are on a trip. */
export function demoCounts(drivers: readonly DemoDriverRow[]) {
  return { online: drivers.filter((d) => d.online).length, onTrip: drivers.filter((d) => d.trip).length };
}
