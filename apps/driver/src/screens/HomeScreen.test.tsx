import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Linking, Text } from 'react-native';
import type { ApiClient } from '../lib/api';
import { ActionQueue } from '../lib/actionQueue';
import { MemoryStorage } from '../lib/storage';
import { AppProvider, useApp } from '../state';
import { HomeScreen } from './HomeScreen';

const mockQueue = new ActionQueue(new MemoryStorage());
const mockPrefs = new MemoryStorage();
const mockLocation = { sharing: true, started: [] as number[], stopped: 0 };
jest.mock('../services', () => ({
  actionQueue: () => mockQueue,
  prefs: { get: (k: string) => mockPrefs.getItem(k), set: (k: string, v: string | null) => (v === null ? mockPrefs.removeItem(k) : mockPrefs.setItem(k, v)) },
  VEHICLE_KEY: 'vehicle',
  PING_KEY: 'ping',
}));
jest.mock('../background', () => ({
  askLocationPermission: jest.fn(async () => true),
  currentFix: jest.fn(async () => ({ lat: 12.97, lng: 77.59, at: 0, speed: null })),
  onPing: jest.fn(() => () => undefined),
  isSharing: jest.fn(async () => mockLocation.sharing),
  startSharing: jest.fn(async (sec: number) => { mockLocation.started.push(sec); }),
  stopSharing: jest.fn(async () => { mockLocation.stopped += 1; }),
}));

function fakeApi(online: boolean, trips: Array<{ id: string; tripNo: string; status: string }>) {
  const posts: string[] = [];
  const api = {
    get: jest.fn(async (path: string) => {
      if (path === '/presence/me') return { online };
      if (path === '/trips') return { items: trips };
      if (path === '/presence/vehicles') return [{ id: 'v1', regNo: 'KA01AB1234', vehicleType: 'TATA_ACE' }];
      return [];
    }),
    post: jest.fn(async (path: string) => { posts.push(path); return {}; }),
  } as unknown as ApiClient;
  return { api, posts };
}

const show = (api: ApiClient) => render(<AppProvider initialLang="en" initialUser={null}><HomeScreen api={api} onSignOut={() => undefined} /></AppProvider>);

beforeEach(() => {
  mockQueue.clear();
  mockLocation.sharing = true;
  mockLocation.started = [];
  mockLocation.stopped = 0;
});

