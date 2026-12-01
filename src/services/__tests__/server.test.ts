import type { SupabaseClient } from '@supabase/supabase-js';

import { missingRead, SEND_TIMEOUT_MS, SYNC_KINDS, type Change } from '../../domain/sync';

// A made-up project: no request leaves the test.
jest.mock('../../config', () => ({ SERVER: { url: 'https://example.supabase.co', key: 'sb_publishable_test' } }));

const mockRpc = jest.fn();
const mockAuth = {
  signInWithPassword: jest.fn(),
  signUp: jest.fn(),
  signOut: jest.fn(),
  getSession: jest.fn(),
  setSession: jest.fn(),
  onAuthStateChange: jest.fn(),
  startAutoRefresh: jest.fn(),
  stopAutoRefresh: jest.fn(),
  resend: jest.fn(),
  getUser: jest.fn(),
};
/** supabase-js's edge function client: invoke(name, options). */
const mockInvoke = jest.fn();
/** A read of one table: each call of the chain is noted, and the read answers with `mockTable`'s answer. */
const mockReads: { table: string; calls: [string, unknown[]][]; signal?: AbortSignal }[] = [];
let mockTable: (table: string) => { data: unknown; error: unknown; status?: number } = () => ({ data: null, error: null });
const mockFrom = jest.fn((table: string) => {
  const read: (typeof mockReads)[number] = { table, calls: [] };
  mockReads.push(read);
  const chain: Record<string, unknown> = {};
  for (const step of ['select', 'eq', 'maybeSingle']) chain[step] = (...args: unknown[]) => (read.calls.push([step, args]), chain);
  chain.abortSignal = (signal: AbortSignal) => ((read.signal = signal), chain);
  chain.then = (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) => Promise.resolve(mockTable(table)).then(ok, fail);
  return chain;
});
/** The stand-in client the tests talk to, but for the one that runs supabase-js itself. */
const fakeClient = (..._args: unknown[]) => ({ rpc: mockRpc, auth: mockAuth, from: mockFrom, functions: { invoke: mockInvoke } });
const mockCreateClient = jest.fn<unknown, unknown[]>(fakeClient);
jest.mock('@supabase/supabase-js', () => ({ createClient: (...args: unknown[]) => mockCreateClient(...args) }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const server = require('../server') as typeof import('../server');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { safeStorage } = require('../storage') as typeof import('../storage');

/**
 * The phone's own requests that do not go through the stand-in client: the crew-auth function's, and
 * supabase-js's in the test that runs it. Every one is answered here; none leaves the test.
 */
const realFetch = globalThis.fetch;
const mockFetch = jest.fn<Promise<Response>, [string, RequestInit]>();
beforeEach(() => {
  mockFetch.mockReset();
  globalThis.fetch = mockFetch as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});
/** An answer as fetch hands it back. */
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
/** A request the phone sent: where, how, its headers and its body. */
function sent(n = 0) {
  const [url, init] = mockFetch.mock.calls[n];
  return { url, method: init.method, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) as unknown, signal: init.signal };
}

// This project has no Node types, so the file system is asked for by name with the calls used here.
type Entry = { name: string; isDirectory(): boolean };
const fs = jest.requireActual<{ readdirSync(dir: string, o: { withFileTypes: true }): Entry[]; readFileSync(file: string, encoding: 'utf8'): string }>('fs');
const here = expect.getState().testPath ?? '';
const root = here.slice(0, here.search(/[\\/]src[\\/]/));
const src = `${root}/src`;

const change = (key: string, rev: string, record: unknown = { id: key }): Change => {
  const [kind, id] = key.split(':');
  return { key, kind: kind as Change['kind'], id, rev, record };
};

/** What supabase-js tells the client's listener, the way it would. */
let authEvent: (event: string, session: unknown) => void = () => undefined;
const unsubscribe = jest.fn();
const AVERY = { id: 'u-avery', email: 'avery@example.com' };
/** Avery's account as the phone has it: one that signs in with email. */
const AVERY_ACCOUNT = { ...AVERY, kind: 'email' as const };
const sessionOf = (user: { id: string; email: string }) => ({ access_token: 'a', refresh_token: 'r', user });
const offline = { name: 'AuthRetryableFetchError', message: 'Failed to fetch', status: 0 };
/**
 * A crew member's account, as crew-auth makes it: a hidden address nobody sees or types, and the mark
 * in app_metadata, which only the server can write.
 */
const SAM_USER = {
  id: 'u-sam',
  aud: 'authenticated',
  email: 'crew-5f0c8e2a9b7d4c1e8a6f3b2d1c0e9f8a@crew.minemuster.com',
  app_metadata: { provider: 'email', providers: ['email'], sign_in: 'passcode' },
  user_metadata: {},
};
/** Sam's account, as the app has it: a passcode account's hidden address never reaches it. */
const SAM = { id: 'u-sam', email: '', kind: 'passcode' as const };
/** Avery's account as Supabase Auth answers it. */
const AVERY_USER = { ...AVERY, aud: 'authenticated', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {} };
const UNREACHABLE = 'The company server could not be reached. Check your signal and try again.';

// supabase-js itself, not the stand-in, for the tests that need what it does.
const actual = jest.requireActual<typeof import('@supabase/supabase-js')>('@supabase/supabase-js');
const base64url = (text: string) => btoa(text).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
/** An access token as Supabase Auth makes one. The phone only reads what is in it (whose, and until when); the server checks it. */
const token = (sub: string, exp: number) => `${[{ alg: 'HS256', typ: 'JWT' }, { sub, exp, role: 'authenticated' }].map((part) => base64url(JSON.stringify(part))).join('.')}.c2lnbmVk`;
/** The app started again: nothing of it is left in memory, and the phone's storage is as it was. */
function restartedApp(): typeof import('../server') {
  let app: typeof import('../server') | undefined;
  jest.isolateModules(() => {
    app = require('../server');
  });
  return app!;
}
/** Let the app run, in the test's own time, until `done`: supabase-js's retries and its refresh ticker go off as they would. */
async function runUntil(done: () => boolean, limitMs = 5 * 60_000) {
  for (let ran = 0; !done() && ran < limitMs; ran += 1_000) await jest.advanceTimersByTimeAsync(1_000);
}
async function settled<T>(promise: Promise<T>): Promise<T> {
  let over = false;
  promise.then(
    () => (over = true),
    () => (over = true),
  );
  await runUntil(() => over);
  return promise;
}
/** What became of a call so far, read without waiting on it. */
function watch<T>(promise: Promise<T>) {
  const seen: { outcome?: 'answered' | 'failed'; value?: unknown } = {};
  promise.then(
    (value) => Object.assign(seen, { outcome: 'answered', value }),
    (error) => Object.assign(seen, { outcome: 'failed', value: error }),
  );
  return seen;
}
/**
 * A request whose answer never comes, as on Android with one bar of signal: OkHttp waits with no time
 * limit, so it ends only when it is stopped.
 */
const noAnswer = (_url: string, init?: RequestInit) =>
  new Promise<Response>((_answer, fail) => {
    const stopped = () => fail(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
    if (init?.signal?.aborted) stopped();
    else init?.signal?.addEventListener('abort', stopped);
  });

beforeEach(() => {
  mockRpc.mockReset();
  mockInvoke.mockReset();
  Object.values(mockAuth).forEach((f) => f.mockReset());
  unsubscribe.mockReset();
  mockAuth.onAuthStateChange.mockImplementation((cb: (event: string, session: unknown) => void) => {
    authEvent = cb;
    return { data: { subscription: { unsubscribe } } };
  });
  mockAuth.getSession.mockResolvedValue({ data: { session: sessionOf(AVERY) }, error: null });
});

describe('the client', () => {
  it('keeps the session on the phone and never looks for one in a link', async () => {
    mockRpc.mockResolvedValue({ data: [], error: null });
    await server.myCompanies();
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    const [url, key, options] = mockCreateClient.mock.calls[0] as [string, string, { auth: Record<string, unknown>; global?: { fetch?: unknown } }];
    expect(url).toBe('https://example.supabase.co');
    expect(key).toBe('sb_publishable_test');
    expect(options.auth).toMatchObject({ persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'minemuster-server-session' });
    // Every request it makes (signing in, refreshing, the server's functions and tables) has a time limit.
    expect(typeof server.timedFetch).toBe('function');
    expect(options.global?.fetch).toBe(server.timedFetch);
    // The session goes into the app's own storage and comes back out of it.
    const storage = options.auth.storage as { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void>; removeItem(k: string): Promise<void> };
    await storage.setItem('k', 'v');
    expect(await storage.getItem('k')).toBe('v');
    await storage.removeItem('k');
    expect(await storage.getItem('k')).toBeNull();
  });
});

describe('the account', () => {
  it('signs in with the email in lower case, and says when it does not match', async () => {
    mockAuth.signInWithPassword.mockResolvedValueOnce({ data: { session: sessionOf(AVERY) }, error: null });
    expect(await server.signIn(' Avery@Example.com ', 'haulroad88')).toEqual({ ok: true, account: AVERY_ACCOUNT });
    expect(mockAuth.signInWithPassword).toHaveBeenCalledWith({ email: 'avery@example.com', password: 'haulroad88' });
    mockAuth.signInWithPassword.mockResolvedValueOnce({ data: { session: null }, error: { code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' } });
    expect(await server.signIn('avery@example.com', 'wrong')).toEqual({ ok: false, error: 'That email and password do not match an account. Check the spelling, or tap Forgot password.' });
    mockAuth.signInWithPassword.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await server.signIn('avery@example.com', 'haulroad88')).toMatchObject({ ok: false, error: expect.stringMatching(/could not be reached/) });
  });

  it('signs out of this phone only, and takes the session off the phone even with no signal', async () => {
    await server.myCompanies().catch(() => undefined);
    const heard: (string | null)[] = [];
    const stop = server.onAccountChange((account) => heard.push(account?.email ?? null));
    await new Promise((r) => setTimeout(r, 0));
    await safeStorage.setItem('minemuster-server-session', JSON.stringify(sessionOf(AVERY)));
    await safeStorage.setItem('minemuster-server-session-user', '{}');
    await safeStorage.setItem('us-mine-crew-records', '{"kept":true}');
    // No signal and an expired session: supabase-js answers with an error, signs nothing out and keeps the session.
    mockAuth.signOut.mockResolvedValueOnce({ error: offline });
    await server.signOut();
    expect(mockAuth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(await safeStorage.getItem('minemuster-server-session')).toBeNull();
    expect(await safeStorage.getItem('minemuster-server-session-user')).toBeNull();
    // Nothing else of the app's is touched.
    expect(await safeStorage.getItem('us-mine-crew-records')).toBe('{"kept":true}');
    // Everyone listening hears that nobody is signed in, and the client that held the session is let go.
    expect(heard).toEqual(['avery@example.com', null]);
    expect(unsubscribe).toHaveBeenCalled();
    expect(mockAuth.stopAutoRefresh).toHaveBeenCalled();
    const made = mockCreateClient.mock.calls.length;
    mockRpc.mockResolvedValue({ data: [], error: null });
    await server.myCompanies();
    expect(mockCreateClient.mock.calls.length).toBe(made + 1);
    // A sign-out that throws is no different.
    mockAuth.signOut.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await safeStorage.setItem('minemuster-server-session', '{}');
    await expect(server.signOut()).resolves.toBeUndefined();
    expect(await safeStorage.getItem('minemuster-server-session')).toBeNull();
    stop();
  });

  it('takes the session off the phone when the server does not answer the sign-out, and the client let go puts nothing back', async () => {
    const KEY = 'minemuster-server-session';
    type Kept = { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void>; removeItem(k: string): Promise<void> };
    const storageOf = (n: number) => (mockCreateClient.mock.calls[n] as [string, string, { auth: { storage: Kept } }])[2].auth.storage;
    mockRpc.mockResolvedValue({ data: [], error: null });
    await server.myCompanies();
    const held = storageOf(mockCreateClient.mock.calls.length - 1);
    const heard: (string | null)[] = [];
    const stop = server.onAccountChange((account) => heard.push(account?.email ?? null));
    await new Promise((r) => setTimeout(r, 0));
    await safeStorage.setItem(KEY, JSON.stringify(sessionOf(AVERY)));
    jest.useFakeTimers();
    try {
      // The sign-out goes, and its answer never comes: signal that stops halfway.
      mockAuth.signOut.mockImplementationOnce(() => new Promise(() => undefined));
      const going = watch(server.signOut());
      await jest.advanceTimersByTimeAsync(server.SIGN_OUT_WAIT_MS - 1);
      expect(going.outcome).toBeUndefined();
      expect(mockAuth.signOut).toHaveBeenCalledWith({ scope: 'local' });
      // It is waited for only so long: the session is taken off the phone all the same.
      await jest.advanceTimersByTimeAsync(1);
      expect(going.outcome).toBe('answered');
      expect(await safeStorage.getItem(KEY)).toBeNull();
      expect(heard).toEqual(['avery@example.com', null]);
      expect(mockAuth.stopAutoRefresh).toHaveBeenCalled();
      expect(unsubscribe).toHaveBeenCalled();
      // What the client let go still had under way (that sign-out, or a refresh), answered late, can neither
      // put the session back on the phone nor take off one kept since.
      await held.setItem(KEY, JSON.stringify(sessionOf(AVERY)));
      expect(await safeStorage.getItem(KEY)).toBeNull();
      await safeStorage.setItem(KEY, 'kept since');
      await held.removeItem(KEY);
      expect(await held.getItem(KEY)).toBeNull();
      expect(await safeStorage.getItem(KEY)).toBe('kept since');
      // The next client keeps the session as before.
      await server.myCompanies();
      const next = storageOf(mockCreateClient.mock.calls.length - 1);
      expect(next).not.toBe(held);
      expect(await next.getItem(KEY)).toBe('kept since');
    } finally {
      jest.useRealTimers();
      stop();
      await safeStorage.removeItem(KEY);
    }
  });

  it('hears who is signed in, straight away and when it changes, until told to stop', async () => {
    await server.myCompanies().catch(() => undefined);
    const heard: (string | null)[] = [];
    const stop = server.onAccountChange((account) => heard.push(account?.email ?? null));
    await new Promise((r) => setTimeout(r, 0));
    // The first reading is the phone's own; supabase-js's is not taken, since with no signal it says nobody.
    authEvent('INITIAL_SESSION', null);
    authEvent('SIGNED_OUT', null);
    authEvent('SIGNED_IN', sessionOf({ id: 'u-blake', email: 'blake@example.com' }));
    stop();
    authEvent('SIGNED_IN', sessionOf({ id: 'u-late', email: 'late@example.com' }));
    expect(heard).toEqual(['avery@example.com', null, 'blake@example.com']);
  });

  it('counts a session it cannot refresh with no signal as still signed in', async () => {
    await safeStorage.setItem('minemuster-server-session', JSON.stringify(sessionOf(AVERY)));
    mockAuth.getSession.mockResolvedValue({ data: { session: null }, error: offline });
    const heard: unknown[] = [];
    const stop = server.onAccountChange((account) => heard.push(account));
    await new Promise((r) => setTimeout(r, 0));
    expect(heard).toEqual([AVERY_ACCOUNT]);
    stop();
    // A session the server turned down is gone: nobody is signed in.
    mockAuth.getSession.mockResolvedValue({ data: { session: null }, error: { name: 'AuthApiError', code: 'refresh_token_not_found', status: 400 } });
    const later: unknown[] = [];
    const stop2 = server.onAccountChange((account) => later.push(account));
    await new Promise((r) => setTimeout(r, 0));
    expect(later).toEqual([null]);
    stop2();
    await safeStorage.removeItem('minemuster-server-session');
  });
});

describe('crew sign-in by passcode', () => {
  afterEach(() => jest.useRealTimers());

  it('crewAuth posts JSON with no Origin and answers unreachable after 30 seconds', async () => {
    jest.useFakeTimers();
    // An answer that never comes.
    mockFetch.mockImplementationOnce(() => new Promise<Response>(() => undefined));
    let answer: unknown = 'none yet';
    void server.crewAuth('sign_in', { code: 'ABCD2345', first_name: 'Sam', last_name: 'Ortiz', passcode: '582039' }).then((a) => (answer = a));
    await jest.advanceTimersByTimeAsync(29_999);
    expect(answer).toBe('none yet');
    const asked = sent();
    expect(asked).toMatchObject({ url: 'https://example.supabase.co/functions/v1/crew-auth', method: 'POST' });
    // The action and exactly the fields given, under the server's own names: crew-auth turns down any other.
    expect(asked.body).toEqual({ action: 'sign_in', code: 'ABCD2345', first_name: 'Sam', last_name: 'Ortiz', passcode: '582039' });
    expect(asked.headers.get('content-type')).toBe('application/json');
    expect(asked.headers.get('apikey')).toBe('sb_publishable_test');
    // No Origin, which crew-auth turns down as a web page's; and no bearer, since none was given.
    expect(asked.headers.has('origin')).toBe(false);
    expect(asked.headers.has('authorization')).toBe(false);
    expect(asked.signal?.aborted).toBe(false);
    // Thirty seconds and no answer: the request is aborted, and the server could not be reached.
    await jest.advanceTimersByTimeAsync(1);
    expect(answer).toEqual({ kind: 'unreachable' });
    expect(asked.signal?.aborted).toBe(true);
    jest.useRealTimers();

    // The passcode of the account signed in here is confirmed with that account's own token as the bearer.
    mockFetch.mockResolvedValueOnce(reply(200, { status: 'wrong', tries_left: 4 }));
    expect(await server.crewAuth('confirm', { passcode: '582039' }, 'a-sam')).toEqual({ kind: 'wrong', triesLeft: 4 });
    expect(sent(1).body).toEqual({ action: 'confirm', passcode: '582039' });
    expect(sent(1).headers.get('authorization')).toBe('Bearer a-sam');
    expect(sent(1).headers.has('origin')).toBe(false);
    // What crew-auth answers is read by its status and its body; with no signal, it could not be reached.
    mockFetch.mockResolvedValueOnce(reply(200, { status: 'company', name: 'Test Pit A', state: 'NV' }));
    expect(await server.crewAuth('lookup', { code: 'ABCD2345' })).toEqual({ kind: 'company', name: 'Test Pit A', state: 'NV' });
    expect(sent(2).body).toEqual({ action: 'lookup', code: 'ABCD2345' });
    mockFetch.mockResolvedValueOnce(reply(410, { error: 'already_deleted', message: 'This sign-in is deleted already.' }));
    expect(await server.crewAuth('confirm', { passcode: '582039' }, 'a-sam')).toEqual({ kind: 'already_deleted' });
    mockFetch.mockResolvedValueOnce(new Response('<html>Bad gateway</html>', { status: 502 }));
    expect(await server.crewAuth('lookup', { code: 'ABCD2345' })).toEqual({ kind: 'server', message: expect.stringMatching(/HTTP 502/) });
    mockFetch.mockRejectedValueOnce(new TypeError('Network request failed'));
    expect(await server.crewAuth('lookup', { code: 'ABCD2345' })).toEqual({ kind: 'unreachable' });
  });

  it('crewAuth takes each action’s own fields, under the server’s names, and no other', () => {
    // Each ask below is a compile error, which `npm run typecheck` holds: it fails on any of these lines
    // that is not one. None is ever sent, since nothing calls the function that holds them.
    const neverSent = () => [
      // @ts-expect-error A camelCase name: crew-auth takes first_name and last_name.
      server.crewAuth('sign_in', { code: 'ABCD2345', firstName: 'Sam', lastName: 'Ortiz', passcode: '582039' }),
      // @ts-expect-error A field left out: signing in takes the passcode too.
      server.crewAuth('sign_in', { code: 'ABCD2345', first_name: 'Sam', last_name: 'Ortiz' }),
      // @ts-expect-error A field too many: a lookup takes the code alone.
      server.crewAuth('lookup', { code: 'ABCD2345', passcode: '582039' }),
      // @ts-expect-error Another action's fields: a confirm takes the passcode alone.
      server.crewAuth('confirm', { code: 'ABCD2345' }),
      // @ts-expect-error A reset's names are reset_code and new_passcode.
      server.crewAuth('reset', { code: 'ABCD2345', first_name: 'Sam', last_name: 'Ortiz', resetCode: '204913', newPasscode: '582039' }),
    ];
    expect(typeof neverSent).toBe('function');
    expect(mockFetch).not.toHaveBeenCalled();

    // The fields, action by action, are the ones crew-auth takes (FIELDS in its handler).
    const fieldsIn = (block: string, field: RegExp) =>
      Object.fromEntries(
        block
          .split('\n')
          .map((line) => /^\s*(\w+): (.*)$/.exec(line))
          .filter((m): m is RegExpExecArray => m !== null)
          .map(([, action, rest]) => [action, [...rest.matchAll(field)].map((m) => m[1]).sort()]),
      );
    const app = /export interface CrewFields \{\n([\s\S]*?)\n\}/.exec(fs.readFileSync(`${src}/domain/serverAnswers.ts`, 'utf8'));
    const handler = /const FIELDS: [^=]+= \{\n([\s\S]*?)\n\};/.exec(fs.readFileSync(`${root}/supabase/functions/crew-auth/handler.ts`, 'utf8'));
    const theirs = fieldsIn(handler?.[1] ?? '', /'(\w+)'/g);
    expect(Object.keys(theirs)).toEqual(['lookup', 'sign_up', 'sign_in', 'reset', 'confirm']);
    expect(fieldsIn(app?.[1] ?? '', /(\w+): string/g)).toEqual(theirs);
  });

  it('startCrewSession hands the tokens to the client and reads the account kind', async () => {
    const crewSession = { accessToken: 'a-sam', refreshToken: 'r-sam', expiresAt: 1_795_000_000, userId: 'u-sam' };
    mockAuth.setSession.mockResolvedValueOnce({ data: { user: SAM_USER, session: { access_token: 'a-sam', refresh_token: 'r-sam', user: SAM_USER } }, error: null });
    expect(await server.startCrewSession(crewSession)).toEqual({ ok: true, account: SAM });
    expect(mockAuth.setSession).toHaveBeenCalledWith({ access_token: 'a-sam', refresh_token: 'r-sam' });
    // An account that signs in with email is one whatever else its app_metadata holds.
    const avery = { ...AVERY, app_metadata: { provider: 'email', providers: ['email'] } };
    mockAuth.setSession.mockResolvedValueOnce({ data: { user: avery, session: { access_token: 'a', refresh_token: 'r', user: avery } }, error: null });
    expect(await server.startCrewSession({ ...crewSession, userId: AVERY.id })).toEqual({ ok: true, account: AVERY_ACCOUNT });
    // With no signal nothing is kept, and the person is told why.
    mockAuth.setSession.mockResolvedValueOnce({ data: { user: null, session: null }, error: offline });
    expect(await server.startCrewSession(crewSession)).toEqual({ ok: false, error: 'The company server could not be reached. Check your signal and try again.' });

    // Whoever listens hears the kind too: from the session the phone holds, and from supabase-js.
    mockAuth.getSession.mockResolvedValue({ data: { session: { access_token: 'a-sam', refresh_token: 'r-sam', user: SAM_USER } }, error: null });
    const heard: unknown[] = [];
    const stop = server.onAccountChange((account) => heard.push(account));
    await new Promise((r) => setTimeout(r, 0));
    authEvent('TOKEN_REFRESHED', { access_token: 'a-2', refresh_token: 'r-2', user: SAM_USER });
    authEvent('SIGNED_IN', sessionOf(AVERY));
    stop();
    expect(heard).toEqual([SAM, SAM, AVERY_ACCOUNT]);
  });

  it('never hands the app a passcode account’s hidden address', async () => {
    // From a session crew-auth answered, from the session the phone holds, from supabase-js, and from
    // the session kept on the phone while there is no signal to refresh it.
    mockAuth.setSession.mockResolvedValueOnce({ data: { user: SAM_USER, session: { access_token: 'a-sam', refresh_token: 'r-sam', user: SAM_USER } }, error: null });
    const kept = await server.startCrewSession({ accessToken: 'a-sam', refreshToken: 'r-sam', expiresAt: 1_795_000_000, userId: 'u-sam' });
    mockAuth.getSession.mockResolvedValueOnce({ data: { session: { access_token: 'a-sam', refresh_token: 'r-sam', user: SAM_USER } }, error: null });
    const heard: unknown[] = [];
    const stop = server.onAccountChange((account) => heard.push(account));
    await new Promise((r) => setTimeout(r, 0));
    authEvent('TOKEN_REFRESHED', { access_token: 'a-2', refresh_token: 'r-2', user: SAM_USER });
    stop();
    await safeStorage.setItem('minemuster-server-session', JSON.stringify({ access_token: 'a-sam', refresh_token: 'r-sam', user: SAM_USER }));
    mockAuth.getSession.mockResolvedValueOnce({ data: { session: null }, error: offline });
    const offlineHeard: unknown[] = [];
    const stopOffline = server.onAccountChange((account) => offlineHeard.push(account));
    await new Promise((r) => setTimeout(r, 0));
    stopOffline();
    await safeStorage.removeItem('minemuster-server-session');
    expect({ kept, heard, offlineHeard }).toEqual({ kept: { ok: true, account: SAM }, heard: [SAM, SAM], offlineHeard: [SAM] });
    expect(JSON.stringify({ kept, heard, offlineHeard })).not.toContain('crew.minemuster.com');
  });

  it('signOutOtherSessions signs the account’s other sessions out and keeps this phone’s', async () => {
    mockAuth.signOut.mockResolvedValueOnce({ error: null });
    expect(await server.signOutOtherSessions()).toEqual({ ok: true });
    // Others only: supabase-js keeps the session on the phone for this scope, and nothing else is asked.
    expect(mockAuth.signOut.mock.calls).toEqual([[{ scope: 'others' }]]);
    expect(mockAuth.setSession).not.toHaveBeenCalled();
    // With no signal, or turned down, the person is still signed in here, and the phone says why it could not.
    mockAuth.signOut.mockResolvedValueOnce({ error: offline });
    expect(await server.signOutOtherSessions()).toEqual({ ok: false, error: 'The company server could not be reached. Check your signal and try again.' });
    mockAuth.signOut.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await server.signOutOtherSessions()).toEqual({ ok: false, error: 'The company server could not be reached. Check your signal and try again.' });
  });
});

describe('the company', () => {
  it('lists the companies the account is on', async () => {
    mockRpc.mockResolvedValueOnce({ data: [{ id: 'c-a', name: 'Test Pit A', state: 'NV', role: 'employee' }], error: null });
    expect(await server.myCompanies()).toEqual({ ok: true, companies: [{ id: 'c-a', name: 'Test Pit A', state: 'NV', role: 'employee' }] });
    expect(mockRpc).toHaveBeenCalledWith('my_companies');
  });
});

describe('sending records', () => {
  const batch = [change('shift:s1', 'r1'), change('employee:e1', 'r2'), change('leave:l1', 'deleted', null)];

  it('sends the batch to the company and answers with what was taken, and what is held for this sign-in', async () => {
    mockRpc.mockResolvedValueOnce({
      data: { accepted: [{ key: 'shift:s1', rev: 'r1' }, { key: 'leave:l1', rev: 'deleted' }], ignored: [{ key: 'employee:e1', rev: 'r2', reason: 'supervisor_only' }] },
      error: null,
    });
    const link = server.pushTransport('c-a');
    expect(link.company).toBe('c-a');
    const took = await link.push(batch);
    expect(mockRpc).toHaveBeenCalledWith('push_records', { company_id: 'c-a', changes: batch });
    expect(took).toEqual({
      took: [{ key: 'shift:s1', rev: 'r1' }, { key: 'leave:l1', rev: 'deleted' }],
      stale: [],
      floored: [],
      held: [{ key: 'employee:e1', rev: 'r2', reason: 'supervisor_only' }],
      unconfirmed: [],
    });
  });

  it('reads the answer by the kinds the phone receives, and by the keys that are stale if refused', async () => {
    const sent = [change('shift:s1', 'r1'), change('exam:x1', 'r2')];
    mockRpc.mockResolvedValue({
      data: { accepted: [], ignored: [{ key: 'shift:s1', rev: 'r1', reason: 'superseded' }, { key: 'exam:x1', rev: 'r2', reason: 'not_yours' }] },
      error: null,
    });
    const link = server.companyTransport('c-a');
    // With neither named, as it always has: the four kinds are the ones received.
    expect(await link.push(sent)).toEqual({
      took: [{ key: 'shift:s1', rev: 'r1' }],
      stale: [],
      floored: [],
      held: [{ key: 'exam:x1', rev: 'r2', reason: 'not_yours' }],
      unconfirmed: [{ key: 'shift:s1', rev: 'r1' }],
    });
    const stop = new AbortController();
    expect(await link.push(sent, stop.signal, SYNC_KINDS, new Set(['exam:x1']))).toEqual({
      took: [],
      stale: [{ key: 'shift:s1', rev: 'r1' }, { key: 'exam:x1', rev: 'r2' }],
      floored: [],
      held: [],
      unconfirmed: [],
    });
    // The server is sent the same either way: only the reading of its answer differs.
    expect(mockRpc.mock.calls).toEqual([
      ['push_records', { company_id: 'c-a', changes: sent }],
      ['push_records', { company_id: 'c-a', changes: sent }],
    ]);
  });

  it('hands the call a signal that can stop it', async () => {
    const abortSignal = jest.fn(async () => ({ data: { accepted: [], ignored: [] }, error: null }));
    mockRpc.mockReturnValueOnce({ abortSignal });
    const stop = new AbortController();
    await server.pushTransport('c-a').push(batch, stop.signal);
    expect(abortSignal).toHaveBeenCalledWith(stop.signal);
  });

  it('sends nothing without a session, and says the phone is signed out', async () => {
    mockAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await expect(server.pushTransport('c-a').push(batch)).rejects.toMatchObject({ trouble: 'signed_out' });
    // A session the server turned down is the same: sign in again.
    mockAuth.getSession.mockResolvedValue({ data: { session: null }, error: { name: 'AuthApiError', code: 'refresh_token_not_found', status: 400 } });
    await expect(server.pushTransport('c-a').push(batch)).rejects.toMatchObject({ trouble: 'signed_out' });
    // With no signal to refresh it, the call waits for signal.
    mockAuth.getSession.mockResolvedValue({ data: { session: null }, error: offline });
    await expect(server.pushTransport('c-a').push(batch)).rejects.toMatchObject({ trouble: 'unreachable' });
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('says why the server did not take the batch, so the phone knows whether to try again', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'not a member' } });
    await expect(server.pushTransport('c-a').push(batch)).rejects.toMatchObject({ trouble: 'not_member' });
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: '22023', message: 'malformed change' } });
    await expect(server.pushTransport('c-a').push(batch)).rejects.toMatchObject({ trouble: 'refused' });
    mockRpc.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(server.pushTransport('c-a').push(batch)).rejects.toMatchObject({ trouble: 'unreachable' });
    // A server that is down says so with the answer's status.
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000', message: 'bad gateway' }, status: 502 });
    await expect(server.pushTransport('c-a').push(batch)).rejects.toMatchObject({ trouble: 'unreachable' });
    mockRpc.mockResolvedValueOnce({ data: 'ok', error: null });
    await expect(server.pushTransport('c-a').push(batch)).rejects.toThrow(/does not understand/);
  });
});

