import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ApiClient } from '../lib/api';
import { ActionQueue } from '../lib/actionQueue';
import { MemoryStorage } from '../lib/storage';
import { AppProvider } from '../state';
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
