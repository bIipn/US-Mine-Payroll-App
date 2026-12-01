import { addNetworkStateListener, getNetworkStateAsync, type NetworkState } from 'expo-network';
import { AppState, Platform } from 'react-native';
import { create } from 'zustand';

import { CAN_SEND } from '../config';
import { phonesPerson } from '../domain/access';
import { checkCompany } from '../domain/company';
import { RECEIVE_READS } from '../domain/receive';
import {
  behindRequests,
  behindUnread,
  callWithin,
  missingRead,
  namedByTaken,
  REFERENCE_KINDS,
  retryDelay,
  SEND_TIMEOUT_MS,
  sendWaiting,
  sharedSettings,
  sortedChanges,
  SYNC_KINDS,
  timedOut,
  troubleOf,
  waitingOf,
  waitingToRead,
  warmRevs,
  type Change,
  type SendResult,
  type SendTrouble,
  type SortedChanges,
  type SyncStatus,
  type SyncTransport,
} from '../domain/sync';
import { SAMPLE_CREW_IDS } from '../store/seed';
import { useStore, type ReceiveContext, type Store } from '../store/useStore';
import { receiver } from './receiver';
import { syncReminders } from './reminders';

/**
 * Keeps the company's server up to date from this phone.
 *
 * Every punch, checklist, exam and request is saved on the phone the moment it
 * is signed, signal or not. This watches for signal and, when the phone is
 * connected to its company, sends what the server does not have yet: when
 * signal comes back, when the app is opened, and a few seconds after anything
 * is signed. A round that does not get through is tried again, waiting longer
 * each time.
 *
 * A preview build sends nothing at all, and nor does one that holds the
 * made-up sample crew (`CAN_SEND`): their history has touched the fleet, the
 * sheets and other people's records, so none of it can be told apart from the
 * company's own.
 *
 * Once after the app starts, before anything counts what waits, the version of
 * every record is worked out a chunk at a time, the screen getting a turn
 * between chunks; meanwhile the records row says the phone is checking.
 *
 * A round, one at a time and never in the background:
 *  1. Send what was made here: new records first (a unit or a sheet this phone
 *     added, then shifts, turned-down punches, leave, checklists, end of use,
 *     exams and requests), then changes to records the company has, requests
 *     first, then what was taken off. A punch never waits behind a read. Once
 *     those are answered, the changes to other people's exams and checklists
 *     that a request backs (a date fixed, a request pointer) go behind them,
 *     but for one whose request change has not gone, which waits with it.
 *  2. Ask who this phone's company sign-in is to the company: its own row of
 *     the roster. Not on it ends the round.
 *  3. Read the company's records after the phone's cursor, page by page, to an
 *     empty page or a minute. A fresh sign-in reads the settings, roster, fleet
 *     and area sheets first, which open the person's account, and then every
 *     kind from the start in the same round. Every kind is read within the keep
 *     window of the sign-in's role until the phone has read them all to the end
 *     once, and with no window after that; each time it reads to the end, the
 *     phone lets go of the other people's records it does not keep. A server
 *     without the read of every kind is read for the four kinds, and asked for
 *     every kind again 30 minutes later.
 *  4. Send what still waits of step 1, then the phone's changes of those four
 *     kinds, made from the versions just read, then again what waits behind
 *     the request changes. One the server holds a newer version of sends steps
 *     3 and 4 again, at most twice; so does a change behind a request change
 *     that came back stale, which the server turned down for want of it.
 * Each answer is read by the kinds the phone receives: every kind once it
 * reads them all, else the four, when a refusal of the seven counts as sent, as
 * it always has, and its key is noted as no proof. A change whose row of the
 * company's this version could not read waits, counted as waiting, until the
 * row reads; so does a change behind a request change that waits so. A
 * transport that cannot read (a test's, an older one) only sends.
 */

export type { SyncStatus };

