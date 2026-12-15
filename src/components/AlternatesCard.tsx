// "Alternates near KDAL": nearby airports that meet your minimums when you'd get there.
import { useEffect, useState } from 'react';
import { fetchMetarsInBox, fetchWeather } from '../lib/api';
import { SHOW_PASSING, type AltCandidate, type AltResult } from '../lib/alternates';
import { zTime } from '../lib/decode';
import { distanceNm, routeBox, type LatLon } from '../lib/geo';
import { variationFor } from '../lib/magvar';
import { CategoryChip } from './CategoryChip';

/** Check at most this many of the closest airports (one weather request each kind). */
const MAX_CANDIDATES = 25;

export interface AlternatesState {
  status: 'loading' | 'ready' | 'failed';
  candidates: AltCandidate[];
  /** The briefing (its fetchedAt) and destination these are for. */
  at: number;
  dest: string;
}

/** Gets the weather and runways of airports near the destination, once per briefing when wanted. */
export function useAlternateCandidates(at: number | null, dest: string, destPos: LatLon | null, nm: number, exclude: string[], wanted: boolean): AlternatesState | null {
  const [state, setState] = useState<AlternatesState | null>(null);
  const key = `${at}|${dest}|${nm}|${wanted}`;
  useEffect(() => {
    if (at === null || !destPos || !wanted) { setState(null); return; }
    let live = true;
    setState({ status: 'loading', candidates: [], at, dest });
    (async () => {
      const box = routeBox(destPos, destPos, nm);
      const near = (await fetchMetarsInBox(box))
        .filter((m) => m.lat !== undefined && m.lon !== undefined && !exclude.includes(m.icaoId))
        .map((m) => ({ m, d: distanceNm(destPos, { lat: m.lat!, lon: m.lon! }) }))
        .filter((x) => x.d <= nm)
        .sort((a, b) => a.d - b.d)
        .slice(0, MAX_CANDIDATES);
      const ids = [...new Set(near.map((x) => x.m.icaoId))];
      const data = ids.length ? await fetchWeather(ids) : {};
      const candidates: AltCandidate[] = near.map(({ m }) => {
        const s = data[m.icaoId] ?? {};
        const pos = { lat: m.lat!, lon: m.lon! };
        return {
          icao: m.icaoId, name: m.name ?? s.airport?.name, pos,
          metar: s.metar ?? m, taf: s.taf, airport: s.airport,
          variation: variationFor(s.airport?.magdec, pos.lat, pos.lon).degrees,
        };
      });
      if (live) setState({ status: 'ready', candidates, at, dest });
    })().catch(() => { if (live) setState({ status: 'failed', candidates: [], at, dest }); });
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

const CHIP = { ok: ['c-go', 'Good'], caution: ['c-ca', 'Caution'], fail: ['c-ng', 'No'] } as const;

function Row({ a, onBrief }: { a: AltResult; onBrief?: (icao: string) => void }) {
  return (
    <div className="taf-p" style={{ flexDirection: 'column', gap: 4, opacity: a.status === 'fail' ? 0.7 : 1 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="num" style={{ fontWeight: 700, fontSize: 17 }}>{a.icao}</span>
        {a.name && <span className="t-sm">{a.name}</span>}
        <span className="t-sm mut num">{a.distNm} NM {a.direction}</span>
        {a.category && <CategoryChip category={a.category} />}
        <span className={`chip ${CHIP[a.status][0]}`}><i className="dot" />{CHIP[a.status][1]}</span>
      </div>
      <span className="t-sm num">
        About {zTime(a.etaSec)}{a.noForecast ? ' (no forecast)' : ''} · runway {a.runway} · crosswind {a.crosswind}
        {a.fuelLeftGal !== null && <> · fuel left {a.fuelLeftGal.toFixed(1)} gal</>}
      </span>
      {a.reasons.length > 0 && <span className={`t-sm ${a.status === 'fail' ? 'c-ng' : 'c-ca'}`}>{a.reasons.join('; ')}</span>}
      {onBrief && a.status !== 'fail' && (
        <div><button type="button" className="btn btn-s btn-sm" onClick={() => onBrief(a.icao)}>Brief to {a.icao} instead</button></div>
      )}
    </div>
  );
}

export function AlternatesCard({ dest, nm, state, result, onBrief }: {
  dest: string; nm: number; state: AlternatesState;
  result: { passing: AltResult[]; failing: AltResult[] } | null;
  onBrief: (icao: string) => void;
}) {
  return (
    <section className="card" aria-labelledby="alt-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h2 id="alt-h" className="t-h3">Alternates near {dest}</h2>
        <span className="t-sm mut">within {nm} NM · weather when you’d get there</span>
      </div>
      {state.status === 'loading' && <p className="t-sm mut">Looking for nearby airports…</p>}
      {state.status === 'failed' && <p className="t-sm c-ca">Couldn’t get the weather for nearby airports. Hit Refresh briefing to try again.</p>}
      {state.status === 'ready' && result && (
        <>
          {!result.passing.length && <p className="c-ca" style={{ fontWeight: 700 }}>No airport within {nm} NM meets your minimums when you’d get there.</p>}
          {result.passing.map((a) => <Row key={a.icao} a={a} onBrief={onBrief} />)}
          {result.failing.length > 0 && (
            <details open={!result.passing.length}>
              <summary>Closest ones that don’t work ({result.failing.length})</summary>
              {result.failing.map((a) => <Row key={a.icao} a={a} />)}
            </details>
          )}
          <p className="t-sm mut">
            Up to {SHOW_PASSING} that work, closest first. Time = your arrival plus the flight from {dest}. Runway: the POH landing distance over 50 ft with your margin when the aircraft has a landing table, else your “Shortest runway” setting. Only airports that report weather are checked. NOTAMs aren’t checked here: brief to it for those.
          </p>
        </>
      )}
    </section>
  );
}
