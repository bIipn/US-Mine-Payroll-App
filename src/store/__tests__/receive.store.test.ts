// The store's side of receiving the company's roster, fleet, sheets and settings: the receiving
// state a connected phone keeps, the guards that stop a late or stray answer from being applied,
// who the phone's company sign-in is, the company's own row for a company that never sent its
// settings, and the sent, held and floored marks of a send. The rules themselves are
// src/domain/receive.ts; these hold the store to applying them. Made-up company and people.
import { freshReceiving } from '../../domain/receive';
import { DELETED, revOf, sharedSettings, SYNC_KINDS, type ReceivedRow } from '../../domain/sync';
import type { DeniedPunch, Employee, Equipment, LeaveEntry, Shift } from '../../domain/types';
import { migratePersisted } from '../migrate';
import { useStore } from '../useStore';

const s = () => useStore.getState();
const COMPANY = 'c-test-a';
const ACCOUNT = 'u-lee';
const at = (h: number, m = 0) => new Date(2026, 10, 13, h, m, 0).getTime();

let seq = 0;
function row(kind: ReceivedRow['kind'], id: string, data: object | null): ReceivedRow {
  seq += 1;
  return data === null ? { kind, id, rev: 'deleted', seq, deleted: true, data: {} } : { kind, id, rev: revOf(data), seq, deleted: false, data };
}

/** This phone joined Test Pit A with Lee's sign-in, and the company has answered who that is. */
function connect(role: 'employee' | 'supervisor' | null = 'employee') {
  useStore.setState({
    connectedCompany: { id: COMPANY, name: 'Test Pit A', role: 'employee', userId: ACCOUNT, email: 'lee@example.test' },
    syncedWith: COMPANY,
    synced: {},
    receiving: null,
  });
  s().ensureReceiving();
  if (role) useStore.setState({ receiving: { ...s().receiving!, role, name: { firstName: 'Lee', lastName: 'Park' } } });
}
const ctx = () => ({ company: COMPANY, account: ACCOUNT, epoch: s().receiving!.epoch });

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(at(6, 15));
  s().resetDemo();
  seq = 0;
});
afterEach(() => jest.useRealTimers());

describe('ensureReceiving', () => {
  it('starts receiving on a connected phone that has none, or has another company’s', () => {
    expect(s().receiving).toBeNull();
    s().ensureReceiving();
    expect(s().receiving).toBeNull();
    connect(null);
    expect(s().receiving).toEqual(freshReceiving(COMPANY, null));
    useStore.setState({ receiving: { ...freshReceiving('c-other'), cursor: 40 } });
    s().ensureReceiving();
    expect(s().receiving).toEqual(freshReceiving(COMPANY, null));
    // The same company's is kept as it is.
    useStore.setState({ receiving: { ...s().receiving!, cursor: 12 } });
    s().ensureReceiving();
    expect(s().receiving!.cursor).toBe(12);
  });
});

