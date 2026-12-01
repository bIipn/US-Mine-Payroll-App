import type { PersonName } from './roster';
import { REFERENCE_KINDS, revOf, stableJson, type HeldReason, type ReceivedRow, type ReferenceKind, type Standing, type Synced } from './sync';
import type { AreaSheet, DeniedPunch, Employee, Equipment, EquipmentCategory, EquipmentStatus, LeaveEntry, Mrf, Role, Shift } from './types';
import { fmtDate } from '../util/format';

export { REFERENCE_KINDS } from './sync';
export type { HeldReason, ReceivedRow, ReferenceKind, Standing } from './sync';

/**
 * What a phone connected to its company keeps about receiving from it
 * (`Receiving`), who its company sign-in is to the company (standingChange,
 * signInGone), a unit's status by the requests open on it, and what the phone
 * says of what the company did not take. Code every build carries reads these.
 *
 * The merge of a page of the company's records, and the reading of a row, are
 * src/domain/merge.ts's. Only a build that connects carries them: the round
 * hands them to the store from src/services/receiver.ts.
 *
 * Pure: no store, no React Native.
 */

export interface ReceiveNotice {
  id: string;
  at: number;
  words: string;
  seen?: true;
}

/** A unit's status and reading as the server last had them. */
export interface UnitBase {
  status: EquipmentStatus;
  meter: number;
}

/**
 * The read that hands over every kind of record, as `Receiving.reads` numbers
 * them: 1 is the read of the four kinds (read_shared_records), 2 every kind's.
 */
export const RECEIVE_READS = 2;

/** What a connected phone keeps about receiving from its company. */
export interface Receiving {
  /** The company this is about. Equals syncedWith. */
  company: string;
  /** Raised each time the cursor is put back; a page read under another epoch is not applied. */
  epoch: number;
  /** Every row of the read in use (`reads`) with a seq up to here is merged or passed over (`unreadable`). */
  cursor: number;
  /** Which read the cursor was built with: 1 the four kinds', `RECEIVE_READS` every kind's. A fresh one starts at 1. */
  reads: number;
  /** The last time a read reached an empty page; null until the first. */
  caughtUpAt: number | null;
  /**
   * When the phone first read every kind to an empty page under `reads` 2; null before, and null again when a change
   * of the sign-in's role, person or personFrom reads everything from 0.
   */
  wholeAt: number | null;
  /**
   * Where the phone's records of other people now start, as the last trim left them (src/domain/keep.ts); null until one
   * has run since the read last began from 0. It never moves earlier within that read.
   */
  keptFrom: number | null;
  /** Rows a page asks for: 200 to start, halved after a page that timed out, doubled after a quick one. */
  pageSize: number;
  /** Who this phone's sign-in is to the company, as the last standing read found. Written only by standingChange and signInGone. */
  role: Role | 'none' | null;
  /** The name on this phone's sign-in row, from the same read. */
  name: PersonName | null;
  /**
   * The app's person that row is for (roster.employee_id), and from when its account reads that person's time
   * (roster.person_from), from the same read: null until a read gives them. Written only by standingChange, which
   * reads everything again when either changes, and by signInGone, which forgets them with a deleted sign-in. Who
   * the phone opens and whose account it holds go by the name.
   */
  person: string | null;
  personFrom: string | null;
  /** A change sent, of any kind, whose answer has not been read: key -> the rev sent. */
  sent: Readonly<Record<string, string>>;
  /** Each unit's status and reading as the server last had them, in step with synced: the base of the status merge. */
  units: Readonly<Record<string, UnitBase>>;
  /** Keys of rows passed over because this version of the app cannot read them. */
  unreadable: readonly string[];
  /**
   * Where each row on `unreadable` was passed over on the company's list: its `seq`. At each start the read goes
   * back to just below the first of them (`readUnreadableAgain`), so every row passed over comes again, with every
   * change after it. 0 where that is not known: read again from the start.
   */
  unreadableSeq: Readonly<Record<string, number>>;
  /**
   * The epoch each row on `unreadable` was last passed over in. Every epoch's read begins at or below each listed
   * row's place, so at the empty page that ends a read that would have brought it (any read, for a row of the four
   * kinds; a read of every kind with no window, for a row of the seven), a row last passed over in an earlier epoch
   * that did not come is one this sign-in no longer receives. It leaves the list then (src/domain/merge.ts). A read
   * with a window, or of the four kinds alone, cannot tell for a row of the seven, and keeps it as of its own epoch.
   * −1 where it is not known (the version 13 step): lower than any epoch.
   */
  unreadableIn: Readonly<Record<string, number>>;
  /** Changes the server would not take from this phone's sign-in: key -> the rev it refused and why; `seen` once Done was tapped. */
  held: Readonly<Record<string, { rev: string; reason: HeldReason; seen?: true }>>;
  /**
   * Keys of the seven kinds a person makes whose `synced` entry is no proof the company holds that
   * version: builds before version 11 counted some refusals of those kinds as sent.
   */
  unconfirmed: Readonly<Record<string, true>>;
  /** Units taken out of the fleet while this phone has one checked out: kept to end the use, never sent. */
  gone: Readonly<Record<string, Equipment>>;
  /** What of a person's change the company did not take, newest first, at most 20, none older than 30 days. */
  notices: readonly ReceiveNotice[];
}

