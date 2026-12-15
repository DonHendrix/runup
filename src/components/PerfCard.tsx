// "Takeoff & landing distance" on the briefing: POH tables vs the runways.
import type { AircraftProfile } from '../lib/aircraft';
import { fieldElevationFt, type StationData } from '../lib/api';
import { hPaToInHg } from '../lib/decode';
import { densityAltitude } from '../lib/densityAltitude';
import { checkRunways, climbRate, isGrass, type Lookup, type Phase, type RunwayCheck } from '../lib/performance';
import type { ExtraChecks, Finding } from '../lib/verdict';

export interface PerfOverrides {
  /** Runway lengths typed in, by "ICAO:runway id". */
  lengths: Record<string, number>;
  /** Grass on/off by ICAO; missing = go by the airport data. */
  grass: Record<string, boolean>;
  /** Custom POH corrections switched on. */
  askOn: string[];
}

export interface AirportPerf {
  icao: string;
  phase: Phase;
  weight: number;
  pressureAltitude: number | null;
  tempC: number | null;
  /** Why nothing could be worked out (no weather, no table…). */
  missing: string | null;
  checks: RunwayCheck[];
  best: RunwayCheck | null;
  climb: Lookup | null;
  hasGrassRunway: boolean;
  /** The table was read off a POH graph when imported, so its numbers are estimates. */
  fromGraph: boolean;
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

export function airportPerf(
  profile: AircraftProfile, icao: string, phase: Phase, weight: number, data: StationData,
  variation: number, marginPct: number, o: PerfOverrides,
): AirportPerf {
  const kinds = phase === 'takeoff' ? (['toRoll', 'to50'] as const) : (['ldgRoll', 'ldg50'] as const);
  const runways = data.airport?.runways ?? [];
  const base: AirportPerf = {
    icao, phase, weight, pressureAltitude: null, tempC: null, missing: null, checks: [], best: null, climb: null,
    hasGrassRunway: runways.some((r) => isGrass(r.surface)),
    fromGraph: kinds.some((k) => profile.performance.tables[k]?.grids.some((g) => g.origin?.fromGraph)),
  };
  const perf = profile.performance;
  if (!kinds.some((k) => perf.tables[k]?.grids.length)) {
    return { ...base, missing: `No ${phase} table in ${profile.tailNumber}’s profile yet. Add one under Aircraft → Edit → Performance tables.` };
  }
  const m = data.metar;
  const elev = fieldElevationFt(data);
  if (!m || m.temp === null || !m.altim || elev === null) {
    return { ...base, missing: `${icao}: no temperature, altimeter or elevation, so ${phase} distance can’t be worked out.` };
  }
  const pa = densityAltitude(elev, m.temp, hPaToInHg(m.altim)).pressureAltitude;
  if (!runways.some((r) => !/^H/i.test(r.id))) {
    return { ...base, pressureAltitude: pa, tempC: m.temp, missing: `${icao}: no runway data.` };
  }
  const lengths: Record<string, number> = {};
  for (const [k, v] of Object.entries(o.lengths)) if (k.startsWith(`${icao}:`)) lengths[k.slice(icao.length + 1)] = v;
  const checks = checkRunways(perf, {
    phase, runways, pressureAltitude: pa, tempC: m.temp, weight,
    wind: { wdir: m.wdir, wspd: m.wspd, wgst: m.wgst, variation },
    lengthOverrides: lengths,
    grassOverride: o.grass[icao] ?? null,
    askOn: o.askOn,
  }, marginPct);
  return {
    ...base, pressureAltitude: pa, tempC: m.temp, checks, best: checks[0] ?? null,
    climb: phase === 'takeoff' ? climbRate(perf, pa, m.temp, weight) : null,
  };
}

/** The best-wind runway at each airport, as briefing findings. */
export function perfChecks(list: AirportPerf[]): ExtraChecks {
  const findings: Finding[] = [];
  let checked = 0;
  let passed = 0;
  for (const a of list) {
    const what = a.phase === 'takeoff' ? 'takeoff' : 'landing';
    if (a.missing) {
      if (!a.missing.startsWith('No ')) findings.push({ level: 'caution', title: `${a.icao} ${what} distance not checked`, detail: a.missing });
      continue;
    }
    if (!a.best) continue;
    checked++;
    if (a.best.status === 'ok') passed++;
    else findings.push({
      level: a.best.status === 'fail' ? 'fail' : 'caution',
      title: `${a.icao} runway ${a.best.runway} ${what}: ${a.best.reason}`,
      detail: 'Runway most into the wind. Takeoff & landing distance, with your safety margin.',
    });
  }
  return { checked, passed, findings };
}

const CHIP = { ok: ['c-go', 'Fits'], caution: ['c-ca', 'Caution'], fail: ['c-ng', 'No-go'] } as const;

function Steps({ steps, edges }: { steps: string[]; edges: string[] }) {
  return (
    <div className="perf-steps num">
      {edges.map((e) => <span key={e} className="c-ca">{e}</span>)}
      {steps.map((s, i) => (s.startsWith('—') ? <span key={i} className="h">{s.replace(/—/g, '').trim()}</span> : <span key={i}>{s}</span>))}
    </div>
  );
}

function PhaseBlock({ a, marginPct, o, onOverrides }: { a: AirportPerf; marginPct: number; o: PerfOverrides; onOverrides: (o: PerfOverrides) => void }) {
  const title = `${a.phase === 'takeoff' ? 'Takeoff' : 'Landing'} · ${a.icao}${a.best ? ` ${a.best.runway}` : ''}`;
  if (a.missing) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ fontWeight: 700, fontSize: 17 }}>{title}</span>
        <span className="t-sm mut">{a.missing}</span>
      </div>
    );
  }
  const b = a.best!;
  const r = b.result;
  const L = b.lengthFt;
  const main = r.totalReq ?? r.rollReq;
  const pct = (v: number | null) => (v === null || !L ? 0 : Math.min(100, (v / L) * 100));
  const grassOn = o.grass[a.icao] ?? b.grass;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'baseline' }}>
        <span style={{ fontWeight: 700, fontSize: 17 }}>{title}</span>
        {r.outside
          ? <span className="c-ng" style={{ fontWeight: 800 }}>Outside the POH table</span>
          : <span className="num"><b style={{ fontSize: 20 }}>{main === null ? '—' : fmt(main)}</b> <span className="mut">/ {L === null ? '? ft' : `${fmt(L)} ft`}</span></span>}
      </div>
      {!r.outside && L !== null && (
        <div
          className="bar"
          style={{ height: 26 }}
          role="img"
          aria-label={`${a.phase} over 50 ft ${r.total === null ? 'unknown' : fmt(r.total)} feet before margin, ${L} feet available`}
        >
          <i style={{ width: `${pct(r.total)}%`, background: 'var(--tx2)', opacity: 0.45 }} />
          <i style={{ width: `${pct(r.roll)}%`, background: b.status === 'fail' ? 'var(--ng)' : 'var(--tx)' }} />
          <i style={{ left: `${100 / (1 + marginPct / 100)}%`, width: 2, background: 'var(--ng)', borderRadius: 0 }} />
        </div>
      )}
      <div className="t-sm" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <span className="mut">
          {r.roll !== null && <>Ground roll <span className="num">{fmt(r.roll)}</span> · </>}
          {r.total !== null && <>over 50 ft <span className="num">{fmt(r.total)}</span> · </>}
          <span className="num">{fmt(a.weight)}</span> lb · PA <span className="num">{fmt(a.pressureAltitude!)}</span> · <span className="num">{a.tempC}</span> °C · {b.windNote}
        </span>
        <span className={CHIP[b.status][0]} style={{ fontWeight: 700 }}>{b.status === 'ok' ? 'Fits with your margin' : b.reason}</span>
      </div>
      {a.fromGraph && <p className="t-sm c-ca"><span className="chip c-ca" style={{ marginRight: 8 }}>From graph</span>This {a.phase} table was read off a POH chart, so these distances are estimates.</p>}
      {r.edges.length > 0 && <p className="t-sm c-ca">Used the table edge (conservative): {r.edges.map((e) => e.split('.')[0]).join('; ')}.</p>}
      {(a.hasGrassRunway || o.grass[a.icao] !== undefined) && (
        <label className="t-sm" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" className="chk" checked={grassOn} onChange={(e) => onOverrides({ ...o, grass: { ...o.grass, [a.icao]: e.target.checked } })} />
          Treat every runway at {a.icao} as grass
        </label>
      )}
      <details>
        <summary>Show the math</summary>
        <Steps steps={r.steps} edges={r.edges} />
      </details>
      <details>
        <summary>All runways at {a.icao}</summary>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Rwy</th><th className="r">Length</th><th>Wind</th><th className="r">Roll + margin</th><th className="r">50 ft + margin</th><th /></tr></thead>
            <tbody>
              {a.checks.map((c) => {
                const key = `${a.icao}:${c.runway}`;
                return (
                  <tr key={c.runway}>
                    <td className="num" style={{ fontWeight: 700 }}>{c.runway}</td>
                    <td className="r num">
                      {c.lengthFt !== null && o.lengths[key] === undefined ? fmt(c.lengthFt) : (
                        <input className="inp inp-num" aria-label={`Runway ${c.runway} length in feet`} inputMode="decimal" placeholder="ft"
                          style={{ width: 90, minHeight: 36, fontSize: 14 }} value={o.lengths[key] ?? ''}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            const lengths = { ...o.lengths };
                            if (e.target.value && Number.isFinite(v)) lengths[key] = v; else delete lengths[key];
                            onOverrides({ ...o, lengths });
                          }} />
                      )}
                    </td>
                    <td className="num" title={c.windNote} style={{ whiteSpace: 'nowrap' }}>{Math.abs(c.headwind) < 0.5 ? 'calm' : `${Math.round(Math.abs(c.headwind))} ${c.headwind > 0 ? 'H' : 'T'}`}</td>
                    <td className="r num">{c.result.rollReq === null ? '—' : fmt(c.result.rollReq)}</td>
                    <td className="r num">{c.result.totalReq === null ? '—' : fmt(c.result.totalReq)}</td>
                    <td><span className={`chip ${CHIP[c.status][0]}`} style={{ height: 24, fontSize: 11 }} title={c.reason}>{CHIP[c.status][1]}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="t-sm mut">H = headwind (steady wind, no gust credit), T = tailwind (gusts count). Length from the airport data; type one in if it’s missing. The banner uses the runway most into the wind.</p>
      </details>
      {a.climb && (
        <div className="t-sm" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span>
            <b>Rate of climb:</b>{' '}
            {a.climb.value === null ? <span className="c-ng">outside the POH table ({a.climb.outside})</span> : <span className="num">{fmt(a.climb.value)} fpm</span>}
            <span className="mut"> · POH, no margin</span>
          </span>
          <details>
            <summary>Show the climb math</summary>
            <Steps steps={a.climb.steps} edges={a.climb.edges} />
          </details>
        </div>
      )}
    </div>
  );
}

