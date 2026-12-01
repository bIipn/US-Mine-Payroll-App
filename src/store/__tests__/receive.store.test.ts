// The store's side of receiving the company's records: the receiving state a connected phone keeps,
// the guards that stop a late or stray answer from being applied, a page merged and the records it
// keeps trimmed with the functions the round hands over, who the phone's company sign-in is, the
// company's own row for a company that never sent its settings, and the sent, held and floored marks
// of a send. The rules themselves are src/domain/receive.ts, merge.ts and keep.ts; these hold the store
// to applying them. Made-up company and people.
import { unitsCheckedOut } from '../../domain/fleet';
import { keepFrom, trimReceived } from '../../domain/keep';
import { mergePage, type MergePage, type Merged } from '../../domain/merge';
import { freshReceiving, RECEIVE_READS } from '../../domain/receive';
import { changesToSend, DELETED, revOf, sharedSettings, SYNC_KINDS, type ReceivedRow, type Standing } from '../../domain/sync';
import type { Account, DeniedPunch, Employee, Equipment, Inspection, LeaveEntry, Mrf, OperatingLog, Shift } from '../../domain/types';
import { safetyWindowWords, windowWords } from '../../domain/window';
import { fmtDate } from '../../util/format';
import { migratePersisted } from '../migrate';
import { SAMPLE_CREW_IDS } from '../seed';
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
/** Lee's sign-in on the roster as crew, its row linked to nobody, as every answer was before the server linked rows. */
const LEE_CREW = { role: 'employee' as const, name: { firstName: 'Lee', lastName: 'Park' }, person: null, personFrom: null };
/** When a row's account was joined to it: from then on it reads the time of the person the row is for. */
const CLAIMED = '2026-11-02T14:05:00+00:00';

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

/** Every write to the store while `run` runs. */
function writesDuring(run: () => void): number {
  let writes = 0;
  const stop = useStore.subscribe(() => (writes += 1));
  try {
    run();
  } finally {
    stop();
  }
  return writes;
}

const lee: Employee = { id: 'emp_lee', firstName: 'Lee', lastName: 'Park', role: 'employee', active: true };
const ana: Employee = { id: 'emp_ana', firstName: 'Ana', lastName: 'Diaz', role: 'supervisor', active: true };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A shift as the store makes it: closed when `out` is given. */
const shiftOf = (id: string, employeeId: string, clockIn: number, out?: number): Shift => ({
  id,
  employeeId,
  clockIn: { at: clockIn },
  ...(out === undefined ? null : { clockOut: { at: out } }),
  lunches: [],
  breaks: [],
});

