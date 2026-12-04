import * as Localization from 'expo-localization';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { stopSharing } from './src/background';
import { Language, pickLanguage, translate } from './src/i18n/strings';
import type { User } from './src/lib/api';
import { tripIdFromUrl } from './src/lib/links';
import { bootUser, parseUser } from './src/lib/session';
import { forgetPushToken, onNotificationTap, registerForPush, unregisterPush } from './src/push';
import { GigRoutes } from './src/screens/GigRoutes';
import { HomeScreen } from './src/screens/HomeScreen';
import { DRIVING_ROLES, LoginScreen } from './src/screens/LoginScreen';
import { TripScreen } from './src/screens/TripScreen';
import { flushQueue } from './src/screens/queue';
import { actionQueue, api, API_URL_BAD, LANGUAGE_KEY, prefs, ready, USER_KEY } from './src/services';
import { AppProvider, useApp } from './src/state';

/** The driver app (PRD DSP-1 to DSP-5, TRP, GIG-2; task L12). */
export default function App() {
  const [boot, setBoot] = useState<{ lang: Language; user: User | null } | null>(null);
  useEffect(() => {
    (async () => {
      await ready();
      // No signal at start is not a sign-out: the driver carries on with the user kept on the phone.
      const user = await bootUser(() => api.restore(), prefs.get(USER_KEY));
      const lang = pickLanguage(user?.language ?? prefs.get(LANGUAGE_KEY), Localization.getLocales().map((l) => l.languageTag));
      const driving = user && DRIVING_ROLES.includes(user.role) ? user : null;
      if (driving) prefs.set(USER_KEY, JSON.stringify(driving));
      setBoot({ lang, user: driving });
    })();
  }, []);
  if (API_URL_BAD) {
    const lang = pickLanguage(null, Localization.getLocales().map((l) => l.languageTag));
    return <View style={{ flex: 1, justifyContent: 'center', padding: 24 }}><Text style={{ fontSize: 18 }}>{translate(lang, 'config.badUrl')}</Text></View>;
  }
  if (!boot) return <View style={{ flex: 1, justifyContent: 'center' }}><ActivityIndicator size="large" /></View>;
  return (
    <AppProvider initialLang={boot.lang} initialUser={boot.user}>
      <StatusBar style="dark" />
      <Root />
    </AppProvider>
  );
}

function Root() {
  const { user, setUser, route, go, reset, lang } = useApp();

  useEffect(() => prefs.set(LANGUAGE_KEY, lang), [lang]);
  useEffect(() => {
    // The session ended by itself (signed out elsewhere, or a deactivation): stop sharing the position and start
    // again from the sign-in. The queue stays for the same driver signing back in.
    api.onSessionExpired(() => {
      stopSharing().catch(() => undefined);
      forgetPushToken();
      reset();
      setUser(null);
    });
    return () => api.onSessionExpired(null);
  }, [setUser, reset]);
  useEffect(() => {
    if (!user) return;
    registerForPush(api).catch(() => undefined);
    return onNotificationTap((data) => {
      const tripId = tripIdFromUrl(data.url);
      if (tripId) go({ name: 'trip', tripId });
    });
  }, [user, go]);

  async function handleSignOut() {
    // Steps still waiting are sent before the session goes; the home screen has warned about any that cannot be.
    await flushQueue(api, (k) => k).catch(() => null);
    await stopSharing().catch(() => undefined);
    await api.post('/presence/offline').catch(() => undefined);
    await unregisterPush(api);
    actionQueue().clear();
    prefs.set(USER_KEY, null);
    await api.logout();
    reset();
    setUser(null);
  }

  async function handleSignedIn(u: User) {
    // Steps another driver left on this phone are not this driver's to send.
    const before = parseUser(prefs.get(USER_KEY));
    if (before && before.id !== u.id) actionQueue().clear();
    prefs.set(USER_KEY, JSON.stringify(u));
    setUser(u);
    // The app's language becomes the driver's, for messages and pushes too (task L20).
    await api.put('/auth/me/language', { language: lang }).catch(() => undefined);
  }

  if (!user) return <LoginScreen api={api} onSignedIn={handleSignedIn} />;
  if (route.name === 'trip') return <TripScreen api={api} tripId={route.tripId} />;
  if (route.name === 'payouts' || route.name === 'help' || route.name === 'terms') return <GigRoutes api={api} route={route.name} />;
  return <HomeScreen api={api} onSignOut={handleSignOut} />;
}
