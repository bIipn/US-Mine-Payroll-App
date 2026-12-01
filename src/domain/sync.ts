import { fmtDate, startOfDay } from '../util/format';
import { sha256 } from '../util/hash';
import { sendable } from './accountDeletion';
import { checkCompany, SAMPLE_COMPANY } from './company';
import type { PersonName } from './roster';
import { SAMPLE_SITE } from './site';
import type {
  AreaExam,
  AreaSheet,
  DeniedPunch,
  Employee,
  Equipment,
  EquipmentStatus,
  Inspection,
  LeaveEntry,
  Mrf,
  OperatingLog,
  Role,
  Settings,
  Shift,
} from './types';

/**
 * What a phone sends to the company's server, worked out from what it holds.
 *
 * Everything a person does is saved on the phone first, signal or not. When
 * the phone can reach the server, it sends each record the server does not
 * have yet, or has an older copy of, and notes the version the server took.
 * The list is worked out from the records themselves, not kept as a queue,
 * so nothing done while the app was closed or offline can be left out of it,
 * and sending the same record twice changes nothing.
 *
 * Some things never leave the phone: the accounts and passwords on it, the
 * hourly rate a person entered for their own pay estimate, and the settings
 * that belong to this phone alone (its reminders and its preview controls).
 *
 * People, the fleet and the sheets go first. Two back-pointers can still
 * arrive ahead of what they name: an inspection's and an exam line's `mrfId`
 * point at a request sent after them. The server takes those as soft links
 * and checks them against the request's own `inspectionId` or `examId`.
 */

/** A kind of record the crew shares through the server, in the order they are sent. */
export const SYNC_KINDS = [
  'settings',
  'employee',
  'equipment',
  'areaSheet',
  'shift',
  'denied',
  'leave',
  'inspection',
  'opLog',
  'exam',
  'mrf',
] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];

/**
 * The kinds every phone works from, which a phone connected to its company
 * also receives (src/domain/receive.ts): the settings, the roster, the fleet
 * and the area sheets. The rest it only sends.
 */
export const REFERENCE_KINDS = ['settings', 'employee', 'equipment', 'areaSheet'] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];
const isReference = (kind: string): kind is ReferenceKind => (REFERENCE_KINDS as readonly string[]).includes(kind);

/**
 * A row as a read hands it over: the server's version of the whole record. Of
 * any kind; the merge of the four kinds takes only theirs (`isReferenceRow` in
 * src/domain/receive.ts).
 */
export interface ReceivedRow {
  kind: SyncKind;
  id: string;
  /** The server's version, or 'deleted'. */
  rev: string;
  seq: number;
  deleted: boolean;
  data: unknown;
}

/** Who a phone's company sign-in is to the company, from its own row of the sign-in roster. */
export interface Standing {
  role: Role;
  name: PersonName;
  /** The app's person the row is for (roster.employee_id): null when it is linked to nobody, as on a server before the link. */
  person: string | null;
  /** From when the row's account reads that person's time (roster.person_from, as the server gives it): null for all of it, or no link. */
  personFrom: string | null;
}

/** The company's own row: what a phone starts from when the company has never sent its settings. */
export interface CompanyRow {
  name: string;
  state: string;
  pay: unknown;
}

/** Why the server would not take a change from this phone's sign-in. Such a change is held, not counted as sent. */
export type HeldReason = 'supervisor_only' | 'not_yours' | 'signed' | 'malformed' | 'private' | 'too_large';

/** The records a phone holds that the crew shares. */
export interface SyncData {
  employees: Employee[];
  equipment: Equipment[];
  areaSheets: AreaSheet[];
  shifts: Shift[];
  denied: DeniedPunch[];
  leave: LeaveEntry[];
  inspections: Inspection[];
  opLogs: OperatingLog[];
  exams: AreaExam[];
  mrfs: Mrf[];
  settings: Settings;
}

export interface Change {
  /** `kind:id`: one record, whatever its version. */
  key: string;
  kind: SyncKind;
  id: string;
  /** The version: a hash of the record as it is now, or `DELETED` for one taken off the phone. */
  rev: string;
  /** The version the server last confirmed, so it can tell when two phones changed the same record. */
  base?: string;
  /** The record, or null for one taken off the phone. */
  record: unknown;
}

/** The version of a record that was taken off the phone, such as paid leave a supervisor removed. */
export const DELETED = 'deleted';

/** The version of each record the server has confirmed, by its key. */
export type Synced = Record<string, string>;

/** The settings a company shares. The rest are this phone's own. */
const SHARED_SETTINGS = ['company', 'site', 'workweekStartsOn', 'allowSectionAllOk'] as const;

/** The settings record as it is sent and received: the four shared fields, and nothing of this phone's own. */
export type SharedSettings = Pick<Settings, (typeof SHARED_SETTINGS)[number]>;

export function sharedSettings(settings: Settings): SharedSettings {
  return { company: settings.company, site: settings.site, workweekStartsOn: settings.workweekStartsOn, allowSectionAllOk: settings.allowSectionAllOk };
}

