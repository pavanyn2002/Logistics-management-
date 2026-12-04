import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { ApiClient } from './lib/api';
import { prefs, PUSH_TOKEN_KEY as TOKEN_KEY } from './services';

/**
 * Push to the driver app (task L12): the phone's Expo push token is registered with the install
 * (`POST /me/device-tokens`), which sends offers and trip changes through Expo to Firebase Cloud Messaging.
 */
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

/** Offers ring loudly on their own channel; the rest use the default one (the server picks the channel). */
async function channels() {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('offers', { name: 'Offers', importance: Notifications.AndroidImportance.MAX, sound: 'default', vibrationPattern: [0, 400, 200, 400] });
  await Notifications.setNotificationChannelAsync('default', { name: 'Trips and messages', importance: Notifications.AndroidImportance.DEFAULT });
}

/** Registers this phone for push; quietly does nothing on an emulator or when the driver says no. */
export async function registerForPush(api: ApiClient): Promise<string | null> {
  if (!Device.isDevice) return null;
  await channels();
  const asked = await Notifications.requestPermissionsAsync();
  if (!asked.granted) return null;
  const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ?? Constants.easConfig?.projectId;
  const { data: token } = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
  await api.post('/me/device-tokens', { token, platform: Platform.OS === 'ios' ? 'IOS' : 'ANDROID' });
  prefs.set(TOKEN_KEY, token);
  return token;
}

/** On sign-out the phone stops getting this driver's pushes. */
export async function unregisterPush(api: ApiClient): Promise<void> {
  const token = prefs.get(TOKEN_KEY);
  if (!token) return;
  prefs.set(TOKEN_KEY, null);
  await api.del('/me/device-tokens', { token }).catch(() => undefined);
}

type TapData = { url?: string | null; kind?: string };
/** Taps already acted on, so the one that opened the app is not opened again on the next sign-in. */
const handled = new Set<string>();

/**
 * A tapped notification carries the screen to open: `{url: "/driver/trips/<id>"}` for a trip, `{url: "/driver"}`
 * for the rest (offers are `{kind: "NEW_OFFER"}`). A tap that started
 * the app (it was closed) is read once at start; later taps come through the listener.
 */
export function onNotificationTap(handler: (data: TapData) => void): () => void {
  const take = (r: Notifications.NotificationResponse | null) => {
    if (!r || handled.has(r.notification.request.identifier)) return;
    handled.add(r.notification.request.identifier);
    handler((r.notification.request.content.data ?? {}) as TapData);
  };
  Notifications.getLastNotificationResponseAsync().then(take).catch(() => undefined);
  const sub = Notifications.addNotificationResponseReceivedListener(take);
  return () => sub.remove();
}

/** On a session that ended by itself the token cannot be removed from the server; the next sign-in takes it over. */
export function forgetPushToken(): void {
  prefs.set(TOKEN_KEY, null);
}