describe('the requests that wait', () => {
  it('lists the account’s requests that still wait for a supervisor', async () => {
    mockRpc.mockResolvedValueOnce({ data: [{ id: 'r1', company_id: 'c-a', first_name: 'Blake', last_name: 'Rook', status: 'pending', created_at: '2026-11-12T14:00:00Z' }], error: null });
    expect(await server.myJoinRequests()).toMatchObject({ ok: true, requests: [{ id: 'r1', companyId: 'c-a' }] });
    expect(mockRpc).toHaveBeenCalledWith('my_join_requests');
  });
});

describe('reading the company’s records', () => {
  beforeEach(() => {
    mockReads.length = 0;
    mockTable = () => ({ data: null, error: null });
  });

  it('pull reads read_company_records with the window, and read_shared_records for the reference read', async () => {
    const unit = { kind: 'equipment', id: 'eq_t14', rev: 'r1', seq: 8, deleted: false, data: { id: 'eq_t14' } };
    const shift = { kind: 'shift', id: 'sh-1', rev: 'r2', seq: 9, deleted: false, data: { id: 'sh-1' } };
    const since = Date.parse('2026-11-23T08:00:00Z');
    const link = server.companyTransport('c-a');

    // Every kind the sign-in may read, within the window.
    mockRpc.mockResolvedValueOnce({ data: [unit, shift], error: null });
    expect(await link.pull!(7, 200, since, 'all')).toEqual([unit, shift]);
    expect(mockRpc).toHaveBeenLastCalledWith('read_company_records', { company_id: 'c-a', after: 7, max: 200, since });
    // With no window, null goes as null: everything after the cursor, whatever its age.
    mockRpc.mockResolvedValueOnce({ data: [], error: null });
    expect(await link.pull!(9, 500, null, 'all')).toEqual([]);
    expect(mockRpc).toHaveBeenLastCalledWith('read_company_records', { company_id: 'c-a', after: 9, max: 500, since: null });

    // The four kinds, as before: the read of the four kinds takes no window, and is sent none.
    mockRpc.mockResolvedValueOnce({ data: [unit], error: null });
    expect(await link.pull!(7, 200, null, 'reference')).toEqual([unit]);
    expect(mockRpc).toHaveBeenLastCalledWith('read_shared_records', { company_id: 'c-a', after: 7, max: 200 });
    mockRpc.mockResolvedValueOnce({ data: [], error: null });
    expect(await link.pull!(8, 100, since, 'reference')).toEqual([]);
    expect(mockRpc).toHaveBeenLastCalledWith('read_shared_records', { company_id: 'c-a', after: 8, max: 100 });

    // Either read is handed a signal that can stop it.
    for (const which of ['all', 'reference'] as const) {
      const abortSignal = jest.fn(async () => ({ data: [], error: null }));
      mockRpc.mockReturnValueOnce({ abortSignal });
      const stop = new AbortController();
      await link.pull!(0, 200, null, which, stop.signal);
      expect(abortSignal).toHaveBeenCalledWith(stop.signal);
    }
  });

  it('throws missingRead when the server has no read_company_records', async () => {
    // PostgREST's answer for a function it does not have: the migration is not live yet.
    const none = { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.read_company_records(after, company_id, max, since) in the schema cache' }, status: 404 };
    const failure = (asked: Promise<unknown>) => asked.then(() => null, (error: unknown) => error);
    const link = server.companyTransport('c-a');
    mockRpc.mockResolvedValueOnce(none);
    const missing = await failure(link.pull!(0, 200, null, 'all'));
    expect(missing).toMatchObject({ trouble: 'server', missingRead: true });
    expect(missingRead(missing)).toBe(true);

    // The read of the four kinds is on every server: the same answer to it is a failure like any other.
    mockRpc.mockResolvedValueOnce(none);
    const reference = await failure(link.pull!(0, 200, null, 'reference'));
    expect(reference).toMatchObject({ trouble: 'server' });
    expect(missingRead(reference)).toBe(false);

    // Any other failure of the new read is thrown as it always was.
    const others: [unknown, string][] = [
      [{ data: null, error: { code: 'PT402', message: 'MineMuster is not active for this company.' }, status: 402 }, 'closed'],
      [{ data: null, error: { code: 'PT404', message: 'No such company.' }, status: 404 }, 'not_member'],
      [{ data: null, error: { code: 'PGRST301', message: 'JWT expired' }, status: 401 }, 'signed_out'],
      [{ data: null, error: { code: 'XX000', message: 'bad gateway' }, status: 502 }, 'unreachable'],
    ];
    for (const [answer, trouble] of others) {
      mockRpc.mockResolvedValueOnce(answer);
      const failed = await failure(link.pull!(0, 200, null, 'all'));
      expect(failed).toMatchObject({ trouble });
      expect(missingRead(failed)).toBe(false);
    }
    mockRpc.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const noSignal = await failure(link.pull!(0, 200, null, 'all'));
    expect(noSignal).toMatchObject({ trouble: 'unreachable' });
    expect(missingRead(noSignal)).toBe(false);
    // A page that is not rows is one that did not get through.
    mockRpc.mockResolvedValueOnce({ data: [{ kind: 'badge', id: 'b-1', rev: 'r1', seq: 1, deleted: false, data: {} }], error: null });
    await expect(link.pull!(0, 200, null, 'all')).rejects.toThrow(/does not understand/);
  });

  it('says MineMuster stopped for the company, and reads nothing without a session', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: 'PT402', message: 'MineMuster is not active for this company.' }, status: 402 });
    await expect(server.companyTransport('c-a').pull!(0, 200, null, 'reference')).rejects.toMatchObject({ trouble: 'closed' });
    mockAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await expect(server.companyTransport('c-a').pull!(0, 200, null, 'reference')).rejects.toMatchObject({ trouble: 'signed_out' });
    await expect(server.companyTransport('c-a').pull!(0, 200, null, 'all')).rejects.toMatchObject({ trouble: 'signed_out' });
    await expect(server.companyTransport('c-a').standing!()).rejects.toMatchObject({ trouble: 'signed_out' });
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  it('reads the sign-in’s own row of the roster, and none as not on the roster', async () => {
    mockTable = () => ({ data: { first_name: 'Avery', last_name: 'Quill', role: 'supervisor' }, error: null });
    const stop = new AbortController();
    expect(await server.companyTransport('c-a').standing!(stop.signal)).toEqual({ role: 'supervisor', name: { firstName: 'Avery', lastName: 'Quill' }, person: null, personFrom: null });
    expect(mockReads[0]).toMatchObject({ table: 'roster', signal: stop.signal });
    expect(mockReads[0].calls).toEqual([
      ['select', ['*']],
      ['eq', ['company_id', 'c-a']],
      ['eq', ['user_id', AVERY.id]],
      ['maybeSingle', []],
    ]);
    mockTable = () => ({ data: null, error: null });
    expect(await server.companyTransport('c-a').standing!()).toBeNull();
    mockTable = () => ({ data: null, error: { message: 'TypeError: Failed to fetch' } });
    await expect(server.companyTransport('c-a').standing!()).rejects.toMatchObject({ trouble: 'unreachable' });
  });

  it('the standing read works with and without the new columns', async () => {
    // The caller's whole row, as a member may read it.
    const row = { id: 'row-avery', company_id: 'c-a', user_id: AVERY.id, first_name: 'Avery', last_name: 'Quill', title: 'Mechanic', role: 'employee', active: true, claimed_at: '2026-11-02T14:05:00+00:00' };
    const name = { firstName: 'Avery', lastName: 'Quill' };
    // With migration 4: the person the row is linked to and from when its account reads that person's time come with it.
    mockTable = () => ({ data: { ...row, employee_id: 'emp_avery', person_from: '2026-11-02T14:05:00+00:00' }, error: null });
    expect(await server.companyTransport('c-a').standing!()).toEqual({ role: 'employee', name, person: 'emp_avery', personFrom: '2026-11-02T14:05:00+00:00' });
    // Linked to nobody, and every hour shown.
    mockTable = () => ({ data: { ...row, employee_id: null, person_from: null }, error: null });
    expect(await server.companyTransport('c-a').standing!()).toEqual({ role: 'employee', name, person: null, personFrom: null });
    // Before migration 4 the row has no such columns: the same read answers, linked to nobody.
    mockTable = () => ({ data: row, error: null });
    expect(await server.companyTransport('c-a').standing!()).toEqual({ role: 'employee', name, person: null, personFrom: null });
    // Each time the whole row of the caller's account in the company: a server with the columns hands them over, one without answers all the same.
    expect(mockReads).toHaveLength(3);
    for (const read of mockReads) {
      expect(read.table).toBe('roster');
      expect(read.calls).toEqual([['select', ['*']], ['eq', ['company_id', 'c-a']], ['eq', ['user_id', AVERY.id]], ['maybeSingle', []]]);
    }
  });

  it('reads the company’s own row', async () => {
    mockTable = () => ({ data: { name: 'Test Pit A', state: 'NV', pay_period: null }, error: null });
    expect(await server.companyTransport('c-a').companyRow!()).toEqual({ name: 'Test Pit A', state: 'NV', pay: null });
    expect(mockReads[0].table).toBe('companies');
    expect(mockReads[0].calls).toEqual([['select', ['name,state,pay_period']], ['eq', ['id', 'c-a']], ['maybeSingle', []]]);
  });

  describe('through supabase-js itself', () => {
    const KEY = 'minemuster-server-session';
    const clients: SupabaseClient[] = [];
    let warned: jest.SpyInstance;
    beforeEach(async () => {
      warned = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      jest.useFakeTimers({ now: Date.parse('2026-11-20T06:00:00Z') });
      mockCreateClient.mockImplementation((...args: unknown[]) => {
        const made = actual.createClient(...(args as Parameters<typeof actual.createClient>));
        clients.push(made);
        return made;
      });
      // Sam is signed in on this phone.
      const now = Math.floor(Date.now() / 1000);
      await safeStorage.setItem(KEY, JSON.stringify({ access_token: token('u-sam', now + 3600), refresh_token: 'r-1', token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, user: SAM_USER }));
    });
    afterEach(async () => {
      for (const made of clients.splice(0)) await made.auth.stopAutoRefresh();
      jest.useRealTimers();
      mockCreateClient.mockImplementation(fakeClient);
      warned.mockRestore();
      await safeStorage.removeItem(KEY);
    });

    it('a server without read_company_records answers with PostgREST’s PGRST202, which the round knows as a missing read; no other answer is one', async () => {
      const failure = (asked: Promise<unknown>) => settled(asked.then(() => null, (error: unknown) => error));
      // PostgREST's own answer for a function its schema cache does not have: 404, with the code PGRST202.
      mockFetch.mockImplementation(async () =>
        reply(404, {
          code: 'PGRST202',
          details: 'Searched for the function public.read_company_records with parameters after, company_id, max, since or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache.',
          hint: null,
          message: 'Could not find the function public.read_company_records(after, company_id, max, since) in the schema cache',
        }),
      );
      const app = restartedApp();
      const missing = await failure(app.companyTransport('c-a').pull!(0, 200, null, 'all'));
      expect(missing).toMatchObject({ trouble: 'server' });
      expect(missingRead(missing)).toBe(true);
      // It asked the new read, as the round does.
      const [url, init] = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
      expect(url).toBe('https://example.supabase.co/rest/v1/rpc/read_company_records');
      expect(JSON.parse(String(init.body))).toEqual({ company_id: 'c-a', after: 0, max: 200, since: null });

      // Any other code is not a missing read: a company the sign-in is not in, answered 404 too, among them.
      const others: [number, Record<string, unknown>, string][] = [
        [404, { code: 'PT404', details: null, hint: null, message: 'No such company.' }, 'not_member'],
        [402, { code: 'PT402', details: null, hint: null, message: 'MineMuster is not active for this company.' }, 'closed'],
        [401, { code: 'PGRST301', details: null, hint: null, message: 'JWT expired' }, 'signed_out'],
        [500, { code: 'XX000', details: null, hint: null, message: 'internal error' }, 'unreachable'],
      ];
      for (const [status, body, trouble] of others) {
        mockFetch.mockImplementation(async () => reply(status, body));
        const failed = await failure(app.companyTransport('c-a').pull!(0, 200, null, 'all'));
        expect({ code: body.code, failed }).toMatchObject({ code: body.code, failed: { trouble } });
        expect({ code: body.code, missing: missingRead(failed) }).toEqual({ code: body.code, missing: false });
      }
      // And the read of the four kinds, on every server, is never one, whatever it is answered.
      mockFetch.mockImplementation(async () => reply(404, { code: 'PGRST202', details: null, hint: null, message: 'Could not find the function public.read_shared_records(after, company_id, max) in the schema cache' }));
      expect(missingRead(await failure(app.companyTransport('c-a').pull!(0, 200, null, 'reference')))).toBe(false);
    });
  });
});