/** JSON with every object's keys in order, so the same record always reads the same. Undefined fields are left out, as JSON does. */
export function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : stableJson(v))).join(',')}]`;
  const fields = Object.keys(value as Record<string, unknown>)
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`);
  return `{${fields.join(',')}}`;
}

/**
 * The version of a record: changes whenever any field of it does. A record is
 * replaced, never changed in place, so the version of one already seen is
 * kept by the object itself and not worked out again.
 */
const versions = new WeakMap<object, string>();
export function revOf(record: unknown): string {
  if (record && typeof record === 'object') {
    const known = versions.get(record);
    if (known) return known;
    const rev = sha256(stableJson(record)).slice(0, 20);
    versions.set(record, rev);
    return rev;
  }
  return sha256(stableJson(record)).slice(0, 20);
}

/**
 * Notes `rev` as the version of `record`, kept with the object as revOf keeps a
 * version it worked out, so revOf gives it without hashing the record. Only for
 * a record kept as a row's own data, whose version the row names: the merge
 * calls it for the company's record it takes as it came (src/domain/merge.ts),
 * never for one onTop made or one the phone changed. It also keeps a row whose
 * version is not the hash of its content from being taken for a change made
 * here and sent back: it is the company's version at that rev, in step. What
 * revOf keeps is empty after every start of the app, when the version of what
 * the phone holds is worked out from its content again (warmRevs).
 */
export function knownRev(record: object, rev: string): void {
  versions.set(record, rev);
}

/**
 * Works out the version of every record in these lists, `chunk` records at a
 * time, and awaits `pause` between chunks, so a phone with thousands of records
 * gives the screen a turn while it does. Each version is kept with its record
 * (revOf), and what counts what waits afterwards finds it done. Given a
 * `holdBack`, whether each record names one of its people is worked out and
 * kept with it too (heldBack). What both keep is empty after every start of the
 * app.
 */
export async function warmRevs(lists: readonly (readonly object[])[], pause: () => Promise<void>, chunk = 50, holdBack?: ReadonlySet<string>): Promise<void> {
  const size = Math.max(1, chunk);
  let inChunk = 0;
  for (const list of lists) {
    for (const record of list) {
      if (inChunk === size) {
        await pause();
        inChunk = 0;
      }
      revOf(record);
      if (holdBack?.size) heldBack(record, holdBack);
      inChunk += 1;
    }
  }
}

/** Whether a held-back person's id is anywhere in the record: its owner, who entered it, who fixed or closed it. */
function names(value: unknown, holdBack: ReadonlySet<string>): boolean {
  if (typeof value === 'string') return holdBack.has(value);
  if (!value || typeof value !== 'object') return false;
  return Object.values(value as Record<string, unknown>).some((v) => names(v, holdBack));
}

/**
 * Whether a record names a held-back person (names), kept with the record object
 * as revOf keeps its version: a record is replaced, never changed in place, so
 * each one is walked once for the hold-back it was asked about, and asked about
 * another, walked again. Every build asks: the rule holds wherever it runs.
 */
const namesHeldBack = new WeakMap<object, { holdBack: ReadonlySet<string>; names: boolean }>();
function heldBack(record: object, holdBack: ReadonlySet<string>): boolean {
  const known = namesHeldBack.get(record);
  if (known?.holdBack === holdBack) return known.names;
  const answer = names(record, holdBack);
  namesHeldBack.set(record, { holdBack, names: answer });
  return answer;
}

/** Whether the company, or the site, is still the made-up sample one a preview starts with. A pin someone moved is theirs. */
function madeUpSettings(settings: Settings): boolean {
  const site = settings.site;
  const samplePin = !!site && site.name === SAMPLE_SITE.name && site.center.lat === SAMPLE_SITE.center.lat && site.center.lng === SAMPLE_SITE.center.lng;
  return settings.company.name === SAMPLE_COMPANY.name || samplePin;
}

/**
 * Everything that waits: every record the server does not have in its present
 * version, in the order a round sends it, and what waits behind a row of the
 * company's that the phone could not read.
 * `holdBack` names people whose records stay on the phone: the made-up sample crew.
 */
export function changesToSend(data: SyncData, synced: Synced, holdBack: ReadonlySet<string>, here?: SendHere): Change[] {
  return waitingOf(sortedChanges(data, synced, holdBack, here));
}

/** What a phone connected to its company knows when it works out what to send. */
export interface SendHere {
  /** Connected to a company. A phone never connected sends as it always has. */
  connected: boolean;
  /** Who its company sign-in is to the company, as the last standing read found. */
  role: Role | 'none' | null;
  /** It has read the company's records to an empty page at least once. */
  caughtUp: boolean;
  /** Records of the company this version of the app could not read. */
  unreadable: readonly string[];
  /** Changes the server would not take from this sign-in, at the version it refused. */
  held: Readonly<Record<string, { rev: string }>>;
  /**
   * The phone's person: the one its company sign-in is for, else the one signed in; null while neither is known.
   * A change to an exam or a checklist of anyone else's goes behind the request changes (`afterRequests`).
   */
  me: string | null;
}

