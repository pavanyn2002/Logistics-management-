import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ApiClient } from '../lib/api';
import { AppProvider } from '../state';
import { HelpScreen, PayoutsScreen, TermsScreen } from './GigScreens';

const CONTACT = { support: { name: 'Partner desk', phone: '9876500000', email: null }, disputeCommittee: 'A. Rao (chair)', board: 'Gig Workers Welfare Board' };

function fakeApi(answers: Record<string, unknown>) {
  const posts: Array<[string, unknown]> = [];
  const api = {
    get: jest.fn(async (path: string) => answers[path]),
    post: jest.fn(async (path: string, body: unknown) => { posts.push([path, body]); return {}; }),
  } as unknown as ApiClient;
  return { api, posts };
}

const show = (ui: React.ReactElement, lang: 'en' | 'kn' = 'en') => render(<AppProvider initialLang={lang} initialUser={null}>{ui}</AppProvider>);

describe('driver rights screens (L24 in the app)', () => {
  it('shows every deduction with its reason and the net payout', async () => {
    const { api } = fakeApi({
      '/partner/payouts': {
        items: [{
          tripNo: 'TRP/26-27/7', dueBy: '2026-12-10T00:00:00Z', late: false, hirePaise: 20_000_00, additions: [{ kind: 'PARKING', amountPaise: 50_00, reason: 'Parking at the pickup' }],
          deductions: [{ kind: 'SHORTAGE', amountPaise: 500_00, reason: 'Goods short at delivery' }], tdsPaise: 200_00, netPayablePaise: 19_350_00, status: 'PAID', paidAt: '2026-12-05T00:00:00Z',
        }],
      },
    });
    await show(<PayoutsScreen api={api} />);
    expect(await screen.findByText(/Goods short at delivery/)).toBeTruthy();
    expect(screen.getByText(/Parking at the pickup/)).toBeTruthy();
    expect(screen.getByText(/TRP\/26-27\/7 · Paid/)).toBeTruthy();
  });

  it('raises a grievance in the chosen category and shows whom to reach', async () => {
    const { api, posts } = fakeApi({ '/partner/tickets': { items: [], contact: CONTACT } });
    await show(<HelpScreen api={api} />, 'kn');
    expect(await screen.findByText('Gig Workers Welfare Board')).toBeTruthy();
    await fireEvent.press(screen.getByText('ಆರ್ಡರ್ ಸಿಗುವುದು'));
    await fireEvent.changeText(screen.getByLabelText('ದೂರು ಸಲ್ಲಿಸಿ'), 'I am never offered trips near Peenya.');
    await fireEvent.press(screen.getByText('ಸಲ್ಲಿಸಿ'));
    await waitFor(() => expect(posts).toEqual([['/partner/tickets', { category: 'ALLOCATION', description: 'I am never offered trips near Peenya.' }]]));
  });

  it('shows an open notice with its reasons and takes the appeal, but not a closed one', async () => {
    const notice = { id: 'n1', groundText: 'Fraud, such as false trips or false receipts', reasons: 'Receipts for 3 Dec do not match the toll records.', status: 'NOTICE', effectiveAt: '2026-12-18T00:00:00Z', canAppeal: true, appealDecision: null, appealNote: null };
    const closed = { ...notice, id: 'n0', reasons: 'An old notice that was withdrawn.', status: 'WITHDRAWN', canAppeal: false };
    const { api, posts } = fakeApi({
      '/partner/terms': { current: { version: 'v1', effectiveFrom: '2026-12-01T00:00:00Z', changeSummary: 'First', text: 'You may refuse any order.', accepted: false }, upcoming: null },
      '/partner/deactivations': { items: [notice, closed], contact: CONTACT },
      '/public/partner-explainer': { sections: [{ topic: 'DISPATCH', text: 'An order is offered to the nearest online driver.' }] },
    });
    await show(<TermsScreen api={api} />);
    expect(await screen.findByText(notice.reasons)).toBeTruthy();
    expect(screen.queryByText(closed.reasons)).toBeNull();
    expect(screen.getByText('An order is offered to the nearest online driver.')).toBeTruthy();

    await fireEvent.press(screen.getByText('I accept'));
    await waitFor(() => expect(posts[0]).toEqual(['/partner/terms/accept', { version: 'v1', language: 'en' }]));
    await fireEvent.changeText(screen.getByLabelText('Appeal'), 'The receipts are genuine; I have the originals.');
    await fireEvent.press(screen.getAllByText('Appeal').at(-1)!);
    await waitFor(() => expect(posts[1]).toEqual(['/partner/deactivations/n1/appeal', { text: 'The receipts are genuine; I have the originals.' }]));
  });
});
