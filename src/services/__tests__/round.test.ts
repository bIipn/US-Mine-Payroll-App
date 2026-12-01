// A round of the phone's sync with its company, against a fake company server: what was made here
// first, then who the phone's sign-in is, then the company's records page by page, then what still
// waits and the phone's changes of the four kinds made from what it just read. Made-up company,
// people, units and sheets; no request leaves the test.
import type { TimedKind } from '../../domain/keep';
import { readPushAnswer } from '../../domain/serverAnswers';
import type { Change, PushAnswer, ReceivedRow, Standing, SyncKind } from '../../domain/sync';
import { startedLunch } from '../../domain/time';
import type { AreaExam, AreaSheet, DeniedPunch, Equipment, Inspection, LeaveEntry, Mrf, OperatingLog, Shift } from '../../domain/types';

jest.mock('expo-network', () => ({
  getNetworkStateAsync: async () => ({ isConnected: true }),
  addNetworkStateListener: () => ({ remove() {} }),
}));

/** The reminders a round hands over again: here only that it did, and when. */
const mockHandOver = jest.fn();
jest.mock('../reminders', () => ({ syncReminders: async () => mockHandOver() }));

/** Every SHA-256 the app works out, by what it was worked out from: a record's version is one. */
const mockHashed: string[] = [];
jest.mock('../../util/hash', () => {
  const actual = jest.requireActual<typeof import('../../util/hash')>('../../util/hash');
  return { ...actual, sha256: (text: string) => (mockHashed.push(text), actual.sha256(text)) };
});

/**
 * Values a newer build writes that this version of the app does not have: a checklist held for parts, a meal note
 * for an on-duty meal, a step in a request's history, parts ordered, and a request's urgent priority. A row with one
 * is passed over until the test updates the app (`mockUpdated.now`); the app then reads them as values it has, and
 * keeps the row as it came.
 */
const mockUpdated = { now: false };
jest.mock('../../domain/recordShape', () => {
  const actual = jest.requireActual<typeof import('../../domain/recordShape')>('../../domain/recordShape');
  const asKnown = (kind: string, d: Record<string, unknown>) => {
    if (kind === 'inspection' && d.result === 'held_for_parts') return { ...d, result: 'defect' };
    if (kind === 'shift' && d.mealNote === 'on_duty_meal') return { ...d, mealNote: 'worked_through' };
    if (kind === 'mrf' && Array.isArray(d.history)) {
      d = { ...d, history: d.history.map((step: { status?: unknown }) => (step?.status === 'parts_ordered' ? { ...step, status: 'in_progress' } : step)) };
    }
    if (kind === 'mrf' && d.priority === 'urgent') return { ...d, priority: 'high' };
    return d;
  };
  return {
    ...actual,
    problemWith: (kind: Parameters<typeof actual.problemWith>[0], d: Record<string, unknown>, options?: { strict?: boolean }) =>
      actual.problemWith(kind, mockUpdated.now ? asKnown(kind, d) : d, options),
  };
});

type Loaded = {
  sync: typeof import('../sync');
  store: typeof import('../../store/useStore');
  domain: typeof import('../../domain/sync');
  keep: typeof import('../../domain/keep');
};

/** A build that connects: not a preview, no sample crew, a server named. */
function build(): Loaded {
  const saved = process.env;
  process.env = {
    ...saved,
    EXPO_PUBLIC_DEMO: '0',
    EXPO_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
    EXPO_PUBLIC_SUPABASE_KEY: 'sb_publishable_test',
    EXPO_PUBLIC_ROSTER: 'Quill, Avery | Supervisor | supervisor\nRook, Blake | Loader Operator',
  };
  let loaded: Loaded | undefined;
  jest.isolateModules(() => {
    loaded = { sync: require('../sync'), store: require('../../store/useStore'), domain: require('../../domain/sync'), keep: require('../../domain/keep') };
  });
  process.env = saved;
  return loaded!;
}

const AVERY = { firstName: 'Avery', lastName: 'Quill' };
const COMPANY = { id: 'c-a', name: 'Test Pit A', role: 'supervisor' as const, userId: 'u-avery', email: 'avery@example.test' };
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};
const took = (changes: readonly { key: string; rev: string }[]): PushAnswer => ({ took: changes.map(({ key, rev }) => ({ key, rev })), stale: [], floored: [], held: [], unconfirmed: [] });

type Which = 'reference' | 'all';
const REFERENCE: readonly string[] = ['settings', 'employee', 'equipment', 'areaSheet'];

/** The company's server: what it holds, and every call made to it, in order. */
function company(app: Loaded, options: { standing?: Standing | null; settings?: boolean } = {}) {
  const calls: string[] = [];
  /** Which read each pull asked for, and its window. */
  const reads: string[] = [];
  /** The abort signal each pull was handed. */
  const signals: (AbortSignal | undefined)[] = [];
  // The company's settings, the same as the phone's: nothing about them to send.
  const rows = options.settings === false ? [] : [rowOf(app, 'settings', app.domain.sharedSettings(app.store.useStore.getState().settings))];
  /** Of a row of the seven kinds: when the company last wrote it, and whether this phone's sign-in sent it first. */
  const written = new Map<ReceivedRow, { at: number; own: boolean }>();
  let answer: (changes: readonly { key: string; kind: string; rev: string }[]) => PushAnswer = took;
  let pull: ((after: number, max: number, since: number | null, which: Which) => Promise<ReceivedRow[]>) | null = null;
  /**
   * Whether a read sends a row, as the server's do (spec section 2): the four kinds' read those four alone; every
   * kind's read every kind, and within its window a row of the seven kinds only when it is a deletion, this sign-in
   * sent it first, it is open, or its time or its last write is at or after the window's start.
   */
  const sends = (row: ReceivedRow, since: number | null, which: Which) => {
    if (REFERENCE.includes(row.kind)) return true;
    if (which === 'reference') return false;
    if (since === null || row.deleted) return true;
    const kind = row.kind as TimedKind;
    const data = row.data as object;
    const requests = rows.filter((r) => r.kind === 'mrf' && !r.deleted).map((r) => r.data as Mrf);
    const time = app.keep.recordTime(kind, data);
    const { at, own } = written.get(row) ?? { at: time ?? 0, own: false };
    return own || app.keep.stillOpen(kind, data, requests) || time === null || time >= since || at >= since;
  };
  /** What the company sends a read after a cursor. */
  const serve = async (after: number, max: number, since: number | null, which: Which) => rows.filter((r) => r.seq > after && sends(r, since, which)).slice(0, max);
  const transport = {
    company: COMPANY.id,
    async push(changes: readonly { key: string; kind: string; rev: string }[]) {
      calls.push(`push ${[...new Set(changes.map((c) => c.kind))].join(',')}`);
      return answer(changes);
    },
    async pull(after: number, max: number, since: number | null, which: Which, signal?: AbortSignal) {
      calls.push(`pull ${after}`);
      reads.push(`${which}, since ${String(since)}`);
      signals.push(signal);
      return pull ? pull(after, max, since, which) : serve(after, max, since, which);
    },
    async standing() {
      calls.push('standing');
      return options.standing === undefined ? { role: 'supervisor' as const, name: AVERY, person: null, personFrom: null } : options.standing;
    },
    async companyRow() {
      calls.push('companyRow');
      return { name: 'Test Pit A', state: 'NV', pay: null };
    },
  };
  return {
    calls,
    reads,
    signals,
    rows,
    serve,
    transport,
    answerWith: (next: typeof answer) => (answer = next),
    pullWith: (next: typeof pull) => (pull = next),
    connect: () => app.sync.setSyncTransport(transport),
    /**
     * The company writes a record: its row takes the place of the one the company had of it, with the next seq.
     * `at` is when it was written (now, unless given); `own`, that this phone's sign-in sent it first.
     */
    hold: (kind: ReceivedRow['kind'], data: { id: string } & object, { at = Date.now(), own = false } = {}) => {
      const was = rows.findIndex((r) => r.kind === kind && r.id === data.id);
      if (was >= 0) rows.splice(was, 1);
      const row = rowOf(app, kind, data);
      written.set(row, { at, own });
      rows.push(row);
      return row;
    },
  };
}

let seq = 0;
const rowOf = (app: Loaded, kind: ReceivedRow['kind'], data: { id?: string } & object): ReceivedRow => {
  seq += 1;
  return { kind, id: kind === 'settings' ? 'company' : data.id!, rev: app.domain.revOf(data), seq, deleted: false, data };
};
const sheet = (extra = {}) => ({ id: 'test-bench', title: 'Test bench', rows: [{ id: 'r1', label: 'Walkways' }], active: true, ...extra });
const shift = { id: 'sh-1', employeeId: 'emp-test', clockIn: { at: 1_763_300_000_000 }, clockOut: { at: 1_763_330_000_000 }, lunches: [], breaks: [] };

/** A phone joined to Test Pit A with Avery's supervisor sign-in, a shift of its own to send. */
function phone() {
  const app = build();
  const { useStore } = app.store;
  useStore.getState().ensureSeeded();
  useStore.getState().connectCompany(COMPANY, { id: COMPANY.userId, email: COMPANY.email });
  useStore.setState({ shifts: [shift], settings: { ...useStore.getState().settings, company: { name: 'Test Pit A', state: 'NV', pay: null } } });
  return { app, useStore, stop: app.sync.startSync() };
}

beforeEach(() => {
  seq = 0;
});

describe('a round', () => {
  it('sends what was made here, asks who the sign-in is, reads the company’s records, then sends the rest', async () => {
    const { app, useStore, stop } = phone();
    const server = company(app);
    server.rows.push(rowOf(app, 'areaSheet', sheet()));
    server.connect();
    await settle();
    expect(server.calls).toEqual(['push shift', 'standing', 'pull 0', 'pull 2', 'pull 0', 'pull 2']);
    // A fresh sign-in reads the four kinds first, then every kind from 0 in the same round.
    expect(server.reads.map((read) => read.split(',')[0])).toEqual(['reference', 'reference', 'all', 'all']);
    expect(useStore.getState().areaSheets).toEqual([sheet()]);
    expect(useStore.getState().receiving).toMatchObject({ role: 'supervisor', name: AVERY, cursor: 2 });

    // A supervisor's change to the sheet goes after the next read, made from the version read.
    server.calls.length = 0;
    useStore.setState({ areaSheets: [sheet({ title: 'Test bench north' })] });
    await app.sync.syncNow();
    expect(server.calls).toEqual(['standing', 'pull 2', 'push areaSheet']);
    expect(useStore.getState().synced['areaSheet:test-bench']).toBe(app.domain.revOf(sheet({ title: 'Test bench north' })));
    stop();
  });

  it('reads the standing even when the send was turned away, and stops there for a sign-in off the roster', async () => {
    const { app, useStore, stop } = phone();
    const server = company(app, { standing: null });
    server.answerWith(() => {
      throw app.domain.sendError('not_member', 'This account is not on the company’s roster any more.');
    });
    server.connect();
    await settle();
    expect(server.calls).toEqual(['push shift', 'standing']);
    expect(useStore.getState().receiving?.role).toBe('none');
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ failed: true, trouble: 'not_member' });
    stop();
  });

  it('stops when MineMuster has stopped for the company, and says so', async () => {
    const { app, stop } = phone();
    const server = company(app);
    server.pullWith(async () => {
      throw app.domain.sendError('closed', 'MineMuster is not active for this company.');
    });
    server.connect();
    await settle();
    expect(server.calls).toEqual(['push shift', 'standing', 'pull 0']);
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ failed: true, trouble: 'closed' });
    stop();
  });

  it('reads and sends again when the server holds a newer version than the change was made from, at most twice', async () => {
    const { app, useStore, stop } = phone();
    const server = company(app);
    server.rows.push(rowOf(app, 'areaSheet', sheet()));
    server.connect();
    await settle();
    server.calls.length = 0;
    server.answerWith((changes) => ({ took: [], stale: changes.map(({ key, rev }) => ({ key, rev })), floored: [], held: [], unconfirmed: [] }));
    useStore.setState({ areaSheets: [sheet({ title: 'Test bench north' })] });
    await app.sync.syncNow();
    expect(server.calls).toEqual(['standing', 'pull 2', 'push areaSheet', 'pull 2', 'push areaSheet', 'pull 2', 'push areaSheet']);
    stop();
  });

  it('holds what the company would not take from this sign-in, counts it apart, and does not send it again', async () => {
    const { app, useStore, stop } = phone();
    const server = company(app);
    server.answerWith((changes) => ({ took: [], stale: [], floored: [], held: changes.map(({ key, rev }) => ({ key, rev, reason: 'supervisor_only' as const })), unconfirmed: [] }));
    server.connect();
    await settle();
    // The company's first answer about the sign-in (a supervisor's, from not knowing) lets what was held go once more:
    // it goes again after the read, in the same round, and is held again.
    expect(server.calls.filter((call) => call.startsWith('push'))).toEqual(['push shift', 'push shift']);
    expect(useStore.getState().receiving?.held).toEqual({ 'shift:sh-1': { rev: app.domain.revOf(shift), reason: 'supervisor_only' } });
    expect(useStore.getState().synced['shift:sh-1']).toBeUndefined();
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, notTaken: 1 });
    server.calls.length = 0;
    await app.sync.syncNow();
    expect(server.calls).toEqual(['standing', 'pull 1']);
    stop();
  });

  it('applies nothing read after the phone is disconnected', async () => {
    const { app, useStore, stop } = phone();
    const server = company(app);
    let answer: (rows: ReceivedRow[]) => void = () => undefined;
    server.pullWith(() => new Promise((resolve) => (answer = resolve)));
    server.connect();
    await settle();
    expect(server.calls).toEqual(['push shift', 'standing', 'pull 0']);
    app.sync.setSyncTransport(null);
    // The read under way was handed the round's abort signal, and is aborted with it.
    expect(server.signals.map((signal) => signal?.aborted)).toEqual([true]);
    answer([rowOf(app, 'areaSheet', sheet())]);
    await settle();
    expect(useStore.getState().areaSheets).toEqual([]);
    expect(useStore.getState().receiving?.cursor).toBe(0);
    stop();
  });

  it('starts a company that never sent its settings from its own row, once', async () => {
    const { app, useStore, stop } = phone();
    useStore.setState({ settings: { ...useStore.getState().settings, company: { name: '', state: '', pay: null } } });
    const server = company(app, { settings: false });
    server.connect();
    await settle();
    expect(server.calls).toEqual(['push shift', 'standing', 'pull 0', 'companyRow', 'pull 0', 'push settings']);
    expect(useStore.getState().settings.company).toMatchObject({ name: 'Test Pit A', state: 'NV' });
    server.calls.length = 0;
    await app.sync.syncNow();
    expect(server.calls).not.toContain('companyRow');
    stop();
  });
});

