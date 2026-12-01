import fixture from './fixtures/onTop.json';
import { AREA_CONDITIONS, withFix, withMrf } from '../areaExam';
import type { TimedKind } from '../keep';
import { onTop, type OnTopContext } from '../onTop';
import { problemWith } from '../recordShape';
import { CA_RULES, LUNCH_MS, lunchEndAt, punchAt, startedLunch } from '../time';
import type {
  AreaExam,
  DeniedPunch,
  ExamFix,
  GeoStamp,
  Inspection,
  LeaveEntry,
  MealNote,
  Mrf,
  OperatingLog,
  Punch,
  Shift,
  ShiftEdit,
} from '../types';
import { HOUR, MIN, fmtDate, fmtMeter, fmtTime } from '../../util/format';
import { seededRandom } from '../../util/hash';

// ---- The fixture, and the phones that read it -------------------------------------------------------------

type Rec = Record<string, unknown> & { id: string };
interface OnTopCase {
  name: string;
  kind: TimedKind;
  /** What the server must hold first: the request that backs a pointer or a date fixed, say. */
  with?: { kind: TimedKind; id: string; record: Rec }[];
  theirs: Rec;
  mine: Rec;
  ctx: { me: string | null; supervisor: boolean };
  result: { record: Rec; words: string[] };
  sender: 'supervisor' | 'crew' | 'maker';
}
const FIXTURE = fixture as unknown as { about: string; names: Record<string, string>; units: Record<string, string>; cases: OnTopCase[] };

/**
 * The phone of `me`, with nobody else signed in on it: its own people are `me` alone. It names people and units as
 * the fixture does; an id it lacks shows as ?<id>, so a gap is a word that differs.
 */
function reader(me: string | null, supervisor: boolean): OnTopContext {
  return {
    me,
    whose: me === null ? [] : [me],
    supervisor,
    web: false,
    nameOf: (id) => (id !== undefined && FIXTURE.names[id]) || `?${id}`,
    unitOf: (id) => (id !== undefined && FIXTURE.units[id]) || `?${id}`,
  };
}

/** A word of the fixture as a phone shows it, its dates, times and hours put in the phone's own way. */
const shown = (text: string) =>
  text.replace(/\{(date|time|meter):(-?[0-9.]+)\}/g, (_, what: string, value: string) =>
    what === 'date' ? fmtDate(Number(value)) : what === 'time' ? fmtTime(Number(value)) : fmtMeter(Number(value)),
  );

// Made-up people. Ana Diaz and Riley J Quinn are supervisors; Lee Park works on the requests.
const SAM = 'emp_sam';
const RILEY = 'emp_riley';
const BO = 'emp_bo';
const ANA = 'emp_ana';
const AVERY = 'emp_avery';
const LEE = 'emp_lee';
const CREW = [SAM, BO, AVERY, LEE];
const SUPERVISORS = [ANA, RILEY];
const EVERYONE = [...CREW, ...SUPERVISORS];
const isSupervisor = (id: string) => SUPERVISORS.includes(id);
/** The phone of a person, a supervisor's when they are one. */
const phoneOf = (id: string) => reader(id, isSupervisor(id));

// ---- Records, made the way the store makes them ----------------------------------------------------------

/** Nov `day` 2026 at a time of the phone's own day. Days past 30 run into December. */
const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).getTime();
const GEO: GeoStamp = { lat: 40.001, lng: -105.001, accuracyM: 10, distanceM: 120, inside: true, source: 'gps' };
const here = (time: number): Punch => punchAt(time, GEO);

/** The store's clockIn. */
const clockedIn = (id: string, employeeId: string, time: number, clockIn: Punch = here(time)): Shift => ({ id, employeeId, clockIn, lunches: [], breaks: [] });
/** The store's startLunch: an open break ends, and a lunch starts that ends by itself 30 minutes later. */
const lunched = (shift: Shift, time: number): Shift => ({
  ...shift,
  breaks: shift.breaks.map((b) => (b.end ? b : { ...b, end: time })),
  lunches: [...shift.lunches, startedLunch(here(time))],
});
/** The store's toggleBreak. */
function toggledBreak(shift: Shift, time: number): Shift {
  const last = shift.breaks[shift.breaks.length - 1];
  if (last && !last.end) return { ...shift, breaks: [...shift.breaks.slice(0, -1), { ...last, end: time }] };
  return { ...shift, breaks: [...shift.breaks, { start: time }] };
}
/** The store's clockOut: an open break ends with it. */
const clockedOut = (shift: Shift, time: number, mealNote?: MealNote): Shift => ({
  ...shift,
  breaks: shift.breaks.map((b) => (b.end ? b : { ...b, end: time })),
  clockOut: here(time),
  mealNote: mealNote ?? shift.mealNote,
});

interface TimesPatch {
  clockIn?: number;
  clockOut?: number;
  lunchStart?: number;
  lunchEnd?: number;
}
/** The store's editShiftTimes: a supervisor's correction, or null where the store turns it down. */
function corrected(shift: Shift, patch: TimesPatch, by: string, time: number, reason = 'Confirmed with the crew lead.'): Shift | null {
  const firstLunch = shift.lunches[0];
  const next = {
    clockIn: patch.clockIn ?? shift.clockIn.at,
    clockOut: patch.clockOut ?? shift.clockOut?.at,
    lunchStart: patch.lunchStart ?? firstLunch?.start.at,
    lunchEnd: patch.lunchEnd ?? firstLunch?.end?.at,
  };
  if (next.clockOut != null && next.clockOut <= next.clockIn) return null;
  if ((next.lunchStart == null) !== (next.lunchEnd == null)) return null;
  if (next.lunchStart != null && next.lunchEnd != null) {
    if (next.lunchEnd <= next.lunchStart) return null;
    if (next.lunchStart < next.clockIn || (next.clockOut != null && next.lunchEnd > next.clockOut)) return null;
  }
  const edits: ShiftEdit[] = [...(shift.edits ?? [])];
  const record = (field: ShiftEdit['field'], from: number | undefined, to: number | undefined) => {
    if (to != null && from !== to) edits.push({ at: time, byEmployeeId: by, field, from, to, reason });
  };
  record('clockIn', shift.clockIn.at, patch.clockIn);
  record('clockOut', shift.clockOut?.at, patch.clockOut);
  record('lunchStart', firstLunch?.start.at, patch.lunchStart);
  record('lunchEnd', firstLunch?.end?.at, patch.lunchEnd);
  if (edits.length === (shift.edits?.length ?? 0)) return null;
  const manual = (t: number, existing?: Punch): Punch => (existing && existing.at === t ? existing : { at: t });
  const lunches = [...shift.lunches];
  if (next.lunchStart != null && next.lunchEnd != null) {
    const start = manual(next.lunchStart, firstLunch?.start);
    const end = manual(next.lunchEnd, firstLunch?.end);
    const stillAutomatic = end.auto === true && end.at - start.at === LUNCH_MS;
    lunches[0] = { start, end: stillAutomatic ? end : { at: end.at, geo: end.geo } };
  }
  return {
    ...shift,
    clockIn: manual(next.clockIn, shift.clockIn),
    clockOut: next.clockOut != null ? manual(next.clockOut, shift.clockOut) : undefined,
    lunches,
    edits,
  };
}
const correctionWords = (name: string, clockIn: number) =>
  `Your correction to ${name}’s shift on ${fmtDate(clockIn)} was not sent: the shift changed on another phone first. Look at it again and correct it if it is still needed.`;

/** A checklist with a Bad Order on its lights, as submitInspection signs it. */
const signed = (id: string, employeeId: string, equipmentId: string, time: number, hazard = false): Inspection => ({
  id,
  equipmentId,
  category: equipmentId === 'eq_t14' ? 'haul_truck' : 'loader',
  employeeId,
  templateId: 'operator_equipment_checklist',
  templateVersion: 1,
  startedAt: time - 6 * MIN,
  submittedAt: time,
  meter: 1200,
  answers: [{ itemId: 'tires', answer: 'ok' }, { itemId: 'lights', answer: 'bo', note: 'Left headlight out.', ...(hazard ? { hazard: true } : null) }],
  result: hazard ? 'bad_order' : 'defect',
});

/** A use of a unit, started under a checklist. */
const inUse = (id: string, employeeId: string, equipmentId: string, time: number, meter: number): OperatingLog => ({
  id,
  equipmentId,
  employeeId,
  inspectionId: `in_for_${id}`,
  startAt: time,
  startMeter: meter,
});
/** The store's endUse: the operator checks the unit back in. */
const endedHere = (log: OperatingLog, time: number, input: { endMeter: number; fuelGal?: number; notes?: string; parkedSafely: boolean }): OperatingLog => ({
  ...log,
  ...input,
  endAt: time,
});
/** Another operator's checklist on the unit ends the use, with the time and the hours read off it. */
const endedByChecklist = (log: OperatingLog, time: number, meter: number): OperatingLog => ({ ...log, endAt: time, endMeter: meter });

