import type { Company } from '../domain/company';
import { freshReceiving, RECEIVE_READS } from '../domain/receive';
import { REFERENCE_KINDS, SYNC_KINDS } from '../domain/sync';
import { startedLunch } from '../domain/time';
import type { Lunch, SiteConfig } from '../domain/types';
import { sha256 } from '../util/hash';

/** Version of the saved app state. Raise it when the shape of the data changes. */
export const STATE_VERSION = 13;

type Saved = Record<string, unknown>;
type SavedEvent = { at?: number; by?: string; status?: string; note?: string };
type SavedMrf = { status?: string; completedAt?: number; completedBy?: string; remarks?: string; history?: SavedEvent[] };

/**
 * Bring app state saved by an older version up to date.
 *
 * Version 2 added paid leave and the personal pay rate.
 * Version 3 made lunch end by itself after 30 minutes. A lunch that was saved
 * with no end, because the person had not punched back in yet, gets its
 * automatic end. Lunches that were punched back in from are left as recorded.
 * Version 4 built in the mine's paper forms: the one equipment checklist, the
 * pre shift exams and their area sheets, and the fields of the maintenance
 * request. A checklist signed on the earlier lines is kept as it was signed.
 * Version 5 gives a request that was completed before the form had its own
 * fields the date completed, completed by and remarks that are in its history,
 * so it stops counting days open. It also reloads a preview's sample data,
 * which moved to sample work areas that are not modelled on anyone's plant.
 * Version 6 made the company a setting: its name, state, logo and pay periods.
 * Saved settings get the company this build starts with (`company`).
 * Version 7 notes which version of each record the company's server has
 * (`synced`). A phone starts with none, so everything it holds is sent once
 * it can reach a server.
 * Version 8 made the clock-in site a setting, with no mine's location built
 * in. A saved site still on the pin that used to be built in takes the site
 * this build starts with (`site`), or none until a supervisor sets it. A site a
 * supervisor moved is kept.
 * Version 9 lets a phone connect to its company's server. It notes the company
 * the phone sends to (`connectedCompany`) and the company `synced` is about
 * (`syncedWith`), with the server account that joined it, and the last request
 * to join that waits for a supervisor (`joinAsked`). A phone starts connected
 * to none, so nothing is sent until someone signs in on it and joins their company.
 * Version 10 lets a connected phone receive the company's roster, fleet, area
 * sheets and settings (`receiving`, `src/domain/receive.ts`). A phone connected
 * before it starts reading them from the beginning; a supervisor's phone keeps
 * its powers until the company first answers who its sign-in is. A crew role
 * is never carried over: the first answer decides, and takes payroll IDs off.
 * Every record and what the server has of it stay as they were.
 * Version 11 gets a connected phone ready to receive every kind of record, not
 * only those four (`reads`, `wholeAt`, `keptFrom` and `unconfirmed` on
 * `receiving`). It reads again from the start under a new epoch: every kind
 * when it had read the four to the end, which it stays caught up on, so the
 * account on it stays open; the four first when it had not. Every shift,
 * turned-down punch, paid leave, checklist, use, exam and request that an older
 * build noted as sent is unconfirmed: those builds counted some of the
 * company's refusals as sent, so the note is no proof the company holds that
 * version. And a turned-down punch that an older build cut off the phone, past
 * the last 200, is no longer sent as taken off: the note of what the company
 * has of it goes, with its sent mark and its hold. Paid leave a supervisor took
 * off still goes as taken off. A phone never connected keeps nothing about
 * receiving, as before. One that left its company before it kept anything
 * about receiving still holds an older build's notes of what that company has.
 * When any is of those seven kinds, it starts receiving for that company as a
 * new phone does, with those notes unconfirmed, so that joined to the same
 * company again they are not read as proof.
 * Version 12 keeps whom a connected phone's sign-in is for as its company has
 * linked it (`person` and `personFrom` on `receiving`, from the roster row's
 * employee_id and person_from). A saved `receiving` starts with neither: the
 * next standing read gives them, and reads everything again once the company
 * has a link. Nothing else changes, and a phone that keeps nothing about
 * receiving still keeps nothing.
 * Version 13 keeps where each row a connected phone passed over is on the
 * company's list (`unreadableSeq` on `receiving`), so that a start reads them
 * again from just below the first of them, with every change after it, and no
 * window once the phone has read every kind. An older build did not keep it,
 * so the next start reads the rows it passed over again from the start, once.
 * It also keeps the epoch each was last passed over in (`unreadableIn`): one
 * that does not come in a read to its end that would have brought it, which
 * begins at or below it, leaves the list (src/domain/merge.ts). An older build
 * did not keep that either: −1, lower than any epoch, so the first such read
 * after it judges every row it lists. Nothing else changes, and a phone that
 * keeps nothing about receiving still keeps nothing.
 *
 * A build keeps every record that people entered. A preview that holds the
 * sample crew (`samples`) clears its "sample data loaded" marker instead, so
 * the samples are loaded again under the current rules; that also signs the
 * preview out. A preview with no sample crew is not one of those: what is saved
 * on the device is people's own punches and records, and it keeps them.
 */
/**
 * The pin every build had before the site was a setting, as a hash of
 * "lat,lng", so no mine's location is written here.
 */
const OLD_BUILT_IN_PIN = '8d87cf641bd4931e8b096f87c8add6cc9e11c774a996b25810bce875d50d1244';

