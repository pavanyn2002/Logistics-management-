import { describe, expect, it, vi } from 'vitest';
import { currentPosition, rememberPosition } from './geo';

/** The arrival check (task L21) refuses an old fix, so the app must send when the fix was taken, not when it is sent. */
describe('current position', () => {
  it('keeps the time the device took the fix', async () => {
    const takenAt = Date.now() - 20_000;
    rememberPosition({ lat: 13.03, lng: 77.52 }, takenAt);
    expect(await currentPosition(30_000)).toEqual({ lat: 13.03, lng: 77.52, at: takenAt });
  });

  it('asks the device again when the remembered fix is older than the caller allows', async () => {
    rememberPosition({ lat: 13.03, lng: 77.52 }, Date.now() - 45_000);
    const getCurrentPosition = vi.fn((ok: PositionCallback) => ok({ coords: { latitude: 12.9, longitude: 77.6 }, timestamp: Date.now() - 1000 } as GeolocationPosition));
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const fix = await currentPosition(30_000);
    expect(getCurrentPosition).toHaveBeenCalledOnce();
    expect(fix).toMatchObject({ lat: 12.9, lng: 77.6 });
    expect(Date.now() - fix!.at).toBeGreaterThanOrEqual(1000);
    vi.unstubAllGlobals();
  });
});
