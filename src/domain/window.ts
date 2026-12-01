import { fmtDate, fmtTime, startOfDay, startOfWeek } from '../util/format';
import { heldFromWords, type Receiving } from './receive';
import type { Settings } from './types';

/**
 * The window: how far back a phone joined to its company holds the crew's records.
 * It keeps other people's closed hours, checklists and exams from `Receiving.keptFrom`
 * on, and has all of those only once it has read every kind of record to the end
 * (`wholeAt`). Older ones stay on the office dashboard. A phone that is not joined to
 * a company now has no window: it holds everything it has.
 */

/**
 * Said on the time screens until the phone has first read every kind of record to the end, and knows where
 * its records of other people start.
 */
export const GETTING_RECORDS = 'Getting the crew’s records. Payroll may be missing hours until they come.';
/** The safety log's words for the same, of the checklists and exams. */
const SAFETY_GETTING_RECORDS = 'Getting the crew’s records. Checklists and exams may be missing until they come.';

/**
 * Whether a span of days starts before the phone's window. Hours are figured over whole workweeks
 * (`computeRange` starts at the workweek the span's first day falls in), so a span is held whole only when
 * that workweek is: a pay period can start inside the window and still be short of hours. The safety log
 * goes by the same test, since its Excel file lists the crew's time on site: one test, everywhere.
 */
export function beforeWindow(spanStart: number, weekStartsOn: number, keptFrom: number): boolean {
  return startOfWeek(spanStart, weekStartsOn) < keptFrom;
}

/** What the window is read from: the store, or any part of it that has these. */
export interface WindowState {
  connectedCompany: { id: string; name: string } | null;
  receiving: Pick<Receiving, 'company' | 'keptFrom' | 'wholeAt' | 'unreadable' | 'caughtUpAt'> | null;
  settings: Pick<Settings, 'workweekStartsOn'>;
}

/**
 * What the phone knows of receiving from the company it is joined to now, or null on a phone joined to no
 * company. The window speaks only on a joined phone: one with `connectedCompany` set. A phone that never
 * joined a company has none, and neither has one that left its company: what it knew of receiving stays in
 * the store, and is about a company it no longer reads. A joined phone's receiving counts only when it is of
 * that company; with none, the phone has read nothing of the crew's records yet, and knows neither where
 * they start nor that it has them all.
 */
function joinedNow({ connectedCompany, receiving }: WindowState): Pick<Receiving, 'keptFrom' | 'wholeAt' | 'unreadable' | 'caughtUpAt'> | null {
  if (!connectedCompany) return null;
  return receiving?.company === connectedCompany.id ? receiving : { keptFrom: null, wholeAt: null, unreadable: [], caughtUpAt: null };
}

/** The crew's time, which the time screens make their files of. */
const TIME_KINDS: readonly string[] = ['shift', 'denied', 'leave'];
/**
 * The crew's checklists, uses of units, exams and requests, which the safety log makes its files of, and their shifts:
 * its Excel file has a Time On Site sheet made from shifts.
 */
const SAFETY_KINDS: readonly string[] = ['inspection', 'opLog', 'exam', 'mrf', 'shift'];

/**
 * Whether the phone passed over a row of one of these kinds (`Receiving.unreadable`): a record of the crew's that
 * this version of the app could not read, so it does not hold them all, whatever the window. A key is `kind:id`.
 */
const passedOver = (unreadable: readonly string[], kinds: readonly string[]) => unreadable.some((key) => kinds.includes(key.split(':', 1)[0]));

/** Said while a record of those kinds could not be read here. In a browser the words speak of the browser, never the phone. */
const notReadWords = (web: boolean) =>
  web
    ? 'Some of the crew’s records could not be read in this browser. Reload the page; until then, the office dashboard has them all.'
    : 'Some of the crew’s records could not be read on this phone. Update the app; until then, the office dashboard has them all.';