describe('the company’s records, a page at a time', () => {
  afterEach(() => jest.useRealTimers());

  it('halves the next page after one that had no answer in time', async () => {
    jest.useFakeTimers();
    const { app, useStore, stop } = phone();
    const server = company(app);
    server.pullWith(() => new Promise(() => undefined));
    server.connect();
    await jest.advanceTimersByTimeAsync(31_000);
    expect(useStore.getState().receiving?.pageSize).toBe(100);
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ failed: true, trouble: 'unreachable' });
    stop();
  });

  it('reads again every five minutes while the app is open', async () => {
    jest.useFakeTimers();
    const { app, stop } = phone();
    const server = company(app);
    server.connect();
    await jest.advanceTimersByTimeAsync(10);
    const before = server.calls.filter((c) => c === 'standing').length;
    await jest.advanceTimersByTimeAsync(app.sync.RECEIVE_EVERY_MS + 10);
    expect(server.calls.filter((c) => c === 'standing').length).toBe(before + 1);
    stop();
    await jest.advanceTimersByTimeAsync(app.sync.RECEIVE_EVERY_MS + 10);
    expect(server.calls.filter((c) => c === 'standing').length).toBe(before + 1);
  });
});

describe('what the server will not take as it is', () => {
  /** The server turns the shift down for what is in it, at any version, and takes everything else. */
  const refusing = (app: Loaded) => (changes: readonly { key: string; kind: string; rev: string }[]) => {
    if (changes.some((c) => c.key === 'shift:sh-1')) throw app.domain.sendError('refused', 'The record is not one the server can take.');
    return took(changes);
  };

  it('counts only what waits at the version the server turned down, and nothing once the link changes', async () => {
    const { app, useStore, stop } = phone();
    const status = () => app.sync.useSyncStatus.getState();
    const server = company(app);
    server.answerWith(refusing(app));
    server.connect();
    await settle();
    expect(status()).toMatchObject({ waiting: 1, stuck: 1 });

    // A new link asks the server again: nothing is stuck until it turns the record down again.
    app.sync.setSyncTransport(null);
    expect(status()).toMatchObject({ server: false, waiting: 0, stuck: 0 });
    server.connect();
    await settle();
    expect(status()).toMatchObject({ waiting: 1, stuck: 1 });

    // Changed on the phone, it is a version the server has not turned down: it waits to go, and is not stuck.
    server.answerWith(took);
    useStore.setState({ shifts: [{ ...shift, clockOut: { at: shift.clockOut.at + 60_000 } }] });
    expect(status()).toMatchObject({ waiting: 1, stuck: 0 });
    stop();
  });
});

// ---- Every kind of record, within the window --------------------------------------------------------------

