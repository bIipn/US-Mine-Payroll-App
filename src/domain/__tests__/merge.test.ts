// How a phone merges a page of every kind of record it receives (src/domain/merge.ts): the seven kinds a
// person makes by the table of the design's section 4, one test for each of its rows on a shift, a request
// and paid leave; then the four kinds through mergeRows, given the requests and the uses as the page left
// them; then the cursor and the two catch-up marks. Every person, unit, area and company here is made up.
import fixtures from './fixtures/records.json';
import sharedRecords from './fixtures/sharedRecords.json';
import type { TimedKind } from '../keep';
import { mergePage, mergeRows, mergeStatus, readReceived, readRecord, type MergeContext, type MergeState, type Merged, type ReceiveState } from '../merge';
import { onTop } from '../onTop';
import { freshReceiving, isReferenceRow, RECEIVE_READS, type ReferenceRow, type Receiving } from '../receive';
import { changesToSend, DELETED, revOf, sharedSettings, stableJson, type ReceivedRow, type SyncData, type SyncKind } from '../sync';
import { startedLunch } from '../time';
import type { AreaExam, AreaSheet, DeniedPunch, Employee, Equipment, Inspection, LeaveEntry, Mrf, OperatingLog, Punch, Role, Settings, Shift } from '../types';
import { DAY, MIN, fmtDate, fmtTime } from '../../util/format';
import * as hash from '../../util/hash';
import { sha256 } from '../../util/hash';

// ---- The phone, its people and its pages -------------------------------------------------------------------

/** Nov `day` 2026 at a time of the phone's own day. */
const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).getTime();
const NOW = at(20, 9);
const COMPANY = 'company-a';

// Ana Diaz and Riley J Quinn are supervisors; Lee Park works on the requests.
const SAM = 'emp_sam';
const RILEY = 'emp_riley';
const BO = 'emp_bo';
const ANA = 'emp_ana';
const AVERY = 'emp_avery';
const LEE = 'emp_lee';
const NAMES: Record<string, string> = {
  [SAM]: 'Sam Ortiz',
  [RILEY]: 'Riley J Quinn',
  [BO]: 'Bo Lark',
  [ANA]: 'Ana Diaz',
  [AVERY]: 'Avery Quill',
  [LEE]: 'Lee Park',
};
const UNITS: Record<string, string> = { eq_t14: 'T-14' };

/** The phone of `me`, with nobody else signed in on it. An id it has no name for shows as ?<id>, so a gap is a word that differs. */
const reader = (me: string | null, supervisor = false): MergeContext => ({
  me,
  whose: me === null ? [] : [me],
  supervisor,
  web: false,
  now: NOW,
  nameOf: (id) => (id !== undefined && NAMES[id]) || `?${id}`,
  unitOf: (id) => (id !== undefined && UNITS[id]) || `?${id}`,
});

const SEVEN = ['shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf'] as const satisfies readonly TimedKind[];
const LIST = { shift: 'shifts', denied: 'denied', leave: 'leave', inspection: 'inspections', opLog: 'opLogs', exam: 'exams', mrf: 'mrfs' } as const;
type Rec = { id: string };

const settings = (extra: Partial<Settings> = {}): Settings => ({
  company: { name: 'Test Pit A', state: 'NV', pay: null },
  site: null,
  workweekStartsOn: 0,
  lunchReminders: true,
  allowSectionAllOk: false,
  demoLocation: 'gps',
  ...extra,
});

/** A connected phone that reads every kind and has caught up once. */
function phone(extra: Partial<MergeState> = {}, receiving: Partial<Receiving> = {}): MergeState {
  return {
    employees: [],
    equipment: [],
    areaSheets: [],
    settings: settings(),
    shifts: [],
    denied: [],
    leave: [],
    inspections: [],
    opLogs: [],
    exams: [],
    mrfs: [],
    mrfSeq: 1001,
    synced: {},
    receiving: { ...freshReceiving(COMPANY), role: 'supervisor', reads: RECEIVE_READS, caughtUpAt: NOW - DAY, cursor: 100, ...receiving },
    ...extra,
  };
}

/** The phone holds `record`, and the company last confirmed the version `confirmed` of it (left out: none). */
function holding(state: MergeState, kind: TimedKind, record: Rec, confirmed?: object): MergeState {
  const list = LIST[kind];
  return {
    ...state,
    [list]: [...state[list], record],
    synced: confirmed ? { ...state.synced, [`${kind}:${record.id}`]: revOf(confirmed) } : state.synced,
  };
}

let seq = 100;
/** A row as the read hands it over: the server's version of the whole record, or its deletion. */
function row(kind: SyncKind, id: string, data: object | null): ReceivedRow {
  seq += 1;
  return data === null ? { kind, id, rev: DELETED, seq, deleted: true, data: {} } : { kind, id, rev: revOf(data), seq, deleted: false, data };
}
const rowOf = <T extends Rec>(kind: SyncKind, record: T) => row(kind, record.id, record);

const words = (merged: Merged) => merged.receiving.notices.map((n) => n.words);
const dataOf = ({ employees, equipment, areaSheets, shifts, denied, leave, inspections, opLogs, exams, mrfs, settings: s }: Merged) => ({
  employees,
  equipment,
  areaSheets,
  shifts,
  denied,
  leave,
  inspections,
  opLogs,
  exams,
  mrfs,
  settings: s,
});
/** What the phone would send of the seven kinds after a merge: each change's key, version and base. */
const waiting = (merged: Merged) =>
  changesToSend(dataOf(merged), merged.synced, new Set())
    .filter((c) => (SEVEN as readonly string[]).includes(c.kind))
    .map(({ key, rev, base }) => ({ key, rev, ...(base ? { base } : null) }));

// ---- Records, made the way the store makes them --------------------------------------------------------------

const GEO = { lat: 40.001, lng: -105.001, accuracyM: 10, distanceM: 120, inside: true, source: 'gps' } as const;
const here = (time: number): Punch => ({ at: time, geo: GEO });

const clockedIn = (id: string, employeeId: string, time: number): Shift => ({ id, employeeId, clockIn: here(time), lunches: [], breaks: [] });
const lunched = (shift: Shift, time: number): Shift => ({ ...shift, lunches: [...shift.lunches, startedLunch(here(time))] });
const clockedOut = (shift: Shift, time: number): Shift => ({ ...shift, clockOut: here(time) });
/** A supervisor's correction of the end of a shift: set where there was none, or moved. */
const endSetBy = (shift: Shift, by: string, time: number, when: number): Shift => ({
  ...shift,
  clockOut: { at: time },
  edits: [
    ...(shift.edits ?? []),
    { at: when, byEmployeeId: by, field: 'clockOut', ...(shift.clockOut ? { from: shift.clockOut.at } : null), to: time, reason: 'Confirmed with the crew lead.' },
  ],
});

const turnedDown = (id: string, employeeId: string, time: number): DeniedPunch => ({
  id,
  employeeId,
  at: time,
  action: 'clock_in',
  reason: 'outside',
  geo: { ...GEO, distanceM: 5200, inside: false },
});

const paidLeave = (id: string, employeeId: string, day: number, hours = 800): LeaveEntry => ({
  id,
  employeeId,
  day: at(day, 0),
  type: 'pto',
  hours,
  enteredBy: ANA,
  at: at(day - 1, 15),
});

/** A checklist with a Bad Order on its lights. */
const signed = (id: string, employeeId: string, time: number): Inspection => ({
  id,
  equipmentId: 'eq_t14',
  category: 'haul_truck',
  employeeId,
  templateId: 'operator_equipment_checklist',
  templateVersion: 1,
  startedAt: time - 6 * MIN,
  submittedAt: time,
  meter: 1200,
  answers: [
    { itemId: 'tires', answer: 'ok' },
    { itemId: 'lights', answer: 'bo', note: 'Left headlight out.' },
  ],
  result: 'defect',
});

const inUse = (id: string, employeeId: string, time: number): OperatingLog => ({
  id,
  equipmentId: 'eq_t14',
  employeeId,
  inspectionId: `in_for_${id}`,
  startAt: time,
  startMeter: 1200,
});
const ended = (log: OperatingLog, time: number): OperatingLog => ({ ...log, endAt: time, endMeter: log.startMeter + 6, parkedSafely: true });

/** An exam of Area A with a Bad Order on Line two. */
const examined = (id: string, employeeId: string, time: number): AreaExam => ({
  id,
  sheetId: 'area-a',
  area: 'Area A',
  employeeId,
  shift: 'day',
  startedAt: time - 20 * MIN,
  submittedAt: time,
  rows: [
    { id: 'row-1', label: 'Line one', guarding: 'ok', electrical: 'ok', access: 'ok' },
    { id: 'row-2', label: 'Line two', guarding: 'bo', electrical: 'ok', access: 'ok', note: 'Guard off the belt.' },
  ],
  conditions: [{ id: 'ground', answer: 'ok' }],
});

/** A request about T-14. */
const requested = (id: string, number: number, requestedBy: string, time: number): Mrf => ({
  id,
  number,
  requestedBy,
  createdAt: time,
  equipmentId: 'eq_t14',
  description: 'Left mirror cracked.',
  priority: 'routine',
  items: [{ label: 'Mirrors' }],
  taggedOut: false,
  status: 'open',
  history: [{ at: time, by: requestedBy, status: 'open' }],
});
const assigned = (mrf: Mrf, by: string, to: string, time: number): Mrf => ({
  ...mrf,
  assignedTo: to,
  history: [...mrf.history, { at: time, by, status: mrf.status, assignedTo: to }],
});
const started = (mrf: Mrf, by: string, time: number): Mrf => ({
  ...mrf,
  status: 'in_progress',
  history: [...mrf.history, { at: time, by, status: 'in_progress' }],
});
const completed = (mrf: Mrf, by: string, time: number, remarks: string): Mrf => ({
  ...mrf,
  status: 'completed',
  completedAt: time,
  completedBy: by,
  remarks,
  history: [...mrf.history, { at: time, by, status: 'completed', note: remarks }],
});

const person = (extra: Partial<Employee> = {}): Employee => ({ id: LEE, firstName: 'Lee', lastName: 'Park', role: 'employee', active: true, ...extra });
const unit = (extra: Partial<Equipment> = {}): Equipment => ({
  id: 'eq_t14',
  unit: 'T-14',
  category: 'haul_truck',
  make: 'Made-up',
  model: 'HX 40',
  status: 'ready',
  meter: 1200,
  meterUnit: 'hrs',
  ...extra,
});
const sheet = (extra: Partial<AreaSheet> = {}): AreaSheet => ({ id: 'area-a', title: 'Area A', rows: [{ id: 'row-1', label: 'Line one' }], active: true, ...extra });

it('makes its records in the strict shape a row must have', () => {
  const made: [TimedKind, Rec][] = [
    ['shift', endSetBy(lunched(clockedIn('sh', SAM, at(3, 6)), at(3, 11)), ANA, at(3, 17), at(4, 7))],
    ['shift', endSetBy(clockedOut(clockedIn('sh', SAM, at(3, 6)), at(3, 16)), ANA, at(3, 17), at(4, 7))],
    ['denied', turnedDown('dn', SAM, at(3, 5, 58))],
    ['leave', paidLeave('lv', SAM, 3)],
    ['inspection', signed('in', SAM, at(3, 6, 10))],
    ['opLog', ended(inUse('use', SAM, at(3, 6, 15)), at(3, 12))],
    ['exam', examined('ex', SAM, at(3, 6, 30))],
    ['mrf', completed(started(assigned(requested('mrf', 1042, SAM, at(3, 8)), ANA, LEE, at(3, 9)), LEE, at(3, 10)), LEE, at(3, 15), 'Replaced the mirror.')],
  ];
  for (const [kind, record] of made) expect({ kind, read: readReceived(kind, record.id, record) }).toEqual({ kind, read: record });
});

// ---- The table of section 4, on a shift, a request and paid leave -------------------------------------------

interface TableCase {
  name: string;
  kind: 'shift' | 'mrf' | 'leave';
  /** The version the phone and the company both had. */
  base: Rec;
  /** What the phone made of it since. */
  here: Rec;
  /** What the company made of it since. */
  there: Rec;
  /** Whose phone it is. */
  ctx: MergeContext;
  /** The record as it starts a sentence, and inside one. */
  What: string;
  what: string;
}

// Sam's phone, with no signal since the morning: a lunch at 12:05 PM and a clock-out at 5:02 PM. The next
// morning Ana, who saw the shift still open after 16 hours, set its end to 5:30 PM.
const SHIFT_BASE = clockedIn('sh_sam', SAM, at(3, 6));
// Lee's phone: he started the request Ana assigned to him. Riley, a supervisor, had started it on his own phone.
const REQUEST_BASE = assigned(requested('mrf_1042', 1042, SAM, at(3, 8)), ANA, LEE, at(3, 9));
// Ana's phone. Paid leave never changes once it is entered, so a change to it on both sides is made up: the
// merge is one rule for every kind.
const LEAVE_BASE = paidLeave('lv_sam', SAM, 3);

const CASES: TableCase[] = [
  {
    name: 'a shift',
    kind: 'shift',
    base: SHIFT_BASE,
    here: clockedOut(lunched(SHIFT_BASE, at(3, 12, 5)), at(3, 17, 2)),
    there: endSetBy(SHIFT_BASE, ANA, at(3, 17, 30), at(4, 7)),
    ctx: reader(SAM),
    What: `Sam Ortiz’s shift on ${fmtDate(at(3, 6))}`,
    what: `Sam Ortiz’s shift on ${fmtDate(at(3, 6))}`,
  },
  {
    name: 'a request',
    kind: 'mrf',
    base: REQUEST_BASE,
    here: started(REQUEST_BASE, LEE, at(3, 10)),
    there: started(REQUEST_BASE, RILEY, at(3, 9, 30)),
    ctx: reader(LEE),
    What: 'Request #1042',
    what: 'request #1042',
  },
  {
    name: 'paid leave',
    kind: 'leave',
    base: LEAVE_BASE,
    here: paidLeave('lv_sam', SAM, 3, 400),
    there: paidLeave('lv_sam', SAM, 3, 600),
    ctx: reader(ANA, true),
    What: `Sam Ortiz’s paid leave on ${fmtDate(at(3, 0))}`,
    what: `Sam Ortiz’s paid leave on ${fmtDate(at(3, 0))}`,
  },
];

const TAKEN_OFF = (What: string) => `${What} was taken off by a supervisor. Your change to it was not sent.`;
const BACK = (what: string) => `Taking off ${what} was not sent: it changed after this phone last had it. It is back; take it off again if it should go.`;
/** A removal a phone that is not a supervisor's cannot send. */
const NOT_SENT_HERE = (what: string) => `Taking off ${what} was not sent: only a supervisor’s company sign-in can take it off. It is back.`;

it('the three cases are the three things onTop does: the company’s stands with words, the phone’s goes on top, the company’s stands', () => {
  const [shift, request, leave] = CASES.map((c) => onTop(c.kind, c.there, c.here, c.ctx));
  expect(shift).toEqual({
    record: CASES[0].there,
    words: [
      `Your clock-out at ${fmtTime(at(3, 17, 2))} on ${fmtDate(at(3, 17, 2))} was not taken: a supervisor had already set your clock-out to ${fmtTime(at(3, 17, 30))}. Ask your supervisor if it is wrong.`,
      `Your lunch at ${fmtTime(at(3, 12, 5))} on ${fmtDate(at(3, 12, 5))} was not taken: the shift had already been closed at ${fmtTime(at(3, 17, 30))}.`,
    ],
  });
  const riley = CASES[1].there as Mrf;
  expect(request).toEqual({ record: { ...riley, history: [...riley.history, { at: at(3, 10), by: LEE, status: 'in_progress' }] }, words: [] });
  expect(leave).toEqual({ record: CASES[2].there, words: [] });
});