/** An exam of Area A with three Bad Orders: Line two, Line three and a condition. */
const examined = (id: string, employeeId: string, time: number): AreaExam => ({
  id,
  sheetId: 'area-a',
  area: 'Area A',
  employeeId,
  shift: 'day',
  startedAt: time - 20 * MIN,
  submittedAt: time,
  rows: [
    { id: 'row-1', label: 'Line one', guarding: 'ok', electrical: 'ok', access: 'ok' },
    { id: 'row-2', label: 'Line two', guarding: 'bo', electrical: 'ok', access: 'ok', note: 'Guard off the belt.' },
    { id: 'row-3', label: 'Line three', guarding: 'ok', electrical: 'bo', access: 'ok', note: 'Loose cable.' },
  ],
  conditions: [
    { id: 'ground', answer: 'ok' },
    { id: 'electrical', answer: 'bo', note: 'Loose cable.' },
  ],
});
const EXAM_LINES = ['row:row-2', 'row:row-3', 'cond:electrical'];

/** The store's createMrf, for a unit. */
const requested = (id: string, number: number, requestedBy: string, time: number): Mrf => ({
  id,
  number,
  requestedBy,
  createdAt: time,
  equipmentId: 'eq_t14',
  description: 'Left mirror cracked.',
  priority: 'routine',
  items: [{ label: 'Mirrors' }],
  taggedOut: false,
  status: 'open',
  history: [{ at: time, by: requestedBy, status: 'open' }],
});
/** The store's assignMrf. */
const assigned = (mrf: Mrf, by: string, to: string, time: number): Mrf => ({
  ...mrf,
  assignedTo: to,
  history: [...mrf.history, { at: time, by, status: mrf.status, assignedTo: to }],
});
/** The store's startMrf. */
const started = (mrf: Mrf, by: string, time: number, note?: string): Mrf => ({
  ...mrf,
  status: 'in_progress',
  history: [...mrf.history, { at: time, by, status: 'in_progress', note }],
});
/** The store's completeMrf: completed by the person signed in, or by a supervisor for the person it is assigned to. */
const completed = (mrf: Mrf, by: string, time: number, remarks: string, more: { completedBy?: string; timeSpent?: number } = {}): Mrf => ({
  ...mrf,
  status: 'completed',
  completedAt: time,
  completedBy: more.completedBy ?? by,
  timeSpent: more.timeSpent,
  remarks,
  history: [...mrf.history, { at: time, by, status: 'completed', note: remarks }],
});

// ---- The rules of spec section 4 ------------------------------------------------------------------------

