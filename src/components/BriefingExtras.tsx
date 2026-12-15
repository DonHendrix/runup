// More of the briefing: AI summary, NOTAMs, and saving a briefing.
import { useState } from 'react';
import { fieldElevationFt, type StationData } from '../lib/api';
import { asOfText, categorize, NOTAM_OLD_MS, plainText, sortNotams, whenText, type NotamCategory } from '../lib/notamPlain';
import type { Notam, NotamResult, RouteLine, RouteNotam, SummaryRequest, SummaryResult, SummaryStation } from '../lib/apiTypes';
import { isOutage, type NearNavaid } from '../lib/route';
import { saveBriefing } from '../lib/aircraftStore';
import { FAA_NOTAM_SEARCH_URL } from '../lib/desktopPrefs';
import { flightCategory } from '../lib/category';
import type { ChecklistData, ChecklistResult } from '../lib/checklist';
import { answerWord } from '../lib/checklist';
import { runwayWinds } from '../lib/crosswind';
import { ceilingFt, decodeMetar, describeTafPeriod, hPaToInHg, parseVisibility, tafPeriodTitle } from '../lib/decode';
import { densityAltitude } from '../lib/densityAltitude';
import type { Minimums } from '../lib/minimums';
import { completeTafPeriods, type Verdict } from '../lib/verdict';
import type { BriefAircraftChoice } from './BriefAircraft';
import type { AirportPerf } from './PerfCard';

export const NOTAM_WARNING = 'NOTAMs not included — check NOTAMs through an official source.';

// ---------- Talking to the local /api ----------

const notConnected: NotamResult = { status: 'not_connected', message: 'NOTAMs not yet connected', notams: [] };

export async function fetchNotams(ids: string[], route?: RouteLine | null): Promise<NotamResult> {
  try {
    const pts = route ? route.path ?? [route.from, route.to] : [];
    const nav = route?.navaids ? `&nav=${route.navaids.map((n) => `${encodeURIComponent(n.id)}:${n.lat.toFixed(4)}:${n.lon.toFixed(4)}`).join(',')}` : '';
    const along = route ? `&route=${pts.flatMap((p) => [p.lat, p.lon]).map((v) => v.toFixed(5)).join(',')}&width=${route.widthNm}${nav}` : '';
    const r = await fetch(`/api/notams?ids=${encodeURIComponent(ids.join(','))}${along}`);
    if (!r.ok) return { status: 'error', message: `NOTAMs unavailable (${r.status})`, notams: [] };
    return (await r.json()) as NotamResult;
  } catch {
    return { status: 'error', message: 'NOTAMs unavailable (no connection)', notams: [] };
  }
}

