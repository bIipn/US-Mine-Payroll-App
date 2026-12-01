// How a phone takes in what the company holds of the four kinds every phone works from: the settings, the
// roster, the fleet and the area sheets (src/domain/receive.ts). The merge of a page and the reading of a row
// are src/domain/merge.ts's, and their tests merge.test.ts's. Here: the unit's status and the requests that
// hold it, the guard that tells the four kinds from the seven, who the phone is to the company, and the words
// for what the company did not take.
import {
  changedFields,
  notTakenWords,
  EQUIPMENT_CATEGORIES,
  freshReceiving,
  isReferenceRow,
  listed,
  RECEIVE_READS,
  signInGone,
  standingChange,
  statusFromRequests,
  worseStatus,
  type ReceivedRow,
  type ReferenceRow,
  type StandingState,
} from '../receive';
import { mergeRows, type ReceiveState } from '../merge';
import { changesToSend, revOf, sharedSettings, type SyncData } from '../sync';
import type { AreaSheet, DeniedPunch, Employee, Equipment, LeaveEntry, Role, Settings, Shift } from '../types';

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

describe('the status of a unit, merged', () => {
  it('orders the statuses: out of service, then a defect, then ready', () => {
    expect(worseStatus('ready', 'defect')).toBe('defect');
    expect(worseStatus('out_of_service', 'defect')).toBe('out_of_service');
    expect(worseStatus('ready', 'ready')).toBe('ready');
  });


  it('reads this phone’s own open requests as the store does', () => {
    const base = { number: 1, requestedBy: 'emp_lee', createdAt: NOW, description: 'x', priority: 'routine' as const, items: [], history: [] };
    expect(statusFromRequests('eq_t14', [])).toBe('ready');
    expect(statusFromRequests('eq_t14', [{ ...base, id: 'a', equipmentId: 'eq_t14', taggedOut: false, status: 'open' }])).toBe('defect');
    expect(statusFromRequests('eq_t14', [{ ...base, id: 'b', equipmentId: 'eq_t14', taggedOut: true, status: 'in_progress' }])).toBe('out_of_service');
    expect(statusFromRequests('eq_t14', [{ ...base, id: 'c', equipmentId: 'eq_t14', taggedOut: true, status: 'completed' }])).toBe('ready');
    expect(statusFromRequests('eq_t14', [{ ...base, id: 'd', equipmentId: 'eq_other', taggedOut: true, status: 'open' }])).toBe('ready');
  });
});

describe('reading a row', () => {
  it('knows every type of machine the app has', () => {
    expect([...EQUIPMENT_CATEGORIES].sort()).toEqual(['dozer', 'excavator', 'forklift', 'grader', 'haul_truck', 'light_vehicle', 'loader', 'skid_steer', 'water_truck']);
  });
});

describe('changedFields', () => {
  it('names the fields that differ, in the dashboard’s words', () => {
    expect(changedFields('equipment', unit(), unit({ unit: 'T-15', meter: 1300 }))).toEqual(['last reading', 'unit number']);
    expect(changedFields('areaSheet', sheet(), sheet({ active: false, single: true }))).toEqual(['whether it is in use', 'columns']);
    expect(changedFields('settings', sharedSettings(settings()), sharedSettings(settings({ site: PIN, company: { name: 'Test Pit A', state: 'NV', pay: null, payCodes: { regular: 'R', overtime: 'O', double: 'D', holiday: 'H', pto: 'P', sick: 'S' } } })))).toEqual([
      'earning codes',
      'clock-in site',
    ]);
    expect(listed(['a'])).toBe('a');
    expect(listed(['a', 'b', 'c'])).toBe('a, b and c');
  });
});

// ---- A page --------------------------------------------------------------------------------------------

describe('a page', () => {
  it('a fresh receiving reads the four kinds first', () => {
    expect(RECEIVE_READS).toBe(2);
    expect(freshReceiving(COMPANY)).toMatchObject({ reads: 1, wholeAt: null, keptFrom: null, unconfirmed: {}, cursor: 0, caughtUpAt: null });
    expect(freshReceiving(COMPANY, 'supervisor')).toMatchObject({ reads: 1, role: 'supervisor' });
  });

  it('is merged only of the four kinds: the guard tells them from the seven a person makes', () => {
    const of = (kind: ReceivedRow['kind']): ReceivedRow => ({ kind, id: 'x1', rev: 'r1', seq: 1, deleted: false, data: {} });
    expect((['settings', 'employee', 'equipment', 'areaSheet'] as const).map((kind) => isReferenceRow(of(kind)))).toEqual([true, true, true, true]);
    expect((['shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf'] as const).map((kind) => isReferenceRow(of(kind)))).toEqual([false, false, false, false, false, false, false]);
  });
});

