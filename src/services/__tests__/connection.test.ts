// Which builds connect to a company server, and how the phone starts and stops sending.
// A made-up project, made-up companies and made-up people: no request leaves the test.

const mockSignOut = jest.fn(async (_options?: unknown) => ({ error: null }));
const mockRpc = jest.fn();
const mockGetSession = jest.fn();
const mockSignInWithPassword = jest.fn();
const mockSetSession = jest.fn();
const mockInvoke = jest.fn();
let mockAuthEvent: (event: string, session: unknown) => void = () => undefined;
/** Each sign-in's own row of the company's roster, by account; none is not on the roster. */
const mockRosterRows: Record<string, { first_name: string; last_name: string; role: string }> = {
  'u-avery': { first_name: 'Avery', last_name: 'Quill', role: 'supervisor' },
  'u-blake': { first_name: 'Blake', last_name: 'Rook', role: 'employee' },
};
/** A read of one table, the way supabase-js chains it: the roster answers the account's own row. */
const mockFrom = (table: string) => {
  let user: string | undefined;
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: (column: string, value: string) => ((column === 'user_id' ? (user = value) : null), chain),
    maybeSingle: () => chain,
    abortSignal: () => chain,
    then: (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
      Promise.resolve({ data: table === 'roster' && user ? (mockRosterRows[user] ?? null) : null, error: null }).then(ok, fail),
  };
  return chain;
};
jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: mockRpc,
    from: (table: string) => mockFrom(table),
    functions: { invoke: (...args: unknown[]) => mockInvoke(...args) },
    auth: {
      signOut: mockSignOut,
      getSession: mockGetSession,
      signInWithPassword: (...args: unknown[]) => mockSignInWithPassword(...args),
      setSession: (...args: unknown[]) => mockSetSession(...args),
      getUser: async () => ({ data: { user: null }, error: null }),
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
        mockAuthEvent = cb;
        return { data: { subscription: { unsubscribe: () => undefined } } };
      },
      startAutoRefresh: jest.fn(),
      stopAutoRefresh: jest.fn(),
    },
  }),
}));
jest.mock('expo-network', () => ({
  getNetworkStateAsync: async () => ({ isConnected: true }),
  addNetworkStateListener: () => ({ remove() {} }),
}));
// The round hands the reminders over (reminders.ts): the phone's notifications are a stand-in, as wherever those load.
jest.mock('../notifications', () => ({ cancelLocal: async () => undefined, scheduleLocal: async () => undefined }));
/** The crew-auth function, which the phone asks with fetch: answered here, so no request leaves the test. */
const realFetch = globalThis.fetch;
const mockFetch = jest.fn<Promise<Response>, [string, RequestInit]>();
beforeEach(() => {
  mockFetch.mockReset();
  globalThis.fetch = mockFetch as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

type Loaded = {
  config: typeof import('../../config');
  connection: typeof import('../connection');
  receiver: typeof import('../receiver');
  sync: typeof import('../sync');
  store: typeof import('../../store/useStore');
};

const SERVER_ENV = { EXPO_PUBLIC_SUPABASE_URL: 'https://example.supabase.co', EXPO_PUBLIC_SUPABASE_KEY: 'sb_publishable_test' };
const ROSTER = 'Quill, Avery | Supervisor | supervisor\nRook, Blake | Loader Operator';
/** A build that connects: not a preview, its own roster, a server. */
const CONNECTS = { ...SERVER_ENV, EXPO_PUBLIC_DEMO: '0', EXPO_PUBLIC_ROSTER: ROSTER };

/** The app as a build with these settings starts it. */
function build(env: Record<string, string>): Loaded {
  const saved = { ...process.env };
  for (const key of [
    'EXPO_PUBLIC_SUPABASE_URL',
    'EXPO_PUBLIC_SUPABASE_KEY',
    'EXPO_PUBLIC_SAMPLE_CREW',
    'EXPO_PUBLIC_ROSTER',
    'EXPO_PUBLIC_ROSTER_OWNER',
    'EXPO_PUBLIC_DEMO',
    'EXPO_PUBLIC_AREA_SHEETS',
    'EXPO_PUBLIC_COMPANY',
  ]) {
    delete process.env[key];
  }
  Object.assign(process.env, env);
  let loaded: Loaded | undefined;
  jest.isolateModules(() => {
    loaded = {
      config: require('../../config'),
      connection: require('../connection'),
      receiver: require('../receiver'),
      sync: require('../sync'),
      store: require('../../store/useStore'),
    };
  });
  process.env = saved;
  return loaded!;
}

const AVERY = { id: 'u-avery', email: 'avery@example.com' };
const BLAKE = { id: 'u-blake', email: 'blake@example.com' };
const PIT_A = { id: 'c-a', name: 'Test Pit A', role: 'supervisor' as const };
const PIT_B = { id: 'c-b', name: 'Test Pit B', role: 'supervisor' as const };
const sessionOf = (user: { id: string; email: string }) => ({ access_token: 'a', refresh_token: 'r', user });
const signedInAs = (user: { id: string; email: string } | null) =>
  mockGetSession.mockResolvedValue({ data: { session: user ? sessionOf(user) : null }, error: null });
/** Who is signed in to the app on this phone: on a phone joined to its company, the person its sign-in is for, opened by a round. */
function signedInName(useStore: Loaded['store']['useStore']) {
  const { employees, session } = useStore.getState();
  const me = employees.find((e) => e.id === session?.employeeId);
  return me ? `${me.firstName} ${me.lastName}` : null;
}
/** A boundary on the made-up pit, so its crew can clock in: with none set, nobody can. */
function setSite(useStore: Loaded['store']['useStore']) {
  useStore.setState((state) => ({ settings: { ...state.settings, site: { name: 'Test Pit A', center: { lat: 1, lng: 1 }, radiusM: 1000 } } }));
}
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

type Push = { companyId: string; keys: string[]; signal?: AbortSignal; answer: () => void };

/** The server: my_companies answers with `companies`, either read of the company’s records with an empty page, and push_records at once, or only when the test lets it. */
function fakeServer({ hold = false, companies = [PIT_A] as { id: string; name: string; role: string }[] } = {}) {
  const pushes: Push[] = [];
  mockRpc.mockImplementation((fn: string, args: { company_id: string; changes: { key: string; rev: string }[] }) => {
    let resolve: (value: unknown) => void = () => undefined;
    const answer = new Promise((r) => (resolve = r));
    const call = { then: answer.then.bind(answer), abortSignal: (signal: AbortSignal) => ((push && (push.signal = signal)), call) };
    let push: Push | null = null;
    if (fn === 'my_companies') resolve({ data: companies, error: null });
    else if (fn === 'read_shared_records' || fn === 'read_company_records') resolve({ data: [], error: null });
    else if (fn === 'push_records') {
      push = {
        companyId: args.company_id,
        keys: args.changes.map((c) => c.key),
        answer: () => resolve({ data: { accepted: args.changes.map((c) => ({ key: c.key, rev: c.rev })), ignored: [] }, error: null }),
      };
      pushes.push(push);
      if (!hold) push.answer();
    } else resolve({ data: null, error: null });
    return call;
  });
  return pushes;
}

/**
 * Records this phone made: shifts of a made-up person. A connected phone sends what it makes, and
 * never a person (people change on the dashboard).
 */
const shiftsOf = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `sh-${i}`, employeeId: 'emp-test', clockIn: { at: 1_763_300_000_000 + i * 1000 }, clockOut: { at: 1_763_300_600_000 + i * 1000 }, lunches: [], breaks: [] }));

