// How much a phone holds when it reads a whole year of a big company, and how long it takes to read and save it
// (docs/superpowers/specs/2026-11-30-records-reach-phones-design.md, sections 1 to 3; section 13, risks 1 and 3).
// A seeded generator makes a year of Test Pit E: 40 people on day, swing and night shifts, 25 units and four area
// sheets. The company's list holds the last version of each record at the seq of its last write, as push_records
// leaves it. A supervisor's phone and a crew phone each read the year as read_company_records sends it with no
// window, the most a sign-in is ever sent (a fresh sign-in's first read has a window and is sent less), 500 rows a
// page as the network hands them over; each merges it page by page (mergePage) and trims it (trimReceived). The
// rules the test checks the trim with are written here from the spec's tables, not taken from keep.ts. With
// PRINT_MEASURES=1 it prints what each phone holds and how long each step took. Every person, unit, area and
// company here is made up.
import { AREA_CONDITIONS, buildExam, withFix, withMrf, type ConditionMark, type ExamDraft, type RowMark } from '../areaExam';
import { KEEP_BYTES, trimReceived, type KeepPatch, type TimedKind } from '../keep';
import { mergePage, type MergeContext, type Merged, type MergeState } from '../merge';
import { freshReceiving, RECEIVE_READS } from '../receive';
import { revOf, sharedSettings, warmRevs, type ReceivedRow, type SyncKind } from '../sync';
import { checklistFor, CHECKLIST_ID, inspectionResult } from '../templates';
import { startedLunch } from '../time';
import type {
  AreaExam,
  AreaSheet,
  ChecklistItem,
  DeniedPunch,
  Employee,
  Equipment,
  EquipmentCategory,
  ExamColumn,
  GeoStamp,
  Inspection,
  InspectionAnswer,
  LeaveEntry,
  LeaveType,
  Mrf,
  OperatingLog,
  Punch,
  Role,
  Settings,
  Shift,
  ShiftName,
} from '../types';
import { DAY, HOUR, MIN } from '../../util/format';
import { seededRandom } from '../../util/hash';

// ---- The year ---------------------------------------------------------------------------------------------------

/** The seed of the year: the same year on every run. */
const SEED = 20_261_130;
/** The year runs from the midnight that begins its first day, on the phones' own clock, for 365 days. */
const START = new Date(2025, 11, 1).getTime();
const DAYS = 365;
/** Both phones read it in the middle of the morning of its last day, with the day shift on the clock. */
const NOW = new Date(2026, 10, 30, 10, 0).getTime();
/**
 * Where each phone's window begins (spec section 1): the midnight that begins the day 70 days before NOW's day on a
 * supervisor's phone, and 7 days before it on a crew phone. Written here, not taken from keep.ts, so the trim is held
 * to the spec's days.
 */
const WINDOW: Record<Role, number> = { supervisor: new Date(2026, 8, 21).getTime(), employee: new Date(2026, 10, 23).getTime() };
/** The most other people's closed records may take on a phone (spec section 3): 8 MiB. */
const BUDGET = 8_388_608;
/** Rows a page: the most read_company_records gives a call. */
const PAGE = 500;
const COMPANY = 'company-e';
/** The time each test may take. */
const LIMIT_MS = 30_000;

const rand = seededRandom(SEED);
const chance = (p: number) => rand() < p;
const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)];

/** An id as the app's uid makes one: a prefix, the time in base 36 and twelve random characters. */
function idOf(prefix: string, time: number): string {
  let tail = '';
  while (tail.length < 12) tail += Math.floor(rand() * 36).toString(36);
  return `${prefix}${time.toString(36)}${tail}`;
}

/** `minutes` after the midnight that begins day `d` of the year, on the phones' own clock: past 24 hours is the next day. */
function at(d: number, minutes: number): number {
  const t = new Date(START);
  t.setDate(t.getDate() + d);
  t.setHours(0, minutes, 0, 0);
  return t.getTime();
}

const CREWS: readonly ShiftName[] = ['day', 'swing', 'night'];
/** When each shift clocks in, in minutes after midnight. A shift is ten and a half hours, a lunch four and a half in. */
const SHIFT_START: Record<ShiftName, number> = { day: 6 * 60, swing: 14 * 60, night: 22 * 60 };
const SHIFT_MINUTES = 630;
const LUNCH_AFTER = 270;
/** The days the plant is closed and everyone is paid a holiday, as month * 100 + date. */
const HOLIDAYS = new Set([11 * 100 + 25, 0 * 100 + 1, 6 * 100 + 4, 10 * 100 + 26]);
const holiday = (d: number) => {
  const t = new Date(at(d, 0));
  return HOLIDAYS.has(t.getMonth() * 100 + t.getDate());
};

interface Person {
  id: string;
  /** The server account that sends the person's records. */
  account: string;
  role: Role;
  title: string;
  crew: ShiftName;
  /** Which five days of seven the person works. */
  offset: number;
}

// Crew 01 to 04 are supervisors (Crew 04 in the office, who enters paid leave), Crew 05 to 08 mechanics, and the rest
// equipment operators, a third on each shift.
const PEOPLE: readonly Person[] = Array.from({ length: 40 }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return {
    id: `crew_${n}`,
    account: `acct_${n}`,
    role: i < 4 ? 'supervisor' : 'employee',
    title: i < 4 ? 'Shift supervisor' : i < 8 ? 'Mechanic' : 'Equipment operator',
    crew: i < 8 ? (['day', 'swing', 'night', 'day'] as const)[i % 4] : CREWS[(i - 8) % 3],
    offset: i % 7,
  };
});
const PERSON = new Map(PEOPLE.map((p) => [p.id, p]));
const personOf = (id: string) => PERSON.get(id)!;
const OFFICE = personOf('crew_04');
const LEAD: Record<ShiftName, Person> = { day: personOf('crew_01'), swing: personOf('crew_02'), night: personOf('crew_03') };
const MECHANICS: Record<ShiftName, Person[]> = { day: [personOf('crew_05'), personOf('crew_08')], swing: [personOf('crew_06')], night: [personOf('crew_07')] };
const isOperator = (p: Person) => p.title === 'Equipment operator';

const SETTINGS = {
  company: { name: 'Test Pit E', state: 'NV', pay: null },
  site: { name: 'Test Pit E', center: { lat: 40.001, lng: -105.001 }, radiusM: 800 },
  workweekStartsOn: 0,
  allowSectionAllOk: false,
};

const FLEET: readonly EquipmentCategory[] = [
  ...Array<EquipmentCategory>(8).fill('haul_truck'),
  ...Array<EquipmentCategory>(4).fill('loader'),
  ...Array<EquipmentCategory>(3).fill('excavator'),
  'dozer',
  'dozer',
  'grader',
  'grader',
  'water_truck',
  'water_truck',
  'light_vehicle',
  'light_vehicle',
  'skid_steer',
  'forklift',
];
/** The machines with a bed: the checklist's last line is N/A on the rest. */
const HAS_BED: readonly EquipmentCategory[] = ['haul_truck', 'water_truck', 'light_vehicle'];