export interface SortedChanges {
  /**
   * Sent first in a round: new records (a unit or sheet this phone added, then the seven kinds in SYNC_KINDS order),
   * then changes to records the server has, requests first, then deletions.
   */
  now: Change[];
  /**
   * Sent once the request changes of the same pass are answered: changes to other people's exams and checklists,
   * which only a request can back (a date fixed, a request pointer). They wait as everything a round sends does.
   */
  afterRequests: Change[];
  /** Sent once the round has read the company's records: the rest of the settings, the fleet and the sheets. */
  afterReceive: Change[];
  /** Not sent: the server would not take them from this phone's sign-in. Counted apart from what waits. */
  notTaken: Change[];
  /**
   * Not sent while the company's row of the record is one this version of the app could not read (`unreadable`).
   * Counted as waiting, never as not taken: it goes once the key is off that list.
   */
  unread: Change[];
}

/**
 * Changes to records the server has go in this order of kinds, requests first: a completion is on the server before
 * what is sent after it. Then every other kind but the four, in SYNC_KINDS order, so a kind added there has its place.
 */
export const CHANGES_IN_ORDER: readonly SyncKind[] = ['mrf', ...SYNC_KINDS.filter((kind) => !isReference(kind) && kind !== 'mrf')];

/** These changes in this order of kinds, and within a kind as they came. */
const inOrder = (changes: readonly Change[], kinds: readonly SyncKind[]): Change[] => kinds.flatMap((kind) => changes.filter((c) => c.kind === kind));

/**
 * changesToSend's list, sorted for a phone connected to its company. On such a
 * phone a person is never sent (people change on the dashboard); a change whose
 * row the phone could not read from the company waits for it, of any kind; a
 * crew sign-in sends no sheet, no settings, no new unit and no removal of a
 * unit, which the server takes from a supervisor only, and those are counted as
 * not taken; nothing of the four kinds the server never had goes before the
 * phone has seen the company's; no settings go whose company is not whole; and
 * a change the server would not take is not sent again at the version it
 * refused. What goes is sorted so the server can take it: a record ahead of
 * what points at it, a request change ahead of what it backs.
 */
export function sortedChanges(data: SyncData, synced: Synced, holdBack: ReadonlySet<string>, here?: SendHere): SortedChanges {
  const all = everyChange(data, synced, holdBack);
  if (!here?.connected) return { now: all, afterRequests: [], afterReceive: [], notTaken: [], unread: [] };
  const sorted: SortedChanges = { now: [], afterRequests: [], afterReceive: [], notTaken: [], unread: [] };
  const supervisor = here.role === 'supervisor';
  const unreadable = new Set(here.unreadable);
  const refused = (c: Change) => here.held[c.key]?.rev === c.rev;
  /** An exam or a checklist of someone else's: what the phone's person changes on it, a request backs. */
  const someoneElses = (c: Change) => (c.kind === 'exam' || c.kind === 'inspection') && (c.record as { employeeId?: unknown } | null)?.employeeId !== here.me;
  // `now`, in its three parts.
  const fresh: Change[] = [];
  const onRecords: Change[] = [];
  const deletions: Change[] = [];
  for (const c of all) {
    if (c.kind === 'employee') continue;
    if (unreadable.has(c.key)) {
      sorted.unread.push(c);
      continue;
    }
    const isNew = synced[c.key] === undefined;
    if (!isReference(c.kind)) {
      if (refused(c)) sorted.notTaken.push(c);
      else if (isNew) fresh.push(c);
      else if (c.rev === DELETED) deletions.push(c);
      else if (someoneElses(c)) sorted.afterRequests.push(c);
      else onRecords.push(c);
      continue;
    }
    if (isNew && !here.caughtUp) continue;
    if (c.kind === 'settings' && c.record && !wholeCompany((c.record as SharedSettings).company)) continue;
    const onlyASupervisor = c.kind === 'areaSheet' || c.kind === 'settings' || (c.kind === 'equipment' && (isNew || c.rev === DELETED));
    if ((onlyASupervisor && !supervisor) || refused(c)) sorted.notTaken.push(c);
    else if (isNew && (c.kind === 'equipment' || c.kind === 'areaSheet')) fresh.push(c);
    else sorted.afterReceive.push(c);
  }
  sorted.now = [...inOrder(fresh, SYNC_KINDS), ...inOrder(onRecords, CHANGES_IN_ORDER), ...deletions];
  return sorted;
}

/**
 * Of `afterRequests`, what waits for a request change in `unread`: the changes to the exam or the checklist that
 * request was sent on (`examId`, `inspectionId`), such as the date fixed its completion wrote. Sent ahead of the
 * request, the company would turn them down for want of it and hold them for good, so they wait until its row reads
 * and it has gone. They stay in `afterRequests` meanwhile, counted as waiting.
 */
export function behindUnread(sorted: Pick<SortedChanges, 'afterRequests' | 'unread'>): Change[] {
  const sentOn = new Set<string>();
  for (const c of sorted.unread) {
    const request = c.kind === 'mrf' ? (c.record as Partial<Mrf> | null) : null;
    if (request?.examId) sentOn.add(`exam:${request.examId}`);
    if (request?.inspectionId) sentOn.add(`inspection:${request.inspectionId}`);
  }
  return sorted.afterRequests.filter((c) => sentOn.has(c.key));
}