export const useSyncStatus = create<SyncStatus>(() => ({
  online: true,
  server: false,
  waiting: 0,
  sending: false,
  lastSentAt: null,
  failed: false,
  trouble: null,
  problem: null,
  stuck: 0,
  unread: 0,
  notTaken: 0,
}));

/** Where records go: none until the phone is connected to its company (`watchConnection` in `connection.ts`), and they stay on the phone. */
let transport: SyncTransport | null = null;
/**
 * Why a phone that is connected to its company is not sending now: its account
 * is signed out or not on the company's roster, or the account is still being
 * checked against the roster.
 */
let held: SendTrouble | 'checking' | null = null;
/** Stops the call under way when the transport changes. */
let inFlight: AbortController | null = null;
/** Changes the server would not take, at the version it turned down: not sent again until they change. */
const stuck = new Map<string, string>();

/**
 * Send to this transport from now on, or to none. `why` says why a phone that
 * is connected is not sending (its account is signed out, say), so the records
 * row can tell the person what to do. A round still on its way to the old
 * transport stops at once: the call under way is aborted, nothing more goes,
 * and no answer from it is noted.
 */
export function setSyncTransport(next: SyncTransport | null, why: SendTrouble | 'checking' | null = null): void {
  const allowed = CAN_SEND ? next : null;
  if (allowed !== transport) {
    inFlight?.abort();
    inFlight = null;
    stuck.clear();
  }
  transport = allowed;
  held = CAN_SEND && !allowed ? why : null;
  const connected = !!transport || !!held;
  useSyncStatus.setState({
    server: connected,
    trouble: held === 'checking' ? null : held,
    problem: null,
    failed: false,
    sending: false,
    ...(connected ? waitingCounts() : { waiting: 0, stuck: 0, unread: 0 }),
  });
  if (transport) void syncNow();
}

/**
 * Connected, unless the phone says it is not. Only the connection counts: on
 * Android "internet reachable" reads false for a moment after every change of
 * network, and a send that cannot get through is simply tried again.
 */
const isOnline = (state: NetworkState) => state.isConnected !== false;

/** What the phone has to send, sorted for a phone connected to its company (`sortedChanges`). */
const sortedNow = (): SortedChanges => {
  const state = useStore.getState();
  const r = state.receiving;
  // A phone connected to its company sorts what it sends the same way whether or not it can reach the server now.
  const here = state.connectedCompany
    ? { connected: true, role: r?.role ?? null, caughtUp: r?.caughtUpAt != null, unreadable: r?.unreadable ?? [], held: r?.held ?? {}, me: phonesPerson(state.employees, r, state.session) }
    : undefined;
  return sortedChanges(state, state.synced, SAMPLE_CREW_IDS, here);
};
/** Everything that waits: what a round sends, and what waits behind a row of the company's this version could not read (waitingOf). */
const waitingNow = (): Change[] => waitingOf(sortedNow());
/**
 * Once per start of the app, before anything counts what waits (a round, setSyncTransport, or a record
 * changing): the version of every record the phone sends, worked out a chunk at a time with the screen given
 * a turn between chunks (warmRevs). revOf keeps each one with its record, so the counts after it are quick;
 * what it keeps is empty after every start. A round waits for it.
 */
let warming: Promise<void> | null = null;
/** Every record's version has been worked out once since the app started. */
let warm = false;
/** Gives the screen a turn between chunks of working out versions. */
const giveATurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
function warmedUp(): Promise<void> {
  if (!warming) {
    const s = useStore.getState();
    const sent = [s.employees, s.equipment, s.areaSheets, s.shifts, s.denied, s.leave, s.inspections, s.opLogs, s.exams, s.mrfs, [sharedSettings(s.settings)]];
    // Whether each record names one of the made-up sample crew, which is never sent, is worked out with its version.
    warming = warmRevs(sent, giveATurn, undefined, SAMPLE_CREW_IDS)
      .catch(() => undefined)
      .then(() => {
        warm = true;
        // The first count. A round waits for this, so nothing has been sent meanwhile.
        useSyncStatus.setState(transport || held ? waitingCounts() : { checking: false });
      });
  }
  return warming;
}