// ---- Who the phone is to the company --------------------------------------------------------------------

/** No hours on the phone: what a change of standing reads besides the people. */
const NO_HOURS = { shifts: [], denied: [], leave: [] };

describe('standingChange', () => {
  const withPay = [person({ payrollId: '004417' }), person({ id: 'emp_dana', firstName: 'Dana', lastName: 'Fry', role: 'supervisor', payrollId: '1100' })];
  const held = { 'leave:l1': { rev: 'r1', reason: 'supervisor_only' as const } };
  const dana = { firstName: 'Dana', lastName: 'Fry' };

  it('the same role: only the name is taken', () => {
    const before = { ...phone('supervisor', { employees: withPay }), ...NO_HOURS };
    const after = standingChange(before, { role: 'supervisor', name: dana }, ['emp_dana']);
    expect(after.receiving).toEqual({ ...before.receiving, name: dana });
    expect(after.employees).toBe(before.employees);
  });

  it('not on the roster: none, and every payroll ID off', () => {
    const after = standingChange({ ...phone('supervisor', { employees: withPay }), ...NO_HOURS }, null, ['emp_dana']);
    expect(after.receiving.role).toBe('none');
    expect(after.employees.map((e) => e.payrollId)).toEqual([undefined, undefined]);
  });

  it('made crew: payroll IDs off, what was held still held, and everything read again', () => {
    const before = { ...phone('supervisor', { employees: withPay }), ...NO_HOURS };
    const after = standingChange({ ...before, receiving: { ...before.receiving, held } }, { role: 'employee', name: dana }, ['emp_dana']);
    expect(after.receiving).toMatchObject({ role: 'employee', name: dana, held, cursor: 0, epoch: before.receiving.epoch + 1 });
    expect(after.employees.map((e) => e.payrollId)).toEqual([undefined, undefined]);
    // Read again, the company's sheet goes back over the supervisor's edit not yet sent, with its notice.
    const edited = inStep({ ...before, ...after, areaSheets: [sheet({ title: 'Wash bay north' })] }, 'areaSheet', 'wash-bay', sheet());
    expect(words(mergeRows(edited, [row('areaSheet', 'wash-bay', sheet())], NOW))).toEqual([
      'Your change to the Wash bay north sheet was not sent: this phone’s company sign-in is no longer a supervisor’s. This phone shows the company’s version.',
    ]);
  });

  it('made a supervisor: what was held goes again, and everything is read again', () => {
    const before = { ...phone('employee', { employees: [person()] }), ...NO_HOURS };
    const after = standingChange({ ...before, receiving: { ...before.receiving, held } }, { role: 'supervisor', name: dana }, ['emp_dana']);
    expect(after.receiving).toMatchObject({ role: 'supervisor', held: {}, cursor: 0, epoch: before.receiving.epoch + 1 });
  });

  it('back on the roster from none, or the first read from nothing: a change of role', () => {
    const none = standingChange({ ...phone('none', { employees: withPay }), ...NO_HOURS }, { role: 'employee', name: dana }, ['emp_dana']);
    expect(none.receiving).toMatchObject({ role: 'employee', cursor: 0 });
    const first = standingChange({ ...phone(null, { employees: withPay }), ...NO_HOURS }, { role: 'employee', name: dana }, []);
    expect(first.receiving.role).toBe('employee');
    expect(first.employees.map((e) => e.payrollId)).toEqual([undefined, undefined]);
    const firstBoss = standingChange({ ...phone(null, { employees: withPay }), ...NO_HOURS }, { role: 'supervisor', name: dana }, []);
    expect(firstBoss.employees).toEqual(withPay);
  });

  it('a role change reads again from 0 and resets wholeAt', () => {
    const lee = { firstName: 'Lee', lastName: 'Park' };
    const read = { ...freshReceiving(COMPANY), reads: RECEIVE_READS, epoch: 4, cursor: 340, caughtUpAt: NOW - DAY, wholeAt: NOW - DAY, keptFrom: NOW - 30 * DAY };
    const as = (role: Role | 'none'): StandingState => ({ employees: [person()], ...NO_HOURS, synced: {}, receiving: { ...read, role, name: lee } });
    for (const [from, to] of [['employee', 'supervisor'], ['supervisor', 'employee'], ['none', 'employee'], ['none', 'supervisor']] as const) {
      const after = standingChange(as(from), { role: to, name: lee }, ['emp_lee']);
      expect(after.receiving).toMatchObject({ role: to, epoch: 5, cursor: 0, wholeAt: null });
      // The read in use, when the four kinds last came and where the phone's records start are not the role's.
      expect(after.receiving).toMatchObject({ reads: RECEIVE_READS, caughtUpAt: NOW - DAY, keptFrom: NOW - 30 * DAY });
    }
    // The same role reads on from where it was.
    expect(standingChange(as('employee'), { role: 'employee', name: lee }, ['emp_lee']).receiving).toMatchObject({ epoch: 4, cursor: 340, wholeAt: NOW - DAY });
    // Off the roster nothing is read, as before: it is read again from 0 once the sign-in is back.
    expect(standingChange(as('supervisor'), null, ['emp_lee']).receiving).toMatchObject({ role: 'none', epoch: 4, cursor: 340 });
  });
});