describe('applyReceived', () => {
  const sheet = { id: 'test-sheet', title: 'Test bench', rows: [{ id: 'r1', label: 'Walkways' }], active: true };
  /** Lee's phone: Lee's sign-in, Lee and Ana on its roster. */
  const leesPhone = () => {
    connect();
    useStore.setState({ employees: [...s().employees, lee, ana] });
  };

  it('merges with the merge it is given, answers whether the person’s open shift changed, and applies nothing for another company, account or epoch', () => {
    leesPhone();
    const open = shiftOf('sh_lee', 'emp_lee', at(5));
    useStore.setState({ shifts: [...s().shifts, open], synced: { 'shift:sh_lee': revOf(open) } });
    const calls: Parameters<MergePage>[] = [];
    const merge: MergePage = (...args) => {
      calls.push(args);
      return mergePage(...args);
    };

    // For another company, another account or an older epoch, the merge is not run and nothing is written.
    const page = [row('areaSheet', sheet.id, sheet)];
    const stray = [{ ...ctx(), company: 'c-other' }, { ...ctx(), account: 'u-other' }, { ...ctx(), epoch: ctx().epoch - 1 }];
    expect(writesDuring(() => stray.forEach((c) => expect(s().applyReceived(c, page, merge)).toBeNull()))).toBe(0);
    useStore.setState({ connectedCompany: null });
    expect(writesDuring(() => expect(s().applyReceived(ctx(), page, merge)).toBeNull())).toBe(0);
    expect(calls).toEqual([]);
    // Joined again: Lee and the shift are still on the phone, and the company has the shift as it is.
    connect();
    useStore.setState({ synced: { 'shift:sh_lee': revOf(open) } });

    // Ana set the end of Lee's open shift on her phone: the page closes it here, and the round is told.
    const closed: Shift = { ...open, clockOut: { at: at(6) }, edits: [{ at: at(6, 10), byEmployeeId: 'emp_ana', field: 'clockOut', to: at(6), reason: 'Left early.' }] };
    const closing = [row('shift', open.id, closed)];
    expect(s().applyReceived(ctx(), closing, merge)).toEqual({ ownShiftChanged: true });
    expect(s().shifts.find((x) => x.id === open.id)).toEqual(closed);
    expect(s().synced['shift:sh_lee']).toBe(closing[0].rev);
    // It ran with the store's records, the page, and whose phone this is.
    expect(calls).toHaveLength(1);
    const [state, rows, context] = calls[0];
    expect(rows).toBe(closing);
    expect(state.shifts).toContain(open);
    expect(context).toMatchObject({ me: 'emp_lee', supervisor: false, web: false, now: at(6, 15) });
    expect([context.nameOf('emp_ana'), context.unitOf(s().equipment[0].id)]).toEqual(['Ana Diaz', s().equipment[0].unit]);
    // A page about something else.
    expect(s().applyReceived(ctx(), page, merge)).toEqual({ ownShiftChanged: false });
    expect(s().areaSheets.find((a) => a.id === sheet.id)).toEqual(sheet);
  });

  it('gives the merge the phone’s person: the one its sign-in is for, else the one signed in, else nobody', () => {
    const meOf = () => {
      let me: string | null | undefined;
      s().applyReceived(ctx(), [], (state, rows, context) => {
        me = context.me;
        return mergePage(state, rows, context);
      });
      return me;
    };
    leesPhone();
    expect(meOf()).toBe('emp_lee');
    // With Ana signed in, an account left from before one person per phone: still the sign-in's.
    useStore.setState({ session: { accountId: 'acct_ana', employeeId: 'emp_ana' } });
    expect(meOf()).toBe('emp_lee');
    // The company has not said whose sign-in it is: the person signed in.
    connect(null);
    useStore.setState({ employees: [...s().employees, lee, ana], session: { accountId: 'acct_ana', employeeId: 'emp_ana' } });
    expect(meOf()).toBe('emp_ana');
    useStore.setState({ session: null });
    expect(meOf()).toBeNull();
  });

  it('keeps a unit the company took out of the fleet while the person signed in has it checked out, so they can end its use', () => {
    // Lee's sign-in, with Ana signed in, an account left from before one person per phone: she checked a unit out here,
    // and so did Lee, the person the sign-in is for.
    leesPhone();
    const [first] = s().equipment;
    const hers: Equipment = { ...first, id: 'eq_anas', unit: 'T-14' };
    const bos: Equipment = { ...first, id: 'eq_bos', unit: 'T-15' };
    const his: Equipment = { ...first, id: 'eq_lees', unit: 'T-16' };
    const useOf = (id: string, unit: Equipment, employeeId: string): OperatingLog => ({ id, equipmentId: unit.id, employeeId, inspectionId: `in_${id}`, startAt: at(5, 30), startMeter: unit.meter });
    const anas = useOf('use_ana', hers, 'emp_ana');
    const lees = useOf('use_lee', his, 'emp_lee');
    useStore.setState({
      session: { accountId: 'acct_ana', employeeId: 'emp_ana' },
      employees: [...s().employees, { id: 'emp_bo', firstName: 'Bo', lastName: 'Lark', role: 'employee', active: true }],
      equipment: [...s().equipment, hers, bos, his],
      // Bo's use came from the company: it is not one to end on this phone.
      opLogs: [...s().opLogs, anas, useOf('use_bo', bos, 'emp_bo'), lees],
      synced: { 'equipment:eq_anas': revOf(hers), 'equipment:eq_bos': revOf(bos), 'equipment:eq_lees': revOf(his) },
    });
    expect(unitsCheckedOut('emp_ana', s().opLogs, s().equipment, s().receiving!.gone)).toEqual([{ log: anas, unit: hers, takenOut: false }]);

    // The office takes the three units out of the fleet, on one page.
    const page = [row('equipment', hers.id, null), row('equipment', bos.id, null), row('equipment', his.id, null)];
    expect(s().applyReceived(ctx(), page, mergePage)).toEqual({ ownShiftChanged: false });
    expect(s().equipment.filter((e) => [hers.id, bos.id, his.id].includes(e.id))).toEqual([]);
    // Ana's and Lee's are kept, so the Clock screen and the checked-out list still offer to end their use. Never Bo's.
    expect(s().receiving!.gone).toEqual({ [hers.id]: hers, [his.id]: his });
    expect(unitsCheckedOut('emp_ana', s().opLogs, s().equipment, s().receiving!.gone)).toEqual([{ log: anas, unit: hers, takenOut: true }]);
    expect(unitsCheckedOut('emp_lee', s().opLogs, s().equipment, s().receiving!.gone)).toEqual([{ log: lees, unit: his, takenOut: true }]);
  });

  it('a page with no rows of the four kinds leaves the roster, fleet, sheets and settings as the same objects', () => {
    leesPhone();
    const before = s();
    const anas = shiftOf('sh_ana', 'emp_ana', at(5));
    // A page of the seven kinds only, and an empty one.
    for (const page of [[row('shift', anas.id, anas)], []]) {
      s().applyReceived(ctx(), page, mergePage);
      for (const part of ['employees', 'equipment', 'areaSheets', 'settings'] as const) expect({ part, same: s()[part] === before[part] }).toEqual({ part, same: true });
    }
    expect(s().shifts).toContainEqual(anas);
    // A page that brings the company's settings writes the four shared fields, as before, and keeps this phone's own.
    const settings = s().settings;
    s().applyReceived(ctx(), [row('settings', 'company', { ...sharedSettings(settings), workweekStartsOn: 3 })], mergePage);
    expect(s().settings).not.toBe(settings);
    expect(s().settings).toEqual({ ...settings, workweekStartsOn: 3 });
  });

  it('merges every row of a page: a page of only the seven kinds is taken in and moves the cursor past its rows', () => {
    leesPhone();
    const anas = shiftOf('sh_ana', 'emp_ana', at(5));
    const page = [row('shift', anas.id, anas), row('shift', 'sh_gone', null)];
    expect(s().applyReceived(ctx(), page, mergePage)).toEqual({ ownShiftChanged: false });
    expect(s().shifts).toContainEqual(anas);
    expect(s().synced['shift:sh_ana']).toBe(page[0].rev);
    expect(s().receiving!.cursor).toBe(page[1].seq);
    // Not an empty page: the phone is not caught up by it.
    expect(s().receiving!.caughtUpAt).toBeNull();
  });

  it('merges a page with the store as it is at that moment, and writes what it changes in one write', () => {
    leesPhone();
    const anas = shiftOf('sh_ana', 'emp_ana', at(5));
    const page = [row('areaSheet', sheet.id, sheet), row('shift', anas.id, anas)];
    const context = ctx();
    // Something done on the phone while the page was on its way.
    const added = { ...s().equipment[0], id: 'eq_added_here' };
    useStore.setState({ equipment: [...s().equipment, added] });
    const writes: (number | undefined)[] = [];
    const stop = useStore.subscribe(() => writes.push(s().receiving?.cursor));
    const answer = s().applyReceived(context, page, mergePage);
    stop();
    expect(answer).toEqual({ ownShiftChanged: false });
    // The records, their synced entries and the cursor, together.
    expect(writes).toEqual([page[1].seq]);
    expect(s().areaSheets.find((a) => a.id === sheet.id)).toEqual(sheet);
    expect(s().shifts).toContainEqual(anas);
    expect(s().equipment.some((e) => e.id === 'eq_added_here')).toBe(true);
    expect(s().synced[`areaSheet:${sheet.id}`]).toBe(page[0].rev);
    expect(s().synced['shift:sh_ana']).toBe(page[1].rev);
  });

  it('marks the phone caught up on an empty page', () => {
    connect();
    s().applyReceived(ctx(), [], mergePage);
    expect(s().receiving!.caughtUpAt).toBe(at(6, 15));
  });

  it('says what the company did not take among the notices, naming people and units as the phone has them', () => {
    leesPhone();
    const unit = s().equipment[0];
    const anas = shiftOf('sh_ana', 'emp_ana', at(5));
    const use: OperatingLog = { id: 'use_ana', equipmentId: unit.id, employeeId: 'emp_ana', inspectionId: 'in_ana', startAt: at(5, 30), startMeter: unit.meter };
    // Both changed here since the company last had them, then taken off by a supervisor.
    useStore.setState({
      shifts: [...s().shifts, { ...anas, clockOut: { at: at(6) } }],
      opLogs: [...s().opLogs, { ...use, endAt: at(6), endMeter: unit.meter + 1 }],
      synced: { 'shift:sh_ana': revOf(anas), 'opLog:use_ana': revOf(use) },
    });
    s().applyReceived(ctx(), [row('shift', anas.id, null), row('opLog', use.id, null)], mergePage);
    expect(s().receiving!.notices.map((n) => n.words)).toEqual([
      `The use of ${unit.unit} on ${fmtDate(at(5, 30))} was taken off by a supervisor. Your change to it was not sent.`,
      `Ana Diaz’s shift on ${fmtDate(at(5))} was taken off by a supervisor. Your change to it was not sent.`,
    ]);
  });

  it('a person or unit the phone does not have is named in plain words', () => {
    // Lee's crew phone. Avery is on none of its lists, and unit eq_gone is neither in its fleet nor kept in gone.
    leesPhone();
    expect(s().employees.some((e) => e.id === 'emp_avery') || s().equipment.some((e) => e.id === 'eq_gone') || 'eq_gone' in s().receiving!.gone).toBe(false);
    const averys = shiftOf('sh_avery', 'emp_avery', at(5));
    const use: OperatingLog = { id: 'use_gone', equipmentId: 'eq_gone', employeeId: 'emp_lee', inspectionId: 'in_gone', startAt: at(5, 30), startMeter: 100 };
    const leave: LeaveEntry = { id: 'lv_avery', employeeId: 'emp_avery', day: at(0), type: 'pto', hours: 800, enteredBy: 'emp_ana', at: at(5) };
    const assignedToLee: Mrf = {
      id: 'mrf_1042',
      number: 1042,
      requestedBy: 'emp_ana',
      createdAt: at(4),
      equipmentId: s().equipment[0].id,
      description: 'Left mirror cracked.',
      priority: 'routine',
      items: [],
      taggedOut: false,
      status: 'open',
      assignedTo: 'emp_lee',
      history: [
        { at: at(4), by: 'emp_ana', status: 'open' },
        { at: at(4, 5), by: 'emp_ana', status: 'open', assignedTo: 'emp_lee' },
      ],
    };
    const leesStart: Mrf = { ...assignedToLee, status: 'in_progress', history: [...assignedToLee.history, { at: at(5), by: 'emp_lee', status: 'in_progress', note: 'Ordered a mirror' }] };
    const doneByAvery: Mrf = {
      ...assignedToLee,
      status: 'completed',
      completedAt: at(5, 30),
      completedBy: 'emp_avery',
      remarks: 'Mirror replaced',
      history: [...assignedToLee.history, { at: at(5, 30), by: 'emp_avery', status: 'completed', note: 'Mirror replaced' }],
    };
    useStore.setState({
      // Changed here since the company last had them: Avery's shift closed, the use ended, the request started.
      shifts: [...s().shifts, { ...averys, clockOut: { at: at(6) } }],
      opLogs: [...s().opLogs, { ...use, endAt: at(6), endMeter: 104 }],
      mrfs: [...s().mrfs, leesStart],
      // And Avery's paid leave taken off here.
      synced: { 'shift:sh_avery': revOf(averys), 'opLog:use_gone': revOf(use), 'leave:lv_avery': revOf(leave), 'mrf:mrf_1042': revOf(assignedToLee) },
    });
    s().applyReceived(ctx(), [row('shift', averys.id, null), row('opLog', use.id, null), row('leave', leave.id, leave), row('mrf', doneByAvery.id, doneByAvery)], mergePage);
    // Newest first. A record's name that starts a sentence has its capital; inside a sentence the phrase is as it is.
    expect(s().receiving!.notices.map((n) => n.words)).toEqual([
      'Request #1042 was completed by another person first. Your start of work was not taken: “Ordered a mirror”.',
      `Taking off another person’s paid leave on ${fmtDate(at(0))} was not sent: only a supervisor’s company sign-in can take it off. It is back.`,
      `The use of a unit no longer in the fleet on ${fmtDate(at(5, 30))} was taken off by a supervisor. Your change to it was not sent.`,
      `Another person’s shift on ${fmtDate(at(5))} was taken off by a supervisor. Your change to it was not sent.`,
    ]);
    // Nobody unknown and no unit is named any other way.
    expect(s().receiving!.notices.filter((n) => /Unknown|this unit/.test(n.words))).toEqual([]);
  });

  it('in a browser fills the merge’s context with web, and its words say this browser', () => {
    const { Platform } = require('react-native') as typeof import('react-native');
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    try {
      // A sheet Lee changed while the sign-in was a supervisor's; the sign-in is crew now.
      leesPhone();
      useStore.setState({ areaSheets: [...s().areaSheets, { ...sheet, title: 'Test bench north' }], synced: { [`areaSheet:${sheet.id}`]: revOf(sheet) } });
      let web: boolean | undefined;
      s().applyReceived(ctx(), [row('areaSheet', sheet.id, sheet)], (state, rows, context) => {
        web = context.web;
        return mergePage(state, rows, context);
      });
      expect(web).toBe(true);
      expect(s().receiving!.notices.map((n) => n.words)).toEqual([
        'Your change to the Test bench north sheet was not sent: this browser’s company sign-in is no longer a supervisor’s. This browser shows the company’s version.',
      ]);
    } finally {
      os.restore();
    }
  });

  it('never writes accounts, payRates, session, lunchReminders or demoLocation, whatever a page holds', () => {
    leesPhone();
    const account: Account = { id: 'acct_lee', employeeId: 'emp_lee', email: '', provider: 'company', createdAt: at(6) };
    useStore.setState({
      accounts: [account],
      session: { accountId: account.id, employeeId: 'emp_lee' },
      payRates: { emp_lee: 3150 },
      settings: { ...s().settings, lunchReminders: false, demoLocation: 'at_mine' },
    });
    const own = () => {
      const { accounts, payRates, session, settings } = s();
      return { accounts, payRates, session, lunchReminders: settings.lunchReminders, demoLocation: settings.demoLocation };
    };
    const mine = own();

    // A page that holds them: the settings with this phone's own fields in them, an hourly rate on a person and deep in a
    // shift, and records of kinds the app does not send.
    let n = 0;
    const odd = (kind: string, data: object): ReceivedRow => ({ kind: kind as ReceivedRow['kind'], id: `x${(n += 1)}`, rev: 'r1', seq: 900 + n, deleted: false, data });
    const page = [
      row('settings', 'company', { ...sharedSettings(s().settings), lunchReminders: true, demoLocation: 'gps' }),
      row('employee', 'emp_lee', { ...lee, payRates: { emp_lee: 9999 } }),
      row('shift', 'sh_rate', { ...shiftOf('sh_rate', 'emp_lee', at(5)), clockIn: { at: at(5), hourlyRate: 9999 } }),
      odd('accounts', { id: 'acct_planted', employeeId: 'emp_ana', email: '', provider: 'company', createdAt: at(6) }),
      odd('session', { accountId: 'acct_planted', employeeId: 'emp_ana' }),
      odd('payRates', { emp_ana: 1 }),
    ];
    expect(s().applyReceived(ctx(), page, mergePage)).toEqual({ ownShiftChanged: false });
    expect(own()).toEqual(mine);
    expect(s().accounts).toBe(mine.accounts);
    expect(s().payRates).toBe(mine.payRates);

    // Whatever the merge it is given hands back: of the settings only the four shared fields are written.
    const sly = ((state, rows, context) =>
      ({
        ...mergePage(state, rows, context),
        accounts: [{ ...account, id: 'acct_planted' }],
        payRates: { emp_lee: 1 },
        session: { accountId: 'acct_planted', employeeId: 'emp_ana' },
        settings: { ...state.settings, workweekStartsOn: 3, lunchReminders: true, demoLocation: 'gps' },
      }) as Merged) as MergePage;
    expect(s().applyReceived(ctx(), [], sly)).toEqual({ ownShiftChanged: false });
    expect(own()).toEqual(mine);
    expect(s().accounts).toBe(mine.accounts);
    expect(s().settings.workweekStartsOn).toBe(3);
  });
});