/**
 * What waits, and how much of it the server will not take as it is: only changes stuck at their present
 * version, never one changed since the server turned it down, which a round sends again. Of the rest, how
 * much waits for what the phone could not read from the company (waitingToRead), which no round sends until
 * the app can read it. Until every record's version has been worked out once since the app started, the
 * counts the status last had, said as being checked.
 */
const waitingCounts = (): Pick<SyncStatus, 'waiting' | 'stuck' | 'unread' | 'checking'> => {
  if (!warm) {
    void warmedUp();
    const last = useSyncStatus.getState();
    return { waiting: last.waiting, stuck: last.stuck, unread: last.unread, checking: true };
  }
  const sorted = sortedNow();
  const waiting = waitingOf(sorted);
  const isStuck = (c: Change) => stuck.get(c.key) === c.rev;
  return { waiting: waiting.length, stuck: waiting.filter(isStuck).length, unread: waitingToRead(sorted).filter((c) => !isStuck(c)).length, checking: false };
};
/** What the company would not take from this sign-in: held at the version refused, or passed over for its role. */
export const notTakenChanges = (): Change[] => sortedNow().notTaken;
/** What waits that the server will not take as it is: stuck at the version it turned down. */
export const stuckChanges = (): Change[] => waitingNow().filter((c) => stuck.get(c.key) === c.rev);
/** Everything a round would send now: what signing out of the phone waits for. */
export const waitingChanges = (): Change[] => waitingNow();
const notTakenNow = (): number => notTakenChanges().length;

/** How long a round reads the company's records before it lets the next round carry on. */
export const RECEIVE_BUDGET_MS = 60_000;
/** A page answered quicker than this doubles the next page's size, up to 500 rows. */
const QUICK_PAGE_MS = 5_000;
/** Every five minutes while the app is open and in front, a round reads what the company changed. */
export const RECEIVE_EVERY_MS = 5 * 60_000;

let running: Promise<void> | null = null;
let again = false;
let failures = 0;
let retry: ReturnType<typeof setTimeout> | null = null;
let stopped = true;

/** Send what is waiting now. A call while a round is running starts one more round after it. */
export function syncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = round()
    .catch(() => undefined)
    .finally(() => {
      running = null;
      if (again && !stopped) {
        again = false;
        void syncNow();
      }
    });
  return running;
}

/** Wait for the round under way, if any, to end. */
export function syncSettled(): Promise<void> {
  return running ?? Promise.resolve();
}