const warned = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

beforeEach(() => {
  mockSignOut.mockClear();
  mockSignInWithPassword.mockReset();
  mockSetSession.mockReset();
  mockInvoke.mockReset();
  mockRpc.mockReset();
  warned.mockClear();
  signedInAs(AVERY);
});

describe('which builds connect', () => {
  it('has no server, no account screen and no transport in a build that names no server', () => {
    const app = build({ EXPO_PUBLIC_DEMO: '0', EXPO_PUBLIC_ROSTER: ROSTER });
    expect(app.connection.server).toBeNull();
    expect(app.connection.CAN_CONNECT).toBe(false);
    const stop = app.connection.watchConnection();
    app.store.useStore.getState().connectCompany(PIT_A, AVERY);
    expect(app.sync.useSyncStatus.getState().server).toBe(false);
    stop();
  });

  it('connects to nothing in a build that holds the sample crew, even with a server named', () => {
    const app = build({ ...SERVER_ENV, EXPO_PUBLIC_SAMPLE_CREW: '1' });
    expect(app.store.HOLDS_SAMPLES).toBe(true);
    expect(app.connection.server).toBeNull();
    expect(app.connection.CAN_CONNECT).toBe(false);
  });

  it('connects to nothing in a preview, though it names a server and a roster', async () => {
    // A build like the one .env.local makes, plus a server: EXPO_PUBLIC_DEMO left unset.
    const app = build({ ...SERVER_ENV, EXPO_PUBLIC_ROSTER: ROSTER, EXPO_PUBLIC_ROSTER_OWNER: 'Avery Quill' });
    expect(app.config.DEMO_MODE).toBe(true);
    expect(app.config.SAMPLE_CREW).toBe(false);
    expect(app.config.SERVER).toBeNull();
    // Whoever makes the build is told why it sends nothing.
    expect(warned).toHaveBeenCalledWith(expect.stringMatching(/EXPO_PUBLIC_DEMO=0/));
    expect(app.connection.CAN_CONNECT).toBe(false);
    const pushes = fakeServer();
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    setSite(useStore);
    // What the preview controls make up: opened as the owner with no account, "at the mine", the clock-in moved back.
    expect(useStore.getState().openAsOwner()).toEqual({ ok: true });
    const fake = { lat: 1, lng: 1, accuracyM: 6, distanceM: 10, inside: true, source: 'demo' as const };
    expect(useStore.getState().clockIn(fake).ok).toBe(true);
    useStore.getState().demoRewindShift(60);
    const stopSync = app.sync.startSync();
    useStore.getState().connectCompany(PIT_A, AVERY);
    const stopLink = app.connection.watchConnection();
    app.sync.setSyncTransport({ company: 'c-a', push: async () => { throw new Error('never called'); } });
    await settle();
    expect(pushes).toHaveLength(0);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(app.sync.useSyncStatus.getState().server).toBe(false);
    stopLink();
    stopSync();
  });

  it('connects to nothing in a build that starts with the sample company, EXPO_PUBLIC_DEMO=0 or not', () => {
    // No roster named, now that it lives on the server: the build starts with the sample company and site.
    const app = build({ ...SERVER_ENV, EXPO_PUBLIC_DEMO: '0' });
    expect(app.config.SAMPLE_CREW).toBe(true);
    expect(app.connection.CAN_CONNECT).toBe(false);
    // Turning the samples off makes it a build that connects, with nothing made up in it.
    const own = build({ ...SERVER_ENV, EXPO_PUBLIC_DEMO: '0', EXPO_PUBLIC_SAMPLE_CREW: '0' });
    expect(own.connection.CAN_CONNECT).toBe(true);
    expect(own.config.STARTING_COMPANY.name).toBe('');
    expect(own.config.STARTING_SITE).toBeNull();
  });

  it('needs both settings', () => {
    expect(build({ EXPO_PUBLIC_SUPABASE_URL: SERVER_ENV.EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_DEMO: '0', EXPO_PUBLIC_ROSTER: ROSTER }).connection.CAN_CONNECT).toBe(false);
    expect(build({ EXPO_PUBLIC_SUPABASE_KEY: SERVER_ENV.EXPO_PUBLIC_SUPABASE_KEY, EXPO_PUBLIC_DEMO: '0', EXPO_PUBLIC_ROSTER: ROSTER }).connection.CAN_CONNECT).toBe(false);
    expect(build(CONNECTS).connection.CAN_CONNECT).toBe(true);
  });

  it('has no receiver in a build that names no server, in a preview, or with the sample crew', () => {
    // No server named, or only half of one.
    expect(build({ EXPO_PUBLIC_DEMO: '0', EXPO_PUBLIC_ROSTER: ROSTER }).receiver.receiver).toBeNull();
    expect(build({ EXPO_PUBLIC_SUPABASE_URL: SERVER_ENV.EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_DEMO: '0', EXPO_PUBLIC_ROSTER: ROSTER }).receiver.receiver).toBeNull();
    // A preview, with a server and a roster named.
    expect(build({ ...SERVER_ENV, EXPO_PUBLIC_ROSTER: ROSTER }).receiver.receiver).toBeNull();
    // The sample crew: with no roster of its own, or kept beside one.
    expect(build({ ...SERVER_ENV, EXPO_PUBLIC_DEMO: '0' }).receiver.receiver).toBeNull();
    expect(build({ ...CONNECTS, EXPO_PUBLIC_SAMPLE_CREW: '1' }).receiver.receiver).toBeNull();

    // A build that connects has the merge and the trim, and the keep window's numbers with them.
    const { receiver } = build(CONNECTS).receiver;
    expect(receiver).not.toBeNull();
    expect(Object.keys(receiver!).sort()).toEqual(['KEEP_BYTES', 'keepFrom', 'mergePage', 'trimReceived']);
    expect(receiver!.KEEP_BYTES).toEqual({ phone: 8_388_608, web: 1_572_864 });
    const now = new Date(2026, 10, 20, 9).getTime();
    expect(receiver!.keepFrom(now, 'supervisor')).toBe(new Date(2026, 8, 11).getTime());
    expect(receiver!.keepFrom(now, 'employee')).toBe(new Date(2026, 10, 13).getTime());
  });
});