describe('a shift', () => {
  it('a correction made here does not go onto a version corrected elsewhere, and says so', () => {
    const base = clockedOut(lunched(clockedIn('sh', SAM, at(3, 6)), at(3, 11)), at(3, 16, 30));
    const rileys = corrected(base, { clockOut: at(3, 17) }, RILEY, at(4, 7))!;
    const anas = corrected(base, { clockIn: at(3, 5, 45) }, ANA, at(4, 7, 30))!;
    expect(onTop('shift', rileys, anas, reader(ANA, true))).toEqual({ record: rileys, words: [correctionWords('Sam Ortiz', at(3, 6))] });
    // The same the other way round: Riley's phone does not put his on top of Ana's.
    expect(onTop('shift', anas, rileys, reader(RILEY, true))).toEqual({ record: anas, words: [correctionWords('Sam Ortiz', at(3, 5, 45))] });
  });

  it('a correction made from an older version does not erase a clock-out that reached the company first', () => {
    // Sam's phone, out of signal, clocked him out 15 hours 40 minutes in. The next morning Ana set the end of
    // his shift from the open version she had; his clock-out reached the company first.
    const open = lunched(clockedIn('sh', SAM, at(5, 6)), at(5, 11));
    const his = clockedOut(open, at(5, 21, 40));
    const anas = corrected(open, { clockOut: at(5, 17) }, ANA, at(6, 7))!;
    // Only the correction is said: the rules of an open or a closed shift play no part.
    expect(onTop('shift', his, anas, reader(ANA, true))).toEqual({ record: his, words: [correctionWords('Sam Ortiz', at(5, 6))] });

    // Made from the company's version, the same correction goes as made: the clock-out it changed is its `from`.
    const fromHis = corrected(his, { clockOut: at(5, 17) }, ANA, at(6, 7))!;
    expect(onTop('shift', his, fromHis, reader(ANA, true))).toEqual({ record: fromHis, words: [] });
    // So does one that moved the company's lunch, and one that set a lunch where the company has none.
    const lunchMoved = corrected(his, { lunchStart: at(5, 11, 10), lunchEnd: at(5, 11, 40) }, ANA, at(6, 7))!;
    expect(onTop('shift', his, lunchMoved, reader(ANA, true))).toEqual({ record: lunchMoved, words: [] });
    const noLunch = clockedOut(clockedIn('sh', SAM, at(5, 6)), at(5, 16));
    const lunchSet = corrected(noLunch, { lunchStart: at(5, 11), lunchEnd: at(5, 11, 30) }, ANA, at(6, 7))!;
    expect(onTop('shift', noLunch, lunchSet, reader(ANA, true))).toEqual({ record: lunchSet, words: [] });

    // Anything else of the company's that the correction's version lacks leaves the company's standing: a lunch, a
    // break, the end of a break, or a meal note, though the clock-out it sets is the same minute.
    const bare = clockedIn('sh', SAM, at(5, 6));
    const settled = (shift: Shift) => corrected(shift, { clockOut: at(5, 17) }, ANA, at(6, 7))!;
    const onBreak = toggledBreak(bare, at(5, 14));
    for (const [theirs, made] of [
      [lunched(bare, at(5, 11)), settled(bare)],
      [onBreak, settled(bare)],
      [toggledBreak(onBreak, at(5, 14, 10)), settled(onBreak)],
      [clockedOut(bare, at(5, 17), 'worked_through'), settled(bare)],
    ] as const) {
      expect(onTop('shift', theirs, made, reader(ANA, true))).toEqual({ record: theirs, words: [correctionWords('Sam Ortiz', at(5, 6))] });
    }
  });

  it('my second correction on top of my own earlier one, whose answer was lost, goes as made', () => {
    const base = clockedOut(lunched(clockedIn('sh', BO, at(7, 6)), at(7, 11)), at(7, 16, 30));
    const first = corrected(base, { clockOut: at(7, 17) }, ANA, at(8, 8))!;
    const second = corrected(first, { lunchStart: at(7, 11, 10), lunchEnd: at(7, 11, 40) }, ANA, at(8, 8, 20))!;
    expect(onTop('shift', first, second, reader(ANA, true))).toEqual({ record: second, words: [] });
    // A third that moves the clock-out it set goes too, from either earlier version the company may hold.
    const third = corrected(second, { clockOut: at(7, 17, 15) }, ANA, at(8, 9))!;
    expect(onTop('shift', first, third, reader(ANA, true))).toEqual({ record: third, words: [] });
    expect(onTop('shift', base, third, reader(ANA, true))).toEqual({ record: third, words: [] });
  });

  it('a closed shift stands; a different clock-out is said with both times; a lunch it lacks is said', () => {
    // Ana closed Sam's shift at 11:58 AM the next morning. His phone, offline since the morning, then had a lunch at
    // 12:05 PM, a break at 2:00 PM and a clock-out at 5:02 PM.
    const open = clockedIn('sh', SAM, at(11, 6));
    const closed = corrected(open, { clockOut: at(11, 11, 58) }, ANA, at(12, 7))!;
    const his = clockedOut(toggledBreak(toggledBreak(lunched(open, at(11, 12, 5)), at(11, 14)), at(11, 14, 10)), at(11, 17, 2));
    const closedAt = fmtTime(at(11, 11, 58));
    expect(onTop('shift', closed, his, reader(SAM, false))).toEqual({
      record: closed,
      words: [
        `Your clock-out at ${fmtTime(at(11, 17, 2))} on ${fmtDate(at(11, 17, 2))} was not taken: a supervisor had already set your clock-out to ${closedAt}. Ask your supervisor if it is wrong.`,
        `Your lunch at ${fmtTime(at(11, 12, 5))} on ${fmtDate(at(11, 12, 5))} was not taken: the shift had already been closed at ${closedAt}.`,
        `Your break at ${fmtTime(at(11, 14))} on ${fmtDate(at(11, 14))} was not taken: the shift had already been closed at ${closedAt}.`,
      ],
    });

    // Nothing is said of what it holds already: the same clock-out, a lunch that meets one of its own, a break it
    // has; nor of the end I gave a break it holds open. My note at clock-out, which it lacks, is said.
    const onBreak = toggledBreak(lunched(clockedIn('sh2', BO, at(13, 6)), at(13, 11)), at(13, 14));
    const setByRiley = corrected(onBreak, { clockOut: at(13, 17) }, RILEY, at(14, 7))!;
    const bos = clockedOut({ ...onBreak, lunches: [startedLunch(here(at(13, 11, 2)))] }, at(13, 17), 'forgot_punch');
    expect(onTop('shift', setByRiley, bos, reader(BO, false))).toEqual({
      record: setByRiley,
      words: [
        `Your note at clock-out on ${fmtDate(at(13, 17))}, “Took lunch, forgot to punch”, was not taken: the shift had already been closed at ${fmtTime(at(13, 17))}. Tell your supervisor what happened at lunch.`,
      ],
    });
    // The note comes after the clock-out it was chosen with, and on the day of that clock-out: on a night shift
    // Riley closed at 11:00 PM, Bo's phone clocked him out at 2:00 AM.
    const night = lunched(clockedIn('sh5', BO, at(13, 18)), at(13, 22));
    const closedAtEleven = corrected(night, { clockOut: at(13, 23) }, RILEY, at(14, 12))!;
    expect(onTop('shift', closedAtEleven, clockedOut(night, at(14, 2), 'worked_through'), reader(BO, false)).words).toEqual([
      `Your clock-out at ${fmtTime(at(14, 2))} on ${fmtDate(at(14, 2))} was not taken: a supervisor had already set your clock-out to ${fmtTime(at(13, 23))}. Ask your supervisor if it is wrong.`,
      `Your note at clock-out on ${fmtDate(at(14, 2))}, “Worked through lunch”, was not taken: the shift had already been closed at ${fmtTime(at(13, 23))}. Tell your supervisor what happened at lunch.`,
    ]);

    // A lunch a correction there moved from where mine started is the company's already: not said as missing.
    const lunchAt = lunched(clockedIn('sh3', SAM, at(19, 6)), at(19, 12, 5));
    const moved = corrected(lunchAt, { lunchStart: at(19, 11), lunchEnd: at(19, 11, 30), clockOut: at(19, 16) }, ANA, at(20, 7))!;
    expect(onTop('shift', moved, clockedOut(lunchAt, at(19, 16)), reader(SAM, false))).toEqual({ record: moved, words: [] });

    // So is my clock-out a correction there changed from: the company had it, and the correction keeps its reason in
    // the shift's history. Changed from any other time, mine is said.
    const out = clockedOut(lunched(clockedIn('sh4', SAM, at(44, 6)), at(44, 11)), at(44, 17, 2));
    const fromMine = corrected(out, { clockOut: at(44, 17, 30) }, ANA, at(45, 7))!;
    expect(onTop('shift', fromMine, out, reader(SAM, false))).toEqual({ record: fromMine, words: [] });
    const fromOther = corrected({ ...out, clockOut: here(at(44, 16, 50)) }, { clockOut: at(44, 17, 30) }, ANA, at(45, 7))!;
    expect(onTop('shift', fromOther, out, reader(SAM, false))).toEqual({
      record: fromOther,
      words: [
        `Your clock-out at ${fmtTime(at(44, 17, 2))} on ${fmtDate(at(44, 17, 2))} was not taken: a supervisor had already set your clock-out to ${fmtTime(at(44, 17, 30))}. Ask your supervisor if it is wrong.`,
      ],
    });

    // A clock-out in the same minute as theirs is not said: the sentence would show one time twice. A minute
    // apart, it is said.
    const sixAm = clockedIn('sh6', SAM, at(46, 6));
    const setAtFive = corrected(sixAm, { clockOut: at(46, 17) }, ANA, at(47, 7))!;
    const fortySecondsOn = 40_000;
    expect(onTop('shift', setAtFive, clockedOut(sixAm, at(46, 17) + fortySecondsOn), reader(SAM, false))).toEqual({ record: setAtFive, words: [] });
    expect(onTop('shift', setAtFive, clockedOut(sixAm, at(46, 17, 1)), reader(SAM, false))).toEqual({
      record: setAtFive,
      words: [
        `Your clock-out at ${fmtTime(at(46, 17, 1))} on ${fmtDate(at(46, 17, 1))} was not taken: a supervisor had already set your clock-out to ${fmtTime(at(46, 17))}. Ask your supervisor if it is wrong.`,
      ],
    });
  });

  it('an open shift takes my clock-out, meal note, a lunch that overlaps none of theirs, a new break and the end of their open break, appended', () => {
    // Lee's shift, open at the company with Riley's correction of its clock-in the next morning. Lee's phone, offline
    // since the afternoon, ended his break, took another, a second lunch, and clocked out with a meal note.
    const base = toggledBreak(lunched(clockedIn('sh', LEE, at(15, 6)), at(15, 10)), at(15, 14));
    const theirs = corrected(base, { clockIn: at(15, 5, 50) }, RILEY, at(16, 7))!;
    const mine = clockedOut(lunched(toggledBreak(toggledBreak(toggledBreak(base, at(15, 14, 10)), at(15, 15)), at(15, 15, 15)), at(15, 16)), at(15, 18, 30), 'worked_through');
    expect(onTop('shift', theirs, mine, reader(LEE, false))).toEqual({
      record: {
        ...theirs,
        // Appended to theirs, which the server holds as they are.
        lunches: [theirs.lunches[0], startedLunch(here(at(15, 16)))],
        breaks: [
          { start: at(15, 14), end: at(15, 14, 10) },
          { start: at(15, 15), end: at(15, 15, 15) },
        ],
        clockOut: here(at(15, 18, 30)),
        mealNote: 'worked_through',
      },
      words: [],
    });

    // A meal note of mine goes only where theirs has none. (The app writes one only at a clock-out; this holds the rule.)
    expect(onTop('shift', { ...theirs, mealNote: 'forgot_punch' }, mine, reader(LEE, false)).record).toMatchObject({ mealNote: 'forgot_punch' });

    // A lunch of mine before their last, though it meets none of theirs, is not taken, and is said: only one after
    // their last is appended.
    const theirLunch = lunched(clockedIn('sh2', AVERY, at(18, 6)), at(18, 12));
    const twoLunches = lunched(lunched(clockedIn('sh2', AVERY, at(18, 6)), at(18, 10)), at(18, 12, 3));
    expect(onTop('shift', theirLunch, twoLunches, reader(AVERY, false))).toEqual({
      record: theirLunch,
      words: [`Your lunch at ${fmtTime(at(18, 10))} on ${fmtDate(at(18, 10))} was not taken: the shift already had a lunch at ${fmtTime(at(18, 12))}. Ask your supervisor if it is wrong.`],
    });

    // A lunch a correction there moved from where mine started is the same lunch, and is not added again, nor said,
    // whether the correction moved it earlier or later.
    const lunchAt = lunched(clockedIn('sh3', SAM, at(19, 6)), at(19, 12, 5));
    const moved = corrected(lunchAt, { lunchStart: at(19, 11), lunchEnd: at(19, 11, 30) }, ANA, at(20, 7))!;
    expect(onTop('shift', moved, clockedOut(lunchAt, at(19, 17)), reader(SAM, false))).toEqual({
      record: { ...moved, clockOut: here(at(19, 17)) },
      words: [],
    });
    const movedLater = corrected(lunchAt, { lunchStart: at(19, 13, 30), lunchEnd: at(19, 14) }, ANA, at(20, 7))!;
    expect(onTop('shift', movedLater, clockedOut(lunchAt, at(19, 17)), reader(SAM, false))).toEqual({
      record: { ...movedLater, clockOut: here(at(19, 17)) },
      words: [],
    });
  });

  it('my lunch that overlaps one of theirs is the same lunch, and nothing is added', () => {
    const open = clockedIn('sh', AVERY, at(17, 6));
    const theirs = lunched(open, at(17, 12));
    expect(onTop('shift', theirs, lunched(open, at(17, 12, 2)), reader(AVERY, false))).toEqual({ record: theirs, words: [] });
    // Their 30 minutes meet whichever started first.
    expect(onTop('shift', theirs, lunched(open, at(17, 11, 31)), reader(AVERY, false)).record).toEqual(theirs);
    expect(onTop('shift', theirs, lunched(open, at(17, 12, 29)), reader(AVERY, false)).record).toEqual(theirs);
    // One that starts as theirs ends is another lunch, appended.
    const next = lunched(open, at(17, 12, 30));
    expect(onTop('shift', theirs, next, reader(AVERY, false)).record).toEqual({ ...theirs, lunches: [...theirs.lunches, ...next.lunches] });
    // A lunch with an end of its own is counted to that end.
    const longer = corrected(theirs, { lunchEnd: at(17, 12, 45) }, RILEY, at(18, 7))!;
    expect(onTop('shift', longer, lunched(open, at(17, 12, 40)), reader(AVERY, false)).record).toEqual(longer);
  });
});