const lines = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `line-${i + 1}`, label: `Line ${i + 1}` }));
const SHEETS: readonly AreaSheet[] = [
  { id: 'area-1', title: 'Area 1', rows: lines(8), active: true },
  { id: 'area-2', title: 'Area 2', rows: lines(6), active: true },
  { id: 'area-3', title: 'Area 3', rows: lines(10), active: true },
  { id: 'area-4', title: 'Area 4', rows: lines(5), active: true, single: true },
];
/** The conditions that do not apply in each area. */
const NOT_HERE: Record<string, readonly string[]> = {
  'area-1': [],
  'area-2': ['pulleys', 'belt_components'],
  'area-3': ['haul_roads'],
  'area-4': ['pulleys', 'belt_components', 'estops'],
};
const COLUMNS: readonly ExamColumn[] = ['guarding', 'electrical', 'access'];

const CHECKLIST_NOTES: Record<string, string> = {
  lights: 'Left headlight out.',
  tires: 'Front left tire low.',
  windows_mirrors: 'Right mirror cracked.',
  hyd_cyl_hoses: 'Hose weeping at the lift cylinder.',
  warning_lights: 'Beacon not turning.',
  gauges: 'Fuel gauge stuck.',
  appearance_damage: 'Step bent on the left side.',
  batteries: 'Battery hold-down loose.',
  engine_oil: 'Oil seeping at the pan.',
  wheel_chocks: 'One chock missing.',
  steering: 'Steering pulls to the right.',
  brakes: 'Parking brake slips on the grade.',
  backup_alarm_horn: 'Backup alarm not sounding.',
  seatbelts: 'Seat belt will not latch.',
  controls: 'Joystick sticks to the left.',
  fire_extinguisher: 'Extinguisher gauge in the red.',
};
const noteFor = (item: ChecklistItem) => CHECKLIST_NOTES[item.id] ?? `${item.label} needs a look.`;
const EXAM_NOTES = ['Guard loose at the tail.', 'Cover off the junction box.', 'Handrail bent at the landing.', 'Spillage under the belt.', 'Berm low by the ramp.', 'Light out on the stairs.'];
const REMARKS = ['Replaced the part and tested it.', 'Adjusted and tested.', 'Repaired and checked with the operator.', 'Tightened and tested.'];
const PLACE_PROBLEMS = ['Walkway light out.', 'Water line leaking.', 'Gate latch broken.', 'Ladder rung loose.'];

function geo(inside: boolean): GeoStamp {
  return {
    lat: Math.round((40.001 + rand() * 0.004) * 1e5) / 1e5,
    lng: Math.round((-105.001 - rand() * 0.004) * 1e5) / 1e5,
    accuracyM: between(4, 20),
    distanceM: inside ? between(40, 700) : between(1500, 5000),
    inside,
    source: 'gps',
  };
}
const punchAt = (time: number): Punch => ({ at: time, geo: geo(true) });

/** A record as the company's list holds it: its last version, at the seq of its last write. */
interface Stored {
  kind: SyncKind;
  id: string;
  data: object;
  /** The account that first sent it, and whether it was a supervisor's (created_by, created_by_supervisor). */
  account: string;
  bySupervisor: boolean;
  /** When it first reached the server (created_at), and when it was last written, which gives its seq. */
  firstAt: number;
  lastAt: number;
  rev: string;
  seq: number;
}

/** How the year turned out: what the test says it has, and asserts it has. */
interface Made {
  checklistsWithBadOrder: number;
  sentOnRequest: number;
  neverSent: number;
  /** Checklists that found it again and went on their operator's open request, as createMrf puts them. */
  onAnOpenRequest: number;
  examsWithBadOrder: number;
  examSentOnRequest: number;
  fixedByHand: number;
  neverFixed: number;
  /** Shifts before today with no clock-out, and those a supervisor set the end of. */
  shiftsLeftOpen: number;
  endsSet: number;
  requests: number;
  completed: number;
}

/**
 * The year, made day by day: who works, their shifts and turned-down punches, paid leave, a checklist on most
 * units each day with the use made under it, a pre shift exam of each area every shift, and the requests made
 * from Bad Orders and for places. Each record is written as the app's store writes it, and its life (a lunch,
 * a clock-out, a request assigned, started and completed, a date fixed) only up to NOW.
 */