// ---- Other people's hours, when the reader changes ---------------------------------------------------

describe('other people’s hours, when the phone may no longer read them', () => {
  const HOUR = 3_600_000;
  const lee = { firstName: 'Lee', lastName: 'Park' };
  const shift = (id: string, employeeId: string, extra: Partial<Shift> = {}): Shift => ({
    id,
    employeeId,
    clockIn: { at: NOW - DAY },
    clockOut: { at: NOW - DAY + 8 * HOUR },
    lunches: [],
    breaks: [],
    ...extra,
  });
  const openShift = (id: string, employeeId: string): Shift => ({ id, employeeId, clockIn: { at: NOW - HOUR }, lunches: [], breaks: [] });
  const punch = (id: string, employeeId: string): DeniedPunch => ({ id, employeeId, at: NOW - DAY, action: 'clock_in', reason: 'outside' });
  const paidLeave = (id: string, employeeId: string): LeaveEntry => ({ id, employeeId, day: NOW - 2 * DAY, type: 'pto', hours: 800, enteredBy: 'emp_ana', at: NOW - 2 * DAY });

  // Lee's phone, with Ana's and Bo's hours on it from when its sign-in was a supervisor's.
  const leeDone = shift('sh_lee_done', 'emp_lee');
  const leeOpen = openShift('sh_lee_open', 'emp_lee');
  const anaSent = shift('sh_ana_sent', 'emp_ana');
  const anaChanged = shift('sh_ana_changed', 'emp_ana', { clockOut: { at: NOW - DAY + 9 * HOUR } });
  const boNew = shift('sh_bo_new', 'emp_bo');
  const boHeld = shift('sh_bo_held', 'emp_bo');
  const boUnconfirmed = shift('sh_bo_unconfirmed', 'emp_bo');
  const boOpen = openShift('sh_bo_open', 'emp_bo');
  const leePunch = punch('dn_lee', 'emp_lee');
  const anaPunch = punch('dn_ana_sent', 'emp_ana');
  const boPunchNew = punch('dn_bo_new', 'emp_bo');
  const leeLeave = paidLeave('lv_lee', 'emp_lee');
  const anaLeave = paidLeave('lv_ana_sent', 'emp_ana');
  const boLeaveNew = paidLeave('lv_bo_new', 'emp_bo');

  /** What the company has confirmed: each record in step, but the ones never sent and the one changed since. */
  const SYNCED = {
    'shift:sh_lee_done': revOf(leeDone),
    'shift:sh_lee_open': revOf(leeOpen),
    'shift:sh_ana_sent': revOf(anaSent),
    'shift:sh_ana_changed': revOf(shift('sh_ana_changed', 'emp_ana')),
    'shift:sh_bo_held': revOf(boHeld),
    'shift:sh_bo_unconfirmed': revOf(boUnconfirmed),
    'shift:sh_bo_open': revOf(boOpen),
    'denied:dn_lee': revOf(leePunch),
    'denied:dn_ana_sent': revOf(anaPunch),
    'leave:lv_lee': revOf(leeLeave),
    'leave:lv_ana_sent': revOf(anaLeave),
    // Not hours: nothing here takes these off.
    'employee:emp_ana': 'r-person',
    'inspection:in_ana': 'r-checklist',
    'opLog:op_ana': 'r-use',
    'exam:ex_ana': 'r-exam',
    'mrf:mr_ana': 'r-request',
  };
  const HELD = { 'shift:sh_bo_held': { rev: revOf(boHeld), reason: 'not_yours' as const } };
  const SENT = { 'shift:sh_ana_sent': revOf(anaSent), 'shift:sh_ana_changed': revOf(anaChanged) };

  const onLeesPhone = (role: Role | 'none' | null): StandingState => ({
    employees: [person()],
    shifts: [leeDone, leeOpen, anaSent, anaChanged, boNew, boHeld, boUnconfirmed, boOpen],
    denied: [leePunch, anaPunch, boPunchNew],
    leave: [leeLeave, anaLeave, boLeaveNew],
    synced: SYNCED,
    receiving: {
      ...freshReceiving(COMPANY),
      role,
      name: lee,
      caughtUpAt: NOW - DAY,
      cursor: 100,
      held: HELD,
      sent: SENT,
      unconfirmed: { 'shift:sh_bo_unconfirmed': true },
    },
  });
  const ids = (list: readonly { id: string }[]) => list.map((r) => r.id);

  /** Ana's and Bo's hours in step are gone with their synced entries and sent marks; everything else is as it was. */
  function expectOthersInStepGone(after: StandingState) {
    // Ana's sent shift and Bo's open one, sent too, go: neither is signed in on this phone. What waits (changed since, never sent), is held or is unconfirmed stays, and all of Lee's.
    expect(ids(after.shifts)).toEqual(['sh_lee_done', 'sh_lee_open', 'sh_ana_changed', 'sh_bo_new', 'sh_bo_held', 'sh_bo_unconfirmed']);
    expect(ids(after.denied)).toEqual(['dn_lee', 'dn_bo_new']);
    expect(ids(after.leave)).toEqual(['lv_lee', 'lv_bo_new']);
    // With its synced entry, so no deletion is worked out for it.
    const gone = ['shift:sh_ana_sent', 'shift:sh_bo_open', 'denied:dn_ana_sent', 'leave:lv_ana_sent'];
    expect(after.synced).toEqual(Object.fromEntries(Object.entries(SYNCED).filter(([key]) => !gone.includes(key))));
    expect(after.receiving.sent).toEqual({ 'shift:sh_ana_changed': revOf(anaChanged) });
    expect(after.receiving.held).toEqual(HELD);
    expect(after.receiving.unconfirmed).toEqual({ 'shift:sh_bo_unconfirmed': true });
  }

  /** The keys the phone would send as deletions: a synced entry whose record is gone. */
  const deletions = (state: StandingState) => {
    const data = { employees: [], equipment: [], areaSheets: [], inspections: [], opLogs: [], exams: [], mrfs: [], settings: settings(), shifts: state.shifts, denied: state.denied, leave: state.leave };
    return changesToSend(data as unknown as SyncData, state.synced, new Set())
      .filter((c) => c.record === null && (c.kind === 'shift' || c.kind === 'denied' || c.kind === 'leave'))
      .map((c) => c.key);
  };

  it('a phone made crew loses other people’s hours that are in step, and keeps what is not sent', () => {
    const before = onLeesPhone('supervisor');
    const after = standingChange(before, { role: 'employee', name: lee }, ['emp_lee']);
    expect(after.receiving).toMatchObject({ role: 'employee', cursor: 0, epoch: before.receiving.epoch + 1 });
    expectOthersInStepGone(after);
    // What went is not sent as taken off: the company keeps it.
    expect(deletions(after)).toEqual([]);
    // The first answer on a phone that never heard is a change to crew too.
    expectOthersInStepGone(standingChange(onLeesPhone(null), { role: 'employee', name: lee }, ['emp_lee']));
  });

  it('a phone whose sign-in is off the roster loses other people’s hours in step and keeps its person’s open shift', () => {
    const after = standingChange(onLeesPhone('employee'), null, ['emp_lee']);
    expect(after.receiving.role).toBe('none');
    expectOthersInStepGone(after);
    expect(after.shifts).toContain(leeOpen);
    expect(after.synced['shift:sh_lee_open']).toBe(revOf(leeOpen));
    expect(deletions(after)).toEqual([]);
    // A second answer that it is off the roster changes nothing more.
    const again = standingChange(after, null, ['emp_lee']);
    expect(again.shifts).toBe(after.shifts);
    expect(again.synced).toBe(after.synced);
  });

  it('a deleted sign-in lets go of other people’s hours in step', () => {
    const after = signInGone(onLeesPhone('supervisor'), ['emp_lee']);
    expect(after.receiving).toMatchObject({ role: 'none', name: null });
    expectOthersInStepGone(after);
    expect(deletions(after)).toEqual([]);
  });

  it('keeps the hours of the person signed in on the phone beside those of its sign-in’s person, an open shift in step among them', () => {
    // Someone else is signed in on Lee's phone, an account left from before one person per phone, and may be on the clock on it.
    const each = (whose: readonly string[]) => [
      standingChange(onLeesPhone('supervisor'), { role: 'employee', name: lee }, whose),
      standingChange(onLeesPhone('employee'), null, whose),
      signInGone(onLeesPhone('supervisor'), whose),
    ];
    // Bo signed in: the open shift the company already has stays, so Bo can still clock out here. Ana's in step go as before.
    for (const after of each(['emp_lee', 'emp_bo'])) {
      expect(ids(after.shifts)).toEqual(['sh_lee_done', 'sh_lee_open', 'sh_ana_changed', 'sh_bo_new', 'sh_bo_held', 'sh_bo_unconfirmed', 'sh_bo_open']);
      expect(after.shifts).toContain(boOpen);
      expect(after.synced['shift:sh_bo_open']).toBe(revOf(boOpen));
      expect(ids(after.denied)).toEqual(['dn_lee', 'dn_bo_new']);
      expect(ids(after.leave)).toEqual(['lv_lee', 'lv_bo_new']);
      expect(after.synced['shift:sh_ana_sent']).toBeUndefined();
      expect(deletions(after)).toEqual([]);
    }
    // Ana signed in: Ana's shift, turned-down punch and paid leave in step all stay, each with its synced entry. Bo's open one goes.
    for (const after of each(['emp_lee', 'emp_ana'])) {
      expect(ids(after.shifts)).toEqual(['sh_lee_done', 'sh_lee_open', 'sh_ana_sent', 'sh_ana_changed', 'sh_bo_new', 'sh_bo_held', 'sh_bo_unconfirmed']);
      expect(ids(after.denied)).toEqual(['dn_lee', 'dn_ana_sent', 'dn_bo_new']);
      expect(ids(after.leave)).toEqual(['lv_lee', 'lv_ana_sent', 'lv_bo_new']);
      const { 'shift:sh_bo_open': _gone, ...left } = SYNCED;
      expect(after.synced).toEqual(left);
      // The sent mark stays with the record.
      expect(after.receiving.sent).toEqual(SENT);
      expect(deletions(after)).toEqual([]);
    }
    // The person signed in alone, while the company has not said whose sign-in it is: theirs stay, and everyone else's in step go.
    const anaOnly = standingChange(onLeesPhone(null), null, ['emp_ana']);
    expect(ids(anaOnly.shifts)).toEqual(['sh_ana_sent', 'sh_ana_changed', 'sh_bo_new', 'sh_bo_held', 'sh_bo_unconfirmed']);
    expect(ids(anaOnly.denied)).toEqual(['dn_ana_sent', 'dn_bo_new']);
    expect(ids(anaOnly.leave)).toEqual(['lv_ana_sent', 'lv_bo_new']);
  });

  it('with its person unknown, a standing change takes no hours off', () => {
    const before = onLeesPhone('supervisor');
    for (const after of [standingChange(before, { role: 'employee', name: lee }, []), standingChange(before, null, []), signInGone(before, [])]) {
      expect(after.shifts).toBe(before.shifts);
      expect(after.denied).toBe(before.denied);
      expect(after.leave).toBe(before.leave);
      expect(after.synced).toBe(before.synced);
      expect(after.receiving.sent).toEqual(SENT);
    }
  });

  it('takes no hours off while the role stays, or when the sign-in is made a supervisor’s: the lists are the same objects', () => {
    const before = onLeesPhone('employee');
    for (const after of [standingChange(before, { role: 'employee', name: lee }, ['emp_lee']), standingChange(before, { role: 'supervisor', name: lee }, ['emp_lee'])]) {
      expect(after.shifts).toBe(before.shifts);
      expect(after.denied).toBe(before.denied);
      expect(after.leave).toBe(before.leave);
      expect(after.synced).toBe(before.synced);
    }
    // A phone with nobody else's hours in step keeps its lists as they are, so nothing looks changed.
    const own: StandingState = { ...onLeesPhone('supervisor'), shifts: [leeDone, leeOpen, boNew], denied: [leePunch], leave: [leeLeave] };
    const crew = standingChange(own, { role: 'employee', name: lee }, ['emp_lee']);
    expect(crew.shifts).toBe(own.shifts);
    expect(crew.denied).toBe(own.denied);
    expect(crew.leave).toBe(own.leave);
    expect(crew.synced).toBe(own.synced);
  });
});

