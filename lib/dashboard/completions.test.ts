jest.mock('@react-native-async-storage/async-storage', () => ({}));

import { TTL_MS, UNDO_MS, due, hiddenIds, mark, markSent, prune, undo } from './completions';
import { withoutIds } from './tasks';

const T0 = 1_000_000;

describe('outbox', () => {
  it('hides a task the moment it is marked', () => {
    const box = mark([], 'a', 'A', T0);
    expect(hiddenIds(box)).toEqual(new Set(['a']));
  });

  it('holds sends for the undo window, then releases them', () => {
    const box = mark([], 'a', 'A', T0);
    expect(due(box, T0 + UNDO_MS - 1)).toHaveLength(0);
    expect(due(box, T0 + UNDO_MS).map((e) => e.id)).toEqual(['a']);
  });

  it('undo works only before the POST went out', () => {
    const box = mark([], 'a', 'A', T0);
    expect(undo(box, 'a')).toEqual([]);
    expect(undo(markSent(box, ['a']), 'a')).toBeNull();
  });

  it('a failed send stays due and retries', () => {
    const box = markSent(mark(mark([], 'a', 'A', T0), 'b', 'B', T0), ['a']);
    expect(due(box, T0 + UNDO_MS).map((e) => e.id)).toEqual(['b']);
  });

  it('keeps hiding a sent task until mp removes it from the feed', () => {
    const box = markSent(mark([], 'a', 'A', T0), ['a']);
    expect(prune(box, new Set(['a', 'x']), T0 + 60_000)).toHaveLength(1); // mp hasn't run
    expect(prune(box, new Set(['x']), T0 + 60_000)).toHaveLength(0); // completed in OF
  });

  it('never drops an unsent completion just because the task left the feed', () => {
    const box = mark([], 'a', 'A', T0);
    expect(prune(box, new Set(), T0 + 60_000)).toHaveLength(1);
  });

  it('a feed error does not clear sent entries', () => {
    const box = markSent(mark([], 'a', 'A', T0), ['a']);
    expect(prune(box, null, T0 + 60_000)).toHaveLength(1);
  });

  it('expires after the TTL so an uncompletable task reappears', () => {
    const box = markSent(mark([], 'a', 'A', T0), ['a']);
    expect(prune(box, new Set(['a']), T0 + TTL_MS + 1)).toHaveLength(0);
  });

  it('re-marking resets the undo window instead of duplicating', () => {
    const box = mark(mark([], 'a', 'A', T0), 'a', 'A', T0 + 3_000);
    expect(box).toHaveLength(1);
    expect(due(box, T0 + UNDO_MS)).toHaveLength(0);
  });

  it('withoutIds removes hidden tasks from the doc', () => {
    const doc = { version: 1 as const, generatedAt: 'x', tasks: [{ id: 'a' }, { id: 'b' }] as never[] };
    expect(withoutIds(doc, new Set(['a'])).tasks).toEqual([{ id: 'b' }]);
    expect(withoutIds(doc, new Set())).toBe(doc);
  });
});