/**
 * Of `afterRequests`, what waits with a request change that has not gone: one the company held in this pass or before
 * (`notTaken`), or one still waiting once the pass's request changes were answered (`now`: stuck, or not sent in this
 * pass, as one made while it was under way). Sent ahead of it, the company would turn the change down as another
 * person's and hold it for good; it waits with its request instead, kept in `afterRequests` and so counted as
 * waiting, and goes once that request change has gone. A request change answered stale in this pass (`staleNow`, by
 * key and version) goes again after the read, and what it backs goes now with its key stale if refused, as before.
 *
 * The request change a change is behind is found by its `examId` and, for an exam line, its `findingKey`, or by its
 * `inspectionId`; and only where it backs what the change carries: on that line, the request's pointer (`mrfId`) while
 * the request is new to the company, or the date fixed its completion wrote (its time, who did the work and the
 * remarks); on the checklist, its pointer while the request is new. A pointer to a request the company has is backed
 * there already.
 */
export function behindRequests(
  sorted: Pick<SortedChanges, 'now' | 'afterRequests' | 'notTaken'>,
  staleNow: ReadonlySet<string> = new Set(),
): Change[] {
  const notGone = [...sorted.now, ...sorted.notTaken].filter((c) => c.kind === 'mrf' && c.record && !staleNow.has(`${c.key}@${c.rev}`));
  if (!notGone.length) return [];
  return sorted.afterRequests.filter((change) => notGone.some((request) => backs(request, change)));
}

/** The line of an exam a finding key names: `row:<id>` on the area sheet, `cond:<id>` on the conditions page. */
function lineOf(exam: Partial<AreaExam> | null, key: string): { mrfId?: string; fixed?: { at: number; by: string; note?: string } } | undefined {
  const cut = key.indexOf(':');
  const lines = key.slice(0, cut) === 'row' ? exam?.rows : key.slice(0, cut) === 'cond' ? exam?.conditions : undefined;
  return Array.isArray(lines) ? lines.find((line) => line?.id === key.slice(cut + 1)) : undefined;
}

/** Whether a change to an exam or a checklist carries what this request change brings the company first (behindRequests). */
function backs(request: Change, change: Change): boolean {
  const mrf = request.record as Partial<Mrf>;
  // New to the company: a pointer to it needs it there first.
  const made = request.base === undefined;
  if (change.kind === 'inspection') return made && mrf.inspectionId === change.id && (change.record as Partial<Inspection> | null)?.mrfId === request.id;
  if (change.kind !== 'exam' || mrf.examId !== change.id || !mrf.findingKey) return false;
  const line = lineOf(change.record as Partial<AreaExam> | null, mrf.findingKey);
  if (!line) return false;
  const fix = line.fixed;
  const completion = mrf.status === 'completed' && !!fix && fix.at === mrf.completedAt && fix.by === mrf.completedBy && fix.note === mrf.remarks;
  return (made && line.mrfId === request.id) || completion;
}

/**
 * The exams and checklists that the request changes the company took name (`examId`, `inspectionId`), by their keys:
 * a change to one that the company turned down as another person's may be backed now, so its hold is let go and it
 * goes again behind the requests. One the company set aside, read by the four kinds (`unconfirmed`), is no proof it
 * holds the request, and names none.
 */
export function namedByTaken(answer: Pick<PushAnswer, 'took' | 'unconfirmed'>, sent: readonly Change[]): string[] {
  const setAside = new Set(answer.unconfirmed.map(({ key, rev }) => `${key}@${rev}`));
  const records = new Map(sent.map((c) => [`${c.key}@${c.rev}`, c.record]));
  const named = new Set<string>();
  for (const { key, rev } of answer.took) {
    if (!key.startsWith('mrf:') || setAside.has(`${key}@${rev}`)) continue;
    const request = records.get(`${key}@${rev}`) as Partial<Mrf> | null | undefined;
    if (request?.examId) named.add(`exam:${request.examId}`);
    if (request?.inspectionId) named.add(`inspection:${request.inspectionId}`);
  }
  return [...named];
}

/**
 * What waits for a row of the company's this version could not read: a change on that row (`unread`), and a change
 * behind a request change that is one (`behindUnread`). No round sends either until the row reads, which updating the
 * app usually brings. Both count as waiting all the same, and apart, so nothing says they are about to go.
 */
export function waitingToRead(sorted: Pick<SortedChanges, 'afterRequests' | 'unread'>): Change[] {
  return [...sorted.unread, ...behindUnread(sorted)];
}

/**
 * Everything that waits: what a pass sends first (`now`), what goes only after the round's read (`afterReceive`), what
 * goes once the pass's request changes are answered (`afterRequests`), and what waits for a row of the company's this
 * version could not read (`unread`). Never what the company would not take (`notTaken`). The one sum of what waits:
 * changesToSend, the round and the store all count by it.
 */