export function PerfCard({ profile, list, marginPct, overrides, onOverrides }: {
  profile: AircraftProfile; list: AirportPerf[]; marginPct: number; overrides: PerfOverrides; onOverrides: (o: PerfOverrides) => void;
}) {
  const ask = profile.performance.corrections.filter((c) => c.kind === 'custom' && c.when === 'ask');
  return (
    <section className="card" aria-labelledby="perf-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h2 id="perf-h" className="t-h3">Takeoff &amp; landing distance</h2>
        <span className="t-sm mut">{profile.tailNumber} · your margin +{marginPct}%</span>
      </div>
      {list.map((a) => <PhaseBlock key={`${a.phase}${a.icao}`} a={a} marginPct={marginPct} o={overrides} onOverrides={onOverrides} />)}
      {ask.length > 0 && (
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          {ask.map((c) => (
            <label key={c.id} className="t-sm" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="checkbox" className="chk" checked={overrides.askOn.includes(c.id)}
                onChange={(e) => onOverrides({ ...overrides, askOn: e.target.checked ? [...overrides.askOn, c.id] : overrides.askOn.filter((x) => x !== c.id) })} />
              {c.name || 'Correction'} ({c.percent >= 0 ? '+' : ''}{c.percent}%)
            </label>
          ))}
        </div>
      )}
      <div className="t-sm mut" style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><i style={{ display: 'block', width: 14, height: 14, borderRadius: 3, background: 'var(--tx)' }} />Ground roll</span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><i style={{ display: 'block', width: 14, height: 14, borderRadius: 3, background: 'var(--tx2)', opacity: 0.45 }} />Over 50 ft</span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><i style={{ display: 'block', width: 2, height: 14, background: 'var(--ng)' }} />Most the POH distance can be with your margin</span>
      </div>
      <p className="t-sm mut">Big number = distance over 50 ft with your margin. Bars show POH distances after corrections, before your margin. NO-GO if the ground roll with margin doesn’t fit; CAUTION if the 50 ft distance with margin doesn’t. No NOTAMs are checked, so confirm the runway is open and full length.</p>
    </section>
  );
}
