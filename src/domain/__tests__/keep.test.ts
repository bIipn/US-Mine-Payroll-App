import fixture from './fixtures/keep.json';
import { cardsBetween } from '../checklistCard';
import { SAMPLE_COMPANY } from '../company';
import {
  KEEP_BYTES,
  KEEP_DAYS,
  keepFrom,
  ownRecord,
  recordTime,
  stillOpen,
  trimReceived,
  type KeepContext,
  type KeepPatch,
  type KeepState,
  type TimedKind,
} from '../keep';
import { badOrderOpen } from '../openItems';
import { problemWith } from '../recordShape';
import { changesToSend, DELETED, revOf, type Synced } from '../sync';
import type { AreaExam, DeniedPunch, ExamCondition, ExamRow, GeoStamp, Inspection, LeaveEntry, Mrf, OperatingLog, Role, Settings, Shift } from '../types';
import { DAY, HOUR, MIN, startOfDay } from '../../util/format';

/** The middle of an afternoon in the phone's own time, so the start of its day is plain. */
const NOW = new Date(2026, 10, 30, 14, 0).getTime();
/** A moment `days` before NOW, moved by `hours`. */
const ago = (days: number, hours = 0) => NOW - days * DAY + hours * HOUR;

// Made-up people. The phone's person is Bo Lark.
const BO = 'emp_bo';
const SAM = 'emp_sam';
const RILEY = 'emp_riley';
const ANA = 'emp_ana';
const AVERY = 'emp_avery';
const LEE = 'emp_lee';

const GEO: GeoStamp = { lat: 40.001, lng: -105.001, accuracyM: 10, distanceM: 120, inside: true, source: 'gps' };

/** A ten-hour shift with its lunch, closed unless `closed` is false. */
function shift(id: string, employeeId: string, clockIn: number, closed = true): Shift {
  return {
    id,
    employeeId,
    clockIn: { at: clockIn, geo: GEO },
    lunches: [{ start: { at: clockIn + 4 * HOUR, geo: GEO }, end: { at: clockIn + 4 * HOUR + 30 * MIN, auto: true } }],
    breaks: [],
    ...(closed ? { clockOut: { at: clockIn + 10 * HOUR, geo: GEO } } : null),
  };
}

const denied = (id: string, employeeId: string, at: number): DeniedPunch => ({
  id,
  employeeId,
  at,
  action: 'clock_in',
  reason: 'outside',
  geo: { ...GEO, distanceM: 2400, inside: false },
});

const leave = (id: string, employeeId: string, day: number): LeaveEntry => ({
  id,
  employeeId,
  day: startOfDay(day),
  type: 'pto',
  hours: 800,
  enteredBy: RILEY,
  at: startOfDay(day) - 2 * DAY,
});

function checklist(id: string, employeeId: string, submittedAt: number, { bo = false, mrfId }: { bo?: boolean; mrfId?: string } = {}): Inspection {
  return {
    id,
    equipmentId: 'eq_t14',
    category: 'haul_truck',
    employeeId,
    templateId: 'operator_equipment_checklist',
    templateVersion: 1,
    startedAt: submittedAt - 6 * MIN,
    submittedAt,
    meter: 1200,
    answers: [{ itemId: 'tires', answer: 'ok' }, bo ? { itemId: 'lights', answer: 'bo', note: 'Left headlight out.' } : { itemId: 'lights', answer: 'ok' }],
    result: bo ? 'defect' : 'pass',
    ...(mrfId ? { mrfId } : null),
  };
}

/** A use of a unit, made under the checklist `inspectionId` names. */
const use = (id: string, employeeId: string, startAt: number, ended = true, inspectionId = `in_for_${id}`): OperatingLog => ({
  id,
  equipmentId: 'eq_l7',
  employeeId,
  inspectionId,
  startAt,
  startMeter: 3400,
  ...(ended ? { endAt: startAt + 8 * HOUR, endMeter: 3408, parkedSafely: true } : null),
});

const okRow = (id: string): ExamRow => ({ id, label: `Line ${id}`, guarding: 'ok', electrical: 'ok', access: 'ok' });
const boRow = (id: string, more: Partial<ExamRow> = {}): ExamRow => ({ ...okRow(id), guarding: 'bo', note: 'Guard off the belt.', ...more });
const okCondition = (id: string): ExamCondition => ({ id, answer: 'ok' });
const boCondition = (id: string, more: Partial<ExamCondition> = {}): ExamCondition => ({ id, answer: 'bo', note: 'Loose cable.', ...more });

function exam(id: string, employeeId: string, submittedAt: number, lines: { rows?: ExamRow[]; conditions?: ExamCondition[]; single?: boolean } = {}): AreaExam {
  return {
    id,
    sheetId: 'area-a',
    area: 'Area A',
    employeeId,
    shift: 'day',
    startedAt: submittedAt - 20 * MIN,
    submittedAt,
    ...(lines.single ? { single: true } : null),
    rows: lines.rows ?? [okRow('row-1'), okRow('row-2')],
    conditions: lines.conditions ?? [okCondition('ground'), okCondition('berms')],
  };
}

/** A request as createMrf makes it. */
const request = (id: string, requestedBy: string, createdAt: number, more: Partial<Mrf> = {}): Mrf => ({
  id,
  number: 1101,
  requestedBy,
  createdAt,
  equipmentId: 'eq_t14',
  description: 'Left headlight out.',
  priority: 'routine',
  items: [{ label: 'Lights' }],
  taggedOut: false,
  status: 'open',
  history: [{ at: createdAt, by: requestedBy, status: 'open' }],
  ...more,
});

/** Completed as completeMrf writes it. */
const completed = (asked: Mrf, completedAt: number, completedBy = LEE): Mrf => ({
  ...asked,
  status: 'completed',
  completedAt,
  completedBy,
  remarks: 'Fixed.',
  history: [...asked.history, { at: completedAt, by: completedBy, status: 'completed', note: 'Fixed.' }],
});