describe('applyReceived', () => {
  const sheet = { id: 'test-sheet', title: 'Test bench', rows: [{ id: 'r1', label: 'Walkways' }], active: true };

  it('applies nothing for another company, another account or an older epoch', () => {
    connect();
    const before = s().areaSheets;
    expect(s().applyReceived({ ...ctx(), company: 'c-other' }, [row('areaSheet', sheet.id, sheet)])).toBe(false);
    expect(s().applyReceived({ ...ctx(), account: 'u-other' }, [row('areaSheet', sheet.id, sheet)])).toBe(false);
    expect(s().applyReceived({ ...ctx(), epoch: ctx().epoch - 1 }, [row('areaSheet', sheet.id, sheet)])).toBe(false);
    useStore.setState({ connectedCompany: null });
    expect(s().applyReceived(ctx(), [row('areaSheet', sheet.id, sheet)])).toBe(false);
    expect(s().areaSheets).toBe(before);
  });

  it('merges a page with the store as it is at that moment, and moves the cursor in the same write', () => {
    connect();
    const page = [row('areaSheet', sheet.id, sheet)];
    const context = ctx();
    // Something done on the phone while the page was on its way.
    const added = { ...s().equipment[0], id: 'eq_added_here' };
    useStore.setState({ equipment: [...s().equipment, added] });
    const writes: number[] = [];
    const stop = useStore.subscribe(() => writes.push(s().receiving!.cursor));
    expect(s().applyReceived(context, page)).toBe(true);
    stop();
    expect(writes).toEqual([page[0].seq]);
    expect(s().areaSheets.find((a) => a.id === sheet.id)).toEqual(sheet);
    expect(s().equipment.some((e) => e.id === 'eq_added_here')).toBe(true);
    expect(s().synced[`areaSheet:${sheet.id}`]).toBe(page[0].rev);
  });

  it('marks the phone caught up on an empty page', () => {
    connect();
    s().applyReceived(ctx(), []);
    expect(s().receiving!.caughtUpAt).toBe(at(6, 15));
  });

  it('leaves a row of the seven kinds out: it is not merged, does not move the cursor, and is not an empty page', () => {
    connect();
    const shift = { id: 'sh_from_company', employeeId: 'emp_ana', clockIn: { at: at(5) }, lunches: [], breaks: [] };
    const page = [row('areaSheet', sheet.id, sheet), row('shift', shift.id, shift)];
    const shifts = s().shifts;
    expect(s().applyReceived(ctx(), page)).toBe(true);
    // The sheet is merged as on any page, and the cursor is where the sheet put it.
    expect(s().areaSheets.find((a) => a.id === sheet.id)).toEqual(sheet);
    expect(s().receiving!.cursor).toBe(page[0].seq);
    expect(s().shifts).toBe(shifts);
    expect(s().synced['shift:sh_from_company']).toBeUndefined();
    expect(s().receiving!.unreadable).toEqual([]);
    // A page of such rows alone is not the end of the company's records: nothing changes, and the phone is not caught up.
    const before = s().receiving;
    expect(s().applyReceived(ctx(), [row('shift', shift.id, shift)])).toBe(true);
    expect(s().receiving).toBe(before);
    expect(s().receiving!.caughtUpAt).toBeNull();
    expect(s().shifts).toBe(shifts);
  });
});

describe('applyStanding', () => {
  it('is the only way a role reaches the rules: one Company account saw first still takes the payroll IDs off', () => {
    connect('supervisor');
    const withIds = s().employees.map((e, i) => (i < 2 ? { ...e, payrollId: `P${i}` } : e));
    useStore.setState({ employees: withIds });
    // Company account found the sign-in made crew, and noted it for showing.
    s().confirmConnection({ userId: ACCOUNT, email: 'lee@example.test', role: 'employee', name: 'Test Pit A' });
    expect(s().receiving!.role).toBe('supervisor');
    expect(s().employees.filter((e) => e.payrollId)).toHaveLength(2);
    expect(s().applyStanding(ctx(), { role: 'employee', name: { firstName: 'Lee', lastName: 'Park' } })).toBe(true);
    expect(s().receiving).toMatchObject({ role: 'employee', cursor: 0 });
    expect(s().employees.some((e) => e.payrollId)).toBe(false);
  });

  it('notes a sign-in taken off the roster', () => {
    connect('employee');
    s().applyStanding(ctx(), null);
    expect(s().receiving!.role).toBe('none');
  });

  it('applies nothing for another account', () => {
    connect('employee');
    expect(s().applyStanding({ ...ctx(), account: 'u-other' }, null)).toBe(false);
    expect(s().receiving!.role).toBe('employee');
  });
});

