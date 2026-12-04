import { OtpService } from './auth';

describe('OtpService', () => {
  const service = (otpDevEcho: boolean, demoMode: boolean) => {
    const prisma = {
      $transaction: async (ops: unknown[]) => ops,
      otpChallenge: { updateMany: () => ({}), create: () => ({}) },
    };
    const notifier = { send: jest.fn(async () => undefined) };
    return { otp: new OtpService(prisma as never, notifier as never, { otpDevEcho, demoMode } as never), notifier };
  };

  it('hands the code back only with OTP_DEV_ECHO, or to demo mode when DEMO_MODE is on', async () => {
    const issue = (s: OtpService, reveal?: boolean) => s.issue('9845012345', 'POD', 't1', 'DELIVERY_CODE', {}, undefined, { reveal });
    expect(await issue(service(false, false).otp)).toBeUndefined();
    expect(await issue(service(false, false).otp, true)).toBeUndefined();
    expect(await issue(service(false, true).otp)).toBeUndefined();
    expect(await issue(service(false, true).otp, true)).toMatch(/^\d{6}$/);
    expect(await issue(service(true, false).otp)).toMatch(/^\d{6}$/);
    // The receiver is sent the code either way.
    const { otp, notifier } = service(false, true);
    const code = await issue(otp, true);
    expect(notifier.send).toHaveBeenCalledWith('DELIVERY_CODE', '9845012345', { code }, expect.anything(), undefined);
  });
});
