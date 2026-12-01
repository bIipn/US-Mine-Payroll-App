import { buildDemoData, SAMPLE_CREW_IDS } from '../../store/seed';
import { SAMPLE_COMPANY } from '../company';
import { SAMPLE_SITE } from '../site';
import {
  BATCH,
  behindRequests,
  behindUnread,
  CHANGES_IN_ORDER,
  changesToSend,
  DELETED,
  fitsServer,
  markSent,
  missingRead,
  namedByTaken,
  receiveWords,
  REFERENCE_KINDS,
  retryDelay,
  revOf,
  sendError,
  sendWaiting,
  SERVER_LIMITS,
  sortedChanges,
  stableJson,
  SYNC_KINDS,
  syncWords,
  waitingOf,
  warmRevs,
  type Change,
  type PushAnswer,
  type ReceiveView,
  type SendHere,
  type SortedChanges,
  type SyncData,
  type SyncStatus,
  type Synced,
} from '../sync';
import type { Settings } from '../types';
import { fmtDate, fmtTime } from '../../util/format';

const now = new Date(2026, 10, 13, 10, 42).getTime();
const seed = buildDemoData(now);
const settings = {
  company: SAMPLE_COMPANY,
  site: { name: 'Test pit', center: { lat: 35, lng: -116 }, radiusM: 1000 },
  workweekStartsOn: 0,
  lunchReminders: true,
  allowSectionAllOk: false,
  demoLocation: 'gps',
} as Settings;
const data: SyncData = { ...seed, denied: [], settings };
/** Nobody is held back: the sample crew counts as the company's own people here. */
const none = new Set<string>();
/** The server took every one of these. */
const answer = (took: readonly Pick<Change, 'key' | 'rev'>[]): PushAnswer => ({ took: [...took], stale: [], floored: [], held: [], unconfirmed: [] });

describe('what a phone sends to the company’s server', () => {
  const all = changesToSend(data, {}, none);

  it('sends every shared record once, by its kind and id', () => {
    const keys = all.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    const count = (kind: string) => all.filter((c) => c.kind === kind).length;
    expect(count('shift')).toBe(seed.shifts.length);
    expect(count('inspection')).toBe(seed.inspections.length);
    expect(count('exam')).toBe(seed.exams.length);
    expect(count('mrf')).toBe(seed.mrfs.length);
    expect(count('leave')).toBe(seed.leave.length);
    expect(count('employee')).toBe(seed.employees.length);
    expect(count('settings')).toBe(1);
  });

  it('never sends an account, a password or the hourly rate someone entered for their own estimate', () => {
    const text = JSON.stringify(all);
    expect(all.some((c) => (c.kind as string) === 'account')).toBe(false);
    expect(text).not.toMatch(/passwordHash|"salt"|payRates|"cents"/);
    const rated = { ...data, payRates: { [seed.employees[0].id]: 31_250 } } as SyncData;
    expect(JSON.stringify(changesToSend(rated, {}, none))).not.toContain('31250');
  });

  it('sends the company’s settings, but not what belongs to this phone', () => {
    const company = all.find((c) => c.kind === 'settings')!;
    expect(Object.keys(company.record as object).sort()).toEqual(['allowSectionAllOk', 'company', 'site', 'workweekStartsOn']);
    const synced = markSent({}, all);
    const quieter = { ...data, settings: { ...settings, lunchReminders: false, demoLocation: 'at_mine' as const } };
    expect(changesToSend(quieter, synced, none)).toEqual([]);
    const renamed = { ...data, settings: { ...settings, company: { ...SAMPLE_COMPANY, name: 'Renamed Co.' } } };
    expect(changesToSend(renamed, synced, none).map((c) => c.key)).toEqual(['settings:company']);
  });

  it('sends nothing the server already has', () => {
    expect(changesToSend(data, markSent({}, all), none)).toEqual([]);
  });

  it('sends a record again once it changes, and only that record', () => {
    const synced = markSent({}, all);
    const shift = seed.shifts[seed.shifts.length - 1];
    const changed = { ...data, shifts: data.shifts.map((s) => (s.id === shift.id ? { ...s, edits: [...(s.edits ?? []), { at: now, byEmployeeId: 'x', reason: 'Forgot to clock out', field: 'clockOut' as const }] } : s)) } as SyncData;
    expect(changesToSend(changed, synced, none).map((c) => c.key)).toEqual([`shift:${shift.id}`]);
  });

  it('keeps a record waiting when it changed again after the copy the server took', () => {
    const shift = seed.shifts[0];
    const sent = all.filter((c) => c.key === `shift:${shift.id}`);
    const later = { ...data, shifts: data.shifts.map((s) => (s.id === shift.id ? { ...s, clockIn: { ...s.clockIn, at: s.clockIn.at + 60_000 } } : s)) };
    const synced = markSent(markSent({}, all), sent);
    expect(changesToSend(later, synced, none).map((c) => c.key)).toEqual([`shift:${shift.id}`]);
  });

  it('sends the people, the fleet and the sheets ahead of the records that point at them', () => {
    const order = all.map((c) => c.kind).filter((k, i, a) => a.indexOf(k) === i);
    expect(order.indexOf('employee')).toBeLessThan(order.indexOf('shift'));
    expect(order.indexOf('equipment')).toBeLessThan(order.indexOf('inspection'));
    expect(order.indexOf('inspection')).toBeLessThan(order.indexOf('mrf'));
    expect(order.indexOf('areaSheet')).toBeLessThan(order.indexOf('exam'));
    expect(order.indexOf('exam')).toBeLessThan(order.indexOf('mrf'));
  });

  it('never sends a made-up sample person or anything they did', () => {
    const changes = changesToSend(data, {}, SAMPLE_CREW_IDS);
    const sampleIds = [...SAMPLE_CREW_IDS];
    for (const c of changes) {
      const r = c.record as { id?: string; employeeId?: string; requestedBy?: string };
      if (c.kind === 'employee') expect(sampleIds).not.toContain(r.id);
      expect(sampleIds).not.toContain(r.employeeId);
      expect(sampleIds).not.toContain(r.requestedBy);
    }
    expect(changes.some((c) => c.kind === 'shift')).toBe(false);
    // Nor the made-up company these samples work for.
    expect(changes.some((c) => c.kind === 'settings')).toBe(false);
    const own = { ...data, settings: { ...settings, company: { ...SAMPLE_COMPANY, name: 'Test Pit A' } } };
    expect(changesToSend(own, {}, SAMPLE_CREW_IDS).some((c) => c.kind === 'settings')).toBe(true);
  });
});

describe('the version of a record', () => {
  it('is the same whatever order its fields were written in, and changes with any field', () => {
    expect(revOf({ a: 1, b: { c: [1, 2], d: 'x' } })).toBe(revOf({ b: { d: 'x', c: [1, 2] }, a: 1 }));
    expect(revOf({ a: 1, b: 2 })).not.toBe(revOf({ a: 1, b: 3 }));
    expect(revOf({ a: 1, b: undefined })).toBe(revOf({ a: 1 }));
  });

  it('reads a record the way JSON does', () => {
    expect(stableJson({ b: [1, 'two', null], a: { y: true, x: undefined } })).toBe('{"a":{"y":true},"b":[1,"two",null]}');
  });
});