async function round(): Promise<void> {
  // Nothing counts what waits before every record's version has been worked out once since the app started.
  if (!warm && (transport || held)) await warmedUp();
  const target = transport;
  if (!target || stopped) return;
  if (retry) {
    clearTimeout(retry);
    retry = null;
  }
  const store = useStore.getState;
  const company = store().syncedWith;
  const account = store().connectedCompany?.userId ?? null;
  const receives = !!(target.pull && target.standing && store().connectedCompany);
  if (receives) store().ensureReceiving();
  useSyncStatus.setState({ ...waitingCounts(), notTaken: notTakenNow() });
  if (!useSyncStatus.getState().online) return;
  /** Of these, what the server has not turned down at the version they are now. */
  const ready = (changes: readonly Change[]) => changes.filter((c) => stuck.get(c.key) !== c.rev);
  /**
   * What goes behind the request changes now: all of it but what waits for a request whose row this version could not
   * read, and what waits with a request change that has not gone (held, stuck or not sent in this pass, or not taken).
   * `staleNow`: the request changes answered stale in this pass, by key and version, which go again after the read.
   */
  const goesBehind = (sorted: SortedChanges, staleNow?: ReadonlySet<string>) => {
    const waits = new Set([...behindUnread(sorted), ...behindRequests(sorted, staleNow)]);
    return ready(sorted.afterRequests.filter((c) => !waits.has(c)));
  };
  const sorted = sortedNow();
  const first = ready(sorted.now);
  if (!receives && !first.length && !goesBehind(sorted).length) return;
  const abort = typeof AbortController === 'function' ? new AbortController() : null;
  inFlight = abort;
  // Only while the phone still sends to the same company through the same link: after a
  // disconnect, or a move to another company, nothing more goes and no late answer is noted.
  const current = () => transport === target && !stopped && store().syncedWith === company;
  useSyncStatus.setState({ sending: true });
  let failed = false;
  let trouble: SendTrouble | null = null;
  let problem: string | null = null;
  let sent = 0;
  const fail = (error: unknown) => {
    failed = true;
    trouble = troubleOf(error);
    problem = error instanceof Error && trouble !== 'unreachable' ? error.message : null;
  };
  /** The kinds the phone receives, which each answer is read by: every kind once its read is every kind's, else the four. */
  const received = () => ((store().receiving?.reads ?? 0) >= RECEIVE_READS ? SYNC_KINDS : REFERENCE_KINDS);
  /**
   * A request change of this round came back stale, or, read by the four kinds (`reads` 1), was set aside by the server,
   * which that read counts as sent but unconfirmed: what waits behind the requests then goes with its keys stale if refused.
   */
  let requestStale = false;
  /** Sends these, noting what became of each. `staleAt`: those answered stale, by key and version. */
  const send = async (changes: readonly Change[], staleIfRefused?: ReadonlySet<string>): Promise<SendResult & { stale: boolean; staleAt: ReadonlySet<string> }> => {
    if (company) store().markSending(changes, company);
    let stale = false;
    const staleAt = new Set<string>();
    const result = await sendWaiting(
      changes,
      target,
      (answer) => {
        if (!receives) {
          // A transport that cannot read: every answer counts as sent, as it always has.
          const all = [...answer.took, ...answer.stale, ...answer.floored, ...answer.held].map(({ key, rev }) => ({ key, rev }));
          store().markSynced(all, company, changes);
          return;
        }
        store().markSynced(answer.took, company, changes);
        if (company) {
          store().holdRefused(answer.held, company);
          store().keepFloor(answer.floored, company);
          // Read by the four kinds' read, a refusal of the seven counts as sent, but its key is no proof the company holds that version.
          store().markUnconfirmed(answer.unconfirmed, company);
          // A request change taken lets go of a change to the exam or checklist it names that the company turned down as
          // another person's: the request may back it now, and it goes behind the requests in this pass.
          store().releaseNotYours(namedByTaken(answer, changes), company);
        }
        if (answer.stale.length) stale = true;
        for (const { key, rev } of answer.stale) staleAt.add(`${key}@${rev}`);
        // At `reads` 1 a request change the server set aside comes back unconfirmed, not stale: what it backs goes as after a stale one.
        if ([...answer.stale, ...answer.unconfirmed].some((c) => c.key.startsWith('mrf:'))) requestStale = true;
      },
      { still: current, signal: abort?.signal, received: received(), staleIfRefused },
    );
    for (const change of result.stuck) stuck.set(change.key, change.rev);
    sent += result.sent;
    return { ...result, stale, staleAt };
  };
  /**
   * One pass of sending: these, then, once their answers are in, the changes to other people's exams and checklists
   * that a request backs (afterRequests), worked out again from the store as it is then. When a request change of the
   * round came back stale, those go with their keys stale if refused: turned down because the request is not on the
   * server yet, they are read and sent again, at most twice in a round, rather than held. One whose request waits for
   * a row this version could not read stays on the phone until that request has gone (behindUnread); so does one
   * whose request change has not gone, held, stuck or not sent in this pass (behindRequests).
   */
  const sendPass = async (changes: readonly Change[]): Promise<SendResult & { stale: boolean }> => {
    const before = changes.length
      ? await send(changes)
      : { sent: 0, failed: false, trouble: null, problem: null, stuck: [], stopped: false, stale: false, staleAt: new Set<string>() };
    if (before.stopped || before.failed || !current()) return before;
    const behind = goesBehind(sortedNow(), before.staleAt);
    if (!behind.length) return before;
    const after = await send(behind, requestStale ? new Set(behind.map((c) => c.key)) : undefined);
    return { ...after, sent: before.sent + after.sent, stuck: [...before.stuck, ...after.stuck], stale: before.stale || after.stale };
  };
  const context = (): ReceiveContext | null => {
    const r = store().receiving;
    return r && company && account ? { company, account, epoch: r.epoch } : null;
  };
  try {
    // 1. What was made here, then what waits behind its request changes.
    let notMember = false;
    const made = await sendPass(first);
    if (made.stopped || !current()) return;
    if (made.failed) {
      if (made.trouble !== 'not_member' || !receives) {
        failed = true;
        ({ trouble, problem } = made);
        return;
      }
      // Read the standing all the same, so the phone knows for certain.
      notMember = true;
    }
    if (!receives) return;

    // 2. Who this phone's sign-in is to the company.
    const standing = await callWithin((signal) => target.standing!(signal), SEND_TIMEOUT_MS, abort?.signal);
    if (!current()) return;
    const ctx = context();
    if (!ctx) return;
    store().applyStanding(ctx, standing);
    if (!standing) {
      failed = true;
      trouble = 'not_member';
      problem = 'This phone’s company sign-in is not on the company’s roster any more.';
      return;
    }
    if (notMember) {
      // On the roster after all: the send is tried again in the next round.
      failed = true;
      trouble = 'unreachable';
    }

    // 3 and 4, again at most twice when the server holds newer versions than the phone sent from.
    for (let pass = 0; pass < 3; pass += 1) {
      const caughtUp = await receive(target, company!, account!, current, abort?.signal);
      if (!caughtUp || !current()) return;
      // What still waits of step 1, then the rest of the four kinds, made from the versions just read.
      const left = sortedNow();
      const result = await sendPass(ready([...left.now, ...left.afterReceive]));
      if (result.stopped || !current()) return;
      if (result.failed) {
        failed = true;
        ({ trouble, problem } = result);
        return;
      }
      if (!result.stale) return;
    }
  } catch (error) {
    if (!current()) return;
    fail(error);
  } finally {
    if (inFlight === abort) inFlight = null;
    if (current()) {
      // Signed out, off the roster, or MineMuster stopped for the company: trying again changes
      // nothing until someone puts it right, and the phone tries again by itself once they have
      // (signed in, the app opened again, the five-minute read, or the button).
      const waits = failed && trouble !== 'signed_out' && trouble !== 'not_member' && trouble !== 'closed';
      if (failed) failures += 1;
      else failures = 0;
      if (waits) {
        // The wait before the next try holds even if more was signed meanwhile.
        again = false;
        retry = setTimeout(() => void syncNow(), retryDelay(failures));
      }
      useSyncStatus.setState({
        sending: false,
        failed,
        trouble: failed ? trouble : null,
        problem: failed ? problem : null,
        ...waitingCounts(),
        notTaken: notTakenNow(),
        ...(sent ? { lastSentAt: Date.now() } : null),
      });
    }
  }
}