describe('a build that connects', () => {
  it('has none of the preview controls, and no sign-in by a typed name alone', () => {
    const app = build(CONNECTS);
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    setSite(useStore);
    expect(useStore.getState().openAsOwner({ firstName: 'Avery', lastName: 'Quill' })).toMatchObject({ ok: false });
    expect(useStore.getState().signInWithProvider('google', 'Blake', 'Rook')).toMatchObject({ ok: false, error: 'Sign in with your email and password.' });
    expect(useStore.getState().signInWithProvider('apple', 'Avery', 'Quill')).toMatchObject({ ok: false });
    expect(useStore.getState().session).toBeNull();
    // A crew member signs in with a password, clocks in, and cannot move the clock-in by themselves.
    expect(useStore.getState().signUp({ firstName: 'Blake', lastName: 'Rook', email: 'blake@example.com', password: 'haulroad88' })).toEqual({ ok: true });
    const geo = { lat: 1, lng: 1, accuracyM: 6, distanceM: 10, inside: true, source: 'gps' as const };
    const clocked = useStore.getState().clockIn(geo);
    if (!clocked.ok) throw new Error(clocked.error);
    expect(useStore.getState().demoRewindShift(60)).toBeUndefined();
    expect(useStore.getState().editShiftTimes(clocked.shift.id, { clockIn: clocked.shift.clockIn.at - 2 * 3_600_000 }, 'forgot to clock in')).toMatchObject({
      ok: false,
      error: 'Only a supervisor can correct punch times.',
    });
    expect(useStore.getState().shifts[0].clockIn.at).toBe(clocked.shift.clockIn.at);
    // Simulated GPS cannot be turned on.
    useStore.getState().setDemoLocation('at_mine');
    expect(useStore.getState().settings.demoLocation).toBe('gps');
  });

  it('sends to the company the phone connects to, from start-up on, and stops when it is disconnected', async () => {
    const app = build(CONNECTS);
    const pushes = fakeServer();
    const status = () => app.sync.useSyncStatus.getState();
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    useStore.setState({ shifts: shiftsOf(2) });

    // Connected before the app was closed: it sends again as soon as it starts.
    useStore.getState().connectCompany(PIT_A, AVERY);
    const stopSync = app.sync.startSync();
    const stop = app.connection.watchConnection();
    await settle();
    expect(status().server).toBe(true);
    expect(pushes.length).toBeGreaterThan(0);
    expect(pushes.every((p) => p.companyId === 'c-a')).toBe(true);
    expect(status().waiting).toBe(0);

    await app.connection.disconnect();
    expect(useStore.getState().connectedCompany).toBeNull();
    expect(status().server).toBe(false);
    // Signed out of this phone only.
    expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });

    // Connected again, then the device is cleared by a supervisor: it forgets the company and stops sending.
    // With nobody signed in to the app nobody may clear it. The round opens the account of the person the
    // phone's sign-in is for by itself: Avery's own, a supervisor's.
    useStore.getState().signOut();
    signedInAs(AVERY);
    mockAuthEvent('SIGNED_IN', sessionOf(AVERY));
    useStore.getState().connectCompany(PIT_A, AVERY);
    expect(useStore.getState().clearDevice()).toMatchObject({ ok: false });
    await settle();
    expect(status().server).toBe(true);
    expect(signedInName(useStore)).toBe('Avery Quill');
    expect(useStore.getState().clearDevice()).toEqual({ ok: true });
    expect(useStore.getState().connectedCompany).toBeNull();
    expect(status().server).toBe(false);
    // A cleared device that keeps real records starts as a fresh install does: the build's own people and nothing made up.
    expect(useStore.getState().equipment).toEqual([]);
    expect(useStore.getState().employees.map((e) => e.lastName).sort()).toEqual(['Quill', 'Rook']);

    useStore.getState().connectCompany(PIT_A, AVERY);
    stop();
    stopSync();
    expect(status().server).toBe(false);
  });

  it('counts a new record as waiting the moment it is signed, with no signal or before the send', async () => {
    const app = build(CONNECTS);
    fakeServer();
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    setSite(useStore);
    useStore.getState().connectCompany(PIT_A, AVERY);
    const stopSync = app.sync.startSync();
    const stop = app.connection.watchConnection();
    await settle();
    expect(app.sync.useSyncStatus.getState().waiting).toBe(0);
    // The round opened the account of the person the phone's sign-in is for: Avery's own.
    expect(signedInName(useStore)).toBe('Avery Quill');
    useStore.getState().clockIn({ lat: 1, lng: 1, accuracyM: 6, distanceM: 10, inside: true, source: 'gps' });
    // Straight away, not after the few seconds the send waits for.
    expect(app.sync.useSyncStatus.getState().waiting).toBe(1);
    stop();
    stopSync();
  });

  it('stops sending when the account is signed out, says so, and sends again once it signs back in', async () => {
    const app = build(CONNECTS);
    const pushes = fakeServer();
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    setSite(useStore);
    useStore.getState().connectCompany(PIT_A, AVERY);
    const stopSync = app.sync.startSync();
    const stop = app.connection.watchConnection();
    await settle();
    const before = pushes.length;

    // The session is turned down elsewhere, or someone signs out: supabase-js says nobody is signed in.
    signedInAs(null);
    mockAuthEvent('SIGNED_OUT', null);
    await settle();
    expect(app.connection.useServerAccount.getState().account).toBeNull();
    // Signed out of the server is not signed out of the app: the account the round opened, Avery's own, stays open.
    expect(signedInName(useStore)).toBe('Avery Quill');
    useStore.getState().clockIn({ lat: 1, lng: 1, accuracyM: 6, distanceM: 10, inside: true, source: 'gps' });
    await new Promise((r) => setTimeout(r, 3_200));
    const status = app.sync.useSyncStatus.getState();
    expect(status).toMatchObject({ server: true, trouble: 'signed_out', waiting: 1 });
    expect(pushes.length).toBe(before);
    // Nothing goes under the publishable key alone.
    expect(mockRpc.mock.calls.filter(([fn]) => fn === 'push_records')).toHaveLength(before);

    signedInAs(AVERY);
    mockAuthEvent('SIGNED_IN', sessionOf(AVERY));
    await settle();
    expect(pushes.length).toBe(before + 1);
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ trouble: null, waiting: 0 });
    stop();
    stopSync();
  }, 10_000);

  it('sends nothing as another account until the server says it is on the company’s roster', async () => {
    const app = build(CONNECTS);
    const pushes = fakeServer({ companies: [] });
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    useStore.getState().connectCompany(PIT_A, AVERY);
    // Someone else signs in on this phone.
    signedInAs(BLAKE);
    const stopSync = app.sync.startSync();
    const stop = app.connection.watchConnection();
    await settle();
    expect(app.connection.useServerAccount.getState()).toMatchObject({ account: BLAKE, notOnLinked: true });
    expect(pushes).toHaveLength(0);
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ server: true, trouble: 'not_member' });
    // The company and the role shown are still the ones the phone joined with: nothing is taken from this account.
    expect(useStore.getState().connectedCompany).toMatchObject({ userId: AVERY.id, role: 'supervisor' });
    stop();
    stopSync();

    // An account that is on the roster, as crew: the phone sends as it, with its own role.
    const app2 = build(CONNECTS);
    const pushes2 = fakeServer({ companies: [{ ...PIT_A, role: 'employee' }] });
    app2.store.useStore.getState().ensureSeeded();
    app2.store.useStore.setState({ shifts: shiftsOf(1) });
    app2.store.useStore.getState().connectCompany(PIT_A, AVERY);
    const stopSync2 = app2.sync.startSync();
    const stop2 = app2.connection.watchConnection();
    await settle();
    expect(app2.store.useStore.getState().connectedCompany).toMatchObject({ userId: BLAKE.id, email: BLAKE.email, role: 'employee' });
    expect(pushes2.length).toBeGreaterThan(0);
    stop2();
    stopSync2();
  });
});

