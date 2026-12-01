// A phone holds records made on other phones, and lets go of other people's older ones. So a detail screen
// can be open on a record the phone no longer holds: it then says where the record is, in a phone's words or
// a browser's, instead of drawing nothing. A supervisor also sees other people's records now, so two screens
// go by the store's own rules. Shift detail offers a correction of someone else's shift only once the store
// would take it (shiftCorrectionProblem, which editShiftTimes asks too), and says why meanwhile. And a
// checklist offers its maintenance request to its maker or a supervisor whenever the store would take one
// (requestTargetProblem), so a supervisor can act on an open Bad Order the Crew board lists; once there is a
// request, it links to it by the same lookup. A supervisor's power on both screens is the phone's
// (useSupervisorHere), never the role on the person's record alone. Everyone and everything here is made up.
import type { AreaExam, Employee, Equipment, Inspection, Mrf, Shift } from '../../domain/types';
import type { RootStackParamList } from '../../navigation/types';

jest.mock('../../components/icons', () => new Proxy({}, { get: (_t, name) => (name === '__esModule' ? true : () => null) }));
jest.mock('../../services/haptics', () => ({ haptic: new Proxy({}, { get: () => () => undefined }) }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
// The round hands the reminders over (services/reminders.ts): the phone's notifications are a stand-in, as wherever those load.
jest.mock('../../services/notifications', () => ({ cancelLocal: async () => undefined, scheduleLocal: async () => undefined }));

// A store build: it holds nobody made up and names nobody. Set before anything below is required.
const savedEnv = { ...process.env };
afterAll(() => {
  process.env = savedEnv;
});
for (const key of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_KEY', 'EXPO_PUBLIC_ROSTER', 'EXPO_PUBLIC_ROSTER_OWNER', 'EXPO_PUBLIC_AREA_SHEETS', 'EXPO_PUBLIC_COMPANY']) delete process.env[key];
Object.assign(process.env, { EXPO_PUBLIC_DEMO: '0', EXPO_PUBLIC_SAMPLE_CREW: '0' });

type Fiber = { return: Fiber | null; memoizedProps?: Record<string, unknown> } | null;
type Node = { props: Record<string, unknown>; unstable_fiber: unknown };
type Root = { render(e: unknown): void; unmount(): void; container: { queryAll(p: (n: Node) => boolean): Node[] } };
const React: typeof import('react') = require('react');
const { Platform, Text } = require('react-native') as typeof import('react-native');
const { createRoot } = require('test-renderer') as { createRoot: () => Root };
const nav = require('@react-navigation/native') as typeof import('@react-navigation/native');
const { createNativeStackNavigator } = require('@react-navigation/native-stack') as typeof import('@react-navigation/native-stack');
const { SafeAreaProvider } = require('react-native-safe-area-context') as typeof import('react-native-safe-area-context');
const { InspectionDetailScreen } = require('../equipment/InspectionDetailScreen') as typeof import('../equipment/InspectionDetailScreen');
const { MrfDetailScreen } = require('../equipment/MrfDetailScreen') as typeof import('../equipment/MrfDetailScreen');
const { MrfFormScreen } = require('../equipment/MrfFormScreen') as typeof import('../equipment/MrfFormScreen');
const { AreaExamDetailScreen } = require('../exam/AreaExamDetailScreen') as typeof import('../exam/AreaExamDetailScreen');
const { ShiftDetailScreen } = require('../hours/ShiftDetailScreen') as typeof import('../hours/ShiftDetailScreen');
const { shiftCorrectionProblem, useStore } = require('../../store/useStore') as typeof import('../../store/useStore');
const { freshReceiving } = require('../../domain/receive') as typeof import('../../domain/receive');
const { CHECKLIST_ID } = require('../../domain/templates') as typeof import('../../domain/templates');
const { CA_RULES } = require('../../domain/time') as typeof import('../../domain/time');
const act = (React as unknown as { act: (fn: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement as (type: unknown, props?: object | null, ...children: unknown[]) => React.ReactElement;

// The gone notice is the spec's sentence in two lines, split at its full stop: a title, and where the record is.
const ON_THIS_PHONE = 'This record is no longer on this phone.';
const IN_THIS_BROWSER = 'This record is no longer in this browser.';
const ON_THE_DASHBOARD = 'It is on the office dashboard.';

const SAM: Employee = { id: 'emp-sam', firstName: 'Sam', lastName: 'Ortiz', role: 'employee', active: true };
const ANA: Employee = { id: 'emp-ana', firstName: 'Ana', lastName: 'Diaz', role: 'employee', active: true };
const LEE: Employee = { id: 'sup-lee', firstName: 'Lee', lastName: 'Park', role: 'supervisor', active: true };
const L5: Equipment = { id: 'eq-l5', unit: 'L-5', category: 'loader', make: 'Made-up', model: 'LX 1', status: 'out_of_service', meter: 400, meterUnit: 'hrs' };

const HOUR = 3_600_000;
/** Sam's checklist on L-5, with the brakes marked Bad Order and no maintenance request yet. */
function checklist(more: Partial<Inspection> = {}): Inspection {
  const now = Date.now();
  return {
    id: 'insp-sam',
    equipmentId: L5.id,
    category: L5.category,
    employeeId: SAM.id,
    templateId: CHECKLIST_ID,
    templateVersion: 1,
    startedAt: now - 600_000,
    submittedAt: now - 60_000,
    meter: 400,
    answers: [{ itemId: 'brakes', answer: 'bo', note: 'Parking brake does not hold' }],
    result: 'bad_order',
    ...more,
  };
}
/** Sam's pre shift exam of a made-up area, with nothing found. */
function examOf(): AreaExam {
  const now = Date.now();
  return {
    id: 'exam-sam',
    sheetId: 'sheet-made-up',
    area: 'Made-up area',
    employeeId: SAM.id,
    shift: 'day',
    startedAt: now - 600_000,
    submittedAt: now - 60_000,
    rows: [{ id: 'line-1', label: 'Made-up line', guarding: 'ok', electrical: 'ok', access: 'ok' }],
    conditions: [],
  };
}
/** Sam's maintenance request about L-5, still open. */
function requestOf(more: Partial<Mrf> = {}): Mrf {
  const now = Date.now();
  return {
    id: 'mrf-sam',
    number: 7,
    requestedBy: SAM.id,
    createdAt: now - 60_000,
    equipmentId: L5.id,
    description: 'Parking brake does not hold',
    priority: 'high',
    items: [],
    taggedOut: false,
    status: 'open',
    history: [{ at: now - 60_000, by: SAM.id, status: 'open' }],
    ...more,
  };
}
/** A shift of this person's that started so long ago, with no clock-out unless one is given. */
function shiftOf(person: Employee, startedAgo: number, more: Partial<Shift> = {}): Shift {
  return { id: `shift-${person.id}`, employeeId: person.id, clockIn: { at: Date.now() - startedAgo }, lunches: [], breaks: [], ...more };
}

type Records = { inspections?: Inspection[]; exams?: AreaExam[]; mrfs?: Mrf[]; shifts?: Shift[]; equipment?: Equipment[]; employees?: Employee[] };
/** A phone with this person signed in, or nobody, holding these records and no others. It is joined to no company. */
function phone(who: Employee | null, records: Records = {}) {
  useStore.getState().ensureSeeded();
  useStore.setState({
    employees: [SAM, ANA, LEE],
    accounts: who ? [{ id: `acct-${who.id}`, employeeId: who.id, email: '', provider: 'company', createdAt: 1 }] : [],
    session: who ? { accountId: `acct-${who.id}`, employeeId: who.id } : null,
    equipment: [L5],
    inspections: [],
    exams: [],
    mrfs: [],
    shifts: [],
    opLogs: [],
    toast: null,
    connectedCompany: null,
    syncedWith: null,
    receiving: null,
    ...records,
  });
}
/**
 * The phone is joined to Test Pit A with this person's company sign-in, and the company's roster has that
 * sign-in in this role, as the round's standing read last found. The role on the person's own record is
 * whatever the phone's roster says.
 */
function joinedAs(person: Employee, role: Employee['role']) {
  useStore.setState({
    connectedCompany: { id: 'c-test-a', name: 'Test Pit A', role, userId: `u-${person.id}` },
    syncedWith: 'c-test-a',
    receiving: { ...freshReceiving('c-test-a', role), name: { firstName: person.firstName, lastName: person.lastName }, caughtUpAt: Date.now() - HOUR },
  });
}

/** What the phone holds changes under the screen that is open, as a read from the company changes it. */
const nowHolds = (records: Records) =>
  act(async () => {
    useStore.setState(records);
  });

const standIn = (name: string) => () => h(Text, null, name);
const Stack = createNativeStackNavigator<RootStackParamList>();
let root: Root | null = null;
let os: { restore(): void } | null = null;
afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
  os?.restore();
  os = null;
});

type Detail = 'InspectionDetail' | 'AreaExamDetail' | 'MrfDetail' | 'ShiftDetail';
const DETAIL = { InspectionDetail: InspectionDetailScreen, AreaExamDetail: AreaExamDetailScreen, MrfDetail: MrfDetailScreen, ShiftDetail: ShiftDetailScreen };
const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 24, bottom: 0, left: 0, right: 0 } };

/**
 * One of the four detail screens alone, in a browser, with the little it asks of its navigator: the way back,
 * and whether it is the screen in front. A navigator in a web build measures its frame in the browser
 * (getBoundingClientRect), which a test has no page for.
 */
async function openedInBrowser<S extends Detail>(screen: S, params: RootStackParamList[S]) {
  os = jest.replaceProperty(Platform, 'OS', 'web');
  const navigation = { goBack: jest.fn(), isFocused: () => true, addListener: () => () => undefined };
  root = createRoot();
  const r = root;
  await act(async () => {
    r.render(
      h(
        SafeAreaProvider,
        { initialMetrics: METRICS },
        h(nav.NavigationContext.Provider, { value: navigation }, h(DETAIL[screen], { navigation, route: { key: screen, name: screen, params } })),
      ),
    );
  });
  return navigation;
}

/** The app's stack with one of the four detail screens opened over the tabs, as a row of a list opens it. */
async function opened<S extends Detail>(screen: S, params: RootStackParamList[S]) {
  const ref = nav.createNavigationContainerRef<RootStackParamList>();
  root = createRoot();
  const r = root;
  await act(async () => {
    r.render(
      h(
        SafeAreaProvider,
        { initialMetrics: METRICS },
        h(
          nav.NavigationContainer,
          { ref },
          h(
            Stack.Navigator,
            { screenOptions: { headerShown: false } },
            h(Stack.Screen, { name: 'Main', component: standIn('Main') }),
            h(Stack.Screen, { name: 'InspectionDetail', component: InspectionDetailScreen }),
            h(Stack.Screen, { name: 'AreaExamDetail', component: AreaExamDetailScreen }),
            h(Stack.Screen, { name: 'MrfDetail', component: MrfDetailScreen }),
            h(Stack.Screen, { name: 'ShiftDetail', component: ShiftDetailScreen }),
            h(Stack.Screen, { name: 'MrfForm', component: MrfFormScreen }),
            h(Stack.Screen, { name: 'ChecklistCard', component: standIn('ChecklistCard') }),
          ),
        ),
      ),
    );
  });
  await act(async () => (ref.navigate as (name: string, params: unknown) => void)(screen, params));
  return { ref, here: () => ref.getCurrentRoute()?.name };
}

const byId = (id: string) => root!.container.queryAll((n) => n.props.testID === id);
/** A line of text as it reads, whether it was written as one string or in pieces. */
const lineOf = (children: unknown) => (Array.isArray(children) && children.every((c) => typeof c === 'string' || typeof c === 'number') ? children.join('') : children);
/** Whether these words are on the screen, as one line of text. */
const shown = (words: string) => root!.container.queryAll((n) => lineOf(n.props.children) === words).length > 0;
/** A prop of the nearest component around a view that has it. */
function propOf(n: Node, prop: string): unknown {
  let fiber = n.unstable_fiber as Fiber;
  while (fiber && fiber.memoizedProps?.[prop] === undefined) fiber = fiber.return;
  return fiber?.memoizedProps?.[prop];
}
async function tap(id: string) {
  const [node] = byId(id);
  if (!node) throw new Error(`No ${id} on the screen.`);
  await act(async () => (propOf(node, 'onPress') as () => void)());
}
async function type(id: string, text: string) {
  const [node] = byId(id);
  if (!node) throw new Error(`No ${id} on the screen.`);
  await act(async () => (propOf(node, 'onChangeText') as (value: string) => void)(text));
}
/** The views that carry these words as one line of text. */
const saying = (words: string) => root!.container.queryAll((n) => lineOf(n.props.children) === words);
/** Tap a button by the words on it. */
async function tapWords(words: string) {
  const [node] = saying(words);
  if (!node) throw new Error(`Nothing says ${words}.`);
  await act(async () => (propOf(node, 'onPress') as () => void)());
}

/** Each detail screen: the route of a record that is not on the phone, its title then, and the record's own page. */
const SCREENS: { screen: Detail; missing: object; title: string; own: string }[] = [
  { screen: 'InspectionDetail', missing: { inspectionId: 'insp-gone' }, title: 'Equipment checklist', own: 'inspection-detail' },
  { screen: 'AreaExamDetail', missing: { examId: 'exam-gone' }, title: 'Pre shift exam', own: 'exam-detail' },
  { screen: 'MrfDetail', missing: { mrfId: 'mrf-gone' }, title: 'Maintenance request', own: 'mrf-detail' },
  { screen: 'ShiftDetail', missing: { shiftId: 'shift-gone' }, title: 'Shift', own: 'shift-detail' },
];

describe('a detail screen whose record is no longer on the phone', () => {
  it.each(SCREENS)(
    'each detail screen whose record is no longer on the phone says "This record is no longer on this phone. It is on the office dashboard." ($screen)',
    async ({ screen, missing, title, own }) => {
      phone(LEE);
      const { here } = await opened(screen, missing as never);
      expect(here()).toBe(screen);
      expect(shown(ON_THIS_PHONE)).toBe(true);
      expect(shown(ON_THE_DASHBOARD)).toBe(true);
      expect(shown(IN_THIS_BROWSER)).toBe(false);
      expect(byId('record-gone')).toHaveLength(1);
      expect(byId(own)).toHaveLength(0);
      // Its usual title, and the way back.
      expect(shown(title)).toBe(true);
      await tap('back');
      expect(here()).toBe('Main');
    },
  );

  it.each(SCREENS)('says "This record is no longer in this browser. It is on the office dashboard." on the web ($screen)', async ({ screen, missing, title }) => {
    phone(LEE);
    const navigation = await openedInBrowser(screen, missing as never);
    expect(shown(IN_THIS_BROWSER)).toBe(true);
    expect(shown(ON_THE_DASHBOARD)).toBe(true);
    expect(shown(ON_THIS_PHONE)).toBe(false);
    expect(shown(title)).toBe(true);
    await tap('back');
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
  });

  it('the gone page says where the record is in two lines', async () => {
    /** The notice that carries these words as its title: what it was given for a title, and for a body. */
    const noticeTitled = (words: string) => {
      const [line] = saying(words);
      return line ? { title: propOf(line, 'title'), body: propOf(line, 'body') } : null;
    };
    for (const { screen, missing } of SCREENS) {
      phone(LEE);
      await opened(screen, missing as never);
      // One notice, as the app's other notices are: the title says the record is not here, the body where it is.
      expect(noticeTitled(ON_THIS_PHONE)).toEqual({ title: 'This record is no longer on this phone.', body: 'It is on the office dashboard.' });
      expect(saying(ON_THIS_PHONE)).toHaveLength(1);
      expect(saying(ON_THE_DASHBOARD)).toHaveLength(1);
      // The spec's sentence, split at its full stop: it is not also there as one line.
      expect(shown(`${ON_THIS_PHONE} ${ON_THE_DASHBOARD}`)).toBe(false);
      await act(async () => root!.unmount());
      root = null;

      // In a browser the title is a browser's, and the body is the same.
      await openedInBrowser(screen, missing as never);
      expect(noticeTitled(IN_THIS_BROWSER)).toEqual({ title: 'This record is no longer in this browser.', body: 'It is on the office dashboard.' });
      expect(saying(IN_THIS_BROWSER)).toHaveLength(1);
      expect(saying(ON_THE_DASHBOARD)).toHaveLength(1);
      expect(shown(`${IN_THIS_BROWSER} ${ON_THE_DASHBOARD}`)).toBe(false);
      expect(shown(ON_THIS_PHONE)).toBe(false);
      await act(async () => root!.unmount());
      root = null;
      os?.restore();
      os = null;
    }
  });

  it.each([
    ['InspectionDetail', { inspectionId: 'insp-sam' }, 'inspection-detail', 'inspections'],
    ['AreaExamDetail', { examId: 'exam-sam' }, 'exam-detail', 'exams'],
    ['MrfDetail', { mrfId: 'mrf-sam' }, 'mrf-detail', 'mrfs'],
    ['ShiftDetail', { shiftId: 'shift-emp-sam' }, 'shift-detail', 'shifts'],
  ] as const)('says so when the phone lets go of the record while its screen is open, and shows the record again once it is back (%s)', async (screen, params, own, list) => {
    const records = { inspections: [checklist()], exams: [examOf()], mrfs: [requestOf()], shifts: [shiftOf(SAM, 2 * HOUR)] };
    phone(LEE, records);
    await opened(screen, params as never);
    expect(byId(own)).not.toHaveLength(0);
    expect(shown(ON_THIS_PHONE)).toBe(false);

    await nowHolds({ [list]: [] });
    expect(byId(own)).toHaveLength(0);
    expect(shown(ON_THIS_PHONE)).toBe(true);
    expect(shown(ON_THE_DASHBOARD)).toBe(true);

    await nowHolds({ [list]: records[list] } as Records);
    expect(byId(own)).not.toHaveLength(0);
    expect(shown(ON_THIS_PHONE)).toBe(false);
    expect(shown(ON_THE_DASHBOARD)).toBe(false);
  });

  it.each(SCREENS)('still draws nothing with nobody signed in ($screen)', async ({ screen, missing, own }) => {
    phone(null);
    await opened(screen, missing as never);
    expect(shown(ON_THIS_PHONE)).toBe(false);
    expect(shown(ON_THE_DASHBOARD)).toBe(false);
    expect(byId('record-gone')).toHaveLength(0);
    expect(byId(own)).toHaveLength(0);
    expect(byId('back')).toHaveLength(0);
  });
});

describe('correcting someone else’s shift', () => {
  const STILL_ON = 'Sam Ortiz is still on this shift. Correct it once they have clocked out.';

  /**
   * The clock held at 10:00 in the morning for the rest of a test. A time typed into the correction form is
   * read on the day of the clock-in, and a corrected clock-out has to come after the clock-in and cannot be
   * later than now, so by the real clock no time typed would be a correction at every hour. Held at 10:00, the
   * shift below started at 8:00 and closed at 9:59, and 9:30 AM has passed. Only Date is held: every timer runs
   * as in the other tests.
   */
  const atMidMorning = () =>
    jest.useFakeTimers({
      now: new Date(2026, 0, 14, 10, 0).getTime(),
      doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
    });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('Shift detail shows the refusal for someone else’s open shift, and offers the correction once it is closed', async () => {
    atMidMorning();
    const open = shiftOf(SAM, 2 * HOUR);
    phone(LEE, { shifts: [open] });
    await opened('ShiftDetail', { shiftId: open.id });
    expect(byId('shift-detail')).not.toHaveLength(0);
    // The button is not offered, and the store's own sentence is there in its place.
    expect(byId('edit-times')).toHaveLength(0);
    expect(shown(STILL_ON)).toBe(true);
    expect(useStore.getState().editShiftTimes(open.id, { clockIn: open.clockIn.at - HOUR }, 'Came in early')).toEqual({ ok: false, error: STILL_ON });

    // Sam clocks out, on Sam's own phone, and that reaches this one.
    const closed: Shift = { ...open, clockOut: { at: Date.now() - 60_000 } };
    await nowHolds({ shifts: [closed] });
    expect(shown(STILL_ON)).toBe(false);
    expect(byId('edit-times')).toHaveLength(1);

    // The correction goes through the form, onto the record, with its reason. A time still to come is turned back.
    await tap('edit-times');
    await type('edit-reason', 'Left before the end of the shift');
    await type('edit-out', '11:58 PM');
    await tap('edit-save');
    expect(shown('A corrected time cannot be later than now.')).toBe(true);
    expect(useStore.getState().shifts).toEqual([closed]);
    // A time that has passed goes on the record.
    await type('edit-out', '9:30 AM');
    await tap('edit-save');
    const [saved] = useStore.getState().shifts;
    expect(saved?.edits).toHaveLength(1);
    expect(saved?.edits?.[0]).toMatchObject({ byEmployeeId: LEE.id, field: 'clockOut', from: closed.clockOut!.at, to: new Date(2026, 0, 14, 9, 30).getTime(), reason: 'Left before the end of the shift' });
    expect(useStore.getState().toast).toMatchObject({ message: 'Times corrected. The change is on the record.' });
  });

  it('takes no corrected time later than now: not a clock-in, a clock-out, a lunch start or a lunch end', () => {
    atMidMorning();
    const LATER = 'A corrected time cannot be later than now.';
    const at = (hour: number, minute = 0) => new Date(2026, 0, 14, hour, minute).getTime();
    // Sam's shift this morning, closed on Sam's phone: in at 6:00, lunch from 8:00 to 8:30, out at 9:45. It is 10:00 now.
    const closed: Shift = { id: 'shift-emp-sam', employeeId: SAM.id, clockIn: { at: at(6) }, lunches: [{ start: { at: at(8) }, end: { at: at(8, 30) } }], breaks: [], clockOut: { at: at(9, 45) } };
    phone(LEE, { shifts: [closed] });
    for (const patch of [{ clockIn: at(10, 1) }, { clockOut: at(11) }, { lunchStart: at(10, 5), lunchEnd: at(10, 35) }, { lunchEnd: at(10, 1) }, { clockOut: at(10) + 1 }]) {
      expect({ patch, result: useStore.getState().editShiftTimes(closed.id, patch, 'Typed it in later') }).toEqual({ patch, result: { ok: false, error: LATER } });
    }
    expect(useStore.getState().shifts).toEqual([closed]);
    // Now itself has come: taken, on the record with its reason.
    expect(useStore.getState().editShiftTimes(closed.id, { clockOut: at(10) }, 'Left at ten')).toEqual({ ok: true });
    expect(useStore.getState().shifts[0]?.edits?.[0]).toMatchObject({ byEmployeeId: LEE.id, field: 'clockOut', from: at(9, 45), to: at(10), reason: 'Left at ten' });
  });

  it('offers a supervisor the clock-out of a shift 16 hours old that was never clocked out', async () => {
    const left = shiftOf(SAM, CA_RULES.missingOutAfterMs + 60_000);
    phone(LEE, { shifts: [left] });
    await opened('ShiftDetail', { shiftId: left.id });
    expect(shown(STILL_ON)).toBe(false);
    expect(byId('edit-times')).toHaveLength(1);
    expect(shown('Set the clock-out time')).toBe(true);
  });

  it('leaves a person’s own open shift as it was: a supervisor corrects theirs, and the crew are offered nothing', async () => {
    const mine = shiftOf(LEE, 2 * HOUR);
    phone(LEE, { shifts: [mine] });
    await opened('ShiftDetail', { shiftId: mine.id });
    expect(byId('edit-times')).toHaveLength(1);
    expect(shown('Lee Park is still on this shift. Correct it once they have clocked out.')).toBe(false);
    await act(async () => root!.unmount());
    root = null;

    const sams = shiftOf(SAM, 2 * HOUR);
    phone(SAM, { shifts: [sams] });
    await opened('ShiftDetail', { shiftId: sams.id });
    expect(byId('shift-detail')).not.toHaveLength(0);
    expect(byId('edit-times')).toHaveLength(0);
    expect(shown(STILL_ON)).toBe(false);
  });

  it('is one rule, the store’s and the screen’s: someone else’s shift, with no clock-out, not yet 16 hours old', () => {
    const now = Date.now();
    const at = (ago: number, more: Partial<Shift> = {}): { employees: Employee[]; shifts: Shift[] } => ({
      employees: [SAM, ANA, LEE],
      shifts: [{ id: 'shift-1', employeeId: SAM.id, clockIn: { at: now - ago }, lunches: [], breaks: [], ...more }],
    });
    expect(shiftCorrectionProblem(at(2 * HOUR), 'shift-1', LEE.id, now)).toBe(STILL_ON);
    // The person's own shift, a closed one, and one this phone does not hold.
    expect(shiftCorrectionProblem(at(2 * HOUR), 'shift-1', SAM.id, now)).toBeNull();
    expect(shiftCorrectionProblem(at(2 * HOUR, { clockOut: { at: now - HOUR } }), 'shift-1', LEE.id, now)).toBeNull();
    expect(shiftCorrectionProblem(at(2 * HOUR), 'shift-2', LEE.id, now)).toBeNull();
    // It is its person's for 16 hours, to the minute, and then a supervisor sets its end.
    expect(shiftCorrectionProblem(at(CA_RULES.missingOutAfterMs), 'shift-1', LEE.id, now)).toBe(STILL_ON);
    expect(shiftCorrectionProblem(at(CA_RULES.missingOutAfterMs + 1), 'shift-1', LEE.id, now)).toBeNull();
  });

  it('names nobody when the shift’s person is not on this phone’s roster, in the store’s answer too', () => {
    const NOBODY = 'This person is still on this shift. Correct it once they have clocked out.';
    const open = shiftOf(SAM, 2 * HOUR);
    phone(LEE, { shifts: [open], employees: [ANA, LEE] });
    expect(shiftCorrectionProblem(useStore.getState(), open.id, LEE.id, Date.now())).toBe(NOBODY);
    expect(useStore.getState().editShiftTimes(open.id, { clockIn: open.clockIn.at - HOUR }, 'Came in early')).toEqual({ ok: false, error: NOBODY });
    expect(useStore.getState().shifts).toEqual([open]);
  });

  it('Shift detail names nobody when the shift’s person is not on this phone’s roster', async () => {
    const NOBODY = 'This person is still on this shift. Correct it once they have clocked out.';
    // Sam's open shift is on Lee's phone, and Sam is not on its roster: taken off, or not read yet.
    const open = shiftOf(SAM, 2 * HOUR);
    phone(LEE, { shifts: [open], employees: [ANA, LEE] });
    await opened('ShiftDetail', { shiftId: open.id });
    expect(byId('shift-detail')).not.toHaveLength(0);
    // The footer is the store's own sentence, and the correction is not offered.
    expect(shown(NOBODY)).toBe(true);
    expect(byId('edit-times')).toHaveLength(0);
    // No name stands in for the one the roster does not hold: that is the only line that speaks of the shift.
    const lines = root!.container
      .queryAll((n) => typeof lineOf(n.props.children) === 'string')
      .map((n) => lineOf(n.props.children) as string)
      .filter((line) => line.includes('still on this shift'));
    expect([...new Set(lines)]).toEqual([NOBODY]);
  });
});

describe('the maintenance request for someone else’s checklist', () => {
  it('is offered to a supervisor on another person’s open Bad Order with no request, and the checklist then names the request sent', async () => {
    phone(LEE, { inspections: [checklist()] });
    const { here, ref } = await opened('InspectionDetail', { inspectionId: 'insp-sam' });
    expect(shown('Checked by Sam Ortiz')).toBe(true);
    expect(byId('detail-send-mrf')).toHaveLength(1);

    // It opens the request form with this checklist, as it does for the person who signed it.
    await tap('detail-send-mrf');
    expect(ref.getCurrentRoute()).toMatchObject({ name: 'MrfForm', params: { equipmentId: L5.id, inspectionId: 'insp-sam' } });
    await tap('mrf-submit');
    expect(here()).toBe('InspectionDetail');

    const [sent] = useStore.getState().mrfs;
    expect(useStore.getState().mrfs).toHaveLength(1);
    expect(sent).toMatchObject({ requestedBy: LEE.id, equipmentId: L5.id, inspectionId: 'insp-sam', status: 'open' });
    expect(useStore.getState().inspections[0]).toMatchObject({ id: 'insp-sam', employeeId: SAM.id, mrfId: sent!.id });
    // One request for a checklist: the button is gone, and the request is a tap away.
    expect(byId('detail-send-mrf')).toHaveLength(0);
    expect(shown(`See maintenance request #${sent!.number}`)).toBe(true);
  });

  it('a checklist that a request on the phone names shows the link to it, though the checklist does not name it back yet', async () => {
    // Sam's request for the checklist is on this phone, and the checklist as this phone holds it names no request:
    // the two come from the company as records of their own.
    for (const person of [LEE, SAM, ANA]) {
      phone(person, { inspections: [checklist()], mrfs: [requestOf({ inspectionId: 'insp-sam' })] });
      expect(useStore.getState().inspections[0]?.mrfId).toBeUndefined();
      const { ref } = await opened('InspectionDetail', { inspectionId: 'insp-sam' });
      expect(byId('inspection-detail')).not.toHaveLength(0);
      // The link is there, by the lookup that keeps a second request from being sent.
      expect(shown('See maintenance request #7')).toBe(true);
      expect(byId('detail-send-mrf')).toHaveLength(0);
      // It opens that request.
      await tapWords('See maintenance request #7');
      expect(ref.getCurrentRoute()).toMatchObject({ name: 'MrfDetail', params: { mrfId: 'mrf-sam' } });
      expect(byId('mrf-detail')).not.toHaveLength(0);
      await act(async () => root!.unmount());
      root = null;
    }

    // A request about the same unit that names no checklist, or another one, is not this checklist's.
    phone(LEE, { inspections: [checklist()], mrfs: [requestOf(), requestOf({ id: 'mrf-other', number: 8, inspectionId: 'insp-other' })] });
    await opened('InspectionDetail', { inspectionId: 'insp-sam' });
    expect(shown('See maintenance request #7')).toBe(false);
    expect(shown('See maintenance request #8')).toBe(false);
    expect(byId('detail-send-mrf')).toHaveLength(1);
    await act(async () => root!.unmount());
    root = null;

    // The request the checklist names comes first, as in the store's lookup.
    phone(LEE, { inspections: [checklist({ mrfId: 'mrf-named' })], mrfs: [requestOf({ inspectionId: 'insp-sam' }), requestOf({ id: 'mrf-named', number: 9 })] });
    await opened('InspectionDetail', { inspectionId: 'insp-sam' });
    expect(shown('See maintenance request #9')).toBe(true);
    expect(shown('See maintenance request #7')).toBe(false);
    expect(byId('detail-send-mrf')).toHaveLength(0);
  });

  it('the checklist’s detail screen and requestTargetProblem find a checklist’s request the same way: through checklistRequest', async () => {
    const store = require('../../store/useStore') as typeof import('../../store/useStore');
    const named = requestOf({ id: 'mrf-named', number: 9 });
    const namingBack = requestOf({ inspectionId: 'insp-sam' });
    const alsoNamingBack = requestOf({ id: 'mrf-again', number: 8, inspectionId: 'insp-sam' });
    const anotherChecklists = requestOf({ id: 'mrf-other', number: 10, inspectionId: 'insp-other' });
    const sameUnitOnly = requestOf({ id: 'mrf-unit', number: 11 });
    const cases: { name: string; checklist: Inspection; mrfs: Mrf[]; found: Mrf | undefined }[] = [
      { name: 'the one it names comes first', checklist: checklist({ mrfId: 'mrf-named' }), mrfs: [namingBack, named], found: named },
      { name: 'else one on the phone that names it back', checklist: checklist(), mrfs: [sameUnitOnly, anotherChecklists, namingBack], found: namingBack },
      { name: 'the first of two that name it back', checklist: checklist(), mrfs: [namingBack, alsoNamingBack], found: namingBack },
      { name: 'one that names it back when the one it names is not on the phone', checklist: checklist({ mrfId: 'mrf-elsewhere' }), mrfs: [namingBack], found: namingBack },
      { name: 'none, nor any named', checklist: checklist(), mrfs: [sameUnitOnly, anotherChecklists], found: undefined },
      { name: 'none on the phone, though one is named', checklist: checklist({ mrfId: 'mrf-elsewhere' }), mrfs: [sameUnitOnly], found: undefined },
    ];
    for (const c of cases) {
      // The finder: the request the checklist names, else a request on the phone that names the checklist.
      expect({ case: c.name, found: store.checklistRequest(c.mrfs, c.checklist)?.id }).toEqual({ case: c.name, found: c.found?.id });

      // The store's own check names that same request, or says one is in when the checklist names one it does not hold.
      phone(LEE, { inspections: [c.checklist], mrfs: c.mrfs });
      const problem = store.requestTargetProblem(useStore.getState(), { equipmentId: L5.id, inspectionId: c.checklist.id });
      const turnedBack = c.found
        ? `Maintenance request #${c.found.number} is already in for this checklist.`
        : c.checklist.mrfId
          ? 'A maintenance request is already in for this checklist.'
          : undefined;
      expect({ case: c.name, problem }).toEqual({ case: c.name, problem: turnedBack });

      // The detail screen links to that one request, found by the same finder, and offers a request only when the
      // store would take one.
      const finder = jest.spyOn(store, 'checklistRequest');
      await opened('InspectionDetail', { inspectionId: 'insp-sam' });
      expect(finder).toHaveBeenCalledWith(useStore.getState().mrfs, useStore.getState().inspections[0]);
      finder.mockRestore();
      const links = c.mrfs.filter((m) => shown(`See maintenance request #${m.number}`)).map((m) => m.id);
      expect({ case: c.name, links }).toEqual({ case: c.name, links: c.found ? [c.found.id] : [] });
      expect({ case: c.name, offered: byId('detail-send-mrf').length }).toEqual({ case: c.name, offered: turnedBack ? 0 : 1 });
      await act(async () => root!.unmount());
      root = null;
    }
  });

  it('is not offered to someone of the crew who did not sign the checklist', async () => {
    phone(ANA, { inspections: [checklist()] });
    await opened('InspectionDetail', { inspectionId: 'insp-sam' });
    expect(byId('inspection-detail')).not.toHaveLength(0);
    expect(byId('detail-send-mrf')).toHaveLength(0);
  });

  it.each([
    ['its maker', SAM],
    ['a supervisor', LEE],
  ] as const)('is not offered to %s once the store would turn it back', async (_who, person) => {
    // A request on this phone names the checklist, though the checklist does not name it yet.
    phone(person, { inspections: [checklist()], mrfs: [requestOf({ inspectionId: 'insp-sam' })] });
    await opened('InspectionDetail', { inspectionId: 'insp-sam' });
    expect(byId('inspection-detail')).not.toHaveLength(0);
    expect(byId('detail-send-mrf')).toHaveLength(0);
    await act(async () => root!.unmount());
    root = null;

    // The checklist names a request that is the company's, and not on this phone.
    phone(person, { inspections: [checklist({ mrfId: 'mrf-elsewhere' })] });
    await opened('InspectionDetail', { inspectionId: 'insp-sam' });
    expect(byId('detail-send-mrf')).toHaveLength(0);
    await act(async () => root!.unmount());
    root = null;

    // A pass owes no request, and a unit taken out of the fleet can have none.
    phone(person, { inspections: [checklist({ result: 'pass', answers: [{ itemId: 'brakes', answer: 'ok' }] })] });
    await opened('InspectionDetail', { inspectionId: 'insp-sam' });
    expect(byId('detail-send-mrf')).toHaveLength(0);
    await act(async () => root!.unmount());
    root = null;

    phone(person, { inspections: [checklist()], equipment: [] });
    await opened('InspectionDetail', { inspectionId: 'insp-sam' });
    expect(byId('inspection-detail')).not.toHaveLength(0);
    expect(byId('detail-send-mrf')).toHaveLength(0);
  });
});

describe('a supervisor’s powers on a detail screen', () => {
  const STILL_ON = 'Sam Ortiz is still on this shift. Correct it once they have clocked out.';

  it('on a phone whose company sign-in is crew, a person whose record says supervisor is offered nothing of a supervisor’s', async () => {
    // Lee's record on the phone says supervisor. The phone is joined to its company with Lee's own sign-in, and
    // the company's roster has that sign-in as crew: the company would take no supervisor's change from it.
    const open = shiftOf(SAM, 2 * HOUR);
    phone(LEE, { inspections: [checklist()], shifts: [open] });
    joinedAs(LEE, 'employee');
    expect(useStore.getState().employees.find((e) => e.id === LEE.id)?.role).toBe('supervisor');
    expect(useStore.getState().receiving).toMatchObject({ company: 'c-test-a', role: 'employee' });

    // Someone else's Bad Order with no request: the request is not Lee's to send.
    await opened('InspectionDetail', { inspectionId: 'insp-sam' });
    expect(byId('inspection-detail')).not.toHaveLength(0);
    expect(shown('Checked by Sam Ortiz')).toBe(true);
    expect(byId('detail-send-mrf')).toHaveLength(0);
    await act(async () => root!.unmount());
    root = null;

    // Someone else's open shift: no correction, and not the notice that stands in for it either.
    await opened('ShiftDetail', { shiftId: open.id });
    expect(byId('shift-detail')).not.toHaveLength(0);
    expect(byId('edit-times')).toHaveLength(0);
    expect(shown(STILL_ON)).toBe(false);

    // It is the sign-in's role that decides. Once the company has that sign-in as a supervisor's, the same
    // person on the same phone is told why the shift waits, and is offered the request.
    await act(async () => joinedAs(LEE, 'supervisor'));
    expect(shown(STILL_ON)).toBe(true);
    expect(byId('edit-times')).toHaveLength(0);
    await act(async () => root!.unmount());
    root = null;
    await opened('InspectionDetail', { inspectionId: 'insp-sam' });
    expect(byId('detail-send-mrf')).toHaveLength(1);
  });
});
