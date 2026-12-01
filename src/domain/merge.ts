import type { TimedKind } from './keep';
import { onTop, type OnTopContext } from './onTop';
import { isReferenceRow, mergeRows, readRecord, RECEIVE_READS, withNotices, type Received, type ReceiveNotice, type ReceiveState } from './receive';
import { holdsPrivate, isObj, problemWith } from './recordShape';
import { REFERENCE_KINDS, revOf, type ReceivedRow, type ReferenceKind, type SyncKind, type Synced } from './sync';
import type { AreaExam, DeniedPunch, Inspection, LeaveEntry, Mrf, OperatingLog, Shift } from './types';
import { fmtDate, fmtTime } from '../util/format';

/**
 * Merging a page of every kind of record a phone receives from its company
 * (docs/superpowers/specs/2026-11-30-records-reach-phones-design.md, section 4),
 * in this order:
 *
 * 1. The seven kinds a person makes (shifts, turned-down punches, paid leave,
 *    checklists, equipment use, exams and requests), by the table below.
 * 2. The four kinds every phone works from, by mergeRows, given the requests as
 *    the page left them, so a completion and the unit it lowers on one page leave
 *    the unit lowered, and given only the open uses of the phone's person, so a
 *    unit taken out of the fleet is kept to end a use only when the use is theirs.
 * 3. The cursor is the highest seq of every row of the page. Only an empty page
 *    marks the phone caught up, and whole only while it reads every kind.
 *
 * The table. L is the phone's record, S the version the company last confirmed
 * (synced) and R the row. "Changed here" is revOf(L) !== S.
 *
 * - R deleted: L and S go. If L was changed here, the phone says so.
 * - R live, no L, no S: L = R.
 * - R live, no L, S there (taken off here): on a supervisor's phone with
 *   R.rev === S the removal still goes. Otherwise L = R, and the phone says so.
 * - R live, L not changed here: L = R.
 * - R live, L changed here, R.rev === S: L is kept, and it is sent.
 * - R live, L changed here and R moved, or L never confirmed: L is what onTop
 *   makes of the two, with its words, and S is R's version, so what the phone
 *   added goes to the company on top of the version it was put on.
 *
 * A key in `unconfirmed` is no proof the company holds S: with L and R both
 * there and not the same, it goes through onTop whatever S says. It leaves
 * `unconfirmed` once merged, and when R.rev === S or R is deleted. Every key the
 * merge takes or drops loses its sent mark and its hold. A row this version
 * cannot read is passed over: its key goes on the unreadable list, and the
 * phone's copy and version stay as they were. Applying the same page twice
 * changes nothing the second time.
 *
 * Nothing private is written: what comes back is the eleven kinds' lists (the
 * settings with their four shared fields as the company has them, and the
 * phone's own as they were), synced, receiving and the next request number. It
 * has no way to hand back an account, an hourly rate or a session.
 *
 * Pure. Folded: code every build carries never imports it (its types aside).
 */

/** Whose phone it is and how it names people and units (onTop's), and the time of the merge. */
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
  /** The open shift of the phone's person is not the record it was: it was taken, changed or closed. The reminders are then handed over again. */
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

/** A record in the paper's words, as it starts a sentence. */
function named(kind: TimedKind, record: object, ctx: OnTopContext): string {
  switch (kind) {
    case 'shift': {
      const shift = record as Shift;
      return `${ctx.nameOf(shift.employeeId)}’s shift on ${fmtDate(shift.clockIn.at)}`;
    }
    case 'denied': {
      const punch = record as DeniedPunch;
      return `The turned-down punch at ${fmtTime(punch.at)} on ${fmtDate(punch.at)}`;
    }
    case 'leave': {
      const entry = record as LeaveEntry;
      return `${ctx.nameOf(entry.employeeId)}’s paid leave on ${fmtDate(entry.day)}`;
    }
    case 'inspection': {
      const checklist = record as Inspection;
      return `The equipment checklist for ${ctx.unitOf(checklist.equipmentId)} on ${fmtDate(checklist.submittedAt)}`;
    }
    case 'opLog': {
      const use = record as OperatingLog;
      return `The use of ${ctx.unitOf(use.equipmentId)} on ${fmtDate(use.startAt)}`;
    }
    case 'exam': {
      const exam = record as AreaExam;
      return `The pre shift exam of ${exam.area} on ${fmtDate(exam.submittedAt)}`;
    }
    case 'mrf':
      return `Request #${(record as Mrf).number}`;
  }
}