/**
 * What a time screen says of a span whose hours the phone does not hold whole, or null where it does. While
 * there is something to say, no file with the crew's hours in it is made of the span: a payroll file from
 * part of the hours would be wrong. That holds whatever the company's time switch says.
 *
 * On a joined phone a null `keptFrom` is not known yet, never everything: the first full read brings other
 * people's closed hours only from the window on, and the trim that writes `keptFrom` comes after it. Until
 * both are known the phone is still getting the crew's records, and holds no span whole. Nor does it while it
 * holds a shift, a turned-down punch or paid leave it could not read: the office dashboard has them all.
 */
export function windowWords(state: WindowState, spanStart: number, web: boolean): string | null {
  const receiving = joinedNow(state);
  if (!receiving) return null;
  const { keptFrom, wholeAt, unreadable } = receiving;
  if (wholeAt == null || keptFrom == null) return GETTING_RECORDS;
  if (passedOver(unreadable, TIME_KINDS)) return notReadWords(web);
  return beforeWindow(spanStart, state.settings.workweekStartsOn, keptFrom) ? heldFromWords(keptFrom, web) : null;
}

/**
 * What the safety log says of a range whose checklists and exams the phone does not hold whole, or null where
 * it does. The same window holds other people's closed checklists and exams as their hours. While there is
 * something to say the safety log makes neither of its files: the PDF for an MSHA inspector says of itself
 * that it holds the records of its period, and the Excel safety log lists them all, so one made from part of
 * them would be handed over as the whole. Whether the company keeps time has nothing to do with it. The
 * office dashboard makes both files from the whole record. The same holds while the phone holds a checklist, a
 * use of a unit, an exam, a request or a shift it could not read (the Excel file's Time On Site sheet lists
 * shifts).
 *
 * These are the safety log's own words, written here and nowhere else. In a browser they speak of the browser,
 * never the phone.
 */
export function safetyWindowWords(state: WindowState, spanStart: number, web: boolean): string | null {
  const receiving = joinedNow(state);
  if (!receiving) return null;
  const { keptFrom, wholeAt, unreadable } = receiving;
  if (wholeAt == null || keptFrom == null) return SAFETY_GETTING_RECORDS;
  if (passedOver(unreadable, SAFETY_KINDS)) return notReadWords(web);
  if (!beforeWindow(spanStart, state.settings.workweekStartsOn, keptFrom)) return null;
  return `This ${web ? 'browser' : 'phone'} holds the crew’s checklists and exams from ${fmtDate(keptFrom)}. Older ones are on the office dashboard.`;
}

/**
 * How old the last catch-up (`Receiving.caughtUpAt`) may be before the time screens and the safety log say when the
 * crew's records last came. Rounds run every five minutes while the app is open, so 15 minutes is several missed.
 */
export const STALE_AFTER_MS = 15 * 60_000;

/**
 * When the crew's records last came to a phone joined to its company, said beside the files of the time screens and
 * the safety log once that was more than 15 minutes before `now` (STALE_AFTER_MS), or null. It is a warning, not a
 * hold: the files are still made, of what the phone has, and records made on other phones since then are not in
 * them. When it was not today, the day is said too. While the phone is still getting the crew's records, by the
 * window's own test (no `wholeAt` or no `keptFrom`), it says nothing, and the window's words, that it is getting them,
 * stand alone. The last catch-up (`caughtUpAt`) is the last empty page of any read, the four kinds' too: until a read
 * of every kind has ended, it may be of the roster, fleet and sheets alone, with none of the crew's time, checklists or
 * exams. In a browser the words speak of the browser, never the phone.
 */
