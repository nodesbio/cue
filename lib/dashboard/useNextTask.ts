/**
 * useNextTask.ts — poll the cue-task-feed (feed.ts) and expose the current card.
 *
 * Polls every POLL_MS while `enabled` (Tasks tab focused) and on refresh().
 * Each poll carries the last ETag, so "nothing new" is a 304 that keeps the
 * current card — cheap enough to poll every 20s, so a Mac-side
 * `mp hubspot sync` shows up within seconds without a push channel.
 * `checkedAt` updates on every poll so the phone shows a check happened even
 * when the file hasn't changed.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchFeed, loadToken } from './feed';
import { cardFromRead, type NextTaskCard } from './tasks';

export const POLL_MS = 20_000;

export interface UseNextTask {
  card: NextTaskCard | null; // null until the first fetch resolves
  checkedAt: Date; // when the last poll finished (also the card's clock)
  refreshing: boolean;
  refresh: () => void;
}

export function useNextTask(enabled: boolean, note?: (msg: string) => void): UseNextTask {
  const [card, setCard] = useState<NextTaskCard | null>(null);
  const [checkedAt, setCheckedAt] = useState(() => new Date());
  const [refreshing, setRefreshing] = useState(false);
  const cardRef = useRef<NextTaskCard | null>(null);
  const lastSig = useRef<string | null>(null);
  const noteRef = useRef(note);
  noteRef.current = note;

  const poll = useCallback(async (why: string) => {
    setRefreshing(true);
    const prev = cardRef.current;
    const etag = prev?.ok ? prev.etag : null;
    const res = await fetchFeed(await loadToken(), etag);
    const t = new Date();
    let next: NextTaskCard;
    if (res.status === 'unchanged' && prev) {
      next = prev;
    } else if (res.status === 'unchanged') {
      // 304 without a card can't happen (no ETag sent) — refetch next tick.
      next = cardFromRead({ status: 'error', error: 'Unexpected 304' }, t);
    } else {
      next = cardFromRead(res, t);
    }
    // Log transitions (new upload or new problem), not every poll.
    const sig = next.ok ? `ok n=${next.doc.tasks.length} gen=${next.doc.generatedAt}` : next.reason;
    if (sig !== lastSig.current) {
      noteRef.current?.(`[tasks] ${why}: ${sig}`);
      lastSig.current = sig;
    }
    cardRef.current = next;
    setCheckedAt(t);
    setCard(next);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void poll('focus');
    const timer = setInterval(() => { void poll('poll'); }, POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, poll]);

  const refresh = useCallback(() => { void poll('manual'); }, [poll]);
  return { card, checkedAt, refreshing, refresh };
}
