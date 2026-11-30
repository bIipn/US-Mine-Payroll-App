import type { Inspection, Mrf } from './types';

/**
 * What is still open across the company. Every build carries this module. The
 * phones' keep window (src/domain/keep.ts) decides "open" by it now; the office
 * dashboard's open Bad Orders (Task 13) and the server's read,
 * read_company_records (Task 5), will use the same rule
 * (docs/superpowers/plans/2026-11-30-records-reach-phones.md).
 *
 * Pure: no store, no React Native.
 */

/**
 * Whether an equipment checklist still has a Bad Order that is not corrected: it
 * has a Bad Order, and the maintenance request its mrfId names is not completed
 * with a date completed. One sent on no request, or on a request the list does
 * not hold, is open. The one rule for an open checklist: a phone keeps such a
 * checklist whatever its age, and the server's read will send it.
 */
export function badOrderOpen(inspection: Inspection, mrfs: readonly Mrf[]): boolean {
  if (!inspection.answers.some((a) => a.answer === 'bo')) return false;
  const mrf = inspection.mrfId ? mrfs.find((m) => m.id === inspection.mrfId) : undefined;
  return !(mrf?.status === 'completed' && mrf.completedAt != null);
}