type Lists = Pick<KeepState, 'shifts' | 'denied' | 'leave' | 'inspections' | 'opLogs' | 'exams' | 'mrfs'>;
const LIST: Record<TimedKind, keyof Lists> = {
  shift: 'shifts',
  denied: 'denied',
  leave: 'leave',
  inspection: 'inspections',
  opLog: 'opLogs',
  exam: 'exams',
  mrf: 'mrfs',
};
/** A record on the phone, with its kind. */
type Held = readonly [TimedKind, { id: string }];
const keyOf = ([kind, record]: Held) => `${kind}:${record.id}`;

/** A phone holding these records, each in step with the company: the version the server last confirmed. */
function phone(records: readonly Held[], more: Partial<KeepState> = {}): KeepState {
  const lists: Record<keyof Lists, { id: string }[]> = { shifts: [], denied: [], leave: [], inspections: [], opLogs: [], exams: [], mrfs: [] };
  const synced: Synced = {};
  for (const held of records) {
    lists[LIST[held[0]]].push(held[1]);
    synced[keyOf(held)] = revOf(held[1]);
  }
  return { ...(lists as unknown as Lists), synced, sent: {}, held: {}, unconfirmed: {}, keptFrom: null, ...more };
}

const ids = (patch: KeepPatch, kind: TimedKind) => (patch[LIST[kind]] as readonly { id: string }[]).map((r) => r.id);
const keeps = (patch: KeepPatch, held: Held) => ids(patch, held[0]).includes(held[1].id);
const on = (role: Role | 'none' | null, more: Partial<KeepContext> = {}): KeepContext => ({ now: NOW, me: BO, role, budgetBytes: KEEP_BYTES.phone, ...more });

const SETTINGS: Settings = {
  company: { ...SAMPLE_COMPANY, name: 'Test Pit A' },
  site: null,
  workweekStartsOn: 0,
  lunchReminders: true,
  allowSectionAllOk: false,
  demoLocation: 'gps',
};
/** What the phone would send the company from these lists and versions. */
const toSend = (lists: Lists, synced: Synced) =>
  changesToSend(
    {
      employees: [],
      equipment: [],
      areaSheets: [],
      settings: SETTINGS,
      shifts: [...lists.shifts],
      denied: [...lists.denied],
      leave: [...lists.leave],
      inspections: [...lists.inspections],
      opLogs: [...lists.opLogs],
      exams: [...lists.exams],
      mrfs: [...lists.mrfs],
    },
    synced,
    new Set(),
  );