/** The same inside a sentence: "the equipment checklist for…", "request #1042". A person's name keeps its capital. */
function namedWithin(kind: TimedKind, record: object, ctx: OnTopContext): string {
  const what = named(kind, record, ctx);
  return kind === 'shift' || kind === 'leave' ? what : what.charAt(0).toLowerCase() + what.slice(1);
}

const TAKEN_OFF = (what: string) => `${what} was taken off by a supervisor. Your change to it was not sent.`;
const REMOVAL_OVERTAKEN = (what: string) =>
  `Taking off ${what} was not sent: it changed after this phone last had it. It is back; take it off again if it should go.`;

/**
 * A request number that comes moves the phone's own past it only when it is no more than this far ahead, so the
 * phone never gives out a number it has seen. One further on is not a number the crew gave out, and never moves it.
 */
const REQUEST_NUMBERS_AHEAD = 10_000;

/** A person's shifts that have no clock-out, each with its version. */
const openShifts = (shifts: readonly Shift[], employeeId: string) =>
  shifts.filter((s) => s.employeeId === employeeId && !s.clockOut).map((s) => `${s.id}@${revOf(s)}`);

type Rec = { id: string };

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
  /** The list of a kind as the page leaves it: the one the phone had when nothing of it changed. */
  const listOf = <T extends Rec>(kind: TimedKind) => (changed.has(kind) ? [...recordsOf(kind).values()] : had[kind]) as T[];
  const synced: Synced = { ...state.synced };
  const sent: Record<string, string> = { ...r.sent };
  const held = { ...r.held };
  const unconfirmed: Record<string, true> = { ...r.unconfirmed };
  const unreadable = new Set(r.unreadable);
  const fresh: ReceiveNotice[] = [];
  let mrfSeq = state.mrfSeq;
  let cursor = r.cursor;

  // 1. The seven kinds, by the table.
  for (const row of rows) {
    cursor = Math.max(cursor, row.seq);
    if (isReferenceRow(row)) continue;
    const { kind, id } = row;
    const key = `${kind}:${id}`;
    const theirs = row.deleted ? null : (readReceived(kind, id, row.data) as Rec | null);
    if (!isTimed(kind) || (!row.deleted && theirs === null)) {
      unreadable.add(key);
      continue;
    }
    unreadable.delete(key);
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
      if (S !== undefined) {
        if (ctx.supervisor && row.rev === S) {
          // Taken off here, and the company has not moved: the removal goes in the send.
          delete unconfirmed[key];
          continue;
        }
        say([REMOVAL_OVERTAKEN(namedWithin(kind, theirs, ctx))]);
      }
      put(kind, theirs);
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
      put(kind, theirs);
      took();
      continue;
    }
    if (!unproven && row.rev === S) continue; // The company has not moved: it goes in the send.

    // Changed here and at the company, or with no proof of what the company took: what the phone added goes on top.
    const merged = onTop(kind, theirs, mine, ctx);
    const record = merged.record as Rec;
    if (revOf(record) !== mineRev) put(kind, record);
    took();
    say(merged.words);
  }

  // 2. The four kinds, with the requests and the uses as the page left them.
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
      opLogs: ctx.me === null ? [] : opLogs.filter((use) => use.employeeId === ctx.me),
      synced,
      receiving: { ...r, sent, held, unconfirmed, unreadable: [...unreadable], notices: withNotices(r.notices, fresh, ctx.now) },
    },
    rows.filter(isReferenceRow),
    ctx.now,
  );

  // 3. The cursor, and the catch-up marks: only an empty page is the end of a read.
  const end = rows.length === 0;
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
    ownShiftChanged: ctx.me !== null && changed.has('shift') && openShifts(state.shifts, ctx.me).join() !== openShifts(shifts, ctx.me).join(),
  };
}

/** The merge as the round hands it to the store, which never imports this module. */
export type MergePage = typeof mergePage;