export function waitingOf(sorted: Pick<SortedChanges, 'now' | 'afterReceive' | 'afterRequests' | 'unread'>): Change[] {
  return [...sorted.now, ...sorted.afterReceive, ...sorted.afterRequests, ...sorted.unread];
}

/** A company payroll can go by: the server would refuse settings with a blank one, and a phone must never send one. */
function wholeCompany(company: Settings['company'] | undefined): boolean {
  try {
    return !!company && checkCompany(company) === undefined;
  } catch {
    return false;
  }
}

function everyChange(data: SyncData, synced: Synced, holdBack: ReadonlySet<string>): Change[] {
  const out: Change[] = [];
  const here = new Set<string>();
  const add = (kind: SyncKind, id: string, record: object) => {
    const key = `${kind}:${id}`;
    here.add(key);
    if (holdBack.size && heldBack(record, holdBack)) return;
    const rev = revOf(record);
    if (synced[key] !== rev) out.push({ key, kind, id, rev, ...(synced[key] ? { base: synced[key] } : null), record });
  };
  const shared = sharedSettings(data.settings);
  // With the sample crew held back, so are the made-up company and site: on the server they would take the place of the real ones.
  if (!(holdBack.size && madeUpSettings(data.settings))) add('settings', 'company', shared);
  const lists: [SyncKind, { id: string }[]][] = [
    ['employee', data.employees],
    ['equipment', data.equipment],
    ['areaSheet', data.areaSheets],
    ['shift', data.shifts],
    ['denied', data.denied],
    ['leave', data.leave],
    ['inspection', data.inspections],
    ['opLog', data.opLogs],
    ['exam', data.exams],
    ['mrf', data.mrfs],
  ];
  for (const [kind, records] of lists) for (const record of records) add(kind, record.id, record);
  // What the server has that is no longer on the phone.
  for (const key of Object.keys(synced)) {
    if (here.has(key)) continue;
    const cut = key.indexOf(':');
    out.push({ key, kind: key.slice(0, cut) as SyncKind, id: key.slice(cut + 1), rev: DELETED, base: synced[key], record: null });
  }
  return out;
}

/** Note the versions the server took. A record changed since then is still waiting, because its version no longer matches. */
export function markSent(synced: Synced, accepted: readonly Pick<Change, 'key' | 'rev'>[]): Synced {
  if (!accepted.length) return synced;
  const next = { ...synced };
  for (const c of accepted) {
    if (c.rev === DELETED) delete next[c.key];
    else next[c.key] = c.rev;
  }
  return next;
}

/**
 * What the server takes (see the record store's design): at most 200 changes
 * in one call, a record id of 1 to 120 characters with no control characters,
 * and a record of at most 256 KB. A change outside these is never sent: the
 * server would turn the whole call down for it.
 */
export const SERVER_LIMITS = { changes: 200, idChars: 120, recordBytes: 256 * 1024 } as const;

/** Changes in one call: half what the server takes, so that a call on weak signal is small enough to get through. */
export const BATCH = 100;

/** How long a call may go without an answer before it counts as not getting through. */
export const SEND_TIMEOUT_MS = 30_000;

/** The size of text once it is sent, in UTF-8 bytes. */
function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/** Whether the server can take this change at all. */
export function fitsServer(change: Change): boolean {
  if (!change.id || change.id.length > SERVER_LIMITS.idChars || /[\u0000-\u001f\u007f]/.test(change.id)) return false;
  return change.record == null || utf8Bytes(stableJson(change.record)) <= SERVER_LIMITS.recordBytes;
}

/**
 * Why a send did not get through, so the phone can say what to do about it.
 * - `unreachable`: no signal, no answer, or the server is down. Tried again later.
 * - `signed_out`: the phone's account on the server is signed out. Sending waits until someone signs in.
 * - `not_member`: the account is no longer on the company's roster. Sending waits for a supervisor.
 * - `refused`: the server would not take what was sent. The change at fault is found and held back.
 * - `server`: something else went wrong on the server. Tried again later.
 * - `closed`: the company does not have MineMuster. Nothing more is read until a supervisor starts it again.
 */
export type SendTrouble = 'unreachable' | 'signed_out' | 'not_member' | 'refused' | 'server' | 'closed';

/** A failed send that says why, in plain words. */
export type SendError = Error & { trouble: SendTrouble };

export function sendError(trouble: SendTrouble, message: string): SendError {
  return Object.assign(new Error(message), { trouble });
}

/** Why an error from a send happened. Anything that does not say counts as not getting through. */
export function troubleOf(error: unknown): SendTrouble {
  const trouble = error && typeof error === 'object' ? (error as { trouble?: unknown }).trouble : undefined;
  return trouble === 'signed_out' || trouble === 'not_member' || trouble === 'refused' || trouble === 'server' || trouble === 'closed' ? trouble : 'unreachable';
}

