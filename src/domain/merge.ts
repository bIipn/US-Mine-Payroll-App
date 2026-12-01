import { checkCompany } from './company';
import { recordTime, type TimedKind } from './keep';
import { onTop, type OnTopContext } from './onTop';
import { isReading } from './reading';
import {
  changedFields,
  EQUIPMENT_CATEGORIES,
  isReferenceRow,
  listed,
  RECEIVE_READS,
  statusFromRequests,
  withNotices,
  withoutPayrollId,
  worseStatus,
  type ReceiveNotice,
  type Receiving,
  type ReferenceRow,
  type UnitBase,
} from './receive';
import { holdsPrivate, isNum, isObj, isStr, problemWith } from './recordShape';
import { knownRev, REFERENCE_KINDS, revOf, sharedSettings, type ReceivedRow, type ReferenceKind, type SharedSettings, type SyncKind, type Synced } from './sync';
import type { AreaExam, AreaSheet, DeniedPunch, Employee, Equipment, EquipmentStatus, Inspection, LeaveEntry, Mrf, OperatingLog, Settings, Shift } from './types';
import { fmtDate, fmtTime } from '../util/format';

// The keep window and the trim, which the round hands to the store with the merge (src/services/receiver.ts).
export { KEEP_BYTES, keepFrom, trimReceived } from './keep';

/**
 * Merging a page of every kind of record a phone receives from its company
 * (docs/superpowers/specs/2026-11-30-records-reach-phones-design.md, section 4),
 * in this order:
 *
 * 1. The seven kinds a person makes (shifts, turned-down punches, paid leave,
 *    checklists, equipment use, exams and requests), by the table below.
 * 2. The four kinds every phone works from, by mergeRows, given the requests as
 *    the page left them, so a completion and the unit it lowers on one page leave
 *    the unit lowered, and given only the open uses of the phone's own people
 *    (`whose`: its person, and someone else signed in on it), so a unit taken out
 *    of the fleet is kept to end a use only when the use is theirs.
 * 3. The cursor is the highest seq of every row of the page. Only an empty page
 *    marks the phone caught up, and whole only while it reads every kind.
 *
 * The table. L is the phone's record, S the version the company last confirmed
 * (synced) and R the row. "Changed here" is revOf(L) !== S.
 *
 * - R deleted: L and S go. If L was changed here, the phone says so.
 * - R live, no L, no S: L = R, put in its list after the last record made at or
 *   before it (recordTime; a request's createdAt), so the newest stays last and
 *   the records already there keep their places.
 * - R live, no L, S there, or the version this phone sent with no answer yet
 *   (taken off here): on a supervisor's phone with R.rev equal to that version
 *   the removal still goes, on R's version. Otherwise L = R, put in its list
 *   the same way, and the phone says so: on any other phone, that only a
 *   supervisor's company sign-in can take it off; on a supervisor's, that the
 *   record changed after the phone had it.
 * - R live, L not changed here: L = R.
 * - R live, L changed here, R.rev === S: L is kept, and it is sent.
 * - R live, L changed here and R moved, or L never confirmed: L is what onTop
 *   makes of the two, with its words, and S is R's version, so what the phone
 *   added goes to the company on top of the version it was put on. A request's
 *   completion made here that onTop does not take also takes back the date
 *   fixed it wrote on the phone's copy of its exam, unless the company holds
 *   that copy as it is: a date fixed the company holds is never taken back.
 *
 * In a browser (`web`) every sentence says "this browser" where it would say
 * "this phone".
 *
 * A key in `unconfirmed` is no proof the company holds S: with L and R both
 * there and not the same, it goes through onTop whatever S says. It leaves
 * `unconfirmed` once merged, and when R.rev === S or R is deleted. Every key the
 * merge takes or drops loses its sent mark and its hold. A row this version
 * cannot read is passed over: its key goes on the unreadable list, keeping its
 * row's place on the company's list (unreadableSeq) and the epoch it was last
 * passed over in (unreadableIn), and the phone's copy and version stay as they
 * were. A key leaves the list, its place and epoch with it, when its row is
 * read or deleted, or at the empty page that ends a read that would have
 * brought its row, when it was last passed over in an earlier epoch: any read
 * for a key of the four kinds, and only a read of every kind with no window for
 * one of the seven. A read that cannot tell keeps such a key, as of its own
 * epoch (see mergeRows). Applying the same page twice changes nothing the
 * second time.
 *
 * Nothing private is written: what comes back is the eleven kinds' lists (the
 * settings with their four shared fields as the company has them, and the
 * phone's own as they were), synced, receiving and the next request number. It
 * has no way to hand back an account, an hourly rate or a session.
 *
 * Pure. Folded: code every build carries never imports it (its types aside).
 */

/**
 * Whose phone it is and how it names people and units (onTop's), and the time of the merge. A unit the company
 * takes out of the fleet stays in `gone` while one of the phone's own people (`whose`) has it checked out here, so
 * the use can be ended: the phone's copy, or a stand-in made from the use when the phone never had it.
 */
