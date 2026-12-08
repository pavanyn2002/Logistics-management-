import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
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
const mockScanner = { granted: true, onBarcodeScanned: null as null | ((r: { type: string; data: string }) => void) };
jest.mock('expo-camera', () => ({
  CameraView: (props: { onBarcodeScanned?: (r: { type: string; data: string }) => void }) => {
    mockScanner.onBarcodeScanned = props.onBarcodeScanned ?? null;
    return null;
  },
  useCameraPermissions: () => [{ granted: mockScanner.granted }, jest.fn(async () => ({ granted: mockScanner.granted }))],
}));

const trip = (status: string, extra: object = {}) => ({
  id: 't1', tripNo: 'TRP/26-27/9', status, pickupCode: { required: false, attemptsLeft: 3 },
  order: { orderNo: 'ORD-1', material: 'Glassware', weightKg: 300, packages: 4, pickupName: 'Asha', pickupAddress: 'Peenya', pickupLat: 13.02, pickupLng: 77.51, dropName: 'Ravi', dropAddress: 'Sampige Road', dropLat: 13.0, dropLng: 77.57 },
  ...extra,
});

const NO_PARCELS = { items: [], progress: null };

const NO_DOOR = { cod: { codPaise: 0, collection: null } as object, fare: { paymentMode: 'CREDIT', toCollectPaise: null, collection: null } as object };

