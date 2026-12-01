// The window on the supervisor's screens. A supervisor's phone joined to its company holds other people's
// closed records only so far back (receiving.keptFrom), and all of them only once it has read every kind of
// record to the end (receiving.wholeAt). Hours are figured over whole workweeks, so a span whose first workweek
// starts before the window is short of hours: Payroll, the Time log and one person's hours say how far back
// the phone holds the crew's time, and no file is made of such a span, nor of any span before the first full
// read, nor while the phone does not yet know where its records start (a null keptFrom on a joined phone is
// not known yet, never everything), whatever the company's time switch says. The safety log goes by the same
// window in words of its own: the phone holds other people's closed checklists and exams no further back than
// their hours, so of a range it does not hold whole it makes neither the PDF for an MSHA inspector nor its
// Excel file, whether or not the company keeps time. The window speaks only on a phone joined to its company
// now: one that never joined, and one that left its company, say neither sentence and make their files as
// ever, and a joined one that has read nothing of its company's yet is still getting the crew's records. Once
// it has them and they last came more than 15 minutes ago, the four screens say when beside their files, and
// still make them; while it is still getting them, nothing is said of when, however old its last catch-up.
// While MineMuster has stopped for the company, they say so first, the time screens in place
// of "Getting the crew's records…", and the safety log makes both of its files from what the phone holds. The
// exports are stand-ins that count what was asked of them. Everyone and everything here is made up.
import type { Platform as PlatformType } from 'react-native';

import type { AreaExam, Employee } from '../../../domain/types';

jest.mock('../../../components/icons', () => new Proxy({}, { get: (_t, name) => (name === '__esModule' ? true : () => null) }));
jest.mock('../../../services/haptics', () => ({ haptic: new Proxy({}, { get: () => () => undefined }) }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ navigate: jest.fn() }),
  useRoute: () => ({ params: undefined }),
  useIsFocused: () => true,
}));
jest.mock('../../../services/exportReport', () => {
  const made = () => Promise.resolve();
  return { exportReport: jest.fn(made), exportPdf: jest.fn(made), exportCsv: jest.fn(made), PDF_MIME: 'application/pdf' };
});
// The sync status comes with the round, which hands the reminders over (services/reminders.ts): the phone's notifications are a stand-in, as wherever those load.
jest.mock('../../../services/notifications', () => ({ cancelLocal: async () => undefined, scheduleLocal: async () => undefined }));

