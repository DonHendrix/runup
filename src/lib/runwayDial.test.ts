import { describe, expect, it } from 'vitest';
import { runwayWinds } from './crosswind';
import { runwayStrips } from '../components/RunwayDial';

describe('runwayStrips', () => {
  it('draws each runway once, starting from the best end', () => {
    const w = runwayWinds(240, 14, 20, [{ id: '04/22' }, { id: '18/36' }, { id: '13/31' }]);
    const strips = runwayStrips(w.rows, w.best);
    expect(strips.map((s) => s.end.runway)).toEqual(['22', expect.any(String), expect.any(String)]);
    expect(strips).toHaveLength(3);
  });
  it('shifts parallel runways to their side', () => {
    const w = runwayWinds(170, 10, null, [{ id: '16L/34R' }, { id: '16R/34L' }]);
    const strips = runwayStrips(w.rows, w.best);
    expect(strips).toHaveLength(2);
    expect(strips.find((s) => s.end.runway === '16L')?.shift).toBe(-9);
    expect(strips.find((s) => s.end.runway === '16R')?.shift).toBe(9);
  });
});