describe.each(CASES)('$name', ({ kind, base, here: mine, there, ctx, What, what }) => {
  const key = `${kind}:${base.id}`;
  const list = LIST[kind];

  it('R deleted, L not changed here: L and S go, and nothing is said', () => {
    const after = mergePage(holding(phone(), kind, base, base), [row(kind, base.id, null)], ctx);
    expect(after[list]).toEqual([]);
    expect(after.synced).toEqual({});
    expect(words(after)).toEqual([]);
    expect(waiting(after)).toEqual([]);
  });

  it('R deleted, L changed here: L and S go, and the phone says its change was not sent', () => {
    const after = mergePage(holding(phone(), kind, mine, base), [row(kind, base.id, null)], ctx);
    expect(after[list]).toEqual([]);
    expect(after.synced).toEqual({});
    expect(words(after)).toEqual([TAKEN_OFF(What)]);
    expect(waiting(after)).toEqual([]);
  });

  it('R live, no L, no S: the company’s record is taken', () => {
    const after = mergePage(phone(), [rowOf(kind, there)], ctx);
    expect(after[list]).toEqual([there]);
    expect(after.synced).toEqual({ [key]: revOf(there) });
    expect(words(after)).toEqual([]);
    expect(waiting(after)).toEqual([]);
  });

  it('R live, no L, S there, on a supervisor’s phone with R.rev === S: the removal still goes', () => {
    const before = phone({ synced: { [key]: revOf(base) } });
    const after = mergePage(before, [rowOf(kind, base)], reader(ANA, true));
    expect(after[list]).toEqual([]);
    expect(after.synced).toEqual({ [key]: revOf(base) });
    expect(words(after)).toEqual([]);
    expect(waiting(after)).toEqual([{ key, rev: DELETED, base: revOf(base) }]);
  });

  it('R live, no L, S there, and R moved: it is back, and the phone says the removal was not sent', () => {
    const before = phone({ synced: { [key]: revOf(base) } });
    const after = mergePage(before, [rowOf(kind, there)], reader(ANA, true));
    expect(after[list]).toEqual([there]);
    expect(after.synced).toEqual({ [key]: revOf(there) });
    expect(words(after)).toEqual([BACK(what)]);
    expect(waiting(after)).toEqual([]);
  });

  it('R live, no L, S there, on a phone that is not a supervisor’s: it is back, and the phone says only a supervisor’s sign-in can take it off', () => {
    const before = phone({ synced: { [key]: revOf(base) } }, { role: 'employee' });
    const after = mergePage(before, [rowOf(kind, base)], reader(SAM));
    expect(after[list]).toEqual([base]);
    expect(after.synced).toEqual({ [key]: revOf(base) });
    expect(words(after)).toEqual([NOT_SENT_HERE(what)]);
    expect(waiting(after)).toEqual([]);
  });

  it('R live, L not changed here: the company’s version is taken', () => {
    const after = mergePage(holding(phone(), kind, base, base), [rowOf(kind, there)], ctx);
    expect(after[list]).toEqual([there]);
    expect(after.synced).toEqual({ [key]: revOf(there) });
    expect(words(after)).toEqual([]);
    expect(waiting(after)).toEqual([]);
  });

  it('R live, L changed here, R.rev === S: L is kept, and it is sent', () => {
    const before = holding(phone(), kind, mine, base);
    const after = mergePage(before, [rowOf(kind, base)], ctx);
    expect(after[list]).toBe(before[list]);
    expect(after.synced).toEqual({ [key]: revOf(base) });
    expect(words(after)).toEqual([]);
    expect(waiting(after)).toEqual([{ key, rev: revOf(mine), base: revOf(base) }]);
  });

  it.each([
    ['changed here, and the company’s moved', true],
    ['never confirmed', false],
  ])('R live, L %s: what the phone added goes on top, with its words; S is R’s version; it is sent if it differs from R', (_, confirmed) => {
    const before = holding(phone(), kind, mine, confirmed ? base : undefined);
    const after = mergePage(before, [rowOf(kind, there)], ctx);
    const put = onTop(kind, there, mine, ctx);
    expect(after[list]).toEqual([put.record]);
    expect(after.synced).toEqual({ [key]: revOf(there) });
    expect(words(after)).toEqual(put.words);
    expect(waiting(after)).toEqual(revOf(put.record) === revOf(there) ? [] : [{ key, rev: revOf(put.record), base: revOf(there) }]);
  });
});

it('says what was not taken of one record in onTop’s order, each sentence a notice of its own', () => {
  const [shift] = CASES;
  const r = rowOf('shift', shift.there);
  const after = mergePage(holding(phone(), 'shift', shift.here, shift.base), [r], shift.ctx);
  expect(after.receiving.notices).toEqual([
    { id: `shift:sh_sam@${r.rev}`, at: NOW, words: expect.stringMatching(/^Your clock-out at /) },
    { id: `shift:sh_sam@${r.rev}#2`, at: NOW, words: expect.stringMatching(/^Your lunch at /) },
  ]);
});

it('names each kind of record in the paper’s words', () => {
  const date = fmtDate(at(3, 6));
  const records: [TimedKind, Rec, string, string][] = [
    ['shift', clockedIn('sh', SAM, at(3, 6)), `Sam Ortiz’s shift on ${date}`, `Sam Ortiz’s shift on ${date}`],
    ['denied', turnedDown('dn', SAM, at(3, 17, 2)), `The turned-down punch at ${fmtTime(at(3, 17, 2))} on ${date}`, `the turned-down punch at ${fmtTime(at(3, 17, 2))} on ${date}`],
    ['leave', paidLeave('lv', BO, 3), `Bo Lark’s paid leave on ${date}`, `Bo Lark’s paid leave on ${date}`],
    ['inspection', signed('in', SAM, at(3, 6, 10)), `The equipment checklist for T-14 on ${date}`, `the equipment checklist for T-14 on ${date}`],
    ['opLog', inUse('use', SAM, at(3, 6, 15)), `The use of T-14 on ${date}`, `the use of T-14 on ${date}`],
    ['exam', examined('ex', SAM, at(3, 6, 30)), `The pre shift exam of Area A on ${date}`, `the pre shift exam of Area A on ${date}`],
    ['mrf', requested('mrf', 1042, SAM, at(3, 8)), 'Request #1042', 'request #1042'],
  ];
  for (const [kind, record, What, what] of records) {
    // Made here and never confirmed, and the company took it off.
    expect(words(mergePage(holding(phone(), kind, record), [row(kind, record.id, null)], reader(ANA, true)))).toEqual([TAKEN_OFF(What)]);
    // Taken off here, and the company's had moved.
    const removed = phone({ synced: { [`${kind}:${record.id}`]: 'an-older-version' } });
    expect(words(mergePage(removed, [rowOf(kind, record)], reader(ANA, true)))).toEqual([BACK(what)]);
  }
});

// ---- A phone's own write, and what version 11 could not vouch for ---------------------------------------------

it('a phone’s own write that comes back after a lost answer ends in step, and what it added since still goes', () => {
  // Sam's lunch was sent and the answer lost; then he clocked out. The page brings the shift with the lunch.
  const sentOnce = lunched(clockedIn('sh_sam', SAM, at(3, 6)), at(3, 11));
  const now = clockedOut(sentOnce, at(3, 16, 30));
  const before = holding(phone({}, { sent: { 'shift:sh_sam': revOf(sentOnce) } }), 'shift', now);
  const after = mergePage(before, [rowOf('shift', sentOnce)], reader(SAM));
  expect(after.shifts).toBe(before.shifts);
  expect(after.synced).toEqual({ 'shift:sh_sam': revOf(sentOnce) });
  expect(after.receiving.sent).toEqual({});
  expect(words(after)).toEqual([]);
  expect(waiting(after)).toEqual([{ key: 'shift:sh_sam', rev: revOf(now), base: revOf(sentOnce) }]);
  expect(after.ownShiftChanged).toBe(false);

  // With nothing added since, nothing waits.
  const same = mergePage(holding(phone({}, { sent: { 'shift:sh_sam': revOf(sentOnce) } }), 'shift', sentOnce), [rowOf('shift', sentOnce)], reader(SAM));
  expect(same.synced).toEqual({ 'shift:sh_sam': revOf(sentOnce) });
  expect(same.receiving.sent).toEqual({});
  expect(waiting(same)).toEqual([]);
});

it('an unconfirmed record from before version 11 goes through onTop, keeping a completion the server never took, with its words', () => {
  // On Ana's phone she assigned her request to Bo and completed it. The company had it assigned to Lee by Riley
  // first, and turned her send down; the build before version 11 counted that answer as sent.
  const made = requested('mrf_1042', 1042, ANA, at(3, 8));
  const hers = completed(assigned(made, ANA, BO, at(3, 9)), ANA, at(3, 15), 'Replaced the mirror.');
  const theirs = assigned(made, RILEY, LEE, at(3, 8, 30));
  const key = 'mrf:mrf_1042';
  const before = holding(phone({}, { unconfirmed: { [key]: true, 'shift:sh_else': true } }), 'mrf', hers, hers);

  const after = mergePage(before, [rowOf('mrf', theirs)], reader(ANA, true));
  const kept: Mrf = {
    ...theirs,
    status: 'completed',
    completedAt: at(3, 15),
    completedBy: ANA,
    remarks: 'Replaced the mirror.',
    history: [...theirs.history, { at: at(3, 15), by: ANA, status: 'completed', note: 'Replaced the mirror.' }],
  };
  expect(after.mrfs).toEqual([kept]);
  expect(words(after)).toEqual(['Request #1042 was assigned to Lee Park first. Your assignment to Bo Lark was not sent.']);
  expect(after.synced).toEqual({ [key]: revOf(theirs) });
  expect(after.receiving.unconfirmed).toEqual({ 'shift:sh_else': true });
  expect(waiting(after)).toEqual([{ key, rev: revOf(kept), base: revOf(theirs) }]);

  // Were its entry proof, the phone's version would count as not changed here, and the completion would be lost.
  const trusted = mergePage({ ...before, receiving: { ...before.receiving, unconfirmed: {} } }, [rowOf('mrf', theirs)], reader(ANA, true));
  expect(trusted.mrfs).toEqual([theirs]);
});

it('an unconfirmed key leaves unconfirmed when its row is the phone’s version, or deleted', () => {
  const shift = clockedOut(clockedIn('sh_sam', SAM, at(3, 6)), at(3, 16));
  const before = holding(phone({}, { unconfirmed: { 'shift:sh_sam': true, 'shift:sh_else': true } }), 'shift', shift, shift);

  const same = mergePage(before, [rowOf('shift', shift)], reader(SAM));
  expect(same.receiving.unconfirmed).toEqual({ 'shift:sh_else': true });
  expect(same.shifts).toBe(before.shifts);
  expect(same.synced).toEqual(before.synced);
  expect(words(same)).toEqual([]);

  const deleted = mergePage(before, [row('shift', 'sh_sam', null)], reader(SAM));
  expect(deleted.receiving.unconfirmed).toEqual({ 'shift:sh_else': true });
  expect(deleted.shifts).toEqual([]);
  expect(deleted.synced).toEqual({});
  // Not changed here, by its entry: nothing is said of a change.
  expect(words(deleted)).toEqual([]);
});

it('an unconfirmed record changed here goes through onTop even when its row is the version its entry names, and leaves unconfirmed', () => {
  // Sam's lunch still waits. The company holds the shift as the phone last sent it, so the lunch goes on top of it.
  const open = clockedIn('sh_sam', SAM, at(20, 6));
  const lunch = lunched(open, at(20, 11));
  const before = holding(phone({}, { role: 'employee', unconfirmed: { 'shift:sh_sam': true } }), 'shift', lunch, open);
  const after = mergePage(before, [rowOf('shift', open)], reader(SAM));
  expect(after.shifts).toBe(before.shifts);
  expect(after.synced).toEqual({ 'shift:sh_sam': revOf(open) });
  expect(after.receiving.unconfirmed).toEqual({});
  expect(words(after)).toEqual([]);
  expect(waiting(after)).toEqual([{ key: 'shift:sh_sam', rev: revOf(lunch), base: revOf(open) }]);

  // Ana assigned a request while she was a supervisor, and is one no longer: onTop holds the assignment back and
  // says so, where a change kept as it is would only be turned down by the company.
  const made = requested('mrf_1042', 1042, SAM, at(19, 8));
  const hers = assigned(made, ANA, LEE, at(19, 9));
  const crewNow = holding(phone({}, { role: 'employee', unconfirmed: { 'mrf:mrf_1042': true } }), 'mrf', hers, made);
  const held = mergePage(crewNow, [rowOf('mrf', made)], reader(ANA));
  expect(held.mrfs).toEqual([made]);
  expect(words(held)).toEqual(['Your assignment of request #1042 to Lee Park was not sent: only a supervisor assigns a request.']);
  expect(held.receiving.unconfirmed).toEqual({});
  expect(waiting(held)).toEqual([]);
});

it('an unconfirmed removal of paid leave still goes from a supervisor’s phone when the company holds that version, and the leave is back when it moved', () => {
  // Ana took Sam's leave off before version 11, and the removal still waits: its key has no record.
  const leave = paidLeave('lv_sam', SAM, 3);
  const key = 'leave:lv_sam';
  const before = phone({ synced: { [key]: revOf(leave) } }, { unconfirmed: { [key]: true } });

  const goes = mergePage(before, [rowOf('leave', leave)], reader(ANA, true));
  expect(goes.leave).toEqual([]);
  expect(goes.synced).toEqual({ [key]: revOf(leave) });
  expect(goes.receiving.unconfirmed).toEqual({});
  expect(words(goes)).toEqual([]);
  expect(waiting(goes)).toEqual([{ key, rev: DELETED, base: revOf(leave) }]);

  const moved = { ...leave, hours: 400 };
  const back = mergePage(before, [rowOf('leave', moved)], reader(ANA, true));
  expect(back.leave).toEqual([moved]);
  expect(back.synced).toEqual({ [key]: revOf(moved) });
  expect(back.receiving.unconfirmed).toEqual({});
  expect(words(back)).toEqual([
    `Taking off Sam Ortiz’s paid leave on ${fmtDate(at(3, 0))} was not sent: it changed after this phone last had it. It is back; take it off again if it should go.`,
  ]);
  expect(waiting(back)).toEqual([]);
});

it('a removal a phone cannot send is put back and said so', () => {
  // Sam's paid leave was taken off on Bo's phone, whose company sign-in is crew: only a supervisor's can take it off.
  const leave = paidLeave('lv_sam', SAM, 3);
  const moved = { ...leave, hours: 400 };
  const key = 'leave:lv_sam';
  const notSent = `Taking off Sam Ortiz’s paid leave on ${fmtDate(at(3, 0))} was not sent: only a supervisor’s company sign-in can take it off. It is back.`;
  const takenOffOnBos = phone({ synced: { [key]: revOf(leave) } }, { role: 'employee' });
  // Whether the company still holds the version taken off (R.rev === S) or has moved since (R.rev !== S).
  for (const theirs of [leave, moved]) {
    const back = mergePage(takenOffOnBos, [rowOf('leave', theirs)], reader(BO));
    expect(back.leave).toEqual([theirs]);
    expect(back.synced).toEqual({ [key]: revOf(theirs) });
    expect(words(back)).toEqual([notSent]);
    expect(waiting(back)).toEqual([]);
  }
  // Unconfirmed from before version 11, the same.
  const unproven = phone({ synced: { [key]: revOf(leave) } }, { role: 'employee', unconfirmed: { [key]: true } });
  const again = mergePage(unproven, [rowOf('leave', leave)], reader(BO));
  expect(again.leave).toEqual([leave]);
  expect(again.receiving.unconfirmed).toEqual({});
  expect(words(again)).toEqual([notSent]);

  // On a supervisor's phone the removal still goes while the company holds the version taken off.
  const takenOffOnAnas = phone({ synced: { [key]: revOf(leave) } });
  const goes = mergePage(takenOffOnAnas, [rowOf('leave', leave)], reader(ANA, true));
  expect(goes.leave).toEqual([]);
  expect(words(goes)).toEqual([]);
  expect(waiting(goes)).toEqual([{ key, rev: DELETED, base: revOf(leave) }]);
  // Once the company moved, it is back there with today's words.
  const overtaken = mergePage(takenOffOnAnas, [rowOf('leave', moved)], reader(ANA, true));
  expect(overtaken.leave).toEqual([moved]);
  expect(words(overtaken)).toEqual([
    `Taking off Sam Ortiz’s paid leave on ${fmtDate(at(3, 0))} was not sent: it changed after this phone last had it. It is back; take it off again if it should go.`,
  ]);
});

