import { startOfWeek } from '../util/format';
import { keepsTime } from './company';
import { heldFromWords, type Receiving } from './receive';
import type { Settings } from './types';

/**
 * The window: how far back a phone joined to its company holds the crew's time.
 * It keeps other people's closed hours from `Receiving.keptFrom` on, and has all
 * of those only once it has read every kind of record to the end (`wholeAt`).
 * Older hours stay on the office dashboard. A phone that never joined a company
 * has no window: it holds everything it has.
 */

/**
 * Said on the time screens until the phone has first read every kind of record to the end, and knows where
 * its records of other people start.
 */
export const GETTING_RECORDS = 'Getting the crew’s records. Payroll may be missing hours until they come.';

/**
 * Whether a span of days starts before the phone's window. Hours are figured over whole workweeks
 * (`computeRange` starts at the workweek the span's first day falls in), so a span is held whole only when
 * that workweek is: a pay period can start inside the window and still be short of hours.
 */
export function beforeWindow(spanStart: number, weekStartsOn: number, keptFrom: number): boolean {
  return startOfWeek(spanStart, weekStartsOn) < keptFrom;
}

/** What the window is read from: the store, or any part of it that has these. */
export interface WindowState {
  receiving: Pick<Receiving, 'keptFrom' | 'wholeAt'> | null;
  settings: Pick<Settings, 'company' | 'workweekStartsOn'>;
}

/**
 * What a screen says of a span whose hours the phone does not hold whole, or null where it does. While
 * there is something to say, no file with the crew's hours in it is made of the span: a payroll file from
 * part of the hours would be wrong. A company that keeps no time in the app has no hours to speak of.
 *
 * On a joined phone a null `keptFrom` is not known yet, never everything: the first full read brings other
 * people's closed hours only from the window on, and the trim that writes `keptFrom` comes after it. Until
 * both are known the phone is still getting the crew's records, and holds no span whole.
 */
export function windowWords(state: WindowState, spanStart: number, web: boolean): string | null {
  const { receiving, settings } = state;
  if (!receiving || !keepsTime(settings.company)) return null;
  const { keptFrom, wholeAt } = receiving;
  if (wholeAt == null || keptFrom == null) return GETTING_RECORDS;
  return beforeWindow(spanStart, settings.workweekStartsOn, keptFrom) ? heldFromWords(keptFrom, web) : null;
}