describe('other people’s hours, when the phone’s sign-in may no longer read them', () => {
  const HOUR = 3_600_000;
  const lee: Employee = { id: 'emp_lee', firstName: 'Lee', lastName: 'Park', role: 'supervisor', active: true };
  const ana: Employee = { id: 'emp_ana', firstName: 'Ana', lastName: 'Diaz', role: 'employee', active: true };
  const shift = (id: string, employeeId: string): Shift => ({ id, employeeId, clockIn: { at: at(5) - 24 * HOUR }, clockOut: { at: at(13) - 24 * HOUR }, lunches: [], breaks: [] });
  const punch = (id: string, employeeId: string): DeniedPunch => ({ id, employeeId, at: at(5) - 24 * HOUR, action: 'clock_in', reason: 'outside' });
  const paidLeave = (id: string, employeeId: string): LeaveEntry => ({ id, employeeId, day: at(0) - 48 * HOUR, type: 'pto', hours: 800, enteredBy: 'emp_lee', at: at(9) - 48 * HOUR });
  const leeShift = shift('sh_lee', 'emp_lee');
  const leeOpen: Shift = { id: 'sh_lee_open', employeeId: 'emp_lee', clockIn: { at: at(6) }, lunches: [], breaks: [] };
  const anaShift = shift('sh_ana', 'emp_ana');
  const anaNew = shift('sh_ana_new', 'emp_ana');
  const leePunch = punch('dn_lee', 'emp_lee');
  const anaPunch = punch('dn_ana', 'emp_ana');
  const leeLeave = paidLeave('lv_lee', 'emp_lee');
  const anaLeave = paidLeave('lv_ana', 'emp_ana');
  const IN_STEP = {
    'shift:sh_lee': revOf(leeShift),
    'shift:sh_lee_open': revOf(leeOpen),
    'shift:sh_ana': revOf(anaShift),
    'denied:dn_lee': revOf(leePunch),
    'denied:dn_ana': revOf(anaPunch),
    'leave:lv_lee': revOf(leeLeave),
    'leave:lv_ana': revOf(anaLeave),
  };

  /** Lee's and Ana's hours on the phone, each as the company has it, but one shift of Ana's that has not been sent. */
  function withHours() {
    useStore.setState({
      employees: [...s().employees, lee, ana],
      shifts: [leeShift, leeOpen, anaShift, anaNew],
      denied: [leePunch, anaPunch],
      leave: [leeLeave, anaLeave],
      synced: { ...s().synced, ...IN_STEP },
    });
  }
  const hours = () => ({ shifts: s().shifts.map((x) => x.id), denied: s().denied.map((x) => x.id), leave: s().leave.map((x) => x.id) });
  const LEES_AND_UNSENT = { shifts: ['sh_lee', 'sh_lee_open', 'sh_ana_new'], denied: ['dn_lee'], leave: ['lv_lee'] };
  const ANAS_AND_UNSENT = { shifts: ['sh_ana', 'sh_ana_new'], denied: ['dn_ana'], leave: ['lv_ana'] };
  const EVERYONES = { shifts: ['sh_lee', 'sh_lee_open', 'sh_ana', 'sh_ana_new'], denied: ['dn_lee', 'dn_ana'], leave: ['lv_lee', 'lv_ana'] };
  const hoursKeys = () => Object.keys(s().synced).filter((key) => /^(shift|denied|leave):/.test(key)).sort();

  it('come off a phone made crew when they are in step, going by the person its sign-in is for', () => {
    connect('supervisor');
    withHours();
    expect(s().applyStanding(ctx(), { role: 'employee', name: { firstName: 'Lee', lastName: 'Park' } })).toBe(true);
    expect(hours()).toEqual(LEES_AND_UNSENT);
    // With their synced entries, in the same write, so nothing is sent as taken off.
    expect(hoursKeys()).toEqual(['denied:dn_lee', 'leave:lv_lee', 'shift:sh_lee', 'shift:sh_lee_open']);
    expect(s().receiving).toMatchObject({ role: 'employee', cursor: 0, wholeAt: null });
  });

  it('come off a phone whose sign-in is off the roster, which keeps its person’s open shift', () => {
    connect('employee');
    withHours();
    s().applyStanding(ctx(), null);
    expect(s().receiving!.role).toBe('none');
    expect(hours()).toEqual(LEES_AND_UNSENT);
    expect(s().shifts).toContain(leeOpen);
  });

  it('go by the person signed in while the company has not said whose sign-in it is', () => {
    connect(null);
    withHours();
    useStore.setState({ session: { accountId: 'acc_ana', employeeId: 'emp_ana' } });
    s().applyStanding(ctx(), null);
    expect(hours()).toEqual(ANAS_AND_UNSENT);
  });

  it('stay for the person signed in on a phone whose sign-in is someone else’s, their open shift among them', () => {
    // Lee's sign-in, with Ana signed in to the app (an account left from before one person per phone) and on the clock here.
    const anaOpen: Shift = { id: 'sh_ana_open', employeeId: 'emp_ana', clockIn: { at: at(6) }, lunches: [], breaks: [] };
    const boShift = shift('sh_bo', 'emp_bo');
    const changes = [
      // Made crew, off the roster, and deleted.
      () => s().applyStanding(ctx(), { role: 'employee', name: { firstName: 'Lee', lastName: 'Park' } }),
      () => s().applyStanding(ctx(), null),
      () => s().signInDeleted(),
    ];
    for (const change of changes) {
      s().resetDemo();
      connect('supervisor');
      withHours();
      useStore.setState({
        session: { accountId: 'acc_ana', employeeId: 'emp_ana' },
        shifts: [...s().shifts, anaOpen, boShift],
        synced: { ...s().synced, 'shift:sh_ana_open': revOf(anaOpen), 'shift:sh_bo': revOf(boShift) },
        receiving: { ...s().receiving!, caughtUpAt: at(6) },
      });
      // The app's own answer on such a phone: Lee's account is not opened over Ana's.
      expect(s().openOwnAccount()).toEqual({ ok: false, error: 'Someone else is signed in on this phone.' });
      change();
      // Ana is still on the clock on this phone: the open shift the company already has stays, with the rest of Ana's and all of Lee's.
      expect(hours()).toEqual({ shifts: ['sh_lee', 'sh_lee_open', 'sh_ana', 'sh_ana_new', 'sh_ana_open'], denied: ['dn_lee', 'dn_ana'], leave: ['lv_lee', 'lv_ana'] });
      expect(s().shifts).toContain(anaOpen);
      expect(hoursKeys()).toEqual(['denied:dn_ana', 'denied:dn_lee', 'leave:lv_ana', 'leave:lv_lee', 'shift:sh_ana', 'shift:sh_ana_open', 'shift:sh_lee', 'shift:sh_lee_open']);
    }
  });

  it('stay on a phone that left its company before it kept anything about receiving, once it has joined again and is made crew', () => {
    // As an older build saved it: the hours noted as sent to Test Pit A, the phone no longer joined, and nothing kept about receiving.
    useStore.setState({ connectedCompany: null, syncedWith: COMPANY, synced: {}, receiving: null, session: { accountId: 'acc_lee', employeeId: 'emp_lee' } });
    withHours();
    const { session, employees, shifts, denied, leave, synced, syncedWith, connectedCompany, receiving, settings } = s();
    const saved = { session, employees, shifts, denied, leave, synced, syncedWith, connectedCompany, receiving, settings };
    useStore.setState(migratePersisted(saved, 10, false, settings.company) as Partial<ReturnType<typeof s>>);
    // It joins the same company again, with Lee's sign-in, and the company's first answer is that the sign-in is crew.
    expect(s().connectCompany({ id: COMPANY, name: 'Test Pit A', role: 'employee' }, { id: ACCOUNT, email: 'lee@example.test' })).toEqual({ ok: true });
    s().ensureReceiving();
    expect(s().applyStanding(ctx(), { role: 'employee', name: { firstName: 'Lee', lastName: 'Park' } })).toBe(true);
    expect(s().receiving).toMatchObject({ company: COMPANY, role: 'employee' });
    // An older build counted the company's refusals as sent, so its notes are no proof the company holds Ana's hours: none goes.
    expect(hours()).toEqual(EVERYONES);
    expect(hoursKeys()).toEqual(Object.keys(IN_STEP).sort());
  });

  it('stay, every one, while the phone’s person is not known', () => {
    // The first answer, made crew or off the roster, on a phone with nobody signed in.
    for (const standing of [{ role: 'employee' as const, name: { firstName: 'Lee', lastName: 'Park' } }, null]) {
      s().resetDemo();
      connect(null);
      withHours();
      useStore.setState({ session: null });
      const before = s();
      expect(s().applyStanding(ctx(), standing)).toBe(true);
      expect(hours()).toEqual(EVERYONES);
      expect(s().shifts).toBe(before.shifts);
      expect(s().synced).toBe(before.synced);
    }
  });

  it('stay while the sign-in’s role stays, the lists the same objects, so a standing read starts no send', () => {
    connect('employee');
    withHours();
    const before = s();
    s().applyStanding(ctx(), { role: 'employee', name: { firstName: 'Lee', lastName: 'Park' } });
    expect(hours()).toEqual(EVERYONES);
    for (const part of ['shifts', 'denied', 'leave', 'synced', 'employees'] as const) expect(s()[part]).toBe(before[part]);
  });

  it('come off when the phone’s own sign-in is deleted, going by whose it was', () => {
    connect('employee');
    withHours();
    s().signInDeleted();
    expect(s().receiving).toMatchObject({ role: 'none', name: null });
    expect(hours()).toEqual(LEES_AND_UNSENT);
    expect(hoursKeys()).toEqual(['denied:dn_lee', 'leave:lv_lee', 'shift:sh_lee', 'shift:sh_lee_open']);
  });
});

