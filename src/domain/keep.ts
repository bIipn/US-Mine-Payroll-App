import { rowAnswer } from './areaExam';
import { badOrderOpen } from './openItems';
import { revOf, type Synced } from './sync';
import type { AreaExam, DeniedPunch, Inspection, LeaveEntry, Mrf, OperatingLog, Role, Shift } from './types';
import { addDays, startOfDay } from '../util/format';

/**
 * What a phone keeps of the records it receives from its company
 * (docs/superpowers/specs/2026-11-30-records-reach-phones-design.md, sections 1 to 3).
 *
 * Kept whatever their age: the phone's person's own records; anything open;
 * anything that waits to be sent, is held (turned down by the company) or is
 * unconfirmed; and what a kept record names, both ways, to a fixed point. A kept
 * checklist or exam keeps the request its mrfId (or a line's) names, and a kept
 * request keeps the checklist or exam it was made from, so a person's own
 * checklist never outlives the request that corrected it and reads open again.
 * A kept use of a unit keeps the checklist it was made under, and a kept
 * checklist the uses made under it: the day's equipment card joins the two
 * (src/domain/checklistCard.ts), so they stay or go together.
 *
 * Kept for a window: other people's closed records from the start of the day 70
 * days back on a supervisor's phone and 7 on any other, newest first under a
 * byte budget.
 *
 * Trimming is the phone's alone and sends nothing: a record goes with its synced
 * and sent entries, so no deletion is worked out for it. The server's read
 * (read_company_records) leaves out other people's closed records by the same
 * table (recordTime, stillOpen); __tests__/fixtures/keep.json holds the two
 * together.
 *
 * Pure. Folded: code every build carries never imports it (its types aside), so
 * the public preview carries none of it.
 */

/** The kinds of record a person makes, each of which happened at a time. */
export type TimedKind = 'shift' | 'denied' | 'leave' | 'inspection' | 'opLog' | 'exam' | 'mrf';

/** How many days back from the start of today a phone keeps other people's closed records. */
export const KEEP_DAYS = { supervisor: 70, crew: 7 } as const;

/** The most other people's closed records may take, as JSON: 8 MiB on a phone, 1.5 MiB in a browser, which keeps about 5 MB for a site. */
export const KEEP_BYTES = { phone: 8_388_608, web: 1_572_864 } as const;

/**
 * Where the window starts: the start of the day 70 days back by the calendar on a
 * supervisor's phone, and 7 on any other, so a change to or from daylight saving
 * time between them moves nothing. Where today began at 1 AM because the clocks
 * went forward at midnight, that day is still begun at its own midnight. The
 * server's read is given the same number.
 */