function fakeApi(states: object[], post: (path: string, body: unknown) => Promise<unknown>, parcels: object = NO_PARCELS, door = NO_DOOR) {
  const posts: Array<[string, unknown]> = [];
  let i = 0;
  const api = {
    get: jest.fn(async (path: string) => {
      if (path.endsWith('/messages')) return { presets: [{ code: 'ON_THE_WAY', text: 'On the way' }] };
      if (path.endsWith('/parcels')) return parcels;
      if (path.endsWith('/cod')) return door.cod;
      if (path.endsWith('/cash')) return door.fare;
      return states[Math.min(i++, states.length - 1)];
    }),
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

  it('shows what the receiver asked through the tracking link (L36)', async () => {
    const asked = trip('IN_TRANSIT');
    const { api } = fakeApi([{ ...asked, order: { ...asked.order, receiverNote: 'Leave it with the guard' } }], async () => ({}));
    await show(api);
    expect(await screen.findByText('The receiver asks: Leave it with the guard')).toBeTruthy();
  });

  it('shows no instructions when the receiver left none', async () => {
    const { api } = fakeApi([trip('IN_TRANSIT')], async () => ({}));
    await show(api);
    expect(await screen.findByText('Sampige Road')).toBeTruthy();
    expect(screen.queryByTestId('receiver-note')).toBeNull();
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

const parcel = (seq: number, loadedAt: string | null = null, droppedAt: string | null = null) => ({ id: `p${seq}`, seq, code: `ORD-1-${seq}`, loadedAt, droppedAt });
const list = (...items: ReturnType<typeof parcel>[]) => ({ items, progress: { of: items.length, loaded: items.filter((p) => p.loadedAt).length, dropped: items.filter((p) => p.droppedAt).length } });
const AT = '2026-12-06T05:00:00.000Z';

describe('parcel scanning on the trip screen', () => {
  it('scans a label with the camera once, however often the camera sees it, and ticks it', async () => {
    const after = list(parcel(1, AT), parcel(2));
    const { api, posts } = fakeApi([trip('AT_PICKUP')], async () => ({ code: 'ORD-1-1', seq: 1, stage: 'LOAD', already: false, missing: ['ORD-1-2'], ...after }), list(parcel(1), parcel(2)));
    await show(api);
    expect(await screen.findByText('Scan each parcel as you load it')).toBeTruthy();
    expect(screen.getByText('0 of 2 scanned')).toBeTruthy();
    await fireEvent.press(screen.getByText('Scan with camera'));
    await waitFor(() => expect(mockScanner.onBarcodeScanned).not.toBeNull());
    await act(async () => {
      mockScanner.onBarcodeScanned!({ type: 'code128', data: 'ord-1-1' });
      mockScanner.onBarcodeScanned!({ type: 'code128', data: 'ORD-1-1' });
    });
    expect(await screen.findByText('Scanned ORD-1-1')).toBeTruthy();
    expect(posts).toEqual([['/trips/t1/scans', { code: 'ORD-1-1', stage: 'LOAD' }]]);
    expect(screen.getByText('1 of 2 scanned')).toBeTruthy();
  });

  it("shows the server's reason for a wrong parcel typed in", async () => {
    const { api, posts } = fakeApi([trip('AT_DROP')], async () => { throw new ApiError(422, 'WRONG_PARCEL', 'Parcel ORD-9-1 is for order ORD-9, stop 5 of this route'); }, list(parcel(1, AT), parcel(2, AT)));
    await show(api);
    await fireEvent.changeText(await screen.findByLabelText('Or type the label code'), ' ord-9-1 ');
    await fireEvent.press(screen.getByText('Add'));
    expect(await screen.findByText('Parcel ORD-9-1 is for order ORD-9, stop 5 of this route')).toBeTruthy();
    expect(posts).toEqual([['/trips/t1/scans', { code: 'ORD-9-1', stage: 'DROP' }]]);
  });

  it('keeps a scan on the phone when there is no signal', async () => {
    const { api } = fakeApi([trip('AT_PICKUP')], async () => { throw new ApiError(0, 'NETWORK', 'offline'); }, list(parcel(1), parcel(2)));
    await show(api);
    await fireEvent.changeText(await screen.findByLabelText('Or type the label code'), 'ORD-1-2');
    await fireEvent.press(screen.getByText('Add'));
    expect(await screen.findByText('No signal. ORD-1-2 saved; it will be sent when you are back online.')).toBeTruthy();
    expect(mockQueue.pending('t1').map((a) => a.body)).toEqual([{ code: 'ORD-1-2', stage: 'LOAD' }]);
    expect(screen.getByText(/ORD-1-2 \(waiting for signal\)/)).toBeTruthy();
  });

  it('asks what is missing before loading with parcels not scanned, and sends it as a note', async () => {
    const { api, posts } = fakeApi([trip('AT_PICKUP'), trip('LOADED')], async () => ({}), list(parcel(1, AT), parcel(2)));
    await show(api);
    await fireEvent.press(await screen.findByText('Goods loaded'));
    expect(await screen.findByText('Not scanned: ORD-1-2')).toBeTruthy();
    expect(posts).toEqual([]);
    await fireEvent.changeText(screen.getByLabelText('What is missing?'), 'One carton left with the sender');
    await fireEvent.press(screen.getByText('Loaded, with this note'));
    await waitFor(() => expect(posts).toEqual([['/trips/t1/transition', { to: 'LOADED', note: 'One carton left with the sender' }]]));
  });

  it('shows the codes the server says are missing when loading', async () => {
    const { api } = fakeApi([trip('AT_PICKUP')], async () => { throw new ApiError(422, 'PARCELS_MISSING', 'Parcels not loaded', { missing: ['ORD-1-3'] }); }, list(parcel(1, AT)));
    await show(api);
    await fireEvent.press(await screen.findByText('Goods loaded'));
    expect(await screen.findByText('Not scanned: ORD-1-3')).toBeTruthy();
  });

  it('needs a shortage note for a proof of delivery with parcels not scanned at the drop', async () => {
    let first = true;
    const { api, posts } = fakeApi([trip('UNLOADED'), trip('POD_SUBMITTED')], async (path) => {
      if (path.endsWith('/pod') && first) { first = false; throw new ApiError(422, 'PARCELS_MISSING', 'Parcels not dropped', { missing: ['ORD-1-2'] }); }
      return {};
    }, list(parcel(1, AT, AT), parcel(2, AT)));
    await show(api);
    await fireEvent.press(await screen.findByText('Proof of delivery'));
    await fireEvent.changeText(screen.getByLabelText("Receiver's name"), 'Ravi');
    await fireEvent.changeText(screen.getByLabelText("Receiver's code"), '482193');
    await fireEvent.press(screen.getByText('Submit'));
    expect(await screen.findByText(/Not scanned: ORD-1-2/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Submit'));
    expect(posts).toHaveLength(1);
    await fireEvent.changeText(screen.getByLabelText('Anything short or damaged?'), 'One box missing');
    await fireEvent.press(screen.getByText('Submit'));
    await waitFor(() => expect(posts[1]).toEqual(['/trips/t1/pod', { receiverName: 'Ravi', fileIds: [], otp: '482193', shortageNote: 'One box missing' }]));
  });
});

describe('a drop that cannot be made', () => {
  it('sends the reason picked, with no wait but a note for a wrong address', async () => {
    const { api, posts } = fakeApi([trip('AT_DROP'), trip('RETURNING')], async () => ({}));
    await show(api);
    expect(await screen.findByText('Wait at the address for the set time and call the receiver before you report this.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Wrong address'));
    expect(screen.queryByText('Wait at the address for the set time and call the receiver before you report this.')).toBeNull();
    await fireEvent.press(screen.getByText('Take the goods back'));
    expect(posts).toEqual([]);
    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'No such house number on the street');
    await fireEvent.press(screen.getByText('Take the goods back'));
    await waitFor(() => expect(posts).toEqual([['/trips/t1/delivery-failed', { action: 'RETURN', reason: 'WRONG_ADDRESS', note: 'No such house number on the street' }]]));
  });

  it('needs a note for something else', async () => {
    const { api, posts } = fakeApi([trip('AT_DROP')], async () => ({}));
    await show(api);
    await fireEvent.press(await screen.findByText('Something else'));
    await fireEvent.press(screen.getByText('Hold at the depot'));
    expect(posts).toEqual([]);
    await fireEvent.changeText(screen.getByLabelText('What happened?'), 'Road closed for a festival');
    await fireEvent.press(screen.getByText('Hold at the depot'));
    await waitFor(() => expect(posts).toEqual([['/trips/t1/delivery-failed', { action: 'HOLD', reason: 'OTHER', note: 'Road closed for a festival' }]]));
  });

  it('says how long to wait when the receiver is not there yet', async () => {
    const { api } = fakeApi([trip('AT_DROP')], async () => { throw new ApiError(409, 'WAIT_NOT_OVER', 'Wait 4 more minute(s)', { minutesLeft: 4 }); });
    await show(api);
    await fireEvent.press(await screen.findByText('Take the goods back'));
    expect(await screen.findByText('Wait 4 more minute(s) and call the receiver, then try again.')).toBeTruthy();
  });

  it("takes the goods' value and the receiver's fare at the drop, by UPI with the reference", async () => {
    const door = { cod: { codPaise: 799_00, collection: null }, fare: { paymentMode: 'CASH', toCollectPaise: 120_00, atDrop: true, collection: null } };
    const { api, posts } = fakeApi([trip('AT_DROP')], async () => ({}), NO_PARCELS, door);
    await show(api);
    expect(await screen.findByText('Money to take at the door')).toBeTruthy();
    await fireEvent.press(screen.getByText('UPI to the company'));
    // No reference yet: nothing can be recorded.
    await fireEvent.press(screen.getByText("Took the goods' value ₹799.00"));
    expect(posts).toEqual([]);
    await fireEvent.changeText(screen.getByLabelText("UPI reference from the payer's app"), '4123 5678 9012');
    await fireEvent.press(screen.getByText("Took the goods' value ₹799.00"));
    await waitFor(() => expect(posts).toEqual([['/trips/t1/cod', { amountPaise: 799_00, mode: 'UPI', reference: '412356789012' }]]));
    await fireEvent.press(screen.getByText('Cash'));
    await fireEvent.press(screen.getByText('Took the fare ₹120.00'));
    await waitFor(() => expect(posts[1]).toEqual(['/trips/t1/cash', { amountPaise: 120_00, mode: 'CASH' }]));
  });

  it('says before the drop what waits for it, and offers nothing to take yet', async () => {
    const door = { cod: { codPaise: 799_00, collection: null }, fare: { paymentMode: 'CREDIT', toCollectPaise: null, collection: null } };
    const { api } = fakeApi([trip('IN_TRANSIT')], async () => ({}), NO_PARCELS, door);
    await show(api);
    expect(await screen.findByText('Take ₹799.00 at the drop, with the goods.')).toBeTruthy();
    expect(screen.queryByText("Took the goods' value ₹799.00")).toBeNull();
  });

  it('gives the cash back when the receiver refuses the goods after paying', async () => {
    const door = { cod: { codPaise: 799_00, collection: { amountPaise: 799_00, mode: 'CASH', collectedAt: '2026-12-06T06:00:00Z' } }, fare: { paymentMode: 'CREDIT', toCollectPaise: null, collection: null } };
    const { api, posts } = fakeApi([trip('AT_DROP')], async () => ({}), NO_PARCELS, door);
    await show(api);
    await fireEvent.press(await screen.findByText('The receiver refused: gave the cash back'));
    await waitFor(() => expect(posts).toEqual([['/trips/t1/cod/refund', {}]]));
  });

  it('sends the same receipt again when a charge is tried twice, so the customer is charged once', async () => {
    const camera = ImagePicker.launchCameraAsync as jest.Mock;
    camera.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///receipt.jpg', fileName: 'receipt.jpg', mimeType: 'image/jpeg' }] });
    let tries = 0;
    // The first try reaches the server but its answer is lost; the second is told the receipt is already on a charge.
    const { api, posts } = fakeApi([trip('IN_TRANSIT')], async (path) => {
      if (!path.endsWith('/pass-through')) return {};
      if (tries++ === 0) throw new ApiError(0, 'NETWORK', 'Cannot reach the server');
      throw new ApiError(409, 'RECEIPT_USED', 'This receipt is already on a charge');
    });
    const upload = jest.fn(async () => ({ id: 'file-1', mime: 'image/jpeg' }));
    (api as unknown as { upload: typeof upload }).upload = upload;
    const charges = () => posts.filter(([path]) => path.endsWith('/pass-through')).map(([, body]) => body);
    try {
      await show(api);
      await fireEvent.changeText(await screen.findByLabelText('₹'), '40');
      await fireEvent.press(screen.getByText('Take a photo'));
      expect(await screen.findByText('Cannot reach the server')).toBeTruthy();
      await fireEvent.press(screen.getByText('Take a photo'));
      await waitFor(() => expect(charges()).toHaveLength(2));
      const charge = { kind: 'PARKING', amountPaise: 40_00, fileId: 'file-1' };
      expect(charges()).toEqual([charge, charge]);
      expect(upload).toHaveBeenCalledTimes(1);
      // Taken as saved: the amount is cleared and no error is left on the screen.
      await waitFor(() => expect(screen.getByLabelText('₹').props.value).toBe(''));
      expect(screen.queryByText('This receipt is already on a charge')).toBeNull();
    } finally {
      camera.mockResolvedValue({ canceled: true, assets: [] });
    }
  });
});