describe('takeCompanyRow', () => {
  const blank = () => useStore.setState({ settings: { ...s().settings, company: { name: '', state: '', pay: null } } });

  it('fills a blank company from the company’s own row when it never sent its settings', () => {
    connect('supervisor');
    blank();
    const pay = { frequency: 'semimonthly', payday: { dayOfMonth: [20, 5] }, ifBankClosed: 'before' };
    expect(s().takeCompanyRow(ctx(), { name: 'Test Pit A', state: 'NV', pay })).toBe(true);
    expect(s().settings.company).toEqual({ name: 'Test Pit A', state: 'NV', pay });
  });

  it('leaves out a pay schedule the app cannot use', () => {
    connect('supervisor');
    blank();
    s().takeCompanyRow(ctx(), { name: 'Test Pit A', state: 'NV', pay: { frequency: 'yearly' } });
    expect(s().settings.company).toEqual({ name: 'Test Pit A', state: 'NV', pay: null });
  });

  it('changes nothing once the company’s settings came, or while the phone’s company is whole', () => {
    connect('supervisor');
    const whole = s().settings.company;
    expect(s().takeCompanyRow(ctx(), { name: 'Other', state: 'NV', pay: null })).toBe(false);
    expect(s().settings.company).toBe(whole);
    blank();
    useStore.setState({ synced: { 'settings:company': revOf(sharedSettings(s().settings)) } });
    expect(s().takeCompanyRow(ctx(), { name: 'Other', state: 'NV', pay: null })).toBe(false);
    expect(s().settings.company.name).toBe('');
  });
});

