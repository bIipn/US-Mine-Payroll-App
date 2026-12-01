// The Crew board's Needs you now, and the request queue, on a supervisor's phone that holds what every
// phone in the company made. A danger from any work area comes first, whoever found it: ahead of the red-tag
// requests, the lunch alerts and the missing clock-outs. The other open conditions come after those, and
// then the Bad Orders on equipment checklists that are not corrected yet, a hazard first: five of them,
// and a row that lists the rest in place, each with its checklist a tap away, until the Crew tab is left for
// another tab and the list is five again; a checklist opened over the tabs leaves the list as it was. A day
// that is not today or yesterday keeps its capitals. A boundary that is not set is
// one of the time clock's rows, so it comes with them. A company that keeps no time has no lunch alerts and
// no missing clock-outs, and nothing about safety is hidden by that. The request queue marks a request
// number that two phones gave out. Everyone and everything here is made up.
import type { ConditionMark, ExamDraft, RowMark } from '../../../domain/areaExam';
import type { AreaExam, AreaSheet, Employee, Equipment, Inspection, InspectionAnswer, Mrf, Shift } from '../../../domain/types';

jest.mock('../../../components/icons', () => new Proxy({}, { get: (_t, name) => (name === '__esModule' ? true : () => null) }));
jest.mock('../../../services/haptics', () => ({ haptic: new Proxy({}, { get: () => () => undefined }) }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
const mockNavigate = jest.fn();
/** The board drawn by itself: a stand-in for its navigation, which is sent nothing. */
const mockNavigation = { navigate: mockNavigate, addListener: () => () => undefined };
/**
 * Most tests draw the board by itself, over the stand-in. The ones about the long list draw it as a tab under
 * React Navigation's own stack and tabs (boardInTabs), so that what a tab is sent, and when, is the library's
 * own doing and not a test's idea of it; this is true for them.
 */
let mockRealNavigation = false;
jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  return {
    ...actual,
    useNavigation: () => (mockRealNavigation ? actual.useNavigation() : mockNavigation),
    useRoute: () => (mockRealNavigation ? actual.useRoute() : { key: 'Crew', name: 'Crew' }),
    useIsFocused: () => (mockRealNavigation ? actual.useIsFocused() : true),
  };
});