it('paid leave taken off before its creation’s answer came still goes when the company holds the version sent', () => {
  // Ana added Sam's paid leave. The company took it, but the answer was lost on its way back, so the phone holds only
  // the mark of the version it sent, and no version the company confirmed. Then Ana took the leave off.
  const leave = paidLeave('lv_sam', SAM, 3);
  const key = 'leave:lv_sam';
  const before = phone({}, { sent: { [key]: revOf(leave) } });

  // The company's row is the version she sent: it does not come back, and the removal goes on that version.
  const after = mergePage(before, [rowOf('leave', leave)], reader(ANA, true));
  expect(after.leave).toEqual([]);
  expect(after.synced).toEqual({ [key]: revOf(leave) });
  expect(after.receiving.sent).toEqual({});
  expect(words(after)).toEqual([]);
  expect(waiting(after)).toEqual([{ key, rev: DELETED, base: revOf(leave) }]);
  // Applied again, nothing changes.
  expect(mergePage({ ...before, ...dataOf(after), synced: after.synced, receiving: after.receiving }, [rowOf('leave', leave)], reader(ANA, true)).leave).toEqual([]);
});

it('a unit taken out of the fleet before its creation’s answer came still goes when the company holds the version sent', () => {
  // Ana added T-14 to the fleet, and the answer was lost. Then she took it out again.
  const key = 'equipment:eq_t14';
  const before = phone({}, { sent: { [key]: revOf(unit()) } });
  const after = mergePage(before, [rowOf('equipment', unit())], reader(ANA, true));
  expect(after.equipment).toEqual([]);
  expect(after.synced).toEqual({ [key]: revOf(unit()) });
  expect(after.receiving.sent).toEqual({});
  expect(words(after)).toEqual([]);
  // The removal goes in the next send, on the version the company holds.
  const going = changesToSend(dataOf(after), after.synced, new Set()).filter((c) => c.kind === 'equipment');
  expect(going.map(({ key: k, rev, base }) => ({ key: k, rev, base }))).toEqual([{ key, rev: DELETED, base: revOf(unit()) }]);
});

it('a removal made before its creation’s answer came is back, with the notice, once the company moved on or on a phone that cannot send it', () => {
  const leave = paidLeave('lv_sam', SAM, 3);
  const moved = { ...leave, hours: 400 };
  const leaveKey = 'leave:lv_sam';
  const what = `Sam Ortiz’s paid leave on ${fmtDate(at(3, 0))}`;
  // The company changed the leave after the version Ana sent: it is back, and the phone says the removal was not sent.
  const overtaken = mergePage(phone({}, { sent: { [leaveKey]: revOf(leave) } }), [rowOf('leave', moved)], reader(ANA, true));
  expect(overtaken.leave).toEqual([moved]);
  expect(overtaken.synced).toEqual({ [leaveKey]: revOf(moved) });
  expect(overtaken.receiving.sent).toEqual({});
  expect(words(overtaken)).toEqual([BACK(what)]);
  expect(waiting(overtaken)).toEqual([]);
  // On a phone whose sign-in is crew now, it is back whatever the company holds.
  for (const theirs of [leave, moved]) {
    const back = mergePage(phone({}, { role: 'employee', sent: { [leaveKey]: revOf(leave) } }), [rowOf('leave', theirs)], reader(ANA));
    expect(back.leave).toEqual([theirs]);
    expect(words(back)).toEqual([NOT_SENT_HERE(what)]);
    expect(waiting(back)).toEqual([]);
  }

  // A unit, the same: back with the unit's own words.
  const unitKey = 'equipment:eq_t14';
  const changed = unit({ status: 'defect' });
  const unitBack = mergePage(phone({}, { sent: { [unitKey]: revOf(unit()) } }), [rowOf('equipment', changed)], reader(ANA, true));
  expect(unitBack.equipment).toEqual([changed]);
  expect(unitBack.synced).toEqual({ [unitKey]: revOf(changed) });
  expect(unitBack.receiving.sent).toEqual({});
  expect(words(unitBack)).toEqual([
    'Taking unit T-14 out was not sent: the unit changed after this phone last had it (a checklist, a request or the office). It is back; take it out again if it should go.',
  ]);
  const onCrew = mergePage(phone({}, { role: 'employee', sent: { [unitKey]: revOf(unit()) } }), [rowOf('equipment', unit())], reader(ANA));
  expect(onCrew.equipment).toEqual([unit()]);
  expect(words(onCrew)).toEqual(['Taking unit T-14 out was not sent: this phone’s company sign-in is not a supervisor’s. It is back.']);
});

it('in a browser the merge’s words say this browser', () => {
  const inABrowser = (ctx: MergeContext): MergeContext => ({ ...ctx, web: true });
  const leave = paidLeave('lv_sam', SAM, 3);
  const what = `Sam Ortiz’s paid leave on ${fmtDate(at(3, 0))}`;
  const takenOff = phone({ synced: { 'leave:lv_sam': revOf(leave) } });
  const moved = rowOf('leave', { ...leave, hours: 400 });

  // The merge's own words: taking it off was overtaken, on a supervisor's browser.
  expect(words(mergePage(takenOff, [moved], inABrowser(reader(ANA, true))))).toEqual([
    `Taking off ${what} was not sent: it changed after this browser last had it. It is back; take it off again if it should go.`,
  ]);
  expect(words(mergePage(takenOff, [moved], reader(ANA, true)))).toEqual([BACK(what)]);
  // Words that name neither read the same in a browser: taken off by a supervisor, and a removal only a supervisor's sign-in sends.
  const changedHere: LeaveEntry = { ...leave, hours: 400 };
  expect(words(mergePage(holding(phone(), 'leave', changedHere, leave), [row('leave', 'lv_sam', null)], inABrowser(reader(ANA, true))))).toEqual([
    TAKEN_OFF(`Sam Ortiz’s paid leave on ${fmtDate(at(3, 0))}`),
  ]);
  const onBos = phone({ synced: { 'leave:lv_sam': revOf(leave) } }, { role: 'employee' });
  expect(words(mergePage(onBos, [rowOf('leave', leave)], inABrowser(reader(BO))))).toEqual([NOT_SENT_HERE(what)]);

  // onTop's words, through the merge: the same as on a phone. None speaks of this phone, so none changes.
  for (const c of CASES) {
    const r = rowOf(c.kind, c.there);
    const before = holding(phone(), c.kind, c.here, c.base);
    const onAPhone = words(mergePage(before, [r], c.ctx));
    expect({ case: c.name, words: words(mergePage(before, [r], inABrowser(c.ctx))) }).toEqual({ case: c.name, words: onAPhone });
    expect({ case: c.name, phone: onAPhone.some((w) => /this phone/i.test(w)) }).toEqual({ case: c.name, phone: false });
  }
  const correction = endSetBy(SHIFT_BASE, ANA, at(3, 17, 30), at(4, 7));
  const correctedHere = endSetBy(SHIFT_BASE, RILEY, at(3, 17), at(4, 8));
  expect(words(mergePage(holding(phone(), 'shift', correctedHere, SHIFT_BASE), [rowOf('shift', correction)], inABrowser(reader(RILEY, true))))).toEqual([
    `Your correction to Sam Ortiz’s shift on ${fmtDate(at(3, 6))} was not sent: the shift changed on another phone first. Look at it again and correct it if it is still needed.`,
  ]);

  // The four kinds' words, through the merge: a sheet changed here and in the office, on a supervisor's browser.
  const sheetHere = sheet({ title: 'Area A north' });
  const office = sheet({ rows: [{ id: 'row-1', label: 'Line one' }, { id: 'row-2', label: 'Line two' }] });
  const both = phone({ areaSheets: [sheetHere], synced: { 'areaSheet:area-a': revOf(sheet()) } });
  expect(words(mergePage(both, [rowOf('areaSheet', office)], inABrowser(reader(ANA, true))))).toEqual([
    'Your change to the Area A north sheet was not sent: it was changed in the office or on another phone first (lines and name). This browser now shows the newer version. Make your change again if it is still wanted.',
  ]);
});

it('keeps the company’s version with every record it takes as it came, so none is hashed again; a record made here is worked out from what it holds', () => {
  // Rows as the network hands them over: new objects, whose version nothing has worked out. Each row's version is the
  // one the company named, here not the hash of its content, as a row written by something that worked versions out
  // another way would be.
  const wire = (kind: SyncKind, record: Rec, rev: string): ReceivedRow => ({ ...rowOf(kind, record), rev, data: JSON.parse(JSON.stringify(record)) });
  // New to the phone.
  const fresh = clockedIn('sh_new', SAM, at(20, 6));
  // In step on the phone, and closed at the company.
  const had = clockedIn('sh_had', AVERY, at(20, 6));
  // Changed here (Bo's lunch) and at the company (his break): what the phone added goes on top.
  const open = clockedIn('sh_bo', BO, at(20, 6));
  const lunch = lunched(open, at(20, 11));
  const broke: Shift = { ...open, breaks: [{ start: at(20, 9) }] };
  // Changed here (Lee's clock-out), the company still on the version the phone last had: it is sent.
  const lees = clockedIn('sh_lee', LEE, at(20, 6));
  let before = holding(phone(), 'shift', had, had);
  before = holding(before, 'shift', lunch, open);
  before = holding(before, 'shift', clockedOut(lees, at(20, 15)), lees);
  const page = [
    wire('shift', fresh, 'company-version-1'),
    wire('shift', clockedOut(had, at(20, 16)), 'company-version-2'),
    wire('shift', broke, 'company-version-3'),
    // The version the phone last had: the company's has not moved.
    wire('shift', lees, revOf(lees)),
  ];

  const hashing = jest.spyOn(hash, 'sha256');
  try {
    const after = mergePage(before, page, reader(ANA, true));
    const shift = (id: string) => after.shifts.find((s) => s.id === id)!;
    hashing.mockClear();
    // Taken as they came: each version is the row's, kept with the record, and working it out hashes nothing.
    expect(revOf(shift('sh_new'))).toBe('company-version-1');
    expect(revOf(shift('sh_had'))).toBe('company-version-2');
    expect(hashing).not.toHaveBeenCalled();
    expect(shift('sh_new')).toBe(page[0].data);
    expect(shift('sh_had')).toBe(page[1].data);

    // What onTop made, and what the phone changed, are worked out from what they hold, never taken for the row's.
    expect(revOf(shift('sh_bo'))).toBe(sha256(stableJson(shift('sh_bo'))).slice(0, 20));
    expect(revOf(shift('sh_lee'))).toBe(sha256(stableJson(shift('sh_lee'))).slice(0, 20));
    // So only those two wait, each on the version the company holds; the two taken as they came are in step.
    expect(waiting(after)).toEqual([
      { key: 'shift:sh_bo', rev: revOf(shift('sh_bo')), base: 'company-version-3' },
      { key: 'shift:sh_lee', rev: revOf(shift('sh_lee')), base: revOf(lees) },
    ]);
  } finally {
    hashing.mockRestore();
  }
});

it('a completion made here that is not taken takes back the date fixed it wrote on its exam, which is then in step with the company', () => {
  // Bo's exam, with request #1042 sent on line two and assigned to Lee. On his phone Lee completed it, and the
  // completion wrote its date fixed on that line; neither was taken yet. The company gave the request to Avery first.
  const exam = { ...examined('ex_bo', BO, at(20, 6)), rows: examined('ex_bo', BO, at(20, 6)).rows.map((r) => (r.id === 'row-2' ? { ...r, mrfId: 'mrf_1042' } : r)) };
  const asked: Mrf = { ...assigned(requested('mrf_1042', 1042, BO, at(20, 7)), ANA, LEE, at(20, 8)), examId: 'ex_bo', findingKey: 'row:row-2' };
  const lees = completed(asked, LEE, at(20, 11), 'Guard bolted back on');
  const fixedHere = { ...exam, rows: exam.rows.map((r) => (r.id === 'row-2' ? { ...r, fixed: { at: at(20, 11), by: LEE, note: 'Guard bolted back on' } } : r)) };
  const toAvery = assigned(asked, ANA, AVERY, at(20, 9));
  const before = holding(holding(phone({}, { role: 'employee' }), 'exam', fixedHere, exam), 'mrf', lees, asked);
  const notice = `Request #1042 was not taken as completed: it is assigned to Avery Quill now. Your remarks are kept here: “Guard bolted back on”. The condition on the pre shift exam is open again.`;

  const after = mergePage(before, [rowOf('mrf', toAvery)], reader(LEE));
  expect(after.mrfs).toEqual([toAvery]);
  // The line is open again: the exam is the company's version, so nothing of it waits.
  expect(after.exams).toEqual([exam]);
  expect(words(after)).toEqual([notice]);
  expect(waiting(after)).toEqual([]);

  // The exam's row on the same page, after the request's or before it, ends the same way.
  for (const page of [
    [rowOf('mrf', toAvery), rowOf('exam', exam)],
    [rowOf('exam', exam), rowOf('mrf', toAvery)],
  ]) {
    const merged = mergePage(before, page, reader(LEE));
    expect(merged.exams).toEqual([exam]);
    expect(words(merged)).toEqual([notice]);
    expect(waiting(merged)).toEqual([]);
  }
});

it('a completion made here that is not taken never takes back a date fixed the company holds: one on the person’s own exam, taken while the completion came back stale', () => {
  // Bo made the exam and sent request #1042 on line two, which was assigned to him. With no signal he completed it, and
  // the completion wrote its date fixed on his own line. Both went in one send: the company took the date fixed (the
  // exam's maker may record one himself), and the completion came back stale, as the office had given the request to
  // Avery first.
  const found = examined('ex_bo', BO, at(20, 6));
  const exam = { ...found, rows: found.rows.map((r) => (r.id === 'row-2' ? { ...r, mrfId: 'mrf_1042' } : r)) };
  const asked: Mrf = { ...assigned(requested('mrf_1042', 1042, BO, at(20, 7)), ANA, BO, at(20, 8)), examId: 'ex_bo', findingKey: 'row:row-2' };
  const bos = completed(asked, BO, at(20, 11), 'Guard bolted back on');
  const fixed = { ...exam, rows: exam.rows.map((r) => (r.id === 'row-2' ? { ...r, fixed: { at: at(20, 11), by: BO, note: 'Guard bolted back on' } } : r)) };
  const toAvery = assigned(asked, ANA, AVERY, at(20, 9));
  // The exam with its date fixed is the version the company confirmed; the request is changed here.
  const before = holding(holding(phone({}, { role: 'employee' }), 'exam', fixed, fixed), 'mrf', bos, asked);
  const notice = 'Request #1042 was not taken as completed: it is assigned to Avery Quill now. Your remarks are kept here: “Guard bolted back on”.';

  // The request's row alone; then the exam's on the same page, after it as the company's list has them, or before it.
  for (const page of [[rowOf('mrf', toAvery)], [rowOf('mrf', toAvery), rowOf('exam', fixed)], [rowOf('exam', fixed), rowOf('mrf', toAvery)]]) {
    const after = mergePage(before, page, reader(BO));
    expect(after.mrfs).toEqual([toAvery]);
    // The line keeps the date fixed the company holds, and nothing says the condition is open again.
    expect(after.exams).toEqual([fixed]);
    expect(words(after)).toEqual([notice]);
    // In step with the company: nothing waits, so nothing would take the date fixed off there.
    expect(waiting(after)).toEqual([]);
  }

  // With no proof the company holds that version (unconfirmed), the date fixed is taken back, as from a copy changed here.
  const unproven = holding(holding(phone({}, { role: 'employee', unconfirmed: { 'exam:ex_bo': true } }), 'exam', fixed, fixed), 'mrf', bos, asked);
  const reopened = mergePage(unproven, [rowOf('mrf', toAvery)], reader(BO));
  expect(reopened.exams).toEqual([exam]);
  expect(words(reopened)).toEqual([`${notice} The condition on the pre shift exam is open again.`]);
});

