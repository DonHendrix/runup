// The AI summary (worker/summary.ts), with a stand-in for the AI.
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { splitPick, summarize } from '../../worker/summary';
import type { NotamResult, SummaryRequest } from '../lib/apiTypes';

describe('AI summary', () => {
  const request: SummaryRequest = {
    route: { from: 'KBOI', to: 'KTWF', distanceNm: 110, courseTrue: 120 },
    stations: [{ role: 'Departure', icao: 'KBOI', name: 'Boise', elevationFt: 2871, metar: 'KBOI 201453Z 32012G22KT 10SM FEW050 12/M02 A3001', taf: null, category: 'VFR', densityAltitudeFt: 3500, decoded: [], runwayWinds: ['Rwy 28L: 12 kt headwind, 5 kt crosswind'] }],
    minimums: { ceilingFt: 3000, visibilitySm: 5, maxCrosswindKt: 12, maxGustKt: 20 },
    findings: ['Gusts 22 kt exceed your 20 kt'],
    aircraft: 'N101RU Cessna 172S',
  };
  const notams: NotamResult = { status: 'not_connected', message: 'NOTAMs not yet connected', notams: [] };
  const fakeClient = (create: (body: Record<string, unknown>) => Promise<unknown>) => ({ beta: { messages: { create } } }) as unknown as Anthropic;
  const apiError = (status: number) => Object.assign(Object.create(Anthropic.APIError.prototype), { status, message: 'x' });

  it('says "unavailable" with no key, and keeps going', async () => {
    expect(await summarize({}, request, notams)).toMatchObject({ status: 'unavailable', text: 'AI summary unavailable: no API key set up yet.' });
  });

  it('says why when Claude can’t be used (no credits, bad key)', async () => {
    expect((await summarize({}, request, notams, fakeClient(() => Promise.reject(apiError(402))))).text).toBe('AI summary unavailable: the Claude account is out of credits.');
    expect((await summarize({}, request, notams, fakeClient(() => Promise.reject(apiError(401))))).text).toBe('AI summary unavailable: the API key was rejected (expired or wrong).');
  });

  it('sends the weather, runway winds, route and minimums, and says NOTAMs are not included', async () => {
    let sent: Record<string, unknown> = {};
    const r = await summarize({ AI_MODEL: 'claude-sonnet-5-5' }, request, notams, fakeClient(async (body) => {
      sent = body;
      return { model: 'claude-sonnet-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'NO-GO RISK: gusts 22 kt above your 20 kt limit.' }] };
    }));
    expect(r).toMatchObject({ status: 'ok', text: 'NO-GO RISK: gusts 22 kt above your 20 kt limit.' });
    expect(sent.model).toBe('claude-sonnet-5-5');
    const text = (sent.messages as { content: string }[])[0].content;
    for (const bit of ['KBOI → KTWF', '32012G22KT', 'Rwy 28L', 'max gust 20 kt', 'NOTAMs: not included']) expect(text).toContain(bit);
  });
});

describe('AI altitude pick', () => {
  const choice = (id: string, altitudeFt: number, fuel: 'ok' | 'caution' | 'fail') => ({ id, altitudeFt, rpm: 2400, mp: null, timeMin: 80, tripGal: 11, landingGal: 27, landingMin: 220, fuel, headwindKt: -20, groundSpeedKt: 134, tasKt: 115, gph: 7.4, pctPower: 58, windText: '226° at 23 kt, 8 °C' });
  const altitudeOptions = { fuelOnBoardGal: 40, reserveMin: 60, maxAltitudeFt: 12500, options: [choice('9500/2400', 9500, 'ok'), choice('7500/2400', 7500, 'ok')] };
  const req: SummaryRequest = { route: { from: 'KAUS', to: 'KDAL', distanceNm: 165, courseTrue: 15 }, stations: [], minimums: { ceilingFt: 3000, visibilitySm: 5, maxCrosswindKt: 12, maxGustKt: 20 }, findings: [], aircraft: null, altitudeOptions };
  const notams: NotamResult = { status: 'not_connected', message: '', notams: [] };
  const answer = (text: string) => {
    const sent: { system?: string; text?: string } = {};
    const client = { beta: { messages: { create: async (b: { system: string; messages: { content: string }[] }) => { sent.system = b.system; sent.text = b.messages[0].content; return { model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text }] }; } } } } as unknown as Anthropic;
    return { sent, run: () => summarize({}, req, notams, client) };
  };

  it('sends the options and takes the pick line out of the summary', async () => {
    const a = answer('- Winds favour higher.\nALTITUDE PICK: 9500/2400 | Strong tailwind up high, clear skies.');
    const r = await a.run();
    expect(r.text).toBe('- Winds favour higher.');
    expect(r.altitudePick).toEqual({ id: '9500/2400', reason: 'Strong tailwind up high, clear skies.' });
    expect(a.sent.system).toContain('ALTITUDE PICK');
    expect(a.sent.text).toContain('9500/2400 | 9500 ft | 2400 RPM');
  });

  it('ignores a pick that isn’t on the list', async () => {
    const r = await answer('- ok\nALTITUDE PICK: 11500/2500 | made up').run();
    expect(r.text).toBe('- ok');
    expect(r.altitudePick).toBeNull();
  });

  it('asks for no pick when no options are sent', async () => {
    const { altitudeOptions: _, ...plain } = req;
    expect(splitPick('ALTITUDE PICK: 9500/2400 | x', null)).toEqual({ text: '', pick: null });
    let system = '';
    const client = { beta: { messages: { create: async (b: { system: string }) => { system = b.system; return { model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }; } } } } as unknown as Anthropic;
    const r = await summarize({}, plain, notams, client);
    expect(system).not.toContain('ALTITUDE PICK');
    expect(r.altitudePick).toBeUndefined();
  });
});

describe('AI summary and NOTAMs', () => {
  const req: SummaryRequest = { route: { from: 'KBOI', to: 'KTWF', distanceNm: null, courseTrue: null }, stations: [], minimums: { ceilingFt: 3000, visibilitySm: 5, maxCrosswindKt: 12, maxGustKt: 20 }, findings: [], aircraft: null };
  const notam = { id: '1', icao: 'KBOI', text: '!BOI 10/108 BOI RWY 10L/28R CLSD' };
  const capture = async (notams: NotamResult) => {
    let text = '';
    const client = { beta: { messages: { create: async (b: { messages: { content: string }[] }) => { text = b.messages[0].content; return { model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }; } } } } as unknown as Anthropic;
    await summarize({}, req, notams, client);
    return text;
  };

  it('sends real NOTAMs to Claude', async () => {
    expect(await capture({ status: 'ok', message: '', notams: [notam] })).toContain('KBOI: !BOI 10/108 BOI RWY 10L/28R CLSD');
  });

  it('never sends FAA test-environment NOTAMs to Claude', async () => {
    const text = await capture({ status: 'test', message: '', notams: [notam] });
    expect(text).not.toContain('RWY 10L/28R CLSD');
    expect(text).toContain('NOTAMs: not included');
  });

  it('never sends NOTAMs to Claude when FAA updates have stopped', async () => {
    const text = await capture({ status: 'stale', message: '', notams: [notam] });
    expect(text).not.toContain('RWY 10L/28R CLSD');
  });
});

