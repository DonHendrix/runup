// The AI summary: sends the briefing to Claude and returns a short plain-English
// summary. If anything goes wrong (no credits, expired key, outage), it returns
// "AI summary unavailable" and the rest of the app carries on.
import Anthropic from '@anthropic-ai/sdk';
import type { AltitudeOptions, AltitudePickResult, NotamResult, SummaryRequest, SummaryResult } from '../src/lib/apiTypes';

export interface SummaryEnv {
  ANTHROPIC_API_KEY?: string;
  AI_MODEL?: string;
}

const SYSTEM = `You help a private pilot with a preflight briefing for one flight in a single-engine piston airplane.
Write a short plain-English summary of what matters for THIS flight, most important first.
- Start with anything that could make it a no-go, each on its own line beginning "NO-GO RISK:".
- Then the other things worth knowing, each on its own line beginning "- ". At most 8 lines in total.
- Compare against the pilot's personal minimums given below. Use the runway winds given; don't recalculate them.
- Say when the forecast gets worse or better, with times in Zulu. Judge the weather at the planned departure and arrival times given, not just now.
- If alternates are listed, name the best one or two; if none work, say so.
- Don't contradict the app's own findings; you may explain them.
- If NOTAMs are given, call out runway/taxiway closures, lighting outages, airspace restrictions, TFRs and tower hour changes.
- If route hazards are given (TFRs, SIGMETs, AIRMETs, PIREPs), call out every one marked NO-GO or CAUTION.
- If NOTAMs are not given, do not guess about them.
- No greeting, no sign-off, no markdown headings. Plain text only.`;

/** Added when the app sends its cruise altitude and power options. */
const PICK = `
The app also lists every cruise altitude at every power setting it could work out from the POH tables and the winds aloft.
After the summary, on one last line of its own, pick ONE of them:
ALTITUDE PICK: <id from the list> | <why, under 25 words>
- Balance time and fuel together: a few minutes slower is worth a real fuel saving; a big time saving is worth a little more fuel.
- Never pick an option whose fuel check is "fail" if any other option is not "fail". Prefer "ok" over "caution".
- Weigh the weather in the METARs and TAFs: VFR cloud clearance, ceilings, and the temperatures for icing.
- Use the app's numbers as given; don't recalculate them. Use the id exactly as written.
- Don't discuss the altitude choice in the summary lines; only on the ALTITUDE PICK line.`;

/** At most this many options go to Claude (quickest first). */
export const MAX_PICK_OPTIONS = 100;

function optionLines(o: AltitudeOptions): string[] {
  const list = [...o.options].sort((a, b) => a.timeMin - b.timeMin).slice(0, MAX_PICK_OPTIONS);
  const hm = (min: number) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, '0')}`;
  return [
    `Cruise options (app's numbers). Fuel on board ${o.fuelOnBoardGal.toFixed(1)} gal; pilot's reserve ${o.reserveMin} min at cruise burn; highest altitude allowed ${o.maxAltitudeFt} ft.`,
    'id | altitude | power | time | trip fuel | fuel left at landing | fuel check | wind | headwind | ground speed',
    ...list.map((c) => [
      c.id, `${c.altitudeFt} ft`, `${c.rpm} RPM${c.mp !== null ? ` ${c.mp} in MP` : ''}${c.pctPower !== null ? ` (${Math.round(c.pctPower)}%, ${c.tasKt.toFixed(0)} KTAS, ${c.gph.toFixed(1)} gph)` : ` (${c.tasKt.toFixed(0)} KTAS, ${c.gph.toFixed(1)} gph)`}`,
      hm(c.timeMin), `${c.tripGal.toFixed(1)} gal`, `${c.landingGal.toFixed(1)} gal (${Math.round(c.landingMin)} min)`, c.fuel, c.windText,
      c.headwindKt >= 0 ? `${Math.round(c.headwindKt)} kt head` : `${Math.round(-c.headwindKt)} kt tail`, `${Math.round(c.groundSpeedKt)} kt`,
    ].join(' | ')),
  ];
}

/** Takes the ALTITUDE PICK line out of the text. The pick must be an id from the list. */
export function splitPick(text: string, options: AltitudeOptions | null | undefined): { text: string; pick: AltitudePickResult | null } {
  const lines = text.split('\n');
  let pick: AltitudePickResult | null = null;
  const kept = lines.filter((l) => {
    const m = /^\W*ALTITUDE PICK:\s*([^|\s]+)\s*\|?\s*(.*)$/i.exec(l.trim());
    if (!m) return true;
    const id = m[1].replace(/[`*"']/g, '');
    if (options?.options.some((o) => o.id === id)) pick = { id, reason: m[2].trim().replace(/^[-–—:]\s*/, '') };
    return false;
  });
  return { text: kept.join('\n').trim(), pick };
}

