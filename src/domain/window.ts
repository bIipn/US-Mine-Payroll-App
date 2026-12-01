import { fmtDate, startOfWeek } from '../util/format';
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
  connectedCompany: { id: string } | null;
  receiving: Pick<Receiving, 'company' | 'keptFrom' | 'wholeAt' | 'unreadable'> | null;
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
function joinedNow({ connectedCompany, receiving }: WindowState): Pick<Receiving, 'keptFrom' | 'wholeAt' | 'unreadable'> | null {
  if (!connectedCompany) return null;
  return receiving?.company === connectedCompany.id ? receiving : { keptFrom: null, wholeAt: null, unreadable: [] };
}

/** The crew's time, which the time screens make their files of. */
const TIME_KINDS: readonly string[] = ['shift', 'denied', 'leave'];
/** The crew's checklists, uses of units, exams and requests, which the safety log makes its files of. */
const SAFETY_KINDS: readonly string[] = ['inspection', 'opLog', 'exam', 'mrf'];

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
 * use of a unit, an exam or a request it could not read.
 *
 * These are the safety log's own words, written here and nowhere else. In a browser they speak of the browser,
 * never the phone.
 */
export function safetyWindowWords(state: WindowState, spanStart: number, web: boolean): string | null {
  const receiving = joinedNow(state);
  if (!receiving) return null;
  const { keptFrom, wholeAt, unreadable } = receiving;
  if (wholeAt == null || keptFrom == null) return 'Getting the crew’s records. Checklists and exams may be missing until they come.';
  if (passedOver(unreadable, SAFETY_KINDS)) return notReadWords(web);
  if (!beforeWindow(spanStart, state.settings.workweekStartsOn, keptFrom)) return null;
  return `This ${web ? 'browser' : 'phone'} holds the crew’s checklists and exams from ${fmtDate(keptFrom)}. Older ones are on the office dashboard.`;
}