describe('sending what is waiting', () => {
  const changes = changesToSend(data, {}, none).slice(0, 250);
  const taking = (fail?: (batch: number) => boolean, only?: (c: Change) => boolean) => {
    const batches: number[] = [];
    return {
      batches,
      push: async (sent: readonly Change[]) => {
        batches.push(sent.length);
        if (fail?.(batches.length)) throw new Error('No route to host');
        return answer(sent.filter((c) => !only || only(c)).map(({ key, rev }) => ({ key, rev })));
      },
    };
  };

  it('sends in batches and notes each batch the server took', async () => {
    const server = taking();
    let synced: Synced = {};
    const result = await sendWaiting(changes, server, (a) => { synced = markSent(synced, a.took); }, { batch: 100 });
    expect(server.batches).toEqual([100, 100, 50]);
    expect(result).toMatchObject({ sent: 250, failed: false, stuck: [], stopped: false });
    expect(Object.keys(synced)).toHaveLength(250);
  });

  it('stops at a batch that does not get through, and keeps the ones that did', async () => {
    const server = taking((n) => n === 2);
    let synced: Synced = {};
    const result = await sendWaiting(changes, server, (a) => { synced = markSent(synced, a.took); }, { batch: 100 });
    expect(server.batches).toEqual([100, 100]);
    expect(result).toMatchObject({ sent: 100, failed: true, trouble: 'unreachable' });
    expect(changesToSend(data, synced, none).length).toBe(changesToSend(data, {}, none).length - 100);
  });

  it('leaves a record the server turned down waiting', async () => {
    const server = taking(undefined, (c) => c.kind !== 'settings');
    let synced: Synced = {};
    await sendWaiting(changes, server, (a) => { synced = markSent(synced, a.took); }, { batch: 100 });
    expect(synced['settings:company']).toBeUndefined();
  });

  it('hands every call the kinds the phone receives and the keys that are stale if refused', async () => {
    type Asked = { size: number; received: unknown; staleIfRefused: unknown };
    const serverWith = (bad?: string) => {
      const asked: Asked[] = [];
      const push = async (sent: readonly Change[], _signal?: AbortSignal, received?: readonly string[], staleIfRefused?: ReadonlySet<string>) => {
        asked.push({ size: sent.length, received, staleIfRefused });
        if (bad && sent.some((c) => c.key === bad)) throw sendError('refused', 'The server would not take a record as it is.');
        return answer(sent.map(({ key, rev }) => ({ key, rev })));
      };
      return { asked, push };
    };
    const named = new Set([changes[3].key]);

    // Every batch of the round is read the same way.
    const server = serverWith();
    await sendWaiting(changes, server, () => undefined, { batch: 100, received: SYNC_KINDS, staleIfRefused: named });
    expect(server.asked).toEqual([
      { size: 100, received: SYNC_KINDS, staleIfRefused: named },
      { size: 100, received: SYNC_KINDS, staleIfRefused: named },
      { size: 50, received: SYNC_KINDS, staleIfRefused: named },
    ]);

    // So is each part of a batch split to find the change it was turned down for.
    const refusing = serverWith(changes[1].key);
    const result = await sendWaiting(changes.slice(0, 4), refusing, () => undefined, { received: SYNC_KINDS, staleIfRefused: named });
    expect(result.stuck.map((c) => c.key)).toEqual([changes[1].key]);
    expect(refusing.asked.length).toBeGreaterThan(1);
    expect(refusing.asked.every((call) => call.received === SYNC_KINDS && call.staleIfRefused === named)).toBe(true);

    // With neither named, the transport is handed neither, and reads the answers as it always has.
    const plain = serverWith();
    await sendWaiting(changes.slice(0, 2), plain, () => undefined);
    expect(plain.asked).toEqual([{ size: 2, received: undefined, staleIfRefused: undefined }]);
  });

  it('waits longer after each failure, up to five minutes', () => {
    expect([1, 2, 3, 4].map(retryDelay)).toEqual([5_000, 10_000, 20_000, 40_000]);
    expect(retryDelay(20)).toBe(300_000);
  });
});

describe('what a person is told about their records', () => {
  const base: SyncStatus = { online: true, server: true, waiting: 0, sending: false, lastSentAt: null, failed: false, trouble: null, problem: null, stuck: 0, notTaken: 0 };
  const at = () => '2:14 PM';

  it('says records stay on the phone when the build has no server, signal or not', () => {
    expect(syncWords({ ...base, server: false }, at)).toEqual({ title: 'Saved on this phone', sub: 'Works with no signal. Not connected to a company server.', done: false, warn: false });
    expect(syncWords({ ...base, server: false, online: false }, at).title).toBe('No signal');
    expect(syncWords({ ...base, server: false, online: false }, at).sub).toMatch(/^Everything is saved on this phone/);
  });

  it('says what is waiting with no signal, and that it sends once back in range', () => {
    expect(syncWords({ ...base, online: false, waiting: 1 }, at)).toEqual({ title: 'No signal', sub: '1 record saved on this phone. They send when you are back in range.', done: false, warn: false });
  });

  it('says when everything is sent, and when it last was', () => {
    expect(syncWords({ ...base, lastSentAt: 1 }, at)).toEqual({ title: 'Everything is sent', sub: 'Last sent at 2:14 PM.', done: true, warn: false });
  });

  it('says a round that did not get through is tried again by itself', () => {
    expect(syncWords({ ...base, waiting: 3, failed: true }, at).sub).toMatch(/tries again by itself/);
    expect(syncWords({ ...base, waiting: 3, sending: true }, at).title).toBe('Sending 3 records');
  });

  it('says what the server said, not that it could not be reached, when it answered', () => {
    const said = syncWords({ ...base, waiting: 3, failed: true, trouble: 'server', problem: 'The company server is not ready to take records yet.' }, at);
    expect(said.sub).toBe('The company server is not ready to take records yet. The phone tries again by itself.');
    expect(said.sub).not.toMatch(/could not be reached/);
  });

  it('says to sign in again when the phone is signed out, with records waiting or not', () => {
    const out = syncWords({ ...base, waiting: 2, trouble: 'signed_out' }, at);
    expect(out).toMatchObject({ title: '2 records waiting', warn: true, done: false });
    expect(out.sub).toMatch(/^Signed out of the company server. Sign in again/);
    expect(out.sub).not.toMatch(/could not be reached/);
    // Even with nothing waiting it is not "Everything is sent": nothing more will go until someone signs in.
    expect(syncWords({ ...base, trouble: 'signed_out', lastSentAt: 1 }, at)).toEqual({
      title: 'Signed out of the company server',
      sub: 'Sign in again on Company account to keep sending. Nothing is lost.',
      done: false,
      warn: true,
    });
  });

  it('says an account taken off the roster needs a supervisor', () => {
    const off = syncWords({ ...base, waiting: 1, failed: true, trouble: 'not_member', problem: 'This account is not on the company’s roster any more.' }, at);
    expect(off).toMatchObject({ title: '1 record waiting', warn: true });
    expect(off.sub).toBe('This account is not on the company’s roster any more. See your supervisor. Nothing is lost.');
  });

  it('says when records cannot be sent as they are', () => {
    expect(syncWords({ ...base, waiting: 1, stuck: 1 }, at)).toMatchObject({ title: '1 record cannot be sent', warn: true });
  });

  it('gives no time for sending what waits for records from the company that could not be read', () => {
    // The line under it, about the company's records, says which could not be read and what to do (receiveWords).
    const toRead = 'They stay saved on this phone until the server has them.';
    expect(syncWords({ ...base, waiting: 2, unread: 2 }, at)).toEqual({ title: '2 records waiting', sub: toRead, done: false, warn: true });
    // With a record the server will not take as it is beside them, the same.
    expect(syncWords({ ...base, waiting: 3, unread: 2, stuck: 1 }, at).sub).toBe(toRead);
    // With more waiting that a round sends, that goes first.
    expect(syncWords({ ...base, waiting: 3, unread: 2 }, at).sub).toBe('They send in a few seconds.');
  });

  it('with no signal, or while sending, never says that what will not send goes once back in range', () => {
    const stuckWords = { title: '2 records cannot be sent', sub: 'The server will not take them as they are. They stay saved on this phone. Tell your supervisor.', done: false, warn: true };
    const toRead = { title: '2 records waiting', sub: 'They stay saved on this phone until the server has them.', done: false, warn: true };
    // Only records the server will not take as they are.
    expect(syncWords({ ...base, online: false, waiting: 2, stuck: 2 }, at)).toEqual(stuckWords);
    // Only records that wait for ones from the company that could not be read, one of them stuck too.
    expect(syncWords({ ...base, online: false, waiting: 2, unread: 2 }, at)).toEqual(toRead);
    expect(syncWords({ ...base, online: false, waiting: 2, unread: 1, stuck: 1 }, at)).toEqual(toRead);
    // The same while a round is sending.
    expect(syncWords({ ...base, sending: true, waiting: 2, stuck: 2 }, at)).toEqual(stuckWords);
    expect(syncWords({ ...base, sending: true, waiting: 2, unread: 2 }, at)).toEqual(toRead);
    // A record that will send, alone or beside ones that will not: the line says it goes once back in range.
    expect(syncWords({ ...base, online: false, waiting: 1 }, at)).toEqual({ title: 'No signal', sub: '1 record saved on this phone. They send when you are back in range.', done: false, warn: false });
    expect(syncWords({ ...base, online: false, waiting: 3, stuck: 1, unread: 1 }, at).title).toBe('No signal');
  });

  it('with no signal, counts only what will send once back in range, as the strip across the top does', () => {
    // Beside a record the server will not take as it is, or one that waits for records from the company that could
    // not be read, the no-signal line names only the rest: what a round would still send (sendable).
    const backInRange = (n: string) => ({ title: 'No signal', sub: `${n} saved on this phone. They send when you are back in range.`, done: false, warn: false });
    expect(syncWords({ ...base, online: false, waiting: 3, stuck: 1 }, at)).toEqual(backInRange('2 records'));
    expect(syncWords({ ...base, online: false, waiting: 3, unread: 1 }, at)).toEqual(backInRange('2 records'));
    expect(syncWords({ ...base, online: false, waiting: 3, stuck: 1, unread: 1 }, at)).toEqual(backInRange('1 record'));
    // With nothing beside what will send: as before.
    expect(syncWords({ ...base, online: false, waiting: 3 }, at)).toEqual(backInRange('3 records'));
  });

  it('with signal, counts only what will send in every line that says the records go: sending, failed and waiting', () => {
    // Beside a record the server will not take as it is, or one that waits for a row of the company's this version
    // could not read, each line names only what a round would still send (sendable), as the no-signal line does.
    expect(syncWords({ ...base, sending: true, waiting: 3, stuck: 1 }, at).title).toBe('Sending 2 records');
    expect(syncWords({ ...base, failed: true, trouble: 'unreachable', waiting: 3, unread: 1 }, at)).toEqual({
      title: '2 records waiting',
      sub: 'The server could not be reached. The phone tries again by itself.',
      done: false,
      warn: false,
    });
    expect(syncWords({ ...base, waiting: 3, stuck: 1 }, at)).toEqual({ title: '2 records waiting', sub: 'They send in a few seconds.', done: false, warn: false });
    // With nothing beside what will send: as before.
    expect(syncWords({ ...base, waiting: 3 }, at)).toEqual({ title: '3 records waiting', sub: 'They send in a few seconds.', done: false, warn: false });
  });
});