describe('the keep window', () => {
  it('keepFrom gives 70 days on a supervisor’s phone and 7 on any other, from the start of the day', () => {
    expect(KEEP_DAYS).toEqual({ supervisor: 70, crew: 7 });
    expect(KEEP_BYTES).toEqual({ phone: 8_388_608, web: 1_572_864 });
    // Whatever the time of day: midnight on Sep 21 for a supervisor's phone, and on Nov 23 for any other.
    for (const now of [new Date(2026, 10, 30, 0, 0, 1).getTime(), NOW, new Date(2026, 10, 30, 23, 59, 59).getTime()]) {
      expect(keepFrom(now, 'supervisor')).toBe(new Date(2026, 8, 21).getTime());
      for (const role of ['employee', 'none', null] as const) expect(keepFrom(now, role)).toBe(new Date(2026, 10, 23).getTime());
    }
    // By the calendar, every day of a year: a change to or from daylight saving time in between moves nothing.
    const dateOf = (ms: number) => {
      const d = new Date(ms);
      return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    };
    for (let day = 0; day < 366; day++) {
      const now = new Date(2026, 0, 1 + day, 9, 30).getTime();
      for (const [role, days] of [['supervisor', 70], ['employee', 7]] as const) {
        const from = keepFrom(now, role);
        expect(startOfDay(from)).toBe(from);
        expect((dateOf(now) - dateOf(from)) / DAY).toBe(days);
      }
    }
  });

  it('recordTime and stillOpen follow the spec’s table for every kind', () => {
    // A shift: its clock-in. Open while it has no clock-out.
    expect(recordTime('shift', shift('sh', SAM, ago(3)))).toBe(ago(3));
    expect(stillOpen('shift', shift('sh', SAM, ago(300)), [])).toBe(false);
    expect(stillOpen('shift', shift('sh', SAM, ago(300), false), [])).toBe(true);

    // A turned-down punch: when it was turned down. Never open.
    expect(recordTime('denied', denied('dn', SAM, ago(3)))).toBe(ago(3));
    expect(stillOpen('denied', denied('dn', SAM, ago(300)), [])).toBe(false);

    // Paid leave: the day it is for. Never open.
    expect(recordTime('leave', leave('lv', SAM, ago(3)))).toBe(startOfDay(ago(3)));
    expect(stillOpen('leave', leave('lv', SAM, ago(300)), [])).toBe(false);

    // An equipment checklist: when it was signed. Open while it has a Bad Order whose request is not completed with a date.
    const badOrder = checklist('in', SAM, ago(300), { bo: true, mrfId: 'mrf' });
    const asked = request('mrf', ANA, ago(299), { inspectionId: 'in' });
    expect(recordTime('inspection', badOrder)).toBe(ago(300));
    expect(stillOpen('inspection', checklist('in', SAM, ago(300)), [])).toBe(false);
    expect(stillOpen('inspection', badOrder, [])).toBe(true);
    expect(stillOpen('inspection', badOrder, [asked])).toBe(true);
    expect(stillOpen('inspection', badOrder, [completed(asked, ago(298))])).toBe(false);
    const { completedAt: _date, ...undated } = completed(asked, ago(298));
    expect(stillOpen('inspection', badOrder, [undated])).toBe(true);

    // Equipment use: its start. Open while it has no end.
    expect(recordTime('opLog', use('op', SAM, ago(3)))).toBe(ago(3));
    expect(stillOpen('opLog', use('op', SAM, ago(300)), [])).toBe(false);
    expect(stillOpen('opLog', use('op', SAM, ago(300), false), [])).toBe(true);

    // A pre shift exam: when it was signed. Open while a Bad Order line, on the area sheet or the conditions page, has no date fixed.
    const fix = { at: ago(299), by: RILEY, note: 'Guard back on.' };
    expect(recordTime('exam', exam('ex', RILEY, ago(3)))).toBe(ago(3));
    expect(stillOpen('exam', exam('ex', RILEY, ago(300)), [])).toBe(false);
    expect(stillOpen('exam', exam('ex', RILEY, ago(300), { rows: [okRow('row-1'), boRow('row-2')] }), [])).toBe(true);
    expect(stillOpen('exam', exam('ex', RILEY, ago(300), { rows: [okRow('row-1'), boRow('row-2', { guarding: 'ok', access: 'bo' })] }), [])).toBe(true);
    expect(stillOpen('exam', exam('ex', RILEY, ago(300), { conditions: [okCondition('ground'), boCondition('berms')] }), [])).toBe(true);
    expect(stillOpen('exam', exam('ex', RILEY, ago(300), { single: true, rows: [boRow('row-1', { electrical: 'bo', access: 'bo' })] }), [])).toBe(true);
    expect(stillOpen('exam', exam('ex', RILEY, ago(300), { rows: [boRow('row-1', { fixed: fix })], conditions: [boCondition('berms', { fixed: fix })] }), [])).toBe(false);
    // Only the date fixed on the line closes it: a completed request it was sent on does not.
    const sentOn = exam('ex', RILEY, ago(300), { rows: [boRow('row-1', { mrfId: 'mrf' })] });
    expect(stillOpen('exam', sentOn, [completed(request('mrf', RILEY, ago(299), { examId: 'ex', findingKey: 'row:row-1' }), ago(298))])).toBe(true);

    // A maintenance request: when it was made, or completed when that is later. Open while it is not completed.
    expect(recordTime('mrf', request('mrf', SAM, ago(100)))).toBe(ago(100));
    expect(recordTime('mrf', completed(request('mrf', SAM, ago(100)), ago(3)))).toBe(ago(3));
    expect(recordTime('mrf', completed(request('mrf', SAM, ago(3)), ago(100)))).toBe(ago(3));
    expect(stillOpen('mrf', request('mrf', SAM, ago(300)), [])).toBe(true);
    expect(stillOpen('mrf', request('mrf', SAM, ago(300), { status: 'in_progress', assignedTo: LEE }), [])).toBe(true);
    expect(stillOpen('mrf', completed(request('mrf', SAM, ago(300)), ago(299)), [])).toBe(false);

    // A time that is not a number has no place in time: null, which counts as inside the window.
    expect(recordTime('shift', { id: 'sh', employeeId: SAM, clockIn: {} })).toBeNull();
    expect(recordTime('shift', { id: 'sh', employeeId: SAM })).toBeNull();
    expect(recordTime('denied', { id: 'dn', at: '2026-11-03' })).toBeNull();
    expect(recordTime('leave', { id: 'lv', day: Number.NaN })).toBeNull();
    expect(recordTime('inspection', { id: 'in', submittedAt: null })).toBeNull();
    expect(recordTime('opLog', { id: 'op' })).toBeNull();
    expect(recordTime('exam', { id: 'ex', submittedAt: Number.POSITIVE_INFINITY })).toBeNull();
    expect(recordTime('mrf', { id: 'mrf', createdAt: 'then', completedAt: 'later' })).toBeNull();
    // A request's time is the later of the two that are numbers.
    expect(recordTime('mrf', { id: 'mrf', createdAt: ago(100), completedAt: 'later' })).toBe(ago(100));
    expect(recordTime('mrf', { id: 'mrf', completedAt: ago(3) })).toBe(ago(3));
  });

  it('a record is the person’s own by its person, and a request by who asked for it', () => {
    expect(ownRecord('shift', shift('sh', BO, ago(3)), BO)).toBe(true);
    expect(ownRecord('shift', shift('sh', SAM, ago(3)), BO)).toBe(false);
    expect(ownRecord('denied', denied('dn', BO, ago(3)), BO)).toBe(true);
    // Entered by a supervisor, but for Bo.
    expect(ownRecord('leave', leave('lv', BO, ago(3)), BO)).toBe(true);
    expect(ownRecord('inspection', checklist('in', BO, ago(3)), BO)).toBe(true);
    expect(ownRecord('opLog', use('op', BO, ago(3)), BO)).toBe(true);
    expect(ownRecord('exam', exam('ex', BO, ago(3)), BO)).toBe(true);
    expect(ownRecord('mrf', request('mrf', BO, ago(3)), BO)).toBe(true);
    // Someone else's request is not Bo's, though it was assigned to him and he completed it.
    expect(ownRecord('mrf', completed(request('mrf', SAM, ago(3), { assignedTo: BO }), ago(2), BO), BO)).toBe(false);
  });
});