describe('a checklist, a use and an exam', () => {
  it('the first decision after a defect stands, and a different one is said', () => {
    const base = signed('in', BO, 'eq_t14', at(22, 6, 6));
    const on = fmtDate(base.submittedAt);
    expect(onTop('inspection', { ...base, decision: 'operate' }, { ...base, decision: 'parked' }, reader(BO, false))).toEqual({
      record: { ...base, decision: 'operate' },
      words: [`Your choice to park T-14 after its checklist on ${on} was not taken: Operate had already been chosen.`],
    });
    expect(onTop('inspection', { ...base, decision: 'parked' }, { ...base, decision: 'operate' }, reader(RILEY, true))).toEqual({
      record: { ...base, decision: 'parked' },
      words: [`Your choice to operate T-14 after its checklist on ${on} was not taken: Park had already been chosen.`],
    });
    // Where theirs has none, mine goes, and my request pointer with it; the same decision says nothing.
    expect(onTop('inspection', base, { ...base, decision: 'parked', mrfId: 'mrf' }, reader(BO, false))).toEqual({ record: { ...base, decision: 'parked', mrfId: 'mrf' }, words: [] });
    expect(onTop('inspection', { ...base, decision: 'operate' }, { ...base, decision: 'operate' }, reader(BO, false))).toEqual({ record: { ...base, decision: 'operate' }, words: [] });
    // A request pointer of mine where theirs has another goes without a word: the first stands.
    expect(onTop('inspection', { ...base, mrfId: 'mrf_ana' }, { ...base, mrfId: 'mrf_bo' }, reader(BO, false))).toEqual({ record: { ...base, mrfId: 'mrf_ana' }, words: [] });
  });

  it('the first end of use stands, and a different one is said with its time and hours', () => {
    const base = inUse('op', BO, 'eq_l7', at(26, 6, 30), 8115);
    const byAvery = endedByChecklist(base, at(26, 16, 10), 8123.4);
    const bos = endedHere(base, at(26, 16, 20), { endMeter: 8124, fuelGal: 30, notes: 'Parked at the north pad.', parkedSafely: true });
    expect(onTop('opLog', byAvery, bos, reader(BO, false))).toEqual({
      record: byAvery,
      words: [`Your end of use of L-7 at ${fmtTime(at(26, 16, 20))} was not taken: its use had already been ended at ${fmtTime(at(26, 16, 10))}, at ${fmtMeter(8123.4)} hours.`],
    });
    // The same end says nothing, nor one in the same minute with the same reading: the sentence would show one time
    // twice. With another reading the hours differ, and it is said; so it is a minute apart.
    expect(onTop('opLog', byAvery, byAvery, reader(BO, false))).toEqual({ record: byAvery, words: [] });
    const thirtySecondsOn = at(26, 16, 10) + 30_000;
    const sameMinute = endedHere(base, thirtySecondsOn, { endMeter: 8123.4, parkedSafely: true });
    expect(onTop('opLog', byAvery, sameMinute, reader(BO, false))).toEqual({ record: byAvery, words: [] });
    const otherReading = endedHere(base, thirtySecondsOn, { endMeter: 8124, parkedSafely: true });
    expect(onTop('opLog', byAvery, otherReading, reader(BO, false))).toEqual({
      record: byAvery,
      words: [`Your end of use of L-7 at ${fmtTime(thirtySecondsOn)} was not taken: its use had already been ended at ${fmtTime(at(26, 16, 10))}, at ${fmtMeter(8123.4)} hours.`],
    });
    const minuteOn = endedHere(base, at(26, 16, 11), { endMeter: 8123.4, parkedSafely: true });
    expect(onTop('opLog', byAvery, minuteOn, reader(BO, false))).toEqual({
      record: byAvery,
      words: [`Your end of use of L-7 at ${fmtTime(at(26, 16, 11))} was not taken: its use had already been ended at ${fmtTime(at(26, 16, 10))}, at ${fmtMeter(8123.4)} hours.`],
    });
    // A use not ended takes my end, all of it; or the time and the hours another operator's checklist read.
    expect(onTop('opLog', base, bos, reader(BO, false))).toEqual({ record: bos, words: [] });
    expect(onTop('opLog', base, byAvery, reader(AVERY, false))).toEqual({ record: byAvery, words: [] });
  });

  it('the first date fixed on each exam line stands, and a different one is said', () => {
    const exam = examined('ex', RILEY, at(29, 6, 20));
    const rileys: ExamFix = { at: at(30, 9), by: RILEY, note: 'Put the guard back.' };
    const lees: ExamFix = { at: at(30, 10), by: LEE, note: 'Guard back on.' };
    const cable: ExamFix = { at: at(30, 11), by: LEE, note: 'Cable tied back.' };
    const theirs = withFix(exam, 'row:row-2', rileys);
    const mine = withFix(withFix(exam, 'row:row-2', lees), 'cond:electrical', cable);
    expect(onTop('exam', theirs, mine, reader(LEE, false))).toEqual({
      record: withFix(theirs, 'cond:electrical', cable),
      words: [`Your date fixed for Line two at the Area A was not taken: ${fmtDate(rileys.at)} was already recorded.`],
    });
    // A line of the conditions page is named as it is printed; the same date fixed says nothing.
    const printed = AREA_CONDITIONS.find((c) => c.id === 'electrical')!.label;
    expect(onTop('exam', mine, withFix(withFix(exam, 'row:row-2', lees), 'cond:electrical', rileys), reader(RILEY, true))).toEqual({
      record: mine,
      words: [`Your date fixed for ${printed} at the Area A was not taken: ${fmtDate(cable.at)} was already recorded.`],
    });
  });

  it('what was signed stands as the company has it: the phone’s copy of a checklist’s answers or an exam’s lines never wins', () => {
    // Copies that differ in what was signed, as no build of the app writes them: other answers, a reading, a result.
    const checklist = signed('in', BO, 'eq_t14', at(44, 6, 6));
    const changedChecklist: Inspection = {
      ...checklist,
      meter: 1300,
      answers: [{ itemId: 'tires', answer: 'bo', note: 'Flat on the left.' }, { itemId: 'lights', answer: 'ok' }],
      result: 'bad_order',
      decision: 'parked',
      mrfId: 'mrf_bo',
    };
    // The company's answers, reading and result stand; the decision and the request pointer go on, where it has none.
    expect(onTop('inspection', checklist, changedChecklist, reader(BO, false))).toEqual({ record: { ...checklist, decision: 'parked', mrfId: 'mrf_bo' }, words: [] });
    expect(onTop('inspection', { ...checklist, decision: 'operate', mrfId: 'mrf_ana' }, changedChecklist, reader(RILEY, true)).record).toEqual({ ...checklist, decision: 'operate', mrfId: 'mrf_ana' });

    // An exam: the phone's copy has another area name, another answer and note, a renamed line, a line the company's
    // lacks and another condition answer, besides a date fixed and a request pointer on line two and a date fixed on a condition.
    const exam = examined('ex', RILEY, at(44, 6, 20));
    const fix: ExamFix = { at: at(44, 9), by: LEE, note: 'Guard back on.' };
    const changedExam: AreaExam = {
      ...exam,
      area: 'Area B',
      rows: [
        { ...exam.rows[0], guarding: 'bo', note: 'Rail loose.' },
        { ...exam.rows[1], label: 'Line two, renamed', guarding: 'ok', fixed: fix, mrfId: 'mrf_lee' },
        exam.rows[2],
        { id: 'row-9', label: 'A line of its own', guarding: 'ok', electrical: 'ok', access: 'ok' },
      ],
      conditions: [{ id: 'ground', answer: 'bo', note: 'Soft ground.' }, { ...exam.conditions[1], fixed: fix }],
    };
    // The company's lines stand, as signed: only the date fixed and the pointer go on, each where the line has none.
    expect(onTop('exam', exam, changedExam, reader(LEE, false))).toEqual({
      record: withFix(withMrf(withFix(exam, 'row:row-2', fix), 'row:row-2', 'mrf_lee'), 'cond:electrical', fix),
      words: [],
    });
    // Where the company's line has its own date fixed and pointer, those stand, and the phone's date fixed is said.
    const rileys: ExamFix = { at: at(44, 8), by: RILEY, note: 'Put the guard back.' };
    const theirs = withMrf(withFix(exam, 'row:row-2', rileys), 'row:row-2', 'mrf_riley');
    expect(onTop('exam', theirs, changedExam, reader(LEE, false))).toEqual({
      record: withFix(theirs, 'cond:electrical', fix),
      words: [`Your date fixed for Line two at the Area A was not taken: ${fmtDate(rileys.at)} was already recorded.`],
    });
  });

  it('a request pointer goes only where the line has none', () => {
    const exam = examined('ex', ANA, at(31, 13, 25));
    const theirs = withMrf(exam, 'row:row-2', 'mrf_ana');
    const mine = withMrf(withMrf(exam, 'row:row-2', 'mrf_bo'), 'row:row-3', 'mrf_bo_3');
    expect(onTop('exam', theirs, mine, reader(BO, false))).toEqual({ record: withMrf(theirs, 'row:row-3', 'mrf_bo_3'), words: [] });
    // A line gains its request and the date the request fixed it together, where it has neither.
    const both = withFix(withMrf(exam, 'cond:electrical', 'mrf_lee'), 'cond:electrical', { at: at(32, 9), by: LEE, note: 'Cable tied back.' });
    expect(onTop('exam', theirs, both, reader(LEE, false))).toEqual({
      record: withFix(withMrf(theirs, 'cond:electrical', 'mrf_lee'), 'cond:electrical', { at: at(32, 9), by: LEE, note: 'Cable tied back.' }),
      words: [],
    });
  });
});