it('what was signed stands as the company has it: the phone’s copy of a checklist or an exam never wins, and only its additions go on', () => {
  // Sam's checklist and exam. The phone's copies differ from what was signed (as no build of the app writes them): other
  // answers and lines, and besides, a decision, a request pointer and a date fixed. The company's moved: another
  // phone's request pointer is on each.
  const checklist = signed('in_sam', SAM, at(20, 6, 10));
  const changedChecklist: Inspection = { ...checklist, answers: [{ itemId: 'tires', answer: 'bo', note: 'Flat.' }, { itemId: 'lights', answer: 'ok' }], result: 'defect', decision: 'parked' };
  const theirsChecklist: Inspection = { ...checklist, mrfId: 'mrf_ana' };
  const exam = examined('ex_sam', SAM, at(20, 6, 30));
  const fix = { at: at(20, 9), by: ANA, note: 'Guard back on.' };
  const changedExam: AreaExam = {
    ...exam,
    rows: [{ ...exam.rows[0], guarding: 'bo', note: 'Rail loose.' }, { ...exam.rows[1], label: 'Line two, renamed', guarding: 'ok', fixed: fix }],
    conditions: [{ id: 'ground', answer: 'bo', note: 'Soft ground.' }],
  };
  const theirsExam: AreaExam = { ...exam, rows: exam.rows.map((r) => (r.id === 'row-2' ? { ...r, mrfId: 'mrf_bo' } : r)) };
  const page = [rowOf('inspection', theirsChecklist), rowOf('exam', theirsExam)];
  const kept = { inspection: { ...theirsChecklist, decision: 'parked' as const }, exam: { ...theirsExam, rows: theirsExam.rows.map((r) => (r.id === 'row-2' ? { ...r, fixed: fix } : r)) } };

  // Changed here and at the company, and changed here with no proof of what the company took: the same either way.
  let changedHere = holding(holding(phone(), 'inspection', changedChecklist, checklist), 'exam', changedExam, exam);
  const unproven = holding(holding(phone({}, { unconfirmed: { 'inspection:in_sam': true, 'exam:ex_sam': true } }), 'inspection', changedChecklist, theirsChecklist), 'exam', changedExam, theirsExam);
  for (const before of [changedHere, unproven]) {
    const after = mergePage(before, page, reader(ANA, true));
    expect(after.inspections).toEqual([kept.inspection]);
    expect(after.exams).toEqual([kept.exam]);
    expect(words(after)).toEqual([]);
    // What goes is the additions, on the company's version.
    expect(waiting(after)).toEqual([
      { key: 'inspection:in_sam', rev: revOf(kept.inspection), base: revOf(theirsChecklist) },
      { key: 'exam:ex_sam', rev: revOf(kept.exam), base: revOf(theirsExam) },
    ]);
  }
  // Changed only in what was signed, with nothing to add: the company's stands, and nothing goes.
  const signedOnlyChecklist: Inspection = { ...changedChecklist, decision: undefined };
  const signedOnlyExam: AreaExam = { ...changedExam, rows: changedExam.rows.map((r) => ({ ...r, fixed: undefined })) };
  changedHere = holding(holding(phone(), 'inspection', signedOnlyChecklist, checklist), 'exam', signedOnlyExam, exam);
  const plain = mergePage(changedHere, page, reader(ANA, true));
  expect(plain.inspections).toEqual([theirsChecklist]);
  expect(plain.exams).toEqual([theirsExam]);
  expect(waiting(plain)).toEqual([]);
});

it('taking or dropping a record clears its sent mark and its hold', () => {
  const taken = clockedIn('sh_taken', SAM, at(3, 6));
  const dropped = clockedIn('sh_dropped', BO, at(3, 6));
  const base = clockedOut(clockedIn('sh_put', AVERY, at(3, 6)), at(3, 16));
  const kept = clockedIn('sh_kept', LEE, at(3, 6));
  const keys = ['shift:sh_taken', 'shift:sh_dropped', 'shift:sh_put', 'shift:sh_kept', 'shift:sh_not_on_the_page'];
  const marks = { sent: Object.fromEntries(keys.map((k) => [k, 'a-version-sent'])), held: Object.fromEntries(keys.map((k) => [k, { rev: 'a-version-refused', reason: 'not_yours' as const }])) };
  let before = phone({}, marks);
  before = holding(before, 'shift', taken, taken);
  before = holding(before, 'shift', dropped, dropped);
  before = holding(before, 'shift', endSetBy(base, ANA, at(3, 16, 30), at(4, 7)), base);
  before = holding(before, 'shift', lunched(kept, at(3, 11)), kept);

  const page = [
    rowOf('shift', clockedOut(taken, at(3, 16))),
    row('shift', 'sh_dropped', null),
    // Changed on both sides: through onTop.
    rowOf('shift', endSetBy(base, RILEY, at(3, 17), at(4, 8))),
    // Changed here only: it still waits, and so do its marks.
    rowOf('shift', kept),
  ];
  const after = mergePage(before, page, reader(ANA, true));
  const left = ['shift:sh_kept', 'shift:sh_not_on_the_page'];
  expect(Object.keys(after.receiving.sent).sort()).toEqual(left);
  expect(Object.keys(after.receiving.held).sort()).toEqual(left);
});

// ---- The four kinds, after the seven ------------------------------------------------------------------------

it('a completion and the unit it lowers on one page leave the unit lowered and nothing to send', () => {
  // Sam's phone holds his open request on T-14, which keeps the unit marked for a defect. Lee completed it on his.
  const open = requested('mrf_1042', 1042, SAM, at(3, 8));
  const done = completed(started(assigned(open, ANA, LEE, at(3, 9)), LEE, at(3, 10)), LEE, at(3, 15), 'Replaced the mirror.');
  const marked = unit({ status: 'defect' });
  let before = phone({ equipment: [marked], synced: { 'equipment:eq_t14': revOf(marked) } }, { role: 'employee', units: { eq_t14: { status: 'defect', meter: 1200 } } });
  before = holding(before, 'mrf', open, open);
  // The unit's row comes first on the page, ahead of the completion that lowers it.
  const unitRow = rowOf('equipment', unit());
  const page = [unitRow, rowOf('mrf', done)];

  const after = mergePage(before, page, reader(SAM));
  expect(after.mrfs).toEqual([done]);
  expect(after.equipment).toEqual([unit()]);
  expect(changesToSend(dataOf(after), after.synced, new Set()).filter((c) => c.kind === 'equipment' || c.kind === 'mrf')).toEqual([]);

  // Merged against the requests as they were, the open one would hold the unit at a defect, and a raise would go back.
  expect(mergeRows(before, [unitRow].filter(isReferenceRow), NOW).equipment).toEqual([marked]);
});

it('a unit taken out while someone else uses it is not kept in gone', () => {
  const held = phone({ equipment: [unit()], synced: { 'equipment:eq_t14': revOf(unit()) } }, { role: 'employee' });
  const takenOut = [row('equipment', 'eq_t14', null)];

  // Bo's use of it came from the company: on Sam's phone there is no use to end.
  const bos = mergePage({ ...held, opLogs: [inUse('use_bo', BO, at(20, 6))] }, takenOut, reader(SAM));
  expect(bos.equipment).toEqual([]);
  expect(bos.receiving.gone).toEqual({});

  // Sam's own use keeps the unit, so he can end it.
  const sams = inUse('use_sam', SAM, at(20, 6));
  expect(mergePage({ ...held, opLogs: [sams] }, takenOut, reader(SAM)).receiving.gone).toEqual({ eq_t14: unit() });

  // Ended at the company on the same page, it is no longer a use to end.
  const endedThere = mergePage(holding(held, 'opLog', sams, sams), [...takenOut, rowOf('opLog', ended(sams, at(20, 8)))], reader(SAM));
  expect(endedThere.receiving.gone).toEqual({});

  // With nobody known on the phone, no use is its person's.
  expect(mergePage({ ...held, opLogs: [sams] }, takenOut, reader(null)).receiving.gone).toEqual({});
});

it('a unit taken out while the person signed in uses it is kept in gone, though the phone’s sign-in is someone else’s', () => {
  // Sam's sign-in, with Ana signed in to the app (an account left from before one person per phone): she checked the unit out here.
  const held = phone({ equipment: [unit()], synced: { 'equipment:eq_t14': revOf(unit()) } }, { role: 'employee' });
  const takenOut = [row('equipment', 'eq_t14', null)];
  const samsPhone: MergeContext = { ...reader(SAM), whose: [SAM, ANA] };

  const anas = mergePage({ ...held, opLogs: [inUse('use_ana', ANA, at(20, 6))] }, takenOut, samsPhone);
  expect(anas.equipment).toEqual([]);
  expect(anas.receiving.gone).toEqual({ eq_t14: unit() });

  // Bo's use came from the company: still no use to end on this phone.
  expect(mergePage({ ...held, opLogs: [inUse('use_bo', BO, at(20, 6))] }, takenOut, samsPhone).receiving.gone).toEqual({});
});

it('merges the four kinds as mergeRows does', () => {
  const lee = person();
  const before = holding(
    phone({
      employees: [lee],
      equipment: [unit({ status: 'defect' })],
      areaSheets: [sheet({ title: 'Area A north' })],
      synced: { 'employee:emp_lee': revOf(lee), 'equipment:eq_t14': revOf(unit()), 'areaSheet:area-a': revOf(sheet()) },
    }),
    'shift',
    clockedIn('sh_sam', SAM, at(20, 6)),
  );
  const page = [
    rowOf('employee', person({ title: 'Mechanic', payrollId: '004417' })),
    row('employee', 'emp_gone', null),
    // Changed here and at the company: a unit's status is merged.
    rowOf('equipment', unit({ meter: 1260 })),
    // Changed here and at the company: the company's sheet stands, and the phone says so.
    rowOf('areaSheet', sheet({ rows: [{ id: 'row-1', label: 'Line one' }, { id: 'row-2', label: 'Line two' }] })),
    row('settings', 'company', sharedSettings(settings({ workweekStartsOn: 1 }))),
    // Not a unit this version can read.
    row('equipment', 'eq_odd', { id: 'eq_odd', unit: 'X-1' }),
  ];
  const four = mergeRows(before, page.filter(isReferenceRow), NOW);
  const all = mergePage(before, page, reader(ANA, true));

  expect(four.receiving.notices).toHaveLength(1);
  expect(four.receiving.unreadable).toEqual(['equipment:eq_odd']);
  const { employees, equipment, areaSheets, settings: merged, synced, receiving } = all;
  expect({ employees, equipment, areaSheets, settings: merged, synced, receiving }).toEqual(four);
  // The phone's own settings stay the phone's.
  expect(merged).toMatchObject({ workweekStartsOn: 1, lunchReminders: true, demoLocation: 'gps' });
  // And nothing of the seven kinds moved.
  for (const name of Object.values(LIST)) expect(all[name]).toBe(before[name]);
  expect(all.mrfSeq).toBe(1001);
  expect(all.ownShiftChanged).toBe(false);
});

it('returns the eleven kinds’ lists, synced and receiving, and nothing private that the state it was given holds', () => {
  const state = {
    ...phone(),
    session: { accountId: 'acct_1', employeeId: ANA },
    accounts: [{ id: 'acct_1', employeeId: ANA, email: '', provider: 'company', createdAt: NOW }],
    payRates: { [ANA]: 3150 },
  };
  const page = [rowOf('shift', clockedIn('sh_sam', SAM, at(20, 6))), row('settings', 'company', sharedSettings(settings()))];
  expect(Object.keys(mergePage(state, page, reader(ANA, true))).sort()).toEqual([
    'areaSheets',
    'denied',
    'employees',
    'equipment',
    'exams',
    'inspections',
    'leave',
    'mrfSeq',
    'mrfs',
    'opLogs',
    'ownShiftChanged',
    'receiving',
    'settings',
    'shifts',
    'synced',
  ]);
});

// ---- The cursor and the catch-up marks ------------------------------------------------------------------------

it('a page of only the seven kinds moves the cursor and does not mark the phone caught up', () => {
  const page = [
    { ...rowOf('shift', clockedIn('sh_sam', SAM, at(20, 6))), seq: 140 },
    { ...rowOf('mrf', requested('mrf_1042', 1042, SAM, at(20, 7))), seq: 180 },
  ];
  // A phone that has not caught up yet under this read.
  const first = mergePage(phone({}, { cursor: 100, caughtUpAt: null, wholeAt: null }), page, reader(ANA, true));
  expect(first.receiving).toMatchObject({ cursor: 180, caughtUpAt: null, wholeAt: null });
  // One that had: when it last did stays as it was.
  const later = mergePage(phone({}, { cursor: 100, caughtUpAt: NOW - DAY, wholeAt: NOW - DAY }), page, reader(ANA, true));
  expect(later.receiving).toMatchObject({ cursor: 180, caughtUpAt: NOW - DAY, wholeAt: NOW - DAY });
});

it('moves the cursor to the highest seq of every row of the page, whatever its kind, and never back', () => {
  const shiftRow = (n: number) => ({ ...rowOf('shift', clockedIn(`sh_${n}`, SAM, at(20, 6))), seq: n });
  const unitRow = (n: number) => ({ ...rowOf('equipment', unit()), seq: n });
  const unreadable = (n: number) => ({ ...row('leave', `lv_${n}`, { id: `lv_${n}` }), seq: n });
  const cursor = (rows: ReceivedRow[]) => mergePage(phone({}, { cursor: 100 }), rows, reader(ANA, true)).receiving.cursor;
  expect(cursor([unitRow(150), shiftRow(160)])).toBe(160);
  expect(cursor([shiftRow(170), unitRow(165)])).toBe(170);
  expect(cursor([shiftRow(120), unreadable(130)])).toBe(130);
  expect(cursor([shiftRow(40), unitRow(60)])).toBe(100);
  expect(cursor([])).toBe(100);
});

it('an empty page sets wholeAt only while the phone reads every kind', () => {
  const fresh = { caughtUpAt: null, wholeAt: null };
  // Reading the four kinds: caught up, which opens the account, and not yet whole.
  expect(mergePage(phone({}, { ...fresh, reads: 1 }), [], reader(ANA, true)).receiving).toMatchObject({ caughtUpAt: NOW, wholeAt: null });
  // Reading every kind.
  expect(mergePage(phone({}, { ...fresh, reads: RECEIVE_READS }), [], reader(ANA, true)).receiving).toMatchObject({ caughtUpAt: NOW, wholeAt: NOW });
  // A page with a row on it is not the end, whatever kinds it holds.
  for (const page of [[rowOf('equipment', unit())], [rowOf('shift', clockedIn('sh_sam', SAM, at(20, 6)))]]) {
    expect(mergePage(phone({}, { ...fresh, reads: RECEIVE_READS }), page, reader(ANA, true)).receiving).toMatchObject(fresh);
  }
  // Whole is when it first was; caught up is when it last was.
  const again = mergePage(phone({}, { caughtUpAt: NOW - DAY, wholeAt: NOW - DAY, reads: RECEIVE_READS }), [], reader(ANA, true));
  expect(again.receiving).toMatchObject({ caughtUpAt: NOW, wholeAt: NOW - DAY });
});