describe('what the review of sending found', () => {
  const all = changesToSend(data, {}, none);

  it('holds back a record that names a sample person anywhere in it, not only as its owner', () => {
    const sampleId = [...SAMPLE_CREW_IDS][1];
    const real = { id: 'real1', firstName: 'Riley', lastName: 'Quinn', role: 'employee' as const, active: true };
    const leaveBySample = { id: 'lv-x', employeeId: 'real1', day: now, type: 'pto' as const, hours: 800, enteredBy: sampleId, at: now };
    const withReal = { ...data, employees: [...data.employees, real], leave: [leaveBySample] } as SyncData;
    const keys = changesToSend(withReal, {}, SAMPLE_CREW_IDS).map((c) => c.key);
    expect(keys).toContain('employee:real1');
    expect(keys).not.toContain('leave:lv-x');
  });

  it('walks each record for the sample crew once, whatever counts it after, and never sends one that names a sample person', async () => {
    const sampleId = [...SAMPLE_CREW_IDS][1];
    /** How many times each record's `enteredBy` was read: once for every walk of the record. */
    const reads = new Map<string, number>();
    /** Paid leave entered by this person, counting each walk of it. */
    const entered = (id: string, enteredBy: string): SyncData['leave'][number] => {
      const record = { id, employeeId: 'real1', day: now, type: 'pto' as const, hours: 800, at: now } as SyncData['leave'][number];
      Object.defineProperty(record, 'enteredBy', {
        enumerable: true,
        get: () => (reads.set(id, (reads.get(id) ?? 0) + 1), enteredBy),
      });
      return record;
    };
    const bySample = entered('lv-sample', sampleId);
    const byReal = entered('lv-real', 'real2');
    const withBoth = { ...data, leave: [bySample, byReal] } as SyncData;
    // Each version worked out first, so what is counted below is the hold-back walk alone.
    revOf(bySample);
    revOf(byReal);
    reads.clear();

    for (let count = 0; count < 3; count++) {
      const keys = changesToSend(withBoth, {}, SAMPLE_CREW_IDS).map((c) => c.key);
      expect(keys).not.toContain('leave:lv-sample');
      expect(keys).toContain('leave:lv-real');
    }
    // Three counts, one walk of each: the answer is kept with the record object.
    expect(Object.fromEntries(reads)).toEqual({ 'lv-sample': 1, 'lv-real': 1 });
    // The answer is the hold-back's: nobody held back sends both, and another hold-back is asked afresh.
    expect(changesToSend(withBoth, {}, none).map((c) => c.key)).toEqual(expect.arrayContaining(['leave:lv-sample', 'leave:lv-real']));
    const keys = changesToSend(withBoth, {}, new Set(['real2'])).map((c) => c.key);
    expect(keys).toContain('leave:lv-sample');
    expect(keys).not.toContain('leave:lv-real');

    // At start-up the warm-up walks each record once, a chunk at a time, so no count walks it after.
    const fresh = [entered('lv-sample-2', sampleId), entered('lv-real-2', 'real2')];
    await warmRevs([fresh], async () => undefined, 50, SAMPLE_CREW_IDS);
    reads.clear();
    const after = changesToSend({ ...data, leave: fresh } as SyncData, {}, SAMPLE_CREW_IDS).map((c) => c.key);
    expect(after).not.toContain('leave:lv-sample-2');
    expect(after).toContain('leave:lv-real-2');
    expect(Object.fromEntries(reads)).toEqual({});
  });

  it('tells the server about a record that was taken off the phone, once', () => {
    const synced = markSent({}, all);
    const entry = data.leave[0];
    const fewer = { ...data, leave: data.leave.slice(1) };
    const gone = changesToSend(fewer, synced, none);
    expect(gone).toEqual([{ key: `leave:${entry.id}`, kind: 'leave', id: entry.id, rev: DELETED, base: synced[`leave:${entry.id}`], record: null }]);
    const after = markSent(synced, gone);
    expect(`leave:${entry.id}` in after).toBe(false);
    expect(changesToSend(fewer, after, none)).toEqual([]);
  });

  it('carries the version the server last had, so it can see two phones changing the same record', () => {
    const synced = markSent({}, all);
    const shift = seed.shifts[0];
    const later = { ...data, shifts: data.shifts.map((s) => (s.id === shift.id ? { ...s, clockIn: { ...s.clockIn, at: s.clockIn.at + 60_000 } } : s)) };
    const [change] = changesToSend(later, synced, none);
    expect(change.base).toBe(synced[`shift:${shift.id}`]);
    expect(all.every((c) => c.base === undefined)).toBe(true);
  });

  it('counts a send that never answers as one that did not get through, and gives up on the request', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const hung = { push: (_c: readonly Change[], signal?: AbortSignal) => (signals.push(signal), new Promise<never>(() => undefined)) };
    const result = await sendWaiting(changesToSend(data, {}, none).slice(0, 3), hung, () => undefined, { timeoutMs: 20 });
    expect(result).toMatchObject({ sent: 0, failed: true, trouble: 'unreachable' });
    // The request itself is aborted, so a hung one does not stay open behind the next try.
    expect(signals[0]?.aborted).toBe(true);
  });
});