export function lastCameWords(state: WindowState, now: number, web: boolean): string | null {
  const receiving = joinedNow(state);
  if (!receiving || receiving.wholeAt == null || receiving.keptFrom == null) return null;
  const { caughtUpAt } = receiving;
  if (caughtUpAt == null || now - caughtUpAt <= STALE_AFTER_MS) return null;
  const when = startOfDay(caughtUpAt) === startOfDay(now) ? `at ${fmtTime(caughtUpAt)}` : `on ${fmtDate(caughtUpAt)} at ${fmtTime(caughtUpAt)}`;
  return `The crew’s records last came ${when}. Records made on other phones since then are not ${web ? 'in this browser' : 'on this phone'} yet.`;
}

/** Said while MineMuster has stopped for the company: the server refuses its reads, so no more of the crew's records come. */
const stoppedWords = (company: string, web: boolean) =>
  `MineMuster has stopped for ${company}, so no more of the crew’s records come to this ${web ? 'browser' : 'phone'}.`;

/** What a screen says beside its files of the crew's records, in the order it says it, and whether it holds them back. */
export interface BesideFiles {
  said: string[];
  /** The files are not made. */
  held: boolean;
}

const spoken = (said: (string | null)[]): string[] => said.filter((words): words is string => words !== null);

/**
 * What a time screen (Payroll, one person's hours, the Time log) says beside its files of the span from `spanStart`, in
 * order, and whether it holds them back. While MineMuster has stopped for the company (`stopped`: the sync status's
 * trouble is 'closed') on a phone joined to it, that comes first, in place of "Getting the crew's records…", since no
 * more come; then when the crew's records last came, once that was over 15 minutes ago (lastCameWords); then the
 * window's own words. The files are made or held exactly as the window says (windowWords).
 */
export function besideTimeFiles(state: WindowState, spanStart: number, now: number, web: boolean, stopped: boolean): BesideFiles {
  const windowSaid = windowWords(state, spanStart, web);
  const stop = stopped && state.connectedCompany ? stoppedWords(state.connectedCompany.name, web) : null;
  return { said: spoken([stop, lastCameWords(state, now, web), (stop && windowSaid === GETTING_RECORDS) ? null : windowSaid]), held: windowSaid !== null };
}

/**
 * What the safety log says beside its two files, the Excel safety log and the PDF for an MSHA inspector, of the range
 * from `spanStart`, in order, and whether it holds them back. While MineMuster has stopped for the company on a phone
 * joined to it, the public terms promise that a supervisor's phone can still make both from its records: so it makes
 * them from the records the phone holds, whatever the window says, and says so first; when the crew's records last
 * came, and the window's own words, follow, but not that the crew's records are on their way, since no more come.
 * Otherwise it says when they last came, once that was over 15 minutes ago, then the window's own words, and holds the
 * files as the window says (safetyWindowWords).
 */
export function besideSafetyFiles(state: WindowState, spanStart: number, now: number, web: boolean, stopped: boolean): BesideFiles {
  const windowSaid = safetyWindowWords(state, spanStart, web);
  const lastCame = lastCameWords(state, now, web);
  if (stopped && state.connectedCompany) {
    const stop = `${stoppedWords(state.connectedCompany.name, web)} These files hold what this ${web ? 'browser' : 'phone'} has.`;
    return { said: spoken([stop, lastCame, windowSaid === SAFETY_GETTING_RECORDS ? null : windowSaid]), held: false };
  }
  return { said: spoken([lastCame, windowSaid]), held: windowSaid !== null };
}

/** Said on My hours while the person's own records may still be on their way. */
const GETTING_YOUR_RECORDS = 'Getting your records. Hours may be missing until they come.';

/**
 * What My hours says above its totals and the pay estimate on a phone joined to its company whose read of every kind
 * of record has not yet been whole (`Receiving.wholeAt` null), or null. A person who signs in again, or on a new
 * phone, gets their own shifts and paid leave back with that read, so until it is whole their hours may be short. A
 * phone that never joined a company, and one that left its company, say nothing: they hold all they have.
 */
export function ownHoursWords(state: WindowState): string | null {
  const receiving = joinedNow(state);
  return receiving && receiving.wholeAt == null ? GETTING_YOUR_RECORDS : null;
}
