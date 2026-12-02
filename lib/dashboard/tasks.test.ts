import {
  CueTask,
  TasksDoc,
  cardFromRead,
  clip,
  composeFrame,
  statusLine,
  dueLabel,
  formatNextTask,
  formatProblem,
  formatTask,
  indexOfTask,
  isStale,
  parseTasksDoc,
  LINE_CHARS,
} from './tasks';

// Synthetic fixtures only — the real cue-tasks.json holds HubSpot contacts.
// Local-time constructors so day math is timezone-independent.
const NOW = new Date(2026, 11, 2, 14, 0); // Wed Dec 2 2026, 2pm local
const at = (d: number, h = 12) => new Date(2026, 11, d, h).toISOString();

function task(over: Partial<CueTask> = {}): CueTask {
  return {
    id: 'of-1',
    title: 'Follow up: Ada',
    contact: 'Ada Example',
    company: 'Acme Labs',
    phone: null,
    nextStep: 'Send pricing deck',
    due: at(2),
    overdue: false,
    flagged: false,
    kind: 'call',
    source: 'hubspot',
    hubspotUrl: null,
    updatedAt: at(1),
    ...over,
  };
}

const doc = (tasks: CueTask[], generatedAt = NOW.toISOString()): TasksDoc => ({
  version: 1,
  generatedAt,
  tasks,
});

describe('parseTasksDoc', () => {
  it('accepts a valid v1 doc', () => {
    const r = parseTasksDoc(JSON.stringify(doc([task(), task({ id: 'of-2' })])));
    expect(r.ok && r.doc.tasks.length).toBe(2);
    expect(r.ok && r.rejected).toBe(0);
  });

  it('surfaces bad JSON instead of returning an empty list', () => {
    const r = parseTasksDoc('{not json');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/Bad JSON/);
  });

  it('rejects unknown versions', () => {
    const r = parseTasksDoc(JSON.stringify({ ...doc([task()]), version: 2 }));
    expect(!r.ok && r.reason).toBe('Unknown version 2');
  });

  it('rejects missing generatedAt / tasks', () => {
    expect(parseTasksDoc(JSON.stringify({ version: 1, tasks: [] })).ok).toBe(false);
    expect(parseTasksDoc(JSON.stringify({ version: 1, generatedAt: NOW.toISOString() })).ok).toBe(false);
  });

  it('drops malformed tasks but counts them', () => {
    const bad = { ...task(), kind: 'fax' };
    const r = parseTasksDoc(JSON.stringify(doc([task(), bad as unknown as CueTask])));
    expect(r.ok && r.doc.tasks.length).toBe(1);
    expect(r.ok && r.rejected).toBe(1);
  });
});

describe('dueLabel', () => {
  it.each([
    [task({ due: null }), 'No due date'],
    [task({ due: at(2, 18) }), 'Due today'],
    [task({ due: at(3) }), 'Due tomorrow'],
    [task({ due: at(5) }), 'Due Sat'],
    [task({ due: at(14) }), 'Due Dec 14'],
    [task({ due: new Date(2026, 10, 30, 9).toISOString(), overdue: true }), 'Overdue 2d'],
    [task({ due: at(2, 9), overdue: true }), 'Overdue'],
    [task({ due: null, overdue: true }), 'Overdue'],
  ])('%#', (t, label) => {
    expect(dueLabel(t, NOW)).toBe(label);
  });
});