describe('a maintenance request', () => {
  it('a completed request stands, and my work on it is said with my remarks', () => {
    const asked = assigned(requested('mrf', 1301, BO, at(32, 7)), ANA, LEE, at(32, 8));
    const lees = completed(asked, LEE, at(32, 13), 'Mirror replaced', { timeSpent: 50 });
    const anas = completed(asked, ANA, at(32, 14), 'Swapped the mirror', { timeSpent: 25 });
    expect(onTop('mrf', lees, anas, reader(ANA, true))).toEqual({
      record: lees,
      words: ['Request #1301 was completed by Lee Park first. Your completion was not taken: “Swapped the mirror”.'],
    });
    // My start of work, with its remarks or without; my start and my completion name the completion.
    expect(onTop('mrf', lees, started(asked, RILEY, at(32, 12), 'Ordered a mirror'), reader(RILEY, true)).words).toEqual([
      'Request #1301 was completed by Lee Park first. Your start of work was not taken: “Ordered a mirror”.',
    ]);
    expect(onTop('mrf', lees, started(asked, RILEY, at(32, 12)), reader(RILEY, true)).words).toEqual([
      'Request #1301 was completed by Lee Park first. Your start of work was not taken.',
    ]);
    const startedAndDone = completed(started(asked, ANA, at(32, 12), 'Ordered a mirror'), ANA, at(32, 14), 'Swapped the mirror');
    expect(onTop('mrf', lees, startedAndDone, reader(ANA, true))).toEqual({
      record: lees,
      words: ['Request #1301 was completed by Lee Park first. Your completion was not taken: “Swapped the mirror”.'],
    });
    // The company's own work is no work of mine; an assignment of mine on it goes without a word.
    expect(onTop('mrf', lees, asked, reader(ANA, true))).toEqual({ record: lees, words: [] });
    expect(onTop('mrf', lees, assigned(asked, ANA, AVERY, at(32, 12)), reader(ANA, true))).toEqual({ record: lees, words: [] });
  });

  it('a request’s history is theirs followed by the entries of mine it lacks, its status the further on', () => {
    // Ana started Lee's request at the company; Lee's phone, which had not heard, started and completed it.
    const asked = assigned(requested('mrf', 1304, SAM, at(35, 7)), ANA, LEE, at(35, 8));
    const theirs = started(asked, ANA, at(35, 9), 'Parts ordered');
    const mine = completed(started(asked, LEE, at(35, 10), 'Looked at it'), LEE, at(35, 12), 'Tire replaced', { timeSpent: 75 });
    expect(onTop('mrf', theirs, mine, reader(LEE, false))).toEqual({
      record: {
        ...theirs,
        status: 'completed',
        completedAt: at(35, 12),
        completedBy: LEE,
        timeSpent: 75,
        remarks: 'Tire replaced',
        history: [...theirs.history, ...mine.history.slice(2)],
      },
      words: [],
    });
    // Theirs is further on than what mine adds: it keeps its status.
    const open = requested('mrf2', 1305, BO, at(36, 7));
    const rileys = started(open, RILEY, at(36, 8), 'Checked it');
    const anas = assigned(open, ANA, LEE, at(36, 9));
    expect(onTop('mrf', rileys, anas, reader(ANA, true))).toEqual({
      record: { ...rileys, assignedTo: LEE, history: [...rileys.history, anas.history[1]] },
      words: [],
    });
    // Entries that others made, which the phone had from the company, go on as they are: on Lee's phone, Ana's
    // assignment, with his own work on top of it.
    const leesWork = completed(started(asked, LEE, at(35, 10)), LEE, at(35, 12), 'Tire replaced');
    expect(onTop('mrf', requested('mrf', 1304, SAM, at(35, 7)), leesWork, reader(LEE, false))).toEqual({ record: leesWork, words: [] });
  });

  it('an assignment of mine goes only on a supervisor’s phone and only where theirs has none', () => {
    const open = requested('mrf', 1306, AVERY, at(37, 7));
    // Where theirs has none, on a supervisor's phone: it goes.
    const anas = assigned(open, ANA, SAM, at(37, 8, 30));
    expect(onTop('mrf', open, anas, reader(ANA, true))).toEqual({ record: anas, words: [] });
    // Where theirs has one this phone had not seen: it is said.
    const rileys = assigned(open, RILEY, LEE, at(37, 8));
    expect(onTop('mrf', rileys, anas, reader(ANA, true))).toEqual({
      record: rileys,
      words: ['Request #1306 was assigned to Lee Park first. Your assignment to Sam Ortiz was not sent.'],
    });
    // Given to someone else on top of the one theirs has, it goes: made from theirs.
    const again = assigned(rileys, ANA, SAM, at(37, 9));
    expect(onTop('mrf', rileys, again, reader(ANA, true))).toEqual({ record: again, words: [] });
    // On a phone that is not a supervisor's, it is said, though theirs has none.
    const bos = assigned(open, BO, LEE, at(37, 8, 30));
    expect(onTop('mrf', open, bos, reader(BO, false))).toEqual({
      record: open,
      words: ['Your assignment of request #1306 to Lee Park was not sent: only a supervisor assigns a request.'],
    });
    // An assignment not sent stays out of the history, while the work made on a supervisor's phone goes.
    const anasWork = completed(anas, ANA, at(37, 10), 'Mirror replaced');
    expect(onTop('mrf', rileys, anasWork, reader(ANA, true))).toEqual({
      record: { ...rileys, status: 'completed', completedAt: at(37, 10), completedBy: ANA, remarks: 'Mirror replaced', history: [...rileys.history, anasWork.history[2]] },
      words: ['Request #1306 was assigned to Lee Park first. Your assignment to Sam Ortiz was not sent.'],
    });
    // Two assignments are two entries, though made at the same moment by the same person.
    const sameMoment = assigned(open, RILEY, SAM, at(37, 8));
    expect(onTop('mrf', rileys, sameMoment, reader(RILEY, true))).toEqual({
      record: rileys,
      words: ['Request #1306 was assigned to Lee Park first. Your assignment to Sam Ortiz was not sent.'],
    });
  });

  it('my work goes only on a supervisor’s phone or the assignee’s; otherwise it is said, remarks kept', () => {
    const asked = assigned(requested('mrf', 1308, AVERY, at(39, 7)), RILEY, LEE, at(39, 8));
    const leesStart = started(asked, LEE, at(39, 9), 'Ordered a lamp');
    // On a supervisor's phone, though it is assigned to someone else: it goes.
    const anas = completed(asked, ANA, at(39, 13), 'Lamp replaced', { completedBy: LEE, timeSpent: 100 });
    expect(onTop('mrf', leesStart, anas, reader(ANA, true))).toEqual({
      record: { ...leesStart, status: 'completed', completedAt: at(39, 13), completedBy: LEE, timeSpent: 100, remarks: 'Lamp replaced', history: [...leesStart.history, anas.history[2]] },
      words: [],
    });
    // On the assignee's phone: it goes.
    const leesDone = completed(leesStart, LEE, at(39, 13), 'Lamp replaced');
    expect(onTop('mrf', asked, leesDone, reader(LEE, false))).toEqual({ record: leesDone, words: [] });
    // Given to someone else meanwhile: it is said, with the remarks, or without them.
    const toAvery = assigned(asked, RILEY, AVERY, at(39, 8, 30));
    expect(onTop('mrf', toAvery, leesStart, reader(LEE, false))).toEqual({
      record: toAvery,
      words: ['Request #1308 was not taken as started: it is assigned to Avery Quill now. Your remarks are kept here: “Ordered a lamp”.'],
    });
    expect(onTop('mrf', toAvery, started(asked, LEE, at(39, 9)), reader(LEE, false)).words).toEqual([
      'Request #1308 was not taken as started: it is assigned to Avery Quill now.',
    ]);
    expect(onTop('mrf', toAvery, leesDone, reader(LEE, false)).words).toEqual([
      'Request #1308 was not taken as completed: it is assigned to Avery Quill now. Your remarks are kept here: “Lamp replaced”.',
    ]);
    // Assigned to nobody, as on a phone whose sign-in was a supervisor's when the work was done.
    const nobodys = requested('mrf2', 1310, SAM, at(41, 7));
    const tightened = completed(started(nobodys, LEE, at(41, 9)), LEE, at(41, 11), 'Tightened it');
    expect(onTop('mrf', nobodys, tightened, reader(LEE, false))).toEqual({
      record: nobodys,
      words: ['Request #1310 was not taken as completed: it is not assigned to you now. Your remarks are kept here: “Tightened it”.'],
    });
  });
});