// A store build: it holds nobody made up and names nobody. Set before anything below is required.
const savedEnv = { ...process.env };
afterAll(() => {
  process.env = savedEnv;
});
for (const key of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_KEY', 'EXPO_PUBLIC_ROSTER', 'EXPO_PUBLIC_ROSTER_OWNER', 'EXPO_PUBLIC_AREA_SHEETS', 'EXPO_PUBLIC_COMPANY']) delete process.env[key];
Object.assign(process.env, { EXPO_PUBLIC_DEMO: '0', EXPO_PUBLIC_SAMPLE_CREW: '0' });

type Fiber = { return: Fiber | null; memoizedProps?: Record<string, unknown> } | null;
type Node = { props: Record<string, unknown>; children: (Node | string)[]; unstable_fiber: unknown };
type Json = { children?: (Json | string)[] | null } | string | null;
type Root = { render(e: unknown): void; unmount(): void; container: { queryAll(p: (n: Node) => boolean): Node[]; toJSON(): Json | Json[] } };
const React: typeof import('react') = require('react');
const { createRoot } = require('test-renderer') as { createRoot: () => Root };
const { Platform } = require('react-native') as { Platform: typeof PlatformType };
const exports = require('../../../services/exportReport') as Record<'exportReport' | 'exportPdf' | 'exportCsv', jest.Mock>;
const { useStore } = require('../../../store/useStore') as typeof import('../../../store/useStore');
const { useSyncStatus } = require('../../../services/sync') as typeof import('../../../services/sync');
const receive = require('../../../domain/receive') as typeof import('../../../domain/receive');
const { SAMPLE_AREA_SHEETS } = require('../../../domain/areaExam') as typeof import('../../../domain/areaExam');
const { PayrollScreen } = require('../PayrollScreen') as { PayrollScreen: React.ComponentType<object> };
const { TimeLogsScreen } = require('../TimeLogsScreen') as { TimeLogsScreen: React.ComponentType<object> };
const { PayrollEmployeeScreen } = require('../PayrollEmployeeScreen') as { PayrollEmployeeScreen: React.ComponentType<object> };
const { SafetyLogScreen } = require('../SafetyLogScreen') as { SafetyLogScreen: React.ComponentType<object> };
const act = (React as unknown as { act: (fn: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOUR = 3_600_000;
/** Half past two on Tuesday, November 10, on the phone's own clock: what the screens take for now. */
const NOW = new Date(2026, 10, 10, 14, 30).getTime();
/** Tuesday. The phone's records of other people start here. */
const SEP_29 = new Date(2026, 8, 29).getTime();
/** Thursday, the first day of October's pay period. Its workweek began on Sunday, September 27. */
const OCT_1 = new Date(2026, 9, 1).getTime();
/** Sunday, the first day of November's pay period and of its own workweek. */
const NOV_1 = new Date(2026, 10, 1).getTime();
/** Monday of last week. With the records starting here, the week that began on Sunday the 1st is not all held. */
const NOV_2 = new Date(2026, 10, 2).getTime();

const HELD_FROM_SEP_29 = 'This phone holds the crew’s time from Tue, Sep 29. Older hours are on the office dashboard.';
const BROWSER_FROM_SEP_29 = 'This browser holds the crew’s time from Tue, Sep 29. Older hours are on the office dashboard.';
const HELD_FROM_NOV_2 = 'This phone holds the crew’s time from Mon, Nov 2. Older hours are on the office dashboard.';
const BROWSER_FROM_NOV_2 = 'This browser holds the crew’s time from Mon, Nov 2. Older hours are on the office dashboard.';
const GETTING = 'Getting the crew’s records. Payroll may be missing hours until they come.';
/** The safety log's own words, of the checklists and exams the same window holds. */
const SAFETY_FROM_SEP_29 = 'This phone holds the crew’s checklists and exams from Tue, Sep 29. Older ones are on the office dashboard.';
const SAFETY_BROWSER_FROM_SEP_29 = 'This browser holds the crew’s checklists and exams from Tue, Sep 29. Older ones are on the office dashboard.';
const SAFETY_GETTING = 'Getting the crew’s records. Checklists and exams may be missing until they come.';

const MIN = 60_000;
/** 2:14 PM today, sixteen minutes before now: the crew's records last came then, and the screens say so. */
const AT_2_14 = new Date(2026, 10, 10, 14, 14).getTime();
const LAST_CAME_2_14 = 'The crew’s records last came at 2:14 PM. Records made on other phones since then are not on this phone yet.';
const LAST_CAME_2_14_BROWSER = 'The crew’s records last came at 2:14 PM. Records made on other phones since then are not in this browser yet.';
/** Yesterday, Monday, November 9, at 2:14 PM: the day is said too. */
const YESTERDAY_2_14 = new Date(2026, 10, 9, 14, 14).getTime();
const LAST_CAME_YESTERDAY = 'The crew’s records last came on Mon, Nov 9 at 2:14 PM. Records made on other phones since then are not on this phone yet.';
/** While MineMuster has stopped for the company: the time screens' words, and the safety log's. */
const STOPPED = 'MineMuster has stopped for Test Pit A, so no more of the crew’s records come to this phone.';
const STOPPED_BROWSER = 'MineMuster has stopped for Test Pit A, so no more of the crew’s records come to this browser.';
const SAFETY_STOPPED = 'MineMuster has stopped for Test Pit A, so no more of the crew’s records come to this phone. These files hold what this phone has.';
const SAFETY_STOPPED_BROWSER = 'MineMuster has stopped for Test Pit A, so no more of the crew’s records come to this browser. These files hold what this browser has.';

let clock: jest.SpyInstance | null = null;
beforeEach(() => {
  clock = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

const person = (id: string, firstName: string, lastName: string, role: Employee['role'] = 'employee'): Employee => ({ id, firstName, lastName, role, active: true });
/** Sam is the supervisor whose phone this is. The others clock in on phones of their own. */
const CREW: Employee[] = [person('emp-sam', 'Sam', 'Ortiz', 'supervisor'), person('emp-bo', 'Bo', 'Lark'), person('emp-ana', 'Ana', 'Diaz')];

/** What the phone knows of how far back it holds the crew's records. */
interface PhoneWindow {
  /** Where its records of other people start; null until a trim has run. */
  keptFrom: number | null;
  /** When it first read every kind of record to the end; null before. */
  wholeAt: number | null;
  /** When a read last reached an empty page: two minutes ago unless given. */
  caughtUpAt?: number | null;
}
/**
 * Sam's phone, Sam signed in, at a company that pays once a month and counts the workweek from Sunday.
 * With a window it is joined to Test Pit A; with none it never joined a company.
 */
function samsPhone(window: PhoneWindow | null, company: { timeClock?: false } = {}) {
  useStore.getState().ensureSeeded();
  const settings = useStore.getState().settings;
  useStore.setState({
    employees: CREW,
    accounts: [{ id: 'acct-sam', employeeId: 'emp-sam', email: '', provider: 'company', createdAt: 1 }],
    session: { accountId: 'acct-sam', employeeId: 'emp-sam' },
    shifts: [],
    leave: [],
    denied: [],
    equipment: [],
    inspections: [],
    opLogs: [],
    exams: [],
    mrfs: [],
    settings: {
      ...settings,
      workweekStartsOn: 0,
      company: { name: 'Test Pit A', state: 'CA', pay: { frequency: 'monthly', payday: { daysAfter: 5 }, ifBankClosed: 'before' }, ...company },
    },
    connectedCompany: window ? { id: 'c-test-a', name: 'Test Pit A', role: 'supervisor', userId: 'u-sam', email: 'sam@example.test' } : null,
    syncedWith: window ? 'c-test-a' : null,
    receiving: window ? { ...receive.freshReceiving('c-test-a', 'supervisor'), reads: receive.RECEIVE_READS, cursor: 40, caughtUpAt: NOW - 2 * MIN, ...window } : null,
  });
}
/** The phone leaves its company. It is joined to none now, and what it knew of receiving is still in the store. */
function leavesItsCompany() {
  useStore.setState({ connectedCompany: null });
  expect(useStore.getState().receiving).not.toBeNull();
}
/** The window moves while a screen is open: a trim, or a read that starts again. */
const windowBecomes = (window: PhoneWindow) =>
  act(async () => {
    useStore.setState({ receiving: { ...useStore.getState().receiving!, ...window } });
  });

const byId = (root: Root, id: string) => root.container.queryAll((n) => n.props.testID === id);
function text(json: Json | Json[]): string {
  if (json == null) return '';
  if (typeof json === 'string') return json;
  if (Array.isArray(json)) return json.map(text).join(' ');
  return (json.children ?? []).map(text).join(' ');
}
const shown = (root: Root) => text(root.container.toJSON());
/** What a tap on a view does: the onPress of the nearest component around it that has one. */
function pressOf(n: Node): () => void {
  let fiber = n.unstable_fiber as Fiber;
  while (fiber && typeof fiber.memoizedProps?.onPress !== 'function') fiber = fiber.return;
  if (!fiber) throw new Error('Nothing to press here.');
  return fiber.memoizedProps!.onPress as () => void;
}
async function tap(root: Root, id: string) {
  const [node] = byId(root, id);
  if (!node) throw new Error(`No ${id} on the screen.`);
  await act(async () => pressOf(node)());
}
/** Tap a choice by the words on it. */
async function tapWords(root: Root, words: string) {
  const [node] = root.container.queryAll((n) => n.children.length === 1 && n.children[0] === words);
  if (!node) throw new Error(`Nothing says ${words}.`);
  await act(async () => pressOf(node)());
}

let root: Root | null = null;
async function open(screen: React.ComponentType<object>, params?: object): Promise<Root> {
  root = createRoot();
  const r = root;
  const props = { navigation: { goBack: jest.fn(), navigate: jest.fn() }, route: { key: 'screen', name: 'screen', params } };
  await act(async () => r.render(React.createElement(screen, props)));
  return r;
}
async function close() {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
}
let os: { restore(): void } | null = null;
afterEach(async () => {
  await close();
  os?.restore();
  os = null;
  for (const fn of [exports.exportReport, exports.exportPdf, exports.exportCsv]) fn.mockClear();
  clock?.mockRestore();
  useSyncStatus.setState({ trouble: null });
});

const filesMade = () => exports.exportReport.mock.calls.length + exports.exportPdf.mock.calls.length + exports.exportCsv.mock.calls.length;
/** MineMuster stops for the company, or starts again: the server refuses its reads, and the round says why (the sync status's trouble). */
const companyStopped = (stopped: boolean) =>
  act(async () => {
    useSyncStatus.setState({ trouble: stopped ? 'closed' : null });
  });
/** Neither sentence is on the screen: not of the crew's time, and not of their checklists and exams. */
function saysNeither(r: Root) {
  expect(shown(r)).not.toContain('holds the crew’s');
  expect(shown(r)).not.toContain('Getting the crew’s records');
}
/** How many times these words are on the screen. */
const timesShown = (r: Root, words: string) => shown(r).split(words).length - 1;
/** Each of these is on the screen once, in this order. */
function saysInOrder(r: Root, ...said: string[]) {
  for (const words of said) expect({ words, times: timesShown(r, words) }).toEqual({ words, times: 1 });
  const at = said.map((words) => shown(r).indexOf(words));
  expect(at).toEqual([...at].sort((a, b) => a - b));
}

it('warns for a period whose first workweek starts before keptFrom, though the period itself does not', async () => {
  // The one rule, by itself. October's period starts two days inside the window, and the workweek it starts in
  // began on Sunday the 27th, two days before it.
  const { beforeWindow } = require('../../../domain/window') as typeof import('../../../domain/window');
  expect(OCT_1).toBeGreaterThan(SEP_29);
  expect(beforeWindow(OCT_1, 0, SEP_29)).toBe(true);
  // A company whose workweek starts on Thursday has that whole week: October 1 starts it.
  expect(beforeWindow(OCT_1, 4, SEP_29)).toBe(false);
  // November 1 is a Sunday: its period starts with its workweek, well inside the window.
  expect(beforeWindow(NOV_1, 0, SEP_29)).toBe(false);
  // A workweek that starts on the very day the records do is held whole.
  expect(beforeWindow(SEP_29, 2, SEP_29)).toBe(false);

  // On Payroll: this month's period is held whole, and nothing is said.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  const r = await open(PayrollScreen);
  expect(shown(r)).toContain('Nov 1 – Nov 30');
  saysNeither(r);

  // October's is not, though October 1 is after the day the records start.
  await tap(r, 'period-prev');
  expect(shown(r)).toContain('Oct 1 – Oct 31');
  expect(shown(r)).toContain(HELD_FROM_SEP_29);

  // By the workweek it is the week that says so: the one from October 4 is all here, the one before it is not.
  await tap(r, 'payroll-view-week');
  for (let week = 0; week < 5; week += 1) await tap(r, 'period-prev');
  expect(shown(r)).toContain('Oct 4 – Oct 10');
  saysNeither(r);
  await tap(r, 'period-prev');
  expect(shown(r)).toContain('Sep 27 – Oct 3');
  expect(shown(r)).toContain(HELD_FROM_SEP_29);
});

it('makes no payroll, time log or safety log file for a span before the window', async () => {
  // Payroll. A period inside the window makes both of its files.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  let r = await open(PayrollScreen);
  await tap(r, 'export-payroll');
  expect(exports.exportReport).toHaveBeenCalledTimes(1);
  await tap(r, 'export-hours-file');
  await tap(r, 'hours-file-period');
  expect(exports.exportCsv).toHaveBeenCalledTimes(1);
  // October's period makes neither: where the buttons were, the screen says why.
  await tap(r, 'period-prev');
  expect(shown(r)).toContain(HELD_FROM_SEP_29);
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  expect(byId(r, 'export-hours-file')).toHaveLength(0);
  expect(byId(r, 'hours-file-period')).toHaveLength(0);
  expect(filesMade()).toBe(2);
  await close();
  exports.exportReport.mockClear();
  exports.exportCsv.mockClear();

  // The Time log's file is the week of the day shown. This week began on Sunday the 8th, and all of it is here.
  samsPhone({ keptFrom: NOV_2, wholeAt: NOW - HOUR });
  r = await open(TimeLogsScreen);
  expect(shown(r)).toContain('Tue, Nov 10');
  saysNeither(r);
  await tap(r, 'export-week');
  expect(exports.exportReport).toHaveBeenCalledTimes(1);
  // Saturday the 7th is after the day the records start, but its week began on Sunday the 1st, a day before they do.
  for (let day = 0; day < 3; day += 1) await tap(r, 'day-prev');
  expect(shown(r)).toContain('Sat, Nov 7');
  expect(shown(r)).toContain(HELD_FROM_NOV_2);
  expect(byId(r, 'export-week')).toHaveLength(0);
  expect(exports.exportReport).toHaveBeenCalledTimes(1);
  await close();
  exports.exportReport.mockClear();

  // The safety log goes by the same window, and says so in its own words. Today is inside it.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  r = await open(SafetyLogScreen);
  saysNeither(r);
  await tap(r, 'export-safety');
  expect(exports.exportReport).toHaveBeenCalledTimes(1);
  // The last 12 months are not.
  await tapWords(r, 'Last 12 months');
  expect(shown(r)).toContain(SAFETY_FROM_SEP_29);
  expect(byId(r, 'export-safety')).toHaveLength(0);
  expect(exports.exportReport).toHaveBeenCalledTimes(1);
});

it('makes no payroll file before the first full read, and says "Getting the crew\'s records. Payroll may be missing hours until they come."', async () => {
  // Joined and caught up on the roster, but the crew's records have not all come yet. No trim has run either.
  samsPhone({ keptFrom: null, wholeAt: null });
  const r = await open(PayrollScreen);
  expect(shown(r)).toContain(GETTING);
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  expect(byId(r, 'export-hours-file')).toHaveLength(0);
  // Not for this month's period, and not for any other.
  await tap(r, 'period-prev');
  expect(shown(r)).toContain(GETTING);
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  expect(filesMade()).toBe(0);

  // A read that starts again (a change of role) says it again, whatever the phone held before.
  await windowBecomes({ keptFrom: SEP_29, wholeAt: null });
  expect(shown(r)).toContain(GETTING);
  expect(shown(r)).not.toContain('holds the crew’s time');
  expect(byId(r, 'export-payroll')).toHaveLength(0);

  // Once everything has been read, this month's files are made.
  await tap(r, 'period-next');
  await windowBecomes({ keptFrom: SEP_29, wholeAt: NOW });
  saysNeither(r);
  await tap(r, 'export-payroll');
  expect(exports.exportReport).toHaveBeenCalledTimes(1);

  // The Time log and the safety log wait for the first full read as well.
  await close();
  exports.exportReport.mockClear();
  samsPhone({ keptFrom: null, wholeAt: null });
  const log = await open(TimeLogsScreen);
  expect(shown(log)).toContain(GETTING);
  expect(byId(log, 'export-week')).toHaveLength(0);
  await close();
  const safety = await open(SafetyLogScreen);
  expect(shown(safety)).toContain(SAFETY_GETTING);
  expect(byId(safety, 'export-safety')).toHaveLength(0);
  expect(filesMade()).toBe(0);
});

it('takes a null keptFrom on a joined phone for not known yet, never for everything', () => {
  // The rule, by itself. The first full read is done, and the trim that says where the phone's records of
  // other people start has not run yet. That read brought their closed hours only from the window on, so the
  // phone cannot say it holds any span whole: not this month's, and not one from years back.
  const { windowWords } = require('../../../domain/window') as typeof import('../../../domain/window');
  samsPhone({ keptFrom: null, wholeAt: NOW - HOUR });
  expect(windowWords(useStore.getState(), NOV_1, false)).toBe(GETTING);
  expect(windowWords(useStore.getState(), new Date(2025, 0, 1).getTime(), false)).toBe(GETTING);
  // The sentence names neither the phone nor the browser, so the web says the same.
  expect(windowWords(useStore.getState(), NOV_1, true)).toBe(GETTING);
  // Once both are known, the window alone decides.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  expect(windowWords(useStore.getState(), NOV_1, false)).toBeNull();
  expect(windowWords(useStore.getState(), OCT_1, false)).toBe(HELD_FROM_SEP_29);

  // A phone never joined to a company has no window at all.
  samsPhone(null);
  expect(windowWords(useStore.getState(), new Date(2025, 0, 1).getTime(), false)).toBeNull();
});

it('says "Getting the crew’s records…" and makes no file while the phone has read everything but does not yet know where its records start', async () => {
  // On the screens: wholeAt is set and keptFrom is still null.
  samsPhone({ keptFrom: null, wholeAt: NOW - HOUR });
  let r = await open(PayrollScreen);
  expect(shown(r)).toContain('Nov 1 – Nov 30');
  expect(shown(r)).toContain(GETTING);
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  expect(byId(r, 'export-hours-file')).toHaveLength(0);
  // A period from months back says the same, and makes no file either.
  for (let period = 0; period < 6; period += 1) await tap(r, 'period-prev');
  expect(shown(r)).toContain('May 1 – May 31');
  expect(shown(r)).toContain(GETTING);
  expect(shown(r)).not.toContain('holds the crew’s time');
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  expect(byId(r, 'export-hours-file')).toHaveLength(0);
  expect(filesMade()).toBe(0);

  // The trim runs, and both are known. May's period is before the window, and the screen now says how far back.
  await windowBecomes({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  expect(shown(r)).toContain(HELD_FROM_SEP_29);
  expect(shown(r)).not.toContain('Getting the crew’s records');
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  // This month's is held whole: neither sentence, and both of its files.
  for (let period = 0; period < 6; period += 1) await tap(r, 'period-next');
  expect(shown(r)).toContain('Nov 1 – Nov 30');
  saysNeither(r);
  await tap(r, 'export-payroll');
  expect(exports.exportReport).toHaveBeenCalledTimes(1);
  await tap(r, 'export-hours-file');
  await tap(r, 'hours-file-period');
  expect(exports.exportCsv).toHaveBeenCalledTimes(1);
  await close();
  exports.exportReport.mockClear();
  exports.exportCsv.mockClear();

  // The Time log, one person's hours and the safety log go by the same rule, the safety log in its own words.
  samsPhone({ keptFrom: null, wholeAt: NOW - HOUR });
  r = await open(TimeLogsScreen);
  expect(shown(r)).toContain(GETTING);
  expect(byId(r, 'export-week')).toHaveLength(0);
  await close();
  r = await open(PayrollEmployeeScreen, { employeeId: 'emp-bo', start: NOV_1, view: 'period' });
  expect(shown(r)).toContain(GETTING);
  await close();
  r = await open(SafetyLogScreen);
  expect(shown(r)).toContain(SAFETY_GETTING);
  expect(byId(r, 'export-safety')).toHaveLength(0);
  expect(filesMade()).toBe(0);
});

it('speaks of this browser on the web', async () => {
  expect(receive.heldFromWords(SEP_29, false)).toBe(HELD_FROM_SEP_29);
  expect(receive.heldFromWords(SEP_29, true)).toBe(BROWSER_FROM_SEP_29);

  os = jest.replaceProperty(Platform, 'OS', 'web');
  const saysBrowser = (r: Root, words = BROWSER_FROM_SEP_29) => {
    expect(shown(r)).toContain(words);
    expect(shown(r)).not.toContain('This phone');
  };
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  let r = await open(PayrollScreen);
  await tap(r, 'period-prev');
  saysBrowser(r);
  await close();

  r = await open(PayrollEmployeeScreen, { employeeId: 'emp-bo', start: OCT_1, view: 'period' });
  saysBrowser(r);
  await close();

  samsPhone({ keptFrom: NOV_2, wholeAt: NOW - HOUR });
  r = await open(TimeLogsScreen);
  for (let day = 0; day < 3; day += 1) await tap(r, 'day-prev');
  saysBrowser(r, BROWSER_FROM_NOV_2);
});

it('a phone never connected says neither', async () => {
  // It has no window: it holds everything it has, however far back, and makes its files as ever.
  samsPhone(null);
  let r = await open(PayrollScreen);
  for (let period = 0; period < 14; period += 1) await tap(r, 'period-prev');
  expect(shown(r)).toContain('Sep 1 – Sep 30');
  saysNeither(r);
  await tap(r, 'export-payroll');
  await tap(r, 'export-hours-file');
  await tap(r, 'hours-file-day');
  expect(exports.exportReport).toHaveBeenCalledTimes(1);
  expect(exports.exportCsv).toHaveBeenCalledTimes(1);
  await close();

  r = await open(PayrollEmployeeScreen, { employeeId: 'emp-bo', start: new Date(2025, 0, 1).getTime(), view: 'period' });
  expect(shown(r)).toContain('Jan 1 – Jan 31');
  saysNeither(r);
  await close();

  r = await open(TimeLogsScreen);
  for (let day = 0; day < 10; day += 1) await tap(r, 'day-prev');
  saysNeither(r);
  await tap(r, 'export-week');
  expect(exports.exportReport).toHaveBeenCalledTimes(2);
  await close();

  r = await open(SafetyLogScreen);
  await tapWords(r, 'Last 12 months');
  saysNeither(r);
  await tap(r, 'export-safety');
  await tap(r, 'export-inspector-pdf');
  expect(exports.exportReport).toHaveBeenCalledTimes(3);
  expect(exports.exportPdf).toHaveBeenCalledTimes(1);
});

it('says it on one person’s hours too', async () => {
  // Opened from Payroll on the span it was showing: October's period, then the workweek that period starts in.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  let r = await open(PayrollEmployeeScreen, { employeeId: 'emp-bo', start: OCT_1, view: 'period' });
  expect(shown(r)).toContain('Oct 1 – Oct 31');
  expect(shown(r)).toContain(HELD_FROM_SEP_29);
  await tap(r, 'employee-view-week');
  expect(shown(r)).toContain(HELD_FROM_SEP_29);
  await tap(r, 'week-next');
  expect(shown(r)).toContain('Oct 4 – Oct 10');
  saysNeither(r);
  await close();

  // November's period is all on the phone.
  r = await open(PayrollEmployeeScreen, { employeeId: 'emp-bo', start: NOV_1, view: 'period' });
  expect(shown(r)).toContain('Nov 1 – Nov 30');
  saysNeither(r);
  // Until the first full read is done, any span may be short.
  await windowBecomes({ keptFrom: null, wholeAt: null });
  expect(shown(r)).toContain(GETTING);
});

/** Neither of the safety log's two files can be asked for: the PDF for an MSHA inspector, and the Excel safety log. */
function offersNeitherFile(r: Root) {
  expect(byId(r, 'export-inspector-pdf')).toHaveLength(0);
  expect(byId(r, 'export-safety')).toHaveLength(0);
}

it('the safety log makes neither file for a range before the window, and says "This phone holds the crew’s checklists and exams from Tue, Sep 29. Older ones are on the office dashboard."', async () => {
  const { safetyWindowWords } = require('../../../domain/window') as typeof import('../../../domain/window');
  const { fmtDate } = require('../../../util/format') as typeof import('../../../util/format');
  // The date in the sentence is the day the phone's records of other people start.
  expect(SAFETY_FROM_SEP_29).toContain(`from ${fmtDate(SEP_29)}.`);

  // The rule, by itself. It is the time screens' one test for before the window: October 1 is after the day
  // the records start, and the workweek it falls in began two days before them.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  expect(safetyWindowWords(useStore.getState(), OCT_1, false)).toBe(SAFETY_FROM_SEP_29);
  expect(safetyWindowWords(useStore.getState(), NOV_1, false)).toBeNull();
  // A company whose workweek starts on Thursday has that whole week: October 1 starts it.
  useStore.setState({ settings: { ...useStore.getState().settings, workweekStartsOn: 4 } });
  expect(safetyWindowWords(useStore.getState(), OCT_1, false)).toBeNull();

  // On the screen. Today is inside the window: nothing is said, and both files can be asked for.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  const r = await open(SafetyLogScreen);
  saysNeither(r);
  expect(byId(r, 'export-inspector-pdf')).not.toHaveLength(0);
  expect(byId(r, 'export-safety')).not.toHaveLength(0);
  // The last 12 months are not. One notice says why, where both buttons were, in the safety log's own words.
  await tapWords(r, 'Last 12 months');
  expect(timesShown(r, SAFETY_FROM_SEP_29)).toBe(1);
  expect(shown(r)).not.toContain('holds the crew’s time');
  offersNeitherFile(r);
  expect(filesMade()).toBe(0);
  // Back on a range it holds whole, the notice goes and the buttons are there again.
  await tapWords(r, 'Last 30 days');
  saysNeither(r);
  expect(byId(r, 'export-inspector-pdf')).not.toHaveLength(0);
  expect(byId(r, 'export-safety')).not.toHaveLength(0);
});

it('the safety log makes neither file before the first full read, and says "Getting the crew’s records. Checklists and exams may be missing until they come."', async () => {
  const { safetyWindowWords } = require('../../../domain/window') as typeof import('../../../domain/window');
  const LONG_AGO = new Date(2025, 0, 1).getTime();

  // Joined, and the crew's records have not all come yet: wholeAt is null. Not for today, and not for any other range.
  samsPhone({ keptFrom: null, wholeAt: null });
  expect(safetyWindowWords(useStore.getState(), NOV_1, false)).toBe(SAFETY_GETTING);
  expect(safetyWindowWords(useStore.getState(), LONG_AGO, false)).toBe(SAFETY_GETTING);
  let r = await open(SafetyLogScreen);
  expect(timesShown(r, SAFETY_GETTING)).toBe(1);
  expect(shown(r)).not.toContain('Payroll may be missing hours');
  offersNeitherFile(r);
  await tapWords(r, 'Last 12 months');
  expect(timesShown(r, SAFETY_GETTING)).toBe(1);
  offersNeitherFile(r);
  // A read that starts again (a change of role) says it again, whatever the phone held before.
  await windowBecomes({ keptFrom: SEP_29, wholeAt: null });
  await tapWords(r, 'Today');
  expect(shown(r)).toContain(SAFETY_GETTING);
  expect(shown(r)).not.toContain('holds the crew’s');
  offersNeitherFile(r);
  expect(filesMade()).toBe(0);
  await close();

  // Again with everything read and the trim not yet run: wholeAt is set and keptFrom is still null. That is
  // not known yet, never everything, so no range is held whole: not today, and not one from years back.
  samsPhone({ keptFrom: null, wholeAt: NOW - HOUR });
  expect(safetyWindowWords(useStore.getState(), NOV_1, false)).toBe(SAFETY_GETTING);
  expect(safetyWindowWords(useStore.getState(), LONG_AGO, false)).toBe(SAFETY_GETTING);
  r = await open(SafetyLogScreen);
  expect(timesShown(r, SAFETY_GETTING)).toBe(1);
  offersNeitherFile(r);
  await tapWords(r, 'Last 12 months');
  expect(shown(r)).toContain(SAFETY_GETTING);
  expect(shown(r)).not.toContain('holds the crew’s');
  offersNeitherFile(r);
  expect(filesMade()).toBe(0);

  // The trim runs, and both are known. The last 12 months are before the window, and today is held whole.
  await windowBecomes({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  expect(shown(r)).toContain(SAFETY_FROM_SEP_29);
  expect(shown(r)).not.toContain('Getting the crew’s records');
  offersNeitherFile(r);
  await tapWords(r, 'Today');
  saysNeither(r);
  await tap(r, 'export-inspector-pdf');
  await tap(r, 'export-safety');
  expect(exports.exportPdf).toHaveBeenCalledTimes(1);
  expect(exports.exportReport).toHaveBeenCalledTimes(1);
});

it('the safety log holds its files back where the company keeps no time too', async () => {
  const { safetyWindowWords } = require('../../../domain/window') as typeof import('../../../domain/window');
  // A company that runs the safety forms alone. Its crew's checklists and exams come to the phone for the same
  // window, so the rule does not look at the time switch.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR }, { timeClock: false });
  expect(safetyWindowWords(useStore.getState(), OCT_1, false)).toBe(SAFETY_FROM_SEP_29);
  expect(safetyWindowWords(useStore.getState(), NOV_1, false)).toBeNull();

  // Today is inside the window: both files, as ever.
  const r = await open(SafetyLogScreen);
  saysNeither(r);
  await tap(r, 'export-inspector-pdf');
  await tap(r, 'export-safety');
  expect(exports.exportPdf).toHaveBeenCalledTimes(1);
  expect(exports.exportReport).toHaveBeenCalledTimes(1);
  // The last 12 months are not: neither.
  await tapWords(r, 'Last 12 months');
  expect(timesShown(r, SAFETY_FROM_SEP_29)).toBe(1);
  offersNeitherFile(r);
  // Nor before the first full read, for any range.
  await windowBecomes({ keptFrom: null, wholeAt: null });
  expect(safetyWindowWords(useStore.getState(), NOV_1, false)).toBe(SAFETY_GETTING);
  expect(shown(r)).toContain(SAFETY_GETTING);
  offersNeitherFile(r);
  await tapWords(r, 'Today');
  expect(shown(r)).toContain(SAFETY_GETTING);
  offersNeitherFile(r);
  // Nor while the phone does not yet know where its records start.
  await windowBecomes({ keptFrom: null, wholeAt: NOW - HOUR });
  expect(shown(r)).toContain(SAFETY_GETTING);
  offersNeitherFile(r);
  expect(filesMade()).toBe(2);
});

it('inside the window the safety log makes both files and says nothing', async () => {
  const { safetyWindowWords } = require('../../../domain/window') as typeof import('../../../domain/window');
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  expect(safetyWindowWords(useStore.getState(), NOV_1, false)).toBeNull();
  expect(safetyWindowWords(useStore.getState(), NOV_1, true)).toBeNull();
  // Saturday, October 3. Counted from Sunday, its workweek began two days before the records do. Counted from
  // Tuesday, it began on the very day they do, and is held whole.
  const OCT_3 = new Date(2026, 9, 3).getTime();
  expect(safetyWindowWords(useStore.getState(), OCT_3, false)).toBe(SAFETY_FROM_SEP_29);
  useStore.setState({ settings: { ...useStore.getState().settings, workweekStartsOn: 2 } });
  expect(safetyWindowWords(useStore.getState(), OCT_3, false)).toBeNull();

  // Today, the last 7 days and the last 30: each starts in a workweek the phone holds whole.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  const r = await open(SafetyLogScreen);
  let files = 0;
  for (const range of ['Today', 'Last 7 days', 'Last 30 days']) {
    await tapWords(r, range);
    saysNeither(r);
    await tap(r, 'export-inspector-pdf');
    await tap(r, 'export-safety');
    files += 1;
    expect(exports.exportPdf).toHaveBeenCalledTimes(files);
    expect(exports.exportReport).toHaveBeenCalledTimes(files);
  }
  expect(exports.exportCsv).not.toHaveBeenCalled();
});

it('the safety log speaks of this browser on the web', async () => {
  const { safetyWindowWords } = require('../../../domain/window') as typeof import('../../../domain/window');
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  expect(safetyWindowWords(useStore.getState(), OCT_1, false)).toBe(SAFETY_FROM_SEP_29);
  expect(safetyWindowWords(useStore.getState(), OCT_1, true)).toBe(SAFETY_BROWSER_FROM_SEP_29);

  os = jest.replaceProperty(Platform, 'OS', 'web');
  const r = await open(SafetyLogScreen);
  await tapWords(r, 'Last 12 months');
  expect(timesShown(r, SAFETY_BROWSER_FROM_SEP_29)).toBe(1);
  expect(shown(r)).not.toContain('This phone');
  offersNeitherFile(r);
  // Until the records have come, the sentence names neither the phone nor the browser, so the web says the same.
  await windowBecomes({ keptFrom: null, wholeAt: null });
  expect(safetyWindowWords(useStore.getState(), OCT_1, true)).toBe(SAFETY_GETTING);
  expect(shown(r)).toContain(SAFETY_GETTING);
  expect(shown(r)).not.toContain('This phone');
  offersNeitherFile(r);
  expect(filesMade()).toBe(0);
});

it('a phone that never joined a company, and one that left its company, say neither sentence and make their files', async () => {
  const { windowWords, safetyWindowWords } = require('../../../domain/window') as typeof import('../../../domain/window');
  const LONG_AGO = new Date(2025, 0, 1).getTime();
  const saidOf = (spanStart: number) => [windowWords(useStore.getState(), spanStart, false), safetyWindowWords(useStore.getState(), spanStart, false)];

  // The rule, by itself. Joined and still reading, both sentences are said of any span.
  samsPhone({ keptFrom: null, wholeAt: null });
  expect(saidOf(NOV_1)).toEqual([GETTING, SAFETY_GETTING]);
  // The phone leaves its company. What it knew of receiving speaks for nothing now.
  leavesItsCompany();
  expect(saidOf(NOV_1)).toEqual([null, null]);
  expect(saidOf(LONG_AGO)).toEqual([null, null]);
  // Nor does it once it knew where its records started.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  expect(saidOf(OCT_1)).toEqual([HELD_FROM_SEP_29, SAFETY_FROM_SEP_29]);
  leavesItsCompany();
  expect(saidOf(OCT_1)).toEqual([null, null]);
  // What is left from one company does not speak for another the phone is joined to now: of that one it has read
  // nothing yet.
  useStore.setState({ connectedCompany: { id: 'c-test-b', name: 'Test Pit B', role: 'supervisor', userId: 'u-sam', email: 'sam@example.test' } });
  expect(saidOf(OCT_1)).toEqual([GETTING, SAFETY_GETTING]);
  // A phone that never joined a company has no window at all.
  samsPhone(null);
  expect(saidOf(LONG_AGO)).toEqual([null, null]);

  // On the screens. Each phone holds everything it has, and makes its files as ever: Payroll for October's
  // period, the Time log for a week ten days back, and both of the safety log's for the last 12 months. One
  // person's hours from long ago say nothing either.
  const phones: [string, () => void][] = [
    ['never joined', () => samsPhone(null)],
    [
      'left its company',
      () => {
        samsPhone({ keptFrom: SEP_29, wholeAt: null });
        leavesItsCompany();
      },
    ],
  ];
  for (const [, setUp] of phones) {
    setUp();
    let r = await open(PayrollScreen);
    await tap(r, 'period-prev');
    expect(shown(r)).toContain('Oct 1 – Oct 31');
    saysNeither(r);
    await tap(r, 'export-payroll');
    await tap(r, 'export-hours-file');
    await tap(r, 'hours-file-period');
    expect(exports.exportReport).toHaveBeenCalledTimes(1);
    expect(exports.exportCsv).toHaveBeenCalledTimes(1);
    await close();

    r = await open(PayrollEmployeeScreen, { employeeId: 'emp-bo', start: LONG_AGO, view: 'period' });
    expect(shown(r)).toContain('Jan 1 – Jan 31');
    saysNeither(r);
    await close();

    r = await open(TimeLogsScreen);
    for (let day = 0; day < 10; day += 1) await tap(r, 'day-prev');
    saysNeither(r);
    await tap(r, 'export-week');
    expect(exports.exportReport).toHaveBeenCalledTimes(2);
    await close();

    r = await open(SafetyLogScreen);
    await tapWords(r, 'Last 12 months');
    saysNeither(r);
    await tap(r, 'export-inspector-pdf');
    await tap(r, 'export-safety');
    expect(exports.exportPdf).toHaveBeenCalledTimes(1);
    expect(exports.exportReport).toHaveBeenCalledTimes(3);
    await close();
    for (const fn of [exports.exportReport, exports.exportPdf, exports.exportCsv]) fn.mockClear();
  }
});

it('a phone joined to its company with no receiving of that company says it is getting the crew’s records, and makes no file', async () => {
  const { windowWords, safetyWindowWords } = require('../../../domain/window') as typeof import('../../../domain/window');
  const LONG_AGO = new Date(2025, 0, 1).getTime();
  const saidOf = (spanStart: number, web = false) => [windowWords(useStore.getState(), spanStart, web), safetyWindowWords(useStore.getState(), spanStart, web)];
  const TEST_PIT_B = { id: 'c-test-b', name: 'Test Pit B', role: 'supervisor' as const, userId: 'u-sam', email: 'sam@example.test' };
  // Two ways a joined phone has nothing of its company's: it keeps nothing about receiving at all, or what it
  // keeps is about another company. Either way it has read none of the crew's records yet.
  const joinedWithNone: [string, () => void][] = [
    ['keeps nothing about receiving', () => useStore.setState({ receiving: null })],
    ['keeps another company’s', () => useStore.setState({ connectedCompany: TEST_PIT_B })],
  ];

  for (const [, setUp] of joinedWithNone) {
    // The rule, by itself: both sentences of any span, this month's or one from years back, in a browser too.
    samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
    setUp();
    expect(useStore.getState().connectedCompany).not.toBeNull();
    expect(saidOf(NOV_1)).toEqual([GETTING, SAFETY_GETTING]);
    expect(saidOf(LONG_AGO)).toEqual([GETTING, SAFETY_GETTING]);
    expect(saidOf(NOV_1, true)).toEqual([GETTING, SAFETY_GETTING]);

    // On the screens: Payroll and the Time log say it, and so does the safety log in its own words. No file.
    let r = await open(PayrollScreen);
    expect(shown(r)).toContain(GETTING);
    expect(byId(r, 'export-payroll')).toHaveLength(0);
    expect(byId(r, 'export-hours-file')).toHaveLength(0);
    await close();
    r = await open(TimeLogsScreen);
    expect(shown(r)).toContain(GETTING);
    expect(byId(r, 'export-week')).toHaveLength(0);
    await close();
    r = await open(SafetyLogScreen);
    expect(timesShown(r, SAFETY_GETTING)).toBe(1);
    expect(shown(r)).not.toContain('Payroll may be missing hours');
    offersNeitherFile(r);
    await close();
  }
  expect(filesMade()).toBe(0);

  // Once it reads its company's records whole and knows where they start, the window alone decides again.
  samsPhone({ keptFrom: null, wholeAt: null });
  useStore.setState({ receiving: null });
  await act(async () => {
    useStore.getState().ensureReceiving();
  });
  expect(useStore.getState().receiving).toMatchObject({ company: 'c-test-a', keptFrom: null, wholeAt: null });
  expect(saidOf(NOV_1)).toEqual([GETTING, SAFETY_GETTING]);
  await windowBecomes({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  expect(saidOf(NOV_1)).toEqual([null, null]);
  expect(saidOf(OCT_1)).toEqual([HELD_FROM_SEP_29, SAFETY_FROM_SEP_29]);
  // The phone leaves its company: it says nothing, as one that never joined.
  leavesItsCompany();
  expect(saidOf(OCT_1)).toEqual([null, null]);
  useStore.setState({ receiving: null });
  expect(saidOf(OCT_1)).toEqual([null, null]);
});

it('the time screens hold their files back whatever the time switch says', async () => {
  const { windowWords } = require('../../../domain/window') as typeof import('../../../domain/window');
  // The rule, by itself, at a company that keeps no time in the app. The switch was only ever looked at to
  // keep the safety log clear of the hours' sentence, and the safety log has a rule of its own now.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR }, { timeClock: false });
  expect(windowWords(useStore.getState(), OCT_1, false)).toBe(HELD_FROM_SEP_29);
  expect(windowWords(useStore.getState(), OCT_1, true)).toBe(BROWSER_FROM_SEP_29);
  expect(windowWords(useStore.getState(), NOV_1, false)).toBeNull();
  samsPhone({ keptFrom: null, wholeAt: null }, { timeClock: false });
  expect(windowWords(useStore.getState(), NOV_1, false)).toBe(GETTING);
  samsPhone({ keptFrom: null, wholeAt: NOW - HOUR }, { timeClock: false });
  expect(windowWords(useStore.getState(), NOV_1, false)).toBe(GETTING);

  // On Payroll there. This month's period is held whole, and its files are made.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR }, { timeClock: false });
  const r = await open(PayrollScreen);
  expect(shown(r)).toContain('Nov 1 – Nov 30');
  saysNeither(r);
  await tap(r, 'export-payroll');
  expect(exports.exportReport).toHaveBeenCalledTimes(1);
  // October's is before the window: the screen says so where the buttons were, and makes neither file.
  await tap(r, 'period-prev');
  expect(shown(r)).toContain('Oct 1 – Oct 31');
  expect(shown(r)).toContain(HELD_FROM_SEP_29);
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  expect(byId(r, 'export-hours-file')).toHaveLength(0);
  expect(byId(r, 'hours-file-period')).toHaveLength(0);
  // And none before the first full read.
  await tap(r, 'period-next');
  await windowBecomes({ keptFrom: SEP_29, wholeAt: null });
  expect(shown(r)).toContain(GETTING);
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  expect(byId(r, 'export-hours-file')).toHaveLength(0);
  expect(filesMade()).toBe(1);
});

it('the safety log does not point to an Excel file it is not making', async () => {
  // One more exam today than the list shows at once, all clear, on one of the repository's made-up work areas.
  const sheet = SAMPLE_AREA_SHEETS[0];
  const exams = Array.from(
    { length: 121 },
    (_, n): AreaExam => ({ id: `exam-${n}`, sheetId: sheet.id, area: sheet.title, employeeId: 'emp-bo', shift: 'day', startedAt: NOW - HOUR - n * 1000, submittedAt: NOW - HOUR - n * 1000 + 500, rows: [], conditions: [] }),
  );
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  useStore.setState({ exams });
  const r = await open(SafetyLogScreen);
  await tap(r, 'safety-tab-exams');
  // Under the list the screen says where the rest are.
  expect(shown(r)).toContain('Showing the latest');
  expect(shown(r)).toContain('The Excel export has all of them.');
  // Not while that file is held back.
  await tapWords(r, 'Last 12 months');
  expect(byId(r, 'export-safety')).toHaveLength(0);
  expect(shown(r)).toContain('Showing the latest');
  expect(shown(r)).not.toContain('Excel export');
});

it('makes no file from a tap that lands as the window moves', async () => {
  // The buttons as the screen drew them while the phone held the span whole.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  let r = await open(PayrollScreen);
  const excel = pressOf(byId(r, 'export-payroll')[0]);
  await tap(r, 'export-hours-file');
  const hoursFile = pressOf(byId(r, 'hours-file-period')[0]);
  // A trim moves the window past the start of the period, and the taps land on what was drawn before it.
  await windowBecomes({ keptFrom: NOW, wholeAt: NOW - HOUR });
  await act(async () => excel());
  await act(async () => hoursFile());
  expect(filesMade()).toBe(0);
  expect(shown(r)).toContain('This phone holds the crew’s time from Tue, Nov 10. Older hours are on the office dashboard.');
  await close();

  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  r = await open(TimeLogsScreen);
  const week = pressOf(byId(r, 'export-week')[0]);
  await windowBecomes({ keptFrom: SEP_29, wholeAt: null });
  await act(async () => week());
  expect(filesMade()).toBe(0);
  await close();

  // The safety log's two buttons each ask again, of the checklists and exams the file would be made from.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  r = await open(SafetyLogScreen);
  const pdf = pressOf(byId(r, 'export-inspector-pdf')[0]);
  const safety = pressOf(byId(r, 'export-safety')[0]);
  await windowBecomes({ keptFrom: NOW, wholeAt: NOW - HOUR });
  await act(async () => pdf());
  await act(async () => safety());
  expect(filesMade()).toBe(0);
  expect(shown(r)).toContain('This phone holds the crew’s checklists and exams from Tue, Nov 10. Older ones are on the office dashboard.');
  await close();

  // And before a read that starts again has finished.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  r = await open(SafetyLogScreen);
  const pdfAgain = pressOf(byId(r, 'export-inspector-pdf')[0]);
  const safetyAgain = pressOf(byId(r, 'export-safety')[0]);
  await windowBecomes({ keptFrom: SEP_29, wholeAt: null });
  await act(async () => pdfAgain());
  await act(async () => safetyAgain());
  expect(filesMade()).toBe(0);
  expect(shown(r)).toContain(SAFETY_GETTING);
});

/** What the time screens and the safety log say while a record of their own kinds could not be read here. */
const NOT_READ = 'Some of the crew’s records could not be read on this phone. Update the app; until then, the office dashboard has them all.';
const NOT_READ_BROWSER = 'Some of the crew’s records could not be read in this browser. Reload the page; until then, the office dashboard has them all.';
/** The phone passed these rows over (receiving.unreadable): this version of the app could not read them. */
const passedOver = (...unreadable: string[]) => useStore.setState({ receiving: { ...useStore.getState().receiving!, unreadable } });

it('says some of the crew’s records could not be read while a row of their kinds is passed over, and the other kinds say nothing', () => {
  const { windowWords, safetyWindowWords } = require('../../../domain/window') as typeof import('../../../domain/window');
  /** What each says of a span from `start`: the time screens', and the safety log's. */
  const said = (start: number, web = false) => ({ time: windowWords(useStore.getState(), start, web), safety: safetyWindowWords(useStore.getState(), start, web) });
  // Sam's phone has read every kind, and holds the crew's records from Tuesday, September 29.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  expect(said(NOV_1)).toEqual({ time: null, safety: null });

  // A turned-down punch or paid leave: the crew's time. Inside the window and before it, ahead of how far back the
  // phone holds the crew's time. The safety log goes on as before.
  for (const key of ['denied:dn-x', 'leave:lv-x']) {
    passedOver(key);
    expect({ key, ...said(NOV_1) }).toEqual({ key, time: NOT_READ, safety: null });
    expect({ key, ...said(OCT_1) }).toEqual({ key, time: NOT_READ, safety: SAFETY_FROM_SEP_29 });
    expect({ key, ...said(NOV_1, true) }).toEqual({ key, time: NOT_READ_BROWSER, safety: null });
  }
  // A shift: the crew's time, and the safety log's too, whose Excel file has a Time On Site sheet made from shifts.
  passedOver('shift:sh-x');
  expect(said(NOV_1)).toEqual({ time: NOT_READ, safety: NOT_READ });
  expect(said(OCT_1)).toEqual({ time: NOT_READ, safety: NOT_READ });
  expect(said(NOV_1, true)).toEqual({ time: NOT_READ_BROWSER, safety: NOT_READ_BROWSER });
  // A checklist, a use of a unit, an exam or a request: the safety log's. The time screens go on as before.
  for (const key of ['inspection:in-x', 'opLog:op-x', 'exam:ex-x', 'mrf:mr-x']) {
    passedOver(key);
    expect({ key, ...said(NOV_1) }).toEqual({ key, time: null, safety: NOT_READ });
    expect({ key, ...said(OCT_1) }).toEqual({ key, time: HELD_FROM_SEP_29, safety: NOT_READ });
    expect({ key, ...said(NOV_1, true) }).toEqual({ key, time: null, safety: NOT_READ_BROWSER });
  }
  // A row of the four kinds every phone works from is neither's.
  passedOver('settings:company', 'employee:emp-x', 'equipment:eq-x', 'areaSheet:as-x');
  expect(said(NOV_1)).toEqual({ time: null, safety: null });
  expect(said(OCT_1)).toEqual({ time: HELD_FROM_SEP_29, safety: SAFETY_FROM_SEP_29 });
  // One of each: both say it.
  passedOver('exam:ex-x', 'areaSheet:as-x', 'leave:lv-x');
  expect(said(NOV_1)).toEqual({ time: NOT_READ, safety: NOT_READ });

  // While the crew's records are still coming, that is said first.
  useStore.setState({ receiving: { ...useStore.getState().receiving!, wholeAt: null } });
  expect(said(NOV_1)).toEqual({ time: GETTING, safety: SAFETY_GETTING });
  // A phone that left its company says neither, whatever it passed over.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  passedOver('exam:ex-x', 'leave:lv-x');
  leavesItsCompany();
  expect(said(NOV_1)).toEqual({ time: null, safety: null });
});

it('makes no file of the crew’s time, or of their checklists and exams, while a record of those kinds could not be read', async () => {
  // Paid leave passed over: Payroll and the Time log say so where their buttons were, and the safety log makes its files.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  passedOver('leave:lv-x');
  let r = await open(PayrollScreen);
  expect(shown(r)).toContain(NOT_READ);
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  expect(byId(r, 'export-hours-file')).toHaveLength(0);
  await close();
  r = await open(TimeLogsScreen);
  expect(shown(r)).toContain(NOT_READ);
  expect(byId(r, 'export-week')).toHaveLength(0);
  await close();
  r = await open(SafetyLogScreen);
  expect(shown(r)).not.toContain(NOT_READ);
  await tap(r, 'export-inspector-pdf');
  await tap(r, 'export-safety');
  expect(filesMade()).toBe(2);
  await close();

  // An exam passed over: the safety log makes neither of its files, and Payroll makes its.
  for (const fn of [exports.exportReport, exports.exportPdf, exports.exportCsv]) fn.mockClear();
  passedOver('exam:ex-x');
  r = await open(SafetyLogScreen);
  expect(shown(r)).toContain(NOT_READ);
  expect(byId(r, 'export-inspector-pdf')).toHaveLength(0);
  expect(byId(r, 'export-safety')).toHaveLength(0);
  await close();
  r = await open(PayrollScreen);
  expect(shown(r)).not.toContain(NOT_READ);
  await tap(r, 'export-payroll');
  expect(filesMade()).toBe(1);
});

it('a shift it could not read holds the safety log’s files back too: its Excel file has a Time On Site sheet made from shifts', async () => {
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  passedOver('shift:sh-x');
  let r = await open(SafetyLogScreen);
  expect(timesShown(r, NOT_READ)).toBe(1);
  offersNeitherFile(r);
  await close();
  // The time screens hold theirs, as before.
  r = await open(PayrollScreen);
  expect(timesShown(r, NOT_READ)).toBe(1);
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  expect(byId(r, 'export-hours-file')).toHaveLength(0);
  expect(filesMade()).toBe(0);
});

it('says when the crew’s records last came once that was more than 15 minutes ago: the rule, given now', () => {
  const { lastCameWords, windowWords, STALE_AFTER_MS } = require('../../../domain/window') as typeof import('../../../domain/window');
  const said = (now: number, web = false) => lastCameWords(useStore.getState(), now, web);
  // Rounds run every five minutes while the app is open, so 15 minutes is several of them missed.
  expect(STALE_AFTER_MS).toBe(15 * MIN);
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR, caughtUpAt: AT_2_14 });
  // Fifteen minutes after the last catch-up, to the millisecond, nothing is said; any later, it is.
  expect(said(AT_2_14 + 15 * MIN)).toBeNull();
  expect(said(AT_2_14 + 15 * MIN + 1)).toBe(LAST_CAME_2_14);
  expect(said(NOW)).toBe(LAST_CAME_2_14);
  expect(said(NOW, true)).toBe(LAST_CAME_2_14_BROWSER);
  // Read after midnight, the day is said too.
  expect(said(new Date(2026, 10, 11, 0, 5).getTime())).toBe(
    'The crew’s records last came on Tue, Nov 10 at 2:14 PM. Records made on other phones since then are not on this phone yet.',
  );
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR, caughtUpAt: YESTERDAY_2_14 });
  expect(said(NOW)).toBe(LAST_CAME_YESTERDAY);
  // A catch-up that the phone's clock puts after now is not old.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR, caughtUpAt: NOW + MIN });
  expect(said(NOW)).toBeNull();
  // Before anything has come, the window's own words, that the phone is getting the crew's records, stand alone.
  samsPhone({ keptFrom: null, wholeAt: null, caughtUpAt: null });
  expect(said(NOW)).toBeNull();
  expect(windowWords(useStore.getState(), NOV_1, false)).toBe(GETTING);
  // So they do while the phone is still getting them, by the window's own test, however old its last catch-up. A catch-up
  // is the last empty page of any read: yesterday's, before the first read of every kind ended, was of the roster, fleet
  // and sheets alone (a phone updated to this build keeps it), and none of the crew's records had come.
  samsPhone({ keptFrom: null, wholeAt: null, caughtUpAt: YESTERDAY_2_14 });
  expect(said(NOW)).toBeNull();
  expect(said(NOW, true)).toBeNull();
  expect(windowWords(useStore.getState(), NOV_1, false)).toBe(GETTING);
  // The read of every kind starts again from the beginning, and where the records start is kept: getting them again.
  samsPhone({ keptFrom: SEP_29, wholeAt: null, caughtUpAt: YESTERDAY_2_14 });
  expect(said(NOW)).toBeNull();
  expect(windowWords(useStore.getState(), NOV_1, false)).toBe(GETTING);
  // Read whole, but no trim has said where the records start yet.
  samsPhone({ keptFrom: null, wholeAt: NOW - HOUR, caughtUpAt: YESTERDAY_2_14 });
  expect(said(NOW)).toBeNull();
  expect(windowWords(useStore.getState(), NOV_1, false)).toBe(GETTING);
  // A phone that left its company, one joined to a company it has read nothing of, and one never joined say nothing.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR, caughtUpAt: AT_2_14 });
  leavesItsCompany();
  expect(said(NOW)).toBeNull();
  useStore.setState({ connectedCompany: { id: 'c-test-b', name: 'Test Pit B', role: 'supervisor', userId: 'u-sam', email: 'sam@example.test' } });
  expect(said(NOW)).toBeNull();
  samsPhone(null);
  expect(said(NOW)).toBeNull();
});

it('says beside the files when the crew’s records last came over 15 minutes ago, and still makes them', async () => {
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR, caughtUpAt: AT_2_14 });
  // Payroll: the warning, and both of its files.
  let r = await open(PayrollScreen);
  expect(timesShown(r, LAST_CAME_2_14)).toBe(1);
  await tap(r, 'export-payroll');
  await tap(r, 'export-hours-file');
  await tap(r, 'hours-file-period');
  expect(exports.exportReport).toHaveBeenCalledTimes(1);
  expect(exports.exportCsv).toHaveBeenCalledTimes(1);
  // October's period is before the window: after the warning the window says so, and holds its files.
  await tap(r, 'period-prev');
  saysInOrder(r, LAST_CAME_2_14, HELD_FROM_SEP_29);
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  expect(byId(r, 'export-hours-file')).toHaveLength(0);
  await close();

  // One person's hours.
  r = await open(PayrollEmployeeScreen, { employeeId: 'emp-bo', start: NOV_1, view: 'period' });
  expect(timesShown(r, LAST_CAME_2_14)).toBe(1);
  await close();

  // The Time log: the warning, and the week's file.
  r = await open(TimeLogsScreen);
  expect(timesShown(r, LAST_CAME_2_14)).toBe(1);
  await tap(r, 'export-week');
  expect(exports.exportReport).toHaveBeenCalledTimes(2);
  await close();

  // The safety log: the warning, and both of its files.
  r = await open(SafetyLogScreen);
  expect(timesShown(r, LAST_CAME_2_14)).toBe(1);
  await tap(r, 'export-inspector-pdf');
  await tap(r, 'export-safety');
  expect(exports.exportPdf).toHaveBeenCalledTimes(1);
  expect(exports.exportReport).toHaveBeenCalledTimes(3);
  // The last 12 months are before the window: after the warning, the safety log's own words, and neither file.
  await tapWords(r, 'Last 12 months');
  saysInOrder(r, LAST_CAME_2_14, SAFETY_FROM_SEP_29);
  offersNeitherFile(r);
  // A round catches up: the warning goes.
  await tapWords(r, 'Today');
  await windowBecomes({ keptFrom: SEP_29, wholeAt: NOW - HOUR, caughtUpAt: NOW - MIN });
  expect(shown(r)).not.toContain('The crew’s records last came');
  expect(byId(r, 'export-safety')).not.toHaveLength(0);
});

it('gives the day once the crew’s records last came before today, and speaks of this browser on the web', async () => {
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR, caughtUpAt: YESTERDAY_2_14 });
  let r = await open(PayrollScreen);
  expect(timesShown(r, LAST_CAME_YESTERDAY)).toBe(1);
  await close();
  r = await open(SafetyLogScreen);
  expect(timesShown(r, LAST_CAME_YESTERDAY)).toBe(1);
  await close();

  os = jest.replaceProperty(Platform, 'OS', 'web');
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR, caughtUpAt: AT_2_14 });
  r = await open(PayrollScreen);
  expect(timesShown(r, LAST_CAME_2_14_BROWSER)).toBe(1);
  expect(shown(r)).not.toContain(LAST_CAME_2_14);
  await close();
  r = await open(PayrollEmployeeScreen, { employeeId: 'emp-bo', start: NOV_1, view: 'period' });
  expect(timesShown(r, LAST_CAME_2_14_BROWSER)).toBe(1);
  await close();
  r = await open(TimeLogsScreen);
  expect(timesShown(r, LAST_CAME_2_14_BROWSER)).toBe(1);
  await close();
  r = await open(SafetyLogScreen);
  expect(timesShown(r, LAST_CAME_2_14_BROWSER)).toBe(1);
  expect(shown(r)).not.toContain(LAST_CAME_2_14);
});

it('says nothing more before anything of the crew’s has come: "Getting the crew’s records…" stands alone', async () => {
  samsPhone({ keptFrom: null, wholeAt: null, caughtUpAt: null });
  let r = await open(PayrollScreen);
  expect(timesShown(r, GETTING)).toBe(1);
  expect(shown(r)).not.toContain('The crew’s records last came');
  await close();
  r = await open(SafetyLogScreen);
  expect(timesShown(r, SAFETY_GETTING)).toBe(1);
  expect(shown(r)).not.toContain('The crew’s records last came');
});

it('says nothing more while the crew’s records are still coming, though the last catch-up was an hour ago: "Getting the crew’s records…" stands alone', async () => {
  // A phone updated to this build, or one whose first read of every kind has not ended: its last catch-up, an hour ago, was
  // of the roster, fleet and sheets alone, and none of the crew's time, checklists or exams has come.
  const { besideTimeFiles, besideSafetyFiles } = require('../../../domain/window') as typeof import('../../../domain/window');
  samsPhone({ keptFrom: null, wholeAt: null, caughtUpAt: NOW - HOUR });
  expect(besideTimeFiles(useStore.getState(), NOV_1, NOW, false, false)).toEqual({ said: [GETTING], held: true });
  expect(besideSafetyFiles(useStore.getState(), NOV_1, NOW, false, false)).toEqual({ said: [SAFETY_GETTING], held: true });
  /** These words, once, and nothing else beside the files: not when the crew's records last came, and not the window's. */
  const saysOnly = (r: Root, words: string) => {
    expect(timesShown(r, words)).toBe(1);
    expect(shown(r)).not.toContain('The crew’s records last came');
    expect(shown(r)).not.toContain('holds the crew’s');
    expect(shown(r)).not.toContain('MineMuster has stopped');
  };
  let r = await open(PayrollScreen);
  saysOnly(r, GETTING);
  await close();
  r = await open(PayrollEmployeeScreen, { employeeId: 'emp-bo', start: NOV_1, view: 'period' });
  saysOnly(r, GETTING);
  await close();
  r = await open(TimeLogsScreen);
  saysOnly(r, GETTING);
  await close();
  r = await open(SafetyLogScreen);
  saysOnly(r, SAFETY_GETTING);
  offersNeitherFile(r);
  // The read of every kind ends, and the trim says where the records start: now they have come, and when is said.
  await windowBecomes({ keptFrom: SEP_29, wholeAt: NOW - HOUR, caughtUpAt: NOW - HOUR });
  expect(shown(r)).not.toContain(SAFETY_GETTING);
  expect(timesShown(r, 'The crew’s records last came at 1:30 PM. Records made on other phones since then are not on this phone yet.')).toBe(1);
  expect(byId(r, 'export-safety')).not.toHaveLength(0);
});

it('while MineMuster has stopped for the company: what each says beside its files, in order, and which files it makes', () => {
  const { besideTimeFiles, besideSafetyFiles } = require('../../../domain/window') as typeof import('../../../domain/window');
  const time = (start: number, stopped: boolean, web = false) => besideTimeFiles(useStore.getState(), start, NOW, web, stopped);
  const safety = (start: number, stopped: boolean, web = false) => besideSafetyFiles(useStore.getState(), start, NOW, web, stopped);
  // Read whole before it stopped, and last caught up yesterday.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR, caughtUpAt: YESTERDAY_2_14 });
  expect(time(NOV_1, false)).toEqual({ said: [LAST_CAME_YESTERDAY], held: false });
  expect(time(NOV_1, true)).toEqual({ said: [STOPPED, LAST_CAME_YESTERDAY], held: false });
  expect(time(OCT_1, true)).toEqual({ said: [STOPPED, LAST_CAME_YESTERDAY, HELD_FROM_SEP_29], held: true });
  expect(safety(NOV_1, false)).toEqual({ said: [LAST_CAME_YESTERDAY], held: false });
  expect(safety(NOV_1, true)).toEqual({ said: [SAFETY_STOPPED, LAST_CAME_YESTERDAY], held: false });
  // Before the window the safety log makes its files all the same, from what the phone holds.
  expect(safety(OCT_1, false)).toEqual({ said: [LAST_CAME_YESTERDAY, SAFETY_FROM_SEP_29], held: true });
  expect(safety(OCT_1, true)).toEqual({ said: [SAFETY_STOPPED, LAST_CAME_YESTERDAY, SAFETY_FROM_SEP_29], held: false });
  // In a browser, a browser's words.
  expect(time(NOV_1, true, true).said[0]).toBe(STOPPED_BROWSER);
  expect(safety(NOV_1, true, true).said[0]).toBe(SAFETY_STOPPED_BROWSER);

  // Not read whole before it stopped: the stop is said in place of "Getting the crew's records…", since no more come.
  samsPhone({ keptFrom: null, wholeAt: null });
  expect(time(NOV_1, false)).toEqual({ said: [GETTING], held: true });
  expect(time(NOV_1, true)).toEqual({ said: [STOPPED], held: true });
  expect(safety(NOV_1, false)).toEqual({ said: [SAFETY_GETTING], held: true });
  expect(safety(NOV_1, true)).toEqual({ said: [SAFETY_STOPPED], held: false });
  // Last caught up yesterday, on the roster, fleet and sheets alone: none of the crew's records had come, so when is not said.
  samsPhone({ keptFrom: null, wholeAt: null, caughtUpAt: YESTERDAY_2_14 });
  expect(time(NOV_1, false)).toEqual({ said: [GETTING], held: true });
  expect(time(NOV_1, true)).toEqual({ said: [STOPPED], held: true });
  expect(safety(NOV_1, false)).toEqual({ said: [SAFETY_GETTING], held: true });
  expect(safety(NOV_1, true)).toEqual({ said: [SAFETY_STOPPED], held: false });

  // A record of their kinds it could not read is said after the stop. The time screens hold their files; the safety log makes its.
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  passedOver('shift:sh-x');
  expect(time(NOV_1, true)).toEqual({ said: [STOPPED, NOT_READ], held: true });
  expect(safety(NOV_1, true)).toEqual({ said: [SAFETY_STOPPED, NOT_READ], held: false });

  // A phone that left its company says nothing of it, and makes its files as ever.
  leavesItsCompany();
  expect(time(OCT_1, true)).toEqual({ said: [], held: false });
  expect(safety(OCT_1, true)).toEqual({ said: [], held: false });
});

it('the safety log makes both files from what the phone holds while MineMuster has stopped for the company, and says so first', async () => {
  samsPhone({ keptFrom: SEP_29, wholeAt: NOW - HOUR, caughtUpAt: YESTERDAY_2_14 });
  await companyStopped(true);
  const r = await open(SafetyLogScreen);
  // Today: the stop, then when the crew's records last came, and both files.
  saysInOrder(r, SAFETY_STOPPED, LAST_CAME_YESTERDAY);
  await tap(r, 'export-inspector-pdf');
  await tap(r, 'export-safety');
  // The last 12 months are before the window: both files all the same, with the window's own words last.
  await tapWords(r, 'Last 12 months');
  saysInOrder(r, SAFETY_STOPPED, LAST_CAME_YESTERDAY, SAFETY_FROM_SEP_29);
  await tap(r, 'export-inspector-pdf');
  await tap(r, 'export-safety');
  // Not read whole before it stopped: no "Getting the crew's records…", since no more come, and both files. Nor when the
  // crew's records last came: yesterday's catch-up was of the roster, fleet and sheets alone, and none of theirs had come.
  await windowBecomes({ keptFrom: null, wholeAt: null });
  expect(shown(r)).not.toContain(SAFETY_GETTING);
  expect(shown(r)).not.toContain('The crew’s records last came');
  saysInOrder(r, SAFETY_STOPPED);
  const pdf = pressOf(byId(r, 'export-inspector-pdf')[0]);
  const excel = pressOf(byId(r, 'export-safety')[0]);
  await act(async () => pdf());
  await act(async () => excel());
  expect(exports.exportPdf).toHaveBeenCalledTimes(3);
  expect(exports.exportReport).toHaveBeenCalledTimes(3);
  // MineMuster starts again before the crew's records have all come: the window holds both files back once more,
  // and a tap that lands as it starts makes none.
  await companyStopped(false);
  await act(async () => pdf());
  await act(async () => excel());
  expect(filesMade()).toBe(6);
  expect(shown(r)).not.toContain(SAFETY_STOPPED);
  expect(timesShown(r, SAFETY_GETTING)).toBe(1);
  expect(shown(r)).not.toContain('The crew’s records last came');
  offersNeitherFile(r);
});

it('Payroll, one person’s hours and the Time log say MineMuster has stopped in place of "Getting the crew’s records…", and make or hold their files as the window says', async () => {
  // Not read whole before it stopped.
  samsPhone({ keptFrom: null, wholeAt: null });
  await companyStopped(true);
  let r = await open(PayrollScreen);
  expect(timesShown(r, STOPPED)).toBe(1);
  expect(shown(r)).not.toContain('Getting the crew’s records');
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  expect(byId(r, 'export-hours-file')).toHaveLength(0);
  // Read whole, and last caught up yesterday: this month's files are made, with the stop said first.
  await windowBecomes({ keptFrom: SEP_29, wholeAt: NOW - HOUR, caughtUpAt: YESTERDAY_2_14 });
  saysInOrder(r, STOPPED, LAST_CAME_YESTERDAY);
  await tap(r, 'export-payroll');
  expect(exports.exportReport).toHaveBeenCalledTimes(1);
  // October's period is before the window: the stop, then the warning, then the window's own words, and no file.
  await tap(r, 'period-prev');
  saysInOrder(r, STOPPED, LAST_CAME_YESTERDAY, HELD_FROM_SEP_29);
  expect(byId(r, 'export-payroll')).toHaveLength(0);
  await close();

  // One person's hours, not read whole before it stopped.
  samsPhone({ keptFrom: null, wholeAt: null });
  r = await open(PayrollEmployeeScreen, { employeeId: 'emp-bo', start: NOV_1, view: 'period' });
  expect(timesShown(r, STOPPED)).toBe(1);
  expect(shown(r)).not.toContain('Getting the crew’s records');
  await close();

  // The Time log: no file until the window holds the week whole.
  r = await open(TimeLogsScreen);
  expect(timesShown(r, STOPPED)).toBe(1);
  expect(shown(r)).not.toContain('Getting the crew’s records');
  expect(byId(r, 'export-week')).toHaveLength(0);
  await windowBecomes({ keptFrom: SEP_29, wholeAt: NOW - HOUR });
  expect(timesShown(r, STOPPED)).toBe(1);
  await tap(r, 'export-week');
  expect(exports.exportReport).toHaveBeenCalledTimes(2);
  // MineMuster starts again: the stop is no longer said.
  await companyStopped(false);
  expect(shown(r)).not.toContain('MineMuster has stopped');
});

it('a phone that left its company says nothing of MineMuster stopping, and makes every file as ever', async () => {
  samsPhone({ keptFrom: SEP_29, wholeAt: null });
  leavesItsCompany();
  await companyStopped(true);
  let r = await open(PayrollScreen);
  expect(shown(r)).not.toContain('MineMuster has stopped');
  await tap(r, 'export-payroll');
  await close();
  r = await open(SafetyLogScreen);
  await tapWords(r, 'Last 12 months');
  expect(shown(r)).not.toContain('MineMuster has stopped');
  await tap(r, 'export-inspector-pdf');
  await tap(r, 'export-safety');
  expect(filesMade()).toBe(3);
});

it('says MineMuster has stopped in a browser’s words on the web', async () => {
  os = jest.replaceProperty(Platform, 'OS', 'web');
  samsPhone({ keptFrom: null, wholeAt: null });
  await companyStopped(true);
  let r = await open(PayrollScreen);
  expect(timesShown(r, STOPPED_BROWSER)).toBe(1);
  expect(shown(r)).not.toContain(STOPPED);
  await close();
  r = await open(PayrollEmployeeScreen, { employeeId: 'emp-bo', start: NOV_1, view: 'period' });
  expect(timesShown(r, STOPPED_BROWSER)).toBe(1);
  await close();
  r = await open(TimeLogsScreen);
  expect(timesShown(r, STOPPED_BROWSER)).toBe(1);
  await close();
  r = await open(SafetyLogScreen);
  expect(timesShown(r, SAFETY_STOPPED_BROWSER)).toBe(1);
  expect(shown(r)).not.toContain('this phone');
  await tap(r, 'export-inspector-pdf');
  await tap(r, 'export-safety');
  expect(filesMade()).toBe(2);
});
