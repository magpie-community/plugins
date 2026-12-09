import { expect, test } from 'bun:test';
import vectors from './support/vectors.json';
import { decideRound, admitsProbe } from '../src/domain/verdict.mjs';

for (const row of vectors.rounds) {
  test(row.id, () => {
    const result = decideRound(row.before, row.items, row.outcomes);
    expect([result.category, result.afterQuality, result.holdsToAdd]).toEqual(row.want);
  });
}
for (const adapter of vectors.probeAdmission) {
  test(adapter.id, () => expect(admitsProbe(adapter)).toBe(adapter.admit));
}