// ---- Request numbers ------------------------------------------------------------------------------------------

it('moves mrfSeq past received numbers within 10,000 of its own, and not past a forged one', () => {
  const numbered = (number: number) => rowOf('mrf', requested(`mrf_${number}`, number, SAM, at(20, 7)));
  const seqAfter = (...numbers: number[]) => mergePage(phone(), numbers.map(numbered), reader(ANA, true)).mrfSeq;
  expect(phone().mrfSeq).toBe(1001);
  expect(seqAfter(1500)).toBe(1501);
  // One it has given out already, or is about to.
  expect(seqAfter(900)).toBe(1001);
  expect(seqAfter(1001)).toBe(1002);
  // Exactly 10,000 on is within; one more is not.
  expect(seqAfter(11_001)).toBe(11_002);
  expect(seqAfter(11_002)).toBe(1001);
  // A forged number never moves it, and what comes after still does.
  expect(seqAfter(9_000_000)).toBe(1001);
  expect(seqAfter(9_000_000, 1500, 1200)).toBe(1501);

  // The request is taken all the same, and a row that does not read, or a deletion, moves nothing.
  const forged = mergePage(phone(), [numbered(9_000_000)], reader(ANA, true));
  expect(forged.mrfs.map((m) => m.number)).toEqual([9_000_000]);
  const unread = row('mrf', 'mrf_2000', { ...requested('mrf_2000', 2000, SAM, at(20, 7)), history: null });
  expect(mergePage(phone(), [unread, row('mrf', 'mrf_3000', null)], reader(ANA, true)).mrfSeq).toBe(1001);
});

// ---- Rows this version cannot read ----------------------------------------------------------------------------

const FIXTURE = fixtures as unknown as {
  good: { kind: TimedKind; id: string; data: Record<string, unknown> }[];
  bad: { kind: TimedKind; id: string; data: Record<string, unknown> }[];
  lenientOnly: { kind: TimedKind; id: string; data: Record<string, unknown> }[];
};

describe('readReceived', () => {
  it('reads a row of the seven kinds only in the strict shape, as the data that came', () => {
    expect(FIXTURE.good.length).toBeGreaterThan(0);
    for (const { kind, id, data } of FIXTURE.good) expect(readReceived(kind, id, data)).toBe(data);
    for (const { kind, id, data } of [...FIXTURE.bad, ...FIXTURE.lenientOnly]) expect({ id, read: readReceived(kind, id, data) }).toEqual({ id, read: null });
  });

  it('reads no row that names another id, holds a private field or is not a record', () => {
    const { kind, id, data } = FIXTURE.good[0];
    expect(readReceived(kind, 'another-id', data)).toBeNull();
    expect(readReceived(kind, id, { ...data, id: undefined })).toBeNull();
    expect(readReceived(kind, id, { ...data, clockIn: { ...(data.clockIn as object), hourlyRate: 3150 } })).toBeNull();
    expect(readReceived(kind, id, { ...data, payRates: {} })).toBeNull();
    for (const notARecord of [null, undefined, 'a shift', 7, [data]]) expect(readReceived(kind, id, notARecord)).toBeNull();
  });

  it('reads the four kinds as readRecord does', () => {
    expect(readReceived('equipment', 'eq_t14', unit())).toEqual(unit());
    expect(readReceived('equipment', 'eq_t14', { ...unit(), status: 'broken' })).toBeNull();
    expect(readReceived('employee', LEE, person())).toEqual(readRecord('employee', LEE, person()));
    expect(readReceived('areaSheet', 'area-a', sheet())).toEqual(sheet());
    expect(readReceived('settings', 'company', sharedSettings(settings()))).toEqual(sharedSettings(settings()));
    expect(readReceived('settings', 'company', settings())).toBeNull();
  });

  it('reads no row of a kind this version does not have', () => {
    expect(readReceived('timesheet' as SyncKind, 'ts_1', { id: 'ts_1' })).toBeNull();
  });
});

it('passes over a row of the seven kinds that is not the strict shape, holds a private field or names another id', () => {
  // Sam’s phone. His open shift has a lunch taken here that the company does not have yet; the request and the leave are in step.
  const open = clockedIn('sh_sam', SAM, at(3, 6));
  const shift = lunched(open, at(3, 11));
  const request = requested('mrf_1042', 1042, SAM, at(3, 8));
  const leave = paidLeave('lv_sam', SAM, 3);
  let before = phone({}, { cursor: 100, role: 'employee' });
  before = holding(before, 'shift', shift, open);
  before = holding(before, 'mrf', request, request);
  before = holding(before, 'leave', leave, leave);
  expect(revOf(shift)).not.toBe(before.synced['shift:sh_sam']);

  const { lunches: _, ...noLunches } = endSetBy(open, ANA, at(3, 17), at(4, 7));
  const page = [
    // Not the strict shape: a shift with no list of lunches.
    { ...row('shift', 'sh_sam', noLunches), seq: 201 },
    // A private field, deep in it.
    { ...row('mrf', 'mrf_1042', { ...started(request, LEE, at(3, 10)), items: [{ label: 'Mirrors', rate: 3150 }] }), seq: 202 },
    // Another record's data under this id.
    { ...row('leave', 'lv_sam', paidLeave('lv_bo', BO, 3)), seq: 203 },
    // A kind this version does not have.
    { ...row('timesheet' as SyncKind, 'ts_1', { id: 'ts_1' }), seq: 204 },
  ];
  const after = mergePage(before, page, reader(SAM));
  // The phone’s copy and version stay as they were: the shift is still the one with the lunch, on the version it was taken from.
  for (const name of Object.values(LIST)) expect(after[name]).toBe(before[name]);
  expect(after.shifts).toEqual([shift]);
  expect(after.synced).toEqual(before.synced);
  expect(after.synced['shift:sh_sam']).toBe(revOf(open));
  expect(words(after)).toEqual([]);
  // The merge lists each key, with where its row was on the company's list and the epoch it was passed over in, and
  // that is all it does about them.
  expect(after.receiving.unreadable).toEqual(['shift:sh_sam', 'mrf:mrf_1042', 'leave:lv_sam', 'timesheet:ts_1']);
  expect(after.receiving.unreadableSeq).toEqual({ 'shift:sh_sam': 201, 'mrf:mrf_1042': 202, 'leave:lv_sam': 203, 'timesheet:ts_1': 204 });
  expect(after.receiving.unreadableIn).toEqual({ 'shift:sh_sam': 1, 'mrf:mrf_1042': 1, 'leave:lv_sam': 1, 'timesheet:ts_1': 1 });
  // The cursor still moves past them.
  expect(after.receiving.cursor).toBe(204);

  // Once a row of it reads, or it is deleted, it is off the list, its place and its epoch with it.
  const read = mergePage({ ...before, ...after }, [rowOf('shift', endSetBy(shift, ANA, at(3, 17), at(4, 7))), row('leave', 'lv_sam', null)], reader(SAM));
  expect(read.receiving.unreadable).toEqual(['mrf:mrf_1042', 'timesheet:ts_1']);
  expect(read.receiving.unreadableSeq).toEqual({ 'mrf:mrf_1042': 202, 'timesheet:ts_1': 204 });
  expect(read.receiving.unreadableIn).toEqual({ 'mrf:mrf_1042': 1, 'timesheet:ts_1': 1 });

  // A later version passed over too, in a later epoch: its row is where the company's list has it now, and the epoch
  // is the one it was last passed over in.
  const later = { ...row('mrf', 'mrf_1042', { ...started(request, LEE, at(3, 12)), items: [{ label: 'Mirrors', rate: 3150 }] }), seq: 300 };
  const again = mergePage({ ...before, ...read, receiving: { ...read.receiving, epoch: 2 } }, [later], reader(SAM));
  expect(again.receiving.unreadable).toEqual(['mrf:mrf_1042', 'timesheet:ts_1']);
  expect(again.receiving.unreadableSeq).toEqual({ 'mrf:mrf_1042': 300, 'timesheet:ts_1': 204 });
  expect(again.receiving.unreadableIn).toEqual({ 'mrf:mrf_1042': 2, 'timesheet:ts_1': 1 });
});

it('at the end of a read lets go of a row passed over in an earlier epoch that did not come in this one, and keeps the rest', () => {
  // A supervisor's phone that has read every kind whole, reading under epoch 4 from just below the first row it passed
  // over, with no window: a start's read. It passed three rows over: Bo's shift and a request in epoch 3, and Sam's
  // paid leave in this one. Every epoch's read begins at or below each listed row's place.
  const listed = {
    epoch: 4,
    cursor: 170,
    wholeAt: NOW - DAY,
    unreadable: ['shift:sh_bo', 'mrf:mrf_1042', 'leave:lv_sam'],
    unreadableSeq: { 'shift:sh_bo': 150, 'mrf:mrf_1042': 160, 'leave:lv_sam': 170 },
    unreadableIn: { 'shift:sh_bo': 3, 'mrf:mrf_1042': 3, 'leave:lv_sam': 4 },
  };
  const before = phone({}, listed);
  // The request comes again, and this version still cannot read it: it is of this epoch now, at its new place.
  const again = { ...row('mrf', 'mrf_1042', { ...requested('mrf_1042', 1042, SAM, at(19, 7)), history: null }), seq: 180 };
  const page = mergePage(before, [again], reader(ANA, true));
  expect(page.receiving.unreadable).toEqual(listed.unreadable);
  expect(page.receiving.unreadableSeq).toEqual({ ...listed.unreadableSeq, 'mrf:mrf_1042': 180 });
  expect(page.receiving.unreadableIn).toEqual({ ...listed.unreadableIn, 'mrf:mrf_1042': 4 });
  const read = { ...before, ...page };

  // A page with a row on it is not the end of the read, whatever kinds it holds: nothing leaves the list.
  for (const rows of [[rowOf('shift', clockedIn('sh_sam', SAM, at(20, 6)))], [rowOf('equipment', unit())]]) {
    expect(mergePage(read, rows, reader(ANA, true)).receiving).toMatchObject({ unreadable: listed.unreadable, unreadableIn: page.receiving.unreadableIn });
  }

  // The empty page ends it. Bo's shift did not come in this epoch, whose read, of every kind with no window, brings
  // every row this sign-in receives after where it began: this sign-in no longer receives it. It leaves the list with
  // its place and its epoch. The request that came again and the leave passed over in this epoch stay.
  const end = mergePage(read, [], reader(ANA, true));
  expect(end.receiving.unreadable).toEqual(['mrf:mrf_1042', 'leave:lv_sam']);
  expect(end.receiving.unreadableSeq).toEqual({ 'mrf:mrf_1042': 180, 'leave:lv_sam': 170 });
  expect(end.receiving.unreadableIn).toEqual({ 'mrf:mrf_1042': 4, 'leave:lv_sam': 4 });
  expect(end.receiving.caughtUpAt).toBe(NOW);
  // Nothing else on the phone goes with it: it never had the shift.
  for (const name of Object.values(LIST)) expect(end[name]).toBe(read[name]);
  expect(end.synced).toEqual(read.synced);
  // And the next empty page of the same epoch lets nothing more go.
  expect(mergePage({ ...read, ...end }, [], reader(ANA, true)).receiving.unreadable).toEqual(['mrf:mrf_1042', 'leave:lv_sam']);
});

it('at the end of a read with a window, or of the four kinds alone, keeps a row of the seven kinds passed over in an earlier epoch, as of this epoch', () => {
  // A phone under epoch 4, reading from 0. It passed over Bo's shift and a sheet in epoch 3, and a request before it
  // kept epochs (the version 13 step gives it −1).
  const listed = {
    epoch: 4,
    cursor: 170,
    unreadable: ['shift:sh_bo', 'areaSheet:old', 'mrf:mrf_1042'],
    unreadableSeq: { 'shift:sh_bo': 150, 'areaSheet:old': 155, 'mrf:mrf_1042': 0 },
    unreadableIn: { 'shift:sh_bo': 3, 'areaSheet:old': 3, 'mrf:mrf_1042': -1 },
  };
  // The epoch's first read of every kind, within the window (wholeAt not set yet), and a read of the four kinds alone.
  for (const how of [{ reads: RECEIVE_READS, wholeAt: null }, { reads: 1, wholeAt: null }]) {
    const read = phone({}, { ...listed, ...how });
    // Every read brings each row of the four kinds after where it began: the sheet did not come, and it leaves. Neither
    // read brings every row of the seven kinds this sign-in receives, so it cannot tell whether the shift and the request
    // still come: they stay, with their places, as of this epoch, for a read that can tell (a start's, with no window).
    const end = mergePage(read, [], reader(ANA, true));
    expect(end.receiving.unreadable).toEqual(['shift:sh_bo', 'mrf:mrf_1042']);
    expect(end.receiving.unreadableSeq).toEqual({ 'shift:sh_bo': 150, 'mrf:mrf_1042': 0 });
    expect(end.receiving.unreadableIn).toEqual({ 'shift:sh_bo': 4, 'mrf:mrf_1042': 4 });
    // A later read of the same epoch goes on from the cursor, above them, with no window once the phone has read every
    // kind whole: its end lets nothing go.
    const later = mergePage({ ...read, ...end }, [], reader(ANA, true));
    expect(later.receiving.unreadable).toEqual(['shift:sh_bo', 'mrf:mrf_1042']);
    expect(later.receiving.unreadableIn).toEqual({ 'shift:sh_bo': 4, 'mrf:mrf_1042': 4 });
  }
});

// ---- The open shift of the phone's person ---------------------------------------------------------------------

it('reports when the signed-in person’s open shift changed', () => {
  const open = clockedIn('sh_sam', SAM, at(20, 6));
  const mine = holding(phone({}, { role: 'employee' }), 'shift', open, open);
  const changed = (state: MergeState, rows: ReceivedRow[], ctx = reader(SAM)) => mergePage(state, rows, ctx).ownShiftChanged;

  // Closed by a supervisor, changed at the company, or taken off.
  expect(changed(mine, [rowOf('shift', endSetBy(open, ANA, at(20, 8), at(20, 8, 30)))])).toBe(true);
  expect(changed(mine, [rowOf('shift', lunched(open, at(20, 8)))])).toBe(true);
  expect(changed(mine, [row('shift', 'sh_sam', null)])).toBe(true);
  // Taken from the company: the phone had none.
  expect(changed(phone({}, { role: 'employee' }), [rowOf('shift', open)])).toBe(true);

  // The same version, an empty page, or a page about something else.
  expect(changed(mine, [rowOf('shift', open)])).toBe(false);
  expect(changed(mine, [])).toBe(false);
  expect(changed(mine, [rowOf('mrf', requested('mrf_1042', 1042, BO, at(20, 7)))])).toBe(false);
  // A punch made here that still waits: the shift is as the phone has it.
  expect(changed(holding(phone({}, { role: 'employee' }), 'shift', lunched(open, at(20, 8)), open), [rowOf('shift', open)])).toBe(false);
  // Someone else's open shift, taken or closed.
  const bos = clockedIn('sh_bo', BO, at(20, 6));
  expect(changed(mine, [rowOf('shift', bos)])).toBe(false);
  expect(changed(holding(mine, 'shift', bos, bos), [rowOf('shift', endSetBy(bos, ANA, at(20, 8), at(20, 8, 30)))])).toBe(false);
  // Their own closed shift, corrected.
  const closed = clockedOut(clockedIn('sh_sam_old', SAM, at(18, 6)), at(18, 16));
  expect(changed(holding(mine, 'shift', closed, closed), [rowOf('shift', endSetBy(closed, ANA, at(18, 16, 30), at(19, 7)))])).toBe(false);
  // The phone of someone else, or of nobody known.
  expect(changed(mine, [rowOf('shift', endSetBy(open, ANA, at(20, 8), at(20, 8, 30)))], reader(BO))).toBe(false);
  expect(changed(mine, [rowOf('shift', endSetBy(open, ANA, at(20, 8), at(20, 8, 30)))], reader(null))).toBe(false);
});

