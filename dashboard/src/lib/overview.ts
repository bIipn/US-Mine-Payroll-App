import { openFindings, type Finding } from '@app/domain/areaExam';
import { openBadOrders, type OpenBadOrder } from '@app/domain/openItems';
import type { AreaExam, Equipment, Inspection, Mrf, MrfPriority } from '@app/domain/types';
import { addDays, DAY, startOfDay } from '@app/util/format';

import type { Shaped } from './records';

/**
 * What is open across the company, and what came in today: the board a
 * supervisor reads first. A danger comes ahead of anything else that is open.
 */

// The open Bad Orders on equipment checklists, and the request numbers given out twice, are the app's own
// rules (src/domain/openItems.ts), so a supervisor's phone and these pages list the same ones.
export { openBadOrders, repeatedNumbers, type OpenBadOrder } from '@app/domain/openItems';

const PRIORITY_ORDER: Record<MrfPriority, number> = { safety: 0, high: 1, routine: 2 };

/** Requests not completed: safety first, then high, then routine, oldest first within each. */
export function openRequests(mrfs: Mrf[]): Mrf[] {
  return mrfs
    .filter((m) => m.status !== 'completed')
    .sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || a.createdAt - b.createdAt);
}

/**
 * Units with a red tag on them now, and units with a defect reported that still run.
 *
 * On a phone a unit's status follows its own open requests (statusFromMrfs in the
 * app's store): an open request that red tagged it keeps it out of service, any
 * other open request marks a defect. On the server each unit is whichever copy a
 * phone sent last, and a phone that never heard of the red tag sends its copy as
 * ready. So here the unit is red tagged when its stored status says so or when an
 * open red-tag request names it, and the same for a defect: a red tag is never
 * dropped because another phone's copy of the unit is older.
 */
export function unitsDown(equipment: Equipment[], mrfs: Mrf[] = []): { redTagged: Equipment[]; defect: Equipment[] } {
  const byUnit = (a: Equipment, b: Equipment) => a.unit.localeCompare(b.unit, undefined, { numeric: true });
  const open = mrfs.filter((m) => m.status !== 'completed' && m.equipmentId);
  const tagged = new Set(open.filter((m) => m.taggedOut).map((m) => m.equipmentId));
  const asked = new Set(open.map((m) => m.equipmentId));
  const isTagged = (e: Equipment) => e.status === 'out_of_service' || tagged.has(e.id);
  return {
    redTagged: equipment.filter(isTagged).sort(byUnit),
    defect: equipment.filter((e) => !isTagged(e) && (e.status === 'defect' || asked.has(e.id))).sort(byUnit),
  };
}

export interface RedTagSource {
  /** When the tag went on, as far as the records say. */
  at?: number;
  /** The equipment checklist that put it on, when there is one. */
  inspectionId?: string;
  /** The open request that keeps it on. */
  mrfId?: string;
}

/**
 * What keeps a red tag on a unit: its newest open red-tag request, with the
 * checklist it came from when it came from one; or, with no such request, the
 * newest Bad Order checklist on the unit that is not corrected yet. A checklist
 * whose request was completed took its tag off with it, so it is never the one.
 */
export function redTagSource(unit: Equipment, data: Pick<Shaped['data'], 'inspections' | 'mrfs'>): RedTagSource {
  const request = data.mrfs
    .filter((m) => m.equipmentId === unit.id && m.taggedOut && m.status !== 'completed')
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (request) {
    const from = request.inspectionId ? data.inspections.find((i) => i.id === request.inspectionId) : undefined;
    return { at: request.createdAt, mrfId: request.id, ...(from ? { inspectionId: from.id } : null) };
  }
  const mrfOf = new Map(data.mrfs.map((m) => [m.id, m]));
  const check = data.inspections
    .filter((i) => i.equipmentId === unit.id && i.result === 'bad_order' && (!i.mrfId || mrfOf.get(i.mrfId)?.status !== 'completed'))
    .sort((a, b) => b.submittedAt - a.submittedAt)[0];
  return check ? { at: check.submittedAt, inspectionId: check.id, ...(check.mrfId ? { mrfId: check.mrfId } : null) } : {};
}

/**
 * Days between two moments, to a tenth, as the safety log's "Days open" column
 * counts them, so the pages and the workbook give the same figure.
 */
export function daysOpen(from: number, to: number): number {
  return Math.max(0, Math.round(((to - from) / DAY) * 10) / 10);
}

export const fmtDays = (days: number) => days.toFixed(1);

export interface Board {
  badOrders: OpenBadOrder[];
  redTagged: Equipment[];
  defect: Equipment[];
  /** Conditions from pre shift exams with no date fixed: any danger first. */
  conditions: Finding[];
  dangers: Finding[];
  requests: Mrf[];
  today: { inspections: Inspection[]; exams: AreaExam[] };
}

export function board(shaped: Pick<Shaped, 'data'>, now: number): Board {
  const { data } = shaped;
  const from = startOfDay(now);
  const to = addDays(from, 1);
  const conditions = openFindings(data.exams);
  return {
    badOrders: openBadOrders(data),
    ...unitsDown(data.equipment, data.mrfs),
    conditions,
    dangers: conditions.filter((f) => f.danger),
    requests: openRequests(data.mrfs),
    today: {
      inspections: data.inspections.filter((i) => i.submittedAt >= from && i.submittedAt < to).sort((a, b) => b.submittedAt - a.submittedAt),
      exams: data.exams.filter((x) => x.submittedAt >= from && x.submittedAt < to).sort((a, b) => b.submittedAt - a.submittedAt),
    },
  };
}

/** The days that have any checklist or exam, newest first, with how many of each. */
export function recordDays(data: Pick<Shaped['data'], 'inspections' | 'exams'>): { day: number; checklists: number; exams: number }[] {
  const days = new Map<number, { day: number; checklists: number; exams: number }>();
  const at = (t: number) => {
    const day = startOfDay(t);
    let entry = days.get(day);
    if (!entry) days.set(day, (entry = { day, checklists: 0, exams: 0 }));
    return entry;
  };
  for (const i of data.inspections) at(i.submittedAt).checklists += 1;
  for (const x of data.exams) at(x.submittedAt).exams += 1;
  return [...days.values()].sort((a, b) => b.day - a.day);
}