/**
 * The server's answer to a send, by what the phone does with each change:
 * - `took`: the server has it, or keeps what it had of a kind this phone does not receive. Counted as sent.
 * - `stale`: of a kind the phone receives, made from a version the server no longer holds. Read the company's records again, then send.
 * - `floored`: a unit's status better than the company's open requests on it; `floor` is the best it may be.
 * - `held`: the server would not take it from this phone's sign-in. Not sent again until the record or the role changes.
 * - `unconfirmed`: those of `took` the server set aside, of a kind this phone does not receive. Counted as sent,
 *   as they always were, but no proof that the server holds that version.
 */
export interface PushAnswer {
  took: Pick<Change, 'key' | 'rev'>[];
  stale: Pick<Change, 'key' | 'rev'>[];
  floored: (Pick<Change, 'key' | 'rev'> & { floor: EquipmentStatus })[];
  held: (Pick<Change, 'key' | 'rev'> & { reason: HeldReason })[];
  unconfirmed: Pick<Change, 'key' | 'rev'>[];
}

/** The company's server, as the phone sees it: it takes records, answers what it did with each, and hands over the company's. */
export interface SyncTransport {
  /** The company the records go to. */
  readonly company?: string;
  /**
   * `signal` is aborted when the phone stops waiting for the answer. The answer is read by the kinds the
   * phone receives (`received`; the four, when left out), and a key in `staleIfRefused` that the server
   * would not take from this sign-in (`not_yours`) counts as stale, not held.
   */
  push(changes: readonly Change[], signal?: AbortSignal, received?: readonly SyncKind[], staleIfRefused?: ReadonlySet<string>): Promise<PushAnswer>;
  /**
   * The company's records after a cursor, at most `max` rows, in seq order. An empty page is the end.
   * `'reference'` reads the four kinds (read_shared_records), which has no window. `'all'` reads every kind
   * the sign-in may read (read_company_records): within the window when `since` is a time in ms, and
   * everything when it is null. A server that does not have that read yet throws an error `missingRead` knows.
   */
  pull?(after: number, max: number, since: number | null, which: 'reference' | 'all', signal?: AbortSignal): Promise<ReceivedRow[]>;
  /** This phone's sign-in's own row of the roster; null when it is not on the roster. */
  standing?(signal?: AbortSignal): Promise<Standing | null>;
  /** The company's own row, for a company that never sent its settings. */
  companyRow?(signal?: AbortSignal): Promise<CompanyRow | null>;
}

export interface SendOptions {
  batch?: number;
  /** A call with no answer by then counts as not getting through, so one hung request cannot stall the phone. */
  timeoutMs?: number;
  /**
   * Asked before each call and before an answer is noted. Once it is false (the
   * phone was disconnected, or now sends to another company) nothing more is
   * sent, and no answer still on its way is noted.
   */
  still?: () => boolean;
  /** Aborts the call under way, such as when the phone is disconnected. */
  signal?: AbortSignal;
  /** The kinds the phone receives, which the transport reads each answer by. Left out, the four. */
  received?: readonly SyncKind[];
  /** Keys whose change counts as stale, not held, when the server would not take it from this sign-in (`not_yours`). */
  staleIfRefused?: ReadonlySet<string>;
}

export interface SendResult {
  /** How many changes the server now has. */
  sent: number;
  /** A call did not get through, so the rest waits for the next round. */
  failed: boolean;
  /** Why, when it failed. */
  trouble: SendTrouble | null;
  /** What the server said, in plain words, when it said anything. */
  problem: string | null;
  /** Changes the server will not take as they are: each held back, so it holds up nothing else. */
  stuck: Change[];
  /** The round was stopped part way because the phone was disconnected or moved. */
  stopped: boolean;
}

/** A call that had no answer in time: it counts as not getting through, and was aborted. */
export type TimedOut = SendError & { timedOut: true };
export const timedOut = (error: unknown): error is TimedOut => !!error && typeof error === 'object' && (error as { timedOut?: unknown }).timedOut === true;

/** A read the server does not have yet (read_company_records, before its migration is live): the phone reads the four kinds instead. */
export type MissingRead = SendError & { missingRead: true };
export const missingRead = (error: unknown): error is MissingRead => !!error && typeof error === 'object' && (error as { missingRead?: unknown }).missingRead === true;

/**
 * One call to the server, given up on after `timeoutMs` or when `outer` is
 * aborted. Either way the request itself is aborted too, and the call counts
 * as not getting through.
 */
export function callWithin<T>(call: (signal?: AbortSignal) => Promise<T>, timeoutMs: number, outer?: AbortSignal): Promise<T> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  return new Promise<T>((resolve, reject) => {
    const giveUp = (error: SendError) => {
      controller?.abort();
      reject(error);
    };
    if (outer?.aborted) return giveUp(sendError('unreachable', 'Stopped'));
    onAbort = () => giveUp(sendError('unreachable', 'Stopped'));
    outer?.addEventListener('abort', onAbort);
    timer = setTimeout(() => giveUp(Object.assign(sendError('unreachable', 'No answer from the server'), { timedOut: true as const })), timeoutMs);
    call(controller?.signal).then(resolve, reject);
  }).finally(() => {
    clearTimeout(timer);
    if (onAbort) outer?.removeEventListener('abort', onAbort);
  });
}

