/**
 * useNextTask.ts — read cue-tasks.json from Cue's iCloud container and expose
 * the current card.
 *
 * Three triggers, all only while `enabled` (Tasks tab focused):
 *   - watch: a native NSMetadataQuery makes iOS pull a newer file from iCloud
 *     and fires onChange → re-read. This is what makes a Mac-side
 *     `mp hubspot sync` show up on its own (field report 2026-12-02: polling
 *     alone kept re-reading the stale local copy, so "Refresh" looked dead).
 *   - poll every 60s (SPEC §5.2) — backstop, and keeps the status-line clock
 *     current.
 *   - refresh(): manual. `checkedAt` updates on every read so the phone shows
 *     that a check happened even when the file hasn't changed.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { readICloudDocument, watchICloudDocument } from '@/modules/cue-icloud';
import { TASKS_FILE, cardFromRead, type NextTaskCard } from './tasks';

export const POLL_MS = 60_000;

export interface UseNextTask {
  card: NextTaskCard | null; // null until the first read resolves
  checkedAt: Date; // when the last read finished (also the card's clock)
  refreshing: boolean;
  refresh: () => void;
}

export function useNextTask(enabled: boolean, note?: (msg: string) => void): UseNextTask {
  const [card, setCard] = useState<NextTaskCard | null>(null);
  const [checkedAt, setCheckedAt] = useState(() => new Date());
  const [refreshing, setRefreshing] = useState(false);
  const lastSig = useRef<string | null>(null);
  const noteRef = useRef(note);
  noteRef.current = note;

  const read = useCallback(async (why: string) => {
    setRefreshing(true);
    const t = new Date();
    let next: NextTaskCard;
    try {
      next = cardFromRead(await readICloudDocument(TASKS_FILE), t);
    } catch (e) {
      next = cardFromRead({ status: 'error', error: String(e) }, t);
    }
    // Log transitions (new file version or new problem), not every poll —
    // enough to tell "Mac didn't write" from "phone didn't pull" in field logs.
    const sig = next.ok
      ? `ok n=${next.doc.tasks.length} gen=${next.doc.generatedAt} current=${next.current}`
      : next.reason;
    if (sig !== lastSig.current) {
      noteRef.current?.(`[tasks] ${why}: ${sig}`);
      lastSig.current = sig;
    }
    setCheckedAt(t);
    setCard(next);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void read('focus');
    const unwatch = watchICloudDocument(TASKS_FILE, () => { void read('icloud'); });
    const timer = setInterval(() => { void read('poll'); }, POLL_MS);
    return () => {
      clearInterval(timer);
      unwatch();
    };
  }, [enabled, read]);

  const refresh = useCallback(() => { void read('manual'); }, [read]);
  return { card, checkedAt, refreshing, refresh };
}
