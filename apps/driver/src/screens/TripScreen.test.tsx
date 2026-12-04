import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ApiClient, ApiError } from '../lib/api';
import { ActionQueue } from '../lib/actionQueue';
import { MemoryStorage } from '../lib/storage';
import { AppProvider } from '../state';
import { TripScreen } from './TripScreen';

const mockQueue = new ActionQueue(new MemoryStorage());
jest.mock('../services', () => ({ actionQueue: () => mockQueue }));
jest.mock('../background', () => ({ currentFix: jest.fn(async () => ({ lat: 12.97, lng: 77.59, at: Date.parse('2026-12-04T10:00:00Z'), speed: null })) }));
const mockCamera = { granted: true };
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(async () => mockCamera),
  launchCameraAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
}));

const trip = (status: string, extra: object = {}) => ({
  id: 't1', tripNo: 'TRP/26-27/9', status, pickupCode: { required: false, attemptsLeft: 3 },
  order: { orderNo: 'ORD-1', material: 'Glassware', weightKg: 300, packages: 4, pickupName: 'Asha', pickupAddress: 'Peenya', pickupLat: 13.02, pickupLng: 77.51, dropName: 'Ravi', dropAddress: 'Sampige Road', dropLat: 13.0, dropLng: 77.57 },
  ...extra,
});

function fakeApi(states: object[], post: (path: string, body: unknown) => Promise<unknown>) {
  const posts: Array<[string, unknown]> = [];
  let i = 0;
  const api = {
    get: jest.fn(async (path: string) => (path.endsWith('/messages') ? { presets: [{ code: 'ON_THE_WAY', text: 'On the way' }] } : states[Math.min(i++, states.length - 1)])),
    post: jest.fn(async (path: string, body: unknown) => { posts.push([path, body]); return post(path, body); }),
  } as unknown as ApiClient;
  return { api, posts };
}

const show = (api: ApiClient) => render(<AppProvider initialLang="en" initialUser={null}><TripScreen api={api} tripId="t1" /></AppProvider>);

beforeEach(() => mockQueue.clear());

