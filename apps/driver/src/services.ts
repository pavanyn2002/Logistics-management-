import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { ActionQueue } from './lib/actionQueue';
import { createApiClient, REFRESH_TOKEN_KEY } from './lib/api';
import { apiUrlProblem } from './lib/config';
import { HydratedStorage, StorageLike } from './lib/storage';

/**
 * The app's single API client, offline queue and stores. The background location task runs without the screens, so
 * everything it needs is here and `ready()` must be awaited before use.
 */
const extra = (Constants.expoConfig?.extra ?? {}) as { apiUrl?: string };
/** The install's API, set per client build in app.json `extra.apiUrl` (or EXPO_PUBLIC_API_URL for development). */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || extra.apiUrl || 'http://10.0.2.2:3000/api/v1').replace(/\/$/, '');
/** A release build with the placeholder host or a plain http address refuses to start. */
export const API_URL_BAD = apiUrlProblem(API_URL, __DEV__);

export const LANGUAGE_KEY = 'lms.driver.language';
export const VEHICLE_KEY = 'lms.driver.vehicle';
export const QUEUE_KEY = 'lms.driver.queue';
/** The signed-in user, so the app opens with no signal (the session is renewed when it is back). */
export const USER_KEY = 'lms.driver.user';
/** The server's ping interval, to restart location sharing the phone stopped on its own. */
export const PING_KEY = 'lms.driver.pingInterval';
export const PUSH_TOKEN_KEY = 'lms.driver.pushToken';

/** The refresh token in the phone's keystore; nothing else is secret. */
const secure = new HydratedStorage({
  get: (k) => SecureStore.getItemAsync(k),
  set: (k, v) => SecureStore.setItemAsync(k, v),
  remove: (k) => SecureStore.deleteItemAsync(k),
});
const plain = new HydratedStorage({
  get: (k) => AsyncStorage.getItem(k),
  set: (k, v) => AsyncStorage.setItem(k, v),
  remove: (k) => AsyncStorage.removeItem(k),
});

/** Routes each key to its store. */
const storage: StorageLike = {
  getItem: (k) => (k === REFRESH_TOKEN_KEY ? secure : plain).getItem(k),
  setItem: (k, v) => (k === REFRESH_TOKEN_KEY ? secure : plain).setItem(k, v),
  removeItem: (k) => (k === REFRESH_TOKEN_KEY ? secure : plain).removeItem(k),
};

export const api = createApiClient({ fetch: (input, init) => globalThis.fetch(input, init), storage, baseUrl: API_URL, persist: () => secure.flushed() });

let queue: ActionQueue | null = null;
let hydrated: Promise<void> | null = null;

/** Loads the stores once; the queue is built after, from what the phone kept. */
export function ready(): Promise<void> {
  if (!hydrated) {
    hydrated = Promise.all([secure.hydrate([REFRESH_TOKEN_KEY]), plain.hydrate([LANGUAGE_KEY, VEHICLE_KEY, QUEUE_KEY, USER_KEY, PING_KEY, PUSH_TOKEN_KEY])]).then(() => {
      queue = new ActionQueue(storage, QUEUE_KEY);
    });
  }
  return hydrated;
}

export function actionQueue(): ActionQueue {
  if (!queue) throw new Error('services not ready');
  return queue;
}

export const prefs = {
  get: (k: string) => storage.getItem(k),
  set: (k: string, v: string | null) => (v === null ? storage.removeItem(k) : storage.setItem(k, v)),
};