describe('a completion made here that is not taken', () => {
  // Bo's exam of Area A; request #1314 was sent on its line two and assigned to Lee. On his phone Lee started and
  // completed it, and the completion wrote its date fixed on that line (completeMrf, withFix): its time, who did the
  // work and the remarks.
  const exam = withMrf(examined('ex_bo', BO, at(43, 6, 20)), 'row:row-2', 'mrf_line');
  const asked: Mrf = { ...assigned(requested('mrf_line', 1314, BO, at(43, 7)), RILEY, LEE, at(43, 8)), examId: 'ex_bo', findingKey: 'row:row-2' };
  const lees = completed(started(asked, LEE, at(43, 9)), LEE, at(43, 11), 'Guard bolted back on');
  const fixedHere = withFix(exam, 'row:row-2', { at: at(43, 11), by: LEE, note: 'Guard bolted back on' });
  /** Lee's phone, which holds this copy of Bo's exam. */
  const holding = (copy: AreaExam | undefined, me = LEE, supervisor = false): OnTopContext => ({
    ...reader(me, supervisor),
    examOf: (id) => (id === 'ex_bo' ? copy : undefined),
  });
  const OPEN_AGAIN = 'The condition on the pre shift exam is open again.';

  it('takes back the date fixed it wrote on its exam line, and says the condition is open again', () => {
    // Given to Avery at the company first: the completion is not taken, and the line is open again on Lee's phone.
    const toAvery = assigned(asked, RILEY, AVERY, at(43, 8, 30));
    expect(onTop('mrf', toAvery, lees, holding(fixedHere))).toEqual({
      record: toAvery,
      words: [`Request #1314 was not taken as completed: it is assigned to Avery Quill now. Your remarks are kept here: “Guard bolted back on”. ${OPEN_AGAIN}`],
      exam,
    });
    // Assigned to nobody, as on a phone whose sign-in was a supervisor's when the work was done.
    const nobodys: Mrf = { ...requested('mrf_line', 1314, BO, at(43, 7)), examId: 'ex_bo', findingKey: 'row:row-2' };
    const onNobodys = completed(started(nobodys, LEE, at(43, 9)), LEE, at(43, 11), 'Guard bolted back on');
    expect(onTop('mrf', nobodys, onNobodys, holding(fixedHere))).toEqual({
      record: nobodys,
      words: [`Request #1314 was not taken as completed: it is not assigned to you now. Your remarks are kept here: “Guard bolted back on”. ${OPEN_AGAIN}`],
      exam,
    });
    // A line of the conditions page, the same way.
    const onCondition: Mrf = { ...lees, findingKey: 'cond:electrical' };
    const conditionFixed = withFix(withMrf(examined('ex_bo', BO, at(43, 6, 20)), 'cond:electrical', 'mrf_line'), 'cond:electrical', { at: at(43, 11), by: LEE, note: 'Guard bolted back on' });
    const back = onTop('mrf', { ...toAvery, findingKey: 'cond:electrical' }, onCondition, holding(conditionFixed));
    expect(back.exam).toEqual(withMrf(examined('ex_bo', BO, at(43, 6, 20)), 'cond:electrical', 'mrf_line'));
    expect(back.words[0].endsWith(OPEN_AGAIN)).toBe(true);
  });

  it('takes back nothing that is not the date fixed its completion wrote, and nothing of a completion taken or never made here', () => {
    const toAvery = assigned(asked, RILEY, AVERY, at(43, 8, 30));
    const notTaken = 'Request #1314 was not taken as completed: it is assigned to Avery Quill now. Your remarks are kept here: “Guard bolted back on”.';
    // The line was fixed first by someone else (the first date fixed stands), or by Lee another time or in other words.
    for (const fix of [
      { at: at(43, 10), by: RILEY, note: 'Put the guard back.' },
      { at: at(43, 10), by: LEE, note: 'Guard bolted back on' },
      { at: at(43, 11), by: LEE, note: 'Bolted it back on' },
    ]) {
      expect(onTop('mrf', toAvery, lees, holding(withFix(exam, 'row:row-2', fix)))).toEqual({ record: toAvery, words: [notTaken] });
    }
    // The phone does not hold the exam, or the merge's caller gave it no exams.
    expect(onTop('mrf', toAvery, lees, holding(undefined))).toEqual({ record: toAvery, words: [notTaken] });
    expect(onTop('mrf', toAvery, lees, reader(LEE, false))).toEqual({ record: toAvery, words: [notTaken] });
    // A start of work not taken wrote no date fixed.
    const leesStart = started(asked, LEE, at(43, 9), 'Ordered a guard');
    expect(onTop('mrf', toAvery, leesStart, holding(fixedHere))).toEqual({
      record: toAvery,
      words: ['Request #1314 was not taken as started: it is assigned to Avery Quill now. Your remarks are kept here: “Ordered a guard”.'],
    });
    // Taken, on the assignee's phone: the date fixed goes with it.
    expect(onTop('mrf', asked, lees, holding(fixedHere))).toEqual({ record: lees, words: [] });
    // Completed by Avery first: the company's completion stands, and the first date fixed on the line with it (examOnTop).
    const averys = completed(toAvery, AVERY, at(43, 10), 'Guard welded');
    expect(onTop('mrf', averys, lees, holding(fixedHere))).toEqual({
      record: averys,
      words: ['Request #1314 was completed by Avery Quill first. Your completion was not taken: “Guard bolted back on”.'],
    });
    // In a browser the words are the same: none speaks of this phone.
    expect(onTop('mrf', toAvery, lees, { ...holding(fixedHere), web: true }).words).toEqual(onTop('mrf', toAvery, lees, holding(fixedHere)).words);
  });
});

describe('a request entry made here by someone else signed in', () => {
  it('a request entry made here by the person signed in is judged as theirs', () => {
    // Lee's sign-in, with Sam signed in to the app (an account left from before one person per phone). Both are the
    // phone's own people; Lee is its person, and its sign-in is crew.
    const leesPhone: OnTopContext = { ...reader(LEE, false), whose: [LEE, SAM] };
    const asked = assigned(requested('mrf', 1312, BO, at(42, 7)), RILEY, SAM, at(42, 8));
    const samsStart = started(asked, SAM, at(42, 9), 'Ordered a mirror');

    // Completed elsewhere first: Sam's work made here is said, not dropped without a word.
    const rileys = completed(asked, RILEY, at(42, 12), 'Mirror replaced');
    expect(onTop('mrf', rileys, completed(samsStart, SAM, at(42, 13), 'Swapped the mirror'), leesPhone)).toEqual({
      record: rileys,
      words: ['Request #1312 was completed by Riley J Quinn first. Your completion was not taken: “Swapped the mirror”.'],
    });
    expect(onTop('mrf', rileys, samsStart, leesPhone)).toEqual({
      record: rileys,
      words: ['Request #1312 was completed by Riley J Quinn first. Your start of work was not taken: “Ordered a mirror”.'],
    });

    // Assigned to Sam: the work is his to do, and it goes.
    expect(onTop('mrf', asked, samsStart, leesPhone)).toEqual({ record: samsStart, words: [] });
    const samsDone = completed(samsStart, SAM, at(42, 13), 'Swapped the mirror', { timeSpent: 40 });
    expect(onTop('mrf', asked, samsDone, leesPhone)).toEqual({ record: samsDone, words: [] });

    // Given to Avery meanwhile: Sam's work is not taken, and is said with his remarks, as the phone's person's would be.
    const toAvery = assigned(asked, RILEY, AVERY, at(42, 8, 30));
    expect(onTop('mrf', toAvery, samsStart, leesPhone)).toEqual({
      record: toAvery,
      words: ['Request #1312 was not taken as started: it is assigned to Avery Quill now. Your remarks are kept here: “Ordered a mirror”.'],
    });

    // A supervisor here is only ever the sign-in's own person: Sam's work goes on a request that is not his only where
    // it is his to do, though the phone's sign-in is a supervisor's.
    const anasPhone: OnTopContext = { ...reader(ANA, true), whose: [ANA, SAM] };
    expect(onTop('mrf', toAvery, samsStart, anasPhone)).toEqual({
      record: toAvery,
      words: ['Request #1312 was not taken as started: it is assigned to Avery Quill now. Your remarks are kept here: “Ordered a mirror”.'],
    });
    // Ana's own work goes there, as a supervisor's.
    const anasStart = started(toAvery, ANA, at(42, 9), 'Looked at it');
    expect(onTop('mrf', toAvery, anasStart, anasPhone)).toEqual({ record: anasStart, words: [] });

    // Entries others made, which the phone had from the company, go on as they are, and nothing is said of them.
    const bosStart = started(toAvery, BO, at(42, 9));
    expect(onTop('mrf', toAvery, bosStart, leesPhone)).toEqual({ record: bosStart, words: [] });
  });
});

describe('paid leave and turned-down punches', () => {
  it('paid leave and a turned-down punch are always theirs', () => {
    const leave: LeaveEntry = { id: 'lv', employeeId: BO, day: at(20, 0), type: 'pto', hours: 800, enteredBy: RILEY, at: at(18, 9) };
    expect(onTop('leave', leave, { ...leave, hours: 400, note: 'Half day' }, reader(RILEY, true))).toEqual({ record: leave, words: [] });
    const denied: DeniedPunch = { id: 'dn', employeeId: SAM, at: at(21, 5, 55), action: 'clock_in', reason: 'outside', geo: { ...GEO, distanceM: 2400, inside: false } };
    expect(onTop('denied', denied, { ...denied, reason: 'weak_gps' }, reader(SAM, false))).toEqual({ record: denied, words: [] });
  });
});

// ---- Mine made from theirs ------------------------------------------------------------------------------