describe('formatNextTask', () => {
  it('renders the head task as four lines', () => {
    expect(formatNextTask(doc([task(), task({ id: '2' }), task({ id: '3' })]), NOW)).toEqual([
      '→ NEXT CALL',
      'Follow up: Ada',
      'Send pricing deck',
      'Due today · 2 more',
    ]);
  });

  it('marks overdue over flagged', () => {
    const [head] = formatNextTask(doc([task({ overdue: true, flagged: true })]), NOW);
    expect(head).toBe('→ NEXT CALL · OVERDUE');
  });

  it('falls back to contact · company when there is no next step', () => {
    expect(formatNextTask(doc([task({ nextStep: null })]), NOW)[2]).toBe('Ada Example · Acme Labs');
  });

  it('says the list is clear only for a valid empty doc', () => {
    expect(formatNextTask(doc([]), NOW)[0]).toBe('✓ NO TASKS');
  });

  it('flags stale syncs and rejected tasks', () => {
    const old = doc([task()], new Date(2026, 11, 1).toISOString());
    expect(isStale(old, NOW)).toBe(true);
    expect(formatNextTask(old, NOW, 2)[0]).toBe('→ NEXT CALL · OLD SYNC · 2 BAD');
  });

  it('never emits a line over the lens width', () => {
    const long = 'x'.repeat(80);
    const lines = formatNextTask(doc([task({ title: long, nextStep: long, kind: 'meeting', overdue: true })], '2020-01-01T00:00:00Z'), NOW, 9);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(LINE_CHARS);
  });
});

describe('formatTask (browsing)', () => {
  const d = doc([task(), task({ id: 'b', title: 'Second', kind: 'email', due: at(3) }), task({ id: 'c' })]);

  it('marks non-head tasks with their position instead of NEXT', () => {
    expect(formatTask(d, 1, NOW)).toEqual(['→ EMAIL', 'Second', 'Send pricing deck', 'Due tomorrow · 2/3']);
  });

  it('head task keeps the SPEC "N more" footer', () => {
    expect(formatTask(d, 0, NOW)[3]).toBe('Due today · 2 more');
  });

  it('clamps an out-of-range index to the head', () => {
    expect(formatTask(d, 9, NOW)).toEqual(formatTask(d, 0, NOW));
  });

  it('selection follows the task id across a resync', () => {
    expect(indexOfTask(d, 'c')).toBe(2);
    expect(indexOfTask(d, 'gone')).toBe(0);
    expect(indexOfTask(d, null)).toBe(0);
  });
});

describe('cardFromRead', () => {
  const ok = (text: string) => ({ status: 'ok' as const, text, etag: '"e1"', uploadedAt: null });

  it('formats an ok fetch and keeps its ETag for the next poll', () => {
    const c = cardFromRead(ok(JSON.stringify(doc([task()]))), NOW);
    expect(c.ok).toBe(true);
    expect(c.lines[1]).toBe('Follow up: Ada');
    expect(c.ok && c.etag).toBe('"e1"');
  });

  it('turns a parse failure into a visible problem, not an empty list', () => {
    const c = cardFromRead(ok('[]'), NOW);
    expect(c.ok).toBe(false);
    expect(c.lines[1]).toBe('Unavailable');
  });

  it.each([
    ['no-token', 'Add feed token on Tasks tab'],
    ['unauthorized', 'Feed token rejected'],
    ['missing', 'No tasks uploaded from Mac yet'],
  ] as const)('explains %s', (status, reason) => {
    const c = cardFromRead({ status }, NOW);
    expect(!c.ok && c.reason).toBe(reason);
  });

  it('passes network errors through', () => {
    const c = cardFromRead({ status: 'error', error: 'boom' }, NOW);
    expect(c.lines[2]).toBe('boom');
  });
});

describe('frame', () => {
  it('status line matches SPEC §5.1', () => {
    expect(statusLine(new Date(2026, 11, 2, 19, 9))).toBe('7:09 PM  Wed Dec 2');
    expect(statusLine(new Date(2026, 11, 2, 0, 5))).toBe('12:05 AM  Wed Dec 2');
  });

  it('composes five lines', () => {
    expect(composeFrame(['a', 'b', 'c', 'd'], NOW).split('\n')).toHaveLength(5);
  });
});

describe('helpers', () => {
  it('clip keeps short strings and ellipsizes long ones', () => {
    expect(clip('abc', 5)).toBe('abc');
    expect(clip('abcdefg', 5)).toBe('abcd…');
  });

  it('formatProblem keeps the reason on the lens', () => {
    expect(formatProblem('iCloud Drive is off')).toEqual(['→ NEXT TASK', 'Unavailable', 'iCloud Drive is off', '']);
  });
});
