import fixtures from './fixtures/records.json';
import { holdsPrivate, problemWith } from '../recordShape';
import type { SyncKind } from '../sync';

type Case = { kind: SyncKind; id: string; data: Record<string, unknown> };
const FIXTURE = fixtures as unknown as {
  good: Case[];
  bad: (Case & { problem: string })[];
  lenientOnly: Case[];
};
const REQUEST = FIXTURE.good.find((c) => c.kind === 'mrf')!.data;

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