/** A small seeded generator over seededRandom, so every run makes the same sequences. */
function dice(seed: number) {
  const next = seededRandom(seed);
  return {
    chance: (p: number) => next() < p,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)],
  };
}
type Dice = ReturnType<typeof dice>;
/** A version of a record, and the phone that made it. */
interface Made<T> {
  record: T;
  ctx: OnTopContext;
}

/** What the generated sequences went through, so a test can tell that they did. */
const seen = new Map<string, number>();
const saw = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1);

/**
 * A shift as the app makes it: the person's punches while it is open and no older than
 * CA_RULES.missingOutAfterMs, from their own phone; then, once it is closed or older, a supervisor's corrections.
 */
function shiftVersions(d: Dice, seed: number): Made<Shift>[] {
  const person = d.pick(CREW);
  let time = at(3, 4) + d.int(0, 600) * MIN;
  let shift = clockedIn(`sh_${seed}`, person, time, d.chance(0.8) ? here(time) : punchAt(time, d.pick(['off', 'approximate', 'no_fix'] as const)));
  const made: Made<Shift>[] = [{ record: shift, ctx: phoneOf(person) }];
  for (let steps = d.int(0, 9); steps > 0 && !shift.clockOut; steps--) {
    const last = shift.lunches[shift.lunches.length - 1];
    // Now and then the next tap comes just as a lunch ends: a lunch started then is one of its own.
    const asLunchEnds = !!last && lunchEndAt(last) > time && d.chance(0.4);
    time = asLunchEnds ? lunchEndAt(last) : time + d.int(1, 180) * MIN;
    if (time - shift.clockIn.at > CA_RULES.missingOutAfterMs) break;
    const atLunch = !!last && time < lunchEndAt(last);
    const action = asLunchEnds && d.chance(0.6) ? 'lunch' : d.pick(['lunch', 'break', 'break', 'out'] as const);
    if (action === 'break') shift = toggledBreak(shift, time);
    else if (atLunch) continue;
    else if (action === 'lunch') {
      if (last && time === lunchEndAt(last)) saw('a lunch as the last one ends');
      shift = lunched(shift, time);
    } else shift = clockedOut(shift, time, d.chance(0.3) ? d.pick(['forgot_punch', 'worked_through', 'waived_short_shift'] as const) : undefined);
    made.push({ record: shift, ctx: phoneOf(person) });
  }
  if (!shift.clockOut && d.chance(0.4)) return made;
  if (!shift.clockOut) time = shift.clockIn.at + CA_RULES.missingOutAfterMs;
  for (let corrections = d.int(0, 3); corrections > 0; corrections--) {
    time += d.int(1, 240) * MIN;
    const by = d.pick(SUPERVISORS);
    const patch: TimesPatch = {};
    if (d.chance(0.4)) patch.clockIn = shift.clockIn.at + d.int(-60, 60) * MIN;
    if (d.chance(0.5)) patch.clockOut = (shift.clockOut?.at ?? shift.clockIn.at + 9 * HOUR) + d.int(-90, 90) * MIN;
    if (d.chance(0.4)) {
      const lunchStart = (shift.lunches[0]?.start.at ?? shift.clockIn.at + 4 * HOUR) + d.int(-45, 45) * MIN;
      patch.lunchStart = lunchStart;
      patch.lunchEnd = lunchStart + d.pick([LUNCH_MS, d.int(15, 60) * MIN]);
    }
    const next = corrected(shift, patch, by, time);
    if (!next) continue;
    shift = next;
    saw(shift.clockOut ? 'a correction of a closed shift' : 'a correction of an open shift');
    made.push({ record: shift, ctx: phoneOf(by) });
  }
  return made;
}

/** A request as the app works it: assigned by a supervisor; started and completed by a supervisor or the assignee. */
function requestVersions(d: Dice, seed: number): Made<Mrf>[] {
  const requester = d.pick(EVERYONE);
  let time = at(3, 6) + d.int(0, 600) * MIN;
  let mrf = requested(`mrf_${seed}`, 2000 + seed, requester, time);
  const made: Made<Mrf>[] = [{ record: mrf, ctx: phoneOf(requester) }];
  for (let steps = d.int(0, 8); steps > 0 && mrf.status !== 'completed'; steps--) {
    time += d.int(1, 600) * MIN;
    const action = d.pick(['assign', 'assign', 'start', 'complete'] as const);
    if (action === 'assign') {
      const by = d.pick(SUPERVISORS);
      if (mrf.assignedTo) saw('a request given to someone else');
      mrf = assigned(mrf, by, d.pick(EVERYONE), time);
      made.push({ record: mrf, ctx: phoneOf(by) });
      continue;
    }
    const by = d.pick([...SUPERVISORS, ...(mrf.assignedTo ? [mrf.assignedTo, mrf.assignedTo] : [])]);
    if (action === 'start') {
      if (mrf.status !== 'open') continue;
      mrf = started(mrf, by, time, d.chance(0.5) ? 'Looked at it' : undefined);
    } else {
      const forTheAssignee = isSupervisor(by) && !!mrf.assignedTo && d.chance(0.5);
      mrf = completed(mrf, by, time, 'Mirror replaced', { completedBy: forTheAssignee ? mrf.assignedTo : by, timeSpent: d.chance(0.5) ? d.int(10, 400) : undefined });
    }
    saw(isSupervisor(by) ? 'work on a supervisor’s phone' : 'work on the assignee’s phone');
    made.push({ record: mrf, ctx: phoneOf(by) });
  }
  return made;
}

/** A checklist with a defect: its decision, by its maker or a supervisor, and its request pointer, by anyone. */
function checklistVersions(d: Dice, seed: number): Made<Inspection>[] {
  const maker = d.pick(CREW);
  let checklist = signed(`in_${seed}`, maker, d.pick(['eq_t14', 'eq_l7']), at(3, 6) + d.int(0, 600) * MIN, d.chance(0.3));
  const made: Made<Inspection>[] = [{ record: checklist, ctx: phoneOf(maker) }];
  for (const step of d.pick([['decision', 'pointer'], ['pointer', 'decision'], ['decision'], ['pointer'], []] as const)) {
    const by = step === 'decision' ? d.pick([maker, ...SUPERVISORS]) : d.pick(EVERYONE);
    checklist = step === 'decision' ? { ...checklist, decision: d.pick(['operate', 'parked'] as const) } : { ...checklist, mrfId: `mrf_for_${seed}` };
    made.push({ record: checklist, ctx: phoneOf(by) });
  }
  return made;
}

/** An exam's Bad Orders: sent on requests by anyone, marked fixed by its maker or a supervisor, fixed by a request's completion. */
function examVersions(d: Dice, seed: number): Made<AreaExam>[] {
  const maker = d.pick(EVERYONE);
  let time = at(3, 6) + d.int(0, 600) * MIN;
  let exam = examined(`ex_${seed}`, maker, time);
  const made: Made<AreaExam>[] = [{ record: exam, ctx: phoneOf(maker) }];
  const lineOf = (key: string) => (key.startsWith('row:') ? exam.rows.find((r) => `row:${r.id}` === key) : exam.conditions.find((c) => `cond:${c.id}` === key))!;
  for (let steps = d.int(0, 7); steps > 0; steps--) {
    time += d.int(1, 600) * MIN;
    const key = d.pick(EXAM_LINES);
    const line = lineOf(key);
    if (line.fixed) continue;
    const action = d.pick(['pointer', 'fixed', 'completed'] as const);
    let by: string;
    if (action === 'pointer') {
      if (line.mrfId) continue;
      by = d.pick(EVERYONE);
      exam = withMrf(exam, key, `mrf_${seed}_${key}`);
    } else if (action === 'fixed') {
      by = d.pick([maker, ...SUPERVISORS]);
      exam = withFix(exam, key, { at: time, by, ...(d.chance(0.5) ? { note: 'Guard back on.' } : null) });
    } else {
      if (!line.mrfId) continue;
      by = d.pick(EVERYONE);
      exam = withFix(exam, key, { at: time, by, note: 'Cable tied back.' });
    }
    made.push({ record: exam, ctx: phoneOf(by) });
  }
  return made;
}

/** A use of a unit, ended by its operator or by another operator's checklist on the unit. */
function useVersions(d: Dice, seed: number): Made<OperatingLog>[] {
  const operator = d.pick(CREW);
  const time = at(3, 6) + d.int(0, 600) * MIN;
  const log = inUse(`op_${seed}`, operator, 'eq_l7', time, 8100 + d.int(0, 50));
  const made: Made<OperatingLog>[] = [{ record: log, ctx: phoneOf(operator) }];
  const end = time + d.int(30, 600) * MIN;
  if (d.chance(0.4)) {
    made.push({ record: endedHere(log, end, { endMeter: log.startMeter + 6.5, ...(d.chance(0.5) ? { fuelGal: 30, notes: 'Parked at the north pad.' } : null), parkedSafely: d.chance(0.8) }), ctx: phoneOf(operator) });
  } else if (d.chance(0.6)) {
    const other = d.pick(CREW.filter((p) => p !== operator));
    made.push({ record: endedByChecklist(log, end, log.startMeter + 4.2), ctx: phoneOf(other) });
  }
  return made;
}