const isSaved = (value: unknown): value is Saved => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The seven kinds of record a person makes: every kind but the four every phone works from. */
const MADE_KINDS: readonly string[] = SYNC_KINDS.filter((kind) => !(REFERENCE_KINDS as readonly string[]).includes(kind));

export function migratePersisted(
  saved: unknown,
  fromVersion: number,
  samples: boolean,
  company: Company,
  site: SiteConfig | null = null,
  oldPin: string = OLD_BUILT_IN_PIN,
): Saved {
  const state: Saved = saved && typeof saved === 'object' ? { ...(saved as Saved) } : {};
  if (fromVersion < 2) {
    state.leave = [];
    state.payRates = {};
  }
  if (fromVersion < 3 && Array.isArray(state.shifts)) {
    state.shifts = state.shifts.map((shift: { lunches?: Lunch[] }) =>
      Array.isArray(shift?.lunches) && shift.lunches.some((lunch) => !lunch.end)
        ? { ...shift, lunches: shift.lunches.map((lunch) => (lunch.end ? lunch : startedLunch(lunch.start))) }
        : shift,
    );
  }
  if (fromVersion < 4) {
    state.exams = [];
    // The build's own area sheets are added at start-up.
    state.areaSheets = [];
  }
  if (fromVersion < 5 && Array.isArray(state.mrfs)) {
    state.mrfs = state.mrfs.map((mrf: SavedMrf) => {
      if (mrf?.status !== 'completed' || mrf.completedAt != null || !Array.isArray(mrf.history)) return mrf;
      const done = [...mrf.history].reverse().find((entry) => entry?.status === 'completed');
      if (done?.at == null) return mrf;
      return { ...mrf, completedAt: done.at, completedBy: mrf.completedBy ?? done.by, remarks: mrf.remarks ?? done.note };
    });
  }
  if (fromVersion < 6 && state.settings && typeof state.settings === 'object' && !('company' in state.settings)) {
    state.settings = { ...(state.settings as Saved), company };
  }
  if (fromVersion < 7) {
    state.synced = {};
  }
  if (fromVersion < 8 && state.settings && typeof state.settings === 'object') {
    const saved = (state.settings as { site?: { center?: { lat?: number; lng?: number } } }).site;
    const pin = saved?.center;
    if (pin && sha256(`${pin.lat},${pin.lng}`) === oldPin) {
      state.settings = { ...(state.settings as Saved), site };
    }
  }
  if (fromVersion < 9) {
    state.connectedCompany = null;
    state.syncedWith = null;
    state.joinAsked = null;
  }
  if (fromVersion < 10) {
    const linked = state.connectedCompany as { id?: string; role?: string } | null | undefined;
    const company = (typeof state.syncedWith === 'string' && state.syncedWith) || linked?.id;
    state.receiving = linked && company ? freshReceiving(company, linked.role === 'supervisor' ? 'supervisor' : null) : null;
  }
  if (fromVersion < 11) {
    const synced = isSaved(state.synced) ? state.synced : {};
    // A turned-down punch an older build cut off the phone: its entry goes, so no deletion is sent for it.
    const here = new Set((Array.isArray(state.denied) ? state.denied : []).map((punch: { id?: unknown }) => `denied:${punch?.id}`));
    const cut = Object.keys(synced).filter((key) => key.startsWith('denied:') && !here.has(key));
    const without = (entries: unknown): Saved => {
      const left = { ...(isSaved(entries) ? entries : null) };
      for (const key of cut) delete left[key];
      return left;
    };
    const confirmed = cut.length ? without(synced) : synced;
    if (cut.length) state.synced = confirmed;
    const unconfirmed: Record<string, true> = {};
    for (const key of Object.keys(confirmed)) {
      if (MADE_KINDS.includes(key.slice(0, key.indexOf(':')))) unconfirmed[key] = true;
    }
    const r = state.receiving;
    if (isSaved(r)) {
      state.receiving = {
        ...r,
        epoch: (typeof r.epoch === 'number' ? r.epoch : 0) + 1,
        cursor: 0,
        // The four kinds read to the end: every kind next. Else the four first, as on a new phone.
        reads: r.caughtUpAt != null ? RECEIVE_READS : 1,
        wholeAt: null,
        keptFrom: null,
        unconfirmed,
        sent: without(r.sent),
        held: without(r.held),
      };
    } else if (typeof state.syncedWith === 'string' && state.syncedWith && Object.keys(unconfirmed).length) {
      // Notes of what that company has, and nothing kept about receiving: the phone left the company before version 10
      // (or joined it again and was closed before its first round). A receiving made when it next joins would start
      // with nothing unconfirmed, and every older note would read as proof. It starts here instead, as on a new phone,
      // with no role carried over.
      state.receiving = { ...freshReceiving(state.syncedWith), unconfirmed };
    }
  }
  if (fromVersion < 12 && isSaved(state.receiving)) {
    state.receiving = { ...state.receiving, person: null, personFrom: null };
  }
  if (fromVersion < 13 && isSaved(state.receiving)) {
    const passed: unknown[] = Array.isArray(state.receiving.unreadable) ? state.receiving.unreadable : [];
    state.receiving = {
      ...state.receiving,
      unreadableSeq: Object.fromEntries(passed.map((key) => [String(key), 0])),
      unreadableIn: Object.fromEntries(passed.map((key) => [String(key), -1])),
    };
  }
  if (fromVersion < STATE_VERSION && samples && 'seededAt' in state) {
    state.seededAt = null;
    state.session = null;
  }
  return state;
}