export function keepFrom(now: number, role: Role | 'none' | null): number {
  return startOfDay(addDays(startOfDay(now), -(role === 'supervisor' ? KEEP_DAYS.supervisor : KEEP_DAYS.crew)));
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
/** A time, or null when it is not a number. */
const timeOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * When a record happened (spec section 2's table): a shift's clock-in, when a
 * punch was turned down, the day paid leave is for, when a checklist or an exam
 * was signed, the start of a use, and when a request was made, or completed when
 * that is later (the later of the two that are numbers). Null when its time is
 * not a number: such a record counts as inside the window.
 */
export function recordTime(kind: TimedKind, record: object): number | null {
  const r = record as Record<string, unknown>;
  switch (kind) {
    case 'shift':
      return isObj(r.clockIn) ? timeOf(r.clockIn.at) : null;
    case 'denied':
      return timeOf(r.at);
    case 'leave':
      return timeOf(r.day);
    case 'inspection':
    case 'exam':
      return timeOf(r.submittedAt);
    case 'opLog':
      return timeOf(r.startAt);
    case 'mrf': {
      const made = timeOf(r.createdAt);
      const done = timeOf(r.completedAt);
      return made === null ? done : done === null ? made : Math.max(made, done);
    }
  }
}

/**
 * Whether a record is still open (spec section 2's table): a shift with no
 * clock-out, a checklist with a Bad Order whose request is not completed with a
 * date (badOrderOpen), a use not ended, an exam with a Bad Order line that has no
 * date fixed, and a request not completed. A turned-down punch and paid leave
 * never are. `mrfs` is every request the phone holds.
 */
export function stillOpen(kind: TimedKind, record: object, mrfs: readonly Mrf[]): boolean {
  switch (kind) {
    case 'shift':
      return (record as Shift).clockOut == null;
    case 'denied':
    case 'leave':
      return false;
    case 'inspection':
      return badOrderOpen(record as Inspection, mrfs);
    case 'opLog':
      return (record as OperatingLog).endAt == null;
    case 'exam': {
      const exam = record as AreaExam;
      return exam.rows.some((row) => rowAnswer(row) === 'bo' && !row.fixed) || exam.conditions.some((c) => c.answer === 'bo' && !c.fixed);
    }
    case 'mrf':
      return (record as Mrf).status !== 'completed';
  }
}

/** Whether a record is the person's own: about them (its employeeId), or for a request, asked for by them. */
export function ownRecord(kind: TimedKind, record: object, me: string): boolean {
  return (kind === 'mrf' ? (record as Mrf).requestedBy : (record as { employeeId?: unknown }).employeeId) === me;
}

/** What of the store a trim reads. `sent`, `held`, `unconfirmed` and `keptFrom` are receiving's. */
export interface KeepState {
  shifts: readonly Shift[];
  denied: readonly DeniedPunch[];
  leave: readonly LeaveEntry[];
  inspections: readonly Inspection[];
  opLogs: readonly OperatingLog[];
  exams: readonly AreaExam[];
  mrfs: readonly Mrf[];
  synced: Synced;
  sent: Readonly<Record<string, string>>;
  held: Readonly<Record<string, { rev: string }>>;
  unconfirmed: Readonly<Record<string, true>>;
  /**
   * Where the phone's records of other people start, as an earlier trim of this read noted it; null when none has
   * since the read began from 0. What a trim let go does not come again in the same read, so no trim notes an earlier
   * start than this one.
   */
  keptFrom: number | null;
}

export interface KeepContext {
  now: number;
  /** The phone's person: its sign-in's person, else the person signed in. Null when neither is known, and nothing is trimmed. */
  me: string | null;
  /** Who the phone's sign-in is to the company: a supervisor's phone keeps 70 days, any other 7. */
  role: Role | 'none' | null;
  /** The most other people's closed records may take, as JSON (KEEP_BYTES). */
  budgetBytes: number;
}

/** What a trim changes. A list nothing was taken from is the same object as before. */
export interface KeepPatch {
  shifts: Shift[];
  denied: DeniedPunch[];
  leave: LeaveEntry[];
  inspections: Inspection[];
  opLogs: OperatingLog[];
  exams: AreaExam[];
  mrfs: Mrf[];
  synced: Synced;
  sent: Record<string, string>;
  /**
   * Where the phone's records of other people now start: the window's start, or later when the budget cut; never
   * earlier than where an earlier trim of this read noted they start (KeepState.keptFrom).
   */
  keptFrom: number;
  /** How many records were taken off. */
  trimmed: number;
}

/** A record on the phone, with its kind, its key and its time. */
interface Item {
  kind: TimedKind;
  key: string;
  record: { id: string };
  time: number | null;
}
type Dated = Item & { time: number };

/**
 * The keys of what a record names: a checklist or an exam line, the request it
 * was sent on; a request, the checklist or exam it was made from; a use of a
 * unit, the checklist it was made under.
 */
function namedBy(item: Item): string[] {
  switch (item.kind) {
    case 'inspection': {
      const { mrfId } = item.record as Inspection;
      return mrfId ? [`mrf:${mrfId}`] : [];
    }
    case 'exam': {
      const { rows, conditions } = item.record as AreaExam;
      return [...rows, ...conditions].flatMap((line) => (line.mrfId ? [`mrf:${line.mrfId}`] : []));
    }
    case 'mrf': {
      const { inspectionId, examId } = item.record as Mrf;
      return [...(inspectionId ? [`inspection:${inspectionId}`] : []), ...(examId ? [`exam:${examId}`] : [])];
    }
    case 'opLog': {
      const { inspectionId } = item.record as OperatingLog;
      return inspectionId ? [`inspection:${inspectionId}`] : [];
    }
    default:
      return [];
  }
}

/** For each record on the phone, the keys of the records kept with it. */
type Links = ReadonlyMap<string, readonly string[]>;

/**
 * What each record keeps with it: what it names, and for a checklist the uses
 * made under it too, which name the checklist though it does not name them.
 */
function linksOf(items: ReadonlyMap<string, Item>): Links {
  const links = new Map<string, string[]>();
  const link = (from: string, to: string) => {
    if (!items.has(from) || !items.has(to)) return;
    const list = links.get(from);
    if (list) list.push(to);
    else links.set(from, [to]);
  };
  for (const item of items.values()) {
    for (const key of namedBy(item)) {
      link(item.key, key);
      if (item.kind === 'opLog') link(key, item.key);
    }
  }
  return links;
}

/** Adds to `kept` what the records under `from` keep with them, and what those keep in turn, to a fixed point. */
function keepNamed(kept: Set<string>, from: Iterable<string>, links: Links): void {
  const queue = [...from];
  while (queue.length) {
    for (const key of links.get(queue.pop()!) ?? []) {
      if (kept.has(key)) continue;
      kept.add(key);
      queue.push(key);
    }
  }
}

/** A record's size as JSON. A record is replaced, never changed in place, so each object's is worked out once. */
const sizes = new WeakMap<object, number>();
function sizeOf(record: object): number {
  let size = sizes.get(record);
  if (size === undefined) {
    size = JSON.stringify(record).length;
    sizes.set(record, size);
  }
  return size;
}

/**
 * The time of the newest record the budget lets go, or null when they all fit.
 * Newest first, each counts once; one kept with a record kept before it is not
 * counted.
 */
function budgetCut(newestFirst: readonly Dated[], kept: ReadonlySet<string>, links: Links, budget: number): number | null {
  const counted = new Set(kept);
  let used = 0;
  for (const item of newestFirst) {
    if (counted.has(item.key)) continue;
    used += sizeOf(item.record);
    if (used > budget) return item.time;
    counted.add(item.key);
    keepNamed(counted, [item.key], links);
  }
  return null;
}

/**
 * Takes off the phone the records of other people that its window and budget let
 * go, with their synced and sent entries, so nothing is sent for them. Never one
 * that waits to be sent, is held or unconfirmed, is the person's own or is open,
 * nor one kept with a kept record (see linksOf); and nothing at all while the
 * phone's person is not known. Of other people's closed records inside the
 * window, the oldest go first while they take more than the budget, one moment at
 * a time: records of the same time stay or go together, so the phone holds every
 * one from `keptFrom` on. Open, linked, held and unconfirmed records are never in
 * the budget. Where the records start never moves earlier within a read: what an
 * earlier trim of it let go does not come again, so a trim that cuts less, or
 * nothing, keeps the start that trim noted (`state.keptFrom`).
 */
export function trimReceived(state: KeepState, ctx: KeepContext): KeepPatch {
  const from = keepFrom(ctx.now, ctx.role);
  const me = ctx.me;
  if (me === null) return patchOf(state, new Set(), notBefore(from, state.keptFrom));

  const items = new Map<string, Item>();
  /** Keys two records share, which the app never makes: both are kept, since the trim looked at only one. */
  const twice = new Set<string>();
  const add = (kind: TimedKind, records: readonly { id: string }[]) => {
    for (const record of records) {
      const key = `${kind}:${record.id}`;
      if (items.has(key)) twice.add(key);
      items.set(key, { kind, key, record, time: recordTime(kind, record) });
    }
  };
  add('shift', state.shifts);
  add('denied', state.denied);
  add('leave', state.leave);
  add('inspection', state.inspections);
  add('opLog', state.opLogs);
  add('exam', state.exams);
  add('mrf', state.mrfs);

  // Kept whatever the window, with what they keep with them: the rest are other people's closed records in step with the company.
  const kept = new Set<string>();
  const others: Dated[] = [];
  for (const item of items.values()) {
    const { kind, key, record, time } = item;
    const synced = state.synced[key];
    const always =
      twice.has(key) ||
      synced === undefined ||
      state.held[key] !== undefined ||
      state.unconfirmed[key] !== undefined ||
      ownRecord(kind, record, me) ||
      time === null ||
      stillOpen(kind, record, state.mrfs) ||
      revOf(record) !== synced;
    if (always) kept.add(key);
    else others.push(item as Dated);
  }
  const links = linksOf(items);
  keepNamed(kept, [...kept], links);

  // Inside the window, newest first, under the budget; then what those keep with them. Every one newer than the
  // cut is kept, counted or linked, so the phone holds all of them from the oldest on.
  const inside = others.filter((o) => o.time >= from).sort((a, b) => b.time - a.time);
  const cut = budgetCut(inside, kept, links, ctx.budgetBytes);
  const newer = cut === null ? inside : inside.filter((o) => o.time > cut);
  for (const o of newer) kept.add(o.key);
  keepNamed(
    kept,
    newer.map((o) => o.key),
    links,
  );
  const keptFrom = cut === null ? from : newer.length ? newer[newer.length - 1].time : cut + 1;

  return patchOf(state, new Set([...items.keys()].filter((key) => !kept.has(key))), notBefore(keptFrom, state.keptFrom));
}

/** Where the records start: this trim's start, or the one an earlier trim of the read noted when that is later. */
const notBefore = (start: number, noted: number | null) => (noted !== null && noted > start ? noted : start);

/** The patch that takes off the records under `gone`, with their synced and sent entries. */
function patchOf(state: KeepState, gone: ReadonlySet<string>, keptFrom: number): KeepPatch {
  const without = <T extends { id: string }>(kind: TimedKind, list: readonly T[]): T[] => {
    const left = gone.size ? list.filter((r) => !gone.has(`${kind}:${r.id}`)) : list;
    return (left.length === list.length ? list : left) as T[];
  };
  const drop = <T>(entries: Readonly<Record<string, T>>): Record<string, T> => {
    if (![...gone].some((key) => entries[key] !== undefined)) return entries as Record<string, T>;
    const next = { ...entries };
    for (const key of gone) delete next[key];
    return next;
  };
  return {
    shifts: without('shift', state.shifts),
    denied: without('denied', state.denied),
    leave: without('leave', state.leave),
    inspections: without('inspection', state.inspections),
    opLogs: without('opLog', state.opLogs),
    exams: without('exam', state.exams),
    mrfs: without('mrf', state.mrfs),
    synced: drop(state.synced),
    sent: drop(state.sent),
    keptFrom,
    trimmed: gone.size,
  };
}