describe('disconnecting while records are on their way', () => {
  const start = (n: number) => {
    const app = build(CONNECTS);
    const pushes = fakeServer({ hold: true });
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    useStore.setState({ shifts: shiftsOf(n) });
    const stopSync = app.sync.startSync();
    useStore.getState().connectCompany(PIT_A, AVERY);
    const stopLink = app.connection.watchConnection();
    return { app, pushes, useStore, stop: () => (stopLink(), stopSync()) };
  };

  it('sends nothing more to the old company, and aborts the call under way', async () => {
    const { app, pushes, useStore, stop } = start(250);
    await settle();
    expect(pushes).toHaveLength(1);
    const going = app.connection.disconnect();
    await settle();
    expect(pushes[0].signal?.aborted).toBe(true);
    pushes[0].answer();
    await going;
    await settle();
    expect(pushes).toHaveLength(1);
    // The answer that came back late is not noted: the phone does not know what that company kept.
    expect(useStore.getState().synced).toEqual({});
    stop();
  });

  it('never notes what the old company took as being on the new one', async () => {
    const { app, pushes, useStore, stop } = start(150);
    await settle();
    expect(pushes[0].companyId).toBe('c-a');
    const aKeys = pushes[0].keys;
    // Disconnect from A, then connect to B before A's first call answers.
    await app.connection.disconnect();
    signedInAs(AVERY);
    mockAuthEvent('SIGNED_IN', sessionOf(AVERY));
    expect(useStore.getState().connectCompany(PIT_B, AVERY)).toEqual({ ok: true });
    pushes[0].answer();
    await settle();
    expect(useStore.getState().syncedWith).toBe('c-b');
    expect(aKeys.some((k) => k in useStore.getState().synced)).toBe(false);
    // Everything goes to B.
    for (let i = 0; i < 10; i++) {
      pushes.filter((p) => !(p as { done?: boolean }).done).forEach((p) => ((p as { done?: boolean }).done = true, p.answer()));
      await settle();
    }
    const toB = new Set(pushes.filter((p) => p.companyId === 'c-b').flatMap((p) => p.keys));
    expect(aKeys.every((k) => toB.has(k))).toBe(true);
    expect(pushes.filter((p) => p.companyId === 'c-a')).toHaveLength(1);
    expect(app.sync.useSyncStatus.getState().waiting).toBe(0);
    stop();
  });
});