export interface MergeContext extends OnTopContext {
  now: number;
}

/** What of the store a page of every kind is merged with. */
export interface MergeState extends ReceiveState {
  shifts: readonly Shift[];
  denied: readonly DeniedPunch[];
  leave: readonly LeaveEntry[];
  inspections: readonly Inspection[];
  exams: readonly AreaExam[];
  /** The number the next request made here gets. */
  mrfSeq: number;
}

/** What a page changes. A list of the seven kinds that nothing was put in or taken from is the same object as before. */
export interface Merged extends Received {
  shifts: Shift[];
  denied: DeniedPunch[];
  leave: LeaveEntry[];
  inspections: Inspection[];
  opLogs: OperatingLog[];
  exams: AreaExam[];
  mrfs: Mrf[];
  mrfSeq: number;
  /**
   * The open shift of one of the phone's own people (`whose`) is not the record it was: it was taken, changed or
   * closed. The reminders are then handed over again.
   */
  ownShiftChanged: boolean;
}

const SEVEN_KINDS: readonly TimedKind[] = ['shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf'];
const isTimed = (kind: string): kind is TimedKind => (SEVEN_KINDS as readonly string[]).includes(kind);
const isReference = (kind: string): kind is ReferenceKind => (REFERENCE_KINDS as readonly string[]).includes(kind);

/**
 * A row's data as the record the phone keeps, or null when this version of the
 * app cannot read it. The four kinds read as readRecord reads them. The seven
 * need the strict shape (the fields the app's own writers always write, which
 * its screens read unchecked), the row's own id, and no private field at any
 * depth. What is kept is the data as it came, so its version stays the server's.
 */
export function readReceived(kind: SyncKind, id: string, data: unknown): object | null {
  if (isReference(kind)) return readRecord(kind, id, data);
  if (!isTimed(kind)) return null;
  if (!isObj(data) || data.id !== id || holdsPrivate(data)) return null;
  return problemWith(kind, data, { strict: true }) === undefined ? data : null;
}

/**
 * A record in the paper's words, as it reads inside a sentence: "the equipment checklist for…", "request #1042". A
 * person's name keeps its capital, and a person or unit the phone does not have is as `ctx` names it: "another
 * person’s shift on…", "the use of a unit no longer in the fleet on…".
 */
function namedWithin(kind: TimedKind, record: object, ctx: OnTopContext): string {
  switch (kind) {
    case 'shift': {
      const shift = record as Shift;
      return `${ctx.nameOf(shift.employeeId)}’s shift on ${fmtDate(shift.clockIn.at)}`;
    }
    case 'denied': {
      const punch = record as DeniedPunch;
      return `the turned-down punch at ${fmtTime(punch.at)} on ${fmtDate(punch.at)}`;
    }
    case 'leave': {
      const entry = record as LeaveEntry;
      return `${ctx.nameOf(entry.employeeId)}’s paid leave on ${fmtDate(entry.day)}`;
    }
    case 'inspection': {
      const checklist = record as Inspection;
      return `the equipment checklist for ${ctx.unitOf(checklist.equipmentId)} on ${fmtDate(checklist.submittedAt)}`;
    }
    case 'opLog': {
      const use = record as OperatingLog;
      return `the use of ${ctx.unitOf(use.equipmentId)} on ${fmtDate(use.startAt)}`;
    }
    case 'exam': {
      const exam = record as AreaExam;
      return `the pre shift exam of ${exam.area} on ${fmtDate(exam.submittedAt)}`;
    }
    case 'mrf':
      return `request #${(record as Mrf).number}`;
  }
}

/** The same as it starts a sentence, with a capital: "The equipment checklist for…", "Another person’s shift on…". */
function named(kind: TimedKind, record: object, ctx: OnTopContext): string {
  const what = namedWithin(kind, record, ctx);
  return what.charAt(0).toUpperCase() + what.slice(1);
}

/** The device the words are said on: a browser's words speak of the browser, never the phone. */
const thisOne = (web: boolean) => (web ? 'this browser' : 'this phone');
const ThisOne = (web: boolean) => (web ? 'This browser' : 'This phone');

const TAKEN_OFF = (what: string) => `${what} was taken off by a supervisor. Your change to it was not sent.`;
const REMOVAL_OVERTAKEN = (what: string, web: boolean) =>
  `Taking off ${what} was not sent: it changed after ${thisOne(web)} last had it. It is back; take it off again if it should go.`;
const REMOVAL_ONLY_A_SUPERVISOR = (what: string) => `Taking off ${what} was not sent: only a supervisor’s company sign-in can take it off. It is back.`;

/**
 * A request number that comes moves the phone's own past it only when it is no more than this far ahead, so the
 * phone never gives out a number it has seen. One further on is not a number the crew gave out, and never moves it.
 */