/** Never throws: if anything fails, the answer is "AI summary unavailable". */
export async function fetchSummary(req: SummaryRequest): Promise<SummaryResult> {
  const unavailable = (why: string): SummaryResult => ({ status: 'unavailable', text: `AI summary unavailable: ${why}.`, model: null, notams: notConnected, createdAt: new Date().toISOString() });
  try {
    const r = await fetch('/api/summary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req) });
    if (!r.ok) return unavailable(`the server said ${r.status}`);
    return (await r.json()) as SummaryResult;
  } catch {
    return unavailable('no connection');
  }
}

// ---------- Building what we send and save ----------

export interface StationView {
  icao: string;
  role: 'Departure' | 'Destination';
  data: StationData;
  variation: number;
}

function runwayWindLines(s: StationView): string[] {
  const m = s.data.metar;
  if (!m) return [];
  const w = runwayWinds(m.wdir, m.wspd, m.wgst, s.data.airport?.runways, s.variation);
  if (!w.rows.length) return [w.note];
  return w.rows.slice(0, 4).map((r) => {
    const head = r.headwind >= 0 ? `${Math.round(r.headwind)} kt headwind` : `${Math.round(-r.headwind)} kt TAILWIND`;
    const cross = `${Math.round(r.crosswind)} kt crosswind${r.from === 'none' ? '' : ` from the ${r.from}`}`;
    const gust = r.gustCrosswind !== null ? ` (gusts: ${Math.round(r.gustCrosswind)} kt crosswind)` : '';
    return `Runway ${r.runway}: ${head}, ${cross}${gust}${r === w.best ? ' (best runway)' : ''}`;
  });
}

function stationFacts(s: StationView, nowSec: number): SummaryStation {
  const m = s.data.metar;
  const elev = fieldElevationFt(s.data);
  const decoded: string[] = [];
  let category: string | null = null;
  let da: number | null = null;
  if (m) {
    const d = decodeMetar(m);
    category = flightCategory(ceilingFt(m.clouds ?? [], m.vertVis), parseVisibility(m.visib));
    decoded.push(`Observed ${d.observed}`, `Wind ${d.wind}`, `Visibility ${d.visibility}`, `Clouds ${d.clouds}`, `Ceiling ${d.ceiling}`, `Temp/dew ${d.tempDew}`, `Altimeter ${d.altimeter}`);
    if (d.weather) decoded.push(`Weather ${d.weather}`);
    if (elev !== null && m.temp !== null && m.altim) da = densityAltitude(elev, m.temp, hPaToInHg(m.altim)).densityAltitude;
  }
  if (s.data.taf) {
    for (const p of completeTafPeriods(s.data.taf.fcsts ?? []).filter((p) => p.timeTo > nowSec).slice(0, 6)) {
      decoded.push(`Forecast ${tafPeriodTitle(p)}: ${describeTafPeriod(p)}`);
    }
  }
  return {
    icao: s.icao, role: s.role, name: m?.name ?? s.data.airport?.name, elevationFt: elev,
    metar: m?.rawOb ?? null, taf: s.data.taf?.rawTAF ?? null, decoded, runwayWinds: runwayWindLines(s),
    densityAltitudeFt: da, category,
  };
}

export function buildSummaryRequest(args: {
  from: string; to: string; distanceNm: number | null; courseTrue: number | null;
  /** Waypoints between departure and destination. */
  via?: string[];
  stations: StationView[]; nowSec: number; minimums: Minimums; verdict: Verdict; aircraft: BriefAircraftChoice | null;
  routeLine?: RouteLine | null;
  tripWeather?: string[];
}): SummaryRequest {
  const a = args.aircraft;
  return {
    route: { from: args.from, to: args.to, distanceNm: args.distanceNm, courseTrue: args.courseTrue, ...(args.via?.length ? { via: args.via } : {}) },
    stations: args.stations.map((s) => stationFacts(s, args.nowSec)),
    minimums: { ceilingFt: args.minimums.ceilingFt, visibilitySm: args.minimums.visibilitySm, maxCrosswindKt: args.minimums.maxCrosswindKt, maxGustKt: args.minimums.maxGustKt },
    findings: args.verdict.findings.filter((f) => !/^(IMSAFE|PAVE|Checklist)/.test(f.title)).map((f) => `${f.level === 'fail' ? 'FAILS' : 'Caution'}: ${f.title} (${f.detail})`),
    aircraft: a ? `${a.profile.tailNumber} ${a.profile.makeModel}, ${Math.round(a.result.takeoff.weight)} lb takeoff, W&B ${a.result.ok ? 'OK' : 'FAILS'}` : null,
    routeLine: args.routeLine ?? null,
    tripWeather: args.tripWeather ?? [],
  };
}

/** Everything saved with a briefing. History shows it exactly as it was. */
export interface BriefingSnapshot {
  id?: string;
  savedAt: string;
  route: { from: string; to: string; distanceNm: number | null; courseTrue: number | null; via?: string[] };
  fetchedAt: number;
  verdict: Verdict;
  stations: SummaryStation[];
  ai: SummaryResult | null;
  aircraft: null | {
    tailNumber: string;
    makeModel: string;
    loadingName: string;
    ok: boolean;
    takeoff: { weight: number; cg: number };
    landing: { weight: number; cg: number };
    problems: string[];
    perf: string[];
  };
  checklist: null | {
    level: string;
    imsafeCompletedAt: string | null;
    paveCompletedAt: string | null;
    cancelBy: string;
    items: { list: string; title: string; answer: string; by: string | null; note: string }[];
  };
  minimums: Minimums;
  decision: string;
  /** The altitude, power and fuel used (and the AI's reason, if it picked). Older briefings have none. */
  fuelPlan?: string[];
  /** Weather for the trip and alternates (v13). */
  tripWeather?: string[];
}

export function buildSnapshot(args: {
  req: SummaryRequest; fetchedAt: number; verdict: Verdict; ai: SummaryResult | null;
  aircraft: BriefAircraftChoice | null; perf: AirportPerf[]; checklist: { data: ChecklistData; result: ChecklistResult } | null;
  minimums: Minimums; decision: string; fuelPlan?: string[];
}): BriefingSnapshot {
  const a = args.aircraft;
  const c = args.checklist;
  return {
    savedAt: new Date().toISOString(),
    route: args.req.route,
    fetchedAt: args.fetchedAt,
    verdict: args.verdict,
    stations: args.req.stations,
    ai: args.ai,
    aircraft: a && {
      tailNumber: a.profile.tailNumber,
      makeModel: a.profile.makeModel,
      loadingName: a.loadingName,
      ok: a.result.ok,
      takeoff: { weight: a.result.takeoff.weight, cg: a.result.takeoff.cg },
      landing: { weight: a.result.landing.weight, cg: a.result.landing.cg },
      problems: a.result.problems.map((p) => `${p.level === 'fail' ? 'FAILS' : 'Note'}: ${p.text}`),
      perf: args.perf.map((p) => (p.best ? `${p.icao} runway ${p.best.runway} ${p.phase}: ${p.best.status === 'ok' ? 'fits' : p.best.reason}` : `${p.icao} ${p.phase}: ${p.missing ?? 'not checked'}`)),
    },
    checklist: c && {
      level: c.result.level,
      imsafeCompletedAt: c.result.imsafe.completedAt,
      paveCompletedAt: c.data.paveCompletedAt,
      cancelBy: c.data.cancelBy,
      items: c.result.statuses.map((s) => ({
        list: s.item.list === 'imsafe' ? 'IMSAFE' : s.item.list,
        title: s.item.title,
        answer: s.answer ? answerWord(s.item.list, s.answer) : 'Unanswered',
        by: s.by,
        note: s.note,
      })),
    },
    minimums: args.minimums,
    decision: args.decision,
    fuelPlan: args.fuelPlan ?? [],
    tripWeather: args.req.tripWeather ?? [],
  };
}

// ---------- On screen ----------

/** The AI summary text: "NO-GO RISK:" lines stand out. */
export function AiText({ text }: { text: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {text.split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) =>
        /^NO-GO RISK:/i.test(l)
          ? <p key={i} className="c-ng" style={{ fontWeight: 800 }}>{l}</p>
          : <p key={i}>{l}</p>)}
    </div>
  );
}