describe('home screen', () => {
  it('shows trip statuses in the driver\'s words', async () => {
    const { api } = fakeApi(false, [{ id: 't1', tripNo: 'TRP/1', status: 'IN_TRANSIT' }]);
    await show(api);
    expect(await screen.findByText('On the way')).toBeTruthy();
  });

  it('warns before going offline during a trip and goes on the second tap', async () => {
    const { api, posts } = fakeApi(true, [{ id: 't1', tripNo: 'TRP/1', status: 'LOADED' }]);
    await show(api);
    await fireEvent.press(await screen.findByText('Go offline'));
    expect(await screen.findByText(/the customer cannot track it while you are offline/)).toBeTruthy();
    expect(posts).toEqual([]);
    await fireEvent.press(screen.getByText('Go offline'));
    await waitFor(() => expect(posts).toEqual(['/presence/offline']));
    expect(mockLocation.stopped).toBe(1);
  });

  it('goes offline at once with no trip in progress', async () => {
    const { api, posts } = fakeApi(true, [{ id: 't1', tripNo: 'TRP/1', status: 'CLOSED' }]);
    await show(api);
    await fireEvent.press(await screen.findByText('Go offline'));
    await waitFor(() => expect(posts).toEqual(['/presence/offline']));
  });

  it('starts sharing again when the office has the driver online but the phone stopped', async () => {
    mockLocation.sharing = false;
    mockPrefs.setItem('ping', '15');
    const { api } = fakeApi(true, []);
    await show(api);
    await waitFor(() => expect(mockLocation.started).toEqual([15]));
  });

  it('warns before signing out with steps still waiting, and goes on the second tap', async () => {
    mockQueue.add({ id: 't9:LOADED', kind: 'transition', tripId: 't9', body: { to: 'LOADED' }, createdAt: '2026-12-04T10:00:00.000Z' });
    const signOut = jest.fn();
    const api = {
      get: jest.fn(async (path: string) => (path === '/presence/me' ? { online: false } : path === '/trips' ? { items: [] } : [])),
      post: jest.fn(async () => { throw Object.assign(new Error('offline'), { status: 0, code: 'NETWORK' }); }),
    } as unknown as ApiClient;
    await render(<AppProvider initialLang="en" initialUser={null}><HomeScreen api={api} onSignOut={signOut} /></AppProvider>);
    await fireEvent.press(await screen.findByText('Sign out'));
    expect(await screen.findByText(/will be lost if you sign out now/)).toBeTruthy();
    expect(signOut).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Sign out'));
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('keeps the online state and trips when the vehicle list fails', async () => {
    const api = {
      get: jest.fn(async (path: string) => {
        if (path === '/presence/vehicles') throw new Error('vehicles down');
        if (path === '/presence/me') return { online: false };
        if (path === '/trips') return { items: [{ id: 't1', tripNo: 'TRP/1', status: 'LOADED' }] };
        return [];
      }),
      post: jest.fn(async () => ({})),
    } as unknown as ApiClient;
    await show(api);
    expect(await screen.findByText('Loaded')).toBeTruthy();
    expect(screen.queryByText('vehicles down')).toBeNull();
  });

  it('sends waiting steps even when the rest of the screen cannot load', async () => {
    mockQueue.add({ id: 't1:LOADED', kind: 'transition', tripId: 't1', body: { to: 'LOADED' }, createdAt: '2026-12-04T10:00:00.000Z' });
    const posts: string[] = [];
    const api = {
      get: jest.fn(async () => { throw new Error('server down'); }),
      post: jest.fn(async (path: string) => { posts.push(path); return {}; }),
    } as unknown as ApiClient;
    await show(api);
    await waitFor(() => expect(posts).toEqual(['/trips/t1/transition']));
    expect(await screen.findByText('server down')).toBeTruthy();
  });
});

const place = (name: string, lat: number | null) => ({ name, address: `${name} Main Road`, city: 'Bengaluru', pincode: '560001', lat, lng: lat === null ? null : 77.59 });
const stop = (id: string, seq: number, kind: 'PICKUP' | 'DROP', status: string, extra: object = {}) => ({
  id, seq, kind, status, plannedAt: '2026-12-06T04:30:00.000Z', order: { id: `o${id}`, orderNo: `ORD-${id}`, parcels: 2, weightKg: 20, volumeL: 40 },
  trip: { id: `trip-${id}`, tripNo: `TRP/${id}`, status: 'ASSIGNED', failReason: null }, place: place(`Place ${id}`, 12.97), window: null, parcels: null, ...extra,
});
const ROUTE = {
  id: 'r1', routeNo: 'RTE/26-27/4', date: '2026-12-06', from: '08:00', to: '18:00', status: 'IN_PROGRESS',
  hub: { id: 'h1', code: 'BLR1', name: 'Peenya hub', addressLine: 'Peenya', lat: 13.02, lng: 77.51 }, vehicle: { regNo: 'KA01AB1234' },
  stops: [
    stop('a', 1, 'PICKUP', 'DONE', { parcels: { of: 2, loaded: 2, dropped: 0 } }),
    stop('b', 2, 'DROP', 'FAILED', { trip: { id: 'trip-b', tripNo: 'TRP/b', status: 'RETURNING', failReason: 'PREMISES_CLOSED' } }),
    stop('c', 3, 'DROP', 'PENDING', { parcels: { of: 2, loaded: 2, dropped: 1 } }),
    stop('d', 4, 'DROP', 'PLANNED', { place: place('Place d', null) }),
  ],
};

function routeApi(routes: object[]) {
  const asked: Array<Record<string, unknown> | undefined> = [];
  const api = {
    get: jest.fn(async (path: string, query?: Record<string, unknown>) => {
      if (path === '/presence/me') return { online: false };
      if (path === '/trips') return { items: [] };
      if (path === '/routes') { asked.push(query); return { items: routes }; }
      return [];
    }),
    post: jest.fn(async () => ({})),
  } as unknown as ApiClient;
  return { api, asked };
}

function Where() {
  const { route } = useApp();
  return <Text>{route.name === 'trip' ? `at ${route.tripId}` : `at ${route.name}`}</Text>;
}

describe('route mode on the home screen', () => {
  it("shows today's route with its stops in order and the next one marked", async () => {
    const { api, asked } = routeApi([ROUTE]);
    await show(api);
    expect(await screen.findByText('Route RTE/26-27/4')).toBeTruthy();
    expect(asked[0]?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(screen.getByText(/Shift 08:00 to 18:00/)).toBeTruthy();
    expect(screen.getByText('Hub: Peenya hub')).toBeTruthy();
    expect(screen.getAllByText(/^\d+\. /).map((n) => [n.props.children].flat().join(''))).toEqual(['1. Pickup · Place a', '2. Drop · Place b', '3. Drop · Place c', '4. Drop · Place d']);
    // Only the third stop is the next one to work.
    expect(screen.getAllByText('Next stop')).toHaveLength(1);
    expect(screen.getByText(/^To do · Planned 10:00/)).toBeTruthy();
    expect(screen.getByText('2 of 2 parcels loaded')).toBeTruthy();
    expect(screen.getByText('1 of 2 parcels delivered')).toBeTruthy();
    expect(screen.getByText('Not delivered: Shop or office closed')).toBeTruthy();
  });

  it("offers directions only to unfinished stops with a point, and opens a stop's trip", async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const { api } = routeApi([ROUTE]);
    await render(<AppProvider initialLang="en" initialUser={null}><HomeScreen api={api} onSignOut={() => undefined} /><Where /></AppProvider>);
    await screen.findByText('Route RTE/26-27/4');
    // Stops a and b are finished; d has no point, so only c offers directions.
    expect(screen.getAllByText('Directions')).toHaveLength(1);
    expect(screen.getByText('No map point; use the address.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Directions'));
    expect(open).toHaveBeenCalledWith('https://www.google.com/maps/dir/?api=1&destination=12.97,77.59&travelmode=driving');
    await fireEvent.press(screen.getByText('3. Drop · Place c'));
    expect(await screen.findByText('at trip-c')).toBeTruthy();
    open.mockRestore();
  });

  it('shows no route when today has none or it was cancelled', async () => {
    const { api } = routeApi([{ ...ROUTE, status: 'CANCELLED' }]);
    await show(api);
    expect(await screen.findByText('Your trips')).toBeTruthy();
    expect(screen.queryByText('Route RTE/26-27/4')).toBeNull();
  });
});
