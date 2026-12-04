import { ApiError, User } from './api';
import { bootUser, parseUser } from './session';

const ravi = { id: 'u1', role: 'DRIVER', name: 'Ravi', phone: '9000000001', partyId: 'p1' } as User;

describe('start-up session', () => {
  it('keeps the driver signed in with no signal, from the user kept on the phone', async () => {
    const offline = async () => { throw new ApiError(0, 'NETWORK', 'offline'); };
    expect(await bootUser(offline, JSON.stringify(ravi))).toEqual(ravi);
    expect(await bootUser(async () => { throw new ApiError(502, 'HTTP_502', 'down'); }, JSON.stringify(ravi))).toEqual(ravi);
    expect(await bootUser(offline, null)).toBeNull();
  });

  it('signs out only when the server says the session is over', async () => {
    expect(await bootUser(async () => null, JSON.stringify(ravi))).toBeNull();
    expect(await bootUser(async () => ({ ...ravi, name: 'Ravi K' }), null)).toMatchObject({ name: 'Ravi K' });
  });

  it('ignores a damaged copy', () => {
    expect(parseUser('{nope')).toBeNull();
    expect(parseUser(JSON.stringify({ id: 'u1' }))).toBeNull();
    expect(parseUser('')).toBeNull();
  });
});
