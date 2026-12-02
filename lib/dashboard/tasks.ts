/**
 * tasks.ts — the cue-tasks.json v1 contract and the "Next Task" card (SPEC §5.4).
 *
 * Producer: mp-cli on the Mac (`mp hubspot sync` / `mp cue export`) pulls
 * HubSpot-derived tasks out of OmniFocus and uploads cue-tasks.json to the
 * cue-task-feed S3 bucket. Consumer: this module, via feed.ts (Function URL).
 *
 * Contract v1 (owned jointly with mp-cli — change both sides together):
 *   { version: 1, generatedAt: ISO8601, tasks: CueTask[] }
 * tasks arrive PRE-SORTED (overdue, then due, then flagged) and display
 * strings arrive pre-trimmed to 45 chars. We still clip defensively: one
 * over-long line would wrap on the lens and push the card off-screen.
 *
 * Bad input is SURFACED, not swallowed (best-practices #32): an unknown
 * version or unparseable file is an error the card shows, never an empty
 * "no tasks" — that would falsely tell the wearer their list is clear.
 * Individual malformed tasks are dropped but counted, so the card can say so.
 *
 * Pure: no I/O, no clock reads (callers pass `now`). Tested in tasks.test.ts.
 */

import type { FeedResult } from './feed';

export const LINE_CHARS = 45;

export type TaskKind = 'call' | 'todo' | 'email' | 'meeting' | 'deal';
const KINDS: readonly TaskKind[] = ['call', 'todo', 'email', 'meeting', 'deal'];

export interface CueTask {
  id: string;
  title: string;
  contact: string | null;
  company: string | null;
  phone: string | null;
  nextStep: string | null;
  due: string | null; // ISO8601
  overdue: boolean;
  flagged: boolean;
  kind: TaskKind;
  source: 'hubspot';
  hubspotUrl: string | null;
  updatedAt: string; // ISO8601
}

export interface TasksDoc {
  version: 1;
  generatedAt: string;
  tasks: CueTask[];
}

export type ParseResult =
  | { ok: true; doc: TasksDoc; rejected: number }
  | { ok: false; reason: string };

const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrOrNull = (v: unknown): v is string | null => v === null || isStr(v);
const isIsoDate = (v: unknown): v is string => isStr(v) && !Number.isNaN(Date.parse(v));

function isTask(v: unknown): v is CueTask {
  if (typeof v !== 'object' || v === null) return false;
  const t = v as Record<string, unknown>;
  return (
    isStr(t.id) && t.id.length > 0 &&
    isStr(t.title) && t.title.length > 0 &&
    isStrOrNull(t.contact) &&
    isStrOrNull(t.company) &&
    isStrOrNull(t.phone) &&
    isStrOrNull(t.nextStep) &&
    (t.due === null || isIsoDate(t.due)) &&
    typeof t.overdue === 'boolean' &&
    typeof t.flagged === 'boolean' &&
    KINDS.includes(t.kind as TaskKind) &&
    t.source === 'hubspot' &&
    isStrOrNull(t.hubspotUrl) &&
    isIsoDate(t.updatedAt)
  );
}

export function parseTasksDoc(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, reason: `Bad JSON: ${(e as Error).message}` };
  }
  if (typeof raw !== 'object' || raw === null) return { ok: false, reason: 'Not an object' };
  const d = raw as Record<string, unknown>;
  if (d.version !== 1) return { ok: false, reason: `Unknown version ${String(d.version)}` };
  if (!isIsoDate(d.generatedAt)) return { ok: false, reason: 'Missing generatedAt' };
  if (!Array.isArray(d.tasks)) return { ok: false, reason: 'Missing tasks' };
  const tasks = d.tasks.filter(isTask);
  return {
    ok: true,
    doc: { version: 1, generatedAt: d.generatedAt, tasks },
    rejected: d.tasks.length - tasks.length,
  };
}

/** Exporter runs on every sync; older than this and the card says so. */
export const STALE_AFTER_MS = 6 * 60 * 60 * 1000;

export function isStale(doc: TasksDoc, now: Date): boolean {
  return now.getTime() - Date.parse(doc.generatedAt) > STALE_AFTER_MS;
}

