/**
 * feed.ts — fetch cue-tasks.json from the cue-task-feed Lambda (infra/task-feed).
 *
 * Transport history: v1 read Cue's iCloud ubiquity container, but macOS
 * refused every upload into an iOS-only app's container (NSCocoaErrorDomain
 * 4355, 2026-12-02), so the phone never saw a file. mp-cli now uploads to a
 * private S3 bucket and Cue polls a token-checked Function URL.
 *
 * Each poll sends If-None-Match; a 304 costs ~nothing, so polling while the
 * Tasks tab is focused can be frequent. Every outcome is a status (never a
 * throw) so the card can say *why* there is nothing to show.
 */

import * as SecureStore from 'expo-secure-store';

export const FEED_URL = 'https://ynvs3lyhhp2flb7qsaqhgv2h540wkmap.lambda-url.us-east-2.on.aws/';
const TOKEN_KEY = 'cue_task_feed_token';

export type FeedResult =
  | { status: 'ok'; text: string; etag: string | null; uploadedAt: string | null }
  | { status: 'unchanged' } // 304 — keep the card we have
  | { status: 'no-token' } // never configured on this phone
  | { status: 'unauthorized' } // token wrong / rotated
  | { status: 'missing' } // nothing uploaded from the Mac yet
  | { status: 'error'; error: string }; // network / server

type FetchLike = (url: string, init: { headers: Record<string, string> }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

/** One poll. Pure apart from `fetchFn` so it can be tested without a network. */
export async function fetchFeed(
  token: string | null,
  etag: string | null,
  fetchFn: FetchLike = fetch as unknown as FetchLike,
): Promise<FeedResult> {
  if (!token) return { status: 'no-token' };
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (etag) headers['If-None-Match'] = etag;
  let res;
  try {
    res = await fetchFn(FEED_URL, { headers });
  } catch (e) {
    return { status: 'error', error: `Network: ${(e as Error).message}` };
  }
  switch (res.status) {
    case 200:
      return {
        status: 'ok',
        text: await res.text(),
        etag: res.headers.get('etag'),
        uploadedAt: res.headers.get('x-uploaded-at'),
      };
    case 304:
      return { status: 'unchanged' };
    case 401:
      return { status: 'unauthorized' };
    case 404:
      return { status: 'missing' };
    default:
      return { status: 'error', error: `Feed HTTP ${res.status}` };
  }
}

type PostLike = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) => Promise<{
  status: number;
}>;

/** POST /done for one task. True only on 200; callers retry otherwise (429, offline…). */
export async function postDone(
  token: string,
  id: string,
  title: string,
  fetchFn: PostLike = fetch as unknown as PostLike,
): Promise<boolean> {
  try {
    const res = await fetchFn(`${FEED_URL}done`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, title }),
    });
    return res.status === 200;
  } catch {
    return false;
  }
}

export async function loadToken(): Promise<string | null> {
  return SecureStore.getItemAsync(TOKEN_KEY);
}

export async function saveToken(token: string): Promise<void> {
  const t = token.trim();
  if (t) await SecureStore.setItemAsync(TOKEN_KEY, t);
  else await SecureStore.deleteItemAsync(TOKEN_KEY);
}