const REQUEST_NUMBERS_AHEAD = 10_000;

/** A person's shifts that have no clock-out, each with its version. */
const openShifts = (shifts: readonly Shift[], employeeId: string) =>
  shifts.filter((s) => s.employeeId === employeeId && !s.clockOut).map((s) => `${s.id}@${revOf(s)}`);

type Rec = { id: string };

/** When a record was made, for its place in its list: the kind's time (recordTime), but a request's createdAt. */
function madeAt(kind: TimedKind, record: object): number | null {
  if (kind !== 'mrf') return recordTime(kind, record);
  const made = (record as { createdAt?: unknown }).createdAt;
  return typeof made === 'number' && Number.isFinite(made) ? made : null;
}

/**
 * A list as the page leaves it, with the records new to the phone (`added`) in their places: each after the last
 * record made at or before it, scanning from the end, or first with none. The records the phone had keep their
 * places, a replaced one too, so the newest stays last. One with no time to go by goes last.
 */
function placed(kind: TimedKind, records: Rec[], added: ReadonlySet<string> | undefined): Rec[] {
  if (!added?.size) return records;
  const list = records.filter((record) => !added.has(record.id));
  const times = list.map((record) => madeAt(kind, record));
  for (const record of records) {
    if (!added.has(record.id)) continue;
    const time = madeAt(kind, record);
    let at = list.length;
    if (time !== null) {
      at = 0;
      for (let i = list.length - 1; i >= 0; i--) {
        const t = times[i];
        if (t !== null && t <= time) {
          at = i + 1;
          break;
        }
      }
    }
    list.splice(at, 0, record);
    times.splice(at, 0, time);
  }
  return list;
}

/**
 * Merges one page of rows of any kind into the phone's records, on the state as
 * it is at that moment: the seven kinds first, then the four, then the cursor
 * and the catch-up marks (see the head of this file).
 */