describe('deleting the company sign-in', () => {
  /** The function's answer when it is not 2xx, as supabase-js hands it back: a FunctionsHttpError holding the response. */
  const httpError = (status: number, body: unknown) => ({
    data: null,
    error: { name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: { status, json: async () => body } },
  });
  const signedIn = () => mockAuth.signInWithPassword.mockResolvedValueOnce({ data: { session: sessionOf(AVERY), user: AVERY }, error: null });
  const wrong = { name: 'AuthApiError', code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' };

  it('checks the password again first, then asks the server to delete the account the session is, naming nobody', async () => {
    signedIn();
    mockInvoke.mockResolvedValueOnce({ data: { deleted: true, closed: [] }, error: null });
    expect(await server.deleteAccount(' Avery@Example.com ', 'haulroad88')).toEqual({ ok: true, closed: [] });
    expect(mockAuth.signInWithPassword).toHaveBeenCalledWith({ email: 'avery@example.com', password: 'haulroad88' });
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    const [name, options] = mockInvoke.mock.calls[0] as [string, { body: unknown; timeout: number }];
    expect(name).toBe('delete-account');
    // The body names no account: the server deletes the one the session is.
    expect(options.body).toEqual({});
    expect(options.timeout).toBe(server.DELETE_TIMEOUT_MS);
    expect(mockAuth.signInWithPassword.mock.invocationCallOrder[0]).toBeLessThan(mockInvoke.mock.invocationCallOrder[0]);
    // Nothing is signed out here: connection.ts does that, once the phone has stopped sending.
    expect(mockAuth.signOut).not.toHaveBeenCalled();
  });

  it('says the password is wrong, or that the sign-in was deleted already, and asks the server nothing', async () => {
    mockAuth.signInWithPassword.mockResolvedValueOnce({ data: { session: null, user: null }, error: wrong });
    mockAuth.getUser.mockResolvedValueOnce({ data: { user: AVERY }, error: null });
    expect(await server.deleteAccount('avery@example.com', 'wrong')).toEqual({
      ok: false,
      answer: { kind: 'wrong_password' },
      error: 'That is not the password for avery@example.com. Try again.',
    });
    // Supabase Auth answers a deleted account's password the same way; the session the phone still holds says which.
    mockAuth.signInWithPassword.mockResolvedValueOnce({ data: { session: null, user: null }, error: wrong });
    mockAuth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { name: 'AuthApiError', code: 'user_not_found', status: 403, message: 'User from sub claim in JWT does not exist' } });
    expect(await server.deleteAccount('avery@example.com', 'haulroad88')).toMatchObject({ ok: false, answer: { kind: 'already_deleted' } });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('needs signal, and says when there have been too many tries', async () => {
    mockAuth.signInWithPassword.mockResolvedValueOnce({ data: { session: null, user: null }, error: offline });
    expect(await server.deleteAccount('avery@example.com', 'haulroad88')).toEqual({
      ok: false,
      answer: { kind: 'unreachable' },
      error: 'Could not reach MineMuster’s server. Nothing was deleted. Try again when you have signal.',
    });
    mockAuth.signInWithPassword.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await server.deleteAccount('avery@example.com', 'haulroad88')).toMatchObject({ answer: { kind: 'unreachable' } });
    mockAuth.signInWithPassword.mockResolvedValueOnce({ data: { session: null, user: null }, error: { name: 'AuthApiError', code: 'over_request_rate_limit', status: 429 } });
    expect(await server.deleteAccount('avery@example.com', 'haulroad88')).toMatchObject({ answer: { kind: 'too_many' } });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  const gone = { data: { user: null }, error: { name: 'AuthApiError', code: 'user_not_found', status: 403, message: 'User from sub claim in JWT does not exist' } };
  const there = { data: { user: AVERY }, error: null };
  const fetchFailed = { data: null, error: { name: 'FunctionsFetchError', message: 'Failed to send a request to the Edge Function' } };

  it('reads what the server answered', async () => {
    const cases: [unknown, unknown][] = [
      [httpError(409, { error: 'last_supervisor', companies: [{ id: 'c-a', name: 'Test Pit A', successors: [] }] }), { kind: 'last_supervisor', companies: ['Test Pit A'] }],
      [httpError(403, { error: 'password_needed' }), { kind: 'password_needed' }],
      [httpError(410, { error: 'already_deleted' }), { kind: 'already_deleted' }],
      [httpError(500, { error: 'try_again', closed: [] }), { kind: 'try_again', closed: [] }],
      [httpError(404, { code: 'NOT_FOUND' }), { kind: 'not_ready' }],
      [{ data: { deleted: false }, error: null }, { kind: 'try_again', closed: [] }],
    ];
    for (const [reply, answer] of cases) {
      signedIn();
      mockInvoke.mockResolvedValueOnce(reply);
      expect(await server.deleteAccount('avery@example.com', 'haulroad88')).toMatchObject({ ok: false, answer });
    }
    expect(mockAuth.getUser).not.toHaveBeenCalled();
  });

  it('asks Supabase Auth before it says a plain 401 means deleted: never a deletion on its word alone', async () => {
    // The function turned the session down before deleting anything. Still there: nothing was deleted.
    signedIn();
    mockInvoke.mockResolvedValueOnce(httpError(401, { error: 'signed_out' }));
    mockAuth.getUser.mockResolvedValueOnce(there);
    expect(await server.deleteAccount('avery@example.com', 'haulroad88')).toEqual({
      ok: false,
      answer: { kind: 'try_again', closed: [] },
      error: 'MineMuster’s server could not delete your account just now. Nothing was deleted. Try again in a few minutes.',
    });
    // Nobody can tell: still nothing was deleted by this request.
    signedIn();
    mockInvoke.mockResolvedValueOnce(httpError(401, { message: 'Invalid JWT' }));
    mockAuth.getUser.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await server.deleteAccount('avery@example.com', 'haulroad88')).toMatchObject({ ok: false, answer: { kind: 'try_again' } });
    // Gone: deleted from somewhere else.
    signedIn();
    mockInvoke.mockResolvedValueOnce(httpError(401, { error: 'signed_out' }));
    mockAuth.getUser.mockResolvedValueOnce(gone);
    expect(await server.deleteAccount('avery@example.com', 'haulroad88')).toMatchObject({ ok: false, answer: { kind: 'already_deleted' } });
  });

  it('when the request may have gone with no answer, says deleted only once Supabase Auth has no such account, and never that nothing was deleted', async () => {
    const unanswered: unknown[] = [
      fetchFailed,
      { data: null, error: { name: 'FunctionsRelayError', message: 'Relay Error invoking the Edge Function' } },
      httpError(504, { error: 'not_known', closed: [] }),
    ];
    for (const reply of unanswered) {
      signedIn();
      mockInvoke.mockResolvedValueOnce(reply);
      mockAuth.getUser.mockResolvedValueOnce(gone);
      expect(await server.deleteAccount('avery@example.com', 'haulroad88')).toEqual({ ok: true, closed: [] });

      signedIn();
      mockInvoke.mockResolvedValueOnce(reply);
      mockAuth.getUser.mockResolvedValueOnce(there);
      const still = await server.deleteAccount('avery@example.com', 'haulroad88');
      expect(still).toMatchObject({ ok: false, answer: { kind: 'not_known', closed: [] } });
      expect(still.ok ? '' : still.error).not.toMatch(/Nothing was deleted/);
    }
    // The phone gave up waiting (its own timeout aborts the call), and Auth cannot be asked either.
    signedIn();
    mockInvoke.mockRejectedValueOnce(new Error('The operation was aborted.'));
    mockAuth.getUser.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await server.deleteAccount('avery@example.com', 'haulroad88')).toMatchObject({ ok: false, answer: { kind: 'not_known' } });
    // The companies closed before the answer was lost are still said.
    signedIn();
    mockInvoke.mockResolvedValueOnce(httpError(504, { error: 'not_known', closed: ['c-a'] }));
    mockAuth.getUser.mockResolvedValueOnce(gone);
    expect(await server.deleteAccount('avery@example.com', 'haulroad88')).toEqual({ ok: true, closed: ['c-a'] });
  });

  it('reads what deleting the account means in each company, with a session only', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [{ id: 'c-a', name: 'Test Pit A', role: 'supervisor', last_supervisor: true, successors: [], can_close: true, close_from: null, running: 0 }],
      error: null,
    });
    expect(await server.deletionCheck()).toEqual({
      ok: true,
      companies: [{ id: 'c-a', name: 'Test Pit A', role: 'supervisor', lastSupervisor: true, successors: [], canClose: true, closeFrom: null, running: 0 }],
    });
    expect(mockRpc).toHaveBeenCalledWith('account_deletion_check');
    mockRpc.mockResolvedValueOnce({ data: { not: 'a list' }, error: null });
    expect(await server.deletionCheck()).toMatchObject({ ok: false });
    mockAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    mockRpc.mockClear();
    expect(await server.deletionCheck()).toMatchObject({ ok: false });
    expect(mockRpc).not.toHaveBeenCalled();
  });

  describe('with a passcode', () => {
    /** The session crew-auth's confirm answers: made just now, with the account's own password. */
    const fresh = { access_token: 'a-fresh', refresh_token: 'r-fresh', expires_at: 1_795_000_000, user_id: 'u-sam' };
    const confirmed = () => mockFetch.mockResolvedValueOnce(reply(200, { status: 'signed_in', session: fresh }));
    beforeEach(() => {
      mockAuth.getSession.mockResolvedValue({ data: { session: { access_token: 'a-sam', refresh_token: 'r-sam', user: SAM_USER } }, error: null });
      mockAuth.setSession.mockResolvedValue({ data: { user: SAM_USER, session: { access_token: 'a-fresh', refresh_token: 'r-fresh', user: SAM_USER } }, error: null });
    });

    it('deleteAccountWithPasscode confirms the passcode for a fresh session, then calls delete-account', async () => {
      confirmed();
      mockInvoke.mockResolvedValueOnce({ data: { deleted: true, closed: [] }, error: null });
      expect(await server.deleteAccountWithPasscode('582039')).toEqual({ ok: true, closed: [] });
      // crew-auth checks the passcode of the account signed in here: its own token is the bearer.
      expect(sent().body).toEqual({ action: 'confirm', passcode: '582039' });
      expect(sent().headers.get('authorization')).toBe('Bearer a-sam');
      // The fresh session is the phone's from then on, and delete-account is asked with it, naming nobody.
      expect(mockAuth.setSession).toHaveBeenCalledWith({ access_token: 'a-fresh', refresh_token: 'r-fresh' });
      expect(mockInvoke).toHaveBeenCalledWith('delete-account', { body: {}, timeout: server.DELETE_TIMEOUT_MS });
      expect(mockFetch.mock.invocationCallOrder[0]).toBeLessThan(mockAuth.setSession.mock.invocationCallOrder[0]);
      expect(mockAuth.setSession.mock.invocationCallOrder[0]).toBeLessThan(mockInvoke.mock.invocationCallOrder[0]);
      // No email and no password anywhere; and nothing is signed out here: connection.ts does that.
      expect(mockAuth.signInWithPassword).not.toHaveBeenCalled();
      expect(mockAuth.signOut).not.toHaveBeenCalled();

      // What delete-account answers is read as it is after a password: checked with Supabase Auth when it does not say.
      confirmed();
      mockInvoke.mockResolvedValueOnce(fetchFailed);
      mockAuth.getUser.mockResolvedValueOnce(gone);
      expect(await server.deleteAccountWithPasscode('582039')).toEqual({ ok: true, closed: [] });
      confirmed();
      mockInvoke.mockResolvedValueOnce(httpError(401, { error: 'signed_out' }));
      mockAuth.getUser.mockResolvedValueOnce(there);
      expect(await server.deleteAccountWithPasscode('582039')).toEqual({
        ok: false,
        answer: { kind: 'try_again', closed: [] },
        error: 'MineMuster’s server could not delete your account just now. Nothing was deleted. Try again in a few minutes.',
      });
    });

    it('asks nothing of crew-auth for a passcode that cannot be one, so it costs no wrong try', async () => {
      for (const typed of ['5820', '58203x', '5820391234567']) {
        expect(await server.deleteAccountWithPasscode(typed)).toEqual({ ok: false, answer: { kind: 'wrong_password' }, error: 'Your passcode is 6 to 12 digits. Type the one you sign in with.' });
      }
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockInvoke).not.toHaveBeenCalled();
    });

    it('says delete-account’s answers in words with no email or password in them', async () => {
      confirmed();
      mockInvoke.mockResolvedValueOnce(httpError(403, { error: 'password_needed' }));
      expect(await server.deleteAccountWithPasscode('582039')).toEqual({
        ok: false,
        answer: { kind: 'password_needed' },
        error: 'Enter your passcode again. It has to be typed within ten minutes of deleting.',
      });
    });

    it('says why nothing was deleted, in the crew sign-in’s own words for a wrong or locked passcode', async () => {
      const tryAgain = {
        ok: false,
        answer: { kind: 'try_again', closed: [] },
        error: 'MineMuster’s server could not delete your account just now. Nothing was deleted. Try again in a few minutes.',
      };
      const cases: [Response | Error, unknown][] = [
        [reply(200, { status: 'wrong', tries_left: 4 }), { ok: false, answer: { kind: 'wrong_password' }, error: 'That passcode is not right. 4 tries left. Check it and try again.' }],
        [reply(200, { status: 'locked', until: null }), { ok: false, answer: { kind: 'too_many' }, error: 'This sign-in is locked. Ask a supervisor for a reset code.' }],
        [reply(200, { status: 'busy' }), { ok: false, answer: { kind: 'too_many' }, error: 'Too many tries for now. Wait a few minutes and try again. Nothing was deleted.' }],
        // crew-auth asked Supabase Auth whose the token is: turned down, or deleted already. Deletion's own reasons.
        [reply(401, { error: 'signed_out' }), { ok: false, answer: { kind: 'signed_out' }, error: 'MineMuster’s server did not take this phone’s sign-in. Nothing was deleted. Try again.' }],
        [reply(410, { error: 'already_deleted' }), { ok: false, answer: { kind: 'already_deleted' }, error: 'Your company sign-in is already deleted. Delete the rest from this phone.' }],
        [new TypeError('Network request failed'), { ok: false, answer: { kind: 'unreachable' }, error: 'Could not reach MineMuster’s server. Nothing was deleted. Try again when you have signal.' }],
        [reply(200, { status: 'no_account' }), tryAgain],
        [reply(500, { error: 'try_again' }), tryAgain],
        // A session for any other account is never taken: what is deleted is the account signed in here.
        [reply(200, { status: 'signed_in', session: { ...fresh, user_id: 'u-lee' } }), tryAgain],
      ];
      for (const [answer, result] of cases) {
        if (answer instanceof Error) mockFetch.mockRejectedValueOnce(answer);
        else mockFetch.mockResolvedValueOnce(answer);
        expect(await server.deleteAccountWithPasscode('582039')).toEqual(result);
      }
      expect(mockAuth.setSession).not.toHaveBeenCalled();
      expect(mockInvoke).not.toHaveBeenCalled();
      // A lock that ends says when.
      mockFetch.mockResolvedValueOnce(reply(200, { status: 'locked', until: '2026-11-23T15:30:00Z' }));
      expect(await server.deleteAccountWithPasscode('582039')).toEqual({
        ok: false,
        answer: { kind: 'too_many' },
        error: expect.stringMatching(/^Too many wrong passcodes\. Try again at .+, or ask a supervisor for a reset code\.$/),
      });

      // With no session the phone can use, crew-auth is not asked at all.
      const noSignal = { ok: false, answer: { kind: 'unreachable' }, error: 'Could not reach MineMuster’s server. Nothing was deleted. Try again when you have signal.' };
      mockFetch.mockClear();
      mockAuth.getSession.mockResolvedValueOnce({ data: { session: null }, error: offline });
      expect(await server.deleteAccountWithPasscode('582039')).toEqual(noSignal);
      mockAuth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null });
      expect(await server.deleteAccountWithPasscode('582039')).toMatchObject({ ok: false, answer: { kind: 'signed_out' } });
      // supabase-js failing outright while it reads the session is no different from no signal.
      mockAuth.getSession.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      expect(await server.deleteAccountWithPasscode('582039')).toEqual(noSignal);
      expect(mockFetch).not.toHaveBeenCalled();
      // A fresh session supabase-js could not take, or one it finds is another account's: nothing is asked of delete-account.
      confirmed();
      mockAuth.setSession.mockResolvedValueOnce({ data: { user: null, session: null }, error: offline });
      expect(await server.deleteAccountWithPasscode('582039')).toEqual(noSignal);
      // Turned down, rather than unanswered: try again.
      confirmed();
      mockAuth.setSession.mockResolvedValueOnce({ data: { user: null, session: null }, error: { name: 'AuthApiError', code: 'bad_jwt', status: 403, message: 'invalid JWT' } });
      expect(await server.deleteAccountWithPasscode('582039')).toEqual(tryAgain);
      const lee = { ...SAM_USER, id: 'u-lee' };
      confirmed();
      mockAuth.setSession.mockResolvedValueOnce({ data: { user: lee, session: { access_token: 'a-fresh', refresh_token: 'r-fresh', user: lee } }, error: null });
      expect(await server.deleteAccountWithPasscode('582039')).toEqual(tryAgain);
      expect(mockInvoke).not.toHaveBeenCalled();
    });
  });
});