describe('the company’s records, every kind within the window', () => {
  // Wednesday, November 18, 2026, 10 AM, by the phone's clock.
  const NOW = new Date(2026, 10, 18, 10, 0).getTime();
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const LEE = { firstName: 'Lee', lastName: 'Park' };
  /** Lee Park on the company's roster. */
  const lee = { id: 'emp-lee', ...LEE, role: 'employee' as const, active: true };
  /** An equipment checklist marked all OK, signed at `at`: closed, as nothing on it is a Bad Order. */
  const checklist = (id: string, employeeId: string, at: number) => ({
    id,
    equipmentId: 'eq-test',
    employeeId,
    templateId: 'operator_equipment_checklist',
    templateVersion: 1,
    startedAt: at - 10 * MINUTE,
    submittedAt: at,
    meter: 1200,
    answers: [{ itemId: 'tires', answer: 'ok' }],
    result: 'pass',
  });
  const ids = (records: readonly { id: string }[]) => records.map((r) => r.id).sort();
  /** Lets a round run to its end on the fake clock: the warm-up's turns, the reads and the sends. */
  const run = () => jest.advanceTimersByTimeAsync(100);

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    mockHandOver.mockReset();
    mockUpdated.now = false;
  });
  afterEach(() => jest.useRealTimers());

  it('at start-up works out every record’s version in chunks before anything counts, saying it is checking', async () => {
    const { app, useStore, stop } = phone();
    // 130 shifts made on this phone, besides the roster and the rest: more than a chunk of 50.
    const made = Array.from({ length: 130 }, (_, i) => ({ ...shift, id: `sh-${i + 1}` }));
    // And one record of every other kind, Bo Lark's where it is someone's: a unit and a sheet the company has too, and
    // a turned-down punch, paid leave, a checklist, a use of the unit, an exam and a request made here.
    const unit: Equipment = { id: 'eq-test', unit: 'L-1', category: 'loader', make: 'Made-up', model: 'L 1', status: 'ready', meter: 12, meterUnit: 'hrs' };
    const bench: AreaSheet = sheet();
    const denied: DeniedPunch = { id: 'dn-1', employeeId: 'emp-bo', at: NOW - HOUR, action: 'clock_in', reason: 'outside' };
    const leave: LeaveEntry = { id: 'lv-1', employeeId: 'emp-bo', day: NOW - DAY, type: 'pto', hours: 800, enteredBy: 'emp-ana', at: NOW - DAY };
    const signed: Inspection = {
      id: 'in-1',
      equipmentId: unit.id,
      category: 'loader',
      employeeId: 'emp-bo',
      templateId: 'operator_equipment_checklist',
      templateVersion: 1,
      startedAt: NOW - HOUR - 10 * MINUTE,
      submittedAt: NOW - HOUR,
      meter: 12,
      answers: [{ itemId: 'tires', answer: 'ok' }],
      result: 'pass',
    };
    const use: OperatingLog = { id: 'op-1', equipmentId: unit.id, employeeId: 'emp-bo', inspectionId: signed.id, startAt: NOW - HOUR, startMeter: 12 };
    const exam: AreaExam = {
      id: 'ex-1',
      sheetId: bench.id,
      area: bench.title,
      employeeId: 'emp-bo',
      shift: 'day',
      startedAt: NOW - 2 * HOUR,
      submittedAt: NOW - HOUR,
      rows: [{ id: 'r1', label: 'Walkways', guarding: 'ok', electrical: 'ok', access: 'ok' }],
      conditions: [],
    };
    const request: Mrf = {
      id: 'mr-1',
      number: 1001,
      requestedBy: 'emp-bo',
      createdAt: NOW - HOUR,
      equipmentId: unit.id,
      description: 'Left mirror cracked.',
      priority: 'routine',
      items: [],
      taggedOut: false,
      status: 'open',
      history: [{ at: NOW - HOUR, by: 'emp-bo', status: 'open' }],
    };
    useStore.setState({ shifts: made, equipment: [unit], areaSheets: [bench], denied: [denied], leave: [leave], inspections: [signed], opLogs: [use], exams: [exam], mrfs: [request] });
    const status = () => app.sync.useSyncStatus.getState();
    const server = company(app);
    // The company's own copies, so the phone's records are worked out by nothing but the phone: a version is kept with the object.
    server.hold('equipment', { ...unit });
    server.hold('areaSheet', { ...bench });
    /** The shifts whose version has been worked out, once for each time it was. */
    const hashed = () => mockHashed.filter((text) => text.includes('"employeeId":"emp-test"')).map((text) => /"id":"([^"]+)"/.exec(text)![1]);
    /** Each change of what the records row says, with how many calls the company had had by then. */
    const said: { checking?: boolean; waiting: number; calls: number }[] = [];
    /** What had been worked out when the warm-up ended, and when the first count was said. */
    let warmed: string[] | null = null;
    let firstCount: string[] | null = null;
    const unwatch = app.sync.useSyncStatus.subscribe((s) => {
      said.push({ checking: s.checking, waiting: s.waiting, calls: server.calls.length });
      if (s.checking === false && firstCount === null) firstCount = [...mockHashed];
    });
    const warmRevs = app.domain.warmRevs;
    const warming = jest.spyOn(app.domain, 'warmRevs').mockImplementation(async (...args) => {
      await warmRevs(...args);
      // The start-up's: the round works out the seven kinds again before it trims, after the read.
      warmed ??= [...mockHashed];
    });
    mockHashed.length = 0;
    /** Every record the phone held as the warm-up started: the roster the build names and one of every kind. */
    const every: { id: string }[] = [...useStore.getState().employees, unit, bench, ...made, denied, leave, signed, use, exam, request];

    server.connect();
    // Nothing has counted what waits: the records row says the phone is checking, and nothing has gone.
    expect(status()).toMatchObject({ server: true, checking: true, waiting: 0 });
    expect(app.domain.syncWords(status(), String)).toEqual({ title: 'Checking what is sent', sub: 'Everything is saved on this phone.', done: false, warn: false });
    // The first chunk of 50 records is done; the rest wait for the screen's next turns.
    const { employees, equipment, areaSheets } = useStore.getState();
    expect(hashed()).toHaveLength(50 - employees.length - equipment.length - areaSheets.length);
    // A record signed meanwhile is not counted yet either.
    const extra = { ...shift, id: 'sh-extra' };
    useStore.setState({ shifts: [...made, extra] });
    expect(status()).toMatchObject({ checking: true, waiting: 0 });

    await run();
    unwatch();
    warming.mockRestore();
    // The first count came once every version was worked out, ahead of the first send: every record made here. The new
    // unit and sheet are not counted before the phone has read the company's records.
    expect(said.find((s) => !s.checking)).toEqual({ checking: false, waiting: 137, calls: 0 });
    expect(server.calls.slice(0, 2)).toEqual(['push shift', 'push shift,denied,leave,inspection,opLog,exam,mrf']);
    expect(status()).toMatchObject({ checking: false, waiting: 0 });
    // Each version was worked out once: the counts and the round after the warm-up found them done.
    expect(hashed().sort()).toEqual(ids([...made, extra]));
    // Every kind: the warm-up worked out each record's version exactly once, and the first count none of them again.
    // The settings are worked out by the warm-up too; each count makes the record of the shared settings anew (Task
    // 12's concern 3, accepted), so they are not held to one.
    const times = (hashes: readonly string[], record: object) => hashes.filter((text) => text === app.domain.stableJson(record)).length;
    expect(warmed).not.toBeNull();
    expect(firstCount).not.toBeNull();
    const byFirstCount = firstCount!.slice(warmed!.length);
    for (const record of every) {
      expect({ id: record.id, warmUp: times(warmed!, record), firstCount: times(byFirstCount, record) }).toEqual({ id: record.id, warmUp: 1, firstCount: 0 });
    }
    expect(times(warmed!, app.domain.sharedSettings(useStore.getState().settings))).toBe(1);

    // Once per start of the app: connected again, it counts at once.
    app.sync.setSyncTransport(null);
    server.connect();
    expect(status().checking).toBe(false);
    expect(hashed()).toHaveLength(131);
    stop();
  });

  it('a fresh sign-in reads the four kinds to an empty page first, opens the account, then reads everything from 0 in the same round', async () => {
    const { app, useStore, stop } = phone();
    const avery = useStore.getState().employees.find((e) => e.lastName === 'Quill')!;
    const server = company(app);
    server.hold('areaSheet', sheet());
    // A shift of Avery's that another phone sent: not one of the four kinds.
    const elsewhere = { id: 'sh-avery', employeeId: avery.id, clockIn: { at: NOW - 3 * HOUR }, clockOut: { at: NOW - HOUR }, lunches: [], breaks: [] };
    server.hold('shift', elsewhere, { at: NOW - HOUR, own: true });
    /** Whether the account was open as each read was asked. */
    const asked: string[] = [];
    server.pullWith(async (after, max, since, which) => {
      asked.push(`${which} from ${after}: ${useStore.getState().session ? 'open' : 'not open'}`);
      return server.serve(after, max, since, which);
    });
    server.connect();
    await run();
    // The four kinds to an empty page, which opens Avery's account; then every kind from 0, within a supervisor's window.
    expect(asked).toEqual(['reference from 0: not open', 'reference from 2: not open', 'all from 0: open', 'all from 3: open']);
    const since = app.keep.keepFrom(NOW, 'supervisor');
    expect(server.reads).toEqual(['reference, since null', 'reference, since null', `all, since ${since}`, `all, since ${since}`]);
    expect(server.calls).toEqual(['push shift', 'standing', 'pull 0', 'pull 2', 'pull 0', 'pull 3']);
    expect(useStore.getState().session?.employeeId).toBe(avery.id);
    expect(useStore.getState().shifts).toContainEqual(elsewhere);
    expect(useStore.getState().receiving).toMatchObject({ reads: 2, cursor: 3 });
    expect(useStore.getState().receiving?.wholeAt).not.toBeNull();
    // Every read was handed the round's abort signal.
    expect(server.signals.map((signal) => signal?.aborted)).toEqual([false, false, false, false]);
    stop();
  });

  it('falls back to the four kinds when the new read is missing, and tries it again after 30 minutes', async () => {
    const { app, useStore, stop } = phone();
    const server = company(app);
    server.hold('areaSheet', sheet());
    /** Whether the server has the read of every kind: not until its migration is live. */
    let live = false;
    server.pullWith(async (after, max, since, which) => {
      if (which === 'all' && !live) throw Object.assign(app.domain.sendError('server', 'The company server is not ready to take records yet.'), { missingRead: true as const });
      return server.serve(after, max, since, which);
    });
    const windowed = () => `all, since ${app.keep.keepFrom(Date.now(), 'supervisor')}`;
    server.connect();
    await run();
    // The four kinds, which open the account; the new read, missing; the four kinds again from 0, in the same round.
    expect(server.reads).toEqual(['reference, since null', 'reference, since null', windowed(), 'reference, since null', 'reference, since null']);
    expect(useStore.getState().receiving).toMatchObject({ reads: 1, cursor: 2, wholeAt: null, keptFrom: null });
    expect(useStore.getState().areaSheets).toEqual([sheet()]);
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ failed: false, trouble: null });

    // For 30 minutes, the read every five minutes is the four kinds'.
    server.reads.length = 0;
    await jest.advanceTimersByTimeAsync(29 * MINUTE);
    expect(server.reads.length).toBeGreaterThan(0);
    expect(server.reads.filter((read) => !read.startsWith('reference'))).toEqual([]);
    // So is a fresh sign-in's meanwhile: it reads the four kinds to the end, and does not ask for every kind.
    useStore.setState({ receiving: null });
    server.reads.length = 0;
    await app.sync.syncNow();
    await run();
    expect(server.reads).toEqual(['reference, since null', 'reference, since null']);
    expect(useStore.getState().receiving).toMatchObject({ reads: 1, cursor: 2 });

    // Then the new read is tried again, and the server has it now: every kind from 0, within the window.
    live = true;
    server.reads.length = 0;
    await jest.advanceTimersByTimeAsync(10 * MINUTE);
    expect(server.reads).toContain(windowed());
    expect(useStore.getState().receiving).toMatchObject({ reads: 2, cursor: 2 });
    expect(useStore.getState().receiving?.wholeAt).not.toBeNull();
    stop();

    // Kept in memory only: a new start of the app, on a phone left at the four kinds' read, tries the new read at once.
    const later = phone();
    const fresh = later.useStore.getState().ensureReceiving()!;
    later.useStore.setState({ receiving: { ...fresh, role: 'supervisor', name: AVERY, reads: 1, cursor: 2, caughtUpAt: NOW } });
    const again = company(later.app);
    again.connect();
    await run();
    expect(again.reads[0]).toBe(`all, since ${later.app.keep.keepFrom(Date.now(), 'supervisor')}`);
    later.stop();
  });

  it('counts the 30 minutes after a missing read on the steady clock: a clock set back does not hold the read of every kind off for longer', async () => {
    const { app, useStore, stop } = phone();
    const server = company(app);
    /** Whether the server has the read of every kind. */
    let live = false;
    server.pullWith(async (after, max, since, which) => {
      if (which === 'all' && !live) throw Object.assign(app.domain.sendError('server', 'The company server is not ready to take records yet.'), { missingRead: true as const });
      return server.serve(after, max, since, which);
    });
    server.connect();
    await run();
    expect(useStore.getState().receiving).toMatchObject({ reads: 1 });

    // The phone's clock is set back two hours (by hand, or by the network), and the server's migration goes live.
    jest.setSystemTime(Date.now() - 2 * HOUR);
    live = true;
    const everyKind = () => server.reads.filter((read) => read.startsWith('all'));
    server.reads.length = 0;
    // For 30 minutes the read every five minutes is the four kinds'.
    await jest.advanceTimersByTimeAsync(29 * MINUTE);
    expect(server.reads.length).toBeGreaterThan(0);
    expect(everyKind()).toEqual([]);
    // Then the read of every kind is asked for again, whatever the phone's clock says: two hours behind, it would wait
    // two and a half.
    await jest.advanceTimersByTimeAsync(6 * MINUTE);
    expect(everyKind()).not.toEqual([]);
    expect(useStore.getState().receiving).toMatchObject({ reads: 2 });
    expect(useStore.getState().receiving?.wholeAt).not.toBeNull();
    stop();
  });

  it('reads with the window of the sign-in’s role, and trims after a catch-up', async () => {
    // Bo Lark's equipment checklists, none of them open: from 80 days ago, corrected at the company yesterday; from
    // 20 days ago; from 2 days ago.
    const old = checklist('in-old', 'emp-bo', NOW - 80 * DAY);
    const mid = checklist('in-mid', 'emp-bo', NOW - 20 * DAY);
    const recent = checklist('in-recent', 'emp-bo', NOW - 2 * DAY);
    /**
     * A fresh sign-in reading the company's records to the end, on a phone or in a browser: the reads of every kind,
     * what came, what stayed, and the most the trims let other people's records take.
     */
    const signIn = async (standing: Standing, { people = [] as readonly (typeof lee)[], web = false } = {}) => {
      const { app, useStore, stop } = phone();
      // react-native is imported lazily (babel-preset-expo), so the round goes by the Platform this file has.
      const browser = web ? jest.replaceProperty(require('react-native').Platform as { OS: string }, 'OS', 'web') : null;
      const server = company(app, { standing });
      for (const person of people) server.hold('employee', person);
      server.hold('inspection', old, { at: NOW - DAY });
      server.hold('inspection', mid, { at: NOW - 20 * DAY });
      server.hold('inspection', recent, { at: NOW - 2 * DAY });
      const came = new Set<string>();
      const unwatch = useStore.subscribe((state) => state.inspections.forEach((i) => came.add(i.id)));
      const budgets: number[] = [];
      const { trimKept } = useStore.getState();
      useStore.setState({ trimKept: (ctx, trim, budget) => (budgets.push(budget), trimKept(ctx, trim, budget)) });
      try {
        server.connect();
        await run();
      } finally {
        browser?.restore();
        unwatch();
        stop();
      }
      return {
        all: server.reads.filter((read) => read.startsWith('all')),
        came: [...came].sort(),
        kept: ids(useStore.getState().inspections),
        keptFrom: useStore.getState().receiving?.keptFrom,
        budgets,
        keepFrom: app.keep.keepFrom,
      };
    };

    // A supervisor's phone reads 70 days back. The old checklist comes, as it was written since, and goes after the catch-up.
    const boss = await signIn({ role: 'supervisor', name: AVERY, person: null, personFrom: null });
    const seventyDays = boss.keepFrom(NOW, 'supervisor');
    expect(boss.all).toEqual([`all, since ${seventyDays}`, `all, since ${seventyDays}`]);
    expect(boss.came).toEqual(['in-mid', 'in-old', 'in-recent']);
    expect(boss.kept).toEqual(['in-mid', 'in-recent']);
    expect(boss.keptFrom).toBe(seventyDays);
    expect(boss.budgets).toEqual([8_388_608]);

    // A crew sign-in reads 7 days back, the checklist from 20 days ago not at all; in a browser it keeps 1.5 MiB at most.
    const crew = await signIn({ role: 'employee', name: LEE, person: null, personFrom: null }, { people: [lee], web: true });
    const sevenDays = crew.keepFrom(NOW, 'employee');
    expect(crew.all).toEqual([`all, since ${sevenDays}`, `all, since ${sevenDays}`]);
    expect(crew.came).toEqual(['in-old', 'in-recent']);
    expect(crew.kept).toEqual(['in-recent']);
    expect(crew.keptFrom).toBe(sevenDays);
    expect(crew.budgets).toEqual([1_572_864]);
  });

  it('works out the versions of the seven kinds in chunks before it trims, and trims nothing when the read started again meanwhile', async () => {
    const { app, useStore, stop } = phone();
    const server = company(app);
    // Bo Lark's closed checklist from 80 days ago, which the company wrote again yesterday: it comes, and the trim lets it go.
    server.hold('inspection', checklist('in-old', 'emp-bo', NOW - 80 * DAY), { at: NOW - DAY });
    server.hold('inspection', checklist('in-recent', 'emp-bo', NOW - 2 * DAY), { at: NOW - 2 * DAY });
    const events: string[] = [];
    const epoch = () => useStore.getState().receiving!.epoch;
    const warmRevs = app.domain.warmRevs;
    /** The first time the seven kinds are worked out, the read starts again meanwhile, as a change of the sign-in's role starts it. */
    let startAgain = true;
    const warming = jest.spyOn(app.domain, 'warmRevs').mockImplementation(async (lists, ...rest) => {
      const s = useStore.getState();
      const seven = [s.shifts, s.denied, s.leave, s.inspections, s.opLogs, s.exams, s.mrfs];
      const ofTheSeven = lists.length === seven.length && lists.every((list, i) => list === seven[i]);
      events.push(ofTheSeven ? `work out the seven kinds, epoch ${epoch()}` : 'work out every record at start-up');
      await warmRevs(lists, ...rest);
      if (ofTheSeven && startAgain) {
        startAgain = false;
        useStore.getState().readsChanged({ company: COMPANY.id, account: COMPANY.userId, epoch: epoch() }, 2);
        events.push(`read again from 0, epoch ${epoch()}`);
      }
    });
    const { trimKept } = useStore.getState();
    useStore.setState({ trimKept: (ctx, trim, budget) => (events.push(`trim, epoch ${ctx.epoch}`), trimKept(ctx, trim, budget)) });
    try {
      server.connect();
      await run();
    } finally {
      warming.mockRestore();
      stop();
    }

    // The four kinds (epoch 2 once the standing read named the sign-in's role), then every kind from 0 under epoch 3. At
    // its end the seven kinds are worked out first; the read started again meanwhile, so nothing is trimmed for it. The
    // read of epoch 4 ends the same way, and then it trims.
    expect(events).toEqual([
      'work out every record at start-up',
      'work out the seven kinds, epoch 3',
      'read again from 0, epoch 4',
      'work out the seven kinds, epoch 4',
      'trim, epoch 4',
    ]);
    expect(server.reads.filter((read) => read.startsWith('all'))).toHaveLength(4);
    expect(ids(useStore.getState().inspections)).toEqual(['in-recent']);
    expect(useStore.getState().receiving?.keptFrom).toBe(app.keep.keepFrom(NOW, 'supervisor'));
  });

  it('after the whole read, reads with no window, so a record closed elsewhere while the phone was away longer than its window comes closed', async () => {
    const { app, useStore, stop } = phone();
    const server = company(app);
    // Bo Lark is on the clock as the phone first reads every kind: an open shift comes whatever its age.
    const open = { id: 'sh-bo', employeeId: 'emp-bo', clockIn: { at: NOW - DAY }, lunches: [], breaks: [] };
    server.hold('shift', open, { at: NOW - DAY });
    server.connect();
    await run();
    expect(useStore.getState().shifts).toContainEqual(open);
    expect(useStore.getState().receiving?.wholeAt).not.toBeNull();

    // The phone is away 80 days, longer than a supervisor's window. On the fifth day a supervisor set the shift's end.
    const end = NOW - DAY + 10 * HOUR;
    const closed = { ...open, clockOut: { at: end }, edits: [{ at: NOW + 5 * DAY, byEmployeeId: 'emp-ana', field: 'clockOut' as const, to: end, reason: 'Forgot to clock out' }] };
    server.hold('shift', closed, { at: NOW + 5 * DAY });
    jest.setSystemTime(NOW + 80 * DAY);
    // A read within the window would pass it over: it is closed, and both its time and its last write are older.
    const { cursor } = useStore.getState().receiving!;
    expect(await server.serve(cursor, 200, app.keep.keepFrom(Date.now(), 'supervisor'), 'all')).toEqual([]);

    /** Bo's shift on the phone after each write: open, closed or gone. */
    const seen: string[] = [];
    const unwatch = useStore.subscribe((state) => {
      const bo = state.shifts.find((s) => s.id === 'sh-bo');
      seen.push(!bo ? 'gone' : bo.clockOut ? 'closed' : 'open');
    });
    server.reads.length = 0;
    await app.sync.syncNow();
    await run();
    unwatch();
    // Every change after the cursor came: Bo's shift came closed, and then, closed and older than the window, it went.
    expect(server.reads).toEqual(['all, since null', 'all, since null']);
    expect(seen).toContain('closed');
    expect(seen[seen.length - 1]).toBe('gone');
    expect(useStore.getState().shifts.filter((s) => s.employeeId === 'emp-bo' && !s.clockOut)).toEqual([]);
    stop();
  });

  /** Watches Bo Lark's shift on the phone: the returned function stops, and answers what it was after each write. */
  const watchBo = (useStore: ReturnType<typeof phone>['useStore']) => {
    const seen: string[] = [];
    const unwatch = useStore.subscribe((state) => {
      const bo = state.shifts.find((s) => s.id === 'sh-bo');
      seen.push(!bo ? 'gone' : bo.clockOut ? 'closed' : 'open');
    });
    return () => (unwatch(), seen);
  };

  it('a start reads again from just below the first row it passed over, with no window, so a record closed while the phone was away comes closed', async () => {
    const { app, useStore, stop } = phone();
    const server = company(app);
    // Bo Lark is on the clock as the phone first reads every kind. A checklist of Bo's from yesterday was written by a
    // newer build, with a result this version does not have: the phone passes it over.
    const open = { id: 'sh-bo', employeeId: 'emp-bo', clockIn: { at: NOW - DAY }, lunches: [], breaks: [] };
    server.hold('shift', open, { at: NOW - DAY });
    const newer = { ...checklist('in-newer', 'emp-bo', NOW - DAY), result: 'held_for_parts' };
    const passed = server.hold('inspection', newer, { at: NOW - DAY });
    server.connect();
    await run();
    expect(useStore.getState().shifts).toContainEqual(open);
    expect(useStore.getState().receiving?.unreadable).toEqual(['inspection:in-newer']);
    const { wholeAt } = useStore.getState().receiving!;
    expect(wholeAt).not.toBeNull();

    // The phone is away 80 days, longer than a supervisor's window. On the fifth day a supervisor set the shift's end;
    // later an area sheet changed.
    const end = NOW - DAY + 10 * HOUR;
    const closed = { ...open, clockOut: { at: end }, edits: [{ at: NOW + 5 * DAY, byEmployeeId: 'emp-ana', field: 'clockOut' as const, to: end, reason: 'Forgot to clock out' }] };
    server.hold('shift', closed, { at: NOW + 5 * DAY });
    server.hold('areaSheet', sheet());
    jest.setSystemTime(NOW + 80 * DAY);

    // The next start of the app (onRehydrateStorage), and its round.
    const stopWatching = watchBo(useStore);
    server.calls.length = 0;
    server.reads.length = 0;
    useStore.getState().readUnreadableAgain();
    await app.sync.syncNow();
    await run();
    const seen = stopWatching();
    // Every change after the row passed over came, with no window: Bo's shift came closed, and then, closed and older
    // than the window, it went. The sheet came. The row passed over came again and is still on the list, and the phone
    // is as whole as it was.
    expect(seen).toContain('closed');
    expect(seen[seen.length - 1]).toBe('gone');
    expect(useStore.getState().areaSheets).toEqual([sheet()]);
    expect(useStore.getState().receiving?.unreadable).toEqual(['inspection:in-newer']);
    expect(useStore.getState().receiving?.wholeAt).toBe(wholeAt);
    expect(server.reads).toEqual(['all, since null', 'all, since null']);
    expect(server.calls.filter((call) => call.startsWith('pull'))[0]).toBe(`pull ${passed.seq - 1}`);
    stop();
  });

  it('a close this version passed over comes once the app is updated, however long ago it was written', async () => {
    const { app, useStore, stop } = phone();
    const server = company(app);
    // Bo Lark is on the clock as the phone first reads every kind.
    const open = { id: 'sh-bo', employeeId: 'emp-bo', clockIn: { at: NOW - DAY }, lunches: [], breaks: [] };
    server.hold('shift', open, { at: NOW - DAY });
    server.connect();
    await run();
    expect(useStore.getState().shifts).toContainEqual(open);

    // On the sixth day a supervisor on a newer build set the shift's end, with a meal note this version does not have.
    // The phone reads it that day and passes it over, so it holds the shift open still.
    jest.setSystemTime(NOW + 6 * DAY);
    const end = NOW - DAY + 10 * HOUR;
    const closed = {
      ...open,
      clockOut: { at: end },
      mealNote: 'on_duty_meal',
      edits: [{ at: NOW + 6 * DAY, byEmployeeId: 'emp-ana', field: 'clockOut' as const, to: end, reason: 'Forgot to clock out' }],
    };
    server.hold('shift', closed);
    await app.sync.syncNow();
    await run();
    expect(useStore.getState().receiving?.unreadable).toEqual(['shift:sh-bo']);
    expect(useStore.getState().shifts).toContainEqual(open);
    // The next day an area sheet changed, and the phone read past it.
    jest.setSystemTime(NOW + 7 * DAY);
    server.hold('areaSheet', sheet());
    await app.sync.syncNow();
    await run();
    expect(useStore.getState().areaSheets).toEqual([sheet()]);

    // On the 80th day the app is updated, and reads that meal note. Its start reads again from just below the close,
    // with no window: the close comes, though it is closed and Bo's, and both its time and its last write are older
    // than the window. Then, closed and older than the window, it goes.
    jest.setSystemTime(NOW + 80 * DAY);
    mockUpdated.now = true;
    const stopWatching = watchBo(useStore);
    useStore.getState().readUnreadableAgain();
    await app.sync.syncNow();
    await run();
    const seen = stopWatching();
    expect(seen).toContain('closed');
    expect(seen[seen.length - 1]).toBe('gone');
    expect(useStore.getState().receiving?.unreadable).toEqual([]);
    stop();
  });

  it('a row passed over outside the window stays on the list until it is read', async () => {
    const { app, useStore, stop } = phone();
    const server = company(app);
    // A checklist of Bo Lark's from yesterday, written by a newer build with a result this version does not have.
    const newer = { ...checklist('in-newer', 'emp-bo', NOW - DAY), result: 'held_for_parts' };
    server.hold('inspection', newer, { at: NOW - DAY });
    server.connect();
    await run();
    expect(useStore.getState().receiving?.unreadable).toEqual(['inspection:in-newer']);

    // 80 days on it is closed, Bo's, and long before a supervisor's window. Each start reads it again, still cannot
    // read it, and keeps it on the list, which the records row counts as a record that could not be read.
    jest.setSystemTime(NOW + 80 * DAY);
    for (let start = 0; start < 2; start += 1) {
      useStore.getState().readUnreadableAgain();
      await app.sync.syncNow();
      await run();
      expect(useStore.getState().receiving?.unreadable).toEqual(['inspection:in-newer']);
    }

    // Updated, the app reads it at its next start. It comes and is off the list; as someone else's closed record from
    // before the window, it is not kept.
    mockUpdated.now = true;
    const came = new Set<string>();
    const unwatch = useStore.subscribe((state) => state.inspections.forEach((i) => came.add(i.id)));
    useStore.getState().readUnreadableAgain();
    await app.sync.syncNow();
    await run();
    unwatch();
    expect([...came]).toEqual(['in-newer']);
    expect(useStore.getState().receiving?.unreadable).toEqual([]);
    expect(ids(useStore.getState().inspections)).toEqual([]);
    stop();
  });

  /** What the records row says of the company's records on this phone (More and Company account build it so). */
  const recordsRow = (app: Loaded, useStore: ReturnType<typeof phone>['useStore']) => {
    const r = useStore.getState().receiving!;
    return app.domain.receiveWords(
      {
        connected: true,
        online: true,
        role: r.role,
        reads: r.reads,
        caughtUpAt: r.caughtUpAt,
        wholeAt: r.wholeAt,
        closed: false,
        unreadable: r.unreadable.length,
        notTaken: 0,
        company: COMPANY.name,
        email: COMPANY.email,
      },
      String,
    );
  };
  const NOT_READ_ONE = '1 record from the company could not be read on this phone. Update the app; if that does not fix it, tell the office.';

  it('a supervisor’s phone made crew lets go of another person’s passed-over shift at the end of the next start’s read, which has no window', async () => {
    const { app, useStore, stop } = phone();
    /** Who the company says the phone's sign-in is: Avery, a supervisor, until the office makes the sign-in crew. */
    const said: { standing: Standing } = { standing: { role: 'supervisor', name: AVERY, person: null, personFrom: null } };
    const server = company(app, said);
    // Bo Lark's shift from yesterday, closed by a newer build with a meal note this version does not have.
    const bos = { id: 'sh-bo', employeeId: 'emp-bo', clockIn: { at: NOW - DAY }, clockOut: { at: NOW - DAY + 8 * HOUR }, mealNote: 'on_duty_meal', lunches: [], breaks: [] };
    server.hold('shift', bos, { at: NOW - DAY });
    // A crew sign-in reads only the shifts its own account sent: never Bo's.
    server.pullWith(async (after, max, since, which) => {
      const rows = await server.serve(after, max, since, which);
      return said.standing.role === 'supervisor' ? rows : rows.filter((row) => !(row.kind === 'shift' && row.id === 'sh-bo'));
    });
    server.connect();
    await run();
    // A supervisor's sign-in reads it, and the phone passes it over: the records row says so.
    expect(useStore.getState().receiving?.unreadable).toEqual(['shift:sh-bo']);
    expect(recordsRow(app, useStore)).toEqual({ line: NOT_READ_ONE, warn: true });

    // The office makes the sign-in crew. The next round reads everything again from 0, within a crew's window, and Bo's
    // shift does not come. A read with a window cannot tell whether this sign-in still receives it, so it stays on the
    // list, as of that read, and the records row still says so.
    said.standing = { role: 'employee', name: AVERY, person: null, personFrom: null };
    await app.sync.syncNow();
    await run();
    const crew = useStore.getState().receiving!;
    expect(crew).toMatchObject({ role: 'employee', unreadable: ['shift:sh-bo'], unreadableIn: { 'shift:sh-bo': crew.epoch } });
    expect(crew.wholeAt).not.toBeNull();
    expect(recordsRow(app, useStore)).toEqual({ line: NOT_READ_ONE, warn: true });

    // The next start reads again from just below it, with no window, and Bo's shift does not come: this sign-in no
    // longer receives it. At the end of that read it leaves the list, and the records row no longer warns.
    server.reads.length = 0;
    useStore.getState().readUnreadableAgain();
    await app.sync.syncNow();
    await run();
    expect(new Set(server.reads)).toEqual(new Set(['all, since null']));
    expect(useStore.getState().receiving).toMatchObject({ unreadable: [], unreadableSeq: {}, unreadableIn: {} });
    expect(recordsRow(app, useStore)).toMatchObject({ warn: false });
    expect(recordsRow(app, useStore)?.line).toMatch(/^The company’s records last came at /);

    // The start after reads nothing again: the read goes on from where it was.
    const { epoch, cursor } = useStore.getState().receiving!;
    useStore.getState().readUnreadableAgain();
    expect(useStore.getState().receiving).toMatchObject({ epoch, cursor });
    server.calls.length = 0;
    await app.sync.syncNow();
    await run();
    expect(server.calls.filter((call) => call.startsWith('pull'))).toEqual([`pull ${cursor}`]);
    stop();
  });

  it('a passed-over row the company still sends stays on the list, start after start, until it is read', async () => {
    const { app, useStore, stop } = phone();
    const said: { standing: Standing } = { standing: { role: 'supervisor', name: AVERY, person: null, personFrom: null } };
    const server = company(app, said);
    // A checklist of Bo Lark's with a Bad Order on it, written by a newer build with a result this version does not have.
    // Open, it comes to every sign-in, whatever the window.
    const open = { ...checklist('in-open', 'emp-bo', NOW - DAY), answers: [{ itemId: 'tires', answer: 'bo', note: 'Flat on the left rear.' }], result: 'held_for_parts' };
    const passed = server.hold('inspection', open, { at: NOW - DAY });
    server.connect();
    await run();
    const r = () => useStore.getState().receiving!;
    expect(r()).toMatchObject({ unreadable: ['inspection:in-open'], unreadableSeq: { 'inspection:in-open': passed.seq } });
    expect(r().unreadableIn).toEqual({ 'inspection:in-open': r().epoch });

    // The office makes the sign-in crew: everything is read again from 0, the checklist with it. Still unread, it stays on
    // the list, passed over in the new read.
    said.standing = { role: 'employee', name: AVERY, person: null, personFrom: null };
    const supervisors = r().epoch;
    await app.sync.syncNow();
    await run();
    expect(r()).toMatchObject({ role: 'employee', epoch: supervisors + 1, unreadable: ['inspection:in-open'], unreadableIn: { 'inspection:in-open': supervisors + 1 } });
    expect(r().wholeAt).not.toBeNull();
    expect(recordsRow(app, useStore)).toEqual({ line: NOT_READ_ONE, warn: true });

    // Start after start it is read again from just below it, still cannot be read, and stays, of each start's read.
    for (let start = 0; start < 2; start += 1) {
      const { epoch } = r();
      useStore.getState().readUnreadableAgain();
      await app.sync.syncNow();
      await run();
      expect(r()).toMatchObject({ epoch: epoch + 1, unreadable: ['inspection:in-open'], unreadableSeq: { 'inspection:in-open': passed.seq }, unreadableIn: { 'inspection:in-open': epoch + 1 } });
      expect(recordsRow(app, useStore)).toEqual({ line: NOT_READ_ONE, warn: true });
    }

    // Updated, the app reads it at its next start: off the list, and on the phone, open.
    mockUpdated.now = true;
    useStore.getState().readUnreadableAgain();
    await app.sync.syncNow();
    await run();
    expect(r()).toMatchObject({ unreadable: [], unreadableSeq: {}, unreadableIn: {} });
    expect(ids(useStore.getState().inspections)).toEqual(['in-open']);
    expect(recordsRow(app, useStore)).toMatchObject({ warn: false });
    stop();
  });

  /** Bo Lark's maintenance request on the phone: the returned function stops, and answers what it was after each write. */
  const watchRequest = (useStore: ReturnType<typeof phone>['useStore']) => {
    const seen: string[] = [];
    const unwatch = useStore.subscribe((state) => {
      const request = state.mrfs.find((m) => m.id === 'mr-bo');
      seen.push(!request ? 'gone' : request.status === 'completed' ? 'completed' : 'open');
    });
    return () => (unwatch(), seen);
  };

  /**
   * Avery's crew phone, holding Bo Lark's open maintenance request. The next day a mechanic completed it on a newer
   * build, whose history has a step this version does not have: the phone read the completion and passed it over, so
   * it holds the request open still.
   */
  const holdingBosOpenRequest = async () => {
    const { app, useStore, stop } = phone();
    const said: { standing: Standing } = { standing: { role: 'employee', name: AVERY, person: null, personFrom: null } };
    const server = company(app, said);
    const open: Mrf = {
      id: 'mr-bo',
      number: 1002,
      requestedBy: 'emp-bo',
      createdAt: NOW - DAY,
      location: 'Wash bay',
      description: 'Wash bay door sticks.',
      priority: 'routine',
      items: [],
      taggedOut: false,
      status: 'open',
      history: [{ at: NOW - DAY, by: 'emp-bo', status: 'open' }],
    };
    server.hold('mrf', open, { at: NOW - DAY });
    server.connect();
    await run();
    // Open, it comes to a crew sign-in whatever its age.
    expect(useStore.getState().mrfs).toContainEqual(open);

    jest.setSystemTime(NOW + DAY);
    const partsOrdered = { at: NOW + DAY - HOUR, by: 'emp-ana', status: 'parts_ordered' } as unknown as Mrf['history'][number];
    const done: Mrf = {
      ...open,
      status: 'completed',
      completedAt: NOW + DAY,
      completedBy: 'emp-ana',
      remarks: 'Planed the door and greased the track.',
      history: [...open.history, partsOrdered, { at: NOW + DAY, by: 'emp-ana', status: 'completed' }],
    };
    const completion = server.hold('mrf', done);
    await app.sync.syncNow();
    await run();
    expect(useStore.getState().receiving).toMatchObject({ unreadable: ['mrf:mr-bo'], unreadableSeq: { 'mrf:mr-bo': completion.seq } });
    expect(useStore.getState().mrfs).toContainEqual(open);
    // The next day an area sheet changed, and the phone read past it: a read from where it is now does not bring the
    // completion.
    jest.setSystemTime(NOW + 2 * DAY);
    server.hold('areaSheet', sheet());
    await app.sync.syncNow();
    await run();
    expect(useStore.getState().areaSheets).toEqual([sheet()]);
    expect(useStore.getState().receiving!.cursor).toBeGreaterThan(completion.seq);
    return { app, useStore, stop, said, server, completion };
  };

  /** The app is updated and starts again: its round, and what Bo's request was on the phone after each write. */
  const updatedStart = async (app: Loaded, useStore: ReturnType<typeof phone>['useStore']) => {
    mockUpdated.now = true;
    const stopWatching = watchRequest(useStore);
    useStore.getState().readUnreadableAgain();
    await app.sync.syncNow();
    await run();
    return stopWatching();
  };

  it('a passed-over completion of a request the phone holds open stays on the list through a read with a window, and comes once the app is updated', async () => {
    const { app, useStore, stop, said, completion } = await holdingBosOpenRequest();
    const avery = useStore.getState().employees.find((e) => e.lastName === 'Quill')!;

    // On the tenth day the office links the sign-in's row to Avery: the next round reads everything again from 0, within
    // a crew's window. The completion is closed and Bo's, and both its time and its last write are older than the window,
    // so it does not come. That read cannot tell whether this sign-in still receives it: it stays on the list, with its
    // place, and the records row still says to update the app.
    jest.setSystemTime(NOW + 10 * DAY);
    said.standing = { ...said.standing, person: avery.id };
    await app.sync.syncNow();
    await run();
    const linked = useStore.getState().receiving!;
    expect(linked).toMatchObject({ person: avery.id, unreadable: ['mrf:mr-bo'], unreadableSeq: { 'mrf:mr-bo': completion.seq }, unreadableIn: { 'mrf:mr-bo': linked.epoch } });
    expect(linked.wholeAt).not.toBeNull();
    expect(recordsRow(app, useStore)).toEqual({ line: NOT_READ_ONE, warn: true });

    // The next day the app is updated. Its start reads again from just below the completion, with no window: the
    // completion comes, and the request is completed on the phone. Then, closed and older than the window, it goes.
    jest.setSystemTime(NOW + 11 * DAY);
    const seen = await updatedStart(app, useStore);
    expect(seen).toContain('completed');
    expect(seen[seen.length - 1]).toBe('gone');
    expect(useStore.getState().receiving?.unreadable).toEqual([]);
    expect(recordsRow(app, useStore)).toMatchObject({ warn: false });
    stop();
  });

  it('a passed-over completion of a request the phone holds open stays on the list while the phone reads the four kinds alone, and comes once the app is updated', async () => {
    const { app, useStore, stop, server } = await holdingBosOpenRequest();

    // On the tenth day the company's server is without the read of every kind for a while: the phone reads the settings,
    // roster, fleet and area sheets alone, from 0. That read cannot bring the completion: it stays on the list.
    jest.setSystemTime(NOW + 10 * DAY);
    let live = false;
    server.pullWith(async (after, max, since, which) => {
      if (which === 'all' && !live) throw Object.assign(app.domain.sendError('server', 'The company server is not ready to take records yet.'), { missingRead: true as const });
      return server.serve(after, max, since, which);
    });
    await app.sync.syncNow();
    await run();
    const four = useStore.getState().receiving!;
    expect(four).toMatchObject({ reads: 1, unreadable: ['mrf:mr-bo'], unreadableIn: { 'mrf:mr-bo': four.epoch } });
    expect(recordsRow(app, useStore)).toEqual({ line: NOT_READ_ONE, warn: true });

    // The server has the read again. Once 30 minutes have passed the phone reads everything again from 0, within a crew's
    // window: the completion, older than the window, does not come, and it stays on the list.
    live = true;
    server.reads.length = 0;
    await jest.advanceTimersByTimeAsync(40 * MINUTE);
    expect(server.reads).toContain(`all, since ${app.keep.keepFrom(Date.now(), 'employee')}`);
    const windowed = useStore.getState().receiving!;
    expect(windowed).toMatchObject({ reads: 2, unreadable: ['mrf:mr-bo'], unreadableIn: { 'mrf:mr-bo': windowed.epoch } });
    expect(windowed.wholeAt).not.toBeNull();

    // Updated, the app reads it at its next start, with no window: the request is completed on the phone, then goes.
    const seen = await updatedStart(app, useStore);
    expect(seen).toContain('completed');
    expect(seen[seen.length - 1]).toBe('gone');
    expect(useStore.getState().receiving?.unreadable).toEqual([]);
    stop();
  });

  it('a first catch-up before the account opens trims nothing of the sign-in’s person', async () => {
    // Lee Park's crew sign-in, on a phone whose roster does not have Lee yet: the account cannot open.
    const { app, useStore, stop } = phone();
    const server = company(app, { standing: { role: 'employee', name: LEE, person: null, personFrom: null } });
    // A month-old checklist of Lee's, which Lee's sign-in sent, and one of Bo Lark's, which the company corrected yesterday.
    server.hold('inspection', checklist('in-lee', 'emp-lee', NOW - 30 * DAY), { at: NOW - 30 * DAY, own: true });
    server.hold('inspection', checklist('in-bo', 'emp-bo', NOW - 30 * DAY), { at: NOW - DAY });
    server.connect();
    await run();
    // Every kind read to the end and trimmed with nobody known on the phone: nothing came off, Lee's least of all.
    expect(useStore.getState().session).toBeNull();
    expect(useStore.getState().receiving).toMatchObject({ reads: 2, keptFrom: app.keep.keepFrom(NOW, 'employee') });
    expect(ids(useStore.getState().inspections)).toEqual(['in-bo', 'in-lee']);

    // The company sends Lee's own record: the account opens, and the next catch-up goes by Lee.
    server.hold('employee', lee);
    await app.sync.syncNow();
    await run();
    expect(useStore.getState().session?.employeeId).toBe('emp-lee');
    expect(ids(useStore.getState().inspections)).toEqual(['in-lee']);
    stop();
  });

  it('hands the reminders over again when a page changed the person’s own open shift', async () => {
    const { app, useStore, stop } = phone();
    const avery = useStore.getState().employees.find((e) => e.lastName === 'Quill')!;
    // Avery is on the clock on this phone, and the company has the shift as the phone sent it.
    const open = { id: 'sh-avery', employeeId: avery.id, clockIn: { at: NOW - 2 * HOUR }, lunches: [], breaks: [] };
    useStore.setState({ shifts: [open] });
    const server = company(app);
    server.connect();
    await run();
    expect(useStore.getState().session?.employeeId).toBe(avery.id);
    expect(useStore.getState().synced['shift:sh-avery']).toBe(app.domain.revOf(open));

    // A page that leaves Avery's shift as it is hands nothing over.
    server.hold('areaSheet', sheet());
    await app.sync.syncNow();
    await run();
    expect(useStore.getState().areaSheets).toEqual([sheet()]);
    expect(mockHandOver).not.toHaveBeenCalled();

    // A supervisor set the shift's end on another phone: the page that brings it hands the reminders over again, once
    // it is applied.
    const out = NOW - 10 * MINUTE;
    const closed = { ...open, clockOut: { at: out }, edits: [{ at: NOW - 5 * MINUTE, byEmployeeId: 'emp-ana', field: 'clockOut' as const, to: out, reason: 'Forgot to clock out' }] };
    server.hold('shift', closed);
    /** The shift's end as the phone held it each time the reminders were handed over. */
    const handedOver: (number | undefined)[] = [];
    mockHandOver.mockImplementation(() => handedOver.push(useStore.getState().shifts.find((s) => s.id === 'sh-avery')?.clockOut?.at));
    await app.sync.syncNow();
    await run();
    expect(handedOver).toEqual([out]);
    stop();
  });
});

