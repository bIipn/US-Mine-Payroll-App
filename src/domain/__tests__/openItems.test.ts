import { badOrderOpen } from '../openItems';
import type { Inspection, InspectionAnswer, Mrf } from '../types';

const DAY = 86_400_000;
const MIN = 60_000;
const SIGNED = new Date(2026, 10, 29, 6, 30).getTime();

const ok: InspectionAnswer = { itemId: 'tires', answer: 'ok' };
const na: InspectionAnswer = { itemId: 'bed_condition', answer: 'na' };
const badOrder: InspectionAnswer = { itemId: 'lights', answer: 'bo', note: 'Left headlight out.' };

/** Bo Lark's equipment checklist, signed with these answers, sent on the request mrfId names when it names one. */
function checklist(answers: InspectionAnswer[], mrfId?: string): Inspection {
  return {
    id: 'in_bo_1',
    equipmentId: 'eq_t14',
    category: 'haul_truck',
    employeeId: 'emp_bo',
    templateId: 'operator_equipment_checklist',
    templateVersion: 1,
    startedAt: SIGNED - 6 * MIN,
    submittedAt: SIGNED,
    meter: 1200,
    answers,
    result: answers.some((a) => a.answer === 'bo') ? 'defect' : 'pass',
    ...(mrfId ? { mrfId } : null),
  };
}

/** The request Ana Diaz made from that checklist, as createMrf makes it. */
const asked: Mrf = {
  id: 'mrf_ana_1',
  number: 1101,
  requestedBy: 'emp_ana',
  createdAt: SIGNED + 10 * MIN,
  equipmentId: 'eq_t14',
  description: 'Left headlight out.',
  priority: 'routine',
  items: [{ label: 'Lights', note: 'Left headlight out.' }],
  taggedOut: false,
  inspectionId: 'in_bo_1',
  status: 'open',
  history: [{ at: SIGNED + 10 * MIN, by: 'emp_ana', status: 'open' }],
};
const started: Mrf = {
  ...asked,
  assignedTo: 'emp_lee',
  status: 'in_progress',
  history: [...asked.history, { at: SIGNED + DAY, by: 'emp_lee', status: 'in_progress' }],
};
/** Completed as completeMrf writes it: the status, the date completed, who did the work and the remarks. */
const done: Mrf = {
  ...started,
  status: 'completed',
  completedAt: SIGNED + 2 * DAY,
  completedBy: 'emp_lee',
  remarks: 'Headlight replaced.',
  history: [...started.history, { at: SIGNED + 2 * DAY, by: 'emp_lee', status: 'completed', note: 'Headlight replaced.' }],
};

describe('badOrderOpen', () => {
  it('badOrderOpen: a checklist with a Bad Order is open until the request its mrfId names is completed with a date', () => {
    const withBadOrder = checklist([ok, badOrder, na], 'mrf_ana_1');

    // No Bad Order on it: nothing open, whatever any request says.
    expect(badOrderOpen(checklist([ok, na]), [])).toBe(false);
    expect(badOrderOpen(checklist([ok, na], 'mrf_ana_1'), [asked])).toBe(false);

    // A Bad Order sent on no request, or on one the list does not hold: open.
    expect(badOrderOpen(checklist([ok, badOrder, na]), [done])).toBe(true);
    expect(badOrderOpen(withBadOrder, [])).toBe(true);
    expect(badOrderOpen(withBadOrder, [{ ...done, id: 'mrf_other' }])).toBe(true);

    // Its request open, or with work started: open.
    expect(badOrderOpen(withBadOrder, [asked])).toBe(true);
    expect(badOrderOpen(withBadOrder, [started])).toBe(true);

    // Completed with a date completed: corrected, wherever it is in the list.
    expect(badOrderOpen(withBadOrder, [done])).toBe(false);
    expect(badOrderOpen(withBadOrder, [{ ...asked, id: 'mrf_other' }, done])).toBe(false);

    // Marked completed with no date completed, or dated and not marked completed: still open.
    const { completedAt: _date, ...undated } = done;
    expect(badOrderOpen(withBadOrder, [undated])).toBe(true);
    expect(badOrderOpen(withBadOrder, [{ ...done, status: 'in_progress' }])).toBe(true);
  });
});