/** How long after the server said it has no read of every kind (its migration not live yet) that read is asked for again. */
const READ_ALL_AGAIN_MS = 30 * 60_000;
/**
 * When the read of every kind may be asked for again, on the steady clock (performance.now), which never jumps: a
 * phone's clock set back, by hand or by the network, does not hold it off for longer. In memory only: a new start
 * of the app asks at once.
 */
let readAllFrom = 0;

/**
 * Step 3 of a round: the company's records after the phone's cursor, a page at
 * a time, each merged in one write as it comes. True once a page comes back
 * empty. The read is the four kinds' or every kind's, as `receiving.reads`
 * says; every kind's is within the keep window of the sign-in's role until the
 * epoch's first whole read (`wholeAt`), and has none after it, so a record the
 * phone holds open comes closed however long the phone was away. After every
 * empty page of every kind's read the phone trims what it keeps, once the
 * versions of the seven kinds are worked out a chunk at a time and only while
 * the read is still the one that ended, and a page
 * that changed the open shift of the phone's own people hands the reminders
 * over again. A page that had no answer in time halves the next page, so a big
 * record on one bar ends as a page of one; a quick page doubles it. A round
 * that spends its minute while pages still come leaves the rest to a round two
 * seconds later.
 */
async function receive(target: SyncTransport, company: string, account: string, current: () => boolean, signal?: AbortSignal): Promise<boolean> {
  // The merge comes with the server code (receiver.ts): a build without it has no transport that reads.
  if (!receiver) return false;
  const { mergePage, trimReceived, keepFrom, KEEP_BYTES } = receiver;
  // A browser keeps about 5 MB for a site.
  const budgetBytes = Platform.OS === 'web' ? KEEP_BYTES.web : KEEP_BYTES.phone;
  const mayReadAll = () => performance.now() >= readAllFrom;
  const store = useStore.getState;
  const started = Date.now();
  // The four kinds read to the end before: every kind now, from the start, unless the server was found without that read.
  const before = store().receiving;
  if (before && before.reads === 1 && before.caughtUpAt != null && mayReadAll()) store().readsChanged({ company, account, epoch: before.epoch }, RECEIVE_READS);
  while (Date.now() - started < RECEIVE_BUDGET_MS) {
    const r = store().receiving;
    if (!r) return false;
    const ctx = { company, account, epoch: r.epoch };
    const which = r.reads >= RECEIVE_READS ? 'all' : 'reference';
    // The window bounds the epoch's first whole read; after it every change after the cursor comes, whatever its age.
    const since = which === 'all' && r.wholeAt == null ? keepFrom(Date.now(), r.role) : null;
    const asked = Date.now();
    let rows;
    try {
      rows = await callWithin((s) => target.pull!(r.cursor, r.pageSize, since, which, s), SEND_TIMEOUT_MS, signal);
    } catch (error) {
      if (which === 'all' && missingRead(error) && current()) {
        // The server has no read of every kind yet: the four kinds, as before, and every kind again in 30 minutes.
        readAllFrom = performance.now() + READ_ALL_AGAIN_MS;
        if (r.reads !== 1) store().readsChanged(ctx, 1);
        continue;
      }
      if (timedOut(error) && current()) store().setReceivePageSize(ctx, Math.max(1, Math.floor(r.pageSize / 2)));
      throw error;
    }
    if (!current()) return false;
    const neverCaughtUp = store().receiving?.caughtUpAt == null;
    const applied = store().applyReceived(ctx, rows, mergePage);
    if (!applied) continue;
    // The page changed the open shift of the phone's own people: the reminders go to the phone again, from the store as it is now.
    if (applied.ownShiftChanged) void syncReminders();
    if (Date.now() - asked < QUICK_PAGE_MS && rows.length >= r.pageSize) store().setReceivePageSize(ctx, Math.min(500, r.pageSize * 2));
    if (rows.length) continue;
    if (which === 'all') {
      // Caught up. The trim compares each record's version with the one the company confirmed: the merge kept the row's
      // with each record it took as it came, and the rest are worked out here a chunk at a time, the screen given a turn
      // between chunks, so a big read never holds it for seconds.
      const s = store();
      await warmRevs([s.shifts, s.denied, s.leave, s.inspections, s.opLogs, s.exams, s.mrfs], giveATurn, undefined, SAMPLE_CREW_IDS);
      if (!current()) return false;
      // The read may have started again meanwhile (the sign-in's role changed, say): nothing is trimmed for this one.
      const now = store().receiving;
      if (!now || now.epoch !== ctx.epoch) continue;
      // Of other people's records, the phone keeps what the window and the budget let it.
      store().trimKept({ company, account, epoch: now.epoch }, trimReceived, budgetBytes);
    }
    // A company that never sent its settings: the phone starts from the company's own row.
    const { synced, settings } = store();
    if (neverCaughtUp && target.companyRow && synced['settings:company'] === undefined && checkCompany(settings.company) !== undefined) {
      const row = await callWithin((s) => target.companyRow!(s), SEND_TIMEOUT_MS, signal);
      const now = store().receiving;
      if (row && current() && now) store().takeCompanyRow({ company, account, epoch: now.epoch }, row);
    }
    // A fresh sign-in has read the four kinds, which opened the account: every kind now, from the start, in this round.
    // Opening the account starts no round, so the rest would otherwise wait for the five-minute read.
    if (which === 'reference' && neverCaughtUp && mayReadAll() && current()) {
      store().readsChanged(ctx, RECEIVE_READS);
      continue;
    }
    return true;
  }
  // The minute is spent and pages still come: the next round carries on in two seconds.
  if (current()) {
    if (retry) clearTimeout(retry);
    retry = setTimeout(() => void syncNow(), 2_000);
  }
  return false;
}