// ---- Sending, in an order the server can take -------------------------------------------------------------------

describe('sending, in an order the server can take', () => {
  // Wednesday, November 18, 2026, 10 AM, by the phone's clock.
  const NOW = new Date(2026, 10, 18, 10, 0).getTime();
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const LEE = { firstName: 'Lee', lastName: 'Park' };
  /** Lee Park on the company's roster: a mechanic. */
  const lee = { id: 'emp-lee', ...LEE, role: 'employee' as const, active: true };
  /** Lets a round run to its end on the fake clock: the warm-up's turns, the reads and the sends. */
  const run = () => jest.advanceTimersByTimeAsync(100);
  const keysOf = (records: readonly { key: string }[]) => records.map((r) => r.key);

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    mockUpdated.now = false;
  });
  afterEach(() => jest.useRealTimers());

  /** A haul truck in the fleet. */
  const truck = (status: 'ready' | 'defect' = 'ready') => ({ id: 'eq-t1', unit: 'T-1', category: 'haul_truck', make: 'Made', model: 'Up', meter: 1200, meterUnit: 'hrs', status });
  /** A pre shift exam of the test bench with a Bad Order on each of its two lines, signed at `at`. */
  const examOf = (id: string, employeeId: string, at: number): AreaExam => ({
    id,
    sheetId: 'test-bench',
    area: 'Test bench',
    employeeId,
    shift: 'day',
    startedAt: at - 10 * MINUTE,
    submittedAt: at,
    rows: [
      { id: 'r1', label: 'Walkways', guarding: 'bo', electrical: 'ok', access: 'ok', note: 'Guard rail loose' },
      { id: 'r2', label: 'Handrails', guarding: 'ok', electrical: 'ok', access: 'bo', note: 'Rail bent' },
    ],
    conditions: [],
  });
  /** An open maintenance request that Bo Lark sent. */
  const requestOf = (id: string, number: number, more: Partial<Mrf> = {}): Mrf => ({
    id,
    number,
    requestedBy: 'emp-bo',
    createdAt: NOW - 2 * HOUR,
    description: 'Guard rail loose',
    priority: 'routine',
    items: [],
    taggedOut: false,
    status: 'open',
    history: [{ at: NOW - 2 * HOUR, by: 'emp-bo', status: 'open' }],
    ...more,
  });
  /** A day of Bo Lark's PTO, as a supervisor entered it. */
  const ptoOf = (enteredBy: string) => ({ id: 'lv-1', employeeId: 'emp-bo', day: NOW - DAY, type: 'pto' as const, hours: 800, enteredBy, at: NOW - 2 * DAY });

  /** What the phone asked of each call: its changes in order, the kinds it receives, and the keys stale if refused. */
  type Asked = { keys: string[]; received?: readonly SyncKind[]; staleIfRefused?: string[] };
  /**
   * The company's server as push_records keeps records, enough for these tests. It takes a change only on top of the
   * version it holds (or the version it already has), and answers any other `superseded`. What it takes is the
   * company's row from then on, with the next seq, so the next read brings it. Its answer is read as the transport reads
   * it (readPushAnswer), by the kinds the round says the phone receives and the keys it says are stale if refused.
   * `refuse` turns a change down first, for a reason of the test's own. `lose.next` loses the next answer on its way
   * back, after the server has written what it took.
   */
  function keeping(server: ReturnType<typeof company>, app: Loaded, refuse: (change: Change) => string | null = () => null) {
    const asked: Asked[] = [];
    /** What the server took, in order. */
    const took: string[] = [];
    const lose = { next: false };
    const push = async (changes: readonly Change[], _signal?: AbortSignal, received?: readonly SyncKind[], staleIfRefused?: ReadonlySet<string>): Promise<PushAnswer> => {
      server.calls.push(`push ${[...new Set(changes.map((c) => c.kind))].join(',')}`);
      asked.push({ keys: keysOf(changes), received, staleIfRefused: staleIfRefused && [...staleIfRefused] });
      const accepted: { key: string; rev: string }[] = [];
      const ignored: { key: string; rev: string; reason: string }[] = [];
      for (const change of changes) {
        const row = server.rows.find((r) => `${r.kind}:${r.id}` === change.key);
        const theirs = row && !row.deleted ? row.rev : undefined;
        const reason = refuse(change) ?? (theirs !== undefined && theirs !== change.base && theirs !== change.rev ? 'superseded' : null);
        if (reason) {
          ignored.push({ key: change.key, rev: change.rev, reason });
          continue;
        }
        accepted.push({ key: change.key, rev: change.rev });
        took.push(change.key);
        if (change.record) server.hold(change.kind, change.record as { id: string });
        else {
          if (row) server.rows.splice(server.rows.indexOf(row), 1);
          seq += 1;
          server.rows.push({ kind: change.kind, id: change.id, rev: 'deleted', seq, deleted: true, data: null });
        }
      }
      if (lose.next) {
        lose.next = false;
        throw app.domain.sendError('unreachable', 'No answer from the server');
      }
      return readPushAnswer({ accepted, ignored }, changes, received, staleIfRefused);
    };
    server.transport.push = push as typeof server.transport.push;
    return { asked, took, lose };
  }
  /** A server without the read of every kind (its migration not live): the phone reads the four kinds. */
  const readsTheFourOnly = (server: ReturnType<typeof company>, app: Loaded) =>
    server.pullWith(async (after, max, since, which) => {
      if (which === 'all') throw Object.assign(app.domain.sendError('server', 'The company server is not ready to take records yet.'), { missingRead: true as const });
      return server.serve(after, max, since, which);
    });

  it('sends new records first, then changes with requests first', async () => {
    const { app, useStore, stop } = phone();
    useStore.setState({ shifts: [] });
    const g = useStore.getState;
    const avery = g().employees.find((e) => e.lastName === 'Quill')!;
    const server = company(app);
    // The company has a haul truck at a defect, held there by an open request, a shift of Avery's and a day of Bo Lark's PTO.
    server.hold('equipment', truck('defect'));
    server.hold('mrf', requestOf('mrf-1', 101, { equipmentId: 'eq-t1', description: 'Hydraulic hose leaking' }));
    const worked = { id: 'sh-av', employeeId: avery.id, clockIn: { at: NOW - 9 * HOUR }, clockOut: { at: NOW - HOUR }, lunches: [], breaks: [] };
    server.hold('shift', worked);
    server.hold('leave', ptoOf(avery.id));
    const sent = keeping(server, app);
    server.connect();
    await run();
    expect(g().session?.employeeId).toBe(avery.id);

    // Avery adds a unit and a sheet, completes the request, which lowers the truck, and takes the PTO off. Avery also
    // notes the meal on the old shift, clocks in, and signs an exam.
    expect(g().addEquipment({ unit: 'T-2', category: 'haul_truck', make: 'Made', model: 'Up', meter: 50 })).toEqual({ ok: true });
    expect(g().addAreaSheet('North bench', 'Walkways\nHandrails')).toMatchObject({ ok: true });
    expect(g().completeMrf('mrf-1', { remarks: 'Replaced the hose' })).toEqual({ ok: true });
    expect(g().removeLeave('lv-1')).toEqual({ ok: true });
    useStore.setState({
      shifts: [
        ...g().shifts.map((s) => (s.id === 'sh-av' ? { ...s, mealNote: 'worked_through' as const } : s)),
        { id: 'sh-new', employeeId: avery.id, clockIn: { at: NOW - 10 * MINUTE }, lunches: [], breaks: [] },
      ],
      exams: [...g().exams, examOf('ex-new', avery.id, NOW - 5 * MINUTE)],
    });
    expect(g().equipment.find((e) => e.id === 'eq-t1')?.status).toBe('ready');
    const unit = g().equipment.find((e) => e.unit === 'T-2')!;
    const area = g().areaSheets.find((s) => s.title === 'North bench')!;
    server.calls.length = 0;
    sent.asked.length = 0;
    await app.sync.syncNow();
    await run();
    expect(sent.asked.map((a) => a.keys)).toEqual([
      // What was made here: new records first, the unit and the sheet ahead of the seven kinds in their order; then
      // changes to records the company has, the request first; then what was taken off.
      [`equipment:${unit.id}`, `areaSheet:${area.id}`, 'shift:sh-new', 'exam:ex-new', 'mrf:mrf-1', 'shift:sh-av', 'leave:lv-1'],
      // After the read, the truck the completed request lowered: the completion is on the server before it.
      ['equipment:eq-t1'],
    ]);
    expect(server.calls.filter((call) => !call.startsWith('pull'))).toEqual(['push equipment,areaSheet,shift,exam,mrf,leave', 'standing', 'push equipment']);
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, notTaken: 0 });
    stop();
  });

  /**
   * Lee Park's crew sign-in, caught up. Bo Lark found a loose guard rail on the test bench, and the request sent on that
   * line is assigned to Lee. `refuse` is the server's rule, given the server, for what it turns down.
   */
  async function leesRequest(refuse: (server: ReturnType<typeof company>) => (change: Change) => string | null) {
    const { app, useStore, stop } = phone();
    useStore.setState({ shifts: [] });
    const server = company(app, { standing: { role: 'employee', name: LEE, person: null, personFrom: null } });
    server.hold('employee', lee);
    const found = examOf('ex-bo', 'emp-bo', NOW - 3 * HOUR);
    const sentOn = { ...found, rows: found.rows.map((r) => (r.id === 'r1' ? { ...r, mrfId: 'mrf-2' } : r)) };
    server.hold('exam', sentOn);
    const request = requestOf('mrf-2', 102, {
      examId: 'ex-bo',
      findingKey: 'row:r1',
      assignedTo: 'emp-lee',
      history: [
        { at: NOW - 2 * HOUR, by: 'emp-bo', status: 'open' },
        { at: NOW - HOUR, by: 'emp-ana', status: 'open', assignedTo: 'emp-lee' },
      ],
    });
    server.hold('mrf', request);
    const sent = keeping(server, app, refuse(server));
    server.connect();
    await run();
    expect(useStore.getState().session?.employeeId).toBe('emp-lee');
    return { app, useStore, stop, server, sent, request };
  }

  it('sends a date fixed on someone else’s exam only after the request changes are taken, even when the completion was stale first', async () => {
    // The server takes a change to Bo's exam from Lee's sign-in only when a completed request on its line backs it.
    const { app, useStore, stop, server, sent, request } = await leesRequest((server) => {
      const backed = () => server.rows.some((r) => r.kind === 'mrf' && (r.data as Mrf | null)?.examId === 'ex-bo' && (r.data as Mrf).status === 'completed');
      return (change) => (change.kind === 'exam' && !backed() ? 'not_yours' : null);
    });
    const g = useStore.getState;

    // Ana Diaz raises the request's priority on the dashboard, which the phone has not read. Then Lee completes the
    // request: the completion, and the date fixed on Bo's line.
    const raised: Mrf = { ...request, priority: 'high' };
    server.hold('mrf', raised);
    expect(g().completeMrf('mrf-2', { remarks: 'Rail welded back on' })).toEqual({ ok: true });
    // Both wait, and the records row counts both.
    expect(app.sync.useSyncStatus.getState().waiting).toBe(2);
    expect(keysOf(app.sync.waitingChanges()).sort()).toEqual(['exam:ex-bo', 'mrf:mrf-2']);

    sent.asked.length = 0;
    sent.took.length = 0;
    await app.sync.syncNow();
    await run();
    expect(sent.asked.map((a) => [a.keys, a.staleIfRefused])).toEqual([
      // The completion was made from the version before the new priority: stale.
      [['mrf:mrf-2'], undefined],
      // The date fixed went once that was answered, its key stale if refused: refused, as no completed request backs it.
      [['exam:ex-bo'], ['exam:ex-bo']],
      // After the read, the completion went again, on top of the company's version; then the date fixed it backs.
      [['mrf:mrf-2'], undefined],
      [['exam:ex-bo'], ['exam:ex-bo']],
    ]);
    expect(sent.took).toEqual(['mrf:mrf-2', 'exam:ex-bo']);
    // Every answer was read by every kind, which the phone now receives.
    expect(sent.asked.every((a) => a.received === app.domain.SYNC_KINDS)).toBe(true);
    // In step, nothing held and nothing waiting.
    const s = g();
    expect(s.synced['mrf:mrf-2']).toBe(app.domain.revOf(s.mrfs.find((m) => m.id === 'mrf-2')));
    expect(s.synced['exam:ex-bo']).toBe(app.domain.revOf(s.exams.find((x) => x.id === 'ex-bo')));
    expect(s.receiving?.held).toEqual({});
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, notTaken: 0 });
    // The company holds the completion on the raised priority, and the date fixed it backs.
    expect(server.rows.find((r) => r.kind === 'mrf')?.data).toMatchObject({ priority: 'high', status: 'completed', completedBy: 'emp-lee', remarks: 'Rail welded back on' });
    expect((server.rows.find((r) => r.kind === 'exam')?.data as AreaExam).rows[0].fixed).toMatchObject({ by: 'emp-lee', note: 'Rail welded back on' });
    stop();
  });

  it('holds a date fixed on someone else’s exam that the company turns down once the request changes were taken', async () => {
    // The server turns down every change to Bo's exam from Lee's sign-in.
    const { app, useStore, stop, server, sent } = await leesRequest(() => (change) => (change.kind === 'exam' ? 'not_yours' : null));
    const g = useStore.getState;
    expect(g().completeMrf('mrf-2', { remarks: 'Rail welded back on' })).toEqual({ ok: true });
    sent.asked.length = 0;
    server.calls.length = 0;
    await app.sync.syncNow();
    await run();
    // The completion was taken, so the date fixed went with no key stale if refused. Turned down, it is held, and
    // nothing is read or sent again for it.
    expect(sent.asked.map((a) => [a.keys, a.staleIfRefused])).toEqual([
      [['mrf:mrf-2'], undefined],
      [['exam:ex-bo'], undefined],
    ]);
    expect(server.calls.filter((call) => !call.startsWith('pull'))).toEqual(['push mrf', 'push exam', 'standing']);
    expect(g().receiving?.held).toEqual({ 'exam:ex-bo': { rev: app.domain.revOf(g().exams.find((x) => x.id === 'ex-bo')), reason: 'not_yours' } });
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, notTaken: 1 });
    stop();
  });

  it('at the four kinds’ read, sends a date fixed on someone else’s exam again once the completion the server set aside is taken, and holds nothing', async () => {
    // The server has the read of every kind, and takes a change to Bo's exam from Lee's sign-in only when a completed
    // request on its line backs it.
    const { app, useStore, stop, server, sent, request } = await leesRequest((server) => {
      const backed = () => server.rows.some((r) => r.kind === 'mrf' && (r.data as Mrf | null)?.examId === 'ex-bo' && (r.data as Mrf).status === 'completed');
      return (change) => (change.kind === 'exam' && !backed() ? 'not_yours' : null);
    });
    const g = useStore.getState;
    // Lee's phone reads the four kinds alone, as a phone updated from a build before the read of every kind does.
    useStore.setState({ receiving: { ...g().receiving!, reads: 1, wholeAt: null } });

    // Ana Diaz raises the request's priority on the dashboard, which the phone has not read. Then Lee completes the
    // request: the completion, and the date fixed on Bo's line.
    const raised: Mrf = { ...request, priority: 'high' };
    server.hold('mrf', raised);
    expect(g().completeMrf('mrf-2', { remarks: 'Rail welded back on' })).toEqual({ ok: true });
    sent.asked.length = 0;
    sent.took.length = 0;
    await app.sync.syncNow();
    await run();
    expect(sent.asked.map((a) => [a.keys, a.received, a.staleIfRefused])).toEqual([
      // Read by the four kinds, the completion the server set aside counts as sent, as no proof: the date fixed then
      // goes with its key stale if refused, and is refused, as no completed request backs it.
      [['mrf:mrf-2'], REFERENCE, undefined],
      [['exam:ex-bo'], REFERENCE, ['exam:ex-bo']],
      // The phone reads every kind, puts the completion on top of the company's version and sends it again, then the
      // date fixed it backs.
      [['mrf:mrf-2'], app.domain.SYNC_KINDS, undefined],
      [['exam:ex-bo'], app.domain.SYNC_KINDS, ['exam:ex-bo']],
    ]);
    expect(sent.took).toEqual(['mrf:mrf-2', 'exam:ex-bo']);
    // In step: nothing held, nothing unconfirmed, nothing waiting.
    const s = g();
    expect(s.receiving?.reads).toBe(2);
    expect(s.receiving?.held).toEqual({});
    expect(s.receiving?.unconfirmed).toEqual({});
    expect(s.synced['mrf:mrf-2']).toBe(app.domain.revOf(s.mrfs.find((m) => m.id === 'mrf-2')));
    expect(s.synced['exam:ex-bo']).toBe(app.domain.revOf(s.exams.find((x) => x.id === 'ex-bo')));
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, notTaken: 0 });
    // The company holds the completion on the raised priority, and the date fixed it backs.
    expect(server.rows.find((r) => r.kind === 'mrf')?.data).toMatchObject({ priority: 'high', status: 'completed', completedBy: 'emp-lee', remarks: 'Rail welded back on' });
    expect((server.rows.find((r) => r.kind === 'exam')?.data as AreaExam).rows[0].fixed).toMatchObject({ by: 'emp-lee', note: 'Rail welded back on' });
    stop();
  });

  it('sends nothing behind the request changes when the first push of a pass does not get through, and counts it as waiting', async () => {
    /** Whether the company's server answers. */
    const reached = { now: true };
    const { app, useStore, stop, sent } = await leesRequest(() => () => {
      if (!reached.now) throw Object.assign(new Error('No answer from the server'), { trouble: 'unreachable' as const });
      return null;
    });
    const g = useStore.getState;
    expect(g().completeMrf('mrf-2', { remarks: 'Rail welded back on' })).toEqual({ ok: true });
    reached.now = false;
    sent.asked.length = 0;
    await app.sync.syncNow();
    await run();
    // The completion did not get through, so the date fixed it backs was not pushed.
    expect(sent.asked.map((a) => a.keys)).toEqual([['mrf:mrf-2']]);
    // Both wait, and both are counted.
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ failed: true, trouble: 'unreachable', waiting: 2, notTaken: 0 });
    expect(keysOf(app.sync.waitingChanges()).sort()).toEqual(['exam:ex-bo', 'mrf:mrf-2']);
    expect(g().receiving?.held).toEqual({});
    stop();
  });

  it('reads again at most twice while the server refuses a date fixed whose completion is stale, and holds it in a round with no stale request change', async () => {
    /** Whether the server sets the completion aside as made from an older version. */
    const completionStale = { now: true };
    // The server turns down every change to Bo's exam from Lee's sign-in, and the completion while completionStale says so.
    const { app, useStore, stop, server, sent } = await leesRequest(() => (change) =>
      change.kind === 'exam' ? 'not_yours' : change.kind === 'mrf' && completionStale.now ? 'superseded' : null,
    );
    const g = useStore.getState;
    expect(g().completeMrf('mrf-2', { remarks: 'Rail welded back on' })).toEqual({ ok: true });
    sent.asked.length = 0;
    server.calls.length = 0;
    await app.sync.syncNow();
    await run();
    // Step 1, then each of three reads, sends the completion, stale, and the date fixed, its key stale if refused: the
    // round reads again at most twice.
    const pass = [
      [['mrf:mrf-2'], undefined],
      [['exam:ex-bo'], ['exam:ex-bo']],
    ];
    expect(sent.asked.map((a) => [a.keys, a.staleIfRefused])).toEqual([...pass, ...pass, ...pass, ...pass]);
    expect(server.calls.filter((call) => call.startsWith('pull'))).toHaveLength(3);
    // Refused while its completion was stale, the date fixed is not held: both still wait.
    expect(g().receiving?.held).toEqual({});
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 2, notTaken: 0 });

    // In the next round the server takes the completion, so no request change of the round comes back stale: the date
    // fixed goes with no key stale if refused, and turned down, it is held.
    completionStale.now = false;
    sent.asked.length = 0;
    sent.took.length = 0;
    await app.sync.syncNow();
    await run();
    expect(sent.asked.map((a) => [a.keys, a.staleIfRefused])).toEqual([
      [['mrf:mrf-2'], undefined],
      [['exam:ex-bo'], undefined],
    ]);
    expect(sent.took).toEqual(['mrf:mrf-2']);
    expect(g().receiving?.held).toEqual({ 'exam:ex-bo': { rev: app.domain.revOf(g().exams.find((x) => x.id === 'ex-bo')), reason: 'not_yours' } });
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, notTaken: 1 });
    stop();
  });

  it('sends a date fixed on someone else’s exam only after the completion that backs it, when the request’s row could not be read until the app was updated', async () => {
    // The server takes a change to Bo's exam from Lee's sign-in only when a completed request on its line backs it.
    const { app, useStore, stop, server, sent, request } = await leesRequest((server) => {
      const backed = () => server.rows.some((r) => r.kind === 'mrf' && (r.data as Mrf | null)?.examId === 'ex-bo' && (r.data as Mrf).status === 'completed');
      return (change) => (change.kind === 'exam' && !backed() ? 'not_yours' : null);
    });
    const g = useStore.getState;

    // A newer build at the company gives the request a priority this version does not have: the phone passes its row over.
    const urgent = { ...request, priority: 'urgent' };
    server.hold('mrf', urgent);
    await app.sync.syncNow();
    await run();
    expect(g().receiving?.unreadable).toEqual(['mrf:mrf-2']);

    // Lee completes the request as this phone has it: the completion, and the date fixed on Bo's line.
    expect(g().completeMrf('mrf-2', { remarks: 'Rail welded back on' })).toEqual({ ok: true });
    sent.asked.length = 0;
    sent.took.length = 0;
    await app.sync.syncNow();
    await run();
    // The completion waits for its row, and the date fixed waits for the completion: neither goes, nothing is held,
    // and both are counted as waiting, for what the phone could not read.
    expect(sent.asked).toEqual([]);
    expect(g().receiving?.held).toEqual({});
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 2, unread: 2, notTaken: 0 });
    expect(keysOf(app.sync.waitingChanges()).sort()).toEqual(['exam:ex-bo', 'mrf:mrf-2']);

    // The app is updated, and its start reads the passed-over row again. The completion goes on top of the company's
    // version, then the date fixed it backs.
    mockUpdated.now = true;
    g().readUnreadableAgain();
    await app.sync.syncNow();
    await run();
    expect(sent.asked.map((a) => [a.keys, a.staleIfRefused])).toEqual([
      [['mrf:mrf-2'], undefined],
      [['exam:ex-bo'], undefined],
    ]);
    expect(sent.took).toEqual(['mrf:mrf-2', 'exam:ex-bo']);
    // In step: nothing passed over, nothing held, nothing waiting.
    expect(g().receiving?.unreadable).toEqual([]);
    expect(g().receiving?.held).toEqual({});
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, unread: 0, notTaken: 0 });
    // The company holds the completion on the newer build's version, and the date fixed it backs.
    expect(server.rows.find((r) => r.kind === 'mrf')?.data).toMatchObject({ priority: 'urgent', status: 'completed', completedBy: 'emp-lee', remarks: 'Rail welded back on' });
    expect((server.rows.find((r) => r.kind === 'exam')?.data as AreaExam).rows[0].fixed).toMatchObject({ by: 'emp-lee', note: 'Rail welded back on' });
    stop();
  });

  /**
   * The server once people are linked (stage D): work on a request assigned to Lee is taken from his sign-in only once
   * the office has linked it to him, and a date fixed on Bo's exam only when a completed request on its line backs it.
   */
  const stageD = (linked: { now: boolean }) => (server: ReturnType<typeof company>) => {
    const backed = () => server.rows.some((r) => r.kind === 'mrf' && (r.data as Mrf | null)?.examId === 'ex-bo' && (r.data as Mrf).status === 'completed');
    return (change: Change) => (change.kind === 'mrf' && !linked.now ? 'not_yours' : change.kind === 'exam' && !backed() ? 'not_yours' : null);
  };
  /** The office links Lee's sign-in to Lee on the Roster page: his sign-in's row now names him. */
  const linkLee = (server: ReturnType<typeof company>) => {
    server.transport.standing = async () => {
      server.calls.push('standing');
      return { role: 'employee' as const, name: LEE, person: 'emp-lee', personFrom: null };
    };
  };
  const fixedAtTheCompany = (server: ReturnType<typeof company>) => (server.rows.find((r) => r.kind === 'exam')?.data as AreaExam).rows[0].fixed;

  it('stage D: a date fixed behind a completion held as another person’s waits with it, and both go once the office links the sign-in', async () => {
    const linked = { now: false };
    const { app, useStore, stop, server, sent } = await leesRequest(stageD(linked));
    const g = useStore.getState;
    // Lee's sign-in is not linked to him yet. He completes the request: the completion, and the date fixed on Bo's line.
    expect(g().completeMrf('mrf-2', { remarks: 'Rail welded back on' })).toEqual({ ok: true });
    sent.asked.length = 0;
    await app.sync.syncNow();
    await run();
    // The completion is turned down as another person's and held. The date fixed it backs is not sent into a hold of its
    // own: it waits with the completion, counted as waiting.
    expect(sent.asked.map((a) => a.keys)).toEqual([['mrf:mrf-2']]);
    expect(Object.keys(g().receiving!.held)).toEqual(['mrf:mrf-2']);
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 1, notTaken: 1 });
    expect(keysOf(app.sync.waitingChanges())).toEqual(['exam:ex-bo']);

    // The office links the sign-in: the completion goes again and is taken, and the date fixed goes behind it.
    linked.now = true;
    linkLee(server);
    sent.asked.length = 0;
    sent.took.length = 0;
    await app.sync.syncNow();
    await run();
    expect(sent.asked.map((a) => a.keys)).toEqual([['mrf:mrf-2'], ['exam:ex-bo']]);
    expect(sent.took).toEqual(['mrf:mrf-2', 'exam:ex-bo']);
    expect(fixedAtTheCompany(server)).toMatchObject({ by: 'emp-lee', note: 'Rail welded back on' });
    expect(g().receiving!.held).toEqual({});
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, notTaken: 0 });
    stop();
  });

  it('stage D: a completion and the date fixed it backs, both held as another person’s, go once the office links the sign-in', async () => {
    const linked = { now: false };
    const { app, useStore, stop, server, sent } = await leesRequest(stageD(linked));
    const g = useStore.getState;
    expect(g().completeMrf('mrf-2', { remarks: 'Rail welded back on' })).toEqual({ ok: true });
    // Both held, as a build before this one left them: it sent the date fixed behind the completion whatever became of it.
    const s = g();
    const rev = app.domain.revOf;
    useStore.setState({
      receiving: {
        ...s.receiving!,
        held: {
          'mrf:mrf-2': { rev: rev(s.mrfs.find((m) => m.id === 'mrf-2')), reason: 'not_yours' },
          'exam:ex-bo': { rev: rev(s.exams.find((x) => x.id === 'ex-bo')), reason: 'not_yours' },
        },
      },
    });
    expect(keysOf(app.sync.notTakenChanges()).sort()).toEqual(['exam:ex-bo', 'mrf:mrf-2']);

    // The office links the sign-in. The completion goes again and is taken, which lets go of the date fixed held behind
    // it: it goes in the same pass.
    linked.now = true;
    linkLee(server);
    sent.asked.length = 0;
    sent.took.length = 0;
    await app.sync.syncNow();
    await run();
    expect(sent.asked.map((a) => a.keys)).toEqual([['mrf:mrf-2'], ['exam:ex-bo']]);
    expect(sent.took).toEqual(['mrf:mrf-2', 'exam:ex-bo']);
    expect(fixedAtTheCompany(server)).toMatchObject({ by: 'emp-lee', note: 'Rail welded back on' });
    expect(g().receiving!.held).toEqual({});
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, notTaken: 0 });
    stop();
  });

  it('before stage D: a completion made with no signal on a request given to someone else first is not taken, and the date fixed it wrote is taken back', async () => {
    // Migrations 1 to 3: no check of who works a request, but a change made from an older version is superseded, and a
    // date fixed on Bo's exam is taken only when a completed request on its line backs it.
    const { app, useStore, stop, server, sent, request } = await leesRequest((server) => {
      const backed = () => server.rows.some((r) => r.kind === 'mrf' && (r.data as Mrf | null)?.examId === 'ex-bo' && (r.data as Mrf).status === 'completed');
      return (change) => (change.kind === 'exam' && !backed() ? 'not_yours' : null);
    });
    const g = useStore.getState;
    const avery = g().employees.find((e) => e.lastName === 'Quill')!;
    // With no signal, Lee completes the request: the completion, and the date fixed on Bo's line.
    expect(g().completeMrf('mrf-2', { remarks: 'Rail welded back on' })).toEqual({ ok: true });
    expect(g().exams.find((x) => x.id === 'ex-bo')!.rows[0].fixed).toMatchObject({ by: 'emp-lee' });
    // Meanwhile Ana gives the request to Avery on the dashboard.
    const toAvery: Mrf = { ...request, assignedTo: avery.id, history: [...request.history, { at: NOW - 30 * MINUTE, by: 'emp-ana', status: 'open', assignedTo: avery.id }] };
    server.hold('mrf', toAvery);
    sent.asked.length = 0;
    sent.took.length = 0;
    await app.sync.syncNow();
    await run();
    // The completion was made from the version before: stale. The date fixed went behind it, stale if refused, and was refused.
    expect(sent.asked.map((a) => [a.keys, a.staleIfRefused])).toEqual([
      [['mrf:mrf-2'], undefined],
      [['exam:ex-bo'], ['exam:ex-bo']],
    ]);
    expect(sent.took).toEqual([]);
    // Read again: the company's request stands, Lee's completion is not taken, and the date fixed it wrote is taken back.
    const s = g();
    expect(s.mrfs.find((m) => m.id === 'mrf-2')).toEqual(toAvery);
    expect(s.exams.find((x) => x.id === 'ex-bo')!.rows[0].fixed).toBeUndefined();
    expect(s.receiving!.notices.map((n) => n.words)).toEqual([
      'Request #102 was not taken as completed: it is assigned to Avery Quill now. Your remarks are kept here: “Rail welded back on”. The condition on the pre shift exam is open again.',
    ]);
    // In step with the company: nothing held, nothing waiting.
    expect(s.receiving!.held).toEqual({});
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, notTaken: 0 });
    expect(fixedAtTheCompany(server)).toBeUndefined();
    stop();
  });

  it('before stage D: a completion made with no signal on a request given to someone else first is not taken, and the date fixed it wrote on the person’s own exam stands, as the company took it', async () => {
    // Lee Park found the loose rail on his own exam and sent a request on that line, which Ana Diaz assigned to him.
    // Migrations 1 to 3: a change made from an older version is superseded. An exam's maker may record a date fixed
    // himself, and the first date fixed on a line stands: a change that takes one off is refused as signed.
    const { app, useStore, stop } = phone();
    useStore.setState({ shifts: [] });
    const g = useStore.getState;
    const avery = g().employees.find((e) => e.lastName === 'Quill')!;
    const server = company(app, { standing: { role: 'employee', name: LEE, person: null, personFrom: null } });
    server.hold('employee', lee);
    const found = examOf('ex-lee', 'emp-lee', NOW - 3 * HOUR);
    const sentOn = { ...found, rows: found.rows.map((r) => (r.id === 'r1' ? { ...r, mrfId: 'mrf-3' } : r)) };
    server.hold('exam', sentOn);
    const request = requestOf('mrf-3', 103, {
      requestedBy: 'emp-lee',
      examId: 'ex-lee',
      findingKey: 'row:r1',
      assignedTo: 'emp-lee',
      history: [
        { at: NOW - 2 * HOUR, by: 'emp-lee', status: 'open' },
        { at: NOW - HOUR, by: 'emp-ana', status: 'open', assignedTo: 'emp-lee' },
      ],
    });
    server.hold('mrf', request);
    const takesAFixOff = (change: Change) => {
      const theirs = server.rows.find((r) => r.kind === 'exam' && r.id === change.id)?.data as AreaExam | undefined;
      const mine = change.record as AreaExam | null;
      return change.kind === 'exam' && !!theirs && !!mine && theirs.rows.some((r) => r.fixed && !mine.rows.find((l) => l.id === r.id)?.fixed);
    };
    const sent = keeping(server, app, (change) => (takesAFixOff(change) ? 'signed' : null));
    server.connect();
    await run();
    expect(g().session?.employeeId).toBe('emp-lee');

    // With no signal, Lee completes the request: the completion, and the date fixed on his own line.
    expect(g().completeMrf('mrf-3', { remarks: 'Rail welded back on' })).toEqual({ ok: true });
    // Meanwhile Ana gives the request to Avery on the dashboard.
    const toAvery: Mrf = { ...request, assignedTo: avery.id, history: [...request.history, { at: NOW - 30 * MINUTE, by: 'emp-ana', status: 'open', assignedTo: avery.id }] };
    server.hold('mrf', toAvery);
    sent.asked.length = 0;
    sent.took.length = 0;
    await app.sync.syncNow();
    await run();
    // His own exam goes with the completion. The completion was made from the version before: stale. The date fixed is
    // taken, as his own.
    expect(sent.asked.map((a) => a.keys)).toEqual([['mrf:mrf-3', 'exam:ex-lee']]);
    expect(sent.took).toEqual(['exam:ex-lee']);
    // Read again: the company's request stands and Lee's completion is not taken. The date fixed the company holds stays,
    // and nothing says the condition is open again.
    const s = g();
    expect(s.mrfs.find((m) => m.id === 'mrf-3')).toEqual(toAvery);
    expect(s.exams.find((x) => x.id === 'ex-lee')!.rows[0].fixed).toMatchObject({ by: 'emp-lee', note: 'Rail welded back on' });
    expect(s.receiving!.notices.map((n) => n.words)).toEqual([
      'Request #103 was not taken as completed: it is assigned to Avery Quill now. Your remarks are kept here: “Rail welded back on”.',
    ]);
    // In step with the company: nothing held, nothing waiting.
    expect(s.synced['exam:ex-lee']).toBe(app.domain.revOf(s.exams.find((x) => x.id === 'ex-lee')));
    expect(s.receiving!.held).toEqual({});
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, notTaken: 0 });
    expect(fixedAtTheCompany(server)).toMatchObject({ by: 'emp-lee', note: 'Rail welded back on' });
    stop();
  });

  it('reads and sends again when a change of the seven kinds was made from an older version, and ends in step', async () => {
    const { app, useStore, stop } = phone();
    useStore.setState({ shifts: [] });
    const g = useStore.getState;
    const avery = g().employees.find((e) => e.lastName === 'Quill')!;
    const server = company(app);
    // Avery's exam of the test bench, with a Bad Order on both lines.
    const found = examOf('ex-av', avery.id, NOW - 3 * HOUR);
    server.hold('exam', found);
    keeping(server, app);
    server.connect();
    await run();

    // On another phone Bo Lark sends a request on line r1, which the company notes on the line. Avery, who has not read
    // it, records the date line r2 was fixed.
    server.hold('mrf', requestOf('mrf-3', 103, { examId: 'ex-av', findingKey: 'row:r1' }));
    const pointed = { ...found, rows: found.rows.map((r) => (r.id === 'r1' ? { ...r, mrfId: 'mrf-3' } : r)) };
    server.hold('exam', pointed);
    expect(g().markFixed('ex-av', 'row:r2', 'Rail straightened')).toEqual({ ok: true });
    server.calls.length = 0;
    await app.sync.syncNow();
    await run();
    // Made from the version before the request's note, the change was stale. The phone read the company's version, put
    // the date fixed on top of it, and sent it again, in the same round.
    expect(server.calls.filter((call) => !call.startsWith('pull'))).toEqual(['push exam', 'standing', 'push exam']);
    const exam = g().exams.find((x) => x.id === 'ex-av')!;
    expect(exam.rows.map((r) => [r.mrfId, r.fixed?.note])).toEqual([
      ['mrf-3', undefined],
      [undefined, 'Rail straightened'],
    ]);
    expect(server.rows.find((r) => r.kind === 'exam')?.data).toEqual(exam);
    expect(g().synced['exam:ex-av']).toBe(app.domain.revOf(exam));
    expect(g().receiving).toMatchObject({ held: {}, unconfirmed: {} });
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, notTaken: 0 });
    stop();
  });

  it('an unanswered lunch, then a clock-out, both reach the company in one round', async () => {
    const { app, useStore, stop } = phone();
    useStore.setState({ shifts: [] });
    const g = useStore.getState;
    const avery = g().employees.find((e) => e.lastName === 'Quill')!;
    const server = company(app);
    const sent = keeping(server, app);
    server.connect();
    await run();
    // Avery clocks in, and the company has it.
    const open: Shift = { id: 'sh-av', employeeId: avery.id, clockIn: { at: NOW - 4 * HOUR }, lunches: [], breaks: [] };
    useStore.setState({ shifts: [open] });
    await app.sync.syncNow();
    await run();
    expect(g().synced['shift:sh-av']).toBe(app.domain.revOf(open));

    // Avery takes lunch. The company takes it, but its answer never reaches the phone.
    const atLunch: Shift = { ...open, lunches: [startedLunch({ at: NOW })] };
    useStore.setState({ shifts: [atLunch] });
    sent.lose.next = true;
    await app.sync.syncNow();
    await run();
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ failed: true, trouble: 'unreachable' });
    expect(g().synced['shift:sh-av']).toBe(app.domain.revOf(open));

    // The lunch over, Avery clocks out, the phone still not knowing the company has the lunch.
    jest.setSystemTime(NOW + 45 * MINUTE);
    const out: Shift = { ...atLunch, clockOut: { at: NOW + 45 * MINUTE } };
    useStore.setState({ shifts: [out] });
    server.calls.length = 0;
    await app.sync.syncNow();
    await run();
    // One round: the clock-out, made from the version before the lunch, was stale; the read brought the lunch as the
    // company had it; the clock-out went again on top of it and was taken.
    expect(server.calls.filter((call) => !call.startsWith('pull'))).toEqual(['push shift', 'standing', 'push shift']);
    const held = server.rows.find((r) => r.kind === 'shift' && r.id === 'sh-av')!;
    expect(held.data).toEqual(out);
    expect((held.data as Shift).lunches).toHaveLength(1);
    expect(g().shifts).toEqual([out]);
    expect(g().synced['shift:sh-av']).toBe(app.domain.revOf(out));
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, failed: false });
    stop();
  });

  it('with only the four kinds read, a refused change of the seven kinds is counted as sent, as before, and marked unconfirmed', async () => {
    const { app, useStore, stop } = phone();
    const g = useStore.getState;
    const avery = g().employees.find((e) => e.lastName === 'Quill')!;
    const server = company(app);
    readsTheFourOnly(server, app);
    const sent = keeping(server, app);
    // A shift of Avery's and a day of Bo Lark's PTO, made here and taken by the company.
    const worked: Shift = { id: 'sh-av', employeeId: avery.id, clockIn: { at: NOW - 9 * HOUR }, clockOut: { at: NOW - HOUR }, lunches: [], breaks: [] };
    const pto = ptoOf(avery.id);
    useStore.setState({ shifts: [worked], leave: [pto] });
    server.connect();
    await run();
    expect(g().receiving?.reads).toBe(1);
    expect(g().synced).toMatchObject({ 'shift:sh-av': app.domain.revOf(worked), 'leave:lv-1': app.domain.revOf(pto) });

    // On another phone Ana Diaz corrects the shift's clock-out and the PTO's hours. Here, Avery notes the meal on the
    // shift and takes the PTO off.
    const corrected: Shift = {
      ...worked,
      clockOut: { at: NOW - 2 * HOUR },
      edits: [{ at: NOW - 30 * MINUTE, byEmployeeId: 'emp-ana', field: 'clockOut', from: NOW - HOUR, to: NOW - 2 * HOUR, reason: 'Left early' }],
    };
    const fewerHours = { ...pto, hours: 400 };
    server.hold('shift', corrected);
    server.hold('leave', fewerHours);
    const noted: Shift = { ...worked, mealNote: 'worked_through' };
    useStore.setState({ shifts: [noted] });
    expect(g().removeLeave('lv-1')).toEqual({ ok: true });
    sent.asked.length = 0;
    sent.took.length = 0;
    server.calls.length = 0;
    await app.sync.syncNow();
    await run();
    // Both refused as made from an older version, and read as the four kinds' read reads them: counted as sent, as
    // before, and nothing read or sent again for them.
    expect(sent.asked.map((a) => [a.keys, a.received])).toEqual([[['shift:sh-av', 'leave:lv-1'], REFERENCE]]);
    expect(sent.took).toEqual([]);
    expect(server.calls.filter((call) => !call.startsWith('pull'))).toEqual(['push shift,leave', 'standing']);
    const s = g();
    expect(s.synced['shift:sh-av']).toBe(app.domain.revOf(noted));
    expect(s.synced['leave:lv-1']).toBeUndefined();
    // But the shift's entry is no proof the company holds that version. The PTO's, out of synced, has nothing to prove.
    expect(s.receiving?.unconfirmed).toEqual({ 'shift:sh-av': true });
    expect(s.receiving?.held).toEqual({});
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 0, notTaken: 0 });
    stop();
  });

  it('lets a key out of unconfirmed once its deletion is taken', async () => {
    const { app, useStore, stop } = phone();
    const g = useStore.getState;
    const avery = g().employees.find((e) => e.lastName === 'Quill')!;
    const server = company(app);
    // Only the four kinds are read, so no read of the PTO's row follows the send.
    readsTheFourOnly(server, app);
    const sent = keeping(server, app);
    useStore.setState({ shifts: [], leave: [ptoOf(avery.id)] });
    server.connect();
    await run();
    expect(g().synced['leave:lv-1']).toBeDefined();
    // An older build's note, which is no proof the company holds this version of the PTO.
    useStore.setState({ receiving: { ...g().receiving!, unconfirmed: { 'leave:lv-1': true } } });
    // Avery takes the PTO off, and the company takes the deletion.
    expect(g().removeLeave('lv-1')).toEqual({ ok: true });
    sent.took.length = 0;
    await app.sync.syncNow();
    await run();
    expect(sent.took).toEqual(['leave:lv-1']);
    expect(g().synced['leave:lv-1']).toBeUndefined();
    expect(g().receiving?.unconfirmed).toEqual({});
    stop();
  });

  it('sends nothing whose row this version could not read, counted as waiting and never as not taken, until the row reads', async () => {
    const { app, useStore, stop } = phone();
    useStore.setState({ shifts: [] });
    const g = useStore.getState;
    const avery = g().employees.find((e) => e.lastName === 'Quill')!;
    const server = company(app);
    // The test bench sheet, the truck, and Avery's equipment checklist on it, signed with a defect.
    const checklist: Inspection = {
      id: 'in-av',
      equipmentId: 'eq-t1',
      employeeId: avery.id,
      templateId: 'operator_equipment_checklist',
      templateVersion: 1,
      startedAt: NOW - 3 * HOUR - 10 * MINUTE,
      submittedAt: NOW - 3 * HOUR,
      meter: 1200,
      answers: [{ itemId: 'tires', answer: 'bo', note: 'Tread worn' }],
      result: 'defect',
    };
    server.hold('areaSheet', sheet());
    server.hold('equipment', truck());
    server.hold('inspection', checklist);
    keeping(server, app);
    server.connect();
    await run();

    // A newer build at the company writes both in a way this version cannot read: the sheet paused, the checklist held
    // for parts. The phone passes both rows over.
    const paused = { ...sheet(), active: 'paused' };
    const heldForParts = { ...checklist, result: 'held_for_parts' };
    server.hold('areaSheet', paused);
    server.hold('inspection', heldForParts);
    await app.sync.syncNow();
    await run();
    expect([...g().receiving!.unreadable].sort()).toEqual(['areaSheet:test-bench', 'inspection:in-av']);

    // Avery renames the sheet here, and chooses to run the truck with its defect.
    useStore.setState({
      areaSheets: g().areaSheets.map((s) => ({ ...s, title: 'Test bench north' })),
      inspections: g().inspections.map((i) => ({ ...i, decision: 'operate' as const })),
    });
    server.calls.length = 0;
    await app.sync.syncNow();
    await run();
    // Neither goes while its row cannot be read. Both wait, and the records row counts them; neither is on More's list
    // of what the company did not take.
    expect(server.calls.filter((call) => call.startsWith('push'))).toEqual([]);
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 2, unread: 2, notTaken: 0 });
    expect(keysOf(app.sync.waitingChanges())).toEqual(['areaSheet:test-bench', 'inspection:in-av']);
    expect(app.sync.notTakenChanges()).toEqual([]);

    // The app is updated, and its start reads the passed-over rows again. The checklist reads, and Avery's choice goes on
    // top of the company's version. The sheet's row still cannot be read, and the sheet still waits.
    mockUpdated.now = true;
    g().readUnreadableAgain();
    server.calls.length = 0;
    await app.sync.syncNow();
    await run();
    expect(server.calls.filter((call) => call.startsWith('push'))).toEqual(['push inspection']);
    expect(server.rows.find((r) => r.kind === 'inspection')?.data).toMatchObject({ result: 'held_for_parts', decision: 'operate' });
    expect(g().receiving?.unreadable).toEqual(['areaSheet:test-bench']);
    expect(app.sync.useSyncStatus.getState()).toMatchObject({ waiting: 1, unread: 1, notTaken: 0 });
    expect(keysOf(app.sync.waitingChanges())).toEqual(['areaSheet:test-bench']);
    stop();
  });
});