describe('a read the server does not have yet', () => {
  it('is told from every other failure by its mark', () => {
    const notReady = sendError('server', 'The company server is not ready to take records yet.');
    expect(missingRead(Object.assign(notReady, { missingRead: true }))).toBe(true);
    // The same words with no mark, any other failure, and anything that is not a failure at all.
    expect(missingRead(sendError('server', 'The company server is not ready to take records yet.'))).toBe(false);
    expect(missingRead(sendError('unreachable', 'No answer from the server'))).toBe(false);
    expect(missingRead(Object.assign(sendError('server', 'x'), { missingRead: 'yes' }))).toBe(false);
    for (const other of [null, undefined, 'PGRST202', 202, {}, new Error('Could not find the function')]) expect(missingRead(other)).toBe(false);
  });
});

describe('a round of sending that the phone stops', () => {
  const changes = changesToSend(data, {}, none).slice(0, 350);
  /** A server that answers each call only when the test lets it. */
  const held = () => {
    const calls: { size: number; signal?: AbortSignal; answer: () => void }[] = [];
    const transport = {
      push: (sent: readonly Change[], signal?: AbortSignal) =>
        new Promise<PushAnswer>((resolve) => {
          calls.push({ size: sent.length, signal, answer: () => resolve(answer(sent.map(({ key, rev }) => ({ key, rev })))) });
        }),
    };
    return { calls, transport };
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('sends nothing more once the phone is disconnected, and notes no late answer', async () => {
    const { calls, transport } = held();
    let connected = true;
    const noted: string[] = [];
    const round = sendWaiting(changes, transport, (a) => noted.push(...a.took.map((c) => c.key)), { still: () => connected });
    await settle();
    expect(calls).toHaveLength(1);
    connected = false;
    calls[0].answer();
    const result = await round;
    expect(calls).toHaveLength(1);
    expect(noted).toEqual([]);
    expect(result).toMatchObject({ sent: 0, stopped: true, failed: false });
  });

  it('aborts the call under way when told to stop', async () => {
    const { calls, transport } = held();
    const stop = new AbortController();
    const round = sendWaiting(changes, transport, () => undefined, { signal: stop.signal });
    await settle();
    stop.abort();
    const result = await round;
    expect(calls).toHaveLength(1);
    expect(calls[0].signal?.aborted).toBe(true);
    expect(result).toMatchObject({ stopped: true, sent: 0 });
  });
});

describe('what the server will take', () => {
  const all = changesToSend(data, {}, none);

  it('never puts more in a call than the server takes', async () => {
    expect(BATCH).toBeLessThanOrEqual(SERVER_LIMITS.changes);
    const sizes: number[] = [];
    const server = { push: async (sent: readonly Change[]) => (sizes.push(sent.length), answer(sent.map(({ key, rev }) => ({ key, rev })))) };
    await sendWaiting(all.slice(0, 450), server, () => undefined, { batch: 500 });
    expect(Math.max(...sizes)).toBeLessThanOrEqual(SERVER_LIMITS.changes);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(450);
  });

  it('holds back a record the server could not take, and sends the rest', async () => {
    const shift = all.find((c) => c.kind === 'shift')!;
    const longId = { ...shift, id: 'x'.repeat(121), key: `shift:${'x'.repeat(121)}` };
    const big = { ...shift, id: 'big', key: 'shift:big', record: { ...(shift.record as object), note: 'é'.repeat(140_000) } };
    expect(fitsServer(shift)).toBe(true);
    expect(fitsServer(longId)).toBe(false);
    expect(fitsServer({ ...shift, id: 'a\nb' })).toBe(false);
    expect(fitsServer(big)).toBe(false);
    expect(fitsServer({ ...shift, rev: DELETED, record: null })).toBe(true);
    const sent: string[] = [];
    const server = { push: async (part: readonly Change[]) => (sent.push(...part.map((c) => c.key)), answer(part.map(({ key, rev }) => ({ key, rev })))) };
    const result = await sendWaiting([longId, shift, big], server, () => undefined);
    expect(sent).toEqual([shift.key]);
    expect(result.stuck.map((c) => c.key)).toEqual([longId.key, big.key]);
    expect(result.failed).toBe(false);
  });

  it('finds the one change a call was turned down for, and sends every other', async () => {
    const changes = all.slice(0, 120);
    const bad = changes[37];
    let calls = 0;
    const server = {
      push: async (part: readonly Change[]) => {
        calls += 1;
        if (part.some((c) => c.key === bad.key)) throw sendError('refused', 'The server would not take a record as it is.');
        return answer(part.map(({ key, rev }) => ({ key, rev })));
      },
    };
    let synced: Synced = {};
    const result = await sendWaiting(changes, server, (a) => { synced = markSent(synced, a.took); });
    expect(result.stuck.map((c) => c.key)).toEqual([bad.key]);
    expect(result.sent).toBe(119);
    expect(result.failed).toBe(false);
    expect(Object.keys(synced)).toHaveLength(119);
    expect(bad.key in synced).toBe(false);
    // A handful of calls to find it, not one for every record.
    expect(calls).toBeLessThan(20);
  });

  it('stops at once when the phone is signed out, and says so', async () => {
    let calls = 0;
    const server = { push: async () => { calls += 1; throw sendError('signed_out', 'You are signed out of the company server.'); } };
    const result = await sendWaiting(all.slice(0, 250), server, () => undefined);
    expect(calls).toBe(1);
    expect(result).toMatchObject({ failed: true, trouble: 'signed_out', problem: 'You are signed out of the company server.' });
  });

  it('holds back the made-up company and site along with the sample crew', () => {
    const sample = { ...data, settings: { ...settings, company: SAMPLE_COMPANY, site: SAMPLE_SITE } };
    expect(changesToSend(sample, {}, SAMPLE_CREW_IDS).some((c) => c.kind === 'settings')).toBe(false);
    const ownSite = { ...sample, settings: { ...sample.settings, company: { ...SAMPLE_COMPANY, name: 'Test Pit A' } } };
    // The site is still the sample one: it would take the place of the company's own pin.
    expect(changesToSend(ownSite, {}, SAMPLE_CREW_IDS).some((c) => c.kind === 'settings')).toBe(false);
    const own = { ...data, settings: { ...settings, company: { ...SAMPLE_COMPANY, name: 'Test Pit A' } } };
    expect(changesToSend(own, {}, SAMPLE_CREW_IDS).some((c) => c.kind === 'settings')).toBe(true);
    // A pin a supervisor moved is the company's own, whatever the site is called; so is a site of the company's own at the same spot.
    const moved = { ...ownSite, settings: { ...ownSite.settings, site: { ...SAMPLE_SITE, center: { lat: 38.1, lng: -117.2 } } } };
    expect(changesToSend(moved, {}, SAMPLE_CREW_IDS).some((c) => c.kind === 'settings')).toBe(true);
    const named = { ...ownSite, settings: { ...ownSite.settings, site: { ...SAMPLE_SITE, name: 'Test Pit A' } } };
    expect(changesToSend(named, {}, SAMPLE_CREW_IDS).some((c) => c.kind === 'settings')).toBe(true);
  });
});

// ---- A phone connected to its company, once phones receive the four kinds -------------------------------

describe('what a connected phone sends', () => {
  const boss: SendHere = { connected: true, role: 'supervisor', caughtUp: true, unreadable: [], held: {}, me: data.employees.find((e) => e.role === 'supervisor')!.id };
  const crew: SendHere = { ...boss, role: 'employee' };
  /** The phone holds every record of the sample data as the server last had it. */
  const inStep: Synced = Object.fromEntries(changesToSend(data, {}, none).map((c) => [c.key, c.rev]));
  const unit = data.equipment[0];
  const area = data.areaSheets[0];
  const changed = (extra: Partial<SyncData>): SyncData => ({ ...data, ...extra });
  const keys = (list: readonly Change[]) => list.map((c) => c.key);

  it('sends no person, whatever it holds', () => {
    const renamed = changed({ employees: data.employees.map((e, i) => (i === 0 ? { ...e, title: 'Changed here' } : e)) });
    const sorted = sortedChanges(renamed, inStep, none, boss);
    expect([...sorted.now, ...sorted.afterRequests, ...sorted.afterReceive, ...sorted.notTaken, ...sorted.unread].filter((c) => c.kind === 'employee')).toEqual([]);
  });

  it('from a crew sign-in sends no sheet, no settings, no new unit and no removal of a unit, and counts each as not taken', () => {
    const edits = changed({
      areaSheets: data.areaSheets.map((s, i) => (i === 0 ? { ...s, title: `${s.title} north` } : s)),
      settings: { ...settings, workweekStartsOn: 3 },
      equipment: [...data.equipment.slice(1), { ...unit, id: 'eq_new' }],
    });
    const sorted = sortedChanges(edits, inStep, none, crew);
    expect(keys(sorted.notTaken).sort()).toEqual([`areaSheet:${area.id}`, 'equipment:eq_new', `equipment:${unit.id}`, 'settings:company'].sort());
    expect([...sorted.now, ...sorted.afterReceive].filter((c) => ['areaSheet', 'settings'].includes(c.kind) || c.key === 'equipment:eq_new' || c.rev === DELETED)).toEqual([]);
    // A unit's status and reading still go: the server takes those from anyone.
    const checked = changed({ equipment: data.equipment.map((e, i) => (i === 0 ? { ...e, status: 'defect', meter: e.meter + 5 } : e)) });
    expect(keys(sortedChanges(checked, inStep, none, crew).afterReceive)).toEqual([`equipment:${unit.id}`]);
  });

  it('sends nothing of the four kinds the server never had before it first caught up', () => {
    const fresh = sortedChanges(data, {}, none, { ...boss, caughtUp: false });
    expect(
      [...fresh.now, ...fresh.afterRequests, ...fresh.afterReceive, ...fresh.notTaken, ...fresh.unread].filter((c) => ['settings', 'employee', 'equipment', 'areaSheet'].includes(c.kind)),
    ).toEqual([]);
    expect(fresh.now.length).toBeGreaterThan(0);
  });

  it('sends no settings whose company is not whole', () => {
    const blank = changed({ settings: { ...settings, company: { ...settings.company, name: ' ' } } });
    const sorted = sortedChanges(blank, inStep, none, boss);
    expect([...sorted.now, ...sorted.afterRequests, ...sorted.afterReceive, ...sorted.notTaken, ...sorted.unread].some((c) => c.kind === 'settings')).toBe(false);
  });

  it('sends nothing whose row it could not read from the company, and counts it as waiting, never as not taken, of the four kinds or the seven', () => {
    const shift = data.shifts[0];
    const edited = changed({
      areaSheets: data.areaSheets.map((s, i) => (i === 0 ? { ...s, active: !s.active } : s)),
      shifts: data.shifts.map((s, i) => (i === 0 ? { ...s, clockOut: { at: now } } : s)),
    });
    const passedOver = [`areaSheet:${area.id}`, `shift:${shift.id}`];
    const turnedDown = Object.fromEntries(changesToSend(edited, inStep, none).map((c) => [c.key, { rev: c.rev, reason: 'supervisor_only' as const }]));
    // A supervisor's sign-in; a crew sign-in, which sends no sheet; one the company turned both changes down for.
    for (const here of [boss, crew, { ...boss, held: turnedDown }]) {
      const sorted = sortedChanges(edited, inStep, none, { ...here, unreadable: passedOver });
      expect(keys(sorted.unread)).toEqual(passedOver);
      expect([...sorted.now, ...sorted.afterRequests, ...sorted.afterReceive, ...sorted.notTaken]).toEqual([]);
      expect(keys(changesToSend(edited, inStep, none, { ...here, unreadable: passedOver }))).toEqual(passedOver);
    }
    // Off the list, each goes as it would have, on the version it was made from.
    const sorted = sortedChanges(edited, inStep, none, boss);
    expect(keys(sorted.now)).toEqual([`shift:${shift.id}`]);
    expect(keys(sorted.afterReceive)).toEqual([`areaSheet:${area.id}`]);
    expect([...sorted.now, ...sorted.afterReceive].map((c) => c.base)).toEqual([inStep[`shift:${shift.id}`], inStep[`areaSheet:${area.id}`]]);
    expect(sorted.unread).toEqual([]);
  });

  it('counts what waits behind the request changes as waiting', () => {
    // A mechanic, Lee Park, completes a request sent on someone else's exam line: the completion, the date fixed it
    // backs on that line, and a request pointer on someone else's checklist.
    const exam = data.exams[0];
    const checklist = data.inspections.find((i) => i.employeeId !== exam.employeeId)!;
    const request = data.mrfs[0];
    const fix = { at: now, by: 'emp-lee', note: 'Guard bolted back on' };
    const done = changed({
      mrfs: data.mrfs.map((m) => (m.id === request.id ? { ...m, status: 'completed' as const, completedAt: now, completedBy: 'emp-lee', remarks: fix.note } : m)),
      exams: data.exams.map((x) => (x.id === exam.id ? { ...x, rows: x.rows.map((r, i) => (i === 0 ? { ...r, fixed: fix } : r)) } : x)),
      inspections: data.inspections.map((i) => (i.id === checklist.id ? { ...i, mrfId: request.id } : i)),
    });
    const lee: SendHere = { ...crew, me: 'emp-lee' };
    const sorted = sortedChanges(done, inStep, none, lee);
    // The request change goes first; the changes to other people's records that it backs wait behind it.
    expect(keys(sorted.now)).toEqual([`mrf:${request.id}`]);
    expect(keys(sorted.afterRequests)).toEqual([`inspection:${checklist.id}`, `exam:${exam.id}`]);
    expect([...sorted.afterReceive, ...sorted.notTaken, ...sorted.unread]).toEqual([]);
    // They wait, as everything a round sends does.
    expect(keys(changesToSend(done, inStep, none, lee))).toEqual([`mrf:${request.id}`, `inspection:${checklist.id}`, `exam:${exam.id}`]);
    // A change to the phone's own person's exam goes with the request changes, after them.
    const own = sortedChanges(done, inStep, none, { ...lee, me: exam.employeeId });
    expect(keys(own.now)).toEqual([`mrf:${request.id}`, `exam:${exam.id}`]);
    expect(keys(own.afterRequests)).toEqual([`inspection:${checklist.id}`]);
    // One the company turned down at that version is not taken, and does not wait.
    const fixed = done.exams.find((x) => x.id === exam.id)!;
    const holding = sortedChanges(done, inStep, none, { ...lee, held: { [`exam:${exam.id}`]: { rev: revOf(fixed) } } });
    expect(keys(holding.afterRequests)).toEqual([`inspection:${checklist.id}`]);
    expect(keys(holding.notTaken)).toEqual([`exam:${exam.id}`]);
  });

  it('keeps back what a request change waiting for its row would back', () => {
    /** A change to a record the company has, as sortedChanges hands it over. */
    const change = (kind: Change['kind'], record: { id: string; [field: string]: unknown }): Change => ({
      key: `${kind}:${record.id}`,
      kind,
      id: record.id,
      rev: revOf(record),
      base: 'was',
      record,
    });
    // Lee Park completed two requests, one sent on a line of Bo Lark's exam and one on Bo's checklist, and each wrote on
    // the record it was sent on: a date fixed, a request pointer. Another exam of Bo's changed too.
    const onExam = change('mrf', { id: 'mrf-1', examId: 'ex-1', status: 'completed' });
    const onChecklist = change('mrf', { id: 'mrf-2', inspectionId: 'in-1', status: 'completed' });
    const fix = change('exam', { id: 'ex-1', employeeId: 'emp-bo' });
    const pointer = change('inspection', { id: 'in-1', employeeId: 'emp-bo', mrfId: 'mrf-2' });
    const elsewhere = change('exam', { id: 'ex-2', employeeId: 'emp-bo' });
    const afterRequests = [pointer, fix, elsewhere];
    // A request whose row at the company this version could not read: what it backs waits for it.
    expect(behindUnread({ afterRequests, unread: [onExam] })).toEqual([fix]);
    expect(behindUnread({ afterRequests, unread: [onChecklist] })).toEqual([pointer]);
    expect(behindUnread({ afterRequests, unread: [onExam, onChecklist] })).toEqual([pointer, fix]);
    // Nothing waits once the request's row reads, behind a request taken off the phone, or behind a record of another kind.
    expect(behindUnread({ afterRequests, unread: [] })).toEqual([]);
    expect(behindUnread({ afterRequests, unread: [{ ...onExam, rev: DELETED, record: null }] })).toEqual([]);
    expect(behindUnread({ afterRequests, unread: [change('exam', { id: 'ex-3', employeeId: 'emp-bo' })] })).toEqual([]);
  });

  describe('a change behind a request change that has not gone', () => {
    /** A change as sortedChanges hands it over: `base` is the version the company last confirmed, null for a record new to it. */
    const change = (kind: Change['kind'], record: { id: string; [field: string]: unknown }, base: string | null = 'was'): Change => ({
      key: `${kind}:${record.id}`,
      kind,
      id: record.id,
      rev: revOf(record),
      ...(base ? { base } : null),
      record,
    });
    // Lee Park completed a request sent on line r1 of Bo Lark's exam: the completion wrote its date fixed on that line.
    const fixed = { at: now, by: 'emp-lee', note: 'Rail welded back on' };
    const done = { id: 'mrf-1', examId: 'ex-1', findingKey: 'row:r1', status: 'completed', completedAt: now, completedBy: 'emp-lee', remarks: fixed.note };
    const completion = change('mrf', done);
    const fix = change('exam', { id: 'ex-1', employeeId: 'emp-bo', rows: [{ id: 'r1', mrfId: 'mrf-1', fixed }, { id: 'r2' }], conditions: [] });
    // He also sent a new request on Bo's checklist, and one on line r2 of another exam of Bo's: each wrote its pointer there.
    const made = change('mrf', { id: 'mrf-2', inspectionId: 'in-1', status: 'open' }, null);
    const pointer = change('inspection', { id: 'in-1', employeeId: 'emp-bo', mrfId: 'mrf-2' });
    const madeOnLine = change('mrf', { id: 'mrf-3', examId: 'ex-2', findingKey: 'row:r2', status: 'open' }, null);
    const linePointer = change('exam', { id: 'ex-2', employeeId: 'emp-bo', rows: [{ id: 'r1' }, { id: 'r2', mrfId: 'mrf-3' }], conditions: [] });
    const afterRequests = [pointer, fix, linePointer];
    const sorted = (waiting: Change[], notTaken: Change[] = []) => ({ now: waiting, afterRequests, notTaken });
    const at = (c: Change) => `${c.key}@${c.rev}`;

    it('waits with it while it is held, stuck, not sent this pass or not taken, and is counted as waiting', () => {
      // Each request change still waits after the pass (it was held, or stuck, or not sent in it): what it backs waits with it.
      expect(behindRequests(sorted([completion]))).toEqual([fix]);
      expect(behindRequests(sorted([made]))).toEqual([pointer]);
      expect(behindRequests(sorted([madeOnLine]))).toEqual([linePointer]);
      // So does what a request change the company would not take backs (notTaken).
      expect(behindRequests(sorted([], [completion, made, madeOnLine]))).toEqual([pointer, fix, linePointer]);
      // Taken, it is no change any more, and nothing waits.
      expect(behindRequests(sorted([]))).toEqual([]);
      // One answered stale in this pass goes again after the read; what it backs goes now, its key stale if refused.
      expect(behindRequests(sorted([completion]), new Set([at(completion)]))).toEqual([]);
      // That is only the version answered stale: a newer one waits.
      expect(behindRequests(sorted([completion]), new Set([`${completion.key}@an-older-version`]))).toEqual([fix]);
      // Kept back, it still waits, as everything a round sends does: sortedChanges keeps it in afterRequests.
      expect(waitingOf({ now: [completion], afterReceive: [], afterRequests, unread: [] })).toContain(fix);
    });

    it('is found by the request’s examId and line or its inspectionId, and only for what the request backs', () => {
      // A request the company already has backs its pointer there already: a pointer to it does not wait.
      expect(behindRequests(sorted([change('mrf', { id: 'mrf-2', inspectionId: 'in-1', status: 'in_progress' })]))).toEqual([]);
      expect(behindRequests(sorted([change('mrf', { id: 'mrf-3', examId: 'ex-2', findingKey: 'row:r2', status: 'in_progress' })]))).toEqual([]);
      // A start of work on the request behind line r1 backs nothing: the date fixed there is the completion's.
      expect(behindRequests(sorted([change('mrf', { ...done, status: 'in_progress', completedAt: undefined, completedBy: undefined, remarks: undefined })]))).toEqual([]);
      // A completion whose date fixed is not the one on the line (the line was fixed first): nothing waits for it.
      for (const other of [{ remarks: 'Something else' }, { completedAt: now + 60_000 }, { completedBy: 'emp-ana' }]) {
        expect(behindRequests(sorted([change('mrf', { ...done, ...other })]))).toEqual([]);
      }
      // A completion on another line, another exam or another checklist: nothing.
      expect(behindRequests(sorted([change('mrf', { ...done, findingKey: 'row:r2' })]))).toEqual([]);
      expect(behindRequests(sorted([change('mrf', { ...done, examId: 'ex-9' })]))).toEqual([]);
      expect(behindRequests(sorted([change('mrf', { id: 'mrf-2', inspectionId: 'in-9', status: 'open' }, null)]))).toEqual([]);
      // A condition's line is found the same way.
      const onCondition = change('mrf', { ...done, id: 'mrf-4', findingKey: 'cond:berms' });
      const conditionFix = change('exam', { id: 'ex-1', employeeId: 'emp-bo', rows: [], conditions: [{ id: 'berms', mrfId: 'mrf-4', fixed }] });
      expect(behindRequests({ now: [onCondition], afterRequests: [conditionFix], notTaken: [] })).toEqual([conditionFix]);
    });

    it('lets go of nothing but the exams and checklists the request changes the company took name', () => {
      const answer = (took: Change[], unconfirmed: Change[] = []) => ({ took: took.map(({ key, rev }) => ({ key, rev })), unconfirmed: unconfirmed.map(({ key, rev }) => ({ key, rev })) });
      const sent = [completion, made, fix];
      expect(namedByTaken(answer([completion, made, fix]), sent).sort()).toEqual(['exam:ex-1', 'inspection:in-1']);
      expect(namedByTaken(answer([completion]), sent)).toEqual(['exam:ex-1']);
      // Set aside by the company, read by the four kinds: no proof it holds the request, so it names none.
      expect(namedByTaken(answer([completion], [completion]), sent)).toEqual([]);
      // Not taken, or another version than the one sent: none.
      expect(namedByTaken(answer([]), sent)).toEqual([]);
      expect(namedByTaken({ took: [{ key: completion.key, rev: 'another-version' }], unconfirmed: [] }, sent)).toEqual([]);
    });
  });

  it('holds a change the server would not take at that version, and sends the record again once it changes', () => {
    const shift = data.shifts[0];
    const corrected = changed({ shifts: data.shifts.map((s, i) => (i === 0 ? { ...s, clockOut: { at: now } } : s)) });
    const first = sortedChanges(corrected, inStep, none, boss).now.find((c) => c.kind === 'shift')!;
    const held = { [first.key]: { rev: first.rev, reason: 'supervisor_only' as const } };
    const holding = sortedChanges(corrected, inStep, none, { ...boss, held });
    expect(keys(holding.notTaken)).toEqual([`shift:${shift.id}`]);
    expect(holding.now.some((c) => c.kind === 'shift')).toBe(false);
    const again = changed({ shifts: data.shifts.map((s, i) => (i === 0 ? { ...s, clockOut: { at: now + 60_000 } } : s)) });
    expect(keys(sortedChanges(again, inStep, none, { ...boss, held }).now)).toEqual([`shift:${shift.id}`]);
  });

  it('sends a supervisor’s new unit and sheet ahead of the records that name them, and the rest of the four kinds after the receive', () => {
    const added = changed({
      equipment: [...data.equipment, { ...unit, id: 'eq_new', unit: 'T-99' }],
      areaSheets: [...data.areaSheets.map((s, i) => (i === 0 ? { ...s, active: !s.active } : s)), { ...area, id: 'new-sheet', title: 'New sheet' }],
      settings: { ...settings, workweekStartsOn: 3 },
      inspections: [...data.inspections.slice(1), { ...data.inspections[0], id: 'insp_new', equipmentId: 'eq_new' }],
    });
    const sorted = sortedChanges(added, inStep, none, boss);
    expect(keys(sorted.now)).toEqual(['equipment:eq_new', 'areaSheet:new-sheet', 'inspection:insp_new', `inspection:${data.inspections[0].id}`]);
    expect(keys(sorted.afterReceive)).toEqual(['settings:company', `areaSheet:${area.id}`]);
    expect(sorted.notTaken).toEqual([]);
  });

  it('counts what waits in one sum, in the order a round sends it, and leaves out what the company did not take', () => {
    const change = (kind: Change['kind'], id: string): Change => ({ key: `${kind}:${id}`, kind, id, rev: `rev-${id}`, record: { id } });
    const sorted: SortedChanges = {
      now: [change('shift', 'sh-now')],
      afterReceive: [change('areaSheet', 'sheet-after-read')],
      afterRequests: [change('exam', 'ex-behind')],
      unread: [change('inspection', 'in-unread')],
      notTaken: [change('leave', 'lv-turned-down')],
    };
    expect(keys(waitingOf(sorted))).toEqual(['shift:sh-now', 'areaSheet:sheet-after-read', 'exam:ex-behind', 'inspection:in-unread']);
    // What changesToSend hands over is that sum.
    const done = changed({ shifts: data.shifts.map((s, i) => (i === 0 ? { ...s, clockOut: { at: now } } : s)) });
    const here = { ...boss, unreadable: [`areaSheet:${area.id}`] };
    expect(changesToSend(done, inStep, none, here)).toEqual(waitingOf(sortedChanges(done, inStep, none, here)));
  });

  it('sends changes to records the company has in the order of the list of kinds, requests first', () => {
    expect(CHANGES_IN_ORDER).toEqual(['mrf', 'shift', 'denied', 'leave', 'inspection', 'opLog', 'exam']);
    // Every kind but the four, once each, with the requests first.
    const seven = SYNC_KINDS.filter((kind) => !(REFERENCE_KINDS as readonly string[]).includes(kind));
    expect([...CHANGES_IN_ORDER].sort()).toEqual([...seven].sort());
    expect(new Set(CHANGES_IN_ORDER).size).toBe(CHANGES_IN_ORDER.length);
    expect(CHANGES_IN_ORDER[0]).toBe('mrf');
    // The rest in the order of the list of kinds.
    expect(CHANGES_IN_ORDER.slice(1)).toEqual(seven.filter((kind) => kind !== 'mrf'));
  });

  it('sends as before on a phone never connected', () => {
    const before = changesToSend(data, {}, none);
    expect(changesToSend(data, {}, none, { ...boss, connected: false })).toEqual(before);
    expect(sortedChanges(data, {}, none).now).toEqual(before);
  });
});

describe('what the records row says about the company’s records', () => {
  const at = (ms: number) => String(ms);
  /** A phone that reads every kind (`reads` 2), has read them all to the end once (at 4), and last caught up at 5. */
  const base: ReceiveView = {
    connected: true,
    online: true,
    role: 'employee',
    reads: 2,
    caughtUpAt: 5,
    wholeAt: 4,
    closed: false,
    unreadable: 0,
    notTaken: 0,
    company: 'Test Pit A',
    email: 'lee@example.test',
  };
  /** The same phone while it reads only the settings, roster, fleet and area sheets (`reads` 1): nothing else has come. */
  const four: ReceiveView = { ...base, reads: 1, wholeAt: null };
  /** The clock as the records row reads it: the same day as every catch-up here, so the time alone is said. */
  const today = 10;

  it('says nothing on a phone never connected', () => {
    expect(receiveWords({ ...base, connected: false }, at)).toBeNull();
    expect(receiveWords({ ...four, connected: false }, at)).toBeNull();
  });

  it('says the sign-in is not on the roster, first of all', () => {
    for (const v of [base, four, { ...base, wholeAt: null }]) {
      expect(receiveWords({ ...v, role: 'none', closed: true, caughtUpAt: null }, at)).toEqual({
        line: 'This phone’s company sign-in, lee@example.test, is not on Test Pit A’s roster any more, so nothing done here reaches the company. Records stay on this phone. See your supervisor.',
        warn: true,
      });
    }
  });

  it('says MineMuster stopped for the company', () => {
    for (const v of [base, four, { ...base, wholeAt: null }]) {
      expect(receiveWords({ ...v, closed: true, caughtUpAt: null }, at)).toEqual({ line: 'MineMuster has stopped for Test Pit A. A supervisor can start it again on the dashboard’s Billing page.', warn: true });
    }
  });

  it('says how many records could not be read', () => {
    expect(receiveWords({ ...base, unreadable: 2 }, at)).toEqual({ line: '2 records from the company could not be read on this phone. Update the app; if that does not fix it, tell the office.', warn: true });
    expect(receiveWords({ ...base, unreadable: 1 }, at)?.line).toMatch(/^1 record from the company could not be read/);
    // Ahead of the words for records still on their way.
    expect(receiveWords({ ...four, unreadable: 1, caughtUpAt: null }, at)?.line).toMatch(/^1 record from the company could not be read/);
    expect(receiveWords({ ...base, unreadable: 1, wholeAt: null }, at)?.line).toMatch(/^1 record from the company could not be read/);
  });

  it('says once, in this line’s words, what to do when records wait for ones from the company that could not be read', () => {
    const status: SyncStatus = { online: true, server: true, waiting: 2, unread: 2, sending: false, lastSentAt: 1, failed: false, trouble: null, problem: null, stuck: 0, notTaken: 0 };
    // The records row as More and Company account show it: what goes to the company, then what comes from it.
    const records = syncWords(status, at);
    const row = `${records.sub}\n${receiveWords({ ...base, unreadable: 1 }, at)!.line}`;
    expect(records).toMatchObject({ title: '2 records waiting', warn: true });
    expect(row).toBe('They stay saved on this phone until the server has them.\n1 record from the company could not be read on this phone. Update the app; if that does not fix it, tell the office.');
    expect(row.match(/Update the app/g)).toHaveLength(1);
  });

  it('while only the four kinds are read, says what it said before every kind came', () => {
    // On their way, or waiting for signal.
    expect(receiveWords({ ...four, caughtUpAt: null }, at)).toEqual({ line: 'Getting your company’s roster, fleet and area sheets.', warn: false });
    expect(receiveWords({ ...four, caughtUpAt: null, online: false }, at)).toEqual({ line: 'No signal. They come when this phone is back in range.', warn: false });
    // Once they came: what the company did not take, else when they last came.
    expect(receiveWords({ ...four, notTaken: 3 }, at)).toEqual({ line: '3 not taken by the company from this phone’s sign-in.', warn: true });
    expect(receiveWords(four, at, today)).toEqual({ line: 'The company’s roster, fleet and sheets last came at 5.', warn: false });
  });

  it('while every kind is read, says the company’s records are on their way until they have all come once', () => {
    // The four kinds came at 5 and opened the account; every kind has not been read to the end yet.
    expect(receiveWords({ ...base, wholeAt: null }, at)).toEqual({ line: 'Getting your company’s records.', warn: false });
    expect(receiveWords({ ...base, wholeAt: null, online: false }, at)).toEqual({ line: 'No signal. They come when this phone is back in range.', warn: false });
    // Ahead of what the company did not take, as before.
    expect(receiveWords({ ...base, wholeAt: null, notTaken: 3 }, at)).toEqual({ line: 'Getting your company’s records.', warn: false });
  });

  it('says what the company did not take, apart from what waits', () => {
    expect(receiveWords({ ...base, notTaken: 3 }, at)).toEqual({ line: '3 not taken by the company from this phone’s sign-in.', warn: true });
  });

  it('says when the company’s records last came: the last catch-up, not the first whole read', () => {
    expect(receiveWords(base, at, today)).toEqual({ line: 'The company’s records last came at 5.', warn: false });
    expect(receiveWords({ ...base, caughtUpAt: 9, wholeAt: 2 }, at, today)).toEqual({ line: 'The company’s records last came at 9.', warn: false });
  });

  it('gives the day too when the company’s records last came before today, in the app’s own words for a day and a time', () => {
    /** Friday, November 27, at 2:14 PM. */
    const NOV_27 = new Date(2026, 10, 27, 14, 14).getTime();
    // Read the same day: the time alone, as before.
    const sameEvening = new Date(2026, 10, 27, 17, 45).getTime();
    expect(receiveWords({ ...base, caughtUpAt: NOV_27 }, fmtTime, sameEvening)).toEqual({ line: 'The company’s records last came at 2:14 PM.', warn: false });
    expect(receiveWords({ ...four, caughtUpAt: NOV_27 }, fmtTime, sameEvening)).toEqual({ line: 'The company’s roster, fleet and sheets last came at 2:14 PM.', warn: false });
    // Read on a later day: the day too.
    const monday = new Date(2026, 10, 30, 9, 0).getTime();
    expect(receiveWords({ ...base, caughtUpAt: NOV_27 }, fmtTime, monday)).toEqual({ line: 'The company’s records last came on Fri, Nov 27 at 2:14 PM.', warn: false });
    expect(receiveWords({ ...four, caughtUpAt: NOV_27 }, fmtTime, monday)).toEqual({ line: 'The company’s roster, fleet and sheets last came on Fri, Nov 27 at 2:14 PM.', warn: false });
    // Two minutes before midnight, read five minutes after it: that was yesterday.
    const lateSunday = new Date(2026, 10, 29, 23, 58).getTime();
    expect(receiveWords({ ...base, caughtUpAt: lateSunday }, fmtTime, new Date(2026, 10, 30, 0, 3).getTime())?.line).toBe('The company’s records last came on Sun, Nov 29 at 11:58 PM.');
    // The day as the app writes a date, and the time as the time it is given.
    expect(receiveWords({ ...base, caughtUpAt: NOV_27 }, at, monday)?.line).toBe(`The company’s records last came on ${fmtDate(NOV_27)} at ${NOV_27}.`);
    // More and Company account give no clock: the phone's own is read.
    const clock = jest.spyOn(Date, 'now').mockReturnValue(monday);
    try {
      expect(receiveWords({ ...base, caughtUpAt: NOV_27 }, fmtTime)?.line).toBe('The company’s records last came on Fri, Nov 27 at 2:14 PM.');
      expect(receiveWords({ ...base, caughtUpAt: monday - 60_000 }, fmtTime)?.line).toBe('The company’s records last came at 8:59 AM.');
    } finally {
      clock.mockRestore();
    }
  });

  it('says what the records row says, in each state', () => {
    const status: SyncStatus = { online: true, server: true, waiting: 0, sending: false, lastSentAt: 1, failed: false, trouble: null, problem: null, stuck: 0, notTaken: 0 };
    const checking: SyncStatus = { ...status, checking: true };
    const checkingWords = { title: 'Checking what is sent', sub: 'Everything is saved on this phone.', done: false, warn: false };
    // Once after the app starts, while the phone works out what it has sent: with signal or not, whatever the last count.
    for (const s of [checking, { ...checking, online: false }, { ...checking, waiting: 3 }, { ...checking, waiting: 3, failed: true }]) {
      expect(syncWords(s, at)).toEqual(checkingWords);
    }
    // Signed out, stopped for the company and off the roster still come first; with no server nothing is checked.
    expect(syncWords({ ...checking, trouble: 'signed_out' }, at)).toMatchObject({ title: 'Signed out of the company server', warn: true });
    expect(syncWords({ ...checking, trouble: 'closed' }, at).sub).toMatch(/^MineMuster has stopped for this company/);
    expect(syncWords({ ...checking, trouble: 'not_member' }, at).sub).toMatch(/^This account is not on the company’s roster/);
    expect(syncWords({ ...checking, server: false }, at).title).toBe('Saved on this phone');
    // Once it has checked, as before.
    expect(syncWords({ ...status, checking: false }, at)).toEqual({ title: 'Everything is sent', sub: 'Last sent at 1.', done: true, warn: false });
    expect(syncWords({ ...status, checking: false, waiting: 2 }, at).title).toBe('2 records waiting');

    // The company's records: on their way, waiting for signal, and when they last came.
    expect(receiveWords({ ...base, wholeAt: null }, at)).toEqual({ line: 'Getting your company’s records.', warn: false });
    expect(receiveWords({ ...base, wholeAt: null, online: false }, at)).toEqual({ line: 'No signal. They come when this phone is back in range.', warn: false });
    expect(receiveWords({ ...base, caughtUpAt: 7 }, at, today)).toEqual({ line: 'The company’s records last came at 7.', warn: false });
  });
});

describe('working out every record’s version', () => {
  it('does it a chunk at a time, giving a turn between chunks, and keeps each version with its record', async () => {
    /** What was read, record by record, and each turn given. */
    const log: string[] = [];
    const record = (id: string) => ({
      id,
      get read() {
        if (log[log.length - 1] !== id) log.push(id);
        return true;
      },
    });
    const lists = [[record('a'), record('b'), record('c')], [], [record('d'), record('e')]];
    await warmRevs(lists, async () => void log.push('turn'), 2);
    expect(log).toEqual(['a', 'b', 'turn', 'c', 'd', 'turn', 'e']);
    // Kept: working any of them out again reads nothing.
    log.length = 0;
    for (const list of lists) for (const r of list) revOf(r);
    expect(log).toEqual([]);

    // Fifty at a time unless told otherwise, with no turn before the first chunk or after the last.
    let turns = 0;
    await warmRevs([Array.from({ length: 120 }, (_, i) => ({ id: `r${i}` }))], async () => void (turns += 1));
    expect(turns).toBe(2);
    await warmRevs([], async () => void (turns += 1));
    expect(turns).toBe(2);
  });
});