describe('at each start', () => {
  it('reads again from the start when some of the company’s records could not be read', () => {
    connect('employee');
    useStore.setState({ receiving: { ...s().receiving!, cursor: 80, epoch: 3, unreadable: ['areaSheet:x'] } });
    s().readUnreadableAgain();
    expect(s().receiving).toMatchObject({ cursor: 0, epoch: 4, unreadable: [] });
    s().readUnreadableAgain();
    expect(s().receiving).toMatchObject({ cursor: 0, epoch: 4 });
  });
});

describe('ensureSeeded on a connected phone', () => {
  it('puts no person or sheet of the build on a phone once it has sent to a company', () => {
    const owner = { firstName: 'Gus', lastName: 'Webb' };
    const sheet = { id: 'build-sheet', title: 'Build sheet', rows: [{ id: 'r1', label: 'Walkways' }], active: true };
    connect('employee');
    s().ensureSeeded(owner, [sheet], []);
    expect(s().employees.some((e) => e.lastName === 'Webb')).toBe(false);
    expect(s().areaSheets.some((a) => a.id === 'build-sheet')).toBe(false);
    useStore.setState({ syncedWith: null, connectedCompany: null });
    s().ensureSeeded(owner, [sheet], []);
    expect(s().employees.some((e) => e.lastName === 'Webb')).toBe(true);
    expect(s().areaSheets.some((a) => a.id === 'build-sheet')).toBe(true);
  });
});