describe('deleting the company sign-in from the phone', () => {
  // Sending and watching stop after each test, passed or not, so a failure leaves no timer running.
  let running: (() => void) | null = null;
  afterEach(() => {
    running?.();
    running = null;
  });
  const deletedOk = () => {
    mockSignInWithPassword.mockResolvedValueOnce({ data: { session: sessionOf(AVERY), user: AVERY }, error: null });
    mockInvoke.mockResolvedValueOnce({ data: { deleted: true, closed: [] }, error: null });
  };
  /** A phone joined to Test Pit A with Avery's own sign-in, sending. */
  async function joinedPhone(shifts = 0) {
    const app = build(CONNECTS);
    const pushes = fakeServer();
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    if (shifts) useStore.setState({ shifts: shiftsOf(shifts) });
    useStore.getState().connectCompany(PIT_A, AVERY);
    const stopSync = app.sync.startSync();
    const stopLink = app.connection.watchConnection();
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      stopLink();
      stopSync();
    };
    running = stop;
    await settle();
    return { app, pushes, useStore, stop };
  }

  it('sends what waits first, deletes the sign-in, and only then stops sending and signs out', async () => {
    const { app, pushes, useStore, stop } = await joinedPhone(2);
    expect(pushes.length).toBeGreaterThan(0);
    expect(app.sync.useSyncStatus.getState().waiting).toBe(0);
    useStore.getState().setJoinAsked({ code: 'ABCD2345', firstName: 'Avery', lastName: 'Quill', accountId: AVERY.id, at: 1 });
    deletedOk();

    expect(await app.connection.deleteMyServerAccount({ password: 'haulroad88' })).toEqual({ ok: true });
    expect(mockSignInWithPassword).toHaveBeenCalledWith({ email: 'avery@example.com', password: 'haulroad88' });
    // The body names nobody: the server deletes the account the session is.
    expect(mockInvoke).toHaveBeenCalledWith('delete-account', expect.objectContaining({ body: {} }));
    expect(mockSignInWithPassword.mock.invocationCallOrder[0]).toBeLessThan(mockInvoke.mock.invocationCallOrder[0]);
    expect(mockInvoke.mock.invocationCallOrder[0]).toBeLessThan(mockSignOut.mock.invocationCallOrder[0]);
    expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(useStore.getState().connectedCompany).toBeNull();
    expect(useStore.getState().joinAsked).toBeNull();
    expect(app.sync.useSyncStatus.getState().server).toBe(false);

    // Nothing more goes anywhere: a punch made now stays on the phone.
    const sent = pushes.length;
    useStore.setState({ shifts: [...useStore.getState().shifts, ...shiftsOf(3).slice(2)] });
    await app.sync.syncNow();
    await settle();
    expect(pushes.length).toBe(sent);
    stop();
  });

  it('deletes a passcode sign-in with its passcode, never a password, and only then stops sending and signs out', async () => {
    // Blake signed in with the company's code, his name and a passcode: crew-auth made his account.
    const blakeUser = { ...BLAKE, app_metadata: { provider: 'email', sign_in: 'passcode' } };
    signedInAs(blakeUser);
    const app = build(CONNECTS);
    fakeServer({ companies: [{ ...PIT_A, role: 'employee' }] });
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    useStore.getState().connectCompany({ ...PIT_A, role: 'employee' }, BLAKE);
    const stopSync = app.sync.startSync();
    const stopLink = app.connection.watchConnection();
    running = () => (stopLink(), stopSync());
    await settle();
    // A passcode account's address on the server is a hidden one: the phone is never handed it.
    expect(app.connection.useServerAccount.getState().account).toEqual({ id: BLAKE.id, email: '', kind: 'passcode' });
    expect(app.sync.useSyncStatus.getState().server).toBe(true);
    const fresh = { access_token: 'a-fresh', refresh_token: 'r-fresh', expires_at: 1_795_000_000, user_id: BLAKE.id };
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'signed_in', session: fresh }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    mockSetSession.mockResolvedValueOnce({ data: { user: blakeUser, session: { access_token: 'a-fresh', refresh_token: 'r-fresh', user: blakeUser } }, error: null });
    mockInvoke.mockResolvedValueOnce({ data: { deleted: true, closed: [] }, error: null });

    expect(await app.connection.deleteMyServerAccount({ passcode: '582039' })).toEqual({ ok: true });
    // The passcode went to crew-auth, for the account signed in here; no password went anywhere.
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://example.supabase.co/functions/v1/crew-auth');
    expect(JSON.parse(String(init.body))).toEqual({ action: 'confirm', passcode: '582039' });
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer a');
    expect(mockSignInWithPassword).not.toHaveBeenCalled();
    expect(mockSetSession).toHaveBeenCalledWith({ access_token: 'a-fresh', refresh_token: 'r-fresh' });
    expect(mockInvoke).toHaveBeenCalledWith('delete-account', expect.objectContaining({ body: {} }));
    expect(mockInvoke.mock.invocationCallOrder[0]).toBeLessThan(mockSignOut.mock.invocationCallOrder[0]);
    expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(useStore.getState().connectedCompany).toBeNull();
    expect(app.sync.useSyncStatus.getState().server).toBe(false);
  });

  it('calls nothing while records wait to reach the company, and says so', async () => {
    const { app, useStore, stop } = await joinedPhone();
    app.sync.useSyncStatus.setState({ online: false });
    // Two punches made with no signal.
    useStore.setState({ shifts: shiftsOf(2) });
    const result = await app.connection.deleteMyServerAccount({ password: 'haulroad88' });
    expect(result).toEqual({
      ok: false,
      reason: 'waiting',
      error: '2 records have not reached Test Pit A yet. They are sent before your company sign-in is deleted, so the company has them. This needs signal.',
    });
    expect(mockSignInWithPassword).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(useStore.getState().connectedCompany).not.toBeNull();
    stop();
  });

  it('needs signal with nothing waiting, and calls nothing without it', async () => {
    const { app, stop } = await joinedPhone();
    app.sync.useSyncStatus.setState({ online: false });
    expect(await app.connection.deleteMyServerAccount({ password: 'haulroad88' })).toMatchObject({ ok: false, reason: 'no_signal' });
    expect(mockInvoke).not.toHaveBeenCalled();
    stop();
  });

  it('changes nothing on the phone when the server says no', async () => {
    const { app, useStore, stop } = await joinedPhone();
    mockSignInWithPassword.mockResolvedValueOnce({ data: { session: sessionOf(AVERY), user: AVERY }, error: null });
    mockInvoke.mockResolvedValueOnce({
      data: null,
      error: { name: 'FunctionsHttpError', context: { status: 409, json: async () => ({ error: 'last_supervisor', companies: [{ id: 'c-a', name: 'Test Pit A', successors: [] }] }) } },
    });
    expect(await app.connection.deleteMyServerAccount({ password: 'haulroad88' })).toEqual({
      ok: false,
      reason: 'last_supervisor',
      error: 'Test Pit A has no other supervisor now. Finish on the office dashboard.',
    });
    expect(useStore.getState().connectedCompany).toMatchObject({ id: 'c-a', userId: AVERY.id });
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(app.sync.useSyncStatus.getState().server).toBe(true);
    stop();
  });

  it('deletes the sign-in of a phone that never joined, and signs it out', async () => {
    const app = build(CONNECTS);
    fakeServer();
    app.store.useStore.getState().ensureSeeded();
    const stopLink = app.connection.watchConnection();
    running = stopLink;
    await settle();
    expect(app.connection.useServerAccount.getState().account).toEqual({ ...AVERY, kind: 'email' });
    deletedOk();
    expect(await app.connection.deleteMyServerAccount({ password: 'haulroad88' })).toEqual({ ok: true });
    expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(app.connection.useServerAccount.getState().account).toBeNull();
    stopLink();
  });

  it('says the phone is signing out while it lets go of a sign-in or disconnects, so nothing connects it again meanwhile', async () => {
    const { app, stop } = await joinedPhone();
    const seen: boolean[] = [];
    const note = async () => {
      seen.push(app.connection.useServerAccount.getState().signingOut);
      return { error: null };
    };
    mockSignOut.mockImplementationOnce(note).mockImplementationOnce(note);
    await app.connection.forgetDeletedSignIn(AVERY.id);
    signedInAs(AVERY);
    mockAuthEvent('SIGNED_IN', sessionOf(AVERY));
    await app.connection.disconnect();
    expect(seen).toEqual([true, true]);
    expect(app.connection.useServerAccount.getState().signingOut).toBe(false);
    stop();
  });

  it('waits for a round under way, and the one after it, before it deletes', async () => {
    const app = build(CONNECTS);
    const pushes = fakeServer({ hold: true });
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    useStore.getState().connectCompany(PIT_A, AVERY);
    const stopSync = app.sync.startSync();
    const stopLink = app.connection.watchConnection();
    running = () => (stopLink(), stopSync());
    await settle();
    useStore.setState({ shifts: shiftsOf(1) });
    void app.sync.syncNow();
    await settle();
    expect(pushes).toHaveLength(1);
    // Made while that round was sending: the round after it sends it.
    useStore.setState({ shifts: shiftsOf(2) });
    deletedOk();
    const going = app.connection.deleteMyServerAccount({ password: 'haulroad88' });
    pushes[0].answer();
    await settle();
    expect(pushes).toHaveLength(2);
    pushes[1].answer();
    expect(await going).toEqual({ ok: true });
    expect(mockInvoke).toHaveBeenCalledWith('delete-account', expect.objectContaining({ body: {} }));
  });

  it('lets go of a sign-in the server deleted already, without asking it anything', async () => {
    const { app, useStore, stop } = await joinedPhone();
    await app.connection.forgetDeletedSignIn(AVERY.id);
    expect(useStore.getState().connectedCompany).toBeNull();
    expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(mockInvoke).not.toHaveBeenCalled();
    stop();
  });

  it('has nothing to delete from in a build with no server', async () => {
    const app = build({ ...SERVER_ENV, EXPO_PUBLIC_ROSTER: ROSTER });
    expect(app.connection.server).toBeNull();
    expect(await app.connection.deleteMyServerAccount({ password: 'haulroad88' })).toMatchObject({ ok: false, reason: 'no_server' });
    expect(mockSignInWithPassword).not.toHaveBeenCalled();
  });
});

