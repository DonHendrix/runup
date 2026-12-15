import { beforeEach, describe, expect, it } from 'vitest';
import {
  active, blankChecklist, evaluateChecklist, markRestOk, stampCompletion, upgradeChecklist,
  type Answer, type AutoKey, type AutoValue, type ChecklistData,
} from './checklist';
import { withChecklist, type Verdict } from './verdict';

import { useTestBackend } from '../test/backend';

// The store talks to the desktop app's local /api, with an in-memory database.
const mem = await useTestBackend();
const store = await import('./aircraftStore');

const NOW = Date.UTC(2026, 9, 20, 15);
const iso = (ms: number) => new Date(ms).toISOString();

/** Every auto item filled in with OK. */
const AUTO_OK: Partial<Record<AutoKey, AutoValue>> = {
  wb: { answer: 'go', value: '2,400 lb' },
  va: { answer: 'go', value: 'Va 101' },
  category: { answer: 'go', value: 'VFR' },
  crosswind: { answer: 'go', value: '5 kt' },
  densityAlt: { answer: 'go', value: '1,200 ft' },
  runways: { answer: 'go', value: 'fits' },
};

/** Answers every item you answer yourself, IMSAFE done 30 minutes ago. */
function allAnswered(over: Record<string, Answer> = {}): ChecklistData {
  const d = blankChecklist();
  for (const i of d.items) if (!i.auto) d.answers[i.id] = { answer: over[i.id] ?? 'go' };
  for (const [id, a] of Object.entries(over)) d.answers[id] = { answer: a };
  d.imsafeCompletedAt = iso(NOW - 30 * 60_000);
  return d;
}

describe('checklist rules', () => {
  it('is GO when everything is answered OK', () => {
    const r = evaluateChecklist(allAnswered(), AUTO_OK, NOW);
    expect(r.level).toBe('GO');
    expect(r.unanswered).toBe(0);
    expect(r.findings).toEqual([]);
  });

  it('any Not fit makes it NO-GO', () => {
    const r = evaluateChecklist(allAnswered({ 'i-alc': 'ng' }), AUTO_OK, NOW);
    expect(r.level).toBe('NO-GO');
    expect(r.findings[0]).toMatchObject({ level: 'fail', title: 'IMSAFE Alcohol: Not fit' });
  });

  it('concerns below your limit are CAUTION; at the limit they are NO-GO', () => {
    const two = evaluateChecklist(allAnswered({ 'i-fat': 'ca', 'e-pax': 'ca' }), AUTO_OK, NOW);
    expect(two.level).toBe('CAUTION');
    expect(two.concerns).toBe(2);
    const three = evaluateChecklist(allAnswered({ 'i-fat': 'ca', 'e-pax': 'ca', 'v-night': 'ca' }), AUTO_OK, NOW);
    expect(three.level).toBe('NO-GO');
    expect(three.findings.some((f) => f.title === '3 checklist concerns')).toBe(true);
  });

  it('uses your own threshold from settings', () => {
    const d = allAnswered({ 'i-fat': 'ca' });
    d.settings.concernsForNoGo = 1;
    expect(evaluateChecklist(d, AUTO_OK, NOW).level).toBe('NO-GO');
  });

  it('an IMSAFE concern is not counted twice through PAVE "Fit to fly"', () => {
    const r = evaluateChecklist(allAnswered({ 'i-fat': 'ca' }), AUTO_OK, NOW);
    expect(r.statuses.find((s) => s.item.id === 'p-imsafe')).toMatchObject({ answer: 'ca', by: 'auto' });
    expect(r.concerns).toBe(1);
  });

  it('unanswered items give "Checklist incomplete", never GO', () => {
    const d = allAnswered();
    delete d.answers['e-gti'];
    const r = evaluateChecklist(d, AUTO_OK, NOW);
    expect(r.level).toBe('INCOMPLETE');
    expect(r.pending[0].title).toBe('Checklist incomplete: 1 item left');
  });

  it('auto items with no briefing yet are unanswered', () => {
    const r = evaluateChecklist(allAnswered(), {}, NOW);
    expect(r.level).toBe('INCOMPLETE');
    expect(r.unanswered).toBe(6);
  });

  it('IMSAFE older than your limit counts as incomplete and asks you to redo it', () => {
    const d = allAnswered();
    d.imsafeCompletedAt = iso(NOW - 4 * 3_600_000);
    const r = evaluateChecklist(d, AUTO_OK, NOW);
    expect(r.imsafe.stale).toBe(true);
    expect(r.level).toBe('INCOMPLETE');
    expect(r.pending.some((f) => f.title === 'IMSAFE was done 4 h ago: redo it')).toBe(true);
    // PAVE "Fit to fly" can't come from a stale IMSAFE.
    expect(r.statuses.find((s) => s.item.id === 'p-imsafe')!.answer).toBeNull();
  });

  it('auto answers fill in, and an override sticks with its note', () => {
    const auto = { ...AUTO_OK, crosswind: { answer: 'ca' as Answer, value: 'KTYR 14 kt (max 12)' } };
    const d = allAnswered();
    let r = evaluateChecklist(d, auto, NOW);
    expect(r.statuses.find((s) => s.item.id === 'v-xwind')).toMatchObject({ answer: 'ca', by: 'auto' });
    // Already in the briefing banner, so it isn't repeated as a finding.
    expect(r.findings).toEqual([]);
    expect(r.level).toBe('CAUTION');

    d.answers['v-xwind'] = { answer: 'go', note: 'Runway 13 is right down the wind' };
    r = evaluateChecklist(d, auto, NOW);
    const s = r.statuses.find((x) => x.item.id === 'v-xwind')!;
    expect(s).toMatchObject({ answer: 'go', by: 'override', note: 'Runway 13 is right down the wind' });
    expect(s.auto!.value).toBe('KTYR 14 kt (max 12)'); // the auto value stays visible
    expect(r.level).toBe('GO');
  });

  it('a density-altitude concern shows in the banner (the briefing doesn’t check it)', () => {
    const r = evaluateChecklist(allAnswered(), { ...AUTO_OK, densityAlt: { answer: 'ca', value: 'KLXV 12,800 ft' } }, NOW);
    expect(r.findings[0]).toMatchObject({ level: 'caution', title: 'PAVE Density altitude: Concern' });
  });

  it('switched-off items are ignored', () => {
    const d = allAnswered();
    d.items = d.items.map((i) => (i.id === 'e-gti' ? { ...i, off: true } : i));
    delete d.answers['e-gti'];
    expect(evaluateChecklist(d, AUTO_OK, NOW).level).toBe('GO');
  });
});