describe('trimReceived', () => {
  it('trims another person’s closed record older than the window, with its synced and sent entries, so nothing is sent for it', () => {
    const old: Held[] = [
      ['shift', shift('sh_sam_old', SAM, ago(100))],
      ['denied', denied('dn_sam_old', SAM, ago(100))],
      ['leave', leave('lv_sam_old', SAM, ago(100))],
      ['inspection', checklist('in_sam_old', SAM, ago(100))],
      ['opLog', use('op_sam_old', SAM, ago(100))],
      ['exam', exam('ex_sam_old', SAM, ago(100))],
      ['mrf', completed(request('mrf_sam_old', SAM, ago(100)), ago(99))],
    ];
    const recent: Held = ['shift', shift('sh_sam_new', SAM, ago(3))];
    const sent = Object.fromEntries([...old, recent].map((held) => [keyOf(held), revOf(held[1])]));
    const state = phone([...old, recent], { sent });

    for (const role of ['supervisor', 'employee'] as const) {
      const patch = trimReceived(state, on(role));
      expect(patch.trimmed).toBe(old.length);
      expect(patch.keptFrom).toBe(keepFrom(NOW, role));
      for (const held of old) {
        expect(keeps(patch, held)).toBe(false);
        expect(patch.synced[keyOf(held)]).toBeUndefined();
        expect(patch.sent[keyOf(held)]).toBeUndefined();
      }
      expect(patch.shifts).toEqual([recent[1]]);
      expect(patch.synced[keyOf(recent)]).toBe(revOf(recent[1]));
      expect(patch.sent[keyOf(recent)]).toBe(revOf(recent[1]));

      // Nothing goes to the company for what was let go: no change, and no deletion.
      const going = toSend(patch, patch.synced).map((c) => c.key);
      for (const held of old) expect(going).not.toContain(keyOf(held));
      // Had its version stayed behind, each would have gone as a deletion.
      const deletions = toSend(patch, state.synced).filter((c) => c.rev === DELETED);
      expect(deletions.map((c) => c.key).sort()).toEqual(old.map(keyOf).sort());
    }
  });

  it('keeps what waits to be sent, what is held, what is unconfirmed, the person’s own and what is open', () => {
    const correctedHere = shift('sh_sam_corrected', SAM, ago(100));
    const addedHere = leave('lv_sam_added', SAM, ago(100));
    const held = leave('lv_ana_held', ANA, ago(100));
    const unconfirmed = checklist('in_sam_unconfirmed', SAM, ago(100));
    const own: Held[] = [
      ['shift', shift('sh_bo', BO, ago(300))],
      ['denied', denied('dn_bo', BO, ago(300))],
      ['leave', leave('lv_bo', BO, ago(300))],
      ['inspection', checklist('in_bo', BO, ago(300))],
      ['opLog', use('op_bo', BO, ago(300))],
      ['exam', exam('ex_bo', BO, ago(300))],
      ['mrf', completed(request('mrf_bo', BO, ago(300)), ago(299))],
    ];
    const open: Held[] = [
      ['shift', shift('sh_avery_open', AVERY, ago(300), false)],
      ['inspection', checklist('in_avery_open', AVERY, ago(300), { bo: true })],
      ['opLog', use('op_avery_open', AVERY, ago(300), false)],
      ['exam', exam('ex_avery_row', AVERY, ago(300), { rows: [boRow('row-1')] })],
      ['exam', exam('ex_avery_condition', AVERY, ago(300), { conditions: [boCondition('berms')] })],
      ['mrf', request('mrf_avery_open', AVERY, ago(300))],
      ['mrf', request('mrf_avery_started', AVERY, ago(300), { status: 'in_progress', assignedTo: LEE })],
    ];
    const letGo: Held = ['shift', shift('sh_sam_old', SAM, ago(100))];
    const kept: Held[] = [['shift', correctedHere], ['leave', addedHere], ['leave', held], ['inspection', unconfirmed], ...own, ...open];
    const state = phone([...kept, letGo], {
      held: { 'leave:lv_ana_held': { rev: revOf(held) } },
      unconfirmed: { 'inspection:in_sam_unconfirmed': true },
    });
    // Corrected here since the company last had it open, and added here and never sent.
    state.synced['shift:sh_sam_corrected'] = revOf({ ...correctedHere, clockOut: undefined });
    delete state.synced['leave:lv_sam_added'];

    for (const role of ['supervisor', 'employee'] as const) {
      // With no room in the budget at all: none of these is in it.
      const patch = trimReceived(state, on(role, { budgetBytes: 0 }));
      for (const record of kept) expect([keyOf(record), keeps(patch, record)]).toEqual([keyOf(record), true]);
      expect(keeps(patch, letGo)).toBe(false);
      expect(patch.trimmed).toBe(1);
    }

    // With nothing to let go, everything comes back as it was: the same objects.
    const settled: KeepState = { ...state, shifts: state.shifts.filter((s) => s.id !== 'sh_sam_old') };
    const same = trimReceived(settled, on('employee'));
    expect(same.trimmed).toBe(0);
    for (const list of Object.values(LIST)) expect(same[list]).toBe(settled[list]);
    expect(same.synced).toBe(settled.synced);
    expect(same.sent).toBe(settled.sent);
  });

  it('keeps the request a kept checklist or exam line names, and the checklist or exam a kept request names', () => {
    // Bo's own checklist, which names a request Ana made and completed long ago.
    const boChecklist = checklist('in_bo', BO, ago(100), { bo: true, mrfId: 'mrf_ana' });
    const anaRequest = completed(request('mrf_ana', ANA, ago(100, 1), { inspectionId: 'in_bo' }), ago(99), ANA);
    // A line of Bo's own exam, sent on a request Riley made, completed long ago.
    const boExam = exam('ex_bo', BO, ago(100), { rows: [okRow('row-1'), boRow('row-2', { mrfId: 'mrf_riley', fixed: { at: ago(99), by: LEE, note: 'Fixed.' } })] });
    const rileyRequest = completed(request('mrf_riley', RILEY, ago(100, 1), { examId: 'ex_bo', findingKey: 'row:row-2' }), ago(99));
    // Bo's own request, made from a line of Riley's old exam, whose other line went on a request of Sam's: kept to a fixed point.
    const rileyExam = exam('ex_riley', RILEY, ago(90), {
      rows: [boRow('row-1', { mrfId: 'mrf_bo', fixed: { at: ago(89), by: LEE } }), boRow('row-2', { mrfId: 'mrf_sam', fixed: { at: ago(88), by: LEE } })],
    });
    const boRequest = completed(request('mrf_bo', BO, ago(90, 1), { examId: 'ex_riley', findingKey: 'row:row-1' }), ago(89));
    const samRequest = completed(request('mrf_sam', SAM, ago(90, 2), { examId: 'ex_riley', findingKey: 'row:row-2' }), ago(88));
    // Avery's checklist from a month ago, whose request was completed this week: the window keeps the request, and the request the checklist.
    const averyChecklist = checklist('in_avery', AVERY, ago(30), { bo: true, mrfId: 'mrf_avery' });
    const averyRequest = completed(request('mrf_avery', AVERY, ago(30, 1), { inspectionId: 'in_avery' }), ago(2));
    // Named by nothing kept: both go.
    const samChecklist = checklist('in_sam', SAM, ago(100), { bo: true, mrfId: 'mrf_sam_old' });
    const samOld = completed(request('mrf_sam_old', SAM, ago(100, 1), { inspectionId: 'in_sam' }), ago(99));
    const state = phone([
      ['inspection', boChecklist],
      ['mrf', anaRequest],
      ['exam', boExam],
      ['mrf', rileyRequest],
      ['exam', rileyExam],
      ['mrf', boRequest],
      ['mrf', samRequest],
      ['inspection', averyChecklist],
      ['mrf', averyRequest],
      ['inspection', samChecklist],
      ['mrf', samOld],
    ]);

    for (const role of ['supervisor', 'employee'] as const) {
      const patch = trimReceived(state, on(role));
      expect(ids(patch, 'inspection').sort()).toEqual(['in_avery', 'in_bo']);
      expect(ids(patch, 'exam').sort()).toEqual(['ex_bo', 'ex_riley']);
      expect(ids(patch, 'mrf').sort()).toEqual(['mrf_ana', 'mrf_avery', 'mrf_bo', 'mrf_riley', 'mrf_sam']);
      expect(patch.trimmed).toBe(2);
      // Bo's checklist reads corrected after the trim, as before it; without Ana's request it would read open again.
      expect(badOrderOpen(boChecklist, patch.mrfs)).toBe(false);
      expect(badOrderOpen(boChecklist, patch.mrfs.filter((m) => m.id !== 'mrf_ana'))).toBe(true);
    }
  });

  it('keeps the checklist a kept use was made under, and the uses made under a kept checklist, so the day’s card stays whole', () => {
    // A use not ended, under Sam's checklist from long ago that passed.
    const passed = checklist('in_sam_passed', SAM, ago(100));
    const stillOn = use('op_sam_on', SAM, ago(100, 1), false, 'in_sam_passed');
    // Avery ran the unit after a Bad Order sent on no request: the checklist is open, and its use ended long ago.
    const badOrder: Inspection = { ...checklist('in_avery_bo', AVERY, ago(100), { bo: true }), decision: 'operate' };
    const ranOn = use('op_avery_ran', AVERY, ago(100, 1), true, 'in_avery_bo');
    // To a fixed point: a use not ended, under Lee's old checklist whose Bad Order went on a request completed long ago.
    const leeChecklist = checklist('in_lee_fixed', LEE, ago(90), { bo: true, mrfId: 'mrf_lee_fixed' });
    const leeRequest = completed(request('mrf_lee_fixed', LEE, ago(90, 1), { inspectionId: 'in_lee_fixed' }), ago(89));
    const leeOn = use('op_lee_on', LEE, ago(90, 2), false, 'in_lee_fixed');
    // Kept by nothing: both go.
    const oldChecklist = checklist('in_sam_old', SAM, ago(100));
    const oldUse = use('op_sam_old', SAM, ago(100, 1), true, 'in_sam_old');
    const state = phone([
      ['inspection', passed],
      ['opLog', stillOn],
      ['inspection', badOrder],
      ['opLog', ranOn],
      ['inspection', leeChecklist],
      ['mrf', leeRequest],
      ['opLog', leeOn],
      ['inspection', oldChecklist],
      ['opLog', oldUse],
    ]);

    for (const role of ['supervisor', 'employee'] as const) {
      const patch = trimReceived(state, on(role));
      expect(ids(patch, 'inspection').sort()).toEqual(['in_avery_bo', 'in_lee_fixed', 'in_sam_passed']);
      expect(ids(patch, 'opLog').sort()).toEqual(['op_avery_ran', 'op_lee_on', 'op_sam_on']);
      expect(ids(patch, 'mrf')).toEqual(['mrf_lee_fixed']);
      expect(patch.trimmed).toBe(2);
      // Each kept checklist keeps its column on the day's card, with what its use put there.
      const cards = cardsBetween({ inspections: patch.inspections, opLogs: patch.opLogs, equipment: [] }, ago(101), NOW);
      const column = (id: string) => cards.flatMap((card) => card.columns).find((c) => c.inspection.id === id);
      expect(column('in_avery_bo')?.hoursEnd).toBe(ranOn.endMeter);
      expect(column('in_sam_passed')?.inUse).toBe(true);
      expect(column('in_lee_fixed')?.inUse).toBe(true);
      expect(column('in_sam_old')).toBeUndefined();
    }
  });

  it('keeps the request a held or waiting record names', () => {
    // Sam's old checklist, held by the company, names a request completed long ago.
    const held = checklist('in_sam_held', SAM, ago(100), { bo: true, mrfId: 'mrf_for_held' });
    const forHeld = completed(request('mrf_for_held', ANA, ago(100, 1), { inspectionId: 'in_sam_held' }), ago(99));
    // Riley's old exam got its date fixed here, not yet sent; its line names a request completed long ago.
    const fixedHere = exam('ex_riley_fixed_here', RILEY, ago(100), { rows: [boRow('row-1', { mrfId: 'mrf_for_waiting', fixed: { at: ago(99), by: LEE, note: 'Fixed.' } })] });
    const forWaiting = completed(request('mrf_for_waiting', RILEY, ago(100, 1), { examId: 'ex_riley_fixed_here', findingKey: 'row:row-1' }), ago(99));
    // Avery's old checklist, unconfirmed, names one too.
    const unconfirmed = checklist('in_avery_unconfirmed', AVERY, ago(100), { bo: true, mrfId: 'mrf_for_unconfirmed' });
    const forUnconfirmed = completed(request('mrf_for_unconfirmed', AVERY, ago(100, 1), { inspectionId: 'in_avery_unconfirmed' }), ago(99));
    // Named by nothing kept: it goes.
    const loose = completed(request('mrf_loose', SAM, ago(100)), ago(99));
    const state = phone(
      [
        ['inspection', held],
        ['mrf', forHeld],
        ['exam', fixedHere],
        ['mrf', forWaiting],
        ['inspection', unconfirmed],
        ['mrf', forUnconfirmed],
        ['mrf', loose],
      ],
      { held: { 'inspection:in_sam_held': { rev: revOf(held) } }, unconfirmed: { 'inspection:in_avery_unconfirmed': true } },
    );
    // The company last had the exam with the line open.
    state.synced['exam:ex_riley_fixed_here'] = revOf({ ...fixedHere, rows: [boRow('row-1', { mrfId: 'mrf_for_waiting' })] });

    for (const role of ['supervisor', 'employee'] as const) {
      const patch = trimReceived(state, on(role, { budgetBytes: 0 }));
      expect(ids(patch, 'mrf').sort()).toEqual(['mrf_for_held', 'mrf_for_unconfirmed', 'mrf_for_waiting']);
      expect(ids(patch, 'inspection').sort()).toEqual(['in_avery_unconfirmed', 'in_sam_held']);
      expect(ids(patch, 'exam')).toEqual(['ex_riley_fixed_here']);
      expect(patch.trimmed).toBe(1);
    }
  });

  it('leaves alone a synced entry whose record is no longer on the phone, so the deletion waiting to be sent still goes', () => {
    // Paid leave a supervisor took off here: its record is gone, its version stays until the deletion is sent.
    const takenOff = leave('lv_sam_taken_off', SAM, ago(100));
    const old = shift('sh_sam_old', SAM, ago(100));
    const state = phone([['shift', old]], { sent: { 'leave:lv_sam_taken_off': DELETED } });
    state.synced['leave:lv_sam_taken_off'] = revOf(takenOff);

    for (const role of ['supervisor', 'employee'] as const) {
      const patch = trimReceived(state, on(role));
      expect(patch.trimmed).toBe(1);
      expect(patch.synced['leave:lv_sam_taken_off']).toBe(revOf(takenOff));
      expect(patch.sent['leave:lv_sam_taken_off']).toBe(DELETED);
      const deletion = toSend(patch, patch.synced).filter((c) => c.key === 'leave:lv_sam_taken_off');
      expect(deletion.map((c) => [c.rev, c.base])).toEqual([[DELETED, revOf(takenOff)]]);
    }
  });

  it('keeps a shift with no clock-out whatever its age', () => {
    const left = shift('sh_avery_open', AVERY, ago(400), false);
    const closed = shift('sh_avery_closed', AVERY, ago(400));
    for (const role of ['supervisor', 'employee', 'none'] as const) {
      const patch = trimReceived(phone([['shift', left], ['shift', closed]]), on(role, { budgetBytes: 0 }));
      expect(patch.shifts).toEqual([left]);
    }
  });

  it('trims nothing when the phone’s person is not known', () => {
    const state = phone(
      [
        ['shift', shift('sh_bo_old', BO, ago(300))],
        ['shift', shift('sh_sam_old', SAM, ago(300))],
        ['exam', exam('ex_bo_old', BO, ago(300))],
        ['mrf', completed(request('mrf_sam_old', SAM, ago(300)), ago(299))],
      ],
      { sent: { 'shift:sh_sam_old': 'a-version-sent' } },
    );
    for (const role of ['supervisor', 'employee', 'none', null] as const) {
      const patch = trimReceived(state, on(role, { me: null, budgetBytes: 0 }));
      expect(patch.trimmed).toBe(0);
      for (const list of Object.values(LIST)) expect(patch[list]).toBe(state[list]);
      expect(patch.synced).toBe(state.synced);
      expect(patch.sent).toBe(state.sent);
      expect(patch.keptFrom).toBe(keepFrom(NOW, role));
    }
    // Once the phone knows its person is Bo, Sam's old records go and Bo's stay.
    const known = trimReceived(state, on('employee'));
    expect(ids(known, 'shift')).toEqual(['sh_bo_old']);
    expect(ids(known, 'exam')).toEqual(['ex_bo_old']);
    expect(ids(known, 'mrf')).toEqual([]);
  });

  it('takes the oldest of the rest past the budget, and notes where the phone’s records start', () => {
    // Other people's closed checklists, one a day for six days, and a request completed today on the one from six days ago.
    const daily = [1, 2, 3, 4, 5, 6].map((d) => checklist(`in_sam_${d}`, SAM, ago(d), d === 6 ? { bo: true, mrfId: 'mrf_sam_6' } : {}));
    const fixedToday = completed(request('mrf_sam_6', SAM, ago(6, 1), { inspectionId: 'in_sam_6' }), ago(0, -2));
    // Never in the budget, though each is bigger than all of it: the person's own, one open, one held and one unconfirmed.
    const big = 'x'.repeat(20_000);
    const own = { ...checklist('in_bo_1', BO, ago(1)), comments: big };
    const open = { ...checklist('in_avery_open', AVERY, ago(1), { bo: true }), comments: big };
    const held = { ...checklist('in_lee_held', LEE, ago(1)), comments: big };
    const unconfirmed = { ...checklist('in_lee_unconfirmed', LEE, ago(1)), comments: big };
    // Nor is Ana's checklist from between the third and fourth days, which Bo's own completed request was made from.
    const named = { ...checklist('in_ana_3', ANA, ago(3, -3), { bo: true, mrfId: 'mrf_bo_3' }), comments: big };
    const boRequest = completed(request('mrf_bo_3', BO, ago(3, -2), { inspectionId: 'in_ana_3' }), ago(3, -1));
    const records: Held[] = [
      ...daily.map((c): Held => ['inspection', c]),
      ['mrf', fixedToday],
      ['inspection', own],
      ['inspection', open],
      ['inspection', held],
      ['inspection', unconfirmed],
      ['inspection', named],
      ['mrf', boRequest],
    ];
    const pinned = { held: { 'inspection:in_lee_held': { rev: revOf(held) } }, unconfirmed: { 'inspection:in_lee_unconfirmed': true as const } };
    const state = phone(records, pinned);
    const size = (record: object) => JSON.stringify(record).length;
    const always = ['in_ana_3', 'in_avery_open', 'in_bo_1', 'in_lee_held', 'in_lee_unconfirmed'];

    // Room for the request and the three newest checklists. The two older go; the one the request was made from stays, uncounted.
    const room = size(fixedToday) + size(daily[0]) + size(daily[1]) + size(daily[2]);
    const cut = trimReceived(state, on('supervisor', { budgetBytes: room }));
    expect(ids(cut, 'inspection').sort()).toEqual([...always, 'in_sam_1', 'in_sam_2', 'in_sam_3', 'in_sam_6'].sort());
    expect(ids(cut, 'mrf').sort()).toEqual(['mrf_bo_3', 'mrf_sam_6']);
    expect(cut.trimmed).toBe(2);
    expect(cut.synced['inspection:in_sam_4']).toBeUndefined();
    // The phone holds every record of others from the oldest it kept newer than the cut: Ana's, kept uncounted.
    expect(cut.keptFrom).toBe(ago(3, -3));

    // A byte less, and the third goes too.
    const tighter = trimReceived(state, on('supervisor', { budgetBytes: room - 1 }));
    expect(ids(tighter, 'inspection')).not.toContain('in_sam_3');
    expect(ids(tighter, 'inspection')).toContain('in_sam_2');
    expect(tighter.keptFrom).toBe(ago(2));

    // With room for all of them, the phone holds what the window holds.
    const roomy = trimReceived(state, on('supervisor'));
    expect(roomy.trimmed).toBe(0);
    expect(roomy.keptFrom).toBe(keepFrom(NOW, 'supervisor'));

    // Records of one moment go together: the phone never holds part of a moment.
    const sameMoment = checklist('in_ana_2', ANA, ago(2));
    const both = phone([...records, ['inspection', sameMoment]], pinned);
    const atTheCut = trimReceived(both, on('supervisor', { budgetBytes: size(fixedToday) + size(daily[0]) + size(daily[1]) }));
    expect(ids(atTheCut, 'inspection')).not.toContain('in_sam_2');
    expect(ids(atTheCut, 'inspection')).not.toContain('in_ana_2');
    expect(atTheCut.keptFrom).toBe(ago(1));

    // With room for none, the phone holds from just after the newest it let go.
    const none = trimReceived(state, on('supervisor', { budgetBytes: 0 }));
    expect(ids(none, 'inspection').sort()).toEqual(always);
    expect(ids(none, 'mrf')).toEqual(['mrf_bo_3']);
    expect(none.keptFrom).toBe(ago(0, -2) + 1);
  });

  it('never moves where the phone’s records start back within a read: trimmed again with the same budget, or with nobody known', () => {
    // Other people's closed checklists, one a day for six days, and room for the three newest: the three older go.
    const daily = [1, 2, 3, 4, 5, 6].map((d) => checklist(`in_sam_${d}`, SAM, ago(d)));
    const room = daily.slice(0, 3).reduce((total, c) => total + JSON.stringify(c).length, 0);
    const first = trimReceived(phone(daily.map((c): Held => ['inspection', c])), on('supervisor', { budgetBytes: room }));
    expect(ids(first, 'inspection').sort()).toEqual(['in_sam_1', 'in_sam_2', 'in_sam_3']);
    expect(first.keptFrom).toBe(ago(3));

    // The phone as that trim left it, with where it said the records start. The three left fit the budget now, but the
    // three that went are gone from the phone and do not come again: the records still start where the cut left them.
    const left: KeepState = { ...phone([]), inspections: first.inspections, synced: first.synced, sent: first.sent, keptFrom: first.keptFrom };
    const again = trimReceived(left, on('supervisor', { budgetBytes: room }));
    expect(again.trimmed).toBe(0);
    expect(again.keptFrom).toBe(ago(3));
    // Nor with nobody known on the phone, when nothing is trimmed.
    const nobody = trimReceived(left, on('supervisor', { me: null, budgetBytes: room }));
    expect(nobody.trimmed).toBe(0);
    expect(nobody.keptFrom).toBe(ago(3));
    // A later start still wins: the budget cut further.
    expect(trimReceived(left, on('supervisor', { budgetBytes: 0 })).keptFrom).toBe(ago(1) + 1);
    // Read again from the start, where the phone notes no start: the records start where the window does, earlier again.
    expect(trimReceived({ ...left, keptFrom: null }, on('supervisor', { budgetBytes: room })).keptFrom).toBe(keepFrom(NOW, 'supervisor'));
  });
});

