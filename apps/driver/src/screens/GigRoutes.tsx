import type { ApiClient } from '../lib/api';
import { HelpScreen, PayoutsScreen, TermsScreen } from './GigScreens';

export function GigRoutes({ api, route }: { api: ApiClient; route: 'payouts' | 'help' | 'terms' }) {
  if (route === 'payouts') return <PayoutsScreen api={api} />;
  if (route === 'help') return <HelpScreen api={api} />;
  return <TermsScreen api={api} />;
}