it('ownShiftChanged answers for anyone of the phone’s own people', () => {
  // Sam's sign-in, with Ana signed in to the app (an account left from before one person per phone): she is on the
  // clock here, and the reminders follow her.
  const samsPhone: MergeContext = { ...reader(SAM), whose: [SAM, ANA] };
  const anas = clockedIn('sh_ana', ANA, at(20, 6));
  const held = holding(phone({}, { role: 'employee' }), 'shift', anas, anas);
  const changed = (state: MergeState, rows: ReceivedRow[], ctx = samsPhone) => mergePage(state, rows, ctx).ownShiftChanged;

  // Closed by a supervisor, changed at the company, or taken off.
  expect(changed(held, [rowOf('shift', endSetBy(anas, RILEY, at(20, 8), at(20, 8, 30)))])).toBe(true);
  expect(changed(held, [rowOf('shift', lunched(anas, at(20, 8)))])).toBe(true);
  expect(changed(held, [row('shift', 'sh_ana', null)])).toBe(true);
  // Taken from the company: the phone had none.
  expect(changed(phone({}, { role: 'employee' }), [rowOf('shift', anas)])).toBe(true);
  // The sign-in's own person's, as ever.
  const sams = clockedIn('sh_sam', SAM, at(20, 6));
  expect(changed(holding(held, 'shift', sams, sams), [rowOf('shift', endSetBy(sams, RILEY, at(20, 8), at(20, 8, 30)))])).toBe(true);

  // The same version, or someone else's open shift taken or closed.
  expect(changed(held, [rowOf('shift', anas)])).toBe(false);
  const bos = clockedIn('sh_bo', BO, at(20, 6));
  expect(changed(held, [rowOf('shift', bos)])).toBe(false);
  expect(changed(holding(held, 'shift', bos, bos), [rowOf('shift', endSetBy(bos, RILEY, at(20, 8), at(20, 8, 30)))])).toBe(false);
  // On a phone where Ana is not one of its own people, her shift is someone else's.
  expect(changed(held, [rowOf('shift', endSetBy(anas, RILEY, at(20, 8), at(20, 8, 30)))], reader(SAM))).toBe(false);
});

// ---- A record's place in its list -----------------------------------------------------------------------------

it('a record new to the phone goes in its list by the time it was made', () => {
  // The phone holds three of Bo's shifts in the order they were made.
  const mon = clockedOut(clockedIn('sh_mon', BO, at(16, 6)), at(16, 16));
  const wed = clockedOut(clockedIn('sh_wed', BO, at(18, 6)), at(18, 16));
  const fri = clockedIn('sh_fri', BO, at(20, 6));
  let before = phone();
  for (const shift of [mon, wed, fri]) before = holding(before, 'shift', shift, shift);
  // Sam's come after them: one older than all, two between, one made the same minute as Wednesday's, and the newest.
  const sun = clockedOut(clockedIn('sh_sam_sun', SAM, at(15, 6)), at(15, 16));
  const tue = clockedOut(clockedIn('sh_sam_tue', SAM, at(17, 6)), at(17, 16));
  const wedToo = clockedOut(clockedIn('sh_sam_wed', SAM, at(18, 6)), at(18, 16));
  const thu = clockedOut(clockedIn('sh_sam_thu', SAM, at(19, 6)), at(19, 16));
  const sat = clockedIn('sh_sam_sat', SAM, at(21, 6));
  // A new version of Wednesday's comes too: a record the phone had keeps its place when it is replaced.
  const wedCorrected = endSetBy(wed, ANA, at(18, 16, 30), at(19, 7));
  const page = [rowOf('shift', thu), rowOf('shift', sat), rowOf('shift', sun), rowOf('shift', wedToo), rowOf('shift', tue), rowOf('shift', wedCorrected)];
  const after = mergePage(before, page, reader(ANA, true));
  expect(after.shifts.map((s) => s.id)).toEqual(['sh_sam_sun', 'sh_mon', 'sh_sam_tue', 'sh_wed', 'sh_sam_wed', 'sh_sam_thu', 'sh_fri', 'sh_sam_sat']);
  expect(after.shifts[3]).toEqual(wedCorrected);
  // The newest stays last.
  expect(after.shifts[after.shifts.length - 1]).toEqual(sat);

  // Records already in a list keep their places, though not in the order they were made; a new one goes after the
  // last one made at or before it, scanning from the end.
  const unsorted = holding(holding(phone(), 'shift', fri, fri), 'shift', mon, mon);
  expect(mergePage(unsorted, [rowOf('shift', wed)], reader(ANA, true)).shifts.map((s) => s.id)).toEqual(['sh_fri', 'sh_mon', 'sh_wed']);
  expect(mergePage(unsorted, [rowOf('shift', sun)], reader(ANA, true)).shifts.map((s) => s.id)).toEqual(['sh_sam_sun', 'sh_fri', 'sh_mon']);

  // Every kind, by its time: an older one received after a newer one goes before it.
  const pairs: [TimedKind, Rec, Rec][] = [
    ['shift', clockedIn('a', SAM, at(16, 6)), clockedIn('b', SAM, at(18, 6))],
    ['denied', turnedDown('a', SAM, at(16, 6)), turnedDown('b', SAM, at(18, 6))],
    ['leave', paidLeave('a', SAM, 16), paidLeave('b', SAM, 18)],
    ['inspection', signed('a', SAM, at(16, 6)), signed('b', SAM, at(18, 6))],
    ['opLog', inUse('a', SAM, at(16, 6)), inUse('b', SAM, at(18, 6))],
    ['exam', examined('a', SAM, at(16, 6)), examined('b', SAM, at(18, 6))],
    ['mrf', requested('a', 1500, SAM, at(16, 6)), requested('b', 1501, SAM, at(18, 6))],
  ];
  for (const [kind, older, newer] of pairs) {
    const got = mergePage(holding(phone(), kind, newer, newer), [rowOf(kind, older)], reader(ANA, true))[LIST[kind]] as Rec[];
    expect({ kind, ids: got.map((r) => r.id) }).toEqual({ kind, ids: ['a', 'b'] });
  }
  // A request goes by when it was made, not when it was completed.
  const madeTue = completed(requested('mrf_tue', 1502, SAM, at(17, 6)), LEE, at(21, 6), 'Replaced the mirror.');
  let requests = phone();
  for (const mrf of [requested('mrf_mon', 1503, SAM, at(16, 6)), requested('mrf_wed', 1504, SAM, at(18, 6))]) requests = holding(requests, 'mrf', mrf, mrf);
  expect(mergePage(requests, [rowOf('mrf', madeTue)], reader(ANA, true)).mrfs.map((m) => m.id)).toEqual(['mrf_mon', 'mrf_tue', 'mrf_wed']);
});

it('a record taken off here that the company still has comes back in its place, by the time it was made', () => {
  // Bo's paid leave for Monday and Wednesday is on the phone. Tuesday's was taken off here; the company has it still.
  const mon = paidLeave('lv_mon', BO, 16);
  const tue = paidLeave('lv_tue', BO, 17);
  const wed = paidLeave('lv_wed', BO, 18);
  let before = phone({}, { role: 'employee' });
  for (const entry of [mon, wed]) before = holding(before, 'leave', entry, entry);
  before = { ...before, synced: { ...before.synced, 'leave:lv_tue': revOf(tue) } };
  // A crew phone cannot take it off: it is back, between the two, and the newest is still last.
  const back = mergePage(before, [rowOf('leave', tue)], reader(SAM));
  expect(back.leave.map((l) => l.id)).toEqual(['lv_mon', 'lv_tue', 'lv_wed']);
  expect(words(back)).toEqual([NOT_SENT_HERE('Bo Lark’s paid leave on Tue, Nov 17')]);
  // On a supervisor's phone, changed at the company after the phone had it: back too, in its place.
  const changed = { ...tue, hours: 400 };
  const supervisors = { ...before, receiving: { ...before.receiving, role: 'supervisor' as const } };
  const overtaken = mergePage(supervisors, [rowOf('leave', changed)], reader(ANA, true));
  expect(overtaken.leave.map((l) => l.id)).toEqual(['lv_mon', 'lv_tue', 'lv_wed']);
  expect(overtaken.leave[1]).toEqual(changed);
});

it('a page with no rows of the four kinds leaves the roster, fleet, sheets and settings as the same objects', () => {
  const before = phone({ employees: [person()], equipment: [unit()], areaSheets: [sheet()] });
  const pages: ReceivedRow[][] = [[], [rowOf('shift', clockedIn('sh_sam', SAM, at(20, 6)))], [row('leave', 'lv_gone', null)]];
  for (const page of pages) {
    const after = mergePage(before, page, reader(ANA, true));
    expect({ rows: page.length, employees: after.employees === before.employees, equipment: after.equipment === before.equipment }).toEqual({ rows: page.length, employees: true, equipment: true });
    expect({ rows: page.length, areaSheets: after.areaSheets === before.areaSheets, settings: after.settings === before.settings }).toEqual({ rows: page.length, areaSheets: true, settings: true });
  }
  // A page with a row of the four kinds makes their lists anew, as before.
  const withAPerson = mergePage(before, [rowOf('employee', person({ title: 'Mechanic' }))], reader(ANA, true));
  expect(withAPerson.employees).not.toBe(before.employees);
  expect(withAPerson.employees).toEqual([person({ title: 'Mechanic' })]);
});

// ---- The same page again --------------------------------------------------------------------------------------

it('applying a page twice changes nothing the second time', () => {
  const ctx = reader(ANA, true);
  const inStep = clockedIn('sh_in_step', SAM, at(19, 6));
  const waits = clockedIn('sh_waits', BO, at(19, 6));
  const both = clockedOut(clockedIn('sh_both', AVERY, at(18, 6)), at(18, 16));
  const off = clockedOut(clockedIn('sh_off', LEE, at(18, 6)), at(18, 16));
  const removed = paidLeave('lv_removed', SAM, 10);
  const overtaken = paidLeave('lv_overtaken', BO, 10);
  const made = requested('mrf_1042', 1042, ANA, at(3, 8));
  const hers = completed(assigned(made, ANA, BO, at(3, 9)), ANA, at(3, 15), 'Replaced the mirror.');
  const exam = examined('ex_off', ANA, at(18, 6, 30));
  const lee = person();

  let before = phone(
    {
      employees: [lee],
      equipment: [unit({ status: 'defect' })],
      areaSheets: [sheet({ title: 'Area A north' })],
      synced: {
        'employee:emp_lee': revOf(lee),
        'equipment:eq_t14': revOf(unit()),
        'areaSheet:area-a': revOf(sheet()),
        'leave:lv_removed': revOf(removed),
        'leave:lv_overtaken': revOf(overtaken),
      },
    },
    {
      cursor: 100,
      unconfirmed: { 'mrf:mrf_1042': true, 'leave:lv_removed': true },
      sent: { 'shift:sh_in_step': 'a-version-sent' },
      held: { 'shift:sh_off': { rev: 'a-version-refused', reason: 'not_yours' } },
    },
  );
  before = holding(before, 'shift', inStep, inStep);
  before = holding(before, 'shift', lunched(waits, at(19, 11)), waits);
  before = holding(before, 'shift', endSetBy(both, ANA, at(18, 16, 30), at(19, 7)), both);
  before = holding(before, 'shift', off, off);
  before = holding(before, 'mrf', hers, hers);
  before = holding(before, 'exam', exam);

  const page = [
    rowOf('shift', lunched(inStep, at(19, 11))),
    rowOf('shift', waits),
    rowOf('shift', endSetBy(both, RILEY, at(18, 17), at(19, 8))),
    row('shift', 'sh_off', null),
    rowOf('shift', clockedIn('sh_new', RILEY, at(20, 6))),
    rowOf('leave', removed),
    rowOf('leave', { ...overtaken, hours: 400 }),
    rowOf('mrf', assigned(made, RILEY, LEE, at(3, 8, 30))),
    rowOf('mrf', requested('mrf_1500', 1500, SAM, at(19, 9))),
    row('exam', 'ex_off', null),
    row('opLog', 'use_odd', { id: 'use_odd' }),
    rowOf('employee', person({ title: 'Mechanic' })),
    rowOf('equipment', unit({ meter: 1260 })),
    rowOf('areaSheet', sheet({ rows: [{ id: 'row-1', label: 'Line one' }, { id: 'row-2', label: 'Line two' }] })),
    row('settings', 'company', sharedSettings(settings({ workweekStartsOn: 1 }))),
  ];

  const given = JSON.stringify([before, page]);
  const once = mergePage(before, page, ctx);
  // The merge writes to nothing it is given: not the state, and not the rows.
  expect(JSON.stringify([before, page])).toBe(given);
  // The page did what the table says, with a sentence for each thing not sent.
  expect(words(once)).toHaveLength(5);
  expect(once.mrfSeq).toBe(1501);
  expect(once.receiving.unreadable).toEqual(['opLog:use_odd']);
  expect([once.receiving.unconfirmed, once.receiving.sent, once.receiving.held]).toEqual([{}, {}, {}]);
  expect(waiting(once).map((c) => c.key).sort()).toEqual(['leave:lv_removed', 'mrf:mrf_1042', 'shift:sh_waits']);

  const twice = mergePage({ ...before, ...once }, page, ctx);
  expect(twice).toEqual({ ...once, ownShiftChanged: false });
  // Nothing of the seven kinds was put in a new list, no second notice was made, and the same changes wait.
  for (const name of Object.values(LIST)) expect(twice[name]).toBe(once[name]);
  expect(twice.receiving.notices).toEqual(once.receiving.notices);
  expect(waiting(twice)).toEqual(waiting(once));
});

// ---- The four kinds, by mergeRows ------------------------------------------------------------------------
// Moved here from receive.test.ts with mergeRows and readRecord. One test per row of the merge's table, on a
// supervisor's phone and on a crew phone, the unit's status merged three ways and held to this phone's own open
// requests, and the shape a row must have to be read at all (the same good and bad records the server is held
// to). Within this block the helpers are the ones these were written with: `phone`, `row` and the records.