/** Where a phone starts: the four kinds first (`reads` 1), which open the account, and nothing read yet. */
export function freshReceiving(company: string, role: Role | null = null): Receiving {
  return {
    company,
    epoch: 1,
    cursor: 0,
    reads: 1,
    caughtUpAt: null,
    wholeAt: null,
    keptFrom: null,
    pageSize: 200,
    role,
    name: null,
    person: null,
    personFrom: null,
    sent: {},
    units: {},
    unreadable: [],
    unreadableSeq: {},
    unreadableIn: {},
    held: {},
    unconfirmed: {},
    gone: {},
    notices: [],
  };
}

// ---- Every type of machine ---------------------------------------------------------------------------

/** Every type of machine the app has. */
export const EQUIPMENT_CATEGORIES = [
  'loader',
  'haul_truck',
  'excavator',
  'dozer',
  'grader',
  'water_truck',
  'skid_steer',
  'forklift',
  'light_vehicle',
] as const satisfies readonly EquipmentCategory[];
// The compiler fails here when EquipmentCategory gains a type this list lacks.
type Unlisted = Exclude<EquipmentCategory, (typeof EQUIPMENT_CATEGORIES)[number]>;
const everyCategoryListed: [Unlisted] extends [never] ? true : Unlisted = true;
void everyCategoryListed;

// ---- A unit's status ------------------------------------------------------------------------------------

const RANK: Record<EquipmentStatus, number> = { ready: 0, defect: 1, out_of_service: 2 };

/** out_of_service, then defect, then ready. */
export function worseStatus(a: EquipmentStatus, b: EquipmentStatus): EquipmentStatus {
  return RANK[a] >= RANK[b] ? a : b;
}

/** A unit's status from the requests open on it: a red-tag request keeps it out of service, any other keeps it at a defect. */
export function statusFromRequests(equipmentId: string, mrfs: readonly Mrf[]): EquipmentStatus {
  const open = mrfs.filter((m) => m.equipmentId === equipmentId && m.status !== 'completed');
  if (open.some((m) => m.taggedOut)) return 'out_of_service';
  return open.length > 0 ? 'defect' : 'ready';
}

// ---- What changed, in the dashboard's words ------------------------------------------------------------

/** What each field of a record is called on the dashboard's pages. */
const FIELD_WORDS: Record<string, Record<string, string>> = {
  equipment: {
    unit: 'unit number', category: 'type', make: 'make', model: 'model', status: 'status', meter: 'last reading', meterUnit: 'hours or miles',
  },
  areaSheet: { title: 'name', rows: 'lines', active: 'whether it is in use', single: 'columns' },
  settings: { site: 'clock-in site', workweekStartsOn: 'workweek', allowSectionAllOk: '“Rest are OK” switch' },
};

const COMPANY_WORDS: Record<string, string> = {
  name: 'company name', state: 'state', place: 'place', mineId: 'mine ID', logo: 'logo', pay: 'pay schedule', timeClock: 'time clock', payCodes: 'earning codes',
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: Obj, key: string) => Object.prototype.hasOwnProperty.call(o, key);
const asObj = (v: unknown): Obj => (isObj(v) ? v : {});
const differs = (a: unknown, b: unknown) => stableJson(a ?? null) !== stableJson(b ?? null);