const pushOnce = (
  transport: SyncTransport,
  part: readonly Change[],
  timeoutMs: number,
  outer?: AbortSignal,
  received?: readonly SyncKind[],
  staleIfRefused?: ReadonlySet<string>,
) => callWithin((signal) => transport.push(part, signal, received, staleIfRefused), timeoutMs, outer);

/**
 * Send what is waiting, a batch at a time, noting each batch the server took
 * before sending the next. A batch that does not get through stops the round;
 * what got through stays sent, and the rest waits for the next round.
 *
 * A batch the server turns down for what is in it is split until the change
 * at fault is found. That one is held back (`stuck`) and the rest still go, so
 * one bad record cannot keep every record after it on the phone.
 */
export async function sendWaiting(
  changes: readonly Change[],
  transport: SyncTransport,
  took: (answer: PushAnswer) => void,
  { batch = BATCH, timeoutMs = SEND_TIMEOUT_MS, still = () => true, signal, received, staleIfRefused }: SendOptions = {},
): Promise<SendResult> {
  const result: SendResult = { sent: 0, failed: false, trouble: null, problem: null, stuck: [], stopped: false };
  const size = Math.max(1, Math.min(batch, SERVER_LIMITS.changes));
  const ready = changes.filter((c) => fitsServer(c) || (result.stuck.push(c), false));
  const going = () => {
    if (still() && !signal?.aborted) return true;
    result.stopped = true;
    return false;
  };
  /** Send one part. False stops the round. */
  const send = async (part: readonly Change[]): Promise<boolean> => {
    if (!going()) return false;
    try {
      const answer = await pushOnce(transport, part, timeoutMs, signal, received, staleIfRefused);
      if (!going()) return false;
      took(answer);
      result.sent += answer.took.length;
      return true;
    } catch (error) {
      if (!going()) return false;
      if (troubleOf(error) === 'refused') {
        if (part.length === 1) {
          result.stuck.push(part[0]);
          return true;
        }
        const half = Math.ceil(part.length / 2);
        return (await send(part.slice(0, half))) && send(part.slice(half));
      }
      result.failed = true;
      result.trouble = troubleOf(error);
      result.problem = error instanceof Error && result.trouble !== 'unreachable' ? error.message : null;
      return false;
    }
  };
  for (let i = 0; i < ready.length; i += size) {
    if (!(await send(ready.slice(i, i + size)))) break;
  }
  return result;
}

/** How long to wait before trying again after `failures` rounds in a row did not get through: 5 seconds, doubling, at most 5 minutes. */
export function retryDelay(failures: number): number {
  return Math.min(300_000, 5_000 * 2 ** Math.max(0, failures - 1));
}

/** Where a phone's records stand, for the More screen and the strip shown with no signal. */
export interface SyncStatus {
  /** Whether the phone has a connection, as far as it can tell. */
  online: boolean;
  /** Whether this phone sends its records to a company server: it is connected to its company. */
  server: boolean;
  /** Records saved on this phone that the server does not have yet. Counted only with a server. */
  waiting: number;
  sending: boolean;
  lastSentAt: number | null;
  /** The last round did not get through. */
  failed: boolean;
  /** Why the records are not going, when the phone knows: signed out, off the roster, or what the server said. */
  trouble: SendTrouble | null;
  /** What the server said, in plain words. */
  problem: string | null;
  /** Records the server will not take as they are. They stay on the phone. */
  stuck: number;
  /**
   * Of `waiting`, what waits for what this phone could not read from the company (waitingToRead), and is not stuck: no
   * round sends it until the app can read that, so it holds no deletion of the company sign-in up. 0 when left out.
   */
  unread?: number;
  /** Changes the company would not take from this phone's sign-in (held, or passed over for its role). Counted apart from what waits. */
  notTaken: number;
  /**
   * Once after the app starts, the phone works out the version of every record before it counts what waits
   * (warmRevs): meanwhile `waiting` and `stuck` are the counts it last had.
   */
  checking?: boolean;
}

const records = (n: number) => `${n} ${n === 1 ? 'record' : 'records'}`;

/**
 * What to tell the person about their records, in plain words. `time` writes a
 * clock time ("2:14 PM"). `warn` marks something only a person can put right.
 */