describe('staying signed in', () => {
  // supabase-js itself, not the stand-in (`actual`): what it does with a session it keeps is what keeps a person signed in.
  /** Every file the app is built from, tests aside. */
  const appFiles = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === '__tests__' ? [] : appFiles(`${dir}/${e.name}`)) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));
  /** Each call the pattern finds in a file's code (comments aside), named by the top-level function it is made from. */
  function callers(file: string, pattern: RegExp): string[] {
    let within = '(the module itself)';
    const found: string[] = [];
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const declared = /^(?:export )?(?:async )?function (\w+)|^(?:export )?const (\w+)\s*=/.exec(line);
      if (declared) within = declared[1] ?? declared[2];
      if (/^\s*(\/\/|\/?\*)/.test(line)) continue;
      for (const match of line.replace(/\/\/.*$/, '').matchAll(pattern)) found.push(match[1] ? `${within} ${match[1]}` : within);
    }
    return found;
  }

  const KEY = 'minemuster-server-session';
  const DAY = 86_400_000;
  const stored = async () => JSON.parse((await safeStorage.getItem(KEY)) ?? 'null') as { refresh_token?: string; user?: { id?: string } } | null;

  it('keeps the session through a restart, days with no signal and an expired token', async () => {
    const clients: SupabaseClient[] = [];
    const warned = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    let signal = true;
    const asked: string[] = [];
    jest.useFakeTimers({ now: Date.parse('2026-11-20T06:00:00Z') });
    mockCreateClient.mockImplementation((...args: unknown[]) => {
      const made = actual.createClient(...(args as Parameters<typeof actual.createClient>));
      clients.push(made);
      return made;
    });
    // Supabase Auth, as far as the phone can reach it.
    mockFetch.mockImplementation(async (url, init) => {
      const path = url.replace('https://example.supabase.co', '');
      asked.push(`${init.method ?? 'GET'} ${path}`);
      if (!signal) throw new TypeError('Network request failed');
      const now = Math.floor(Date.now() / 1000);
      if (path === '/auth/v1/user') return reply(200, SAM_USER);
      if (path === '/auth/v1/token?grant_type=refresh_token') {
        return reply(200, { access_token: token('u-sam', now + 3600), refresh_token: 'r-2', token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, user: SAM_USER });
      }
      return reply(404, { message: 'Not found' });
    });
    await safeStorage.removeItem(KEY);
    try {
      // Day one, with signal: Sam signs in with his passcode, and the session goes into the app's own storage.
      const first = restartedApp();
      const t0 = Math.floor(Date.now() / 1000);
      expect(await first.startCrewSession({ accessToken: token('u-sam', t0 + 3600), refreshToken: 'r-1', expiresAt: t0 + 3600, userId: 'u-sam' })).toEqual({ ok: true, account: SAM });
      const [url, key, options] = mockCreateClient.mock.calls[mockCreateClient.mock.calls.length - 1] as [string, string, { auth: Record<string, unknown> }];
      expect([url, key]).toEqual(['https://example.supabase.co', 'sb_publishable_test']);
      expect(options.auth).toMatchObject({ persistSession: true, autoRefreshToken: true, storageKey: KEY });
      expect(await stored()).toMatchObject({ refresh_token: 'r-1', user: { id: 'u-sam' } });

      // The app is closed, and three days go by with no signal: the access token has long expired.
      await clients[0].auth.stopAutoRefresh();
      signal = false;
      jest.setSystemTime(Date.now() + 3 * DAY);
      const reopened = restartedApp();
      const heard: unknown[] = [];
      const stop = reopened.onAccountChange((account) => heard.push(account));
      await runUntil(() => heard.length > 0);
      // Still Sam, read from the phone: supabase-js could not refresh the token, and kept the session as it was.
      expect(heard).toEqual([SAM]);
      expect(await stored()).toMatchObject({ refresh_token: 'r-1', user: { id: 'u-sam' } });
      // Records wait for signal, and the phone says that, not that anyone is signed out.
      await expect(settled(reopened.companyTransport('c-a').push([change('shift:s1', 'r1')]))).rejects.toMatchObject({ trouble: 'unreachable' });
      // An hour more with the app open and still no signal: supabase-js keeps trying to refresh, and keeps the session.
      await jest.advanceTimersByTimeAsync(60 * 60_000);
      expect(heard).toEqual([SAM]);
      expect(await stored()).toMatchObject({ refresh_token: 'r-1', user: { id: 'u-sam' } });

      // Signal again: the session is refreshed by itself, and Sam is still the one signed in.
      signal = true;
      await runUntil(() => heard.length > 1);
      expect(heard).toEqual([SAM, SAM]);
      expect(await stored()).toMatchObject({ refresh_token: 'r-2', user: { id: 'u-sam' } });
      stop();
      // supabase-js asked for the account once, and for refreshes; never to sign anyone out.
      expect(new Set(asked)).toEqual(new Set(['GET /auth/v1/user', 'POST /auth/v1/token?grant_type=refresh_token']));
      // All it warned of was no signal.
      expect(warned).toHaveBeenCalled();
      for (const [said] of warned.mock.calls) expect((said as { name?: unknown } | null)?.name).toBe('AuthRetryableFetchError');
    } finally {
      for (const made of clients) await made.auth.stopAutoRefresh();
      jest.useRealTimers();
      mockCreateClient.mockImplementation(fakeClient);
      warned.mockRestore();
      await safeStorage.removeItem(KEY);
    }

    // Nothing signs the phone out by itself. The client's sign-out, and taking the session off the
    // phone, are made by server.signOut alone. The one other call of the client's sign-out is for the
    // account's other sessions only, which keeps this phone's ...
    const serverFile = `${src}/services/server.ts`;
    expect(callers(serverFile, /\bauth\.signOut\(([^)]*)\)/g)).toEqual(["signOut { scope: 'local' }", "signOutOtherSessions { scope: 'others' }"]);
    expect(callers(serverFile, /(?<!function )\bforgetSession\(/g)).toEqual(['signOut']);
    const rel = (file: string) => file.slice(src.length + 1);
    expect(appFiles(src).filter((file) => /\bauth\.signOut\(/.test(fs.readFileSync(file, 'utf8'))).map(rel)).toEqual(['services/server.ts']);
    // ... which is asked for only when the person disconnects or signs out, and once their sign-in is deleted.
    expect(appFiles(src).flatMap((file) => callers(file, /\b(?:server|link)\??\.signOut\(/g).map((fn) => `${rel(file)} ${fn}`)).sort()).toEqual([
      // Sign out of the server, on Company account: another account than the phone's own, signed in there.
      'screens/more/CompanyAccountScreen.tsx SignOutOfServer',
      // Clearing the phone on More, and signing out of a phone with nobody's account open on it.
      'services/connection.ts disconnect',
      // The sign-in is deleted.
      'services/connection.ts forgetDeletedSignIn',
      // Sign out of this phone, once the phone is emptied: nothing on it was lost.
      'services/connection.ts signOutNow',
    ]);
    // ... and the account's other sessions are signed out only where a crew sign-in's session is kept (the
    // company sign-in screen's, and Company account's Sign in again), once a passcode reset could not do it
    // on the server (R19).
    expect(appFiles(src).flatMap((file) => callers(file, /\b(?:server|link)\??\.signOutOtherSessions\(/g).map((fn) => `${rel(file)} ${fn}`))).toEqual([
      'screens/auth/CrewSignIn.tsx keepCrewSession',
    ]);
  });
});

describe('a request that gets no answer', () => {
  const BASE = 'https://example.supabase.co';
  const KEY = 'minemuster-server-session';
  afterEach(() => jest.useRealTimers());

  it('is given 30 seconds, to the last of its answer, and then stopped', async () => {
    jest.useFakeTimers();
    mockFetch.mockImplementation(noAnswer);
    const asked = watch(server.timedFetch(`${BASE}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: { apikey: 'k' }, body: '{}' }));
    await jest.advanceTimersByTimeAsync(SEND_TIMEOUT_MS - 1);
    expect(asked.outcome).toBeUndefined();
    // It goes as supabase-js asked it, with a signal the phone can stop it with.
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(`${BASE}/auth/v1/token?grant_type=refresh_token`);
    expect(init).toMatchObject({ method: 'POST', headers: { apikey: 'k' }, body: '{}' });
    expect(init.signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(asked).toMatchObject({ outcome: 'failed', value: { name: 'AbortError' } });
    expect(init.signal?.aborted).toBe(true);

    // An answer that starts and then stops coming is stopped at the same time: the time runs to the last of it.
    mockFetch.mockReset();
    mockFetch.mockResolvedValueOnce(reply(200, { ok: true }));
    const started = await server.timedFetch(`${BASE}/rest/v1/rpc/my_companies`, { method: 'POST' });
    expect(started.status).toBe(200);
    const body = mockFetch.mock.calls[0][1].signal!;
    await jest.advanceTimersByTimeAsync(SEND_TIMEOUT_MS - 1);
    expect(body.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(body.aborted).toBe(true);
  });

  it('is stopped sooner when its caller stops it', async () => {
    jest.useFakeTimers();
    mockFetch.mockImplementation(noAnswer);
    const round = new AbortController();
    const asked = watch(server.timedFetch(`${BASE}/rest/v1/rpc/push_records`, { method: 'POST', signal: round.signal }));
    await jest.advanceTimersByTimeAsync(1_000);
    expect(asked.outcome).toBeUndefined();
    round.abort();
    await jest.advanceTimersByTimeAsync(0);
    expect(asked).toMatchObject({ outcome: 'failed', value: { name: 'AbortError' } });
    // One its caller stopped already never waits at all.
    const before = new AbortController();
    before.abort();
    const late = watch(server.timedFetch(`${BASE}/rest/v1/rpc/push_records`, { method: 'POST', signal: before.signal }));
    await jest.advanceTimersByTimeAsync(0);
    expect(late).toMatchObject({ outcome: 'failed', value: { name: 'AbortError' } });
  });

  it('gives an edge function longer than delete-account’s own minute, so that one is what ends it', async () => {
    jest.useFakeTimers();
    mockFetch.mockImplementation(noAnswer);
    const asked = watch(server.timedFetch(`${BASE}/functions/v1/delete-account`, { method: 'POST' }));
    const sent = mockFetch.mock.calls[0][1].signal!;
    await jest.advanceTimersByTimeAsync(server.DELETE_TIMEOUT_MS);
    expect(asked.outcome).toBeUndefined();
    expect(sent.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(asked).toMatchObject({ outcome: 'failed', value: { name: 'AbortError' } });
  });

  describe('through supabase-js itself', () => {
    const clients: SupabaseClient[] = [];
    let warned: jest.SpyInstance;
    beforeEach(async () => {
      warned = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      jest.useFakeTimers({ now: Date.parse('2026-11-20T06:00:00Z') });
      mockCreateClient.mockImplementation((...args: unknown[]) => {
        const made = actual.createClient(...(args as Parameters<typeof actual.createClient>));
        clients.push(made);
        return made;
      });
      await safeStorage.removeItem(KEY);
    });
    afterEach(async () => {
      for (const made of clients.splice(0)) await made.auth.stopAutoRefresh();
      jest.useRealTimers();
      mockCreateClient.mockImplementation(fakeClient);
      warned.mockRestore();
      await safeStorage.removeItem(KEY);
    });

    it('a sign-in and a read with no answer say the server could not be reached, after 30 seconds', async () => {
      mockFetch.mockImplementation(noAnswer);
      const app = restartedApp();
      const signingIn = watch(app.signIn('avery@example.com', 'haulroad88'));
      await jest.advanceTimersByTimeAsync(SEND_TIMEOUT_MS - 1);
      expect(signingIn.outcome).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(signingIn).toEqual({ outcome: 'answered', value: { ok: false, error: UNREACHABLE } });
      expect(mockFetch.mock.calls[0][0]).toBe(`${BASE}/auth/v1/token?grant_type=password`);

      const finding = watch(app.myCompanies());
      await jest.advanceTimersByTimeAsync(SEND_TIMEOUT_MS - 1_000);
      expect(finding.outcome).toBeUndefined();
      await jest.advanceTimersByTimeAsync(2_000);
      expect(finding).toEqual({ outcome: 'answered', value: { ok: false, error: UNREACHABLE } });
      expect(mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0]).toBe(`${BASE}/rest/v1/rpc/my_companies`);
    });

    it('the read of every kind with no answer is given up after 30 seconds, in the words of no signal', async () => {
      mockFetch.mockImplementation(noAnswer);
      const now = Math.floor(Date.now() / 1000);
      await safeStorage.setItem(KEY, JSON.stringify({ access_token: token('u-sam', now + 3600), refresh_token: 'r-1', token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, user: SAM_USER }));
      const app = restartedApp();
      const reading = watch(app.companyTransport('c-a').pull!(0, 200, null, 'all'));
      await jest.advanceTimersByTimeAsync(SEND_TIMEOUT_MS - 1_000);
      expect(reading.outcome).toBeUndefined();
      await jest.advanceTimersByTimeAsync(2_000);
      expect(reading).toMatchObject({ outcome: 'failed', value: { trouble: 'unreachable', message: UNREACHABLE } });
      // Given up, not missing: the phone does not go back to the read of the four kinds for want of signal.
      expect(missingRead(reading.value)).toBe(false);
      // It went to the new read, with every argument named: no window is sent as null, not left out.
      const [url, init] = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
      expect(url).toBe(`${BASE}/rest/v1/rpc/read_company_records`);
      expect(JSON.parse(String(init.body))).toEqual({ company_id: 'c-a', after: 0, max: 200, since: null });
    });

    it('a refresh with no answer is given up, the session kept, and the next round sends once answers come again', async () => {
      let answering = false;
      mockFetch.mockImplementation(async (url, init) => {
        const path = url.replace(BASE, '');
        if (!answering) return noAnswer(url, init);
        const now = Math.floor(Date.now() / 1000);
        if (path === '/auth/v1/token?grant_type=refresh_token') {
          return reply(200, { access_token: token('u-sam', now + 3600), refresh_token: 'r-2', token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, user: SAM_USER });
        }
        if (path === '/rest/v1/rpc/push_records') return reply(200, { accepted: [{ key: 'shift:s1', rev: 'r1' }], ignored: [] });
        return reply(404, { message: 'Not found' });
      });
      // The access token ran out while the app was closed.
      const t0 = Math.floor(Date.now() / 1000);
      await safeStorage.setItem(KEY, JSON.stringify({ access_token: token('u-sam', t0 - 60), refresh_token: 'r-1', token_type: 'bearer', expires_in: 3600, expires_at: t0 - 60, user: SAM_USER }));
      const app = restartedApp();
      const first = watch(app.companyTransport('c-a').push([change('shift:s1', 'r1')]));
      await runUntil(() => first.outcome !== undefined, 3 * 60_000);
      // Given up, as with no signal: the records wait, and nobody is signed out.
      expect(first).toMatchObject({ outcome: 'failed', value: { trouble: 'unreachable' } });
      // After the one request's 30 seconds, not after however long its answer would have taken.
      expect(Date.now() - t0 * 1000).toBeLessThanOrEqual(SEND_TIMEOUT_MS + 1_000);
      expect(JSON.parse((await safeStorage.getItem(KEY)) ?? 'null')).toMatchObject({ refresh_token: 'r-1', user: { id: 'u-sam' } });

      // The answers come again: nothing is left waiting on the request that never ended.
      answering = true;
      await jest.advanceTimersByTimeAsync(2 * 60_000);
      expect(await settled(app.companyTransport('c-a').push([change('shift:s1', 'r1')]))).toMatchObject({ took: [{ key: 'shift:s1', rev: 'r1' }] });
      expect(JSON.parse((await safeStorage.getItem(KEY)) ?? 'null')).toMatchObject({ refresh_token: 'r-2', user: { id: 'u-sam' } });
    });

    it('delete-account keeps its own minute, past the 30 seconds of any other request', async () => {
      let functionAsked: { at: number; signal?: AbortSignal | null } | null = null;
      mockFetch.mockImplementation(async (url, init) => {
        const path = url.replace(BASE, '');
        const now = Math.floor(Date.now() / 1000);
        if (path === '/auth/v1/token?grant_type=password') {
          return reply(200, { access_token: token(AVERY.id, now + 3600), refresh_token: 'r-1', token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, user: AVERY_USER });
        }
        if (path === '/auth/v1/user') return reply(200, AVERY_USER);
        if (path === '/functions/v1/delete-account') functionAsked = { at: Date.now(), signal: init?.signal };
        return noAnswer(url, init);
      });
      const app = restartedApp();
      const deleting = watch(app.deleteAccount('avery@example.com', 'haulroad88'));
      await runUntil(() => functionAsked !== null, 10_000);
      const asked = functionAsked as unknown as { at: number; signal?: AbortSignal | null };
      expect(asked).not.toBeNull();
      await jest.advanceTimersByTimeAsync(asked.at + SEND_TIMEOUT_MS + 1_000 - Date.now());
      expect(deleting.outcome).toBeUndefined();
      expect(asked.signal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(asked.at + app.DELETE_TIMEOUT_MS - 1 - Date.now());
      expect(deleting.outcome).toBeUndefined();
      // Its own minute ends it: whether the sign-in went is not known, and Supabase Auth says it is still there.
      await jest.advanceTimersByTimeAsync(1_000);
      expect(deleting).toMatchObject({ outcome: 'answered', value: { ok: false, answer: { kind: 'not_known' } } });
    });
  });
});
