/**
 * useNextTask.ts — poll the cue-task-feed (feed.ts), apply Cue-side check-offs
 * (completions.ts), and expose the current card.
 *
 * Polls every POLL_MS while `enabled` (Tasks tab focused) and on refresh().
 * Each poll carries the last ETag, so "nothing new" is a 304 that keeps the
 * current doc — cheap enough to poll every 20s, so a Mac-side sync shows up
 * within seconds. After each poll the outbox is flushed (POST /done for
 * entries past their undo window) and pruned against the feed.
 *
 * OmniFocus → Cue needs nothing here: a task completed in OmniFocus (phone or
 * Mac) drops out of the next export, and the next poll drops it from the card.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchFeed, loadToken, postDone } from './feed';
import { cardFromRead, formatNextTask, withoutIds, type NextTaskCard } from './tasks';
import {
  UNDO_MS, due, hiddenIds, loadOutbox, mark, markSent, prune, saveOutbox, undo,
  type Outbox,
} from './completions';

export const POLL_MS = 20_000;

export interface UseNextTask {
  /** Card with Cue-side check-offs already removed from doc/lines. */
  card: NextTaskCard | null; // null until the first fetch resolves
  checkedAt: Date; // when the last poll finished (also the card's clock)
  refreshing: boolean;
  refresh: () => void;
  outbox: Outbox;
  markDone: (id: string, title: string) => void;
  undoDone: (id: string) => void;
}

export function useNextTask(enabled: boolean, note?: (msg: string) => void): UseNextTask {
  const [raw, setRaw] = useState<NextTaskCard | null>(null); // feed as fetched
  const [checkedAt, setCheckedAt] = useState(() => new Date());
  const [refreshing, setRefreshing] = useState(false);
  const [outbox, setOutbox] = useState<Outbox>([]);
  const rawRef = useRef<NextTaskCard | null>(null);
  const boxRef = useRef<Outbox>([]);
  const boxLoaded = useRef(false);
  const lastSig = useRef<string | null>(null);
  const noteRef = useRef(note);
  noteRef.current = note;

  const commitBox = useCallback((box: Outbox) => {
    boxRef.current = box;
    setOutbox(box);
    void saveOutbox(box);
  }, []);

  const poll = useCallback(async (why: string) => {
    setRefreshing(true);
    if (!boxLoaded.current) {
      boxRef.current = await loadOutbox();
      boxLoaded.current = true;
      setOutbox(boxRef.current);
    }
    const token = await loadToken();
    const prev = rawRef.current;
    const res = await fetchFeed(token, prev?.ok ? prev.etag : null);
    const t = new Date();
    let next: NextTaskCard;
    if (res.status === 'unchanged' && prev) next = prev;
    else if (res.status === 'unchanged') next = cardFromRead({ status: 'error', error: 'Unexpected 304' }, t);
    else next = cardFromRead(res, t);

    // Flush check-offs past their undo window; unsent ones retry next poll.
    let box = boxRef.current;
    const ready = due(box, t.getTime());
    if (token && ready.length) {
      const sent: string[] = [];
      for (const e of ready) if (await postDone(token, e.id, e.title)) sent.push(e.id);
      box = markSent(box, sent);
      noteRef.current?.(`[tasks] done → feed: sent ${sent.length}/${ready.length}`);
    }
    box = prune(box, next.ok ? new Set(next.doc.tasks.map((x) => x.id)) : null, t.getTime());
    if (box !== boxRef.current) commitBox(box);

    const sig = next.ok ? `ok n=${next.doc.tasks.length} gen=${next.doc.generatedAt}` : next.reason;
    if (sig !== lastSig.current) {
      noteRef.current?.(`[tasks] ${why}: ${sig}`);
      lastSig.current = sig;
    }
    rawRef.current = next;
    setCheckedAt(t);
    setRaw(next);
    setRefreshing(false);
  }, [commitBox]);

  useEffect(() => {
    if (!enabled) return;
    void poll('focus');
    const timer = setInterval(() => { void poll('poll'); }, POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, poll]);

  const markDone = useCallback((id: string, title: string) => {
    commitBox(mark(boxRef.current, id, title, Date.now()));
    // Send as soon as the undo window closes rather than at the next 20s tick.
    setTimeout(() => { void poll('done'); }, UNDO_MS + 250);
  }, [commitBox, poll]);

  const undoDone = useCallback((id: string) => {
    const box = undo(boxRef.current, id);
    if (box) commitBox(box);
  }, [commitBox]);

  // Apply check-offs to what the screen and lens see.
  let card = raw;
  if (raw?.ok && outbox.length) {
    const doc = withoutIds(raw.doc, hiddenIds(outbox));
    card = { ...raw, doc, lines: formatNextTask(doc, checkedAt, raw.rejected) };
  }

  const refresh = useCallback(() => { void poll('manual'); }, [poll]);
  return { card, checkedAt, refreshing, refresh, outbox, markDone, undoDone };
}