function makeYear(): { table: Stored[]; made: Made } {
  const made: Made = {
    checklistsWithBadOrder: 0,
    sentOnRequest: 0,
    neverSent: 0,
    onAnOpenRequest: 0,
    examsWithBadOrder: 0,
    examSentOnRequest: 0,
    fixedByHand: 0,
    neverFixed: 0,
    shiftsLeftOpen: 0,
    endsSet: 0,
    requests: 0,
    completed: 0,
  };
  const BEFORE = START - 2 * DAY;
  const stored: Omit<Stored, 'rev' | 'seq'>[] = [];
  const add = (kind: SyncKind, id: string, data: object, who: Person, firstAt: number, lastAt = firstAt) => {
    const entry = { kind, id, data, account: who.account, bySupervisor: who.role === 'supervisor', firstAt, lastAt };
    stored.push(entry);
    return entry;
  };

  // The four kinds, from the office before the year began. Each unit is written again by its last checklist.
  add('settings', 'company', SETTINGS, OFFICE, BEFORE);
  PEOPLE.forEach((p, i) => {
    const employee: Employee = { id: p.id, firstName: 'Crew', lastName: p.id.slice(5), role: p.role, title: p.title, active: true, payrollId: `P-${1001 + i}` };
    add('employee', p.id, employee, OFFICE, BEFORE);
  });
  for (const sheet of SHEETS) add('areaSheet', sheet.id, sheet, OFFICE, BEFORE);
  const units = FLEET.map((category, i) => {
    const record: Equipment = {
      id: `unit_${101 + i}`,
      unit: String(101 + i),
      category,
      make: 'Made-up',
      model: `M${10 + i}`,
      status: 'ready',
      meter: category === 'light_vehicle' ? 21_000 + i * 977 : 1_200 + i * 431,
      meterUnit: category === 'light_vehicle' ? 'mi' : 'hrs',
    };
    return {
      record,
      entry: add('equipment', record.id, record, OFFICE, BEFORE),
      crew: CREWS[i % 3],
      /** A red tag keeps it parked until then. */
      parkedUntil: -Infinity,
      /** Its operator's open request, that a later checklist of theirs can go on. */
      open: null as { mrfId: string; by: string; itemId: string; note: string; until: number } | null,
      /** Open requests about it, for its status at the end. */
      requests: [] as Mrf[],
    };
  });
  /** Requests about a place, for createMrf's rule of one request for the same words from the same person. */
  const placeRequests: { by: string; location: string; description: string; until: number }[] = [];

  let number = 1001;
  /** A request as createMrf makes it, with its life up to NOW: assigned by the shift's supervisor, started and mostly completed by a mechanic. */
  function request(by: Person, createdAt: number, crew: ShiftName, fields: Pick<Mrf, 'description' | 'priority' | 'items' | 'taggedOut'> & Partial<Mrf>) {
    const mrf: Mrf = {
      id: idOf('mrf_', createdAt),
      number: number++,
      requestedBy: by.id,
      createdAt,
      ...fields,
      status: 'open',
      history: [{ at: createdAt, by: by.id, status: 'open' }],
    };
    const entry = add('mrf', mrf.id, mrf, by, createdAt);
    const mechanic = pick(MECHANICS[crew]);
    const assignedAt = createdAt + between(10, 180) * MIN;
    const startedAt = assignedAt + between(30, 1200) * MIN;
    const doneAt = startedAt + between(60, 3000) * MIN;
    // A few wait on parts, and are not completed this year.
    const stalls = chance(0.05);
    if (assignedAt <= NOW) {
      mrf.assignedTo = mechanic.id;
      mrf.history.push({ at: assignedAt, by: LEAD[crew].id, status: 'open', assignedTo: mechanic.id });
      entry.lastAt = assignedAt;
    }
    if (assignedAt <= NOW && startedAt <= NOW) {
      mrf.status = 'in_progress';
      mrf.history.push({ at: startedAt, by: mechanic.id, status: 'in_progress' });
      entry.lastAt = startedAt;
    }
    if (assignedAt <= NOW && startedAt <= NOW && doneAt <= NOW && !stalls) {
      const remarks = pick(REMARKS);
      mrf.status = 'completed';
      mrf.completedAt = doneAt;
      mrf.completedBy = mechanic.id;
      mrf.remarks = remarks;
      mrf.timeSpent = between(25, 800);
      mrf.history.push({ at: doneAt, by: mechanic.id, status: 'completed', note: remarks });
      entry.lastAt = doneAt;
      made.completed += 1;
    }
    made.requests += 1;
    return mrf;
  }

  for (let d = 0; d < DAYS; d++) {
    // Who works, and paid leave. On a holiday everyone is paid one and nobody works.
    const working: Record<ShiftName, { person: Person; clockIn: number }[]> = { day: [], swing: [], night: [] };
    const paid = (p: Person, type: LeaveType, enteredAt: number) => {
      const entry: LeaveEntry = { id: idOf('lv_', enteredAt), employeeId: p.id, day: at(d, 0), type, hours: 1000, enteredBy: OFFICE.id, at: enteredAt };
      add('leave', entry.id, entry, OFFICE, enteredAt);
    };
    const closed = holiday(d);
    for (const p of PEOPLE) {
      if (closed) {
        paid(p, 'holiday', at(d - 7, 9 * 60));
        continue;
      }
      if ((d + p.offset) % 7 >= 5) continue;
      if (chance(0.02)) {
        paid(p, 'pto', at(d - 3, 9 * 60));
        continue;
      }
      if (chance(0.008)) {
        paid(p, 'sick', at(d, 9 * 60));
        continue;
      }
      const clockIn = at(d, SHIFT_START[p.crew] + between(-8, 6));
      if (clockIn > NOW) continue;
      if (chance(0.02)) {
        const time = clockIn - between(1, 6) * MIN;
        const punch: DeniedPunch = { id: idOf('dn_', time), employeeId: p.id, at: time, action: 'clock_in', reason: chance(0.7) ? 'outside' : 'weak_gps', geo: geo(false) };
        add('denied', punch.id, punch, p, time);
      }
      const lunchAt = clockIn + (LUNCH_AFTER + between(-20, 20)) * MIN;
      const outAt = at(d, SHIFT_START[p.crew] + SHIFT_MINUTES + between(-5, 15));
      const shift: Shift = {
        id: idOf('sh_', clockIn),
        employeeId: p.id,
        clockIn: chance(0.01) ? { at: clockIn, noLocation: 'off' } : punchAt(clockIn),
        lunches: lunchAt <= NOW ? [startedLunch(punchAt(lunchAt))] : [],
        breaks: [],
      };
      const entry = add('shift', shift.id, shift, p, clockIn, lunchAt <= NOW ? lunchAt : clockIn);
      if (outAt <= NOW) {
        if (chance(0.001)) {
          // No clock-out: a supervisor sets the end once it is 16 hours old, or nobody does and it stays open.
          const setAt = outAt + between(16, 40) * HOUR;
          if (chance(0.5) && setAt <= NOW) {
            shift.clockOut = { at: outAt };
            shift.edits = [{ at: setAt, byEmployeeId: LEAD[p.crew].id, field: 'clockOut', to: outAt, reason: 'Confirmed the end time with the crew.' }];
            entry.lastAt = setAt;
            made.endsSet += 1;
          } else made.shiftsLeftOpen += 1;
        } else {
          shift.clockOut = punchAt(outAt);
          entry.lastAt = outAt;
          const movedAt = outAt + between(16, 30) * HOUR;
          if (chance(0.002) && movedAt <= NOW) {
            const to = outAt - between(10, 60) * MIN;
            shift.clockOut = { at: to };
            shift.edits = [{ at: movedAt, byEmployeeId: LEAD[p.crew].id, field: 'clockOut', from: outAt, to, reason: 'Left early, as agreed.' }];
            entry.lastAt = movedAt;
          }
        }
      }
      working[p.crew].push({ person: p, clockIn });
    }

    // A checklist on most units, by an operator of the unit's shift, and the use made under it.
    for (const unit of units) {
      const operators = working[unit.crew].filter((w) => isOperator(w.person));
      if (!operators.length || !chance(0.85)) continue;
      const { person: operator, clockIn } = pick(operators);
      const submittedAt = clockIn + between(8, 25) * MIN;
      if (submittedAt > NOW || submittedAt < unit.parkedUntil) continue;
      const template = checklistFor(unit.record.category);
      const answers: InspectionAnswer[] = template.items.map((item) => ({
        itemId: item.id,
        answer: item.id === 'bed_condition' && !HAS_BED.includes(unit.record.category) ? 'na' : 'ok',
      }));
      const badOrder = (item: ChecklistItem, note: string) => {
        answers[template.items.indexOf(item)] = { itemId: item.id, answer: 'bo', note };
      };
      // Their own open request on it, found again: the checklist goes on that request (createMrf's twin).
      const again = unit.open && unit.open.by === operator.id && unit.open.until > submittedAt && chance(0.6) ? unit.open : null;
      // A new Bad Order on one checklist in twenty, on a safety line about one time in seven.
      const critical = chance(0.15);
      const found = !again && chance(0.05) ? pick(template.items.filter((item) => !!item.critical === critical)) : null;
      if (again) badOrder(template.items.find((item) => item.id === again.itemId)!, again.note);
      if (found) badOrder(found, noteFor(found));
      const result = inspectionResult(template, answers);
      const checklist: Inspection = {
        id: idOf('in_', submittedAt),
        equipmentId: unit.record.id,
        category: unit.record.category,
        employeeId: operator.id,
        templateId: CHECKLIST_ID,
        templateVersion: template.version,
        startedAt: submittedAt - between(4, 9) * MIN,
        submittedAt,
        meter: unit.record.meter,
        answers,
        result,
        ...(chance(0.3) ? { fuelGal: between(20, 120) } : null),
        ...(result === 'defect' ? { decision: chance(0.6) ? ('operate' as const) : ('parked' as const) } : null),
      };
      const entry = add('inspection', checklist.id, checklist, operator, submittedAt);
      unit.entry.lastAt = submittedAt;
      if (again) {
        checklist.mrfId = again.mrfId;
        entry.lastAt = submittedAt + 2 * MIN;
        made.onAnOpenRequest += 1;
      }
      if (found) {
        made.checklistsWithBadOrder += 1;
        // Sent from the result screen by the operator, or later from the open Bad Orders by the shift's supervisor; or never.
        const by = chance(0.7) ? operator : LEAD[unit.crew];
        const createdAt = submittedAt + (by === operator ? between(1, 4) : between(30, 240)) * MIN;
        if (chance(0.8) && createdAt <= NOW) {
          const mrf = request(by, createdAt, unit.crew, {
            equipmentId: unit.record.id,
            description: noteFor(found),
            priority: critical ? 'safety' : chance(0.5) ? 'high' : 'routine',
            items: [{ label: found.label }],
            meter: unit.record.meter,
            taggedOut: critical,
            inspectionId: checklist.id,
          });
          checklist.mrfId = mrf.id;
          entry.lastAt = createdAt;
          unit.requests.push(mrf);
          const until = mrf.status === 'completed' ? mrf.completedAt! : Infinity;
          if (critical) unit.parkedUntil = until;
          else if (by === operator) unit.open = { mrfId: mrf.id, by: by.id, itemId: found.id, note: noteFor(found), until };
          made.sentOnRequest += 1;
        } else {
          // Never sent on a request: the Bad Order stays open. A red tag on it is dealt with off the record.
          if (critical) unit.parkedUntil = submittedAt + between(1, 3) * DAY;
          made.neverSent += 1;
        }
      }
      if (result !== 'bad_order' && checklist.decision !== 'parked' && chance(0.75)) {
        const startAt = submittedAt + between(3, 12) * MIN;
        if (startAt <= NOW) {
          const hours = between(6, 9);
          const use: OperatingLog = { id: idOf('use_', startAt), equipmentId: unit.record.id, employeeId: operator.id, inspectionId: checklist.id, startAt, startMeter: unit.record.meter };
          // Ended, or still in use at NOW.
          const endAt = startAt + hours * HOUR - between(0, 40) * MIN;
          if (endAt <= NOW) {
            const run = unit.record.meterUnit === 'mi' ? hours * 9 : hours;
            use.endAt = endAt;
            use.endMeter = use.startMeter + run;
            use.parkedSafely = true;
            if (chance(0.2)) use.fuelGal = between(10, 60);
            unit.record.meter += run;
          }
          add('opLog', use.id, use, operator, startAt, use.endAt ?? startAt);
        }
      }
    }

    // A pre shift exam of each area every shift, by the shift's supervisor or one of its operators.
    for (const crew of CREWS) {
      const examiners = working[crew].filter((w) => w.person.role === 'supervisor' || isOperator(w.person));
      if (!examiners.length) continue;
      for (const sheet of SHEETS) {
        const lead = examiners.find((w) => w.person === LEAD[crew]);
        const examiner = lead && chance(0.25) ? lead.person : pick(examiners).person;
        const submittedAt = at(d, SHIFT_START[crew] + between(15, 45));
        if (submittedAt > NOW) continue;
        const notHere = NOT_HERE[sheet.id];
        const draft: ExamDraft = {
          sheetId: sheet.id,
          sheet,
          shift: crew,
          startedAt: submittedAt - between(12, 25) * MIN,
          rows: Object.fromEntries(sheet.rows.map((row): [string, RowMark] => [row.id, { answer: 'ok' }])),
          others: [],
          conditions: Object.fromEntries(AREA_CONDITIONS.map((c): [string, ConditionMark] => [c.id, { answer: notHere.includes(c.id) ? 'na' : 'ok' }])),
        };
        let finding: { key: string; label: string; note: string; danger: boolean } | null = null;
        if (chance(0.03)) {
          const note = pick(EXAM_NOTES);
          const danger = chance(0.2);
          if (chance(0.6)) {
            const row = pick(sheet.rows);
            draft.rows[row.id] = { answer: 'bo', columns: [pick(COLUMNS)], note, ...(danger ? { danger } : null) };
            finding = { key: `row:${row.id}`, label: row.label, note, danger };
          } else {
            const condition = pick(AREA_CONDITIONS.filter((c) => !notHere.includes(c.id)));
            draft.conditions[condition.id] = { answer: 'bo', note, ...(danger ? { danger } : null) };
            finding = { key: `cond:${condition.id}`, label: condition.label, note, danger };
          }
        }
        const built = buildExam(sheet, draft, { id: idOf('exam_', submittedAt), employeeId: examiner.id, submittedAt });
        if (!built.ok) throw new Error(built.error);
        let exam = built.exam;
        let lastAt = submittedAt;
        if (finding) {
          made.examsWithBadOrder += 1;
          const roll = rand();
          const by = chance(0.7) ? examiner : LEAD[crew];
          const createdAt = submittedAt + between(5, 90) * MIN;
          const fixAt = submittedAt + between(60, 2880) * MIN;
          if (roll < 0.75 && createdAt <= NOW) {
            // Sent on a request, whose completion records the date fixed on the exam (completeMrf).
            const mrf = request(by, createdAt, crew, {
              location: sheet.title,
              description: finding.note,
              priority: finding.danger ? 'safety' : chance(0.5) ? 'high' : 'routine',
              items: [{ label: finding.label }],
              taggedOut: false,
              examId: exam.id,
              findingKey: finding.key,
            });
            exam = withMrf(exam, finding.key, mrf.id);
            lastAt = createdAt;
            if (mrf.status === 'completed') {
              exam = withFix(exam, finding.key, { at: mrf.completedAt!, by: mrf.completedBy!, note: mrf.remarks });
              lastAt = mrf.completedAt!;
            }
            made.examSentOnRequest += 1;
          } else if (roll < 0.9 && fixAt <= NOW) {
            // Fixed on the shift, and the date recorded by hand (markFixed).
            exam = withFix(exam, finding.key, { at: fixAt, by: by.id, note: 'Fixed on the shift.' });
            lastAt = fixAt;
            made.fixedByHand += 1;
          } else made.neverFixed += 1;
        }
        add('exam', exam.id, exam, examiner, submittedAt, lastAt);
      }
    }

    // Now and then a request about a place, not a unit or an exam.
    if (chance(0.12)) {
      const crew = pick(CREWS);
      if (working[crew].length) {
        const by = pick(working[crew]).person;
        const createdAt = at(d, SHIFT_START[crew] + between(60, 480));
        const location = pick(SHEETS).title;
        const description = pick(PLACE_PROBLEMS);
        const twice = placeRequests.some((r) => r.by === by.id && r.location === location && r.description === description && r.until > createdAt);
        if (createdAt <= NOW && !twice) {
          const mrf = request(by, createdAt, crew, { location, description, priority: 'routine', items: [], taggedOut: false });
          placeRequests.push({ by: by.id, location, description, until: mrf.status === 'completed' ? mrf.completedAt! : Infinity });
        }
      }
    }
  }

  // Each unit's status as the requests about it leave it: out of service while a red-tagged one is open, a defect while any is.
  for (const unit of units) {
    const open = unit.requests.filter((m) => m.status !== 'completed');
    unit.record.status = open.some((m) => m.taggedOut) ? 'out_of_service' : open.length ? 'defect' : 'ready';
  }

  // The company's list: each record at the seq of its last write, with its version as the phone that sent it worked it out.
  const ORDER: readonly SyncKind[] = ['settings', 'employee', 'equipment', 'areaSheet', 'shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf'];
  stored.sort((a, b) => a.lastAt - b.lastAt || a.firstAt - b.firstAt || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const table = stored.map((s, i): Stored => ({ ...s, rev: revOf(s.data), seq: i + 1 }));
  return { table, made };
}

// ---- The read ---------------------------------------------------------------------------------------------------

interface Phone {
  name: string;
  person: Person;
  role: Role;
  /** From when its sign-in reads its person's time and leave (roster.person_from): its claim, a week before the year. */
  personFrom: number;
}
const SUPERVISORS_PHONE: Phone = { name: 'Supervisor’s phone (Crew 01)', person: LEAD.day, role: 'supervisor', personFrom: START - 7 * DAY };
const CREW_PHONE: Phone = { name: 'Crew phone (Crew 15)', person: personOf('crew_15'), role: 'employee', personFrom: START - 7 * DAY };

/** The four kinds every phone works from, and the kinds every member reads (read_company_records). */
const FOUR_KINDS: readonly SyncKind[] = ['settings', 'employee', 'equipment', 'areaSheet'];
const EVERY_MEMBER_READS: readonly SyncKind[] = [...FOUR_KINDS, 'inspection', 'opLog', 'exam', 'mrf'];

/**
 * Who reads what, read_company_records' one rule (its latest definition, 20261130000400_people_linked.sql): a
 * supervisor, every kind; any other member, the kinds every member reads, the shifts and turned-down punches their own
 * account sent as crew, and the shifts, turned-down punches and paid leave about their row's person that first reached
 * the server at or after person_from.
 */
function reads(phone: Phone, s: Stored): boolean {
  if (phone.role === 'supervisor' || EVERY_MEMBER_READS.includes(s.kind)) return true;
  if ((s.kind === 'shift' || s.kind === 'denied') && s.account === phone.person.account && !s.bySupervisor) return true;
  if (s.kind !== 'shift' && s.kind !== 'denied' && s.kind !== 'leave') return false;
  return s.firstAt >= phone.personFrom && (s.data as { employeeId?: unknown }).employeeId === phone.person.id;
}

/** What read_company_records sends a phone's sign-in with no window, in seq order: a person without a payroll ID to anyone but a supervisor. */
function sentTo(table: readonly Stored[], phone: Phone): ReceivedRow[] {
  return table
    .filter((s) => reads(phone, s))
    .map((s) => {
      let data = s.data;
      if (s.kind === 'employee' && phone.role !== 'supervisor') {
        const copy: Partial<Employee> = { ...(s.data as Employee) };
        delete copy.payrollId;
        data = copy;
      }
      return { kind: s.kind, id: s.id, rev: s.rev, seq: s.seq, deleted: false, data };
    });
}

// ---- A phone reading it -----------------------------------------------------------------------------------------

/** A phone connected to Test Pit E that reads every kind and holds nothing yet. */
function emptyPhone(role: Role): MergeState {
  const settings: Settings = {
    company: { name: '', state: '', pay: null },
    site: null,
    workweekStartsOn: 0,
    lunchReminders: true,
    allowSectionAllOk: false,
    demoLocation: 'gps',
  };
  return {
    employees: [],
    equipment: [],
    areaSheets: [],
    settings,
    shifts: [],
    denied: [],
    leave: [],
    inspections: [],
    opLogs: [],
    exams: [],
    mrfs: [],
    mrfSeq: 1001,
    synced: {},
    receiving: { ...freshReceiving(COMPANY, role), reads: RECEIVE_READS },
  };
}

/** The store as a page leaves it (applyReceived). */
const applied = (m: Merged): MergeState => ({
  employees: m.employees,
  equipment: m.equipment,
  areaSheets: m.areaSheets,
  settings: m.settings,
  shifts: m.shifts,
  denied: m.denied,
  leave: m.leave,
  inspections: m.inspections,
  opLogs: m.opLogs,
  exams: m.exams,
  mrfs: m.mrfs,
  mrfSeq: m.mrfSeq,
  synced: m.synced,
  receiving: m.receiving,
});

interface Measured {
  rows: ReceivedRow[];
  /** The phone once every page is merged, before the trim. */
  read: MergeState;
  patch: KeepPatch;
  /** What the phone saves of the store once trimmed: the lists, the versions and receiving (trimKept). */
  saved: MergeState;
  pageMs: number[];
  trimMs: number;
  warmMs: number;
  stringifyMs: number;
  savedBytes: number;
}

/**
 * The phone reads what it is sent, a page at a time and then the empty page that ends the read, each page as the
 * network hands it over (JSON, so no record's version is known yet); then trims (trimKept). Timed: each page's merge,
 * the trim, warmRevs over what stays as a start of the app reads it (nothing known), and JSON.stringify of what it saves.
 */
async function readAndTrim(table: readonly Stored[], phone: Phone): Promise<Measured> {
  const ctx: MergeContext = {
    me: phone.person.id,
    whose: [phone.person.id],
    supervisor: phone.role === 'supervisor',
    web: false,
    now: NOW,
    nameOf: (id) => (id && PERSON.has(id) ? `Crew ${id.slice(5)}` : 'another person'),
    unitOf: (id) => (id?.startsWith('unit_') ? id.slice(5) : 'a unit no longer in the fleet'),
  };
  const rows = sentTo(table, phone);
  const pages: ReceivedRow[][] = [];
  for (let i = 0; i < rows.length; i += PAGE) pages.push(rows.slice(i, i + PAGE));
  pages.push([]);
  let state = emptyPhone(phone.role);
  const pageMs: number[] = [];
  for (const page of pages) {
    const wire = JSON.parse(JSON.stringify(page)) as ReceivedRow[];
    const begun = performance.now();
    const merged = mergePage(state, wire, ctx);
    pageMs.push(performance.now() - begun);
    state = applied(merged);
  }

  const r = state.receiving;
  const trimBegun = performance.now();
  const patch = trimReceived(
    { ...state, sent: r.sent, held: r.held, unconfirmed: r.unconfirmed, keptFrom: r.keptFrom },
    { now: NOW, me: phone.person.id, role: phone.role, budgetBytes: KEEP_BYTES.phone },
  );
  const trimMs = performance.now() - trimBegun;
  const saved: MergeState = {
    ...state,
    shifts: patch.shifts,
    denied: patch.denied,
    leave: patch.leave,
    inspections: patch.inspections,
    opLogs: patch.opLogs,
    exams: patch.exams,
    mrfs: patch.mrfs,
    synced: patch.synced,
    receiving: { ...r, sent: patch.sent, keptFrom: patch.keptFrom },
  };

  const stringifyBegun = performance.now();
  const json = JSON.stringify(saved);
  const stringifyMs = performance.now() - stringifyBegun;

  const fresh = JSON.parse(json) as MergeState;
  const warmBegun = performance.now();
  await warmRevs(
    [fresh.employees, fresh.equipment, fresh.areaSheets, fresh.shifts, fresh.denied, fresh.leave, fresh.inspections, fresh.opLogs, fresh.exams, fresh.mrfs, [sharedSettings(fresh.settings)]],
    () => Promise.resolve(),
  );
  const warmMs = performance.now() - warmBegun;

  return { rows, read: state, patch, saved, pageMs, trimMs, warmMs, stringifyMs, savedBytes: bytesIn(json) };
}

// ---- The rules the trim is checked with, from the spec's tables ------------------------------------------------

type Lists = Pick<MergeState, 'shifts' | 'denied' | 'leave' | 'inspections' | 'opLogs' | 'exams' | 'mrfs'>;
const LISTS: readonly (readonly [TimedKind, keyof Lists])[] = [
  ['shift', 'shifts'],
  ['denied', 'denied'],
  ['leave', 'leave'],
  ['inspection', 'inspections'],
  ['opLog', 'opLogs'],
  ['exam', 'exams'],
  ['mrf', 'mrfs'],
];
interface Held {
  kind: TimedKind;
  key: string;
  record: { id: string };
}
function heldIn(lists: Lists): Map<string, Held> {
  const held = new Map<string, Held>();
  for (const [kind, list] of LISTS) {
    for (const record of lists[list] as readonly { id: string }[]) held.set(`${kind}:${record.id}`, { kind, key: `${kind}:${record.id}`, record });
  }
  return held;
}

/** When a record happened (section 2's table). Every record of this year has its time. */
function happened({ kind, record }: Held): number {
  switch (kind) {
    case 'shift':
      return (record as Shift).clockIn.at;
    case 'denied':
      return (record as DeniedPunch).at;
    case 'leave':
      return (record as LeaveEntry).day;
    case 'inspection':
      return (record as Inspection).submittedAt;
    case 'exam':
      return (record as AreaExam).submittedAt;
    case 'opLog':
      return (record as OperatingLog).startAt;
    case 'mrf': {
      const mrf = record as Mrf;
      return Math.max(mrf.createdAt, mrf.completedAt ?? mrf.createdAt);
    }
  }
}

/**
 * Whether a record is open (section 2's table): a shift with no clock-out, a use not ended, a request not completed,
 * an exam with a Bad Order line with no date fixed, a checklist with a Bad Order whose request is not completed with a date.
 */
function isOpen({ kind, record }: Held, requests: ReadonlyMap<string, Mrf>): boolean {
  switch (kind) {
    case 'shift':
      return (record as Shift).clockOut === undefined;
    case 'opLog':
      return (record as OperatingLog).endAt === undefined;
    case 'mrf':
      return (record as Mrf).status !== 'completed';
    case 'exam': {
      const exam = record as AreaExam;
      return (
        exam.rows.some((row) => !row.fixed && [row.guarding, row.electrical, row.access].includes('bo')) ||
        exam.conditions.some((c) => !c.fixed && c.answer === 'bo')
      );
    }
    case 'inspection': {
      const checklist = record as Inspection;
      if (!checklist.answers.some((a) => a.answer === 'bo')) return false;
      const mrf = checklist.mrfId ? requests.get(checklist.mrfId) : undefined;
      return !(mrf?.status === 'completed' && mrf.completedAt !== undefined);
    }
    default:
      return false;
  }
}

/** Whether a record is the phone's person's own: about them, or for a request, asked for by them. */
const isOwn = ({ kind, record }: Held, me: string) => (kind === 'mrf' ? (record as Mrf).requestedBy : (record as Partial<Shift>).employeeId) === me;

/** The keys of what a record points at (section 1's links): a request; the checklist or exam a request was made from; a use's checklist. */
function pointsAt({ kind, record }: Held): string[] {
  switch (kind) {
    case 'inspection': {
      const { mrfId } = record as Inspection;
      return mrfId ? [`mrf:${mrfId}`] : [];
    }
    case 'exam': {
      const { rows, conditions } = record as AreaExam;
      return [...rows, ...conditions].flatMap((line) => (line.mrfId ? [`mrf:${line.mrfId}`] : []));
    }
    case 'mrf': {
      const { inspectionId, examId } = record as Mrf;
      return [...(inspectionId ? [`inspection:${inspectionId}`] : []), ...(examId ? [`exam:${examId}`] : [])];
    }
    case 'opLog':
      return [`inspection:${(record as OperatingLog).inspectionId}`];
    default:
      return [];
  }
}

/**
 * The links between the records a phone holds. `keeps`: what a kept record keeps with it (section 1): what it points
 * at, and for a checklist the uses made under it. `either`: every record a record points at or is pointed at by.
 */
function linksAmong(held: ReadonlyMap<string, Held>) {
  const keeps = new Map<string, string[]>();
  const either = new Map<string, string[]>();
  const link = (map: Map<string, string[]>, from: string, to: string) => {
    const list = map.get(from);
    if (list) list.push(to);
    else map.set(from, [to]);
  };
  for (const item of held.values()) {
    for (const to of pointsAt(item)) {
      if (!held.has(to)) continue;
      link(keeps, item.key, to);
      if (item.kind === 'opLog') link(keeps, to, item.key);
      link(either, item.key, to);
      link(either, to, item.key);
    }
  }
  return { keeps, either };
}

/** `from`, with every record its links reach, to a fixed point. */
function reached(from: Iterable<string>, links: ReadonlyMap<string, readonly string[]>): Set<string> {
  const out = new Set(from);
  const queue = [...out];
  while (queue.length) {
    for (const next of links.get(queue.pop()!) ?? []) {
      if (out.has(next)) continue;
      out.add(next);
      queue.push(next);
    }
  }
  return out;
}

/** Text's size in UTF-8, in bytes. */
const utf8 = new TextEncoder();
const bytesIn = (text: string) => utf8.encode(text).length;
/** A record's size as JSON, in bytes. */
const sizes = new WeakMap<object, number>();
function bytesOf(record: object): number {
  const known = sizes.get(record);
  if (known !== undefined) return known;
  const size = bytesIn(JSON.stringify(record));
  sizes.set(record, size);
  return size;
}
function bytesOfKeys(keys: Iterable<string>, held: ReadonlyMap<string, Held>): number {
  let total = 0;
  for (const key of keys) total += bytesOf(held.get(key)!.record);
  return total;
}
const without = (keys: Iterable<string>, less: ReadonlySet<string>) => [...keys].filter((key) => !less.has(key));

/** What a phone held before its trim and holds after it, sorted the ways the assertions need. */
function whatStays(m: Measured, phone: Phone) {
  const me = phone.person.id;
  const before = heldIn(m.read);
  const after = heldIn(m.patch);
  const requests = new Map(m.read.mrfs.map((mrf) => [mrf.id, mrf]));
  const links = linksAmong(before);
  const open = [...before.values()].filter((item) => isOpen(item, requests)).map((item) => item.key);
  const own = [...before.values()].filter((item) => isOwn(item, me)).map((item) => item.key);
  const from = WINDOW[phone.role];
  const inWindow = [...before.values()].filter((item) => happened(item) >= from).map((item) => item.key);
  /** Never trimmed: the open records and the person's own, with what they keep with them. */
  const always = reached([...open, ...own], links.keeps);
  return {
    before,
    after,
    open,
    own,
    always,
    /** The open and own records, with every record they point at or are pointed at by. */
    mustStay: reached([...open, ...own], links.either),
    /** What the trim keeps when the budget is not reached: the window too, with what it keeps with it. */
    windowKeeps: reached([...always, ...inWindow], links.keeps),
    /** Other people's closed records, before the trim and inside the window. */
    othersBefore: bytesOfKeys(without(before.keys(), always), before),
    othersInWindow: bytesOfKeys(without(inWindow, always), before),
    /** Other people's closed records after the trim: what the budget holds. */
    othersAfter: bytesOfKeys(without(after.keys(), always), after),
    openBytes: bytesOfKeys(open, before),
    openWithLinks: reached(open, links.keeps),
    ownBytes: bytesOfKeys(own, before),
    /** The person's own and the open records, each counted once. */
    ownAndOpenBytes: bytesOfKeys(new Set([...open, ...own]), before),
    beforeBytes: bytesOfKeys(before.keys(), before),
    afterBytes: bytesOfKeys(after.keys(), after),
  };
}

/** A budget that a supervisor's 70 days of this year do not fit in: 1 MiB. */
const ONE_MIB = 1_048_576;

/** The phone trimmed again (trimKept), noting its records start at `keptFrom` as an earlier trim of the read left it. */
function trimAgain(state: MergeState, keptFrom: number | null, phone: Phone, budgetBytes: number): KeepPatch {
  const r = state.receiving;
  return trimReceived({ ...state, sent: r.sent, held: r.held, unconfirmed: r.unconfirmed, keptFrom }, { now: NOW, me: phone.person.id, role: phone.role, budgetBytes });
}

/** What a second trim left, from the phone the first trim left (`s.after`). */
function stays(patch: KeepPatch, s: ReturnType<typeof whatStays>) {
  const after = heldIn(patch);
  return {
    after,
    /** What the budget counts of it (budgetCounts). */
    counted: budgetCounts(after, s.always),
    /** Every record the phone held before this trim from that time on. */
    fromKeptFrom: (from: number) => [...s.after.values()].filter((item) => happened(item) >= from).map((item) => item.key),
  };
}

/**
 * What the budget counts of the records that stay (spec section 3), as JSON: other people's closed records, newest
 * first, each once. One kept with a record counted before it, or with an open or own record (`always`), is not
 * counted: linked records are outside the budget.
 */
function budgetCounts(after: ReadonlyMap<string, Held>, always: ReadonlySet<string>): number {
  const keeps = linksAmong(after).keeps;
  const counted = new Set(always);
  let bytes = 0;
  for (const item of [...after.values()].sort((a, b) => happened(b) - happened(a))) {
    if (counted.has(item.key)) continue;
    bytes += JSON.stringify(item.record).length;
    for (const key of reached([item.key], keeps)) counted.add(key);
  }
  return bytes;
}

/** For each kind, whether the phone held an open item of it from before its window, and kept every such one. */
function openFromBefore(s: ReturnType<typeof whatStays>, phone: Phone, kinds: readonly TimedKind[]) {
  const old = s.open.filter((key) => happened(s.before.get(key)!) < WINDOW[phone.role]);
  return Object.fromEntries(
    kinds.map((kind) => {
      const ofKind = old.filter((key) => key.startsWith(`${kind}:`));
      return [kind, ofKind.length > 0 && ofKind.every((key) => s.after.has(key))];
    }),
  );
}

/** The keys in `want` that are not in `got`, the first few, and how many. */
function missing(want: Iterable<string>, got: ReadonlyMap<string, unknown> | ReadonlySet<string>) {
  const gone = [...want].filter((key) => !got.has(key));
  return { count: gone.length, first: gone.slice(0, 5) };
}
const none = { count: 0, first: [] };

const countKinds = (keys: Iterable<string>) => {
  const counts: Record<string, number> = {};
  for (const key of keys) {
    const kind = key.slice(0, key.indexOf(':'));
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
};

// ---- What it prints ---------------------------------------------------------------------------------------------

const PRINT = process.env.PRINT_MEASURES === '1';
const mib = (bytes: number) => `${(bytes / 1_048_576).toFixed(2)} MiB (${bytes.toLocaleString('en-US')} bytes)`;
const msOf = (t: number) => `${Math.round(t).toLocaleString('en-US')} ms`;

function print(phone: Phone, m: Measured, s: ReturnType<typeof whatStays>) {
  if (!PRINT) return;
  const total = m.pageMs.reduce((a, b) => a + b, 0);
  console.log(
    [
      `${phone.name}, Node ${process.version}`,
      `  rows read: ${m.rows.length.toLocaleString('en-US')} in ${m.pageMs.length} pages (the last empty)`,
      `  held before the trim: ${s.before.size.toLocaleString('en-US')} records, ${mib(s.beforeBytes)}; other people's closed: ${mib(s.othersBefore)}`,
      `  open records: ${s.open.length} (${JSON.stringify(countKinds(s.open))}), ${mib(s.openBytes)}; with what they keep: ${s.openWithLinks.size}, ${mib(bytesOfKeys(s.openWithLinks, s.before))}`,
      `  the person's own: ${s.own.length}, ${mib(s.ownBytes)}; never trimmed, with links: ${s.always.size}, ${mib(bytesOfKeys(s.always, s.before))}`,
      `  other people's closed inside the window: ${mib(s.othersInWindow)}; budget ${mib(KEEP_BYTES.phone)}`,
      `  what stays: ${s.after.size.toLocaleString('en-US')} records (${JSON.stringify(countKinds(s.after.keys()))}), ${mib(s.afterBytes)}; other people's closed: ${mib(s.othersAfter)}`,
      `  trimmed: ${m.patch.trimmed.toLocaleString('en-US')}; kept from ${new Date(m.patch.keptFrom).toISOString()}`,
      `  the saved store (lists, versions, receiving): ${mib(m.savedBytes)}`,
      `  mergePage: slowest page ${msOf(Math.max(...m.pageMs))}, all pages ${msOf(total)}`,
      `  trimReceived: ${msOf(m.trimMs)}`,
      `  warmRevs over what stays, nothing known: ${msOf(m.warmMs)}`,
      `  JSON.stringify of the saved store: ${msOf(m.stringifyMs)}`,
    ].join('\n'),
  );
}

// ---- The tests --------------------------------------------------------------------------------------------------

describe('a made-up company’s year, read by a supervisor’s phone and a crew phone', () => {
  let year: { table: Stored[]; made: Made };
  beforeAll(() => {
    year = makeYear();
  }, LIMIT_MS);

  it('makes a year that looks like a mine’s', () => {
    const { table, made } = year;
    const counts = countKinds(table.map((s) => `${s.kind}:${s.id}`));
    if (PRINT) console.log(`Test Pit E's year: ${table.length.toLocaleString('en-US')} records ${JSON.stringify(counts)}\n${JSON.stringify(made)}`);
    expect(counts).toMatchObject({ settings: 1, employee: 40, equipment: 25, areaSheet: 4 });
    // Thousands of shifts, checklists, uses and exams; paid leave and turned-down punches now and then.
    for (const kind of ['shift', 'inspection', 'opLog', 'exam'] as const) expect(counts[kind]).toBeGreaterThan(4_000);
    for (const kind of ['leave', 'denied', 'mrf'] as const) expect(counts[kind]).toBeGreaterThan(100);
    // Bad Orders never sent on a request, conditions with no date fixed, shifts with no clock-out: open on every phone.
    expect(made.neverSent).toBeGreaterThan(0);
    expect(made.neverFixed).toBeGreaterThan(0);
    expect(made.shiftsLeftOpen).toBeGreaterThan(0);
    // Requests made from checklists and exam lines, a checklist on its operator's open request, and most completed.
    expect(made.sentOnRequest).toBeGreaterThan(0);
    expect(made.examSentOnRequest).toBeGreaterThan(0);
    expect(made.onAnOpenRequest).toBeGreaterThan(0);
    expect(made.completed / made.requests).toBeGreaterThan(0.8);
  });

  it('a supervisor’s phone reads every record, and keeps the window, its person’s own and every open record, under the budget', async () => {
    const phone = SUPERVISORS_PHONE;
    const m = await readAndTrim(year.table, phone);
    const s = whatStays(m, phone);
    print(phone, m, s);

    // It is sent every record of the year, reads every one (each is in the shape a phone reads) and has nothing to say.
    expect(m.rows).toHaveLength(year.table.length);
    expect(m.read.receiving.unreadable).toEqual([]);
    expect(m.read.receiving.notices).toEqual([]);
    expect(countKinds(s.before.keys())).toEqual(countKinds(m.rows.filter((row) => !FOUR_KINDS.includes(row.kind)).map((row) => `${row.kind}:${row.id}`)));

    // Not vacuous: other people's closed records of the year are more than the budget holds.
    expect(KEEP_BYTES.phone).toBe(BUDGET);
    expect(s.othersBefore).toBeGreaterThan(BUDGET);
    // The budget holds: what stays, less the open and own records and what they keep with them.
    expect(s.othersAfter).toBeLessThanOrEqual(BUDGET);
    // Nothing that must stay is gone: every open record and every record of the person's own, with every record each points at or is pointed at by.
    expect(missing(s.mustStay, s.after)).toEqual(none);
    // A year of 40 people fills the 70-day window with less than the budget, so the window cuts, not the budget: the
    // phone keeps exactly the window, the open records and its person's own, with what they keep with them.
    expect(s.othersInWindow).toBeLessThanOrEqual(BUDGET);
    expect(m.patch.keptFrom).toBe(WINDOW.supervisor);
    expect(m.patch.trimmed).toBeGreaterThan(0);
    expect({ gone: missing(s.windowKeeps, s.after), kept: missing(s.after.keys(), s.windowKeeps) }).toEqual({ gone: none, kept: none });
    // Open items of each kind from before the window, kept whatever their age.
    expect(openFromBefore(s, phone, ['inspection', 'exam', 'mrf', 'shift'])).toEqual({ inspection: true, exam: true, mrf: true, shift: true });

    // Trimmed again with 1 MiB, which the window's records do not fit: the oldest go first, so the budget cuts, not
    // the window. What the budget counts is within it (the records kept with them are not counted), and the phone
    // holds every record from where its records now start.
    const second = trimAgain(m.saved, m.patch.keptFrom, phone, ONE_MIB);
    const cut = stays(second, s);
    expect(cut.counted).toBeLessThanOrEqual(ONE_MIB);
    expect(cut.counted).toBeGreaterThan(ONE_MIB / 2);
    expect(second.keptFrom).toBeGreaterThan(WINDOW.supervisor);
    expect(missing(cut.fromKeptFrom(second.keptFrom), cut.after)).toEqual(none);
    expect(missing(s.mustStay, cut.after)).toEqual(none);
    expect(second.trimmed).toBeGreaterThan(0);
    // And once more with the same budget: what is left fits, and where the records start does not move back, as what
    // went does not come again in this read (keptFrom).
    const { shifts, denied, leave, inspections, opLogs, exams, mrfs, synced } = second;
    const afterSecond: MergeState = { ...m.saved, shifts, denied, leave, inspections, opLogs, exams, mrfs, synced, receiving: { ...m.saved.receiving, sent: second.sent, keptFrom: second.keptFrom } };
    const third = trimAgain(afterSecond, second.keptFrom, phone, ONE_MIB);
    expect(third.trimmed).toBe(0);
    expect(third.keptFrom).toBe(second.keptFrom);

    // A measurement of this year, not a rule: the saved store, less the person's own and the open records, is under the
    // budget. The budget bounds other people's closed records only: synced, receiving, the four kinds and the records
    // kept with an open or own one are outside it, so another year could pass it.
    expect(m.savedBytes - s.ownAndOpenBytes).toBeLessThanOrEqual(KEEP_BYTES.phone);
  }, LIMIT_MS);

  it('a crew phone reads what a crew account may, holds nobody else’s hours, and keeps the window, its own and every open record, under the budget', async () => {
    const phone = CREW_PHONE;
    const me = phone.person.id;
    const m = await readAndTrim(year.table, phone);
    const s = whatStays(m, phone);
    print(phone, m, s);

    expect(m.read.receiving.unreadable).toEqual([]);
    expect(m.read.receiving.notices).toEqual([]);
    // Every checklist, use, exam and request, and of the time records only its person's: their shifts and turned-down
    // punches, and the paid leave entered for them.
    const theirs = (kind: SyncKind) => year.table.filter((t) => t.kind === kind && (t.data as { employeeId?: string }).employeeId === me).length;
    const all = (kind: SyncKind) => year.table.filter((t) => t.kind === kind).length;
    expect(countKinds(s.before.keys())).toEqual({
      shift: theirs('shift'),
      ...(theirs('denied') ? { denied: theirs('denied') } : null),
      leave: theirs('leave'),
      inspection: all('inspection'),
      opLog: all('opLog'),
      exam: all('exam'),
      mrf: all('mrf'),
    });
    // Nobody else's hours, before the trim or after it, and no payroll IDs. These hold the test's own model of the read
    // (`reads`, `sentTo`), not the server's: read_company_records' SQL is held to the same rule by
    // supabase/tests/read_company_records.db.mjs.
    const othersHours = (lists: Lists) => [...lists.shifts, ...lists.denied, ...lists.leave].filter((r) => r.employeeId !== me).map((r) => r.id);
    expect(othersHours(m.read)).toEqual([]);
    expect(othersHours(m.patch)).toEqual([]);
    expect(m.read.employees.filter((e) => e.payrollId !== undefined)).toEqual([]);

    // Other people's closed checklists, uses, exams and requests of the year are more than the budget holds, and after the trim, much less.
    expect(s.othersBefore).toBeGreaterThan(BUDGET);
    expect(s.othersAfter).toBeLessThanOrEqual(BUDGET);
    expect(missing(s.mustStay, s.after)).toEqual(none);
    expect(m.patch.keptFrom).toBe(WINDOW.employee);
    expect(m.patch.trimmed).toBeGreaterThan(0);
    expect({ gone: missing(s.windowKeeps, s.after), kept: missing(s.after.keys(), s.windowKeeps) }).toEqual({ gone: none, kept: none });
    // Open items of each kind from before the window, kept whatever their age.
    expect(openFromBefore(s, phone, ['inspection', 'exam', 'mrf'])).toEqual({ inspection: true, exam: true, mrf: true });
    // A measurement of this year, as on the supervisor's phone: the saved store, less the person's own and the open
    // records, is under the budget, which bounds other people's closed records only.
    expect(m.savedBytes - s.ownAndOpenBytes).toBeLessThanOrEqual(KEEP_BYTES.phone);
  }, LIMIT_MS);
});
