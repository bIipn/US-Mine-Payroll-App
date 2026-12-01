// Delete my account, on a phone joined to its company, says who else is on the clock on it: their punches wait on
// the phone until it is joined again with another sign-in. It counts only the people with an account on this
// phone. A supervisor's phone also holds the crew's open shifts, received from their own phones, and an open
// shift has one writer, the person on it, whose own phone sends it: such a shift waits for nothing here. The
// company server's calls are stand-ins, so no request leaves the test. Everyone and every company here is made up.
import type { Account, Employee, Shift } from '../../domain/types';

jest.mock('../../components/icons', () => new Proxy({}, { get: (_t, name) => (name === '__esModule' ? true : () => null) }));
jest.mock('../../services/haptics', () => ({ haptic: new Proxy({}, { get: () => () => undefined }) }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
// The round hands the reminders over (services/reminders.ts): the phone's notifications are a stand-in, as wherever those load.
jest.mock('../../services/notifications', () => ({ cancelLocal: async () => undefined, scheduleLocal: async () => undefined }));
// The company server, as src/services/server.ts hands it to connection.ts: only what this screen asks of it.
jest.mock('../../services/server', () => ({
  configured: true,
  deletionCheck: jest.fn(async () => ({
    ok: true,
    companies: [{ id: 'c-test-a', name: 'Test Pit A', role: 'supervisor', lastSupervisor: false, successors: [], canClose: false, closeFrom: null, running: null }],
  })),
}));

// A store build: it connects (EXPO_PUBLIC_DEMO=0, a server named), holds nobody made up and names nobody.
// Set before anything below is required, so config.ts, connection.ts and useStore.ts read it.
const savedEnv = { ...process.env };
for (const key of ['EXPO_PUBLIC_ROSTER', 'EXPO_PUBLIC_ROSTER_OWNER', 'EXPO_PUBLIC_AREA_SHEETS', 'EXPO_PUBLIC_COMPANY']) delete process.env[key];
Object.assign(process.env, {
  EXPO_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
  EXPO_PUBLIC_SUPABASE_KEY: 'sb_publishable_test',
  EXPO_PUBLIC_DEMO: '0',
  EXPO_PUBLIC_SAMPLE_CREW: '0',
});
afterAll(() => {
  process.env = savedEnv;
});

type Json = { children?: (Json | string)[] | null } | string | null;
type Node = { props: Record<string, unknown>; toJSON(): Json | Json[] };
type Root = { render(e: unknown): void; unmount(): void; container: { queryAll(p: (n: Node) => boolean): Node[] } };
const React: typeof import('react') = require('react');
const { createRoot } = require('test-renderer') as { createRoot: () => Root };
const { useStore } = require('../../store/useStore') as typeof import('../../store/useStore');
const { useSyncStatus } = require('../../services/sync') as typeof import('../../services/sync');
const connection = require('../../services/connection') as typeof import('../../services/connection');
const receive = require('../../domain/receive') as typeof import('../../domain/receive');
const { DeleteAccountScreen } = require('../more/DeleteAccountScreen') as typeof import('../more/DeleteAccountScreen');
const act = (React as unknown as { act: (fn: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOUR = 3_600_000;
/** Half past two on Tuesday, November 10, on the phone's own clock. */
const NOW = new Date(2026, 10, 10, 14, 30).getTime();
const AVERY: Employee = { id: 'emp-avery', firstName: 'Avery', lastName: 'Quill', role: 'supervisor', active: true };
const BO: Employee = { id: 'emp-bo', firstName: 'Bo', lastName: 'Lark', role: 'employee', active: true };
const AVERYS_ACCOUNT: Account = { id: 'acct-avery', employeeId: AVERY.id, email: '', provider: 'company', createdAt: 1 };
/** Bo clocked in two hours ago, and is still on the clock. */
const BOS_SHIFT: Shift = { id: 'shift-bo', employeeId: BO.id, clockIn: { at: NOW - 2 * HOUR }, lunches: [], breaks: [] };
const BO_ON_THE_CLOCK = '1 person is on the clock on this phone. Their punches wait on the phone until then.';

let clock: jest.SpyInstance | null = null;
beforeEach(() => {
  clock = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

/**
 * Avery's phone, joined to Test Pit A with Avery's own company sign-in, a supervisor's, signed in to the server here.
 * It has read the company's records to the end, and one record of its own waits to be sent, so the phone is not
 * cleared and its lines say what stays on it. With these accounts on it and these shifts.
 */
function averysPhone(accounts: Account[], shifts: Shift[]) {
  useStore.getState().ensureSeeded();
  const settings = useStore.getState().settings;
  useStore.setState({
    employees: [AVERY, BO],
    accounts,
    session: { accountId: AVERYS_ACCOUNT.id, employeeId: AVERY.id },
    shifts,
    opLogs: [],
    settings: { ...settings, company: { name: 'Test Pit A', state: 'NV', pay: null } },
    connectedCompany: { id: 'c-test-a', name: 'Test Pit A', role: 'supervisor', userId: 'u-avery', email: 'avery@example.test' },
    syncedWith: 'c-test-a',
    receiving: {
      ...receive.freshReceiving('c-test-a', 'supervisor'),
      name: { firstName: AVERY.firstName, lastName: AVERY.lastName },
      reads: receive.RECEIVE_READS,
      cursor: 30,
      caughtUpAt: NOW - 60_000,
      wholeAt: NOW - HOUR,
      keptFrom: NOW - 70 * 24 * HOUR,
    },
  });
  connection.useServerAccount.setState({ known: true, account: { id: 'u-avery', email: 'avery@example.test', kind: 'email' } });
  useSyncStatus.setState({ online: true, server: true, waiting: 1, sending: false, failed: false, trouble: null, problem: null, stuck: 0, unread: 0, notTaken: 0, checking: false });
}

function text(json: Json | Json[]): string {
  if (json == null) return '';
  if (typeof json === 'string') return json;
  if (Array.isArray(json)) return json.map(text).join(' ');
  return (json.children ?? []).map(text).join(' ');
}
let root: Root | null = null;
/** What the screen says under This phone. */
function phoneLines(): string {
  const [lines] = root!.container.queryAll((n) => n.props.testID === 'delete-this-phone');
  if (!lines) throw new Error('No This phone lines on the screen.');
  return text(lines.toJSON());
}
async function open() {
  root = createRoot();
  const r = root;
  const props = { navigation: { goBack: jest.fn(), navigate: jest.fn(), canGoBack: () => true }, route: { key: 'DeleteAccount', name: 'DeleteAccount', params: undefined } };
  await act(async () => r.render(React.createElement(DeleteAccountScreen as React.ComponentType<object>, props)));
  // The server's answer to what deleting means in each company.
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}
afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
  clock?.mockRestore();
  connection.useServerAccount.setState({ known: false, account: null });
});

it('says nobody else is on the clock on this phone for an open shift that came from another phone', async () => {
  // Bo is on the clock on Bo's own phone, and the shift came to Avery's with the crew's records. Bo has no account here.
  averysPhone([AVERYS_ACCOUNT], [BOS_SHIFT]);
  await open();
  expect(phoneLines()).toContain('This phone sends Test Pit A’s records with your company sign-in');
  expect(phoneLines()).not.toContain('on the clock on this phone');
});

it('still says who else is on the clock with an account on this phone', async () => {
  // Bo has an account on Avery's phone too, and clocked in on it: Bo's punches wait here.
  averysPhone([AVERYS_ACCOUNT, { id: 'acct-bo', employeeId: BO.id, email: '', provider: 'company', createdAt: 2 }], [BOS_SHIFT]);
  await open();
  expect(phoneLines()).toContain(BO_ON_THE_CLOCK);
});