describe('the marks of a send', () => {
  const unitChange = (unit: Equipment) => ({ key: `equipment:${unit.id}`, kind: 'equipment' as const, id: unit.id, rev: revOf(unit), record: unit });

  it('saves a sent mark before the call, and drops it with the answer', () => {
    connect('supervisor');
    const unit = { ...s().equipment[0], status: 'defect' as const, meter: 9999 };
    const shift = { key: 'shift:s1', kind: 'shift' as const, id: 's1', rev: 'r1', record: { id: 's1' } };
    s().markSending([unitChange(unit), shift], COMPANY);
    expect(s().receiving!.sent).toEqual({ [`equipment:${unit.id}`]: revOf(unit), 'shift:s1': 'r1' });
    s().markSynced([{ key: `equipment:${unit.id}`, rev: revOf(unit) }], COMPANY, [unitChange(unit)]);
    expect(s().receiving!.sent).toEqual({ 'shift:s1': 'r1' });
    expect(s().receiving!.units[unit.id]).toEqual({ status: 'defect', meter: 9999 });
    expect(s().synced[`equipment:${unit.id}`]).toBe(revOf(unit));
    s().markSynced([{ key: 'shift:s1', rev: 'r1' }], COMPANY, [shift]);
    expect(s().receiving!.sent).toEqual({});
  });

  it('marks every kind it sends', () => {
    connect('supervisor');
    const kinds = ['settings', 'employee', 'equipment', 'areaSheet', 'shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf'] as const;
    expect([...kinds].sort()).toEqual([...SYNC_KINDS].sort());
    const changes = kinds.map((kind, i) => ({ key: `${kind}:x${i}`, kind, id: `x${i}`, rev: `r${i}`, record: { id: `x${i}` } }));
    // One taken off the phone is marked too, by the version a deletion goes as.
    const removed = { key: 'leave:taken-off', kind: 'leave' as const, id: 'taken-off', rev: DELETED, base: 'r-old', record: null };
    s().markSending([...changes, removed], COMPANY);
    expect(s().receiving!.sent).toEqual({ ...Object.fromEntries(changes.map((c) => [c.key, c.rev])), 'leave:taken-off': DELETED });
  });

  it('notes nothing for another company', () => {
    connect('supervisor');
    const unit = s().equipment[0];
    s().markSending([unitChange(unit)], 'c-other');
    expect(s().receiving!.sent).toEqual({});
  });

  it('holds what the server would not take, without counting it as sent', () => {
    connect('employee');
    s().markSending([{ key: 'leave:l1', kind: 'leave', id: 'l1', rev: 'r1', record: {} }], COMPANY);
    s().holdRefused([{ key: 'leave:l1', rev: 'r1', reason: 'supervisor_only' }], COMPANY);
    expect(s().receiving!.held).toEqual({ 'leave:l1': { rev: 'r1', reason: 'supervisor_only' } });
    expect(s().synced['leave:l1']).toBeUndefined();
  });

  it('keeps a unit at the floor the company’s open requests set, and says so', () => {
    connect('employee');
    const unit = s().equipment[0];
    useStore.setState({
      equipment: s().equipment.map((e) => (e.id === unit.id ? { ...e, status: 'ready' } : e)),
      receiving: { ...s().receiving!, units: { [unit.id]: { status: 'defect', meter: unit.meter } }, sent: { [`equipment:${unit.id}`]: 'r1' } },
    });
    s().keepFloor([{ key: `equipment:${unit.id}`, rev: 'r1', floor: 'out_of_service' }], COMPANY);
    expect(s().equipment.find((e) => e.id === unit.id)!.status).toBe('out_of_service');
    expect(s().receiving!.sent).toEqual({});
    expect(s().receiving!.notices[0].words).toBe(`Unit ${unit.unit} stays red tagged: a maintenance request on it is still open with the company.`);
    s().keepFloor([{ key: `equipment:${unit.id}`, rev: 'r2', floor: 'defect' }], COMPANY);
    expect(s().receiving!.notices[0].words).toBe(`Unit ${unit.unit} stays marked for a defect: a maintenance request on it is still open with the company.`);
  });
});

describe('Done, on what the company did not take and on its notices', () => {
  it('keeps a change held and takes it off the list, and marks a notice seen', () => {
    connect('employee');
    s().holdRefused([{ key: 'leave:l1', rev: 'r1', reason: 'not_yours' }], COMPANY);
    s().dismissHeld([{ key: 'leave:l1', rev: 'r1' }, { key: 'areaSheet:a1', rev: 'r9' }]);
    expect(s().receiving!.held).toEqual({
      'leave:l1': { rev: 'r1', reason: 'not_yours', seen: true },
      // Passed over for the phone's role: held from now on at that version.
      'areaSheet:a1': { rev: 'r9', reason: 'supervisor_only', seen: true },
    });
    useStore.setState({ receiving: { ...s().receiving!, notices: [{ id: 'n1', at: at(6), words: 'Something' }] } });
    s().dismissNotice('n1');
    expect(s().receiving!.notices).toEqual([{ id: 'n1', at: at(6), words: 'Something', seen: true }]);
  });
});