export function clip(s: string, n = LINE_CHARS): string {
  return s.length <= n ? s : s.slice(0, n - 1) + '…';
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Whole local calendar days from `now` to `d` (negative = past). */
function dayDelta(d: Date, now: Date): number {
  const a = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const b = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((b - a) / DAY_MS);
}

/** "Due today", "Overdue 3d", "Due Thu", "Due Dec 14", "No due date". */
export function dueLabel(task: CueTask, now: Date): string {
  if (task.due === null) return task.overdue ? 'Overdue' : 'No due date';
  const due = new Date(task.due);
  const days = dayDelta(due, now);
  // Trust the producer's `overdue` flag; it knows OmniFocus's due semantics.
  if (task.overdue) return days < 0 ? `Overdue ${-days}d` : 'Overdue';
  if (days <= 0) return 'Due today';
  if (days === 1) return 'Due tomorrow';
  if (days < 7) return `Due ${WEEKDAYS[due.getDay()]}`;
  return `Due ${MONTHS[due.getMonth()]} ${due.getDate()}`;
}

/**
 * The four content lines under the lens status bar (SPEC §2 layout).
 *   → NEXT CALL · OVERDUE
 *   Follow up: Natalie
 *   Send pricing deck            (nextStep, else contact · company)
 *   Overdue 2d · 5 more
 */
export function formatNextTask(doc: TasksDoc, now: Date, rejected = 0): string[] {
  return formatTask(doc, 0, now, rejected);
}

/**
 * Card for tasks[index]. The head task reads "→ NEXT CALL … · 4 more" (SPEC
 * §5.4); any other task reads "→ CALL … · 3/5" so the wearer knows they are
 * browsing, not looking at what's next. Out-of-range index clamps to 0.
 */
export function formatTask(doc: TasksDoc, index: number, now: Date, rejected = 0): string[] {
  const stale = isStale(doc, now);
  const issues = [stale ? 'OLD SYNC' : null, rejected > 0 ? `${rejected} BAD` : null]
    .filter(Boolean)
    .join(' · ');

  const n = doc.tasks.length;
  if (n === 0) {
    return ['✓ NO TASKS', 'Nothing waiting', '', issues].map((l) => clip(l));
  }
  const i = index >= 0 && index < n ? index : 0;
  const t = doc.tasks[i];

  const head =
    `→ ${i === 0 ? 'NEXT ' : ''}${t.kind.toUpperCase()}` +
    (t.overdue ? ' · OVERDUE' : t.flagged ? ' · FLAGGED' : '') +
    (issues ? ` · ${issues}` : '');
  const who = [t.contact, t.company].filter(Boolean).join(' · ');
  const pos = i === 0 ? (n > 1 ? ` · ${n - 1} more` : '') : ` · ${i + 1}/${n}`;
  const foot = dueLabel(t, now) + pos;

  return [head, t.title, t.nextStep ?? who, foot].map((l) => clip(l));
}

/** Card for when there is no doc to show — says why, never a blank lens. */
export function formatProblem(reason: string): string[] {
  return ['→ NEXT TASK', 'Unavailable', clip(reason), ''];
}

/** Why a fetch produced no doc, in words that fit one lens line. */
const READ_PROBLEMS: Record<Exclude<FeedResult['status'], 'ok' | 'error' | 'unchanged'>, string> = {
  'no-token': 'Add feed token on Tasks tab',
  unauthorized: 'Feed token rejected',
  missing: 'No tasks uploaded from Mac yet',
};

export type NextTaskCard =
  | { ok: true; lines: string[]; doc: TasksDoc; rejected: number; uploadedAt: string | null; etag: string | null }
  | { ok: false; lines: string[]; reason: string };

/** One feed fetch → the card to show. Pure; the hook does the I/O and owns 304s. */
export function cardFromRead(read: Exclude<FeedResult, { status: 'unchanged' }>, now: Date): NextTaskCard {
  if (read.status === 'ok') {
    const parsed = parseTasksDoc(read.text);
    if (!parsed.ok) return { ok: false, reason: parsed.reason, lines: formatProblem(parsed.reason) };
    return {
      ok: true,
      doc: parsed.doc,
      rejected: parsed.rejected,
      uploadedAt: read.uploadedAt,
      etag: read.etag,
      lines: formatNextTask(parsed.doc, now, parsed.rejected),
    };
  }
  const reason = read.status === 'error' ? read.error : READ_PROBLEMS[read.status];
  return { ok: false, reason, lines: formatProblem(reason) };
}

/** Lens line 1 per SPEC §5.1: "7:09 PM  Wed Dec 2". */
export function statusLine(now: Date): string {
  const h = now.getHours();
  const m = String(now.getMinutes()).padStart(2, '0');
  const time = `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
  return `${time}  ${WEEKDAYS[now.getDay()]} ${MONTHS[now.getMonth()]} ${now.getDate()}`;
}

/** The doc minus tasks checked off in Cue but not yet gone from the feed. */
export function withoutIds(doc: TasksDoc, hide: Set<string>): TasksDoc {
  if (hide.size === 0) return doc;
  return { ...doc, tasks: doc.tasks.filter((t) => !hide.has(t.id)) };
}

/**
 * Index of the task with `id`, else 0. Selection follows the task across
 * re-syncs: a reorder must not silently swap what's on the lens, and a task
 * completed upstream (dropped from the file) falls back to the new head.
 */
export function indexOfTask(doc: TasksDoc, id: string | null): number {
  if (id === null) return 0;
  const i = doc.tasks.findIndex((t) => t.id === id);
  return i < 0 ? 0 : i;
}

/** Full 5-line lens frame: status bar + the four card lines. */
export function composeFrame(lines: string[], now: Date): string {
  return [statusLine(now), ...lines].join('\n');
}