describe('trimKept', () => {
  // Nov 13, 6:15 AM. A crew phone keeps other people's closed records from the start of Nov 6.
  const longAgo = at(5) - 24 * DAY;
  const anaOld = shiftOf('sh_ana_old', 'emp_ana', longAgo, longAgo + 8 * HOUR);
  const anaRecent = shiftOf('sh_ana_recent', 'emp_ana', at(5) - DAY, at(5) - DAY + 8 * HOUR);
  const anaOpen = shiftOf('sh_ana_open', 'emp_ana', longAgo);
  const anaChanged = shiftOf('sh_ana_changed', 'emp_ana', longAgo, longAgo + 9 * HOUR);
  const leeOld = shiftOf('sh_lee_old', 'emp_lee', longAgo, longAgo + 8 * HOUR);
  const anaLeave: LeaveEntry = { id: 'lv_ana_old', employeeId: 'emp_ana', day: longAgo, type: 'pto', hours: 800, enteredBy: 'emp_ana', at: longAgo };
  const anaChecklist: Inspection = {
    id: 'in_ana_old',
    equipmentId: 'eq_trim',
    employeeId: 'emp_ana',
    templateId: 'operator_equipment_checklist',
    templateVersion: 1,
    startedAt: longAgo - 600_000,
    submittedAt: longAgo,
    meter: 1200,
    answers: [{ itemId: 'tires', answer: 'ok' }],
    result: 'pass',
  };
  const GOES = ['shift:sh_ana_old', 'leave:lv_ana_old', 'inspection:in_ana_old'];

  /** Lee's crew phone with these records, each as the company has it, but the one changed since. */
  function withRecords() {
    s().resetDemo();
    connect('employee');
    useStore.setState({
      employees: [...s().employees, lee, ana],
      shifts: [...s().shifts, anaOld, anaRecent, anaOpen, { ...anaChanged, clockOut: { at: longAgo + 10 * HOUR } }, leeOld],
      leave: [...s().leave, anaLeave],
      inspections: [...s().inspections, anaChecklist],
      synced: Object.fromEntries([anaOld, anaRecent, anaOpen, anaChanged, leeOld].map((x) => [`shift:${x.id}`, revOf(x)]).concat([
        ['leave:lv_ana_old', revOf(anaLeave)],
        ['inspection:in_ana_old', revOf(anaChecklist)],
      ])),
      receiving: { ...s().receiving!, sent: { 'shift:sh_ana_old': revOf(anaOld) } },
    });
  }
  const keys = () => [...s().shifts.map((x) => `shift:${x.id}`), ...s().leave.map((x) => `leave:${x.id}`), ...s().inspections.map((x) => `inspection:${x.id}`)];

  it('takes off what the window lets go and leaves nothing to send for it', () => {
    withRecords();
    expect(keys()).toEqual(expect.arrayContaining(GOES));
    let trimmed = false;
    expect(writesDuring(() => (trimmed = s().trimKept(ctx(), trimReceived, 8_388_608)))).toBe(1);
    expect(trimmed).toBe(true);
    // Ana's closed records from before the window go; her recent, open and changed ones stay, and Lee's own.
    expect(keys().filter((key) => GOES.includes(key))).toEqual([]);
    expect(keys()).toEqual(expect.arrayContaining(['shift:sh_ana_recent', 'shift:sh_ana_open', 'shift:sh_ana_changed', 'shift:sh_lee_old']));
    // With their synced entries and sent marks, in the same write: nothing is worked out to send for them.
    for (const key of GOES) expect([s().synced[key], s().receiving!.sent[key]]).toEqual([undefined, undefined]);
    expect(changesToSend(s(), s().synced, SAMPLE_CREW_IDS).filter((c) => GOES.includes(c.key))).toEqual([]);
    expect(s().receiving!.keptFrom).toBe(keepFrom(at(6, 15), 'employee'));
  });

  it('notes where the records start every time it runs, also when it takes nothing off and when it knows nobody', () => {
    withRecords();
    s().trimKept(ctx(), trimReceived, 8_388_608);
    const { shifts, synced } = s();
    useStore.setState({ receiving: { ...s().receiving!, keptFrom: null } });
    expect(s().trimKept(ctx(), trimReceived, 8_388_608)).toBe(true);
    expect(s().receiving!.keptFrom).toBe(keepFrom(at(6, 15), 'employee'));
    expect([s().shifts, s().synced]).toEqual([shifts, synced]);
    expect(s().shifts).toBe(shifts);

    // Nobody known on the phone: nothing goes, and where the records start is noted all the same.
    withRecords();
    useStore.setState({ receiving: { ...s().receiving!, name: null } });
    const before = keys();
    expect(s().trimKept(ctx(), trimReceived, 8_388_608)).toBe(true);
    expect(keys()).toEqual(before);
    expect(s().receiving!.keptFrom).toBe(keepFrom(at(6, 15), 'employee'));
  });

  it('never notes a start earlier than the one this read noted, until the read starts again from 0', () => {
    withRecords();
    // An earlier trim of this read cut by the budget: the phone's records of other people start at 5 AM today, later than the window.
    const cut = at(5);
    useStore.setState({ receiving: { ...s().receiving!, keptFrom: cut } });
    expect(s().trimKept(ctx(), trimReceived, 8_388_608)).toBe(true);
    // The window's own start is earlier, but what the budget cut is gone and does not come again in this read.
    expect(keepFrom(at(6, 15), 'employee')).toBeLessThan(cut);
    expect(s().receiving!.keptFrom).toBe(cut);
    // Nor while someone else is signed in, when nothing is trimmed.
    useStore.setState({ session: { accountId: 'acct_ana', employeeId: 'emp_ana' } });
    expect(s().trimKept(ctx(), trimReceived, 8_388_608)).toBe(true);
    expect(s().receiving!.keptFrom).toBe(cut);

    // Read again from 0: nothing is noted until the trim that ends the read, which may note an earlier start.
    s().readsChanged(ctx(), RECEIVE_READS);
    expect(s().receiving!.keptFrom).toBeNull();
    expect(s().trimKept(ctx(), trimReceived, 8_388_608)).toBe(true);
    expect(s().receiving!.keptFrom).toBe(keepFrom(at(6, 15), 'employee'));
  });

  it('takes nothing off while someone else is signed in on the phone, and keeps what the person signed in may need', () => {
    // Lee's sign-in, with Ana signed in, an account left from before one person per phone: she may be on the clock here.
    withRecords();
    useStore.setState({ session: { accountId: 'acct_ana', employeeId: 'emp_ana' } });
    const before = keys();
    expect(s().trimKept(ctx(), trimReceived, 8_388_608)).toBe(true);
    expect(keys()).toEqual(before);
    expect(s().receiving!.keptFrom).toBe(keepFrom(at(6, 15), 'employee'));
    // Lee himself signed in: the trim goes by him.
    useStore.setState({ session: { accountId: 'acct_lee', employeeId: 'emp_lee' } });
    s().trimKept(ctx(), trimReceived, 8_388_608);
    expect(keys().filter((key) => GOES.includes(key))).toEqual([]);
  });

  it('never writes accounts, payRates, session, lunchReminders or demoLocation, whatever the trim it is given returns', () => {
    withRecords();
    const account: Account = { id: 'acct_lee', employeeId: 'emp_lee', email: '', provider: 'company', createdAt: at(6) };
    useStore.setState({ accounts: [account], session: { accountId: account.id, employeeId: 'emp_lee' }, payRates: { emp_lee: 3150 } });
    const { accounts, payRates, session, settings, receiving } = s();
    const sly = ((state, context) =>
      ({
        ...trimReceived(state, context),
        accounts: [{ ...account, id: 'acct_planted' }],
        payRates: { emp_lee: 1 },
        session: { accountId: 'acct_planted', employeeId: 'emp_ana' },
        settings: { ...settings, lunchReminders: !settings.lunchReminders, demoLocation: 'in_town' },
        receiving: { ...receiving!, role: 'supervisor' },
      }) as ReturnType<typeof trimReceived>) as typeof trimReceived;
    expect(s().trimKept(ctx(), sly, 8_388_608)).toBe(true);
    expect(s().accounts).toBe(accounts);
    expect(s().payRates).toBe(payRates);
    expect(s().session).toBe(session);
    expect(s().settings).toBe(settings);
    // Of receiving, only the sent marks and where the records start.
    expect(s().receiving).toEqual({ ...receiving!, sent: {}, keptFrom: keepFrom(at(6, 15), 'employee') });
  });

  it('trims nothing for another company, another account or an older epoch', () => {
    withRecords();
    const before = keys();
    const stray = [{ ...ctx(), company: 'c-other' }, { ...ctx(), account: 'u-other' }, { ...ctx(), epoch: ctx().epoch - 1 }];
    expect(writesDuring(() => stray.forEach((c) => expect(s().trimKept(c, trimReceived, 8_388_608)).toBe(false)))).toBe(0);
    expect(keys()).toEqual(before);
    expect(s().receiving!.keptFrom).toBeNull();
  });
});