export type AiState = { status: 'loading' } | SummaryResult;

export function AiSummaryCard({ state, outdated, onUpdate }: { state: AiState | null; outdated?: string | null; onUpdate?: () => void }) {
  if (!state || (state.status !== 'loading' && state.off)) return null;
  const notamsIn = state.status !== 'loading' && state.notams.status === 'ok';
  return (
    <section className="card" aria-labelledby="ai-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="page-head" style={{ alignItems: 'center' }}>
        <h2 id="ai-h" className="t-h3">AI summary</h2>
        <span className="ai">AI-generated</span>
      </div>
      {!notamsIn && <p className="c-ca" style={{ fontWeight: 800 }} role="note">{NOTAM_WARNING}</p>}
      {outdated && (
        <div className="c-ca" role="note" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', fontWeight: 700 }}>
          <span>{outdated}</span>
          {onUpdate && <button type="button" className="btn btn-s" onClick={onUpdate}>Update summary</button>}
        </div>
      )}
      {state.status === 'loading' && <p className="mut">Asking your AI for a summary…</p>}
      {state.status === 'unavailable' && <p className="mut" style={{ fontWeight: 700 }}>{state.text}</p>}
      {state.status === 'ok' && <AiText text={state.text} />}
      <p className="t-sm mut">
        AI-generated{state.status === 'ok' && state.model ? ` by ${state.model}` : ''}. Check it against the official briefing. It never changes the GO / CAUTION / NO-GO result above.
      </p>
    </section>
  );
}

const TAG_COLOR: Partial<Record<NotamCategory, string>> = { 'Airport closed': 'c-ng', 'Runway closed': 'c-ng', Airspace: 'c-ca' };

/** "8 NM north of route, 45 NM after departure" */
export function whereText(n: RouteNotam): string {
  return `${n.offRouteNm > 0 ? `${n.offRouteNm} NM ${n.direction} of route` : 'Route passes through it'}, ${n.alongNm} NM after departure${n.placedFrom ? ` (placed from the ${n.placedFrom} navaid, so approximate)` : ''}`;
}

function NotamItem({ n }: { n: Notam | RouteNotam }) {
  const cat = categorize(n.text);
  const where = 'alongNm' in n ? whereText(n) : null;
  return (
    <li style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '10px 0', borderTop: '1px solid var(--bd)' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <span className={`chip ${TAG_COLOR[cat] ?? ''}`} style={{ height: 22, fontSize: 10, padding: '0 8px', flex: 'none', marginTop: 1 }}>{cat}</span>
        <span style={{ fontWeight: 600 }}>{plainText(n.text)}</span>
      </div>
      {where && <span className="t-sm" style={{ fontWeight: 700 }}>{where}</span>}
      <span className="t-sm">{whenText(n)}</span>
      <span className="t-sm mut num" style={{ fontSize: 12, wordBreak: 'break-word' }}>{n.text}</span>
    </li>
  );
}