describe('completion times', () => {
  it('stamps IMSAFE when the last item is answered, and clears it when one is cleared', () => {
    const before = blankChecklist();
    const ims = active(before.items).filter((i) => i.list === 'imsafe');
    const answers = Object.fromEntries(ims.slice(0, -1).map((i) => [i.id, { answer: 'go' as Answer }]));
    let d = stampCompletion(before, { ...before, answers }, iso(NOW), AUTO_OK);
    expect(d.imsafeCompletedAt).toBeNull();
    const last = { ...d, answers: { ...d.answers, [ims[ims.length - 1].id]: { answer: 'go' as Answer } } };
    d = stampCompletion(d, last, iso(NOW), AUTO_OK);
    expect(d.imsafeCompletedAt).toBe(iso(NOW));
    const cleared = { ...d, answers: { ...d.answers, [ims[0].id]: {} } };
    expect(stampCompletion(d, cleared, iso(NOW + 1000), AUTO_OK).imsafeCompletedAt).toBeNull();
  });

  it('"Mark the rest OK" fills only items you answer yourself', () => {
    const d = markRestOk(blankChecklist(), {}, iso(NOW));
    const r = evaluateChecklist(d, {}, NOW);
    expect(r.unanswered).toBe(6); // the auto items, waiting for a briefing
    expect(d.imsafeCompletedAt).toBe(iso(NOW));
  });
});

describe('banner', () => {
  const go: Verdict = { level: 'GO', findings: [], passed: 5, checked: 5 };
  const caution: Verdict = { level: 'CAUTION', findings: [{ level: 'caution', title: 'KTYR gusts 18 kt', detail: '' }], passed: 4, checked: 5 };

  it('an unfinished checklist turns GO into INCOMPLETE but leaves CAUTION as CAUTION', () => {
    const d = allAnswered();
    delete d.answers['e-gti'];
    const r = evaluateChecklist(d, AUTO_OK, NOW);
    expect(withChecklist(go, r).level).toBe('INCOMPLETE');
    const c = withChecklist(caution, r);
    expect(c.level).toBe('CAUTION');
    expect(c.findings.map((f) => f.title)).toContain('Checklist incomplete: 1 item left');
  });

  it('a checklist No-go makes the briefing NO-GO', () => {
    const r = evaluateChecklist(allAnswered({ 'a-inop': 'ng' }), AUTO_OK, NOW);
    expect(withChecklist(go, r).level).toBe('NO-GO');
  });
});

describe('checklist storage', () => {
  beforeEach(() => mem.clear());

  it('starts with the default items and saves your changes', async () => {
    const d = await store.getChecklist();
    expect(d.items.filter((i) => i.list === 'imsafe').map((i) => i.letter).join('')).toBe('IMSAFEE');
    await store.saveChecklist({ ...d, items: d.items.map((i) => (i.id === 'i-alc' ? { ...i, prompt: 'Any alcohol in the last 12 hours?' } : i)), answers: { 'i-alc': { answer: 'go' } } });
    const again = await store.getChecklist();
    expect(again.items.find((i) => i.id === 'i-alc')!.prompt).toBe('Any alcohol in the last 12 hours?');
    expect(again.answers['i-alc'].answer).toBe('go');
  });

  it('puts back a missing auto item (switched off) when upgrading', () => {
    const d = blankChecklist();
    const up = upgradeChecklist({ ...d, items: d.items.filter((i) => i.auto !== 'va') });
    expect(up.items.find((i) => i.auto === 'va')).toMatchObject({ off: true });
  });

  it('backups carry your items and settings', async () => {
    const d = await store.getChecklist();
    await store.saveChecklist({ ...d, settings: { concernsForNoGo: 2, imsafeMaxAgeHours: 4 } });
    const backup = await store.exportAll();
    await mem.clear();
    await store.importAll(backup, 'replace');
    expect((await store.getChecklist()).settings).toEqual({ concernsForNoGo: 2, imsafeMaxAgeHours: 4 });
  });
});