describe('the four kinds, by mergeRows', () => {
  const fixtures = sharedRecords;
  const NOW = 1763300000000;
  const DAY = 86_400_000;
  const COMPANY = 'company-a';

  const person = (extra: Partial<Employee> = {}): Employee => ({ id: 'emp_lee', firstName: 'Lee', lastName: 'Park', role: 'employee', active: true, ...extra });
  const unit = (extra: Partial<Equipment> = {}): Equipment => ({
    id: 'eq_t14',
    unit: 'T-14',
    category: 'haul_truck',
    make: 'Made-up',
    model: 'HX 40',
    status: 'ready',
    meter: 1200,
    meterUnit: 'hrs',
    ...extra,
  });
  const sheet = (extra: Partial<AreaSheet> = {}): AreaSheet => ({ id: 'wash-bay', title: 'Wash bay', rows: [{ id: 'r1', label: 'Walkways' }], active: true, ...extra });
  const settings = (extra: Partial<Settings> = {}): Settings => ({
    company: { name: 'Test Pit A', state: 'NV', pay: null },
    site: null,
    workweekStartsOn: 0,
    lunchReminders: true,
    allowSectionAllOk: false,
    demoLocation: 'gps',
    ...extra,
  });
  const PIN = { name: 'Test Pit A', center: { lat: 39.5, lng: -118.25 }, radiusM: 800 };

  let seq = 100;
  type Kind = ReferenceRow['kind'];
  /** A row as read_shared_records hands it over: the server's version of the whole record. */
  function row(kind: Kind, id: string, data: object | null): ReferenceRow {
    seq += 1;
    return data === null ? { kind, id, rev: 'deleted', seq, deleted: true, data: {} } : { kind, id, rev: revOf(data), seq, deleted: false, data };
  }
  const settingsRow = (s: Settings) => row('settings', 'company', sharedSettings(s));
  const formOf = (kind: Kind, record: object) => (kind === 'settings' ? sharedSettings(record as Settings) : record);

  /** A connected phone that has caught up once, with the company's sign-in in this role. */
  function phone(role: Role | 'none' | null = 'supervisor', extra: Partial<ReceiveState> = {}): ReceiveState {
    return {
      employees: [],
      equipment: [],
      areaSheets: [],
      settings: settings(),
      mrfs: [],
      opLogs: [],
      synced: {},
      receiving: { ...freshReceiving(COMPANY), role, caughtUpAt: NOW - DAY, cursor: 100 },
      ...extra,
    };
  }

  /** The phone holds this version as the one the server last had: in step. */
  function inStep(state: ReceiveState, kind: Kind, id: string, record: object): ReceiveState {
    return { ...state, synced: { ...state.synced, [`${kind}:${id}`]: revOf(formOf(kind, record)) } };
  }

  const words = (state: { receiving: { notices: readonly { words: string }[] } }) => state.receiving.notices.map((n) => n.words);

  /** The records changesToSend reads, from the merged state. */
  function dataOf(state: ReturnType<typeof mergeRows>): SyncData {
    return {
      employees: state.employees,
      equipment: state.equipment,
      areaSheets: state.areaSheets,
      settings: state.settings,
      shifts: [],
      denied: [],
      leave: [],
      inspections: [],
      opLogs: [],
      exams: [],
      mrfs: [],
    } as SyncData;
  }

  // ---- A person ---------------------------------------------------------------------------------------

  describe('a person', () => {
    it('is always the company’s version, with no notice', () => {
      const before = inStep(phone('supervisor', { employees: [person()] }), 'employee', 'emp_lee', person());
      const changed = person({ title: 'Loader operator', payrollId: '004417' });
      const after = mergeRows(before, [row('employee', 'emp_lee', changed)], NOW);
      expect(after.employees).toEqual([changed]);
      expect(after.synced['employee:emp_lee']).toBe(revOf(changed));
      expect(after.receiving.notices).toEqual([]);
    });

    it('comes without a payroll ID on a phone whose sign-in is not a supervisor’s, its version still the server’s', () => {
      const r = row('employee', 'emp_lee', person({ payrollId: '004417' }));
      const after = mergeRows(phone('employee'), [r], NOW);
      expect(after.employees).toEqual([person()]);
      expect(after.synced['employee:emp_lee']).toBe(r.rev);
    });

    it('is taken off with its synced entry when the company deletes them', () => {
      const before = inStep(phone('employee', { employees: [person()] }), 'employee', 'emp_lee', person());
      const after = mergeRows(before, [row('employee', 'emp_lee', null)], NOW);
      expect(after.employees).toEqual([]);
      expect(after.synced).toEqual({});
    });
  });

  // ---- A sheet and the settings, on a supervisor's phone ------------------------------------------------

  describe('an area sheet on a supervisor’s phone', () => {
    it('R deleted, no L: S dropped', () => {
      const before = { ...phone(), synced: { 'areaSheet:wash-bay': revOf(sheet()) } };
      const after = mergeRows(before, [row('areaSheet', 'wash-bay', null)], NOW);
      expect(after.areaSheets).toEqual([]);
      expect(after.synced).toEqual({});
    });

    it('R deleted, L there: L and S off together', () => {
      const before = inStep(phone('supervisor', { areaSheets: [sheet()] }), 'areaSheet', 'wash-bay', sheet());
      const after = mergeRows(before, [row('areaSheet', 'wash-bay', null)], NOW);
      expect(after.areaSheets).toEqual([]);
      expect(after.synced).toEqual({});
    });

    it('R live, no L, no S: L = R', () => {
      const after = mergeRows(phone(), [row('areaSheet', 'wash-bay', sheet())], NOW);
      expect(after.areaSheets).toEqual([sheet()]);
      expect(after.synced['areaSheet:wash-bay']).toBe(revOf(sheet()));
    });

    it('R live, no L, S there: L = R, quietly (the app takes no sheet off)', () => {
      const before = { ...phone(), synced: { 'areaSheet:wash-bay': revOf(sheet()) } };
      const after = mergeRows(before, [row('areaSheet', 'wash-bay', sheet({ title: 'Wash bay north' }))], NOW);
      expect(after.areaSheets).toEqual([sheet({ title: 'Wash bay north' })]);
      expect(after.receiving.notices).toEqual([]);
    });

    it('R live, L there, no S: L = R, with a notice when the phone’s differed', () => {
      const mine = sheet({ rows: [{ id: 'r1', label: 'Walkways' }, { id: 'r2', label: 'Hose reel' }] });
      const after = mergeRows(phone('supervisor', { areaSheets: [mine] }), [row('areaSheet', 'wash-bay', sheet())], NOW);
      expect(after.areaSheets).toEqual([sheet()]);
      expect(words(after)).toEqual([
        'The Wash bay sheet was already on the company’s list, so this phone now shows the company’s. Your version was not sent; change it again if it is still wanted.',
      ]);
      const same = mergeRows(phone('supervisor', { areaSheets: [sheet()] }), [row('areaSheet', 'wash-bay', sheet())], NOW);
      expect(same.receiving.notices).toEqual([]);
    });

    it('R live, L not changed here: L = R', () => {
      const before = inStep(phone('supervisor', { areaSheets: [sheet()] }), 'areaSheet', 'wash-bay', sheet());
      const after = mergeRows(before, [row('areaSheet', 'wash-bay', sheet({ active: false }))], NOW);
      expect(after.areaSheets).toEqual([sheet({ active: false })]);
      expect(after.synced['areaSheet:wash-bay']).toBe(revOf(sheet({ active: false })));
      expect(after.receiving.notices).toEqual([]);
    });

    it('R live, L changed here, R.rev = S: L kept, to be sent', () => {
      const before = inStep(phone('supervisor', { areaSheets: [sheet({ title: 'Wash bay north' })] }), 'areaSheet', 'wash-bay', sheet());
      const after = mergeRows(before, [row('areaSheet', 'wash-bay', sheet())], NOW);
      expect(after.areaSheets).toEqual([sheet({ title: 'Wash bay north' })]);
      expect(after.synced['areaSheet:wash-bay']).toBe(revOf(sheet()));
    });

    it('R live, L changed here, its own write coming back: S = R.rev, L kept, the sent mark dropped', () => {
      const mine = sheet({ title: 'Wash bay north' });
      const before = inStep(phone('supervisor', { areaSheets: [mine] }), 'areaSheet', 'wash-bay', sheet());
      const after = mergeRows(before, [row('areaSheet', 'wash-bay', mine)], NOW);
      expect(after.areaSheets).toEqual([mine]);
      expect(after.synced['areaSheet:wash-bay']).toBe(revOf(mine));

      // The answer to the send was lost and the phone changed it again since: the sent mark knows it.
      const later = sheet({ title: 'Wash bay north end' });
      const marked = { ...before, areaSheets: [later], receiving: { ...before.receiving, sent: { 'areaSheet:wash-bay': revOf(mine) } } };
      const back = mergeRows(marked, [row('areaSheet', 'wash-bay', mine)], NOW);
      expect(back.areaSheets).toEqual([later]);
      expect(back.synced['areaSheet:wash-bay']).toBe(revOf(mine));
      expect(back.receiving.sent).toEqual({});
      expect(back.receiving.notices).toEqual([]);
    });

    it('R live, L changed here, both moved: the company’s version stands, and the phone says what it did not send', () => {
      const before = inStep(phone('supervisor', { areaSheets: [sheet({ title: 'Wash bay north' })] }), 'areaSheet', 'wash-bay', sheet());
      const theirs = sheet({ rows: [{ id: 'r1', label: 'Walkways' }, { id: 'r2', label: 'Hose reel' }] });
      const after = mergeRows(before, [row('areaSheet', 'wash-bay', theirs)], NOW);
      expect(after.areaSheets).toEqual([theirs]);
      expect(after.synced['areaSheet:wash-bay']).toBe(revOf(theirs));
      expect(words(after)).toEqual([
        'Your change to the Wash bay north sheet was not sent: it was changed in the office or on another phone first (lines and name). This phone now shows the newer version. Make your change again if it is still wanted.',
      ]);

      const sent = { ...before, receiving: { ...before.receiving, sent: { 'areaSheet:wash-bay': revOf(sheet({ title: 'Wash bay north' })) } } };
      const lost = mergeRows(sent, [row('areaSheet', 'wash-bay', theirs)], NOW);
      expect(lost.receiving.sent).toEqual({});
      expect(words(lost)).toEqual([
        'Your change to the Wash bay north sheet may have reached the company before it was changed in the office or on another phone (lines and name). This phone now shows the company’s version: check it, and make your change again if it is missing.',
      ]);
    });
  });

  describe('an area sheet on a crew phone', () => {
    it('is always the company’s version, with a notice only for a supervisor’s edit left from before', () => {
      const before = inStep(phone('employee', { areaSheets: [sheet({ title: 'Wash bay north' })] }), 'areaSheet', 'wash-bay', sheet());
      const after = mergeRows(before, [row('areaSheet', 'wash-bay', sheet())], NOW);
      expect(after.areaSheets).toEqual([sheet()]);
      expect(words(after)).toEqual(['Your change to the Wash bay north sheet was not sent: this phone’s company sign-in is no longer a supervisor’s. This phone shows the company’s version.']);

      const plain = inStep(phone('employee', { areaSheets: [sheet()] }), 'areaSheet', 'wash-bay', sheet());
      expect(mergeRows(plain, [row('areaSheet', 'wash-bay', sheet({ active: false }))], NOW).receiving.notices).toEqual([]);
    });
  });

  describe('the company settings', () => {
    it('take the four shared fields and keep this phone’s own', () => {
      const mine = settings({ lunchReminders: false, demoLocation: 'at_mine' });
      const before = inStep(phone('supervisor', { settings: mine }), 'settings', 'company', mine);
      const theirs = settings({ company: { name: 'Test Pit A', state: 'NV', pay: null, mineId: '0400123' }, workweekStartsOn: 1 });
      const after = mergeRows(before, [settingsRow(theirs)], NOW);
      expect(after.settings).toEqual({ ...theirs, lunchReminders: false, demoLocation: 'at_mine' });
      expect(after.synced['settings:company']).toBe(revOf(sharedSettings(theirs)));
    });

    it('never lose a pin to a company with no site, on a supervisor’s phone: the pin goes to the company', () => {
      const mine = settings({ site: PIN });
      const before = inStep(phone('supervisor', { settings: mine }), 'settings', 'company', settings());
      const r = settingsRow(settings({ workweekStartsOn: 1 }));
      const after = mergeRows(before, [r], NOW);
      expect(after.settings.site).toEqual(PIN);
      expect(after.settings.workweekStartsOn).toBe(1);
      expect(after.synced['settings:company']).toBe(r.rev);
    });

    it('are the company’s, site and all, on a crew phone', () => {
      const before = inStep(phone('employee', { settings: settings({ site: PIN }) }), 'settings', 'company', settings({ site: PIN }));
      const after = mergeRows(before, [settingsRow(settings())], NOW);
      expect(after.settings.site).toBeNull();
    });

    it('say which fields the office changed, in the dashboard’s words', () => {
      const mine = settings({ allowSectionAllOk: true });
      const before = inStep(phone('supervisor', { settings: mine }), 'settings', 'company', settings());
      const theirs = settings({ company: { name: 'Test Pit A LLC', state: 'NV', pay: null }, workweekStartsOn: 1 });
      expect(words(mergeRows(before, [settingsRow(theirs)], NOW))).toEqual([
        'Your change to the company settings was not sent: it was changed in the office or on another phone first (“Rest are OK” switch, company name and workweek). This phone now shows the newer version. Make your change again if it is still wanted.',
      ]);
    });
  });

  // ---- A unit ---------------------------------------------------------------------------------------------

  describe('a unit', () => {
    const openLog: OperatingLog = { id: 'log1', equipmentId: 'eq_t14', employeeId: 'emp_lee', inspectionId: 'insp1', startAt: NOW - 3_600_000, startMeter: 1200 };

    it('R deleted, L there: off, and kept in gone while it is checked out on this phone', () => {
      const before = inStep(phone('employee', { equipment: [unit()], opLogs: [openLog] }), 'equipment', 'eq_t14', unit());
      const after = mergeRows({ ...before, receiving: { ...before.receiving, units: { eq_t14: { status: 'ready', meter: 1200 } } } }, [row('equipment', 'eq_t14', null)], NOW);
      expect(after.equipment).toEqual([]);
      expect(after.synced).toEqual({});
      expect(after.receiving.gone).toEqual({ eq_t14: unit() });
      expect(after.receiving.units).toEqual({});
      expect(after.receiving.notices).toEqual([]);

      const ended = { ...openLog, endAt: NOW, endMeter: 1204 };
      const notOut = inStep(phone('employee', { equipment: [unit()], opLogs: [ended] }), 'equipment', 'eq_t14', unit());
      expect(mergeRows(notOut, [row('equipment', 'eq_t14', null)], NOW).receiving.gone).toEqual({});
    });

    it('R deleted, no L, one of the phone’s own people has it checked out: a stand-in kept in gone, made from the use', () => {
      // A new phone never had T-14; the company took it out of the fleet while Lee had it checked out.
      const after = mergeRows(phone('employee', { opLogs: [openLog] }), [row('equipment', 'eq_t14', null)], NOW);
      expect(after.equipment).toEqual([]);
      // Its id and the reading the use began at; its number the words the app shows for such a unit.
      expect(after.receiving.gone).toEqual({
        eq_t14: { id: 'eq_t14', unit: 'a unit no longer in the fleet', category: 'haul_truck', make: '', model: '', status: 'ready', meter: 1200, meterUnit: 'hrs' },
      });
      expect(after.synced).toEqual({});
      expect(after.receiving.notices).toEqual([]);
      // Nothing is kept for a use ended, or with no use of it here.
      const ended = { ...openLog, endAt: NOW, endMeter: 1204 };
      expect(mergeRows(phone('employee', { opLogs: [ended] }), [row('equipment', 'eq_t14', null)], NOW).receiving.gone).toEqual({});
      expect(mergeRows(phone('employee'), [row('equipment', 'eq_t14', null)], NOW).receiving.gone).toEqual({});
      // A unit kept in gone already stays as it was: the deletion row again changes nothing.
      const kept = phone('employee', { opLogs: [openLog], receiving: { ...phone('employee').receiving, gone: { eq_t14: unit() } } });
      expect(mergeRows(kept, [row('equipment', 'eq_t14', null)], NOW).receiving.gone).toEqual({ eq_t14: unit() });
    });

    it('R deleted, L changed here: off, and the phone says its change was not sent', () => {
      const before = inStep(phone('employee', { equipment: [unit({ status: 'defect' })] }), 'equipment', 'eq_t14', unit());
      expect(words(mergeRows(before, [row('equipment', 'eq_t14', null)], NOW))).toEqual(['Unit T-14 was taken out of the fleet. Your change to it was not sent.']);
    });

    it('R live, no L, S there, on a supervisor’s phone: the removal still goes when the server has not moved', () => {
      const before = inStep(phone('supervisor'), 'equipment', 'eq_t14', unit());
      const after = mergeRows(before, [row('equipment', 'eq_t14', unit())], NOW);
      expect(after.equipment).toEqual([]);
      expect(after.synced['equipment:eq_t14']).toBe(revOf(unit()));
    });

    it('R live, no L, S there, the server moved: back, with the notice', () => {
      const before = inStep(phone('supervisor'), 'equipment', 'eq_t14', unit());
      const after = mergeRows(before, [row('equipment', 'eq_t14', unit({ status: 'defect' }))], NOW);
      expect(after.equipment).toEqual([unit({ status: 'defect' })]);
      expect(after.receiving.units.eq_t14).toEqual({ status: 'defect', meter: 1200 });
      expect(words(after)).toEqual([
        'Taking unit T-14 out was not sent: the unit changed after this phone last had it (a checklist, a request or the office). It is back; take it out again if it should go.',
      ]);
    });

    it('R live, no L, S there, on a crew phone: back, with the crew notice', () => {
      const before = inStep(phone('employee'), 'equipment', 'eq_t14', unit());
      const after = mergeRows(before, [row('equipment', 'eq_t14', unit())], NOW);
      expect(after.equipment).toEqual([unit()]);
      expect(words(after)).toEqual(['Taking unit T-14 out was not sent: this phone’s company sign-in is not a supervisor’s. It is back.']);
    });

    it('R live, no L, no S: L = R, and its status and reading become the base', () => {
      const after = mergeRows(phone('employee'), [row('equipment', 'eq_t14', unit({ status: 'defect', meter: 1300 }))], NOW);
      expect(after.equipment).toEqual([unit({ status: 'defect', meter: 1300 })]);
      expect(after.receiving.units).toEqual({ eq_t14: { status: 'defect', meter: 1300 } });
    });

    it('R live, L there, no S: merged with no base, the worse status and the higher reading', () => {
      const after = mergeRows(phone('supervisor', { equipment: [unit({ status: 'defect', meter: 1100 })] }), [row('equipment', 'eq_t14', unit({ model: 'HX 41', meter: 1250 }))], NOW);
      expect(after.equipment).toEqual([unit({ model: 'HX 41', status: 'defect', meter: 1250 })]);
      expect(after.synced['equipment:eq_t14']).toBe(revOf(unit({ model: 'HX 41', meter: 1250 })));
    });

    it('R live, L not changed here: L = R', () => {
      const before = inStep(phone('employee', { equipment: [unit()] }), 'equipment', 'eq_t14', unit());
      const after = mergeRows(before, [row('equipment', 'eq_t14', unit({ model: 'HX 41' }))], NOW);
      expect(after.equipment).toEqual([unit({ model: 'HX 41' })]);
    });

    it('R live, both moved: the office’s fields, the status merged three ways, the higher reading, sent from the server’s version', () => {
      const base = unit();
      const before = inStep(
        phone('employee', { equipment: [unit({ status: 'out_of_service', meter: 1210 })], receiving: { ...freshReceiving(COMPANY, 'employee'), caughtUpAt: NOW, units: { eq_t14: { status: 'ready', meter: 1200 } } } }),
        'equipment',
        'eq_t14',
        base,
      );
      const theirs = unit({ model: 'HX 41', meter: 1205 });
      const after = mergeRows(before, [row('equipment', 'eq_t14', theirs)], NOW);
      expect(after.equipment).toEqual([unit({ model: 'HX 41', status: 'out_of_service', meter: 1210 })]);
      expect(after.receiving.units.eq_t14).toEqual({ status: 'ready', meter: 1205 });
      expect(after.receiving.notices).toEqual([]);
      // The merged unit differs from the server's, so it goes, made from the server's version.
      const sent = changesToSend(dataOf(after), after.synced, new Set()).filter((c) => c.kind === 'equipment');
      expect(sent).toEqual([expect.objectContaining({ key: 'equipment:eq_t14', base: revOf(theirs), record: after.equipment[0] })]);
    });

    it('is never better than this phone’s own open requests on it, and the raise waits to be sent', () => {
      const request: Mrf = {
        id: 'mrf1',
        number: 1001,
        requestedBy: 'emp_lee',
        createdAt: NOW,
        equipmentId: 'eq_t14',
        description: 'Soft brake pedal',
        priority: 'safety',
        items: [],
        taggedOut: true,
        status: 'open',
        history: [{ at: NOW, by: 'emp_lee', status: 'open' }],
      };
      const before = inStep(phone('employee', { equipment: [unit({ status: 'out_of_service' })], mrfs: [request] }), 'equipment', 'eq_t14', unit({ status: 'out_of_service' }));
      const lowered = unit();
      const after = mergeRows(before, [row('equipment', 'eq_t14', lowered)], NOW);
      expect(after.equipment).toEqual([unit({ status: 'out_of_service' })]);
      expect(after.synced['equipment:eq_t14']).toBe(revOf(lowered));
      expect(changesToSend(dataOf(after), after.synced, new Set()).filter((c) => c.kind === 'equipment').map((c) => c.key)).toEqual(['equipment:eq_t14']);

      const done = { ...request, status: 'completed' as const };
      expect(mergeRows({ ...before, mrfs: [done] }, [row('equipment', 'eq_t14', lowered)], NOW).equipment).toEqual([lowered]);
    });
  });

  describe('the status of a unit, merged', () => {
    it('takes what moved since the base, and the worse of two when both moved or there is no base', () => {
      expect(mergeStatus(undefined, 'defect', 'ready')).toBe('defect');
      expect(mergeStatus(undefined, 'ready', 'out_of_service')).toBe('out_of_service');
      expect(mergeStatus('ready', 'ready', 'out_of_service')).toBe('out_of_service');
      expect(mergeStatus('out_of_service', 'out_of_service', 'ready')).toBe('ready');
      expect(mergeStatus('out_of_service', 'ready', 'out_of_service')).toBe('ready');
      expect(mergeStatus('ready', 'defect', 'out_of_service')).toBe('out_of_service');
    });
  });

  // ---- Reading a row --------------------------------------------------------------------------------------

  describe('reading a row', () => {
    type Fixture = { name: string; kind: Kind; id: string; data: unknown; phoneOnly?: boolean };
    const good = fixtures.good as unknown as Fixture[];
    const bad = fixtures.bad as unknown as Fixture[];

    it.each(good.map((f) => [f.name, f] as const))('reads %s', (_, f) => {
      expect(readRecord(f.kind, f.id, f.data)).toEqual(f.data);
    });

    it.each(bad.map((f) => [f.name, f] as const))('does not read %s', (_, f) => {
      expect(readRecord(f.kind, f.id, f.data)).toBeNull();
    });

    it('does not read a private field at any depth, or a reading that is not finite', () => {
      expect(readRecord('areaSheet', 'wash-bay', { ...sheet(), rows: [{ id: 'r1', label: 'Walkways', extra: { PayRates: {} } }] })).toBeNull();
      expect(readRecord('employee', 'emp_lee', { ...person(), passwordHash: 'x' })).toBeNull();
      expect(readRecord('equipment', 'eq_t14', unit({ meter: Infinity }))).toBeNull();
      expect(readRecord('equipment', 'eq_t14', unit({ meter: NaN }))).toBeNull();
      expect(readRecord('equipment', 'eq_t14', [])).toBeNull();
      expect(readRecord('settings', 'company', null)).toBeNull();
    });


    it('passes over a row it cannot read: its key kept, the phone’s copy and version unchanged, the cursor past it', () => {
      const before = inStep(phone('supervisor', { areaSheets: [sheet()] }), 'areaSheet', 'wash-bay', sheet());
      const unreadable = row('areaSheet', 'wash-bay', { id: 'wash-bay', name: 'Wash bay' });
      const after = mergeRows(before, [unreadable], NOW);
      expect(after.areaSheets).toEqual([sheet()]);
      expect(after.synced).toEqual(before.synced);
      expect(after.receiving.unreadable).toEqual(['areaSheet:wash-bay']);
      expect(after.receiving.unreadableSeq).toEqual({ 'areaSheet:wash-bay': unreadable.seq });
      expect(after.receiving.unreadableIn).toEqual({ 'areaSheet:wash-bay': before.receiving.epoch });
      expect(after.receiving.cursor).toBe(unreadable.seq);
      // Read again once it can be: the key comes off the list, with its place and its epoch.
      const fixed = mergeRows({ ...before, ...after }, [row('areaSheet', 'wash-bay', sheet({ title: 'Wash bay north' }))], NOW);
      expect(fixed.receiving.unreadable).toEqual([]);
      expect(fixed.receiving.unreadableSeq).toEqual({});
      expect(fixed.receiving.unreadableIn).toEqual({});
    });
  });

  // ---- A page --------------------------------------------------------------------------------------------

  describe('a page', () => {
    it('moves the cursor to its last row, and an empty page marks the phone caught up', () => {
      const fresh = { ...phone('employee'), receiving: freshReceiving(COMPANY, 'employee') };
      const a = row('areaSheet', 'wash-bay', sheet());
      const b = row('equipment', 'eq_t14', unit());
      const after = mergeRows(fresh, [a, b], NOW);
      expect(after.receiving.cursor).toBe(b.seq);
      expect(after.receiving.caughtUpAt).toBeNull();
      expect(mergeRows({ ...fresh, ...after }, [], NOW + 5).receiving.caughtUpAt).toBe(NOW + 5);
    });

    it('at its end lets go of a row passed over in an earlier epoch that did not come in this one', () => {
      // Epoch 5. A sheet passed over in epoch 4, a unit in this one, and a sheet listed before the phone kept epochs (the
      // version 13 step gives it −1, lower than any).
      const at5 = phone('supervisor');
      const listed = {
        ...at5,
        receiving: {
          ...at5.receiving,
          epoch: 5,
          unreadable: ['areaSheet:old', 'equipment:eq_now', 'areaSheet:before'],
          unreadableSeq: { 'areaSheet:old': 120, 'equipment:eq_now': 130, 'areaSheet:before': 0 },
          unreadableIn: { 'areaSheet:old': 4, 'equipment:eq_now': 5, 'areaSheet:before': -1 },
        },
      };
      // A page with a row on it ends nothing.
      expect(mergeRows(listed, [row('employee', 'emp_lee', person())], NOW).receiving.unreadable).toEqual(listed.receiving.unreadable);
      // The empty page does: what did not come in this epoch leaves the list, with its place and its epoch.
      const end = mergeRows(listed, [], NOW);
      expect(end.receiving).toMatchObject({ unreadable: ['equipment:eq_now'], unreadableSeq: { 'equipment:eq_now': 130 }, unreadableIn: { 'equipment:eq_now': 5 } });
      // Given no row of the four kinds from a page that holds rows of the seven (mergePage's call), it is not the end: nothing goes.
      expect(mergeRows(listed, [], NOW, false, false).receiving).toMatchObject({ unreadable: listed.receiving.unreadable, caughtUpAt: listed.receiving.caughtUpAt });
    });

    it('changes nothing when it is applied a second time', () => {
      const before = inStep(phone('supervisor', { areaSheets: [sheet({ title: 'Wash bay north' })], equipment: [unit({ status: 'defect' })] }), 'areaSheet', 'wash-bay', sheet());
      const page = [row('areaSheet', 'wash-bay', sheet({ active: false })), row('equipment', 'eq_t14', unit({ model: 'HX 41' })), row('employee', 'emp_lee', person())];
      const once = mergeRows(before, page, NOW);
      const twice = mergeRows({ ...before, ...once }, page, NOW);
      expect(twice).toEqual(once);
    });

    it('leaves nothing to send that the phone did not change', () => {
      const page = [row('areaSheet', 'wash-bay', sheet()), row('equipment', 'eq_t14', unit()), row('employee', 'emp_lee', person({ payrollId: '9' })), settingsRow(settings({ workweekStartsOn: 2 }))];
      for (const role of ['supervisor', 'employee'] as const) {
        const after = mergeRows(phone(role), page, NOW);
        const sending = changesToSend(dataOf(after), after.synced, new Set());
        // A crew phone's people lack the payroll ID the server holds; a connected phone never sends a person.
        expect(sending.filter((c) => c.kind !== 'employee')).toEqual([]);
      }
    });

    it('keeps at most 20 notices, newest first, and none older than 30 days', () => {
      const old = { id: 'old', at: NOW - 31 * DAY, words: 'Old' };
      const keep = Array.from({ length: 19 }, (_, i) => ({ id: `k${i}`, at: NOW - i * 1000, words: `Kept ${i}` }));
      const before = inStep(phone('employee', { areaSheets: [sheet({ title: 'Wash bay north' })] }), 'areaSheet', 'wash-bay', sheet());
      const after = mergeRows({ ...before, receiving: { ...before.receiving, notices: [...keep, old] } }, [row('areaSheet', 'wash-bay', sheet())], NOW + 1);
      expect(after.receiving.notices).toHaveLength(20);
      expect(after.receiving.notices[0].words).toMatch(/^Your change to the Wash bay north sheet/);
      expect(after.receiving.notices.some((n) => n.id === 'old')).toBe(false);
    });

    it('in a browser says this browser wherever it says this phone', () => {
      /** The notices of one page, on a phone and in a browser. */
      const said = (state: ReceiveState, rows: ReferenceRow[]) => ({ phone: words(mergeRows(state, rows, NOW)), browser: words(mergeRows(state, rows, NOW, true)) });
      const theirs = sheet({ rows: [{ id: 'r1', label: 'Walkways' }, { id: 'r2', label: 'Hose reel' }] });
      const changedHere = inStep(phone('supervisor', { areaSheets: [sheet({ title: 'Wash bay north' })] }), 'areaSheet', 'wash-bay', sheet());
      const sentFirst = { ...changedHere, receiving: { ...changedHere.receiving, sent: { 'areaSheet:wash-bay': revOf(sheet({ title: 'Wash bay north' })) } } };
      const cases: [string, ReceiveState, ReferenceRow[], string][] = [
        [
          'both moved',
          changedHere,
          [row('areaSheet', 'wash-bay', theirs)],
          'Your change to the Wash bay north sheet was not sent: it was changed in the office or on another phone first (lines and name). This browser now shows the newer version. Make your change again if it is still wanted.',
        ],
        [
          'both moved after a send',
          sentFirst,
          [row('areaSheet', 'wash-bay', theirs)],
          'Your change to the Wash bay north sheet may have reached the company before it was changed in the office or on another phone (lines and name). This browser now shows the company’s version: check it, and make your change again if it is missing.',
        ],
        [
          'no longer a supervisor’s',
          inStep(phone('employee', { areaSheets: [sheet({ title: 'Wash bay north' })] }), 'areaSheet', 'wash-bay', sheet()),
          [row('areaSheet', 'wash-bay', sheet())],
          'Your change to the Wash bay north sheet was not sent: this browser’s company sign-in is no longer a supervisor’s. This browser shows the company’s version.',
        ],
        [
          'a sheet already on the company’s list',
          phone('supervisor', { areaSheets: [theirs] }),
          [row('areaSheet', 'wash-bay', sheet())],
          'The Wash bay sheet was already on the company’s list, so this browser now shows the company’s. Your version was not sent; change it again if it is still wanted.',
        ],
        [
          'a unit taken out, overtaken',
          inStep(phone('supervisor'), 'equipment', 'eq_t14', unit()),
          [row('equipment', 'eq_t14', unit({ status: 'defect' }))],
          'Taking unit T-14 out was not sent: the unit changed after this browser last had it (a checklist, a request or the office). It is back; take it out again if it should go.',
        ],
        [
          'a unit taken out on a crew sign-in',
          inStep(phone('employee'), 'equipment', 'eq_t14', unit()),
          [row('equipment', 'eq_t14', unit())],
          'Taking unit T-14 out was not sent: this browser’s company sign-in is not a supervisor’s. It is back.',
        ],
      ];
      for (const [name, state, rows, browser] of cases) {
        const got = said(state, rows);
        // The same sentence, the phone's word for the browser's: "this phone" on a phone, as before.
        expect({ name, ...got }).toEqual({ name, phone: [browser.replace(/this browser/g, 'this phone').replace(/This browser/g, 'This phone')], browser: [browser] });
      }
      // A sentence that names neither is the same in both.
      const takenOut = inStep(phone('employee', { equipment: [unit({ status: 'defect' })] }), 'equipment', 'eq_t14', unit());
      expect(said(takenOut, [row('equipment', 'eq_t14', null)])).toEqual({
        phone: ['Unit T-14 was taken out of the fleet. Your change to it was not sent.'],
        browser: ['Unit T-14 was taken out of the fleet. Your change to it was not sent.'],
      });
    });
  });
});