/** A record of the fixture, the server holding it too. */
interface FixtureRecord {
  kind: TimedKind;
  id: string;
  record: Record<string, unknown> & { id: string };
  mine?: boolean;
}
interface KeepCase {
  name: string;
  kind: TimedKind;
  record: Record<string, unknown> & { id: string };
  with?: FixtureRecord[];
  mine: boolean;
  supervisorKeeps: boolean;
  crewKeeps: boolean;
}
const FIXTURE = fixture as unknown as { now: number; reader: string; cases: KeepCase[] };
const READERS = [
  ['supervisor', 'supervisorKeeps'],
  ['employee', 'crewKeeps'],
] as const;
const recordsOf = (c: KeepCase): FixtureRecord[] => [...(c.with ?? []), { kind: c.kind, id: c.record.id, record: c.record, mine: c.mine }];

/**
 * Whether a reader's phone receives a record at all (spec section 1): a supervisor's, every kind; a crew
 * phone's, every checklist, use, exam and request, and the shifts and turned-down punches its own account
 * sent, but no paid leave before stage D.
 */
const receives = (role: Role, kind: TimedKind, mine: boolean) =>
  role === 'supervisor' || kind === 'inspection' || kind === 'opLog' || kind === 'exam' || kind === 'mrf' || (mine && (kind === 'shift' || kind === 'denied'));

