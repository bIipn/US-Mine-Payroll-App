import { buildDemoData } from '../../store/seed';
import { badOrderOpen, openBadOrders, repeatedNumbers } from '../openItems';
import type { Equipment, Inspection, InspectionAnswer, Mrf } from '../types';

const DAY = 86_400_000;
const MIN = 60_000;
const SIGNED = new Date(2026, 10, 29, 6, 30).getTime();

const ok: InspectionAnswer = { itemId: 'tires', answer: 'ok' };
const na: InspectionAnswer = { itemId: 'bed_condition', answer: 'na' };
const badOrder: InspectionAnswer = { itemId: 'lights', answer: 'bo', note: 'Left headlight out.' };

/** Bo Lark's equipment checklist, signed with these answers, sent on the request mrfId names when it names one. */
function checklist(answers: InspectionAnswer[], mrfId?: string, over: Partial<Inspection> = {}): Inspection {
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
    ...over,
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

const T14: Equipment = { id: 'eq_t14', unit: 'T-14', category: 'haul_truck', make: 'Made-up', model: 'HX 40', status: 'defect', meter: 1200, meterUnit: 'hrs' };
const L5: Equipment = { id: 'eq_l5', unit: 'L-5', category: 'loader', make: 'Made-up', model: 'LX 1', status: 'out_of_service', meter: 400, meterUnit: 'hrs' };
/** A safety line of the card: a Bad Order on it red tags the unit. */
const steering: InspectionAnswer = { itemId: 'steering', answer: 'bo', note: 'Loose, pulls left.' };
/** Not a safety line, but the operator marked it unsafe to run with. */
const unsafeTire: InspectionAnswer = { itemId: 'tires', answer: 'bo', note: 'Sidewall cut to the cord.', hazard: true };
const leak: InspectionAnswer = { itemId: 'hyd_cyl_hoses', answer: 'bo', note: 'Hose weeping at the boom.' };
/** The request with another id, for another checklist. */
const request = (id: string, from: Mrf, over: Partial<Mrf> = {}): Mrf => ({ ...from, id, ...over });

/**
 * Checklists from several phones, in every state a Bad Order can be in: none on it, sent on no request,
 * on a request this list does not hold, on one that is open, started, completed with a date, marked
 * completed with no date or dated and not completed, signed before the card was built in, and signed on a
 * unit since taken out of the fleet.
 */
function everyCase(): { inspections: Inspection[]; equipment: Equipment[]; mrfs: Mrf[] } {
  const { completedAt: _date, ...undated } = done;
  return {
    equipment: [T14, L5],
    mrfs: [
      request('mrf_open', asked),
      request('mrf_started', started),
      request('mrf_done', done),
      request('mrf_undated', undated),
      request('mrf_dated', done, { status: 'in_progress' }),
    ],
    inspections: [
      checklist([ok, na], undefined, { id: 'in_clean' }),
      checklist([ok, na], 'mrf_open', { id: 'in_clean_sent' }),
      checklist([ok, badOrder], undefined, { id: 'in_unsent', submittedAt: SIGNED + 1 * MIN }),
      checklist([badOrder], 'mrf_elsewhere', { id: 'in_not_held', submittedAt: SIGNED + 2 * MIN }),
      checklist([badOrder, leak], 'mrf_open', { id: 'in_open', submittedAt: SIGNED + 3 * MIN }),
      checklist([badOrder], 'mrf_started', { id: 'in_started', submittedAt: SIGNED + 4 * MIN }),
      checklist([badOrder, steering], 'mrf_done', { id: 'in_done', submittedAt: SIGNED + 5 * MIN, result: 'bad_order' }),
      checklist([badOrder], 'mrf_undated', { id: 'in_undated', submittedAt: SIGNED + 6 * MIN }),
      checklist([badOrder], 'mrf_dated', { id: 'in_dated', submittedAt: SIGNED + 7 * MIN }),
      // Ana Diaz's, on the loader: a safety line, signed before any of the others.
      checklist([steering, ok], undefined, { id: 'in_steering', equipmentId: 'eq_l5', category: 'loader', employeeId: 'emp_ana', submittedAt: SIGNED - DAY, result: 'bad_order' }),
      checklist([unsafeTire], 'mrf_open', { id: 'in_unsafe', employeeId: 'emp_lee', submittedAt: SIGNED - 2 * DAY, result: 'bad_order' }),
      // Signed before the card was built in: its answers are not the card's lines.
      checklist([{ itemId: 'old_brake_line', answer: 'bo', note: 'Brake pedal soft.' }], undefined, {
        id: 'in_earlier', templateId: 'pre_op_v0', submittedAt: SIGNED - 3 * DAY, result: 'bad_order',
      }),
      // The unit has since been taken out of the fleet. The checklist keeps the type it was signed on.
      checklist([leak], undefined, { id: 'in_gone_unit', equipmentId: 'eq_gone', category: 'excavator', submittedAt: SIGNED - 4 * DAY }),
    ],
  };
}

describe('openBadOrders', () => {
  it('openBadOrders lists each Bad Order whose request is not completed, a hazard first', () => {
    const data = everyCase();
    const open = openBadOrders(data);

    // A hazard first, the newest first within each: a safety line, one marked unsafe, an earlier checklist that red tagged.
    expect(open.map((b) => [b.key, b.label, b.hazard, b.unit?.unit, b.mrf?.id])).toEqual([
      ['in_steering:steering', 'Steering', true, 'L-5', undefined],
      ['in_unsafe:tires', 'Tires/nuts / pressure', true, 'T-14', 'mrf_open'],
      ['in_earlier:old_brake_line', 'Earlier checklist', true, 'T-14', undefined],
      ['in_dated:lights', 'Lights', false, 'T-14', 'mrf_dated'],
      ['in_undated:lights', 'Lights', false, 'T-14', 'mrf_undated'],
      ['in_started:lights', 'Lights', false, 'T-14', 'mrf_started'],
      ['in_open:lights', 'Lights', false, 'T-14', 'mrf_open'],
      ['in_open:hyd_cyl_hoses', 'Hyd. cyl/hoses', false, 'T-14', 'mrf_open'],
      ['in_not_held:lights', 'Lights', false, 'T-14', undefined],
      ['in_unsent:lights', 'Lights', false, 'T-14', undefined],
      ['in_gone_unit:hyd_cyl_hoses', 'Hyd. cyl/hoses', false, undefined, undefined],
    ]);

    // Each carries its checklist and the answer as signed, for the row that shows it.
    const first = open[0];
    expect(first.inspection).toBe(data.inspections.find((i) => i.id === 'in_steering'));
    expect(first.answer).toEqual(steering);

    // The one whose request is completed with a date is corrected: none of its Bad Orders is listed, a safety line included.
    expect(open.some((b) => b.inspection.id === 'in_done')).toBe(false);
    // With that request not in the list, the same checklist is open, its safety line first.
    expect(openBadOrders({ ...data, mrfs: [] }).filter((b) => b.inspection.id === 'in_done').map((b) => [b.key, b.hazard])).toEqual([
      ['in_done:steering', true],
      ['in_done:lights', false],
    ]);
    expect(openBadOrders({ inspections: [], equipment: [], mrfs: data.mrfs })).toEqual([]);
  });

  it('badOrderOpen and openBadOrders agree on every checklist', () => {
    const agree = (data: { inspections: readonly Inspection[]; equipment: readonly Equipment[]; mrfs: readonly Mrf[] }) => {
      const listed = openBadOrders(data);
      let open = 0;
      for (const inspection of data.inspections) {
        const mine = listed.filter((b) => b.inspection === inspection);
        const badOrders = inspection.answers.filter((a) => a.answer === 'bo');
        // Open by the one rule: every Bad Order on it is listed, once, a hazard first. Not open: none of them is.
        const expected = badOrderOpen(inspection, data.mrfs) ? badOrders : [];
        expect(mine).toHaveLength(expected.length);
        expect(new Set(mine.map((b) => b.answer))).toEqual(new Set(expected));
        if (mine.length) open += 1;
      }
      // Nothing is listed that is on no checklist.
      expect(listed.every((b) => data.inspections.includes(b.inspection))).toBe(true);
      return { open, checklists: data.inspections.length };
    };

    // Every state a Bad Order can be in.
    expect(agree(everyCase())).toEqual({ open: 10, checklists: 13 });
    // One request id twice in a list, which neither a phone nor the office holds: both rules go by the first of the two.
    const twice = { ...everyCase(), mrfs: [request('mrf_open', done), request('mrf_open', asked)] };
    expect(badOrderOpen(twice.inspections.find((i) => i.id === 'in_open')!, twice.mrfs)).toBe(false);
    expect(openBadOrders(twice).some((b) => b.inspection.id === 'in_open')).toBe(false);
    agree(twice);
    // The sample crew's records: some corrected, some not.
    const sample = agree(buildDemoData(SIGNED));
    expect(sample.open).toBeGreaterThan(0);
    expect(sample.open).toBeLessThan(sample.checklists);
  });
});

describe('repeatedNumbers', () => {
  it('repeatedNumbers finds a request number given out twice', () => {
    // Each phone numbers its own requests, so Ana Diaz's phone and Lee Park's can both give out 1101.
    const fromLee = request('mrf_lee_1', asked, { requestedBy: 'emp_lee', createdAt: SIGNED + 20 * MIN });
    const other = request('mrf_ana_2', asked, { number: 1102 });
    const third = request('mrf_bo_1', asked, { requestedBy: 'emp_bo', number: 1099 });
    const fourth = request('mrf_bo_2', asked, { requestedBy: 'emp_bo', number: 1099, status: 'completed', completedAt: SIGNED + DAY });

    const repeated = repeatedNumbers([asked, other, fromLee, third, fourth]);
    // Only the numbers given out more than once, the lowest first, each with its requests in the list's order.
    expect([...repeated.keys()]).toEqual([1099, 1101]);
    expect(repeated.get(1101)!.map((m) => m.id)).toEqual(['mrf_ana_1', 'mrf_lee_1']);
    expect(repeated.get(1099)!.map((m) => m.id)).toEqual(['mrf_bo_1', 'mrf_bo_2']);
    expect(repeated.has(1102)).toBe(false);

    expect(repeatedNumbers([asked, other]).size).toBe(0);
    expect(repeatedNumbers([]).size).toBe(0);
  });
});