/** The fields that are not the same in two versions of a record, by the name the dashboard gives them. */
export function changedFields(kind: string, before: unknown, after: unknown): string[] {
  const [was, now] = [asObj(before), asObj(after)];
  const words = FIELD_WORDS[kind] ?? {};
  const out: string[] = [];
  for (const field of [...new Set([...Object.keys(was), ...Object.keys(now)])].sort()) {
    if (field === 'id' || !differs(was[field], now[field])) continue;
    if (kind === 'settings' && field === 'company') {
      const [a, b] = [asObj(was.company), asObj(now.company)];
      for (const part of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
        if (differs(a[part], b[part])) out.push(COMPANY_WORDS[part] ?? part);
      }
      continue;
    }
    out.push(words[field] ?? field);
  }
  return out;
}

/** "a", "a and b", "a, b and c". */
export const listed = (words: readonly string[]) => (words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

// ---- What the phone says ---------------------------------------------------------------------------

const MAX_NOTICES = 20;
const NOTICE_DAYS = 30;
const DAY_MS = 86_400_000;

/** Newest first, at most 20, none older than 30 days. */
function keptNotices(notices: readonly ReceiveNotice[], now: number): ReceiveNotice[] {
  return notices.filter((n) => n.at >= now - NOTICE_DAYS * DAY_MS).slice(0, MAX_NOTICES);
}

/** The notices with new ones put first (the last of `fresh` is the newest), kept to 20 and to 30 days. */
export function withNotices(notices: readonly ReceiveNotice[], fresh: readonly ReceiveNotice[], now: number): ReceiveNotice[] {
  return keptNotices([...[...fresh].reverse(), ...notices], now);
}

/**
 * What the phone says when the company kept a unit at the floor its open requests set. `sent` is the status this
 * phone sent, when it knows it: worse than the floor, it was a raise the company did not take, since nothing open
 * there backs it; otherwise the phone lowered it, and a request still open keeps it at the floor. A floor of ready
 * holds nothing open, so it is only ever a raise not taken: with none to name there is nothing to say (null), and
 * the unit shows ready here and at the company. In a browser (`web`) the words speak of the browser, never the phone.
 */
export function floorWords(unit: string, floor: EquipmentStatus, sent?: EquipmentStatus, web = false): string | null {
  if (sent !== undefined && RANK[sent] > RANK[floor]) {
    return `Unit ${unit} was not marked ${sent === 'out_of_service' ? 'red tagged' : 'for a defect'} at the company: nothing open there backs it. ${web ? 'This browser' : 'This phone'} shows the company’s status.`;
  }
  if (floor === 'ready') return null;
  return `Unit ${unit} stays ${floor === 'out_of_service' ? 'red tagged' : 'marked for a defect'}: a maintenance request on it is still open with the company.`;
}

/** A person without a payroll ID: how a phone whose sign-in is not a supervisor's keeps them. */
export function withoutPayrollId(person: Employee): Employee {
  if (!has(person as unknown as Obj, 'payrollId')) return person;
  const { payrollId: _, ...rest } = person;
  return rest;
}

/** A row of one of the four kinds every phone works from: what mergeRows takes. */
export type ReferenceRow = ReceivedRow & { kind: ReferenceKind };

/** Whether a row is of the four kinds. A row of the seven kinds a person makes is not for mergeRows. */
export function isReferenceRow(row: ReceivedRow): row is ReferenceRow {
  return (REFERENCE_KINDS as readonly string[]).includes(row.kind);
}

// ---- Who the phone is to the company ------------------------------------------------------------------

/** Every payroll ID off, the same list back when there is none. */
function withoutPayrollIds(people: readonly Employee[]): readonly Employee[] {
  return people.some((p) => p.payrollId !== undefined || has(p as unknown as Obj, 'payrollId')) ? people.map(withoutPayrollId) : people;
}

/** What of the store a change of standing reads, and what it hands back. A list nothing was taken from is the same object as before. */
export interface StandingState {
  employees: readonly Employee[];
  shifts: readonly Shift[];
  denied: readonly DeniedPunch[];
  leave: readonly LeaveEntry[];
  synced: Synced;
  receiving: Receiving;
}

/**
 * The hours a phone may no longer read, taken off it: the shifts, turned-down
 * punches and paid leave of anyone but the phone's own people (`whose`), each
 * only when it is in step with the company. The phone's own people are the
 * person its sign-in is for and the person signed in on it, whichever are
 * known: someone else signed in, with an account left from before one person
 * per phone, may be on the clock here, and clocks out and starts lunch on the
 * shift this phone holds. In step: the version here is the one the company
 * confirmed, the change is not held, and its key is not unconfirmed. Anything
 * else stays, because it waits to be sent, is held, or the phone cannot tell
 * yet whether the company has it. A record goes with its synced entry and its
 * sent mark, so no deletion is worked out for it: the company keeps it. Their
 * own stay, an open shift among them, and with neither person known nothing
 * goes. Checklists, uses, exams and requests are not touched here.
 */
function withoutOthersHours(state: StandingState, whose: readonly string[]): Pick<StandingState, 'shifts' | 'denied' | 'leave' | 'synced' | 'receiving'> {
  const { shifts, denied, leave, synced, receiving } = state;
  if (!whose.length) return { shifts, denied, leave, synced, receiving };
  const gone = new Set<string>();
  const left = <T extends { id: string; employeeId: string }>(kind: 'shift' | 'denied' | 'leave', list: readonly T[]): readonly T[] => {
    const kept = list.filter((record) => {
      if (whose.includes(record.employeeId)) return true;
      const key = `${kind}:${record.id}`;
      const inStep = revOf(record) === synced[key] && receiving.held[key] === undefined && receiving.unconfirmed[key] === undefined;
      if (inStep) gone.add(key);
      return !inStep;
    });
    return kept.length === list.length ? list : kept;
  };
  const next = { shifts: left('shift', shifts), denied: left('denied', denied), leave: left('leave', leave) };
  if (!gone.size) return { ...next, synced, receiving };
  const confirmed = { ...synced };
  const sent = { ...receiving.sent };
  for (const key of gone) {
    delete confirmed[key];
    delete sent[key];
  }
  return { ...next, synced: confirmed, receiving: { ...receiving, sent } };
}

/**
 * What a phone does with the standing it read: its sign-in's own row of the
 * roster (null: not on the roster). The only writer of receiving.role,
 * receiving.name, receiving.person and receiving.personFrom. At every answer
 * that is not a supervisor's (crew, or off the roster), every payroll ID comes
 * off, and so do other people's hours that are in step with the company
 * (withoutOthersHours; `whose` are the phone's own people, the person its
 * sign-in is for and the person signed in on it, none when neither is known): a
 * crew read brings no other person's hours, so the next answer finds nothing
 * more to take. A change of the role, of the person the sign-in's row is for or
 * of from when it reads that person's time reads everything again under a new
 * epoch: the crew-phone rule puts the company's version back over a
 * supervisor's edit not yet sent, a new supervisor's phone gets the people
 * whole, and a new link or a supervisor's Show earlier hours brings what the
 * person may now read; the phone has then not read every kind to the end
 * (wholeAt). A new supervisor's held changes go again, every one; at a change
 * of the person, whatever the role, work on a request the company turned down
 * as another person's (not_yours) goes once more: the server follows the link
 * only for a request, and goes by the account that sent it for every other
 * kind, so those stay held. A change of personFrom alone lets go of nothing
 * held.
 */
export function standingChange(state: StandingState, standing: Standing | null, whose: readonly string[]): StandingState {
  const r = state.receiving;
  if (standing === null) {
    const left = withoutOthersHours(state, whose);
    return { ...left, employees: withoutPayrollIds(state.employees), receiving: { ...left.receiving, role: 'none' } };
  }
  const { employees, shifts, denied, leave, synced } = state;
  const { role, name, person, personFrom } = standing;
  const linkHeld = (key: string, h: { reason: HeldReason }) => h.reason === 'not_yours' && key.startsWith('mrf:');
  const held = person === r.person ? r.held : Object.fromEntries(Object.entries(r.held).filter(([key, h]) => !linkHeld(key, h)));
  const kept: Receiving = { ...r, role, name, person, personFrom, held };
  // Read again from 0: not whole yet, and where the phone's records start is noted anew by the trim that ends the read.
  const next: Receiving =
    role === r.role && person === r.person && personFrom === r.personFrom ? kept : { ...kept, epoch: r.epoch + 1, cursor: 0, wholeAt: null, keptFrom: null };
  if (role === 'employee') return { ...withoutOthersHours({ ...state, receiving: next }, whose), employees: withoutPayrollIds(employees) };
  return { employees, shifts, denied, leave, synced, receiving: role === r.role ? next : { ...next, held: {} } };
}

/**
 * The phone's own company sign-in was deleted: who it was to the company is forgotten, as for a sign-in
 * taken off the roster, and its name with it, so nothing on the phone goes by the name of a sign-in that
 * is gone (the next account made here among it), and so are the person its row was for and from when.
 * Payroll IDs go too: no sign-in here is a supervisor's. So do other people's hours that are in step with
 * the company, as for a sign-in off the roster; `whose` are who the sign-in was for and the person signed
 * in on the phone, whichever are known.
 */
export function signInGone(state: StandingState, whose: readonly string[]): StandingState {
  const left = withoutOthersHours(state, whose);
  return {
    ...left,
    employees: withoutPayrollIds(state.employees),
    receiving: { ...left.receiving, role: 'none', name: null, person: null, personFrom: null },
  };
}

// ---- What the company did not take, in words ------------------------------------------------------------

const fullName = (people: readonly Employee[], id: string | undefined) => {
  const p = people.find((e) => e.id === id);
  return p ? `${p.firstName} ${p.lastName}` : 'someone';
};

/**
 * What a change the company did not take from this phone's sign-in is, the way
 * the person knows it, and why, with what to do: for the list on More. Work on
 * a request turned down as another person's came from a sign-in the company
 * has not linked to the person the request is assigned to.
 */
export function notTakenWords(
  change: { kind: string; id: string },
  /**
   * Why the company did not take it: the server's reason, or `off_roster` for a sign-in the company took off
   * its roster, from which it takes nothing.
   */
  reason: HeldReason | 'off_roster',
  data: {
    employees: readonly Employee[];
    equipment: readonly Equipment[];
    areaSheets: readonly AreaSheet[];
    leave: readonly { id: string; employeeId: string; day: number }[];
    shifts: readonly { id: string; employeeId: string; clockIn: { at: number } }[];
    mrfs: readonly Mrf[];
  },
): { what: string; why: string } {
  const { employees } = data;
  let what: string;
  switch (change.kind) {
    case 'leave': {
      const entry = data.leave.find((l) => l.id === change.id);
      what = entry ? `Paid leave for ${fullName(employees, entry.employeeId)} on ${fmtDate(entry.day)}` : 'Paid leave taken off';
      break;
    }
    case 'shift': {
      const shift = data.shifts.find((s) => s.id === change.id);
      what = shift ? `A correction to ${fullName(employees, shift.employeeId)}’s shift on ${fmtDate(shift.clockIn.at)}` : 'A shift taken off';
      break;
    }
    case 'mrf': {
      const mrf = data.mrfs.find((m) => m.id === change.id);
      what = mrf ? `Request #${mrf.number}${mrf.assignedTo ? ` assigned to ${fullName(employees, mrf.assignedTo)}` : ''}` : 'A maintenance request taken off';
      break;
    }
    case 'equipment':
      what = `Unit ${data.equipment.find((e) => e.id === change.id)?.unit ?? change.id}`;
      break;
    case 'areaSheet':
      what = `The ${data.areaSheets.find((s) => s.id === change.id)?.title ?? change.id} sheet`;
      break;
    case 'settings':
      what = 'The company settings';
      break;
    case 'exam':
      what = 'A pre shift exam';
      break;
    case 'inspection':
      what = 'An equipment checklist';
      break;
    case 'opLog':
      what = 'The use of a unit';
      break;
    default:
      what = 'A turned-down punch';
  }
  const why =
    reason === 'off_roster'
      ? 'The company’s server takes nothing from a sign-in off its roster.'
      : reason === 'supervisor_only'
        ? 'Only a supervisor’s company sign-in can send this. A supervisor enters it on the office dashboard.'
        : reason === 'not_yours'
          ? change.kind === 'mrf'
            ? 'Only the person it is assigned to can work it, from their own company sign-in. If that is you, ask the office to link your sign-in to you on the dashboard’s Roster page.'
            : 'Another person’s record: the company keeps theirs.'
          : reason === 'signed'
            ? 'Already signed: a signed record is not changed.'
            : 'The company’s server would not take it as it is. Tell the office.';
  return { what, why };
}

/**
 * How far back the crew's time is held here, for a time screen showing days from before then: a phone
 * joined to its company keeps other people's closed hours for a window, and the office dashboard has the
 * rest. `from` is where the phone's records of other people start (`Receiving.keptFrom`). In a browser the
 * words speak of the browser, never the phone.
 */
export function heldFromWords(from: number, web: boolean): string {
  return `This ${web ? 'browser' : 'phone'} holds the crew’s time from ${fmtDate(from)}. Older hours are on the office dashboard.`;
}
