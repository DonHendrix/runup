import { describe, expect, it } from 'vitest';
import { runwayEnds, runwayWinds, windOnRunway } from './crosswind';

// Round to one decimal so the numbers read like a hand calculation.
const r1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

describe('the two worked examples from the plan', () => {
  it('Example 1: runway 30, wind 270° at 20 kt, no variation', () => {
    const w = windOnRunway(270, 20, null, { name: '30', heading: 300 });
    expect(w.angle).toBe(-30);
    expect(r1(w.crosswind)).toBe(10); // 20 × sin 30° = 10
    expect(r1(w.headwind)).toBe(17.3); // 20 × cos 30° = 17.3
    expect(w.from).toBe('left');
  });

  it('Example 2: 10°E variation, runway 27, METAR wind 280° true at 15G25', () => {
    const r = runwayWinds(280, 15, 25, [{ id: '09/27' }], 10);
    expect(r.windMag).toBe(270); // 280 − 10 east = 270 magnetic
    expect(r.best?.runway).toBe('27');
    expect(r1(r.best!.crosswind)).toBe(0);
    expect(r1(r.best!.headwind)).toBe(15);
    expect(r1(r.best!.gustHeadwind)).toBe(25);
  });

  it('Example 2 without the variation correction would be wrong', () => {
    const r = runwayWinds(280, 15, 25, [{ id: '09/27' }], 0);
    expect(r1(r.best!.crosswind)).toBe(2.6); // 15 × sin 10°
    expect(r1(r.best!.gustCrosswind)).toBe(4.3); // 25 × sin 10°
  });
});

describe('rule of thumb', () => {
  const at = (angle: number) => windOnRunway(angle, 20, null, { name: '36', heading: 360 }).crosswind / 20;
  it('15° ≈ ¼, 30° = ½, 45° ≈ ¾, 60° ≈ nearly all', () => {
    expect(r1(at(15))).toBe(0.3);
    expect(r1(at(30))).toBe(0.5);
    expect(r1(at(45))).toBe(0.7);
    expect(r1(at(60))).toBe(0.9);
  });
});

describe('runwayEnds', () => {
  it('uses runway number × 10 when there is no exact heading', () => {
    expect(runwayEnds([{ id: '16/34' }])).toEqual([
      { name: '16', heading: 160 },
      { name: '34', heading: 340 },
    ]);
  });
  it('reads an exact heading as TRUE when that matches the runway number better', () => {
    // Seattle-like: 15°E variation, runway 16 with alignment 180 (true) → 165° magnetic.
    expect(runwayEnds([{ id: '16L/34R', alignment: 180 }], 15)[0].heading).toBe(165);
  });
  it('reads an exact heading as MAGNETIC when that matches better', () => {
    expect(runwayEnds([{ id: '16L/34R', alignment: 164 }], 15)[0].heading).toBe(164);
  });
  it('handles the real KMSY data (1°W)', () => {
    const ends = runwayEnds([{ id: '02/20', alignment: 15 }, { id: '11/29', alignment: 105 }, { id: 'H1', alignment: null }], -1);
    expect(ends.map((e) => e.name)).toEqual(['02', '20', '11', '29']);
    expect(ends[0].heading).toBeCloseTo(16); // 15 true + 1 west = 16 magnetic
  });
});

describe('runwayWinds', () => {
  const runways = [{ id: '16/34' }, { id: '04/22' }];

  it('picks the runway most into the wind and lists all ends', () => {
    const r = runwayWinds(240, 14, null, runways);
    expect(r.best?.runway).toBe('22');
    expect(r.rows).toHaveLength(4);
    expect(r.crosswind).toBe(5);
  });
  it('shows tailwinds as negative headwind', () => {
    const r = runwayWinds(240, 14, null, runways);
    expect(r.rows.find((w) => w.runway === '04')!.headwind).toBeLessThan(0);
  });
  it('uses gust crosswind for the minimums check', () => {
    expect(runwayWinds(250, 10, 20, [{ id: '16/34' }]).crosswind).toBe(20);
  });
  it('assumes variable wind is fully across', () => {
    expect(runwayWinds('VRB', 6, null, runways).crosswind).toBe(6);
  });
  it('says so when there are no runways', () => {
    expect(runwayWinds(240, 14, null, []).crosswind).toBeNull();
  });
  it('treats calm as zero', () => {
    expect(runwayWinds(0, 0, null, []).crosswind).toBe(0);
  });
});
