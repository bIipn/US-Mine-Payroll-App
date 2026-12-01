import fixtures from './fixtures/records.json';
import { holdsPrivate, problemWith } from '../recordShape';
import type { SyncKind } from '../sync';

type Case = { kind: SyncKind; id: string; data: Record<string, unknown> };
/** One value of a good case (base) set, at path, to the JSON text json: the stated problem, or none when it reads. */
type Variant = { base: string; path: (string | number)[]; json: string; problem?: string };
const FIXTURE = fixtures as unknown as {
  good: Case[];
  bad: (Case & { problem: string })[];
  lenientOnly: Case[];
  variants: Variant[];
};
const REQUEST = FIXTURE.good.find((c) => c.kind === 'mrf')!.data;

/** A copy of a record with one value set. Its parent must be there, and an index inside its list. */
function withValue(record: Record<string, unknown>, path: (string | number)[], value: unknown): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(record)) as Record<string, unknown>;
  let parent: unknown = copy;
  path.forEach((key, i) => {
    const there = typeof key === 'number'
      ? Array.isArray(parent) && key < parent.length
      : typeof parent === 'object' && parent !== null && !Array.isArray(parent) && (i === path.length - 1 || key in parent);
    if (!there) throw new Error(`no ${path.slice(0, i + 1).join('.')}`);
    if (i === path.length - 1) (parent as Record<string | number, unknown>)[key] = value;
    else parent = (parent as Record<string | number, unknown>)[key];
  });
  return copy;
}

describe('problemWith', () => {
  it('has the seven kinds in its good records', () => {
    expect(new Set(FIXTURE.good.map((c) => c.kind))).toEqual(new Set(['shift', 'denied', 'leave', 'inspection', 'opLog', 'exam', 'mrf']));
  });
  it('reads every good record of the seven kinds, strict and lenient', () => {
    for (const { kind, data } of FIXTURE.good) {
      expect(problemWith(kind, data, { strict: true })).toBeUndefined();
      expect(problemWith(kind, data)).toBeUndefined();
    }
  });
  it('names what is wrong with every bad record when strict', () => {
    for (const { kind, data, problem } of FIXTURE.bad) expect(problemWith(kind, data, { strict: true })).toBe(problem);
  });
  it('reads leniently what strict refuses for want of a field the app always writes', () => {
    for (const { kind, data } of FIXTURE.lenientOnly) {
      expect(problemWith(kind, data, { strict: true })).toBeDefined();
      expect(problemWith(kind, data)).toBeUndefined();
    }
  });
  it('reads each variant of a good record as the stated problem when strict, or reads it when none is stated', () => {
    expect(FIXTURE.variants.length).toBeGreaterThan(0);
    for (const v of FIXTURE.variants) {
      const bases = FIXTURE.good.filter((c) => c.id === v.base);
      expect({ v, bases: bases.length }).toEqual({ v, bases: 1 });
      const data = withValue(bases[0].data, v.path, JSON.parse(v.json));
      expect({ v, problem: problemWith(bases[0].kind, data, { strict: true }) }).toEqual({ v, problem: v.problem });
    }
  });
  it('takes a request number only as a whole number from 1 to 9,999,999 when strict', () => {
    const message = 'a request number that is not a whole number from 1 to 9,999,999';
    for (const n of [0, 1.5, 10_000_000, 1e15]) expect(problemWith('mrf', { ...REQUEST, number: n }, { strict: true })).toBe(message);
    for (const n of [1, 1001, 9_999_999]) expect(problemWith('mrf', { ...REQUEST, number: n }, { strict: true })).toBeUndefined();
  });
});

describe('holdsPrivate', () => {
  it('finds a private field at any depth, in any capitals', () => {
    expect(holdsPrivate({ a: [{ PayRate: 1 }] })).toBe(true);
    expect(holdsPrivate({ note: 'rate' })).toBe(false);
    expect(holdsPrivate({ a: { passwordHash: 'x' } })).toBe(true);
    expect(holdsPrivate({ a: { b: { SALT: 'x' } } })).toBe(true);
    expect(holdsPrivate({ a: { hourlyRate: 12 } })).toBe(true);
    expect(holdsPrivate({ a: { equipmentId: 'eq_t14', description: 'Mirror' } })).toBe(false);
  });
});