/** Desktop app: the official source, one click away, under every airport's NOTAMs. */
function FaaSearch({ icao }: { icao: string }) {
  const [copied, setCopied] = useState(false);
  const open = () => {
    void navigator.clipboard?.writeText(icao).then(() => setCopied(true), () => undefined);
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <p className="t-sm c-ca" style={{ fontWeight: 700 }}>Not an official FAA source. Check NOTAMs with an official source before flight.</p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <a className="btn btn-s btn-sm" href={FAA_NOTAM_SEARCH_URL} target="_blank" rel="noopener noreferrer" onClick={open}>Open FAA NOTAM Search ↗</a>
        {copied && <span className="t-sm mut">{icao} copied: paste it into the Location box.</span>}
      </div>
    </div>
  );
}

export function NotamSection({ icao, result }: { icao: string; result: NotamResult | null }) {
  const mine = sortNotams(result?.notams.filter((n) => n.icao === icao) ?? []);
  const shown = result?.status === 'ok' || result?.status === 'test' || result?.status === 'stale';
  const old = !!result?.asOf && Date.now() - Date.parse(result.asOf) > NOTAM_OLD_MS;
  return (
    <details className="card" style={{ padding: '6px 16px' }}>
      <summary>NOTAMs · {icao}{shown ? ` · ${mine.length}` : ''}{result?.status === 'test' ? ' · TEST DATA' : ''}</summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 0 10px' }}>
        {!result && <p className="t-sm mut">Loading…</p>}
        {result?.asOf && <p className={`t-sm ${old ? 'c-ca' : 'mut'}`} style={old ? { fontWeight: 700 } : undefined}>{asOfText(result.asOf)}{old ? '. Not updated for over an hour, so some may be missing or out of date.' : ''}</p>}
        {result && result.status !== 'ok' && <p className="t-sm" style={{ fontWeight: 700 }}>{result.message}</p>}
        {result && result.status !== 'ok' && <p className="t-sm c-ca" style={{ fontWeight: 700 }}>{NOTAM_WARNING}</p>}
        <FaaSearch icao={icao} />
        {shown && !mine.length && <p className="t-sm mut">No NOTAMs returned for {icao}.</p>}
        {mine.length > 0 && (
          <>
            <p className="t-sm mut">Most important first. Plain English and times are in your time zone ({LOCAL_ZONE}); the FAA text under each is the original, in Zulu.</p>
            <ul className="well" style={{ maxHeight: '60vh', overflowY: 'auto', padding: '0 12px', margin: 0 }} tabIndex={0} aria-label={`NOTAMs for ${icao}`}>
              {mine.map((n) => <NotamItem key={n.id} n={n} />)}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}

/** TFRs and other airspace NOTAMs near the straight line from departure to destination. */
export function RouteNotamSection({ result }: { result: NotamResult | null }) {
  const along = result?.route;
  const shown = result?.status === 'ok' || result?.status === 'test' || result?.status === 'stale';
  if (result && shown && !along) return null;
  const list = along?.notams ?? [];
  return (
    <details className="card" style={{ padding: '6px 16px' }}>
      <summary>NOTAMs · Along your route{along ? ` · ${list.length}` : ''}{result?.status === 'test' ? ' · TEST DATA' : ''}</summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 0 10px' }}>
        {!result && <p className="t-sm mut">Loading…</p>}
        {result && !shown && <p className="t-sm" style={{ fontWeight: 700 }}>{result.message}</p>}
        {along && (
          <p className="t-sm mut">
            TFRs and airspace NOTAMs within {along.widthNm} NM of your route ({along.legs && along.legs > 1 ? `along all ${along.legs} legs` : 'the straight line from departure to destination'}), at any altitude, in route order. NOTAMs that give no position can't be placed and aren't shown, so check TFRs through an official source too.
          </p>
        )}
        {along && !list.length && <p className="t-sm mut">None found along your route.</p>}
        {list.length > 0 && (
          <ul className="well" style={{ maxHeight: '60vh', overflowY: 'auto', padding: '0 12px', margin: 0 }} tabIndex={0} aria-label="NOTAMs along your route">
            {list.map((n) => <NotamItem key={n.id} n={n} />)}
          </ul>
        )}
      </div>
    </details>
  );
}

/** The navaids near the route (and your waypoint navaids), each with its NOTAMs or "no NOTAMs". */
export function NavaidNotamSection({ navaids, result, nm }: { navaids: NearNavaid[]; result: NotamResult | null; nm: number }) {
  const shown = result?.status === 'ok' || result?.status === 'test' || result?.status === 'stale';
  const got = result?.navaids;
  const withNotams = got ? navaids.filter((n) => got.notams.some((x) => x.navaid === n.id)).length : 0;
  return (
    <details className="card" style={{ padding: '6px 16px' }} open={withNotams > 0 && navaids.some((n) => n.waypoint && got?.notams.some((x) => x.navaid === n.id && isOutage(x.text)))}>
      <summary>NOTAMs · Navaids near your route{got ? ` · ${withNotams} of ${navaids.length} with NOTAMs` : ''}{result?.status === 'test' ? ' · TEST DATA' : ''}</summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 0 10px' }}>
        {!result && <p className="t-sm mut">Loading…</p>}
        {result && !shown && <p className="t-sm" style={{ fontWeight: 700 }}>{result.message}</p>}
        {shown && !got && <p className="t-sm mut">Navaid NOTAMs aren’t available from the server yet (deploy the latest version).</p>}
        {!navaids.length && <p className="t-sm mut">No VORs or NDBs found within {nm} NM of your route.</p>}
        {got && navaids.length > 0 && (
          <>
            <p className="t-sm mut">VORs and NDBs within {nm} NM of your route, plus any you used as waypoints, in route order. Plain English first; the FAA text under each is the original, in Zulu.</p>
            <ul className="well" style={{ maxHeight: '60vh', overflowY: 'auto', padding: '0 12px', margin: 0 }} tabIndex={0} aria-label="Navaid NOTAMs">
              {navaids.map((n) => {
                const mine = got.notams.filter((x) => x.navaid === n.id);
                return (
                  <li key={n.id} style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '10px 0', borderTop: '1px solid var(--bd)' }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                      <b className="num">{n.id}</b>
                      <span>{n.name ?? n.type}</span>
                      <span className="t-sm mut">{n.waypoint ? 'your waypoint' : `${n.offRouteNm} NM from route`} · {n.alongNm} NM after departure</span>
                      {!mine.length && <span className="t-sm c-go" style={{ fontWeight: 700 }}>✓ no NOTAMs</span>}
                    </div>
                    {mine.map((x) => (
                      <div key={x.id} style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingLeft: 12 }}>
                        <span className={isOutage(x.text) ? 'c-ca' : ''} style={{ fontWeight: 600 }}>⚠ {plainText(x.text)}</span>
                        <span className="t-sm">{whenText(x)}</span>
                        <span className="t-sm mut num" style={{ fontSize: 12, wordBreak: 'break-word' }}>{x.text}</span>
                      </div>
                    ))}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}

/** A waypoint navaid that's out of service (or partly unusable) is a CAUTION. */
export function navaidFindings(navaids: NearNavaid[], result: NotamResult | null): { level: 'caution'; title: string; detail: string }[] {
  const got = result?.navaids;
  if (!got) return [];
  return navaids.filter((n) => n.waypoint).flatMap((n) => {
    const bad = got.notams.filter((x) => x.navaid === n.id && isOutage(x.text));
    return bad.length ? [{ level: 'caution' as const, title: `${n.id} ${n.type ?? 'navaid'}, your waypoint, has an outage NOTAM`, detail: plainText(bad[0].text) }] : [];
  });
}

const LOCAL_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, ' ');
  } catch {
    return 'local';
  }
})();

export function SaveBriefingCard({ onSave }: { onSave: (decision: string) => Promise<void> }) {
  const [decision, setDecision] = useState('');
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState('');
  async function save() {
    setState('saving');
    try {
      await onSave(decision);
      setState('saved');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setState('error');
    }
  }
  return (
    <section className="card" aria-labelledby="save-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <h2 id="save-h" className="t-h3">Save this briefing</h2>
      <label className="fld">
        <span className="fld-l">Your final decision (you can add to it later in History)</span>
        <textarea className="inp" rows={3} style={{ padding: 12, minHeight: 90 }} value={decision} placeholder="e.g. Went, delayed 1 h for the TEMPO" onChange={(e) => { setDecision(e.target.value); if (state === 'saved') setState('idle'); }} />
      </label>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-p" disabled={state === 'saving'} onClick={save}>{state === 'saving' ? 'Saving…' : 'Save briefing'}</button>
        {state === 'saved' && <span className="c-go" style={{ fontWeight: 700 }}>Saved. It’s in History.</span>}
        {state === 'error' && <span className="c-ng" style={{ fontWeight: 700 }}>Not saved: {error}</span>}
      </div>
      <p className="t-sm mut">Saves the time, route, weather, runway winds, AI summary, result, aircraft and W&amp;B, and your checklist answers.</p>
    </section>
  );
}

export { saveBriefing };