export function mergePage(state: MergeState, rows: readonly ReceivedRow[], ctx: MergeContext): Merged {
  const r = state.receiving;
  // The lists of the seven kinds. One is read into a map, and made again from it, only when a row of its kind comes.
  const had: Record<TimedKind, readonly Rec[]> = {
    shift: state.shifts,
    denied: state.denied,
    leave: state.leave,
    inspection: state.inspections,
    opLog: state.opLogs,
    exam: state.exams,
    mrf: state.mrfs,
  };
  const byId = new Map<TimedKind, Map<string, Rec>>();
  const changed = new Set<TimedKind>();
  const recordsOf = (kind: TimedKind): Map<string, Rec> => {
    let records = byId.get(kind);
    if (!records) {
      records = new Map(had[kind].map((record) => [record.id, record]));
      byId.set(kind, records);
    }
    return records;
  };
  /** In its place, or last when it is new. */
  const put = (kind: TimedKind, record: Rec) => {
    recordsOf(kind).set(record.id, record);
    changed.add(kind);
  };
  /** The records new to the phone on this page, by kind. */
  const added = new Map<TimedKind, Set<string>>();
  /** A record new to the phone: it goes in its list by the time it was made (placed). */
  const putNew = (kind: TimedKind, record: Rec) => {
    put(kind, record);
    const ids = added.get(kind) ?? new Set<string>();
    added.set(kind, ids.add(record.id));
  };
  /** The list of a kind as the page leaves it: the one the phone had when nothing of it changed. */
  const listOf = <T extends Rec>(kind: TimedKind) => (changed.has(kind) ? placed(kind, [...recordsOf(kind).values()], added.get(kind)) : had[kind]) as T[];
  const synced: Synced = { ...state.synced };
  const sent: Record<string, string> = { ...r.sent };
  const held = { ...r.held };
  const unconfirmed: Record<string, true> = { ...r.unconfirmed };
  const unreadable = new Set(r.unreadable);
  const unreadableSeq: Record<string, number> = { ...r.unreadableSeq };
  const unreadableIn: Record<string, number> = { ...r.unreadableIn };
  const fresh: ReceiveNotice[] = [];
  let mrfSeq = state.mrfSeq;
  let cursor = r.cursor;
  /**
   * onTop's context, with the phone's exams as the page has left them so far: a completion not taken reopens its line.
   * Never an exam the company holds as it is, its version the one the company confirmed and its key not unconfirmed: a
   * date fixed on it is the company's, and is never taken back.
   */
  const withExams: OnTopContext = {
    ...ctx,
    examOf: (examId) => {
      const exam = recordsOf('exam').get(examId) as AreaExam | undefined;
      const key = `exam:${examId}`;
      return exam && revOf(exam) === synced[key] && unconfirmed[key] !== true ? undefined : exam;
    },
  };

  // 1. The seven kinds, by the table.
  for (const row of rows) {
    cursor = Math.max(cursor, row.seq);
    if (isReferenceRow(row)) continue;
    const { kind, id } = row;
    const key = `${kind}:${id}`;
    const theirs = row.deleted ? null : (readReceived(kind, id, row.data) as Rec | null);
    if (!isTimed(kind) || (!row.deleted && theirs === null)) {
      unreadable.add(key);
      unreadableSeq[key] = row.seq;
      unreadableIn[key] = r.epoch;
      continue;
    }
    unreadable.delete(key);
    delete unreadableSeq[key];
    delete unreadableIn[key];
    const S = synced[key];
    const unproven = unconfirmed[key] === true;
    const mine = recordsOf(kind).get(id);
    const took = () => {
      synced[key] = row.rev;
      delete sent[key];
      delete held[key];
      delete unconfirmed[key];
    };
    const dropped = () => {
      delete synced[key];
      delete sent[key];
      delete held[key];
      delete unconfirmed[key];
    };
    /** One notice for each sentence, the first said first: the notices are kept newest first. */
    const say = (words: readonly string[]) => {
      for (let i = words.length - 1; i >= 0; i--) fresh.push({ id: `${key}@${row.rev}${i ? `#${i + 1}` : ''}`, at: ctx.now, words: words[i] });
    };

    if (theirs === null) {
      if (mine) {
        recordsOf(kind).delete(id);
        changed.add(kind);
        if (revOf(mine) !== S) say([TAKEN_OFF(named(kind, mine, ctx))]);
      }
      dropped();
      continue;
    }

    if (kind === 'mrf') {
      const { number } = theirs as Mrf;
      if (number >= mrfSeq && number - mrfSeq <= REQUEST_NUMBERS_AHEAD) mrfSeq = number + 1;
    }

    if (!mine) {
      // The version the company last confirmed, or else the one this phone sent and has no answer for (the company may
      // have taken it, its answer lost): a key with either and no record was taken off here.
      const base = S ?? r.sent[key];
      if (base !== undefined) {
        // Taken off here. Only a supervisor's company sign-in can take a record off, so on any other phone it is back.
        if (!ctx.supervisor) say([REMOVAL_ONLY_A_SUPERVISOR(namedWithin(kind, theirs, ctx))]);
        else if (row.rev === base) {
          // And the company has not moved: the removal goes in the send, on the version the company holds.
          if (S === undefined) {
            synced[key] = row.rev;
            delete sent[key];
          }
          delete unconfirmed[key];
          continue;
        } else say([REMOVAL_OVERTAKEN(namedWithin(kind, theirs, ctx), ctx.web)]);
      }
      // New to the phone, or taken off here and back: it goes in its list by the time it was made, as it came, so its
      // version is the row's and is never worked out from its content.
      putNew(kind, theirs);
      knownRev(theirs, row.rev);
      took();
      continue;
    }

    const mineRev = revOf(mine);
    if (mineRev === row.rev) {
      // The company holds the phone's version: in step, whatever S said.
      took();
      continue;
    }
    if (!unproven && mineRev === S) {
      // Not changed here: the company's, as it came, its version the row's.
      put(kind, theirs);
      knownRev(theirs, row.rev);
      took();
      continue;
    }
    if (!unproven && row.rev === S) continue; // The company has not moved: it goes in the send.

    // Changed here and at the company, or with no proof of what the company took: what the phone added goes on top.
    const merged = onTop(kind, theirs, mine, withExams);
    const record = merged.record as Rec;
    if (revOf(record) !== mineRev) put(kind, record);
    // A completion made here and not taken took back the date fixed it wrote on its exam.
    if (merged.exam) put('exam', merged.exam);
    took();
    say(merged.words);
  }

  // 2. The four kinds, with the requests and the uses as the page left them. Only an empty page is the end of a read,
  // whatever share of it is of the four kinds, so mergeRows is told: at the end it lets go of the rows passed over in
  // an earlier epoch that the read would have brought.
  const end = rows.length === 0;
  const shifts = listOf<Shift>('shift');
  const opLogs = listOf<OperatingLog>('opLog');
  const mrfs = listOf<Mrf>('mrf');
  const four = mergeRows(
    {
      employees: state.employees,
      equipment: state.equipment,
      areaSheets: state.areaSheets,
      settings: state.settings,
      mrfs,
      opLogs: opLogs.filter((use) => ctx.whose.includes(use.employeeId)),
      synced,
      receiving: { ...r, sent, held, unconfirmed, unreadable: [...unreadable], unreadableSeq, unreadableIn, notices: withNotices(r.notices, fresh, ctx.now) },
    },
    rows.filter(isReferenceRow),
    ctx.now,
    ctx.web,
    end,
  );

  // 3. The cursor, and the catch-up marks: only an empty page is the end of a read.
  return {
    employees: four.employees,
    equipment: four.equipment,
    areaSheets: four.areaSheets,
    settings: four.settings,
    synced: four.synced,
    receiving: {
      ...four.receiving,
      cursor,
      caughtUpAt: end ? ctx.now : r.caughtUpAt,
      wholeAt: end && r.reads >= RECEIVE_READS ? (r.wholeAt ?? ctx.now) : r.wholeAt,
    },
    shifts,
    denied: listOf<DeniedPunch>('denied'),
    leave: listOf<LeaveEntry>('leave'),
    inspections: listOf<Inspection>('inspection'),
    opLogs,
    exams: listOf<AreaExam>('exam'),
    mrfs,
    mrfSeq,
    ownShiftChanged: changed.has('shift') && ctx.whose.some((id) => openShifts(state.shifts, id).join() !== openShifts(shifts, id).join()),
  };
}

/** The merge as the round hands it to the store, which never imports this module. */
export type MergePage = typeof mergePage;

// ---- The four kinds every phone works from ---------------------------------------------------------------

type Obj = Record<string, unknown>;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
/** Text with something in it besides spaces, tabs and line breaks: the server's test too. */
const filled = (v: unknown): v is string => isStr(v) && /[^ \t\n\r\f\v]/.test(v);
const has = (o: Obj, key: string) => Object.prototype.hasOwnProperty.call(o, key);
/** Left out, or there and of the right kind. A field that is null is there. */
const optional = (o: Obj, key: string, ok: (v: unknown) => boolean) => !has(o, key) || ok(o[key]);

const isPoint = (v: unknown) => isObj(v) && isNum(v.lat) && isNum(v.lng) && Math.abs(v.lat) <= 90 && Math.abs(v.lng) <= 180;

function isSite(v: unknown): boolean {
  if (v === null) return true;
  if (!isObj(v) || !isStr(v.name) || !isPoint(v.center) || !isNum(v.radiusM) || v.radiusM <= 0) return false;
  if (!optional(v, 'polygon', (p) => Array.isArray(p) && p.every(isPoint))) return false;
  return optional(v, 'town', (t) => isObj(t) && isStr(t.name) && isPoint(t.center));
}

function isCompany(v: unknown): boolean {
  if (!isObj(v) || !isStr(v.name) || !isStr(v.state)) return false;
  const shaped =
    optional(v, 'place', isStr) &&
    optional(v, 'mineId', isStr) &&
    optional(v, 'logo', (l) => isObj(l) && (l.art === 'us-mine' || isStr(l.uri))) &&
    (!has(v, 'pay') || v.pay === null || isObj(v.pay)) &&
    optional(v, 'timeClock', (t) => t === false) &&
    optional(v, 'payCodes', (codes) => isObj(codes) && Object.values(codes).every(isStr));
  if (!shaped) return false;
  try {
    return checkCompany(v as never) === undefined;
  } catch {
    return false;
  }
}

const SETTINGS_FIELDS = ['company', 'site', 'workweekStartsOn', 'allowSectionAllOk'];

function readSettings(d: Obj): SharedSettings | null {
  if (!SETTINGS_FIELDS.every((f) => has(d, f)) || Object.keys(d).length !== SETTINGS_FIELDS.length) return null;
  const week = d.workweekStartsOn;
  if (!isCompany(d.company) || !isSite(d.site) || !isNum(week) || !Number.isInteger(week) || week < 0 || week > 6 || !isBool(d.allowSectionAllOk)) return null;
  return d as unknown as SharedSettings;
}

function readEmployee(d: Obj): Employee | null {
  const ok =
    filled(d.firstName) &&
    filled(d.lastName) &&
    (d.role === 'employee' || d.role === 'supervisor') &&
    isBool(d.active) &&
    optional(d, 'title', isStr) &&
    optional(d, 'payrollId', isStr);
  return ok ? (d as unknown as Employee) : null;
}

const STATUSES: readonly unknown[] = ['ready', 'defect', 'out_of_service'];

function readEquipment(d: Obj): Equipment | null {
  const ok =
    isStr(d.unit) &&
    isStr(d.make) &&
    isStr(d.model) &&
    (EQUIPMENT_CATEGORIES as readonly unknown[]).includes(d.category) &&
    STATUSES.includes(d.status) &&
    isNum(d.meter) &&
    // From 0 to 10,000,000, as the server checks it: the same rule as a reading typed on the phone.
    isReading(d.meter) &&
    (d.meterUnit === 'hrs' || d.meterUnit === 'mi');
  return ok ? (d as unknown as Equipment) : null;
}

function readSheet(d: Obj): AreaSheet | null {
  const rows = d.rows;
  if (!filled(d.title) || !Array.isArray(rows) || rows.length === 0) return null;
  if (!rows.every((r) => isObj(r) && isStr(r.id) && isStr(r.label))) return null;
  if (new Set(rows.map((r) => (r as Obj).id)).size !== rows.length) return null;
  return isBool(d.active) && optional(d, 'single', isBool) ? (d as unknown as AreaSheet) : null;
}

/**
 * A row's data as the record the phone keeps, or null when this version of the
 * app cannot read it. The checks are the shapes the app's own rules make, and
 * the server holds every writer to the same ones (shared_record_problem), but
 * for the company's pay schedule, mine ID and earning codes, which only the
 * phones and the dashboard's save check. What is kept is the data as it came,
 * so its version stays the server's.
 */
export function readRecord(kind: 'employee', id: string, data: unknown): Employee | null;
export function readRecord(kind: 'equipment', id: string, data: unknown): Equipment | null;
export function readRecord(kind: 'areaSheet', id: string, data: unknown): AreaSheet | null;
export function readRecord(kind: 'settings', id: string, data: unknown): SharedSettings | null;
export function readRecord(kind: ReferenceKind, id: string, data: unknown): Employee | Equipment | AreaSheet | SharedSettings | null;
export function readRecord(kind: ReferenceKind, id: string, data: unknown): Employee | Equipment | AreaSheet | SharedSettings | null {
  if (!isObj(data) || holdsPrivate(data)) return null;
  if (kind === 'settings') return readSettings(data);
  if (data.id !== id) return null;
  if (kind === 'employee') return readEmployee(data);
  if (kind === 'equipment') return readEquipment(data);
  return readSheet(data);
}

/** Three-way: what moved since the base wins; when both moved, the worse of the two. With no base, the worse of the two. */
export function mergeStatus(base: EquipmentStatus | undefined, mine: EquipmentStatus, theirs: EquipmentStatus): EquipmentStatus {
  if (base === undefined) return worseStatus(mine, theirs);
  if (mine === base) return theirs;
  if (theirs === base) return mine;
  return worseStatus(mine, theirs);
}

/** What of the store a page is merged with. */
export interface ReceiveState {
  employees: readonly Employee[];
  equipment: readonly Equipment[];
  areaSheets: readonly AreaSheet[];
  settings: Settings;
  /** The requests the phone holds, as the page left them: a unit is never better than the open ones on it. */
  mrfs: readonly Mrf[];
  opLogs: readonly OperatingLog[];
  synced: Synced;
  receiving: Receiving;
}

/** What a page changes. The store writes all of it in one set. */
export interface Received {
  employees: Employee[];
  equipment: Equipment[];
  areaSheets: AreaSheet[];
  settings: Settings;
  synced: Synced;
  receiving: Receiving;
}

const BOTH_MOVED = (what: string, fields: string, web: boolean) =>
  `Your change to ${what} was not sent: it was changed in the office or on another phone first (${fields}). ${ThisOne(web)} now shows the newer version. Make your change again if it is still wanted.`;
const BOTH_MOVED_AFTER_A_SEND = (what: string, fields: string, web: boolean) =>
  `Your change to ${what} may have reached the company before it was changed in the office or on another phone (${fields}). ${ThisOne(web)} now shows the company’s version: check it, and make your change again if it is missing.`;
const NO_LONGER_A_SUPERVISOR = (what: string, web: boolean) =>
  `Your change to ${what} was not sent: ${thisOne(web)}’s company sign-in is no longer a supervisor’s. ${ThisOne(web)} shows the company’s version.`;
const SHEET_ALREADY_THERE = (area: string, web: boolean) =>
  `The ${area} sheet was already on the company’s list, so ${thisOne(web)} now shows the company’s. Your version was not sent; change it again if it is still wanted.`;
const UNIT_TAKEN_OUT = (unit: string) => `Unit ${unit} was taken out of the fleet. Your change to it was not sent.`;
const UNIT_REMOVAL_OVERTAKEN = (unit: string, web: boolean) =>
  `Taking unit ${unit} out was not sent: the unit changed after ${thisOne(web)} last had it (a checklist, a request or the office). It is back; take it out again if it should go.`;
const REMOVAL_NOT_A_SUPERVISOR = (unit: string, web: boolean) => `Taking unit ${unit} out was not sent: ${thisOne(web)}’s company sign-in is not a supervisor’s. It is back.`;

/**
 * A unit taken out of the fleet that one of the phone's own people has checked out, though the phone never had it (a
 * new phone): what gone keeps of it, made from the use. Its id, and the reading the use began at; for its number, the
 * words the app shows for a unit it does not have. What it is and how it is read are not known: as most units, in
 * hours. Never sent, like everything in gone.
 */
function standIn(use: OperatingLog): Equipment {
  return { id: use.equipmentId, unit: 'a unit no longer in the fleet', category: 'haul_truck', make: '', model: '', status: 'ready', meter: use.startMeter, meterUnit: 'hrs' };
}

/**
 * Merges one page of rows of the four kinds into the phone's records, on the
 * state as it is at that moment, and moves the cursor past the page. An empty
 * page marks the phone caught up. A row this version cannot read is passed
 * over: its key goes on the unreadable list, keeping its row's place and the
 * epoch it was last passed over in, and the phone's copy and version stay as
 * they were. Applying the same page twice changes nothing the second time.
 * At the end of a read (`end`: an empty page), a row passed over in an earlier
 * epoch that did not come in this one leaves the list when the read would have
 * brought it. Every epoch's read begins at or below each listed row's place;
 * every read brings each row of the four kinds after where it began, and a
 * read of every kind with no window each row of the seven this sign-in
 * receives. So such a row did not come because this sign-in no longer receives
 * it. A read with a window, or of the four kinds alone, cannot tell for a row
 * of the seven: it keeps it, with its place, as of this epoch, for the next
 * read that can (a start's, on a phone that has read every kind whole).
 *
 * The rule in one sentence: a person is always the company's version; what the
 * phone has not changed takes the server's version; what it has changed is
 * kept while the server has not moved; when both moved, the server's version
 * stands for a sheet and the settings (the phone says so), and a unit takes
 * the server's version with the phone's status merged three ways and the
 * higher reading. A unit is never better than this phone's own open requests
 * on it. In a browser (`web`) the notices say "this browser" wherever they say
 * "this phone".
 */
export function mergeRows(
  state: ReceiveState,
  rows: readonly ReferenceRow[],
  now: number,
  web = false,
  /** The page is empty, so the read is at its end. mergePage says it of its whole page, which may hold rows of the seven kinds only. */
  end = rows.length === 0,
): Received {
  const r = state.receiving;
  const supervisor = r.role === 'supervisor';
  const people = new Map(state.employees.map((e) => [e.id, e]));
  const fleet = new Map(state.equipment.map((e) => [e.id, e]));
  const sheets = new Map(state.areaSheets.map((s) => [s.id, s]));
  let settings = state.settings;
  const synced: Synced = { ...state.synced };
  const sent: Record<string, string> = { ...r.sent };
  const units: Record<string, UnitBase> = { ...r.units };
  const held = { ...r.held };
  const gone = { ...r.gone };
  const unreadable = new Set(r.unreadable);
  const unreadableSeq: Record<string, number> = { ...r.unreadableSeq };
  const unreadableIn: Record<string, number> = { ...r.unreadableIn };
  const fresh: ReceiveNotice[] = [];
  let cursor = r.cursor;

  for (const row of rows) {
    cursor = Math.max(cursor, row.seq);
    const key = `${row.kind}:${row.id}`;
    const theirs = row.deleted ? null : readRecord(row.kind, row.id, row.data);
    if (!row.deleted && theirs === null) {
      unreadable.add(key);
      unreadableSeq[key] = row.seq;
      unreadableIn[key] = r.epoch;
      continue;
    }
    unreadable.delete(key);
    delete unreadableSeq[key];
    delete unreadableIn[key];
    const S = synced[key];
    const took = () => {
      synced[key] = row.rev;
      delete sent[key];
      delete held[key];
    };
    const dropped = () => {
      delete synced[key];
      delete sent[key];
      delete held[key];
    };
    const say = (words: string) => fresh.push({ id: `${key}@${row.rev}`, at: now, words });

    if (row.kind === 'employee') {
      if (theirs === null) {
        people.delete(row.id);
        dropped();
      } else {
        people.set(row.id, supervisor ? (theirs as Employee) : withoutPayrollId(theirs as Employee));
        took();
      }
      continue;
    }

    if (row.kind === 'areaSheet' || row.kind === 'settings') {
      const mine: object | undefined = row.kind === 'areaSheet' ? sheets.get(row.id) : sharedSettings(settings);
      const what = row.kind === 'settings' ? 'the company settings' : `the ${(mine as AreaSheet | undefined)?.title ?? (theirs as AreaSheet | null)?.title ?? ''} sheet`;
      const take = (record: object) => {
        if (row.kind === 'areaSheet') {
          sheets.set(row.id, record as AreaSheet);
        } else {
          const company = record as SharedSettings;
          // A company with no site never takes a pin off a supervisor's phone: the pin goes to the company.
          const site = company.site === null && supervisor && settings.site ? settings.site : company.site;
          settings = { ...settings, ...company, site };
        }
        took();
      };
      if (theirs === null) {
        // The app never takes a sheet or the settings off; the company can.
        if (row.kind === 'areaSheet') sheets.delete(row.id);
        dropped();
        continue;
      }
      if (!mine || (row.kind === 'settings' && S === undefined)) {
        // Nothing here, or settings the server never had from this phone: the company's, quietly.
        take(theirs);
        continue;
      }
      const mineRev = revOf(mine);
      if (S === undefined) {
        // A sheet typed under a name the company already has.
        if (supervisor && mineRev !== row.rev) say(SHEET_ALREADY_THERE((mine as AreaSheet).title, web));
        take(theirs);
        continue;
      }
      if (mineRev === S) {
        take(theirs);
        continue;
      }
      // Changed here.
      if (!supervisor) {
        if (mineRev !== row.rev) say(NO_LONGER_A_SUPERVISOR(what, web));
        take(theirs);
        continue;
      }
      if (row.rev === S) continue; // The server has not moved: it goes in the send.
      if (row.rev === mineRev || row.rev === sent[key]) {
        // Its own write coming back, whose answer was lost.
        synced[key] = row.rev;
        delete sent[key];
        delete held[key];
        continue;
      }
      const fields = listed(changedFields(row.kind, mine, theirs));
      say(sent[key] ? BOTH_MOVED_AFTER_A_SEND(what, fields, web) : BOTH_MOVED(what, fields, web));
      take(theirs);
      continue;
    }

    // A unit.
    const mine = fleet.get(row.id);
    if (theirs === null) {
      const inUse = state.opLogs.find((l) => l.equipmentId === row.id && l.endAt === undefined);
      if (mine) {
        fleet.delete(row.id);
        if (inUse) gone[row.id] = mine;
        if (S === undefined || revOf(mine) !== S) say(UNIT_TAKEN_OUT(mine.unit));
      } else if (inUse && !gone[row.id]) {
        // A unit this phone never had (a new phone), checked out by one of its own people: a stand-in, so the use can be
        // seen and ended, and signing out waits for it.
        gone[row.id] = standIn(inUse);
      }
      delete units[row.id];
      dropped();
      continue;
    }
    const server = theirs as Equipment;
    const base = (): UnitBase => ({ status: server.status, meter: server.meter });
    let next: Equipment | undefined;
    if (!mine) {
      // Taken out here: the server confirmed a version of it, or took the one this phone sent and its answer was lost.
      const was = S ?? sent[key];
      if (was !== undefined && supervisor && row.rev === was) {
        // And the server has not moved: the removal goes, on the version the server holds.
        if (S === undefined) {
          synced[key] = row.rev;
          delete sent[key];
          units[row.id] = base();
        }
        continue;
      }
      if (was !== undefined) say(supervisor ? UNIT_REMOVAL_OVERTAKEN(server.unit, web) : REMOVAL_NOT_A_SUPERVISOR(server.unit, web));
      next = server;
      took();
      units[row.id] = base();
    } else if (S === undefined) {
      next = { ...server, status: mergeStatus(undefined, mine.status, server.status), meter: Math.max(mine.meter, server.meter) };
      took();
      units[row.id] = base();
    } else if (revOf(mine) === S) {
      next = server;
      took();
      units[row.id] = base();
    } else if (row.rev === S) {
      next = mine; // The server has not moved: it goes in the send.
    } else if (row.rev === revOf(mine) || row.rev === sent[key]) {
      next = mine;
      synced[key] = row.rev;
      delete sent[key];
      delete held[key];
      units[row.id] = base();
    } else {
      next = { ...server, status: mergeStatus(units[row.id]?.status, mine.status, server.status), meter: Math.max(mine.meter, server.meter) };
      took();
      units[row.id] = base();
    }
    // Never better than this phone's own open requests on it: a raise goes to the company in the send.
    const floor = statusFromRequests(row.id, state.mrfs);
    if (worseStatus(next.status, floor) !== next.status) next = { ...next, status: floor };
    fleet.set(row.id, next);
  }

  // At the end of a read, what was last passed over in an earlier epoch and did not come in this one leaves the list,
  // with its place and its epoch, when this read would have brought it. Every read brings each row of the four kinds
  // after where it began; only a read of every kind with no window brings each row of the seven this sign-in receives,
  // and an epoch's first such read is a start's, on a phone that has read every kind whole (wholeAt). A read with a
  // window, or of the four kinds alone, cannot tell for a row of the seven: it keeps it, as of this epoch, so no later
  // read of the epoch, which goes on from the cursor above it, lets it go. One with no epoch noted counts as lower than any.
  if (end) {
    const tells = r.reads >= RECEIVE_READS && r.wholeAt !== null;
    for (const key of [...unreadable]) {
      if ((unreadableIn[key] ?? -1) >= r.epoch) continue;
      if (!tells && !isReference(key.slice(0, key.indexOf(':')))) {
        unreadableIn[key] = r.epoch;
        continue;
      }
      unreadable.delete(key);
      delete unreadableSeq[key];
      delete unreadableIn[key];
    }
  }

  // A page with no row of these kinds changes none of their lists: the same arrays, so nothing redraws for them.
  const none = rows.length === 0;
  return {
    employees: none ? (state.employees as Employee[]) : [...people.values()],
    equipment: none ? (state.equipment as Equipment[]) : [...fleet.values()],
    areaSheets: none ? (state.areaSheets as AreaSheet[]) : [...sheets.values()],
    settings,
    synced,
    receiving: {
      ...r,
      cursor,
      caughtUpAt: end ? now : r.caughtUpAt,
      sent,
      units,
      held,
      gone,
      unreadable: [...unreadable],
      unreadableSeq,
      unreadableIn,
      notices: withNotices(r.notices, fresh, now),
    },
  };
}
