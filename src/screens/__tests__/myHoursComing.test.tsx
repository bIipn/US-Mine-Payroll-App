// My hours on a phone joined to its company. A person who signs in again, or on a new phone, gets their own
// shifts and leave back from the company, so until the phone has read every kind of its records to the end
// once (receiving.wholeAt), hours may be missing: My hours says so above its totals and the pay estimate. A
// phone that never joined a company, one that left its company, and one that has read everything say nothing
// of it. Everyone and every company here is made up.
import type { Employee } from '../../domain/types';

jest.mock('../../components/icons', () => new Proxy({}, { get: (_t, name) => (name === '__esModule' ? true : () => null) }));
jest.mock('../../services/haptics', () => ({ haptic: new Proxy({}, { get: () => () => undefined }) }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ navigate: jest.fn() }),
  useRoute: () => ({ params: undefined }),
  useIsFocused: () => true,
}));

// A store build: it holds nobody made up and names nobody. Set before anything below is required.
const savedEnv = { ...process.env };
afterAll(() => {
  process.env = savedEnv;
});
for (const key of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_KEY', 'EXPO_PUBLIC_ROSTER', 'EXPO_PUBLIC_ROSTER_OWNER', 'EXPO_PUBLIC_AREA_SHEETS', 'EXPO_PUBLIC_COMPANY']) delete process.env[key];
Object.assign(process.env, { EXPO_PUBLIC_DEMO: '0', EXPO_PUBLIC_SAMPLE_CREW: '0' });

type Json = { children?: (Json | string)[] | null } | string | null;
type Root = { render(e: unknown): void; unmount(): void; container: { toJSON(): Json | Json[] } };
const React: typeof import('react') = require('react');
const { createRoot } = require('test-renderer') as { createRoot: () => Root };
const { useStore } = require('../../store/useStore') as typeof import('../../store/useStore');
const receive = require('../../domain/receive') as typeof import('../../domain/receive');
const { ownHoursWords } = require('../../domain/window') as typeof import('../../domain/window');
const { HoursScreen } = require('../hours/HoursScreen') as typeof import('../hours/HoursScreen');
const act = (React as unknown as { act: (fn: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GETTING_YOURS = 'Getting your records. Hours may be missing until they come.';
const HOUR = 3_600_000;
/** Half past two on Tuesday, November 10, on the phone's own clock. */
const NOW = new Date(2026, 10, 10, 14, 30).getTime();
const BO: Employee = { id: 'emp-bo', firstName: 'Bo', lastName: 'Lark', role: 'employee', active: true };
const TEST_PIT_A = { id: 'c-test-a', name: 'Test Pit A', role: 'employee' as const, userId: 'u-bo', email: '' };

let clock: jest.SpyInstance | null = null;
beforeEach(() => {
  clock = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

/**
 * Bo's phone, Bo signed in, at a company that pays once a month. Joined to Test Pit A, whose records it has read to
 * the end once or not yet (`wholeAt`), or joined to no company.
 */
function bosPhone(read: { wholeAt: number | null } | 'never joined') {
  useStore.getState().ensureSeeded();
  const settings = useStore.getState().settings;
  const joined = read !== 'never joined';
  useStore.setState({
    employees: [BO],
    accounts: [{ id: 'acct-bo', employeeId: BO.id, email: '', provider: 'company', createdAt: 1 }],
    session: { accountId: 'acct-bo', employeeId: BO.id },
    shifts: [],
    leave: [],
    settings: { ...settings, workweekStartsOn: 0, company: { name: 'Test Pit A', state: 'CA', pay: { frequency: 'monthly', payday: { daysAfter: 5 }, ifBankClosed: 'before' } } },
    connectedCompany: joined ? TEST_PIT_A : null,
    syncedWith: joined ? TEST_PIT_A.id : null,
    // The four kinds came an hour ago and opened Bo's account; every kind comes after them.
    receiving: joined ? { ...receive.freshReceiving(TEST_PIT_A.id, 'employee'), reads: receive.RECEIVE_READS, cursor: 12, caughtUpAt: NOW - HOUR, ...read } : null,
  });
}

function text(json: Json | Json[]): string {
  if (json == null) return '';
  if (typeof json === 'string') return json;
  if (Array.isArray(json)) return json.map(text).join(' ');
  return (json.children ?? []).map(text).join(' ');
}
let root: Root | null = null;
const shown = () => text(root!.container.toJSON());
async function open() {
  root = createRoot();
  const r = root;
  await act(async () => r.render(React.createElement(HoursScreen)));
}
afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
  clock?.mockRestore();
});

it('says "Getting your records. Hours may be missing until they come." above its totals and the pay estimate until every kind has been read once', async () => {
  bosPhone({ wholeAt: null });
  await open();
  const screen = shown();
  expect(screen.split(GETTING_YOURS)).toHaveLength(2);
  // Above the period it shows, the hours in it and the pay estimate.
  expect(screen.indexOf(GETTING_YOURS)).toBeLessThan(screen.indexOf('Nov 1 – Nov 30'));
  expect(screen.indexOf(GETTING_YOURS)).toBeLessThan(screen.indexOf('See what this check should come to'));

  // The phone reads every kind to the end: the words go.
  await act(async () => {
    useStore.setState({ receiving: { ...useStore.getState().receiving!, wholeAt: NOW - 60_000 } });
  });
  expect(shown()).not.toContain('Getting your records');
});

it('says nothing of it once everything has been read, on a phone never joined, or on one that left its company', async () => {
  // The rule, by itself: on a joined phone until its read of every kind has been whole.
  bosPhone({ wholeAt: null });
  expect(ownHoursWords(useStore.getState())).toBe(GETTING_YOURS);
  // A joined phone that keeps nothing about receiving, or keeps another company's, has read none of its records yet.
  useStore.setState({ receiving: null });
  expect(ownHoursWords(useStore.getState())).toBe(GETTING_YOURS);
  bosPhone({ wholeAt: NOW - HOUR });
  useStore.setState({ connectedCompany: { ...TEST_PIT_A, id: 'c-test-b', name: 'Test Pit B' } });
  expect(ownHoursWords(useStore.getState())).toBe(GETTING_YOURS);
  // Read whole: nothing.
  bosPhone({ wholeAt: NOW - HOUR });
  expect(ownHoursWords(useStore.getState())).toBeNull();
  await open();
  expect(shown()).toContain('Nov 1 – Nov 30');
  expect(shown()).not.toContain('Getting your records');
  await act(async () => root!.unmount());
  root = null;

  // Never joined: nothing.
  bosPhone('never joined');
  expect(ownHoursWords(useStore.getState())).toBeNull();
  await open();
  expect(shown()).not.toContain('Getting your records');
  await act(async () => root!.unmount());
  root = null;

  // Left its company before every kind came: what it knew of receiving speaks for nothing now.
  bosPhone({ wholeAt: null });
  useStore.setState({ connectedCompany: null });
  expect(ownHoursWords(useStore.getState())).toBeNull();
  await open();
  expect(shown()).not.toContain('Getting your records');
});