describe('signing out of this phone', () => {
  // One person per phone: signing out empties the phone, so it waits until everything on it has reached the
  // company, and only then signs out of the server. Avery Quill and Blake Rook are made up.
  let running: (() => void) | null = null;
  afterEach(() => {
    running?.();
    running = null;
  });
  /** Avery's own phone: joined to Test Pit A with Avery's sign-in, sending, and Avery's account opened by a round. */
  async function averysPhone(shifts = 0) {
    const app = build(CONNECTS);
    const pushes = fakeServer();
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    if (shifts) useStore.setState({ shifts: shiftsOf(shifts) });
    useStore.getState().connectCompany(PIT_A, AVERY);
    const stopSync = app.sync.startSync();
    const stopLink = app.connection.watchConnection();
    running = () => (stopLink(), stopSync());
    await settle();
    expect(signedInName(useStore)).toBe('Avery Quill');
    return { app, pushes, useStore };
  }

  it('is refused while anything is unsent, with everything that holds it up, and signs nothing out', async () => {
    const { app, useStore } = await averysPhone();
    app.sync.useSyncStatus.setState({ online: false });
    // On the clock, and two records made with no signal.
    const me = useStore.getState().session!.employeeId;
    const open = { id: 'sh-open', employeeId: me, clockIn: { at: Date.now() - 3_600_000 }, lunches: [], breaks: [] };
    useStore.setState({ shifts: [...shiftsOf(2), open] });
    const before = { session: useStore.getState().session, linked: useStore.getState().connectedCompany, shifts: useStore.getState().shifts };

    const done = await app.connection.signOutOfPhone();
    expect(done).toEqual({
      ok: false,
      reason: 'no_signal',
      error: 'Clock out first. You are on the clock. Clock out, then sign out.',
      blockers: [
        { kind: 'on_clock', title: 'Clock out first', body: 'You are on the clock. Clock out, then sign out.', action: 'clock' },
        { kind: 'waiting', title: '3 records have not reached Test Pit A yet', body: 'They are sent before this phone is signed out, so the company has them. This needs signal.', action: 'send' },
      ],
      warnings: [],
    });
    expect({ session: useStore.getState().session, linked: useStore.getState().connectedCompany, shifts: useStore.getState().shifts }).toEqual(before);
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(app.connection.useServerAccount.getState()).toMatchObject({ account: { ...AVERY, kind: 'email' }, signingOut: false });
  });

  it('sends what waits first, then empties the phone, and only then signs out of the server', async () => {
    const { app, pushes, useStore } = await averysPhone();
    app.sync.useSyncStatus.setState({ online: false });
    useStore.setState({ shifts: shiftsOf(2) });
    app.sync.useSyncStatus.setState({ online: true });
    const sent = pushes.length;
    // While the server's sign-out is under way, the phone says it is signing out, so nothing finds the company again meanwhile.
    let signingOutThen: boolean | null = null;
    mockSignOut.mockImplementationOnce(async () => {
      signingOutThen = app.connection.useServerAccount.getState().signingOut;
      return { error: null };
    });

    expect(await app.connection.signOutOfPhone()).toEqual({ ok: true });
    expect(pushes.length).toBeGreaterThan(sent);
    const pushed = mockRpc.mock.invocationCallOrder[mockRpc.mock.calls.map(([fn]) => fn).lastIndexOf('push_records')];
    expect(pushed).toBeLessThan(mockSignOut.mock.invocationCallOrder[0]);
    expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(signingOutThen).toBe(true);
    // Empty, as a new phone starts: nobody signed in, no account, no records and no company.
    expect(useStore.getState()).toMatchObject({ session: null, accounts: [], shifts: [], connectedCompany: null, syncedWith: null, receiving: null });
    expect(app.connection.useServerAccount.getState()).toMatchObject({ account: null, signingOut: false });
    expect(app.sync.useSyncStatus.getState().server).toBe(false);
  });

  it('with nobody’s account open, signs out of the server and keeps what the phone holds', async () => {
    const app = build(CONNECTS);
    fakeServer({ companies: [] });
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    useStore.setState({ shifts: shiftsOf(2) });
    // Joined with Avery's sign-in, and nobody's account open yet.
    useStore.getState().connectCompany(PIT_A, AVERY);
    expect(useStore.getState().session).toBeNull();
    expect(await app.connection.signOutOfPhone()).toEqual({ ok: true });
    expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(useStore.getState().connectedCompany).toBeNull();
    expect(useStore.getState().shifts).toHaveLength(2);
  });

  it('waits for a round under way, and the one after it, before it decides', async () => {
    const app = build(CONNECTS);
    const pushes = fakeServer({ hold: true });
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    useStore.getState().connectCompany(PIT_A, AVERY);
    const stopSync = app.sync.startSync();
    const stopLink = app.connection.watchConnection();
    running = () => (stopLink(), stopSync());
    await settle();
    expect(signedInName(useStore)).toBe('Avery Quill');
    // A round is sending a record; another is made meanwhile, which the round after it sends.
    useStore.setState({ shifts: shiftsOf(1) });
    void app.sync.syncNow();
    await settle();
    expect(pushes).toHaveLength(1);
    useStore.setState({ shifts: shiftsOf(2) });
    const going = app.connection.signOutOfPhone();
    pushes[0].answer();
    await settle();
    expect(pushes).toHaveLength(2);
    expect(pushes[1].keys).toEqual(['shift:sh-1']);
    pushes[1].answer();
    expect(await going).toEqual({ ok: true });
    expect(useStore.getState()).toMatchObject({ session: null, shifts: [], connectedCompany: null });
  });

  it('on a phone joined to no company, closes the account open here and signs out of the server, and keeps what the phone holds', async () => {
    const app = build(CONNECTS);
    fakeServer({ companies: [] });
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    // An account made on this phone before it was ever joined, and two records made with it.
    expect(useStore.getState().signUp({ firstName: 'Blake', lastName: 'Rook', email: 'blake@example.com', password: 'haulroad88' })).toEqual({ ok: true });
    useStore.setState({ shifts: shiftsOf(2) });
    const stopLink = app.connection.watchConnection();
    running = stopLink;
    await settle();
    expect(app.connection.useServerAccount.getState().account).toEqual({ ...AVERY, kind: 'email' });
    let signingOutThen: boolean | null = null;
    mockSignOut.mockImplementationOnce(async () => {
      signingOutThen = app.connection.useServerAccount.getState().signingOut;
      return { error: null };
    });

    expect(await app.connection.signOutOfPhone()).toEqual({ ok: true });
    expect(signingOutThen).toBe(true);
    expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(useStore.getState().session).toBeNull();
    expect(useStore.getState().accounts.map((a) => a.email)).toEqual(['blake@example.com']);
    expect(useStore.getState().shifts).toHaveLength(2);
    expect(app.connection.useServerAccount.getState()).toMatchObject({ account: null, signingOut: false });
  });

  it('runs once for two taps', async () => {
    const { app } = await averysPhone();
    const [first, second] = [app.connection.signOutOfPhone(), app.connection.signOutOfPhone()];
    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  it('has nothing to sign out of in a build with no server', async () => {
    const app = build({ ...SERVER_ENV, EXPO_PUBLIC_ROSTER: ROSTER });
    expect(await app.connection.signOutOfPhone()).toMatchObject({ ok: false, reason: 'no_server' });
  });
});

describe('a crew member’s passcode sign-in', () => {
  // Blake signs in with the company code, his name and a passcode. Supabase Auth holds a hidden address for
  // the account, which the phone is never handed. Made up, like everyone here.
  const HIDDEN = 'crew-0a1b2c3d@crew.example.test';
  const blakeUser = { id: BLAKE.id, email: HIDDEN, app_metadata: { provider: 'email', sign_in: 'passcode' } };
  let running: (() => void) | null = null;
  afterEach(() => {
    running?.();
    running = null;
  });
  async function blakesPhone() {
    signedInAs(blakeUser);
    const app = build(CONNECTS);
    fakeServer({ companies: [{ ...PIT_A, role: 'employee' }] });
    const { useStore } = app.store;
    useStore.getState().ensureSeeded();
    const stopLink = app.connection.watchConnection();
    const stopSync = app.sync.startSync();
    running = () => (stopLink(), stopSync());
    await settle();
    return { app, useStore };
  }

  it('is never held on the phone by its hidden address', async () => {
    const { app, useStore } = await blakesPhone();
    const account = app.connection.useServerAccount.getState().account!;
    expect(account).toEqual({ id: BLAKE.id, email: '', kind: 'passcode' });
    // Connected as the company sign-in screen connects it, and a round read the company's records.
    expect(useStore.getState().connectCompany({ ...PIT_A, role: 'employee' }, account)).toEqual({ ok: true });
    await settle();
    expect(signedInName(useStore)).toBe('Blake Rook');
    const kept = useStore.persist.getOptions().partialize!(useStore.getState());
    expect(JSON.stringify(kept)).not.toContain(HIDDEN);
    expect(JSON.stringify(app.connection.useServerAccount.getState())).not.toContain(HIDDEN);
  });

  it('is deleted with its passcode only, and an email sign-in with its password only, saying so in plain words', async () => {
    const { app } = await blakesPhone();
    const passcodeOnly = await app.connection.deleteMyServerAccount({ password: 'haulroad88' });
    expect(passcodeOnly).toEqual({ ok: false, reason: 'wrong_secret', error: 'This sign-in uses a passcode. Enter your passcode to delete it.' });
    expect(mockSignInWithPassword).not.toHaveBeenCalled();

    signedInAs(AVERY);
    mockAuthEvent('SIGNED_IN', sessionOf(AVERY));
    await settle();
    expect(app.connection.useServerAccount.getState().account).toEqual({ ...AVERY, kind: 'email' });
    expect(await app.connection.deleteMyServerAccount({ passcode: '582039' })).toEqual({
      ok: false,
      reason: 'wrong_secret',
      error: 'This sign-in uses an email and a password. Enter the password to delete it.',
    });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});