export function syncWords(status: SyncStatus, time: (ms: number) => string): { title: string; sub: string; done: boolean; warn: boolean } {
  const { online, server, waiting, sending, lastSentAt, failed, trouble, problem, stuck, checking, unread = 0 } = status;
  const say = (title: string, sub: string, done = false, warn = false) => ({ title, sub, done, warn });
  if (!server) {
    // Two short lines: the More screen shows no more than that.
    return online
      ? say('Saved on this phone', 'Works with no signal. Not connected to a company server.')
      : say('No signal', 'Everything is saved on this phone. Not connected to a company server.');
  }
  const count = waiting ? `${records(waiting)} waiting` : null;
  if (trouble === 'signed_out') {
    const again = 'Sign in again on Company account to keep sending. Nothing is lost.';
    return count ? say(count, `Signed out of the company server. ${again}`, false, true) : say('Signed out of the company server', again, false, true);
  }
  if (trouble === 'closed') {
    return say(count ?? 'Not sending', 'MineMuster has stopped for this company. A supervisor can start it again on the dashboard’s Billing page. Nothing is lost.', false, true);
  }
  if (trouble === 'not_member') {
    return say(count ?? 'Not sending', `${problem ?? 'This account is not on the company’s roster.'} See your supervisor. Nothing is lost.`, false, true);
  }
  // Until the phone has worked out what it sent, it says so, signal or not: the last count may be out of date.
  if (checking) return say('Checking what is sent', 'Everything is saved on this phone.');
  if (!waiting) return say('Everything is sent', lastSentAt ? `Last sent at ${time(lastSentAt)}.` : 'The server has every record on this phone.', true);
  // What will not send as it is, or only once records from the company can be read, is said first: with no signal,
  // or while a round sends, nothing says it goes once back in range.
  if (stuck && stuck >= waiting) {
    return say(`${records(stuck)} cannot be sent`, 'The server will not take them as they are. They stay saved on this phone. Tell your supervisor.', false, true);
  }
  // What waits for records from the company that could not be read on this phone goes only once those can be read, so
  // this line gives no time. The line under it, about the company's records (receiveWords), says which and what to do.
  if (unread && unread + stuck >= waiting) return say(count!, 'They stay saved on this phone until the server has them.', false, true);
  // Every line from here says, or implies, that the records go, so each counts only what a round would still send
  // (sendable). With no signal that is what the strip across the top counts, so the two never name different numbers.
  // That is at least one here: every case where none would send is said above.
  const n = sendable(status);
  if (!online) return say('No signal', `${records(n)} saved on this phone. They send when you are back in range.`);
  if (sending) return say(`Sending ${records(n)}`, 'They stay saved on this phone until the server has them.');
  if (failed) {
    return say(`${records(n)} waiting`, trouble === 'server' && problem ? `${problem} The phone tries again by itself.` : 'The server could not be reached. The phone tries again by itself.');
  }
  return say(`${records(n)} waiting`, 'They send in a few seconds.');
}

/** What the records row knows about the company's records on a connected phone. */
export interface ReceiveView {
  connected: boolean;
  online: boolean;
  role: Role | 'none' | null;
  /**
   * Which read the phone's cursor belongs to, as `Receiving.reads` numbers it: 1 reads the settings, roster, fleet and
   * area sheets alone; 2 (`RECEIVE_READS`) every kind.
   */
  reads: number;
  /** The last time a read reached an empty page. */
  caughtUpAt: number | null;
  /** When the phone first read every kind to an empty page (`Receiving.wholeAt`); null before. */
  wholeAt: number | null;
  /** The company does not have MineMuster. */
  closed: boolean;
  /** Records from the company this version could not read. */
  unreadable: number;
  /** Changes the company would not take from this phone's sign-in. */
  notTaken: number;
  company: string;
  /** The phone's company sign-in. */
  email: string | null;
}

/**
 * The records row's second line about what comes from the company, or null on
 * a phone never connected. `time` writes a clock time. `warn` marks something
 * only a person can put right. It says what has come: while the phone reads
 * the settings, roster, fleet and area sheets alone (`reads` 1), those; once it
 * reads every kind, the company's records, which are on their way until the
 * phone has read them all to the end once (`wholeAt`). When they last came on a
 * day before `now`'s, the day is said too, as the app writes a date (`fmtDate`).
 */
export function receiveWords(v: ReceiveView, time: (ms: number) => string, now: number = Date.now()): { line: string; warn: boolean } | null {
  if (!v.connected) return null;
  const warn = (line: string) => ({ line, warn: true });
  const plain = (line: string) => ({ line, warn: false });
  if (v.role === 'none') {
    return warn(
      `This phone’s company sign-in${v.email ? `, ${v.email},` : ''} is not on ${v.company}’s roster any more, so nothing done here reaches the company. Records stay on this phone. See your supervisor.`,
    );
  }
  if (v.closed) return warn(`MineMuster has stopped for ${v.company}. A supervisor can start it again on the dashboard’s Billing page.`);
  if (v.unreadable) {
    return warn(`${records(v.unreadable)} from the company could not be read on this phone. Update the app; if that does not fix it, tell the office.`);
  }
  // 1 is the read of the four kinds alone; every kind's comes after it (RECEIVE_READS).
  const everyKind = v.reads > 1;
  if (v.caughtUpAt === null || (everyKind && v.wholeAt === null)) {
    if (!v.online) return plain('No signal. They come when this phone is back in range.');
    return plain(everyKind ? 'Getting your company’s records.' : 'Getting your company’s roster, fleet and area sheets.');
  }
  if (v.notTaken) return warn(`${v.notTaken} not taken by the company from this phone’s sign-in.`);
  const when = startOfDay(v.caughtUpAt) === startOfDay(now) ? `at ${time(v.caughtUpAt)}` : `on ${fmtDate(v.caughtUpAt)} at ${time(v.caughtUpAt)}`;
  return plain(everyKind ? `The company’s records last came ${when}.` : `The company’s roster, fleet and sheets last came ${when}.`);
}