/** Whether record `from` names record `to` in a way the server's read follows: an mrfId, or a use's checklist, either way. */
function readFollows(from: FixtureRecord, to: FixtureRecord): boolean {
  if (to.kind === 'mrf' && from.kind === 'inspection') return (from.record as Partial<Inspection>).mrfId === to.id;
  if (to.kind === 'mrf' && from.kind === 'exam') {
    const exam = from.record as unknown as AreaExam;
    return [...exam.rows, ...exam.conditions].some((line) => line.mrfId === to.id);
  }
  if (to.kind === 'inspection' && from.kind === 'opLog') return (from.record as Partial<OperatingLog>).inspectionId === to.id;
  if (to.kind === 'opLog' && from.kind === 'inspection') return (to.record as Partial<OperatingLog>).inspectionId === from.id;
  return false;
}

/**
 * The keys read_company_records sends a reader of a case's records (spec section 2). Of what the reader may read:
 * a record its account sent first, one open, one at or after the reader's window, a request the reader's own
 * checklist or exam was made from; and, to a fixed point, what a record it sends names: the request a
 * checklist's or an exam line's mrfId names, the checklist a use names, and the uses that name a checklist.
 */
function serverSends(records: readonly FixtureRecord[], role: Role, now: number): Set<string> {
  const since = keepFrom(now, role);
  const mrfs = records.filter((r) => r.kind === 'mrf').map((r) => r.record as unknown as Mrf);
  const mine = (kind: TimedKind, id: unknown) => records.some((r) => r.mine && r.kind === kind && r.id === id);
  const readable = records.filter((r) => receives(role, r.kind, !!r.mine));
  const key = (r: FixtureRecord) => `${r.kind}:${r.id}`;
  const sent = new Set<string>();
  for (const r of readable) {
    const time = recordTime(r.kind, r.record);
    const asked = r.record as Partial<Mrf>;
    const fromMine = r.kind === 'mrf' && (mine('inspection', asked.inspectionId) || mine('exam', asked.examId));
    if (r.mine || stillOpen(r.kind, r.record, mrfs) || time === null || time >= since || fromMine) sent.add(key(r));
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (const to of readable) {
      if (sent.has(key(to)) || !readable.some((from) => sent.has(key(from)) && readFollows(from, to))) continue;
      sent.add(key(to));
      grew = true;
    }
  }
  return sent;
}

