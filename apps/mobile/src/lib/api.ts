import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { create } from 'zustand';

const web = Platform.OS === 'web';
const TOKEN = 'ff_refresh';

/** While developing, the server runs on the same computer that Expo Go is connected to. */
function serverAddress() {
  if (process.env.EXPO_PUBLIC_API_URL) return process.env.EXPO_PUBLIC_API_URL;
  if (web && !__DEV__) return window.location.origin; // online, one address serves both the app and its data
  const host = web ? window.location.hostname : Constants.expoConfig?.hostUri?.split(':')[0];
  return `http://${host ?? 'localhost'}:3000`;
}
const base = `${serverAddress()}/api/v1`;
export const newKey = () => Crypto.randomUUID();

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
type Tokens = { accessToken: string; refreshToken?: string };
type Session = { status: 'loading' | 'out' | 'in'; accessToken?: string };
export const useSession = create<Session>(() => ({ status: 'loading' }));

async function send(path: string, init: RequestInit) {
  try {
    return await fetch(base + path, { ...init, credentials: web ? 'include' : 'omit' });
  } catch {
    throw new ApiError('Cannot reach the FamilyFlow server. Check that it is running and that your phone is on the same Wi-Fi.', 0);
  }
}
async function read<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: { message?: string } | null = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) throw new ApiError(data?.message ?? 'Something went wrong. Please try again.', res.status);
  return data as T;
}
const json = { 'content-type': 'application/json', ...(web && { 'x-client': 'web' }) };

async function keep(tokens: Tokens) {
  if (!web && tokens.refreshToken) await SecureStore.setItemAsync(TOKEN, tokens.refreshToken);
  useSession.setState({ status: 'in', accessToken: tokens.accessToken });
}
async function forget() {
  if (!web) await SecureStore.deleteItemAsync(TOKEN);
  useSession.setState({ status: 'out', accessToken: undefined });
}

let refreshing: Promise<boolean> | null = null;
/** Only one refresh runs at a time, because each refresh token works once. */
export function refresh() {
  refreshing ??= (async () => {
    const refreshToken = web ? undefined : ((await SecureStore.getItemAsync(TOKEN)) ?? undefined);
    if (!web && !refreshToken) { await forget(); return false; }
    const res = await send('/auth/refresh', { method: 'POST', headers: json, body: JSON.stringify({ refreshToken }) });
    if (res.status === 401) { await forget(); return false; }
    await keep(await read<Tokens>(res));
    return true;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

export async function api<T>(path: string, options: { method?: string; body?: unknown; key?: string } = {}): Promise<T> {
  const go = () => send(path, {
    method: options.method ?? 'GET',
    headers: { ...json, authorization: `Bearer ${useSession.getState().accessToken}`, ...(options.key && { 'idempotency-key': options.key }) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  let res = await go();
  if (res.status === 401 && (await refresh())) res = await go();
  return read<T>(res);
}
export const signIn = async (body: { email: string; password: string }) => keep(await read<Tokens>(await send('/auth/login', { method: 'POST', headers: json, body: JSON.stringify(body) })));
export const signUp = async (body: { fullName: string; email: string; password: string }) => keep(await read<Tokens>(await send('/auth/register', { method: 'POST', headers: json, body: JSON.stringify(body) })));
export async function signOut() {
  const refreshToken = web ? undefined : ((await SecureStore.getItemAsync(TOKEN)) ?? undefined);
  await send('/auth/logout', { method: 'POST', headers: json, body: JSON.stringify({ refreshToken }) }).catch(() => undefined);
  await forget();
}
