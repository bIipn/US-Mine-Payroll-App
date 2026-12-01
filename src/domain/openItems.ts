import { checklistSignedOn, findItem, isHazard, onTheCard } from './templates';
import type { Equipment, Inspection, InspectionAnswer, Mrf } from './types';

/**
 * What is still open across the company. Every build carries this module, and
 * both sides run it: the phones' keep window (src/domain/keep.ts) and the Crew
 * board decide "open" by it, and so does the office dashboard, which takes
 * these rules through dashboard/src/lib/overview.ts. The server's read,
 * read_company_records, uses the same rule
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

/** One Bad Order on an equipment checklist that is not corrected yet. */
export interface OpenBadOrder {
  key: string;
  inspection: Inspection;
  answer: InspectionAnswer;
  /** The line of the card, or "Earlier checklist" for one made before the card. */
  label: string;
  unit?: Equipment;
  mrf?: Mrf;
  /** A safety item, or one the operator marked unsafe: the unit is red tagged. */
  hazard: boolean;
}

/**
 * Each Bad Order on an equipment checklist that is not corrected yet, by
 * `badOrderOpen`: its maintenance request is not completed, or it was never
 * sent on one. A hazard first, then the newest. The same rule as the PDF for
 * an inspector, so the two always agree.
 */
export function openBadOrders(data: { inspections: readonly Inspection[]; equipment: readonly Equipment[]; mrfs: readonly Mrf[] }): OpenBadOrder[] {
  const unitOf = new Map(data.equipment.map((e) => [e.id, e]));
  return data.inspections
    .filter((inspection) => badOrderOpen(inspection, data.mrfs))
    .flatMap((inspection) => {
      // The request badOrderOpen went by: the first in the list with that id.
      const mrf = inspection.mrfId ? data.mrfs.find((m) => m.id === inspection.mrfId) : undefined;
      const unit = unitOf.get(inspection.equipmentId);
      const template = checklistSignedOn(inspection, unit);
      const earlier = !onTheCard(inspection);
      return inspection.answers
        .filter((a) => a.answer === 'bo')
        .map((answer): OpenBadOrder => ({
          key: `${inspection.id}:${answer.itemId}`,
          inspection,
          answer,
          label: earlier ? 'Earlier checklist' : (findItem(template, answer.itemId)?.label ?? answer.itemId),
          unit,
          mrf,
          hazard: earlier ? inspection.result === 'bad_order' : isHazard(template, answer),
        }));
    })
    .sort((a, b) => Number(b.hazard) - Number(a.hazard) || b.inspection.submittedAt - a.inspection.submittedAt);
}

/**
 * Request numbers given to more than one request. Each phone numbers its own
 * requests from its own count, so two phones can give out the same number.
 */
export function repeatedNumbers(mrfs: readonly Mrf[]): Map<number, Mrf[]> {
  const byNumber = new Map<number, Mrf[]>();
  for (const m of mrfs) byNumber.set(m.number, [...(byNumber.get(m.number) ?? []), m]);
  return new Map([...byNumber].filter(([, list]) => list.length > 1).sort((a, b) => a[0] - b[0]));
}
