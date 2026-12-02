/**
 * completions.ts — Cue → OmniFocus: an outbox of tasks checked off in Cue.
 *
 * Flow: tap Done → entry queued here (task hidden at once) → after UNDO_MS
 * the next poll POSTs it to the feed's /done → mp reads cue-completions.json
 * on its next sync, completes the task in OmniFocus (→ HubSpot), re-exports,
 * and the task leaves cue-tasks.json → we drop the entry.
 *
 * Why an outbox and not a one-shot POST: the phone may be offline, and the
 * feed Lambda's concurrency cap answers excess requests with 429 (measured
 * 2026-12-02). Unsent entries retry on every poll until a 200.
 *
 * Why keep hiding after a successful POST: until mp runs, the feed still lists
 * the task; without this it would pop back onto the lens. Entries expire after
 * TTL_MS (matching the Lambda's 7-day prune) so a task mp couldn't complete
 * eventually reappears instead of vanishing forever.
 *
 * Pure state transitions + a thin AsyncStorage wrapper. Tested in
 * completions.test.ts.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

export const UNDO_MS = 5_000;
export const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STORE_KEY = 'cue_task_outbox_v1';

export interface OutboxEntry {
  id: string; // OmniFocus task id
  title: string;
  markedAt: number; // epoch ms
  sent: boolean; // POST /done returned 200
}

export type Outbox = OutboxEntry[];

/** Queue a completion. Re-marking an id resets it (fresh undo window). */
export function mark(box: Outbox, id: string, title: string, now: number): Outbox {
  return [...box.filter((e) => e.id !== id), { id, title, markedAt: now, sent: false }];
}

/** Undo is only possible before the POST went out. Returns null if too late. */
export function undo(box: Outbox, id: string): Outbox | null {
  const e = box.find((x) => x.id === id);
  if (!e || e.sent) return null;
  return box.filter((x) => x.id !== id);
}

/** Entries ready to POST: unsent and past the undo window. */
export function due(box: Outbox, now: number): OutboxEntry[] {
  return box.filter((e) => !e.sent && now - e.markedAt >= UNDO_MS);
}

export function markSent(box: Outbox, ids: string[]): Outbox {
  const set = new Set(ids);
  return box.map((e) => (set.has(e.id) ? { ...e, sent: true } : e));
}

/**
 * Drop entries that are finished: sent AND gone from the feed (mp completed
 * them), or older than TTL. Unsent entries are kept even if the task left the
 * feed — it may have been completed in OmniFocus too, but posting is harmless
 * (mp skips already-complete tasks) and dropping it would lose intent.
 */
export function prune(box: Outbox, feedIds: Set<string> | null, now: number): Outbox {
  return box.filter((e) => {
    if (now - e.markedAt > TTL_MS) return false;
    if (e.sent && feedIds && !feedIds.has(e.id)) return false;
    return true;
  });
}

/** Ids to hide from the card/list. */
export function hiddenIds(box: Outbox): Set<string> {
  return new Set(box.map((e) => e.id));
}

export async function loadOutbox(): Promise<Outbox> {
  const raw = await AsyncStorage.getItem(STORE_KEY);
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    // A corrupt outbox only loses pending check-offs (tasks reappear, nothing
    // is falsely completed) — safe to reset, unlike the deck registry.
    return [];
  }
}

export async function saveOutbox(box: Outbox): Promise<void> {
  await AsyncStorage.setItem(STORE_KEY, JSON.stringify(box));
}