function prompt(req: SummaryRequest, notams: NotamResult): string {
  const lines: string[] = [];
  const r = req.route;
  const via = Array.isArray(r.via) ? r.via.map(String).slice(0, 40) : [];
  lines.push(via.length
    ? `Route: ${[r.from, ...via, r.to].join(' → ')} (waypoints, flown leg by leg)${r.distanceNm ? `, ${Math.round(r.distanceNm)} nm along the legs` : ''}`
    : `Route: ${r.from} → ${r.to}${r.distanceNm ? `, ${Math.round(r.distanceNm)} nm` : ''}${r.courseTrue !== null ? `, course ${Math.round(r.courseTrue)}° true` : ''}`);
  if (req.aircraft) lines.push(`Aircraft: ${req.aircraft}`);
  const m = req.minimums;
  lines.push(`Personal minimums: ceiling ${m.ceilingFt} ft, visibility ${m.visibilitySm} SM, max crosswind ${m.maxCrosswindKt} kt, max gust ${m.maxGustKt} kt`);
  for (const s of req.stations) {
    lines.push('', `${s.role}: ${s.icao}${s.name ? ` (${s.name})` : ''}${s.elevationFt !== null ? `, elevation ${Math.round(s.elevationFt)} ft` : ''}`);
    lines.push(`METAR: ${s.metar ?? 'none'}`, `TAF: ${s.taf ?? 'none'}`);
    if (s.category) lines.push(`Flight category: ${s.category}`);
    if (s.densityAltitudeFt !== null) lines.push(`Density altitude: ${Math.round(s.densityAltitudeFt)} ft`);
    for (const d of s.decoded) lines.push(`Decoded: ${d}`);
    for (const w of s.runwayWinds) lines.push(`Runway wind: ${w}`);
  }
  if (req.tripWeather?.length) lines.push('', 'Trip weather, fuel stops and route hazards for the planned times (worked out by the app):', ...req.tripWeather.slice(0, 70).map((l) => String(l).slice(0, 400)));
  lines.push('', `App findings: ${req.findings.length ? req.findings.join('; ') : 'none'}`);
  lines.push('', notams.status === 'ok' && notams.notams.length
    ? `NOTAMs:\n${notams.notams.map((n) => `${n.icao}: ${n.text}`).join('\n')}`
    : 'NOTAMs: not included in this briefing.');
  const along = notams.status === 'ok' ? notams.route : undefined;
  if (along) {
    lines.push('', along.notams.length
      ? `Airspace NOTAMs within ${along.widthNm} NM of the route:\n${along.notams.map((n) => `${n.alongNm} NM after departure, ${n.offRouteNm ? `${n.offRouteNm} NM ${n.direction} of route` : 'on the route'}: ${n.text}`).join('\n')}`
      : `Airspace NOTAMs within ${along.widthNm} NM of the route: none found.`);
  }
  const navs = notams.status === 'ok' ? notams.navaids : undefined;
  if (navs?.ids.length) {
    lines.push('', navs.notams.length
      ? `NOTAMs for navaids near the route (checked ${navs.ids.join(', ')}; waypoints: ${(req.route.via ?? []).join(', ') || 'none'}):\n${navs.notams.map((n) => `${n.navaid}: ${n.text}`).join('\n')}`
      : `Navaids near the route checked (${navs.ids.join(', ')}): no NOTAMs.`);
  }
  if (req.altitudeOptions?.options.length) lines.push('', ...optionLines(req.altitudeOptions));
  return lines.join('\n');
}

/** A plain reason, never the raw error (which could include account details). */
function reason(e: unknown): string {
  if (e instanceof Anthropic.APIError) {
    if (e.status === 401) return 'the API key was rejected (expired or wrong)';
    if (e.status === 402) return 'the Claude account is out of credits';
    if (e.status === 403) return 'the API key isn’t allowed to use this model';
    if (e.status === 429) return 'too many requests right now';
    if ((e.status ?? 0) >= 500) return 'Claude is having trouble right now';
  }
  if (e instanceof Anthropic.APIConnectionError) return 'couldn’t reach Claude';
  return 'something went wrong';
}

export async function summarize(env: SummaryEnv, req: SummaryRequest, notams: NotamResult, client?: Anthropic): Promise<SummaryResult> {
  const model = env.AI_MODEL || 'claude-sonnet-5-5';
  const base = { model, notams, createdAt: new Date().toISOString() };
  if (!env.ANTHROPIC_API_KEY && !client) return { ...base, status: 'unavailable', model: null, text: 'AI summary unavailable: no API key set up yet.' };
  const anthropic = client ?? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 45_000 });
  try {
    const msg = await anthropic.beta.messages.create({
      model,
      max_tokens: 4000,
      system: req.altitudeOptions?.options.length ? SYSTEM + PICK : SYSTEM,
      messages: [{ role: 'user', content: prompt(req, notams) }],
      output_config: { effort: 'low' },
      // If a safety check declines, let the API retry on its recommended fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
    if (msg.stop_reason === 'refusal') return { ...base, status: 'unavailable', text: 'AI summary unavailable: the request was declined.' };
    const raw = msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('').trim();
    const { text, pick } = splitPick(raw, req.altitudeOptions);
    if (!text) return { ...base, status: 'unavailable', text: 'AI summary unavailable: empty answer.' };
    return { ...base, model: msg.model, status: 'ok', text, ...(req.altitudeOptions?.options.length ? { altitudePick: pick } : {}) };
  } catch (e) {
    return { ...base, status: 'unavailable', text: `AI summary unavailable: ${reason(e)}.` };
  }
}