describe('notTakenWords', () => {
  const people = [person(), person({ id: 'emp_dana', firstName: 'Dana', lastName: 'Fry', role: 'supervisor' })];
  const day = new Date(2026, 10, 13, 9).getTime();
  const data = {
    employees: people,
    equipment: [unit()],
    areaSheets: [sheet()],
    leave: [{ id: 'lv1', employeeId: 'emp_lee', day, type: 'pto' as const, hours: 800, enteredBy: 'emp_dana', at: day }],
    shifts: [{ id: 'sh1', employeeId: 'emp_lee', clockIn: { at: day }, lunches: [], breaks: [] }],
    mrfs: [{ id: 'mrf1', number: 1042, requestedBy: 'emp_lee', createdAt: day, description: 'x', priority: 'routine' as const, items: [], taggedOut: false, status: 'open' as const, history: [], assignedTo: 'emp_dana' }],
  };
  const change = (key: string) => ({ key, kind: key.slice(0, key.indexOf(':')) as never, id: key.slice(key.indexOf(':') + 1), rev: 'r1', record: {} });

  it('names what was not taken the way the person knows it', () => {
    expect(notTakenWords(change('leave:lv1'), 'supervisor_only', data).what).toBe('Paid leave for Lee Park on Fri, Nov 13');
    expect(notTakenWords(change('shift:sh1'), 'supervisor_only', data).what).toBe('A correction to Lee Park’s shift on Fri, Nov 13');
    expect(notTakenWords(change('mrf:mrf1'), 'supervisor_only', data).what).toBe('Request #1042 assigned to Dana Fry');
    expect(notTakenWords(change('equipment:eq_t14'), 'supervisor_only', data).what).toBe('Unit T-14');
    expect(notTakenWords(change('areaSheet:wash-bay'), 'supervisor_only', data).what).toBe('The Wash bay sheet');
    expect(notTakenWords(change('settings:company'), 'supervisor_only', data).what).toBe('The company settings');
  });

  it('says why, and what to do', () => {
    expect(notTakenWords(change('leave:lv1'), 'supervisor_only', data).why).toBe(
      'Only a supervisor’s company sign-in can send this. A supervisor enters it on the office dashboard.',
    );
    expect(notTakenWords(change('shift:sh1'), 'not_yours', data).why).toBe('Another person’s record: the company keeps theirs.');
    expect(notTakenWords(change('shift:sh1'), 'signed', data).why).toBe('Already signed: a signed record is not changed.');
    expect(notTakenWords(change('equipment:eq_t14'), 'malformed', data).why).toBe('The company’s server would not take it as it is. Tell the office.');
    // From a sign-in the company took off its roster, nothing reaches it.
    expect(notTakenWords(change('shift:sh1'), 'off_roster', data).why).toBe('The company’s server takes nothing from a sign-in off its roster.');
  });
});