describe('mine made from theirs', () => {
  it('onTop gives mine back when mine was made from theirs or only adds to it', () => {
    const generators: [TimedKind, (d: Dice, seed: number) => Made<object>[], number][] = [
      ['shift', shiftVersions, 300],
      ['mrf', requestVersions, 300],
      ['inspection', checklistVersions, 100],
      ['exam', examVersions, 150],
      ['opLog', useVersions, 100],
    ];
    // Every phone a version can be merged on: each person's, and one that does not know its person yet.
    const everyPhone = [...EVERYONE.map(phoneOf), reader(null, false)];
    let pairs = 0;
    let backwards = 0;
    for (const [kind, versionsOf, count] of generators) {
      for (let seed = 1; seed <= count; seed++) {
        const made = versionsOf(dice(seed * 7919), seed);
        for (const version of made) {
          // Every version is the shape the app writes and the server holds.
          expect({ kind, seed, problem: problemWith(kind, JSON.parse(JSON.stringify(version.record)), { strict: true }) }).toEqual({ kind, seed, problem: undefined });
        }
        // Each later version is the latest of a sequence; the company may hold any version before it, or it.
        for (let j = 0; j < made.length; j++) {
          for (let i = 0; i <= j; i++) {
            const theirs = JSON.parse(JSON.stringify(made[i].record)) as object;
            const got = onTop(kind, theirs, made[j].record, made[j].ctx);
            expect({ kind, seed, i, j, ...got }).toEqual({ kind, seed, i, j, record: made[j].record, words: [] });
            pairs += 1;
            // And the other way round: the company holds the later version and the phone an earlier one, as at the
            // first merge after version 11, or where someone else built on the phone's copy. On any phone the
            // company's stands, and nothing is said.
            const later = JSON.parse(JSON.stringify(made[j].record)) as object;
            for (const phone of everyPhone) {
              const back = onTop(kind, later, made[i].record, phone);
              expect({ kind, seed, i, j, me: phone.me, ...back }).toEqual({ kind, seed, i, j, me: phone.me, record: later, words: [] });
              backwards += 1;
            }
          }
        }
      }
    }
    expect(pairs).toBeGreaterThan(5000);
    expect(backwards).toBe(pairs * everyPhone.length);
    // The sequences went through what the rules are about.
    for (const what of [
      'a lunch as the last one ends',
      'a correction of a closed shift',
      'a correction of an open shift',
      'a request given to someone else',
      'work on a supervisor’s phone',
      'work on the assignee’s phone',
    ]) {
      expect({ what, seen: (seen.get(what) ?? 0) > 5 }).toEqual({ what, seen: true });
    }
  });
});

// ---- The fixture ------------------------------------------------------------------------------------------

describe('the onTop fixture', () => {
  it('every fixture case gives its hand-written result', () => {
    for (const c of FIXTURE.cases) {
      const got = onTop(c.kind, c.theirs, c.mine, reader(c.ctx.me, c.ctx.supervisor));
      expect({ case: c.name, ...got }).toEqual({ case: c.name, record: c.result.record, words: c.result.words.map(shown) });
      for (const word of c.result.words) expect({ case: c.name, word: shown(word) }).not.toEqual({ case: c.name, word: expect.stringMatching(/[{}]/) });
      // The app's words write the typographic apostrophe (’), never a straight one.
      expect({ case: c.name, straight: c.result.words.filter((word) => word.includes("'")) }).toEqual({ case: c.name, straight: [] });
    }
    // A case for every kind and for both readers, and for each sender.
    expect(new Set(FIXTURE.cases.map((c) => c.kind))).toEqual(new Set(['shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf']));
    expect(new Set(FIXTURE.cases.map((c) => c.ctx.supervisor))).toEqual(new Set([true, false]));
    expect(new Set(FIXTURE.cases.map((c) => c.sender))).toEqual(new Set(['supervisor', 'crew', 'maker']));
    expect(new Set(FIXTURE.cases.map((c) => c.name)).size).toBe(FIXTURE.cases.length);
  });

  it('in a browser the words are the same: none of them speaks of this phone', () => {
    // The merge's words say "this browser" wherever they say "this phone". onTop's say "this phone" nowhere (the
    // correction's "another phone" is the device the shift changed on), so in a browser every case reads as it does
    // on a phone.
    for (const c of FIXTURE.cases) {
      const onAPhone = onTop(c.kind, c.theirs, c.mine, reader(c.ctx.me, c.ctx.supervisor));
      const inABrowser = onTop(c.kind, c.theirs, c.mine, { ...reader(c.ctx.me, c.ctx.supervisor), web: true });
      expect({ case: c.name, ...inABrowser }).toEqual({ case: c.name, ...onAPhone });
      expect({ case: c.name, phone: inABrowser.words.filter((word) => /this phone/i.test(word)) }).toEqual({ case: c.name, phone: [] });
    }
  });

  it('every record of the fixture reads strictly', () => {
    const ids = new Set<string>();
    for (const c of FIXTURE.cases) {
      for (const [what, record] of [['theirs', c.theirs], ['mine', c.mine], ['result', c.result.record]] as const) {
        expect({ case: c.name, what, problem: problemWith(c.kind, record, { strict: true }) }).toEqual({ case: c.name, what, problem: undefined });
        expect({ case: c.name, what, id: record.id }).toEqual({ case: c.name, what, id: c.theirs.id });
      }
      for (const w of c.with ?? []) {
        expect({ case: c.name, id: w.id, problem: problemWith(w.kind, w.record, { strict: true }) }).toEqual({ case: c.name, id: w.id, problem: undefined });
        expect(w.record.id).toBe(w.id);
      }
      // Ids are unique across the file, so the database test can push every case into one company.
      for (const id of [c.theirs.id, ...(c.with ?? []).map((w) => w.id)]) {
        expect({ case: c.name, id, seen: ids.has(id) }).toEqual({ case: c.name, id, seen: false });
        ids.add(id);
      }
    }
  });

  it('every fixture case names the sender section 5 lets make mine’s change, and what backs it', () => {
    const personOf = (c: OnTopCase) => (c.kind === 'mrf' ? c.theirs.requestedBy : c.theirs.employeeId);
    const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    for (const c of FIXTURE.cases) {
      const sender = { case: c.name, sender: c.sender };
      if (c.sender === 'supervisor') expect({ ...sender, supervisor: c.ctx.supervisor }).toEqual({ ...sender, supervisor: true });
      if (c.sender === 'maker') expect({ ...sender, me: c.ctx.me }).toEqual({ ...sender, me: personOf(c) });
      if (c.sender !== 'crew') continue;
      expect({ ...sender, supervisor: c.ctx.supervisor, theirs: c.ctx.me === personOf(c) }).toEqual({ ...sender, supervisor: false, theirs: false });
      if (sameJson(c.result.record, c.theirs)) continue;
      // What a crew member puts on someone else's record goes only as section 5 allows it.
      const requests = (c.with ?? []).filter((w) => w.kind === 'mrf').map((w) => w.record as unknown as Mrf);
      if (c.kind === 'inspection') {
        const { mrfId, ...rest } = c.result.record as unknown as Inspection;
        expect({ ...sender, rest: sameJson(rest, c.theirs), backed: requests.some((m) => m.id === mrfId && m.inspectionId === c.theirs.id) }).toEqual({ ...sender, rest: true, backed: true });
      } else if (c.kind === 'exam') {
        const result = c.result.record as unknown as AreaExam;
        const theirs = c.theirs as unknown as AreaExam;
        const lines = [...result.rows.map((l, n) => [`row:${l.id}`, l, theirs.rows[n]] as const), ...result.conditions.map((l, n) => [`cond:${l.id}`, l, theirs.conditions[n]] as const)];
        for (const [key, line, before] of lines) {
          if (sameJson(line, before)) continue;
          const naming = requests.filter((m) => m.examId === c.theirs.id && m.findingKey === key);
          const pointer = line.mrfId === before.mrfId || naming.some((m) => m.id === line.mrfId);
          const fixed = sameJson(line.fixed, before.fixed) || naming.some((m) => m.status === 'completed' && sameJson(line.fixed, { at: m.completedAt, by: m.completedBy, note: m.remarks }));
          expect({ ...sender, key, pointer, fixed }).toEqual({ ...sender, key, pointer: true, fixed: true });
        }
      } else if (c.kind === 'opLog') {
        const { endAt, endMeter, ...rest } = c.result.record as unknown as OperatingLog;
        expect({ ...sender, rest: sameJson(rest, c.theirs), ended: endAt != null && endMeter != null }).toEqual({ ...sender, rest: true, ended: true });
      } else if (c.kind === 'mrf') {
        const theirs = c.theirs as unknown as Mrf;
        expect({ ...sender, open: theirs.status !== 'completed', assignee: theirs.assignedTo === c.ctx.me }).toEqual({ ...sender, open: true, assignee: true });
      } else {
        expect({ ...sender, kind: c.kind }).toEqual({ ...sender, kind: 'a kind crew never change on someone else’s record' });
      }
    }
  });
});
