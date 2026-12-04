import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ApiClient, User } from '../lib/api';
import { AppProvider } from '../state';
import { LoginScreen } from './LoginScreen';

function fakeApi(user: Partial<User>) {
  const calls: string[] = [];
  const api = {
    requestOtp: jest.fn(async (phone: string, lang?: string) => { calls.push(`otp ${phone} ${lang}`); return { sent: true, devCode: '654321' }; }),
    verifyOtp: jest.fn(async () => ({ id: 'u1', name: 'Ravi', phone: '9000000001', partyId: 'p1', role: 'SUPPLIER', ...user }) as User),
    logout: jest.fn(async () => undefined),
  } as unknown as ApiClient;
  return { api, calls };
}

const renderLogin = async (api: ApiClient, onSignedIn = jest.fn()) => {
  await render(<AppProvider initialLang="en" initialUser={null}><LoginScreen api={api} onSignedIn={onSignedIn} /></AppProvider>);
  return onSignedIn;
};

describe('login screen', () => {
  it('sends the code in the chosen language and signs a driver in', async () => {
    const { api, calls } = fakeApi({});
    const onSignedIn = await renderLogin(api);
    await fireEvent.press(screen.getByText('ಕನ್ನಡ'));
    await fireEvent.changeText(screen.getByLabelText('ಮೊಬೈಲ್ ಸಂಖ್ಯೆ'), '90000 00001');
    await fireEvent.press(screen.getByText('ಕೋಡ್ ಕಳುಹಿಸಿ'));
    await waitFor(() => expect(calls).toEqual(['otp 9000000001 kn']));
    expect(await screen.findByText('Code (test install): 654321')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('ಆರು ಅಂಕಿಯ ಕೋಡ್'), '654321');
    await fireEvent.press(screen.getByText('ಸೈನ್ ಇನ್'));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(expect.objectContaining({ role: 'SUPPLIER' })));
  });

  it('turns away a staff or customer login', async () => {
    const { api } = fakeApi({ role: 'CUSTOMER' });
    const onSignedIn = await renderLogin(api);
    await fireEvent.changeText(screen.getByLabelText('Mobile number'), '9000000001');
    await fireEvent.press(screen.getByText('Send code'));
    await fireEvent.changeText(await screen.findByLabelText('Six-digit code'), '123456');
    await fireEvent.press(screen.getByText('Sign in'));
    expect(await screen.findByText('This app is for drivers. Use the website for other logins.')).toBeTruthy();
    expect(api.logout).toHaveBeenCalled();
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('waits for a full phone number before sending', async () => {
    const { api } = fakeApi({});
    await renderLogin(api);
    await fireEvent.changeText(screen.getByLabelText('Mobile number'), '90000');
    await fireEvent.press(screen.getByText('Send code'));
    expect(api.requestOtp).not.toHaveBeenCalled();
  });
});