describe('the keep fixture', () => {
  it('every fixture case is kept or let go as it says', () => {
    for (const c of FIXTURE.cases) {
      // `mine` is the phone's sense of it too: the record's person is the reader.
      for (const r of recordsOf(c)) expect([c.name, r.id, ownRecord(r.kind, r.record, FIXTURE.reader)]).toEqual([c.name, r.id, !!r.mine]);
      for (const [role, says] of READERS) {
        const held = recordsOf(c)
          .filter((r) => receives(role, r.kind, !!r.mine))
          .map((r): Held => [r.kind, r.record]);
        const patch = trimReceived(phone(held), { now: FIXTURE.now, me: FIXTURE.reader, role, budgetBytes: KEEP_BYTES.phone });
        expect({ case: c.name, role, kept: ids(patch, c.kind).includes(c.record.id) }).toEqual({ case: c.name, role, kept: c[says] });
      }
    }
  });

  it('every fixture case is one the server’s read gives to exactly the readers that keep it, with every record of it a phone keeps', () => {
    for (const c of FIXTURE.cases) {
      for (const [role, says] of READERS) {
        const sent = serverSends(recordsOf(c), role, FIXTURE.now);
        expect({ case: c.name, role, sends: sent.has(`${c.kind}:${c.record.id}`) }).toEqual({ case: c.name, role, sends: c[says] });
        // The server sends every record a phone keeps, the records it holds with the case's own among them.
        const held = recordsOf(c)
          .filter((r) => receives(role, r.kind, !!r.mine))
          .map((r): Held => [r.kind, r.record]);
        const patch = trimReceived(phone(held), { now: FIXTURE.now, me: FIXTURE.reader, role, budgetBytes: KEEP_BYTES.phone });
        for (const r of c.with ?? []) {
          if (keeps(patch, [r.kind, r.record])) expect({ case: c.name, role, id: r.id, sent: sent.has(`${r.kind}:${r.id}`) }).toEqual({ case: c.name, role, id: r.id, sent: true });
        }
      }
    }
  });

  it('every record of the fixture reads strictly', () => {
    const seen = new Set<string>();
    for (const c of FIXTURE.cases) {
      for (const r of recordsOf(c)) {
        expect({ case: c.name, id: r.id, problem: problemWith(r.kind, r.record, { strict: true }) }).toEqual({ case: c.name, id: r.id, problem: undefined });
        expect(r.record.id).toBe(r.id);
        expect(seen.has(r.id)).toBe(false);
        seen.add(r.id);
      }
    }
    expect(new Set(FIXTURE.cases.map((c) => c.kind))).toEqual(new Set(['shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf']));
  });
});
