import { tripIdFromUrl } from './links';

const ID = '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b';

describe('notification links', () => {
  it('opens the trip the server links to', () => {
    expect(tripIdFromUrl(`/driver/trips/${ID}`)).toBe(ID);
    expect(tripIdFromUrl(`/trips/${ID}`)).toBe(ID);
    expect(tripIdFromUrl(`/driver/trips/${ID}?lang=kn`)).toBe(ID);
    expect(tripIdFromUrl(`/driver/trips/${ID.toUpperCase()}`)).toBe(ID);
  });

  it('opens home for anything else', () => {
    expect(tripIdFromUrl('/driver')).toBeNull();
    expect(tripIdFromUrl(null)).toBeNull();
    expect(tripIdFromUrl(`https://evil.example/trips/${ID}`)).toBeNull();
    expect(tripIdFromUrl(`/driver/trips/${ID}x`)).toBeNull();
    expect(tripIdFromUrl('/driver/trips/not-an-id')).toBeNull();
  });
});