describe('trip screen', () => {
  it('marks arrival with a fresh position', async () => {
    const { api, posts } = fakeApi([trip('ASSIGNED'), trip('AT_PICKUP')], async () => ({}));
    await show(api);
    await fireEvent.press(await screen.findByText('I have reached the pickup'));
    await waitFor(() => expect(posts[0]).toEqual(['/trips/t1/transition', { to: 'AT_PICKUP', lat: 12.97, lng: 77.59, positionAt: '2026-12-04T10:00:00.000Z' }]));
    expect(await screen.findByText('Goods loaded')).toBeTruthy();
  });

  it('explains a refused arrival in the driver\'s words', async () => {
    const { api } = fakeApi([trip('ASSIGNED')], async () => { throw new ApiError(422, 'TOO_FAR_FROM_SITE', 'Too far'); });
    await show(api);
    await fireEvent.press(await screen.findByText('I have reached the pickup'));
    expect(await screen.findByText('You are too far from the address. Move closer and try again.')).toBeTruthy();
  });

  it('needs the sender\'s code before loading when the trip asks for it', async () => {
    const { api, posts } = fakeApi([trip('AT_PICKUP', { pickupCode: { required: true, attemptsLeft: 3 } }), trip('LOADED')], async () => ({}));
    await show(api);
    await fireEvent.press(await screen.findByText('Goods loaded'));
    expect(posts).toHaveLength(0);
    await fireEvent.changeText(screen.getByLabelText("Sender's four-digit code"), '4821');
    await fireEvent.press(screen.getByText('Goods loaded'));
    await waitFor(() => expect(posts[0]).toEqual(['/trips/t1/transition', { to: 'LOADED', code: '4821' }]));
  });

  it('keeps a step on the phone when there is no signal', async () => {
    const { api } = fakeApi([trip('LOADED')], async () => { throw new ApiError(0, 'NETWORK', 'offline'); });
    await show(api);
    await fireEvent.press(await screen.findByText('Start the trip'));
    expect(await screen.findByText('No signal. Saved; it will be sent when you are back online.')).toBeTruthy();
    expect(mockQueue.pending('t1').map((a) => a.body)).toEqual([{ to: 'IN_TRANSIT' }]);
    expect(await screen.findByText('I have reached the drop')).toBeTruthy();
  });

  it('never queues an arrival', async () => {
    const { api } = fakeApi([trip('IN_TRANSIT')], async () => { throw new ApiError(0, 'NETWORK', 'Cannot reach the server.'); });
    await show(api);
    await fireEvent.press(await screen.findByText('I have reached the drop'));
    expect(await screen.findByText('Cannot reach the server.')).toBeTruthy();
    expect(mockQueue.size).toBe(0);
  });

  it('tells the driver a cancelled trip is off and offers no step', async () => {
    const { api } = fakeApi([trip('CANCELLED')], async () => ({}));
    await show(api);
    expect(await screen.findByText('The customer cancelled this trip. Do not go to the pickup.')).toBeTruthy();
    expect(screen.queryByText('I have reached the pickup')).toBeNull();
  });

  it('sends waiting steps first, and queues a new step behind them while there is still no signal', async () => {
    mockQueue.add({ id: 't1:IN_TRANSIT', kind: 'transition', tripId: 't1', body: { to: 'IN_TRANSIT' }, createdAt: '2026-12-04T10:00:00.000Z' });
    const { api } = fakeApi([trip('LOADED')], async () => { throw new ApiError(0, 'NETWORK', 'offline'); });
    await show(api);
    // The screen shows the trip as it will be once the waiting step arrives.
    expect(await screen.findByText('I have reached the drop')).toBeTruthy();
    await fireEvent.press(screen.getByText('I have reached the drop'));
    expect(await screen.findByText('Steps saved without signal must reach the office first. Find signal and try again.')).toBeTruthy();
    expect(mockQueue.pending('t1').map((a) => a.body)).toEqual([{ to: 'IN_TRANSIT' }]);
  });

  it('keeps a later step behind the waiting ones, in order', async () => {
    mockQueue.add({ id: 't1:LOADED', kind: 'transition', tripId: 't1', body: { to: 'LOADED' }, createdAt: '2026-12-04T10:00:00.000Z' });
    const { api, posts } = fakeApi([trip('AT_PICKUP')], async () => { throw new ApiError(0, 'NETWORK', 'offline'); });
    await show(api);
    await fireEvent.press(await screen.findByText('Start the trip'));
    await waitFor(() => expect(mockQueue.pending('t1').map((a) => a.body)).toEqual([{ to: 'LOADED' }, { to: 'IN_TRANSIT' }]));
    // Every send went to LOADED first; IN_TRANSIT was never sent ahead of it.
    expect(posts.every(([, body]) => (body as { to: string }).to === 'LOADED')).toBe(true);
  });

  it('sends waiting steps when the screen opens', async () => {
    mockQueue.add({ id: 't1:IN_TRANSIT', kind: 'transition', tripId: 't1', body: { to: 'IN_TRANSIT' }, createdAt: '2026-12-04T10:00:00.000Z' });
    const { api, posts } = fakeApi([trip('IN_TRANSIT')], async () => ({}));
    await show(api);
    await waitFor(() => expect(posts).toEqual([['/trips/t1/transition', { to: 'IN_TRANSIT' }]]));
    expect(mockQueue.size).toBe(0);
  });

  it('takes the proof of delivery with the receiver\'s code and no photo', async () => {
    const { api, posts } = fakeApi([trip('UNLOADED'), trip('POD_SUBMITTED')], async () => ({}));
    await show(api);
    await fireEvent.press(await screen.findByText('Proof of delivery'));
    await fireEvent.changeText(screen.getByLabelText("Receiver's name"), 'Ravi');
    await fireEvent.press(screen.getByText('Submit'));
    expect(posts).toHaveLength(0);
    await fireEvent.changeText(screen.getByLabelText("Receiver's code"), '4821');
    await fireEvent.press(screen.getByText('Submit'));
    expect(posts).toHaveLength(0);
    await fireEvent.changeText(screen.getByLabelText("Receiver's code"), '482193');
    await fireEvent.press(screen.getByText('Submit'));
    await waitFor(() => expect(posts[0]).toEqual(['/trips/t1/pod', { receiverName: 'Ravi', fileIds: [], otp: '482193' }]));
  });

  it('says so when the camera is not allowed', async () => {
    mockCamera.granted = false;
    const { api } = fakeApi([trip('UNLOADED')], async () => ({}));
    await show(api);
    await fireEvent.press(await screen.findByText('Proof of delivery'));
    await fireEvent.press(screen.getByText('Take a photo (0)'));
    expect(await screen.findByText('Allow the camera to take photos of the goods and receipts.')).toBeTruthy();
    mockCamera.granted = true;
  });
});