describe('readsChanged', () => {
  it('starts reading again from 0 under a new epoch', () => {
    connect('employee');
    useStore.setState({ receiving: { ...s().receiving!, epoch: 3, cursor: 80, reads: 1, caughtUpAt: at(6), wholeAt: null, keptFrom: at(5) } });
    s().readsChanged(ctx(), RECEIVE_READS);
    // Where the phone's records start is the read's: from 0 again, nothing is noted until the trim that ends it.
    expect(s().receiving).toMatchObject({ epoch: 4, cursor: 0, reads: RECEIVE_READS, wholeAt: null, caughtUpAt: at(6), keptFrom: null });
    // Back to the four kinds' read, as when the new read is missing: whole no more.
    useStore.setState({ receiving: { ...s().receiving!, cursor: 120, wholeAt: at(6), keptFrom: at(5) } });
    s().readsChanged(ctx(), 1);
    expect(s().receiving).toMatchObject({ epoch: 5, cursor: 0, reads: 1, wholeAt: null, caughtUpAt: at(6), keptFrom: null });
    // For another company, another account or an older epoch, nothing.
    const before = s().receiving;
    for (const c of [{ ...ctx(), company: 'c-other' }, { ...ctx(), account: 'u-other' }, { ...ctx(), epoch: 4 }]) s().readsChanged(c, RECEIVE_READS);
    expect(s().receiving).toBe(before);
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
    expect(s().applyStanding(ctx(), LEE_CREW)).toBe(true);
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

  it('keeps the sign-in’s person and person_from, and reads everything again when either changes', () => {
    connect('employee');
    useStore.setState({ receiving: { ...s().receiving!, epoch: 3, cursor: 80, reads: RECEIVE_READS, caughtUpAt: at(6), wholeAt: at(6) } });
    // The same answer as before: it reads on from where it was.
    s().applyStanding(ctx(), LEE_CREW);
    expect(s().receiving).toMatchObject({ person: null, personFrom: null, epoch: 3, cursor: 80, wholeAt: at(6) });
    // The office links the sign-in to Lee: everything again from 0, under a new epoch, so what Lee may now read comes.
    s().applyStanding(ctx(), { ...LEE_CREW, person: 'emp_lee', personFrom: CLAIMED });
    expect(s().receiving).toMatchObject({ person: 'emp_lee', personFrom: CLAIMED, epoch: 4, cursor: 0, wholeAt: null, reads: RECEIVE_READS, caughtUpAt: at(6) });
    // Show earlier hours: again, so Lee's hours from before the claim come too.
    useStore.setState({ receiving: { ...s().receiving!, cursor: 120, wholeAt: at(6) } });
    s().applyStanding(ctx(), { ...LEE_CREW, person: 'emp_lee', personFrom: null });
    expect(s().receiving).toMatchObject({ person: 'emp_lee', personFrom: null, epoch: 5, cursor: 0, wholeAt: null });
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
    expect(s().applyStanding(ctx(), LEE_CREW)).toBe(true);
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
      () => s().applyStanding(ctx(), LEE_CREW),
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
    expect(s().applyStanding(ctx(), LEE_CREW)).toBe(true);
    expect(s().receiving).toMatchObject({ company: COMPANY, role: 'employee' });
    // An older build counted the company's refusals as sent, so its notes are no proof the company holds Ana's hours: none goes.
    expect(hours()).toEqual(EVERYONES);
    expect(hoursKeys()).toEqual(Object.keys(IN_STEP).sort());
  });

  it('stay, every one, while the phone’s person is not known', () => {
    // The first answer, on a phone with nobody signed in: off the roster, or naming nobody on this phone's roster by its link or its name.
    const nobodyHere = { role: 'employee' as const, name: { firstName: 'Bo', lastName: 'Lark' }, person: 'emp_bo', personFrom: CLAIMED };
    for (const standing of [null, nobodyHere]) {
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

  it('go by the answer’s own person: its link when that is someone on this phone’s roster, else its name', () => {
    // The first answer, on a phone that has not heard whose its sign-in is, with nobody signed in: by the name it gives.
    connect(null);
    withHours();
    expect(s().applyStanding(ctx(), LEE_CREW)).toBe(true);
    expect(hours()).toEqual(LEES_AND_UNSENT);
    const answers: [Standing, typeof LEES_AND_UNSENT][] = [
      // Linked to someone on this phone's roster: the link decides, whatever the name.
      [{ role: 'employee', name: { firstName: 'Ana', lastName: 'Diaz' }, person: 'emp_lee', personFrom: CLAIMED }, LEES_AND_UNSENT],
      // Linked to someone this phone does not have: the name decides.
      [{ role: 'employee', name: { firstName: 'Ana', lastName: 'Diaz' }, person: 'emp_bo', personFrom: CLAIMED }, ANAS_AND_UNSENT],
    ];
    for (const [standing, left] of answers) {
      s().resetDemo();
      connect(null);
      withHours();
      s().applyStanding(ctx(), standing);
      expect(hours()).toEqual(left);
    }
    // Not by what the phone knew before the answer: a sign-in it took for Lee's that the company now says is Ana's goes by Ana.
    s().resetDemo();
    connect('employee');
    withHours();
    s().applyStanding(ctx(), { role: 'employee', name: { firstName: 'Ana', lastName: 'Diaz' }, person: 'emp_ana', personFrom: CLAIMED });
    expect(hours()).toEqual(ANAS_AND_UNSENT);
  });

  it('come off at every answer that is not a supervisor’s: those kept for someone signed in here go at the next answer once they sign out', () => {
    // Lee's sign-in, crew, with Ana signed in (an account left from before one person per phone): Ana's stay beside Lee's.
    for (const standing of [LEE_CREW, null]) {
      s().resetDemo();
      connect('employee');
      withHours();
      useStore.setState({ session: { accountId: 'acc_ana', employeeId: 'emp_ana' } });
      s().applyStanding(ctx(), standing);
      expect(hours()).toEqual(EVERYONES);
      // Ana signs out: the next answer, the same as the last, lets Ana's that are in step go.
      useStore.setState({ session: null });
      s().applyStanding(ctx(), standing);
      expect(hours()).toEqual(LEES_AND_UNSENT);
      expect(hoursKeys()).toEqual(['denied:dn_lee', 'leave:lv_lee', 'shift:sh_lee', 'shift:sh_lee_open']);
    }
  });

  it('take nothing more at the next crew answer, the lists the same objects, so a standing read starts no send', () => {
    connect('employee');
    withHours();
    s().applyStanding(ctx(), LEE_CREW);
    expect(hours()).toEqual(LEES_AND_UNSENT);
    // A crew read brings no other person's hours.
    const before = s();
    s().applyStanding(ctx(), LEE_CREW);
    expect(hours()).toEqual(LEES_AND_UNSENT);
    for (const part of ['shifts', 'denied', 'leave', 'synced', 'employees'] as const) expect(s()[part]).toBe(before[part]);
  });

  it('stay at a supervisor’s answer, the lists the same objects', () => {
    connect('supervisor');
    withHours();
    const before = s();
    s().applyStanding(ctx(), { ...LEE_CREW, role: 'supervisor' });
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

  it('come off at the next sign-in’s answer that it is off the roster, going by the person signed in, not by the link of a sign-in deleted here', () => {
    // Lee's sign-in, linked to Lee, with Ana signed in (an account left from before one person per phone): everyone's stay.
    connect('employee');
    withHours();
    useStore.setState({ session: { accountId: 'acc_ana', employeeId: 'emp_ana' } });
    s().applyStanding(ctx(), { ...LEE_CREW, person: 'emp_lee', personFrom: CLAIMED });
    expect(hours()).toEqual(EVERYONES);
    // Lee's sign-in is deleted: the phone forgets who that sign-in was, and lets go of the company.
    s().signInDeleted();
    s().disconnectCompany();
    expect(hours()).toEqual(EVERYONES);
    // Another sign-in joins the same company here, and the company's first answer is that it is not on its roster.
    expect(s().connectCompany({ id: COMPANY, name: 'Test Pit A', role: 'employee' }, { id: 'u-bo', email: 'bo@example.test' })).toEqual({ ok: true });
    const r = s().ensureReceiving()!;
    expect(s().applyStanding({ company: COMPANY, account: 'u-bo', epoch: r.epoch }, null)).toBe(true);
    // Of the phone's own people only Ana is known now, signed in: Lee's that are in step go, as anyone else's would.
    expect(hours()).toEqual(ANAS_AND_UNSENT);
    expect(hoursKeys()).toEqual(['denied:dn_ana', 'leave:lv_ana', 'shift:sh_ana']);
  });

  it('go by the link the phone keeps, not by the name, at an answer that its sign-in is off the roster', () => {
    // A supervisor's sign-in written as Ana's and linked to Lee, with nobody signed in: a supervisor's answer takes nothing off.
    connect('supervisor');
    withHours();
    s().applyStanding(ctx(), { role: 'supervisor', name: { firstName: 'Ana', lastName: 'Diaz' }, person: 'emp_lee', personFrom: CLAIMED });
    expect(hours()).toEqual(EVERYONES);
    // Taken off the roster: the answer names nobody, so the sign-in as the phone last knew it decides, by its link.
    s().applyStanding(ctx(), null);
    expect(s().receiving).toMatchObject({ role: 'none', name: { firstName: 'Ana', lastName: 'Diaz' }, person: 'emp_lee' });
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
  it('reads again from just below the first row it passed over, under a new epoch, and keeps each row on the list', () => {
    connect('employee');
    // Two rows passed over, at 52 and 31 on the company's list; the phone has read up to 80.
    const passed = { ...s().receiving!, cursor: 80, epoch: 3, unreadable: ['areaSheet:x', 'shift:y'], unreadableSeq: { 'areaSheet:x': 52, 'shift:y': 31 } };
    useStore.setState({ receiving: passed });
    s().readUnreadableAgain();
    expect(s().receiving).toEqual({ ...passed, epoch: 4, cursor: 30 });
    // The read is already there: nothing moves.
    s().readUnreadableAgain();
    expect(s().receiving).toEqual({ ...passed, epoch: 4, cursor: 30 });
    // A row whose place on the list is not known (0, or none) is read again from the start.
    const unknowns: Record<string, number>[] = [{ 'areaSheet:x': 52, 'shift:y': 0 }, { 'areaSheet:x': 52 }];
    for (const unknown of unknowns) {
      useStore.setState({ receiving: { ...passed, unreadableSeq: unknown } });
      s().readUnreadableAgain();
      expect(s().receiving).toEqual({ ...passed, unreadableSeq: unknown, epoch: 4, cursor: 0 });
      s().readUnreadableAgain();
      expect(s().receiving).toEqual({ ...passed, unreadableSeq: unknown, epoch: 4, cursor: 0 });
    }
    // With no places kept at all, from the start: never a failed read of the records.
    const { unreadableSeq: _places, ...noPlaces } = passed;
    useStore.setState({ receiving: noPlaces as typeof passed });
    expect(() => s().readUnreadableAgain()).not.toThrow();
    expect(s().receiving).toEqual({ ...noPlaces, epoch: 4, cursor: 0 });
    // With nothing passed over, nothing moves.
    const none = { ...passed, unreadable: [], unreadableSeq: {} };
    useStore.setState({ receiving: none });
    s().readUnreadableAgain();
    expect(s().receiving).toEqual(none);
  });

  it('reads what it passed over again with no window: wholeAt, and the rest of receiving, stay', () => {
    // A supervisor's phone that read every kind to the end, and passed one row over.
    connect('supervisor');
    const whole = {
      ...s().receiving!,
      reads: RECEIVE_READS,
      epoch: 3,
      cursor: 80,
      caughtUpAt: at(6),
      wholeAt: at(5),
      keptFrom: at(0) - 70 * DAY,
      unreadable: ['inspection:in-x'],
      unreadableSeq: { 'inspection:in-x': 61 },
    };
    useStore.setState({ receiving: whole });
    s().readUnreadableAgain();
    // Still whole, so the round reads on from there with no window: the row passed over comes again, with every change
    // after it, closes among them. The account stays open, and where the records start stays.
    expect(s().receiving).toEqual({ ...whole, epoch: 4, cursor: 60 });
  });

  it('on a phone that has read every kind whole, reads on under a new epoch where its read is already below the first row it passed over', () => {
    connect('supervisor');
    // The last read, from 0, ended at 50, below the row passed over earlier at 61: nothing after 50 came to this sign-in.
    const whole = {
      ...s().receiving!,
      reads: RECEIVE_READS,
      epoch: 3,
      cursor: 50,
      caughtUpAt: at(6),
      wholeAt: at(5),
      unreadable: ['inspection:in-x'],
      unreadableSeq: { 'inspection:in-x': 61 },
      unreadableIn: { 'inspection:in-x': 3 },
    };
    useStore.setState({ receiving: whole });
    s().readUnreadableAgain();
    // The read goes on from where it is, which brings the row's place again, with no window: under a new epoch, so the
    // end of that read tells whether this sign-in still receives the row (src/domain/merge.ts).
    expect(s().receiving).toEqual({ ...whole, epoch: 4 });
  });

  it('leaves the time screens and the safety log as they were on a phone that has read every kind', () => {
    connect('supervisor');
    // Sunday, September 6: where the phone's records of other people start.
    const keptFrom = new Date(2026, 8, 6).getTime();
    useStore.setState({
      receiving: { ...s().receiving!, reads: RECEIVE_READS, cursor: 80, caughtUpAt: at(6), wholeAt: at(5), keptFrom, unreadable: ['inspection:in-x'], unreadableSeq: { 'inspection:in-x': 61 } },
    });
    // A span inside the window, whose time files are made, and one before it. The checklist passed over keeps the safety
    // log's files back for either: the phone does not hold the crew's checklists whole.
    const said = () => [at(0), keptFrom - 30 * DAY].flatMap((start) => [windowWords(s(), start, false), safetyWindowWords(s(), start, false)]);
    const before = said();
    const notRead = 'Some of the crew’s records could not be read on this phone. Update the app; until then, the office dashboard has them all.';
    expect(before).toEqual([null, notRead, 'This phone holds the crew’s time from Sun, Sep 6. Older hours are on the office dashboard.', notRead]);
    s().readUnreadableAgain();
    expect(said()).toEqual(before);
    // The start did read again: from just below the row passed over.
    expect(s().receiving!.cursor).toBe(60);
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

  it('lets go of a change to an exam or checklist turned down as another person’s, once a request change naming it is taken', () => {
    connect('employee');
    const held = {
      'exam:ex-1': { rev: 'r1', reason: 'not_yours' as const },
      'inspection:in-1': { rev: 'r2', reason: 'not_yours' as const, seen: true as const },
      'exam:ex-2': { rev: 'r3', reason: 'signed' as const },
      'exam:ex-3': { rev: 'r4', reason: 'not_yours' as const },
      'mrf:m1': { rev: 'r5', reason: 'not_yours' as const },
    };
    useStore.setState({ receiving: { ...s().receiving!, held } });
    // Another company's answer lets go of nothing.
    s().releaseNotYours(['exam:ex-1'], 'c-other');
    expect(s().receiving!.held).toEqual(held);
    // Only as another person's, and only those named: one turned down for another reason stays, and so do the rest.
    s().releaseNotYours(['exam:ex-1', 'inspection:in-1', 'exam:ex-2'], COMPANY);
    expect(s().receiving!.held).toEqual({ 'exam:ex-2': held['exam:ex-2'], 'exam:ex-3': held['exam:ex-3'], 'mrf:m1': held['mrf:m1'] });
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

  it('keepFloor says a refused raise in its own words', () => {
    connect('employee');
    const unit = s().equipment[0];
    const key = `equipment:${unit.id}`;
    /** The unit as this phone sent it, the company's status ready, and the floor the company answered. */
    const refused = (status: Equipment['status'], floor: Equipment['status']) => {
      const sent = { ...unit, status };
      useStore.setState({
        equipment: s().equipment.map((e) => (e.id === unit.id ? sent : e)),
        receiving: { ...s().receiving!, units: { [unit.id]: { status: 'ready', meter: unit.meter } }, sent: { [key]: revOf(sent) } },
      });
      s().keepFloor([{ key, rev: revOf(sent), floor }], COMPANY);
      return { status: s().equipment.find((e) => e.id === unit.id)!.status, words: s().receiving!.notices[0].words };
    };
    // Raised here, with nothing open at the company to back it: the phone shows the company's status, and says so.
    expect(refused('out_of_service', 'ready')).toEqual({
      status: 'ready',
      words: `Unit ${unit.unit} was not marked red tagged at the company: nothing open there backs it. This phone shows the company’s status.`,
    });
    expect(refused('defect', 'ready')).toEqual({
      status: 'ready',
      words: `Unit ${unit.unit} was not marked for a defect at the company: nothing open there backs it. This phone shows the company’s status.`,
    });
    // A red tag where only a defect is backed.
    expect(refused('out_of_service', 'defect')).toEqual({
      status: 'defect',
      words: `Unit ${unit.unit} was not marked red tagged at the company: nothing open there backs it. This phone shows the company’s status.`,
    });
    // Lowered here, and kept at the floor of a request still open: the words of a floor, as before.
    expect(refused('ready', 'defect')).toEqual({
      status: 'defect',
      words: `Unit ${unit.unit} stays marked for a defect: a maintenance request on it is still open with the company.`,
    });
    expect(s().receiving!.sent).toEqual({});
  });

  it('a refused raise is said as one when the phone has changed the unit since', () => {
    connect('employee');
    const unit = s().equipment[0];
    const key = `equipment:${unit.id}`;
    /** The unit sent at `status` and changed here since (`since`), the company's status ready, and the floor it answered. */
    const answered = (status: Equipment['status'], since: Partial<Equipment>, floor: Equipment['status']) => {
      const sent = { ...unit, status };
      useStore.setState({
        equipment: s().equipment.map((e) => (e.id === unit.id ? { ...sent, ...since } : e)),
        receiving: { ...s().receiving!, notices: [], units: { [unit.id]: { status: 'ready', meter: unit.meter } }, sent: { [key]: revOf(sent) } },
      });
      s().keepFloor([{ key, rev: revOf(sent), floor }], COMPANY);
      return { status: s().equipment.find((e) => e.id === unit.id)!.status, words: s().receiving!.notices.map((n) => n.words), sent: s().receiving!.sent };
    };
    const notMarked = (as: string) => `Unit ${unit.unit} was not marked ${as} at the company: nothing open there backs it. This phone shows the company’s status.`;
    // Red tagged and sent, and a reading typed on it since. A floor of ready backs nothing: a raise not taken, named by
    // the status the phone shows before the answer.
    expect(answered('out_of_service', { meter: unit.meter + 5 }, 'ready')).toEqual({ status: 'ready', words: [notMarked('red tagged')], sent: {} });
    expect(answered('defect', { meter: unit.meter + 5 }, 'ready')).toEqual({ status: 'ready', words: [notMarked('for a defect')], sent: {} });
    // Changed to a defect since: the status before the answer names the raise.
    expect(answered('out_of_service', { status: 'defect' }, 'ready')).toEqual({ status: 'ready', words: [notMarked('for a defect')], sent: {} });
    // Back to ready since: nothing to say, the unit shows ready here and at the company.
    expect(answered('out_of_service', { status: 'ready' }, 'ready')).toEqual({ status: 'ready', words: [], sent: {} });
    // Nor is a floor of ready ever said as a request still open, whatever was sent.
    expect(answered('ready', {}, 'ready')).toEqual({ status: 'ready', words: [], sent: {} });
    // A floor worse than ready keeps its words when the phone changed the unit since.
    expect(answered('out_of_service', { meter: unit.meter + 5 }, 'defect')).toEqual({
      status: 'defect',
      words: [`Unit ${unit.unit} stays marked for a defect: a maintenance request on it is still open with the company.`],
      sent: {},
    });
  });

  it('keepFloor in a browser says this browser shows the company’s status', () => {
    const { Platform } = require('react-native') as typeof import('react-native');
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    try {
      connect('employee');
      const unit = s().equipment[0];
      const key = `equipment:${unit.id}`;
      // Red tagged and sent, with nothing open at the company to back it.
      const sent = { ...unit, status: 'out_of_service' as const };
      useStore.setState({
        equipment: s().equipment.map((e) => (e.id === unit.id ? sent : e)),
        receiving: { ...s().receiving!, units: { [unit.id]: { status: 'ready', meter: unit.meter } }, sent: { [key]: revOf(sent) } },
      });
      s().keepFloor([{ key, rev: revOf(sent), floor: 'ready' }], COMPANY);
      expect(s().receiving!.notices[0].words).toBe(`Unit ${unit.unit} was not marked red tagged at the company: nothing open there backs it. This browser shows the company’s status.`);
      expect(s().equipment.find((e) => e.id === unit.id)!.status).toBe('ready');
    } finally {
      os.restore();
    }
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
