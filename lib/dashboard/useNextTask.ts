/**
 * useNextTask.ts — poll cue-tasks.json from Cue's iCloud container (SPEC §5.2:
 * Next Task refreshes every 60s) and expose the current card.
 *
 * Polls only while `enabled` (the Tasks tab is focused or the card is on the
 * lens) — no background iCloud traffic otherwise. Each tick also re-renders the
 * clock in the status line, so the frame never shows a stale time.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { readICloudDocument } from '@/modules/cue-icloud';
import { TASKS_FILE, cardFromRead, type NextTaskCard } from './tasks';

export const POLL_MS = 60_000;

export interface UseNextTask {
  card: NextTaskCard | null; // null until the first read resolves
  now: Date; // clock the card was formatted against
  refresh: () => void;
}

export function useNextTask(enabled: boolean, note?: (msg: string) => void): UseNextTask {
  const [card, setCard] = useState<NextTaskCard | null>(null);
  const [now, setNow] = useState(() => new Date());
  const lastReason = useRef<string | null>(null);
  const noteRef = useRef(note);
  noteRef.current = note;

  const refresh = useCallback(async () => {
    const t = new Date();
    let next: NextTaskCard;
    try {
      next = cardFromRead(await readICloudDocument(TASKS_FILE), t);
    } catch (e) {
      next = cardFromRead({ status: 'error', error: String(e) }, t);
    }
    // Log transitions, not every poll — surfaces sync problems in field logs.
    const reason = next.ok ? null : next.reason;
    if (reason !== lastReason.current) {
      noteRef.current?.(`[tasks] ${reason ?? `ok ${next.ok ? next.doc.tasks.length : 0} tasks`}`);
      lastReason.current = reason;
    }
    setNow(t);
    setCard(next);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const timer = setInterval(() => { void refresh(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, refresh]);

  return { card, now, refresh: () => { void refresh(); } };
}