/** The parts of the store that are sent: when one of them changes, there is something new to send. */
const SENT_PARTS = ['employees', 'equipment', 'areaSheets', 'shifts', 'denied', 'leave', 'inspections', 'opLogs', 'exams', 'mrfs', 'settings', 'synced'] as const;
const changed = (a: Store, b: Store) => SENT_PARTS.some((k) => a[k] !== b[k]);

/** Start watching for signal and for new records. Returns a function that stops it. */
export function startSync(): () => void {
  stopped = false;
  let heard = false;
  const setOnline = (state: NetworkState) => {
    const online = isOnline(state);
    const was = useSyncStatus.getState().online;
    useSyncStatus.setState({ online });
    if (online && !was) void syncNow();
  };
  // The first reading can come back after a change was already heard; then it is out of date.
  getNetworkStateAsync().then((state) => {
    if (!heard) setOnline(state);
  }, () => undefined);
  const network = addNetworkStateListener((state) => {
    heard = true;
    setOnline(state);
  });

  let soon: ReturnType<typeof setTimeout> | null = null;
  const unsubscribe = useStore.subscribe((now, before) => {
    if (!(transport || held) || !changed(now, before)) return;
    // The count is right the moment something is signed, so the phone never says everything is
    // sent while a new punch waits. The send itself waits a few seconds, for anything signed with it.
    const status = useSyncStatus.getState();
    if (!status.sending) useSyncStatus.setState(waitingCounts());
    if (!transport || now.synced !== before.synced) return;
    if (soon) clearTimeout(soon);
    soon = setTimeout(() => void syncNow(), 3_000);
  });
  // Every five minutes while the app is in front, a round reads what the company changed.
  let every: ReturnType<typeof setInterval> | null = null;
  // In front unless the phone says the app is behind something or in the background ('unknown' at start-up counts as in front).
  const watchFront = (state: string | null | undefined) => {
    const front = state !== 'background' && state !== 'inactive';
    if (front && !every) every = setInterval(() => void syncNow(), RECEIVE_EVERY_MS);
    if (!front && every) {
      clearInterval(every);
      every = null;
    }
  };
  watchFront(AppState.currentState);
  const app = AppState.addEventListener('change', (state) => {
    watchFront(state);
    if (state === 'active') void syncNow();
  });
  void syncNow();

  return () => {
    stopped = true;
    again = false;
    inFlight?.abort();
    inFlight = null;
    network.remove();
    unsubscribe();
    app.remove();
    if (every) clearInterval(every);
    if (soon) clearTimeout(soon);
    if (retry) clearTimeout(retry);
    retry = null;
  };
}
