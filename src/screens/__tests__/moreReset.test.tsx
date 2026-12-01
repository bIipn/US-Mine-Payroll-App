// More's Clear this device sheet, on a supervisor's phone joined to its company, in a build that names a company
// server. It says how many records have not reached the company's server and would be lost. Once after a start,
// while the phone works out what it has sent, the count the records row last had may be out of date: the sheet
// says the phone is checking in its place, and its button waits until it has. The real More screen runs with the
// real store and sync status; nothing starts a round, and no request leaves the test. Everyone here is made up.
jest.mock('../../components/icons', () => new Proxy({}, { get: (_t, name) => (name === '__esModule' ? true : () => null) }));
jest.mock('../../services/haptics', () => ({ haptic: new Proxy({}, { get: () => () => undefined }) }));
jest.mock('../../services/notifications', () => ({ requestNotificationPermission: async () => true, cancelLocal: async () => undefined, scheduleLocal: async () => undefined }));
jest.mock('expo-network', () => ({ getNetworkStateAsync: async () => ({ isConnected: true }), addNetworkStateListener: () => ({ remove() {} }) }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ navigate: () => undefined, goBack: () => undefined }),
  useRoute: () => ({ params: undefined }),
  useIsFocused: () => true,
}));
// The company server, as src/services/server.ts hands it to connection.ts. Nothing here asks it anything.
jest.mock('../../services/server', () => ({ configured: true, onAccountChange: () => () => undefined }));

// A store build: it connects (EXPO_PUBLIC_DEMO=0, a server named), holds nobody made up and names nobody.
// Set before anything below is required, so config.ts, connection.ts and MoreScreen.tsx read it.
const savedEnv = { ...process.env };
afterAll(() => {
  process.env = savedEnv;
});
for (const key of ['EXPO_PUBLIC_ROSTER', 'EXPO_PUBLIC_ROSTER_OWNER', 'EXPO_PUBLIC_AREA_SHEETS', 'EXPO_PUBLIC_COMPANY']) delete process.env[key];
Object.assign(process.env, {
  EXPO_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
  EXPO_PUBLIC_SUPABASE_KEY: 'sb_publishable_test',
  EXPO_PUBLIC_DEMO: '0',
  EXPO_PUBLIC_SAMPLE_CREW: '0',
});

type Fiber = { return: Fiber | null; memoizedProps?: Record<string, unknown> } | null;
type Node = { props: Record<string, unknown>; children: (Node | string)[]; unstable_fiber: unknown };
type Root = { render(e: unknown): void; unmount(): void; container: { queryAll(p: (n: Node) => boolean): Node[]; toJSON(): unknown } };
const React: typeof import('react') = require('react');
const { createRoot } = require('test-renderer') as { createRoot: () => Root };
const { MoreScreen } = require('../more/MoreScreen') as typeof import('../more/MoreScreen');
const { useStore } = require('../../store/useStore') as typeof import('../../store/useStore');
const { useSyncStatus } = require('../../services/sync') as typeof import('../../services/sync');
const { CAN_CONNECT } = require('../../services/connection') as typeof import('../../services/connection');
const { CHECKING_SENT } = require('../../domain/accountDeletion') as typeof import('../../domain/accountDeletion');
const { freshReceiving } = require('../../domain/receive') as typeof import('../../domain/receive');
const act = (React as unknown as { act: (fn: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Ana Diaz's own phone, joined to Test Pit A with her supervisor sign-in, its records read to the end, Ana signed in. */
function anasPhone() {
  useStore.getState().ensureSeeded();
  useStore.setState({
    employees: [{ id: 'emp-ana', firstName: 'Ana', lastName: 'Diaz', role: 'supervisor', active: true }],
    accounts: [{ id: 'acct-ana', employeeId: 'emp-ana', email: '', provider: 'company', createdAt: 1 }],
    session: { accountId: 'acct-ana', employeeId: 'emp-ana' },
    connectedCompany: { id: 'c-test-a', name: 'Test Pit A', role: 'supervisor', userId: 'u-ana', email: 'ana@example.test' },
    syncedWith: 'c-test-a',
    receiving: { ...freshReceiving('c-test-a', 'supervisor'), name: { firstName: 'Ana', lastName: 'Diaz' }, caughtUpAt: Date.now() },
  });
}

let root: Root | null = null;
beforeAll(async () => {
  // The store reads what is saved (nothing, here) before the test sets the phone up.
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
});
afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
});

/** The one view with this test ID. */
function one(testID: string): Node {
  const found = root!.container.queryAll((n) => n.props.testID === testID);
  if (found.length !== 1) throw new Error(`${found.length} views with the test ID ${testID}.`);
  return found[0];
}
/** The words inside a view, in reading order, a text's own pieces run together. */
const words = (n: Node | string): string => (typeof n === 'string' ? n : n.children.map(words).join(''));
/** What a tap on a view does, and whether it is turned off: the nearest component around it that has an onPress. */
function pressable(n: Node): { onPress: () => void; off: boolean } {
  let fiber = n.unstable_fiber as Fiber;
  while (fiber && typeof fiber.memoizedProps?.onPress !== 'function') fiber = fiber.return;
  if (!fiber) throw new Error('Nothing to press here.');
  const props = fiber.memoizedProps!;
  const state = props.accessibilityState as { disabled?: boolean } | undefined;
  return { onPress: props.onPress as () => void, off: props.disabled === true || state?.disabled === true };
}

it('while the phone works out what it has sent, says so where the count would go and holds the button; once it has, the count', async () => {
  expect(CAN_CONNECT).toBe(true);
  anasPhone();
  // Once after a start: the count is the one the records row last had, which may be out of date.
  useSyncStatus.setState({ online: true, server: true, checking: true, waiting: 3, stuck: 0, unread: 0, notTaken: 0, trouble: null, failed: false });
  root = createRoot();
  const shown = root;
  await act(async () => shown.render(React.createElement(MoreScreen)));
  await act(async () => pressable(one('reset-demo')).onPress());
  const sheet = () => words(one('reset-sheet'));
  expect(sheet()).toContain(CHECKING_SENT);
  expect(sheet()).not.toContain('would be lost');
  expect(pressable(one('confirm-reset')).off).toBe(true);

  // The phone has worked out what it has sent: the count, as before, and the button.
  await act(async () => useSyncStatus.setState({ checking: false }));
  expect(sheet()).toContain('3 records have not reached the company’s server yet and would be lost.');
  expect(sheet()).not.toContain(CHECKING_SENT);
  expect(pressable(one('confirm-reset')).off).toBe(false);
});