// A store build: it connects, holds nobody made up and names nobody. Set before anything below is required.
const savedEnv = { ...process.env };
afterAll(() => {
  process.env = savedEnv;
});
for (const key of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_KEY', 'EXPO_PUBLIC_ROSTER', 'EXPO_PUBLIC_ROSTER_OWNER', 'EXPO_PUBLIC_AREA_SHEETS', 'EXPO_PUBLIC_COMPANY']) delete process.env[key];
Object.assign(process.env, { EXPO_PUBLIC_DEMO: '0', EXPO_PUBLIC_SAMPLE_CREW: '0' });

type Fiber = { return: Fiber | null; memoizedProps?: Record<string, unknown> } | null;
type Node = { props: Record<string, unknown>; children: (Node | string)[]; unstable_fiber: unknown; queryAll(p: (n: Node) => boolean): Node[] };
type Root = { render(e: unknown): void; unmount(): void; container: Node };
const React: typeof import('react') = require('react');
const { createRoot } = require('test-renderer') as { createRoot: () => Root };
const { Text } = require('react-native') as typeof import('react-native');
const nav = require('@react-navigation/native') as typeof import('@react-navigation/native');
const { createNativeStackNavigator } = require('@react-navigation/native-stack') as typeof import('@react-navigation/native-stack');
const { createBottomTabNavigator } = require('@react-navigation/bottom-tabs') as typeof import('@react-navigation/bottom-tabs');
const { CrewScreen } = require('../CrewScreen') as typeof import('../CrewScreen');
const { MrfQueueScreen } = require('../MrfQueueScreen') as typeof import('../MrfQueueScreen');
const { useStore } = require('../../../store/useStore') as typeof import('../../../store/useStore');
const { AREA_CONDITIONS, buildExam, SAMPLE_AREA_SHEETS } = require('../../../domain/areaExam') as typeof import('../../../domain/areaExam');
const { CHECKLIST_ID } = require('../../../domain/templates') as typeof import('../../../domain/templates');
const { SAMPLE_SITE } = require('../../../domain/site') as typeof import('../../../domain/site');
const { freshReceiving } = require('../../../domain/receive') as typeof import('../../../domain/receive');
const act = (React as unknown as { act: (fn: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Half past two on a Monday afternoon, on the phone's own clock: what the screens take for now. */
const NOW = new Date(2026, 10, 30, 14, 30).getTime();
let clock: jest.SpyInstance | null = null;
beforeEach(() => {
  clock = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

const person = (id: string, firstName: string, lastName: string, role: Employee['role'] = 'employee'): Employee => ({ id, firstName, lastName, role, active: true });
/** Sam is the supervisor whose phone this is. Everyone else made their records on a phone of their own. */
const CREW: Employee[] = [
  person('emp-sam', 'Sam', 'Ortiz', 'supervisor'),
  person('emp-bo', 'Bo', 'Lark'),
  person('emp-ana', 'Ana', 'Diaz'),
  person('emp-lee', 'Lee', 'Park'),
  person('emp-avery', 'Avery', 'Quill'),
  person('emp-riley', 'Riley J', 'Quinn'),
];
const T14: Equipment = { id: 'eq-t14', unit: 'T-14', category: 'haul_truck', make: 'Made-up', model: 'HX 40', status: 'out_of_service', meter: 1200, meterUnit: 'hrs' };
const L5: Equipment = { id: 'eq-l5', unit: 'L-5', category: 'loader', make: 'Made-up', model: 'LX 1', status: 'out_of_service', meter: 400, meterUnit: 'hrs' };

/** Two of the repository's made-up work areas. */
const sheetNamed = (title: string): AreaSheet => SAMPLE_AREA_SHEETS.find((s) => s.title === title)!;
const CRUSHER = sheetNamed('Crusher');
const BAGGING = sheetNamed('Bagging plant');
const lineOf = (sheet: AreaSheet, label: string): string => sheet.rows.find((r) => r.label === label)!.id;

/** A pre shift exam as the form signs it: every line OK but the ones marked here. */
function exam(sheet: AreaSheet, id: string, by: string, at: number, bad: { rows?: Record<string, RowMark>; conditions?: Record<string, ConditionMark> }): AreaExam {
  const draft: ExamDraft = {
    sheetId: sheet.id,
    shift: 'day',
    startedAt: at - 10 * MIN,
    rows: Object.fromEntries(sheet.rows.map((r) => [r.id, bad.rows?.[r.id] ?? { answer: 'ok' as const }])),
    others: [],
    conditions: Object.fromEntries(AREA_CONDITIONS.map((c) => [c.id, bad.conditions?.[c.id] ?? { answer: 'ok' as const }])),
  };
  const built = buildExam(sheet, draft, { id, employeeId: by, submittedAt: at });
  if (!built.ok) throw new Error(built.error);
  return built.exam;
}

/** An equipment checklist with these lines marked Bad Order. A Bad Order on a safety line, or one marked unsafe, red tagged the unit. */
function checklist(id: string, by: string, unit: Equipment, at: number, answers: InspectionAnswer[], more: Partial<Inspection> = {}): Inspection {
  return {
    id,
    equipmentId: unit.id,
    category: unit.category,
    employeeId: by,
    templateId: CHECKLIST_ID,
    templateVersion: 1,
    startedAt: at - 6 * MIN,
    submittedAt: at,
    meter: unit.meter,
    answers,
    result: 'defect',
    ...more,
  };
}
const badOrder = (itemId: string, note: string, hazard?: true): InspectionAnswer => ({ itemId, answer: 'bo', note, ...(hazard ? { hazard } : null) });

/** A maintenance request as createMrf makes it. */
function request(id: string, number: number, by: string, at: number, more: Partial<Mrf> = {}): Mrf {
  return {
    id,
    number,
    requestedBy: by,
    createdAt: at,
    description: 'Tail light out',
    priority: 'routine',
    items: [],
    taggedOut: false,
    status: 'open',
    history: [{ at, by, status: 'open' }],
    ...more,
  };
}
const shiftFrom = (id: string, employeeId: string, at: number): Shift => ({ id, employeeId, clockIn: { at, noLocation: 'off' }, lunches: [], breaks: [] });

interface Held {
  exams?: AreaExam[];
  inspections?: Inspection[];
  mrfs?: Mrf[];
  shifts?: Shift[];
  timeClock?: false;
  /** No clock-in boundary has been set yet. */
  noSite?: true;
  /** The company's state, where it is not California. */
  state?: string;
}
/** Sam's phone, connected to Test Pit A, Sam signed in, holding these records from the company's phones. */
function samsPhone(held: Held) {
  useStore.getState().ensureSeeded();
  const settings = useStore.getState().settings;
  useStore.setState({
    employees: CREW,
    accounts: [{ id: 'acct-sam', employeeId: 'emp-sam', email: '', provider: 'company', createdAt: 1 }],
    session: { accountId: 'acct-sam', employeeId: 'emp-sam' },
    equipment: [T14, L5],
    areaSheets: [CRUSHER, BAGGING],
    exams: held.exams ?? [],
    inspections: held.inspections ?? [],
    mrfs: held.mrfs ?? [],
    shifts: held.shifts ?? [],
    opLogs: [],
    settings: {
      ...settings,
      // California sets a time a lunch must start by, so there is a lunch to be due.
      company: { name: 'Test Pit A', state: held.state ?? 'CA', pay: null, ...(held.timeClock === false ? { timeClock: false as const } : null) },
      site: held.noSite ? null : SAMPLE_SITE,
    },
    connectedCompany: { id: 'c-test-a', name: 'Test Pit A', role: 'supervisor', userId: 'u-sam', email: 'sam@example.test' },
    syncedWith: 'c-test-a',
    receiving: freshReceiving('c-test-a', 'supervisor'),
  });
}

/** The rows of Needs you now, top to bottom, by test ID. */
const NEEDS = ['alert-', 'danger-', 'safety-mrf-', 'missing-', 'condition-', 'bad-order'];
const needs = (root: Root): Node[] => root.container.queryAll((n) => typeof n.props.testID === 'string' && NEEDS.some((p) => (n.props.testID as string).startsWith(p)));
const ids = (nodes: Node[]) => nodes.map((n) => n.props.testID);
/** Every word shown inside a view, in reading order: a text's own pieces run together, and a space sets one text from the next. */
const words = (n: Node | string): string => (typeof n === 'string' ? n : n.children.map(words).join(n.children.every((c) => typeof c === 'string') ? '' : ' '));
/** What a tap on a view does: the onPress of the nearest component around it that has one (a Row's, through its Pressable). */
function pressOf(n: Node): () => void {
  let fiber = n.unstable_fiber as Fiber;
  while (fiber && typeof fiber.memoizedProps?.onPress !== 'function') fiber = fiber.return;
  if (!fiber) throw new Error('Nothing to press here.');
  return fiber.memoizedProps!.onPress as () => void;
}

let root: Root | null = null;
async function show(element: unknown): Promise<Root> {
  root = createRoot();
  await act(async () => root!.render(element));
  return root;
}
afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
  mockNavigate.mockClear();
  mockRealNavigation = false;
  clock?.mockRestore();
});

const Stack = createNativeStackNavigator();
const Tabs = createBottomTabNavigator();
/** A stand-in for another screen, which shows its name. */
const standIn = (name: string) => () => React.createElement(Text, null, name);
const Checklists = standIn('Checklists');
const Checklist = standIn('Equipment checklist');
/** The tabs as RootNavigator has them: the Crew board is one of several, and each stays mounted behind the one in front. */
const MainTabs = () =>
  React.createElement(
    Tabs.Navigator,
    { initialRouteName: 'Crew', screenOptions: { headerShown: false } } as never,
    React.createElement(Tabs.Screen, { name: 'Equipment', component: Checklists }),
    React.createElement(Tabs.Screen, { name: 'Crew', component: CrewScreen }),
  );
/**
 * The board as a tab of the app, under React Navigation's own stack and tabs: the tabs are the stack's first
 * screen and a checklist opens as a screen of the stack over them, the shape RootNavigator gives them. `go`
 * sends an action as a screen or the tab bar would.
 */
async function boardInTabs() {
  mockRealNavigation = true;
  const ref = nav.createNavigationContainerRef();
  const shown = await show(
    React.createElement(
      nav.NavigationContainer,
      { ref } as never,
      React.createElement(
        Stack.Navigator,
        { screenOptions: { headerShown: false } } as never,
        React.createElement(Stack.Screen, { name: 'Main', component: MainTabs }),
        React.createElement(Stack.Screen, { name: 'InspectionDetail', component: Checklist }),
      ),
    ),
  );
  const go = (action: Parameters<typeof ref.dispatch>[0]) => act(async () => ref.dispatch(action));
  return { shown, ref, go };
}

/** Bo's exam of the crusher this morning: a guard off, a danger, and a handrail loose. */
const bosExam = () =>
  exam(CRUSHER, 'exam-bo', 'emp-bo', NOW - 6 * HOUR, {
    rows: { [lineOf(CRUSHER, 'Jaw crusher')]: { answer: 'bo', columns: ['guarding'], note: 'Guard off the flywheel', danger: true } },
    conditions: { handrails: { answer: 'bo', note: 'Top rail loose at the stairs' } },
  });
/** Riley's exam of the bagging plant two days ago: a danger still open, older than everything else here. */
const rileysExam = () =>
  exam(BAGGING, 'exam-riley', 'emp-riley', NOW - 2 * DAY, {
    conditions: { electrical: { answer: 'bo', note: 'Panel door will not close', danger: true } },
  });
/** Ana's exam of the bagging plant an hour ago: spillage, the newest thing found. */
const anasExam = () =>
  exam(BAGGING, 'exam-ana', 'emp-ana', NOW - HOUR, {
    rows: { [lineOf(BAGGING, 'Bag conveyor')]: { answer: 'bo', columns: ['access'], note: 'Spillage under the belt' } },
  });
/** Ana's red-tag request on T-14, Lee four and three quarter hours in with no lunch, and Avery's shift from yesterday with no clock-out. */
const redTag = () => request('mrf-ana-1', 1101, 'emp-ana', NOW - 3 * HOUR, { equipmentId: T14.id, description: 'Steering pulls left', priority: 'safety', taggedOut: true });
const leesShift = () => shiftFrom('shift-lee', 'emp-lee', NOW - 4 * HOUR - 45 * MIN);
const averysShift = () => shiftFrom('shift-avery', 'emp-avery', NOW - 20 * HOUR);

it('a danger found on another phone is the first row of Needs you now', async () => {
  // None of it was made on this phone: Sam signed no exam, sent no request and is not on the clock.
  samsPhone({ exams: [rileysExam(), bosExam(), anasExam()], mrfs: [redTag()], shifts: [leesShift(), averysShift()] });
  const shown = await show(React.createElement(CrewScreen));
  const jaw = `row:${lineOf(CRUSHER, 'Jaw crusher')}`;
  const belt = `row:${lineOf(BAGGING, 'Bag conveyor')}`;

  // The dangers, from any area and whoever found them, the newest first. Then the red-tag request, the lunch
  // alert and the missing clock-out. Then the other open conditions, the newest first.
  expect(ids(needs(shown))).toEqual([
    `danger-${jaw}`,
    'danger-cond:electrical',
    'safety-mrf-1101',
    'alert-emp-lee',
    'missing-emp-avery',
    `condition-${belt}`,
    'condition-cond:handrails',
  ]);

  // Shown as a danger, with the area, the line, what is wrong and when it was found.
  const [first, second] = needs(shown);
  expect(words(first)).toContain('Crusher: Jaw crusher');
  expect(words(first)).toContain('Guard off the flywheel. Found today.');
  expect(words(first)).toContain('Danger');
  expect(words(second)).toContain('Bagging plant: Electrical panels and cords');
  expect(words(second)).toContain('Danger');
  // A condition that is not a danger never says it is one.
  expect(words(needs(shown)[5])).not.toContain('Danger');
  expect(words(needs(shown)[6])).not.toContain('Danger');

  // It opens the exam it was found on, as signed on the other phone.
  await act(async () => pressOf(first)());
  expect(mockNavigate).toHaveBeenLastCalledWith('AreaExamDetail', { examId: 'exam-bo' });
});

it('lists open Bad Orders on checklists from every phone, a hazard first, after the conditions', async () => {
  const done = request('mrf-done', 1090, 'emp-bo', NOW - 5 * DAY, { equipmentId: T14.id, status: 'completed', completedAt: NOW - 4 * DAY, completedBy: 'emp-lee', remarks: 'Hose replaced' });
  const open = request('mrf-open', 1102, 'emp-bo', NOW - 2 * HOUR, { equipmentId: T14.id, description: 'Hose weeping at the boom' });
  samsPhone({
    exams: [anasExam()],
    mrfs: [done, open],
    inspections: [
      // Corrected: the request it was sent on is completed. It is not listed.
      checklist('in-bo-old', 'emp-bo', T14, NOW - 5 * DAY, [badOrder('hyd_cyl_hoses', 'Hose burst')], { mrfId: 'mrf-done' }),
      // Riley's, an hour ago: two lines, sent on no request.
      checklist('in-riley', 'emp-riley', T14, NOW - HOUR, [badOrder('lights', 'Left headlight out'), badOrder('gauges', 'Fuel gauge stuck')]),
      // Bo's, two hours ago, sent on a request that is still open.
      checklist('in-bo', 'emp-bo', T14, NOW - 2 * HOUR, [badOrder('hyd_cyl_hoses', 'Hose weeping at the boom')], { mrfId: 'mrf-open' }),
      // Lee's, yesterday, on the loader: a safety line, so a hazard. Older than the others, and still first.
      checklist('in-lee', 'emp-lee', L5, NOW - DAY, [badOrder('steering', 'Loose, pulls left')], { result: 'bad_order' }),
      // Avery's, three days ago: marked unsafe to run with, so a hazard too.
      checklist('in-avery', 'emp-avery', T14, NOW - 3 * DAY, [badOrder('tires', 'Sidewall cut to the cord', true)], { result: 'bad_order' }),
      // Ana's, four days ago: two more, past the five the board shows.
      checklist('in-ana', 'emp-ana', L5, NOW - 4 * DAY, [badOrder('warning_lights', 'Beacon out'), badOrder('wheel_chocks', 'One chock missing')]),
    ],
  });
  const shown = await show(React.createElement(CrewScreen));

  // The open condition, then five of the seven open Bad Orders: the hazards first, then the newest. Then the rest, as one row.
  expect(ids(needs(shown))).toEqual([
    `condition-row:${lineOf(BAGGING, 'Bag conveyor')}`,
    'bad-order-in-lee:steering',
    'bad-order-in-avery:tires',
    'bad-order-in-riley:lights',
    'bad-order-in-riley:gauges',
    'bad-order-in-bo:hyd_cyl_hoses',
    'bad-orders-more',
  ]);

  // Each says the unit, the line of the card, what is wrong and when it was found. A hazard says the unit is red tagged.
  const [, steering, , lights, , hose, more] = needs(shown);
  expect(words(steering)).toContain('L-5');
  expect(words(steering)).toContain('Steering');
  expect(words(steering)).toContain('Loose, pulls left. Found yesterday.');
  expect(words(steering)).toContain('Red tagged');
  expect(words(lights)).toContain('T-14');
  expect(words(lights)).toContain('Lights');
  expect(words(lights)).toContain('Left headlight out. Found today.');
  expect(words(lights)).toContain('Bad Order');
  expect(words(lights)).not.toContain('Red tagged');
  expect(words(lights)).not.toContain('With maintenance');
  // One sent on a request that is still open says maintenance has it.
  expect(words(hose)).toContain('With maintenance');

  // A Bad Order opens the checklist it is on.
  await act(async () => pressOf(steering)());
  expect(mockNavigate).toHaveBeenLastCalledWith('InspectionDetail', { inspectionId: 'in-lee' });

  // The last row lists the rest here, after the five, and goes away. It opens no other screen: the safety log
  // opens on today, where Ana's checklist from four days ago is not.
  expect(words(more)).toContain('And 2 more');
  mockNavigate.mockClear();
  await act(async () => pressOf(more)());
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(ids(needs(shown))).toEqual([
    `condition-row:${lineOf(BAGGING, 'Bag conveyor')}`,
    'bad-order-in-lee:steering',
    'bad-order-in-avery:tires',
    'bad-order-in-riley:lights',
    'bad-order-in-riley:gauges',
    'bad-order-in-bo:hyd_cyl_hoses',
    'bad-order-in-ana:warning_lights',
    'bad-order-in-ana:wheel_chocks',
  ]);

  // Each of the rest says what the first five say, and opens the checklist it is on.
  const [beacon, chocks] = needs(shown).slice(6);
  expect(words(beacon)).toContain('L-5');
  expect(words(beacon)).toContain('Warning lights');
  expect(words(beacon)).toContain('Beacon out. Found');
  expect(words(chocks)).toContain('One chock missing. Found');
  await act(async () => pressOf(chocks)());
  expect(mockNavigate).toHaveBeenLastCalledWith('InspectionDetail', { inspectionId: 'in-ana' });
});

it('lists every other open Bad Order from “And {n} more”, however old it is and whatever holds the first five rows', async () => {
  // A hazard never sent on a request stays open and comes first whatever its age: these five, from nine days
  // ago and from last month, hold every row the board shows at first.
  samsPhone({
    inspections: [
      checklist('in-lee', 'emp-lee', L5, NOW - 40 * DAY, [badOrder('steering', 'Loose, pulls left'), badOrder('brakes', 'Pedal goes to the floor'), badOrder('controls', 'Boom lever sticks')], { result: 'bad_order' }),
      checklist('in-avery', 'emp-avery', T14, NOW - 9 * DAY, [badOrder('fire_extinguisher', 'Gauge in the red'), badOrder('backup_alarm_horn', 'No alarm in reverse')], { result: 'bad_order' }),
      // Not hazards, so they come after: Riley's from this morning, Ana's from last week, and Bo's from more
      // than a year ago, further back than any range the safety log has.
      checklist('in-riley', 'emp-riley', T14, NOW - HOUR, [badOrder('lights', 'Left headlight out')]),
      checklist('in-ana', 'emp-ana', L5, NOW - 6 * DAY, [badOrder('wheel_chocks', 'One chock missing')]),
      checklist('in-bo', 'emp-bo', T14, NOW - 400 * DAY, [badOrder('gauges', 'Fuel gauge stuck')]),
    ],
  });
  const shown = await show(React.createElement(CrewScreen));
  const hazards = ['bad-order-in-avery:fire_extinguisher', 'bad-order-in-avery:backup_alarm_horn', 'bad-order-in-lee:steering', 'bad-order-in-lee:brakes', 'bad-order-in-lee:controls'];
  expect(ids(needs(shown))).toEqual([...hazards, 'bad-orders-more']);
  const more = needs(shown)[5];
  expect(words(more)).toContain('And 3 more');

  // One tap, and all eight are on the board, the newest of the rest first. Nothing else was opened.
  await act(async () => pressOf(more)());
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(ids(needs(shown))).toEqual([...hazards, 'bad-order-in-riley:lights', 'bad-order-in-ana:wheel_chocks', 'bad-order-in-bo:gauges']);

  // Each one that was not shown opens its own checklist, the one from over a year ago too.
  const [lights, chocks, gauge] = needs(shown).slice(5);
  expect(words(gauge)).toContain('T-14');
  expect(words(gauge)).toContain('Gauges');
  expect(words(gauge)).toContain('Fuel gauge stuck. Found');
  for (const [row, inspectionId] of [[lights, 'in-riley'], [chocks, 'in-ana'], [gauge, 'in-bo']] as const) {
    await act(async () => pressOf(row)());
    expect(mockNavigate).toHaveBeenLastCalledWith('InspectionDetail', { inspectionId });
  }
});

it('a Bad Order found three days ago reads “Found Fri, Nov 27.”', async () => {
  // Three days before the Monday the board is open on is a Friday. Avery's tire has a note. The beacon on
  // Lee's checklist has none, which the row allows for: it then says only when.
  samsPhone({
    exams: [
      exam(BAGGING, 'exam-riley', 'emp-riley', NOW - 3 * DAY, {
        conditions: { electrical: { answer: 'bo', note: 'Panel door will not close', danger: true }, lighting: { answer: 'bo', note: 'Lamp out over the dock' } },
      }),
    ],
    inspections: [
      checklist('in-avery', 'emp-avery', T14, NOW - 3 * DAY, [badOrder('tires', 'Sidewall cut to the cord', true)], { result: 'bad_order' }),
      checklist('in-lee', 'emp-lee', L5, NOW - 3 * DAY - HOUR, [{ itemId: 'warning_lights', answer: 'bo' }]),
    ],
  });
  const shown = await show(React.createElement(CrewScreen));
  expect(ids(needs(shown))).toEqual(['danger-cond:electrical', 'condition-cond:lighting', 'bad-order-in-avery:tires', 'bad-order-in-lee:warning_lights']);

  // The day and the month keep their capitals on every row that says when, a danger and a condition among them.
  const [danger, condition, tire, beacon] = needs(shown);
  expect(words(danger)).toContain('Panel door will not close. Found Fri, Nov 27.');
  expect(words(condition)).toContain('Lamp out over the dock. Found Fri, Nov 27.');
  expect(words(tire)).toContain('Sidewall cut to the cord. Found Fri, Nov 27.');
  expect(words(beacon)).toContain('Bad Order: Warning lights Found Fri, Nov 27.');
  expect(words(shown.container)).not.toContain('fri, nov 27');
});

it('six dangers and seven other conditions: every danger first, five conditions, then “And 2 more open in the work areas.”', async () => {
  const danger = (note: string): ConditionMark => ({ answer: 'bo', note, danger: true });
  const open = (note: string): ConditionMark => ({ answer: 'bo', note });
  samsPhone({
    exams: [
      // Bo's exam of the crusher this morning: three dangers and four other conditions.
      exam(CRUSHER, 'exam-bo', 'emp-bo', NOW - 6 * HOUR, {
        conditions: {
          ground: danger('Washout at the feeder'),
          berms: danger('Berm gone at the ramp'),
          walkways: danger('Grating missing on the catwalk'),
          handrails: open('Top rail loose at the stairs'),
          ladders: open('Bottom rung bent'),
          pulleys: open('Tail pulley guard rattles'),
          belt_components: open('Idler seized'),
        },
      }),
      // Ana's exam of the bagging plant an hour ago: three more dangers and three more conditions.
      exam(BAGGING, 'exam-ana', 'emp-ana', NOW - HOUR, {
        conditions: {
          estops: danger('Pull cord does not stop the belt'),
          lockout: danger('No locks at the station'),
          electrical: danger('Panel door will not close'),
          first_aid: open('Kit is out of gauze'),
          lighting: open('Lamp out over the dock'),
          chemicals: open('Drum with no label'),
        },
      }),
    ],
  });
  const shown = await show(React.createElement(CrewScreen));

  // All six dangers, the newest first, whatever their number. Then five of the seven others, the newest first.
  expect(ids(needs(shown))).toEqual([
    'danger-cond:estops',
    'danger-cond:lockout',
    'danger-cond:electrical',
    'danger-cond:ground',
    'danger-cond:berms',
    'danger-cond:walkways',
    'condition-cond:first_aid',
    'condition-cond:lighting',
    'condition-cond:chemicals',
    'condition-cond:handrails',
    'condition-cond:ladders',
  ]);
  for (const row of needs(shown).slice(0, 6)) expect(words(row)).toContain('Danger');
  for (const row of needs(shown).slice(6)) expect(words(row)).not.toContain('Danger');
  // The two not listed are counted, in words of their own after the fifth.
  const said = words(shown.container);
  expect(said).toContain('And 2 more open in the work areas.');
  expect(said.indexOf('And 2 more open in the work areas.')).toBeGreaterThan(said.indexOf('Bottom rung bent'));
  expect(said).not.toContain('Tail pulley guard rattles');
  expect(said).not.toContain('Idler seized');
});

/** Riley's checklist of an hour ago with seven lines marked Bad Order: two more than the board lists at first. */
const SEVEN = ['lights', 'gauges', 'warning_lights', 'wheel_chocks', 'engine_oil', 'transmission_oil', 'radiator_fluid'];
const sevenBadOrders = () => samsPhone({ inspections: [checklist('in-riley', 'emp-riley', T14, NOW - HOUR, SEVEN.map((id) => badOrder(id, 'Needs a look')))] });
const EVERY = SEVEN.map((id) => `bad-order-in-riley:${id}`);
const FIVE = [...EVERY.slice(0, 5), 'bad-orders-more'];

it('the long list of Bad Orders stays while a checklist is open over the tabs, and after it is closed', async () => {
  sevenBadOrders();
  const { shown, ref, go } = await boardInTabs();
  expect(ids(needs(shown))).toEqual(FIVE);
  expect(words(needs(shown)[5])).toContain('And 2 more');

  // A tap lists the rest in place.
  await act(async () => pressOf(needs(shown)[5])());
  expect(ids(needs(shown))).toEqual(EVERY);

  // Working down the list: the sixth row opens its checklist, a screen of the stack over the tabs. Closed, the
  // list is as it was left, so the seventh is one tap away, and so on after that one.
  for (const row of [5, 6]) {
    await act(async () => pressOf(needs(shown)[row])());
    expect(ref.getCurrentRoute()).toMatchObject({ name: 'InspectionDetail', params: { inspectionId: 'in-riley' } });
    expect(ids(needs(shown))).toEqual(EVERY);
    await go(nav.CommonActions.goBack());
    expect(ref.getCurrentRoute()?.name).toBe('Crew');
    expect(ids(needs(shown))).toEqual(EVERY);
  }
});

it('the rest of the Bad Orders fold back to five when the Crew tab is left for another tab', async () => {
  sevenBadOrders();
  const { shown, ref, go } = await boardInTabs();
  await act(async () => pressOf(needs(shown)[5])());
  expect(ids(needs(shown))).toEqual(EVERY);

  // The supervisor goes to another tab, where the board stays mounted behind it, and comes back.
  await go(nav.TabActions.jumpTo('Equipment'));
  expect(ref.getCurrentRoute()?.name).toBe('Equipment');
  await go(nav.TabActions.jumpTo('Crew'));
  expect(ids(needs(shown))).toEqual(FIVE);
  expect(words(needs(shown)[5])).toContain('And 2 more');

  // And a tap lists them again.
  await act(async () => pressOf(needs(shown)[5])());
  expect(ids(needs(shown))).toEqual(EVERY);

  // The tabs can also move while a screen is over them: the day's card goes back to the tabs on the equipment
  // list (popTo). The Crew tab was left for another tab then too, so it is five again.
  await act(async () => pressOf(needs(shown)[5])());
  expect(ref.getCurrentRoute()?.name).toBe('InspectionDetail');
  await go(nav.StackActions.popTo('Main', { screen: 'Equipment' }));
  expect(ref.getCurrentRoute()?.name).toBe('Equipment');
  await go(nav.TabActions.jumpTo('Crew'));
  expect(ids(needs(shown))).toEqual(FIVE);
});

it('with nothing waiting, the panel says Bad Orders show up here', async () => {
  // A company that keeps time, in a state that sets a time a lunch must start by.
  samsPhone({});
  const withTime = await show(React.createElement(CrewScreen));
  expect(needs(withTime)).toEqual([]);
  expect(words(withTime.container)).toContain(
    'Nothing is waiting on you. Lunch deadlines, missing clock-outs, red-tagged units, open work-area conditions and Bad Orders on equipment checklists show up here.',
  );
  await act(async () => withTime.unmount());

  // One that keeps time in a state that sets no such time, as Alaska sets none.
  samsPhone({ state: 'AK' });
  const noDeadline = await show(React.createElement(CrewScreen));
  expect(words(noDeadline.container)).toContain(
    'Nothing is waiting on you. Missing clock-outs, red-tagged units, open work-area conditions and Bad Orders on equipment checklists show up here.',
  );
  await act(async () => noDeadline.unmount());

  // A company that uses the app for the safety forms alone.
  samsPhone({ timeClock: false });
  const safetyOnly = await show(React.createElement(CrewScreen));
  expect(needs(safetyOnly)).toEqual([]);
  const said = words(safetyOnly.container);
  expect(said).toContain('Nothing is waiting on you. Red-tagged units, open work-area conditions and Bad Orders on equipment checklists show up here.');
  expect(said).not.toContain('clock-outs');
  expect(said).not.toContain('Lunch deadlines');
});

it('says nothing is waiting only when no Bad Order is open either, and adds no row for five or fewer', async () => {
  samsPhone({});
  const empty = await show(React.createElement(CrewScreen));
  expect(needs(empty)).toEqual([]);
  expect(words(empty.container)).toContain('Nothing is waiting on you.');
  await act(async () => empty.unmount());

  // Five Bad Orders on one checklist from Riley's phone, and nothing else open: all five, in the card's order, and no more.
  const lines = ['lights', 'gauges', 'warning_lights', 'wheel_chocks', 'engine_oil'];
  samsPhone({ inspections: [checklist('in-riley', 'emp-riley', T14, NOW - HOUR, lines.map((id) => badOrder(id, 'Needs a look')))] });
  const five = await show(React.createElement(CrewScreen));
  expect(ids(needs(five))).toEqual(lines.map((id) => `bad-order-in-riley:${id}`));
  expect(words(five.container)).not.toContain('Nothing is waiting on you.');
});

it('puts the boundary that is not set at the head of the time clock’s rows, after the dangers and the red-tag requests', async () => {
  samsPhone({ noSite: true, exams: [bosExam()], mrfs: [redTag()], shifts: [leesShift(), averysShift()] });
  const shown = await show(React.createElement(CrewScreen));
  expect(ids(needs(shown))).toEqual([
    `danger-row:${lineOf(CRUSHER, 'Jaw crusher')}`,
    'safety-mrf-1101',
    'alert-no-site',
    'alert-emp-lee',
    'missing-emp-avery',
    'condition-cond:handrails',
  ]);
});

it('with time tracking off, keeps every danger, red tag, condition and Bad Order, and has no lunch alert or missing clock-out', async () => {
  samsPhone({
    timeClock: false,
    // No boundary either: a company that keeps no time has none to set, and is not asked for one.
    noSite: true,
    exams: [bosExam()],
    mrfs: [redTag()],
    // Shifts an earlier setting left on the phone: a company that keeps no time is not told about them.
    shifts: [leesShift(), averysShift()],
    inspections: [checklist('in-lee', 'emp-lee', L5, NOW - DAY, [badOrder('steering', 'Loose, pulls left')], { result: 'bad_order' })],
  });
  const shown = await show(React.createElement(CrewScreen));
  expect(ids(needs(shown))).toEqual([
    `danger-row:${lineOf(CRUSHER, 'Jaw crusher')}`,
    'safety-mrf-1101',
    'condition-cond:handrails',
    'bad-order-in-lee:steering',
  ]);
});

it('marks a request number given out twice on the request queue', async () => {
  samsPhone({
    mrfs: [
      // Ana's phone and Lee's each numbered a request 1101.
      request('mrf-ana-1', 1101, 'emp-ana', NOW - 3 * HOUR, { equipmentId: T14.id, description: 'Steering pulls left', priority: 'safety', taggedOut: true }),
      request('mrf-lee-1', 1101, 'emp-lee', NOW - 2 * HOUR, { location: 'Bagging plant', description: 'Dock light out' }),
      // Bo's 1102 is the only one with that number.
      request('mrf-bo-1', 1102, 'emp-bo', NOW - HOUR, { equipmentId: L5.id, description: 'Beacon out' }),
      // Riley's 1103 is open; Avery's phone gave 1103 to one that is completed, on the Done list.
      request('mrf-riley-1', 1103, 'emp-riley', NOW - 30 * MIN, { location: 'Crusher', description: 'Grease line leaking' }),
      request('mrf-avery-1', 1103, 'emp-avery', NOW - 2 * DAY, {
        location: 'Crusher', description: 'Walkway light out', status: 'completed', completedAt: NOW - DAY, completedBy: 'emp-lee', remarks: 'Lamp replaced',
      }),
    ],
  });
  const navigation = { navigate: mockNavigate, goBack: jest.fn() };
  const shown = await show(React.createElement(MrfQueueScreen, { navigation, route: { key: 'MrfQueue', name: 'MrfQueue' } } as unknown as React.ComponentProps<typeof MrfQueueScreen>));
  const rows = shown.container.queryAll((n) => typeof n.props.testID === 'string' && /^mrf-\d+$/.test(n.props.testID as string));

  // The open list: the safety request first, then the oldest. Both 1101s say the number was given twice, and so
  // does the 1103, though the other request with its number is on another list. The 1102 says nothing.
  expect(rows.map((n) => [n.props.testID, words(n).includes('Number given twice')])).toEqual([
    ['mrf-1101', true],
    ['mrf-1101', true],
    ['mrf-1102', false],
    ['mrf-1103', true],
  ]);
  // Which is which is on each row: who sent it and what it says.
  expect(words(rows[0])).toContain('Steering pulls left');
  expect(words(rows[0])).toContain('Ana Diaz');
  expect(words(rows[1])).toContain('Dock light out');
  expect(words(rows[1])).toContain('Lee Park');

  // Each still opens its own request.
  await act(async () => pressOf(rows[1])());
  expect(mockNavigate).toHaveBeenLastCalledWith('MrfDetail', { mrfId: 'mrf-lee-1' });
});
