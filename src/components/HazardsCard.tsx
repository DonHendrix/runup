// "Airspace and hazards on your route": TFRs, SIGMETs, AIRMETs, Center Weather Advisories
// and PIREPs, worked out in lib/hazards.ts. The same items are drawn on the route map.
import { useEffect, useState } from 'react';
import type { RouteLine } from '../lib/apiTypes';
import { zTime } from '../lib/decode';
import { fetchHazards, HIGH_FT, type HazardData, type HazardItem, type HazardKind } from '../lib/hazards';
import type { Minimums } from '../lib/minimums';

export interface HazardState {
  key: string;
  status: 'loading' | 'ready';
  data: HazardData | null;
}

/** Fetches everything once per briefing and route (and again when the departure time moves a lot). */
export function useRouteHazards(key: string | null, route: RouteLine | null, nowSec: number, departSec: number, arriveSec: number, m: Pick<Minimums, 'pirepNm' | 'pirepHours'>): HazardState | null {
  const [state, setState] = useState<HazardState | null>(null);
  useEffect(() => {
    if (!key || !route) { setState(null); return; }
    let live = true;
    setState({ key, status: 'loading', data: null });
    void fetchHazards(route, nowSec, departSec, arriveSec, m).then((data) => { if (live) setState({ key, status: 'ready', data }); });
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state && state.key === key ? state : null;
}

const SECTIONS: { name: string; kinds: HazardKind[]; none: string }[] = [
  { name: 'TFRs', kinds: ['tfr'], none: 'No TFRs near your route.' },
  { name: 'SIGMETs and Center Weather Advisories', kinds: ['sigmet', 'cwa'], none: 'None on or near your route.' },
  { name: 'AIRMETs (at your times)', kinds: ['airmet'], none: 'None on your route.' },
  { name: 'PIREPs', kinds: ['pirep'], none: 'No reports near your route.' },
];

const MARK = { fail: '⛔', caution: '⚠', info: '·', off: '·' } as const;
const COLOR = { fail: 'c-ng', caution: 'c-ca', info: '', off: 'mut' } as const;

function Row({ x }: { x: HazardItem }) {
  return (
    <li style={{ display: 'flex', gap: 10, padding: '6px 0', borderTop: '1px solid var(--bd)' }} className={x.level === 'off' ? 'mut' : undefined}>
      <span aria-hidden="true" className={COLOR[x.level]} style={{ width: 18, flex: 'none', fontWeight: 800 }}>{MARK[x.level]}</span>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 700 }} className={COLOR[x.level]}>
          <span className="sr-only">{x.level === 'fail' ? 'No-go: ' : x.level === 'caution' ? 'Caution: ' : ''}</span>{x.title}
        </div>
        <div className="t-sm">{x.detail}</div>
        {x.raw && (
          <details className="t-sm"><summary className="mut">Original text</summary><div className="num raw" style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{x.raw}</div></details>
        )}
      </div>
    </li>
  );
}

export function HazardsCard({ state, items, departSec, arriveSec, route }: { state: HazardState | null; items: HazardItem[]; departSec: number; arriveSec: number; route: string }) {
  const data = state?.data ?? null;
  return (
    <section className="card" aria-labelledby="hz-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h2 id="hz-h" className="t-h3">Airspace and hazards on your route</h2>
        <span className="t-sm mut num">{route} · depart {zTime(departSec)}, arrive about {zTime(arriveSec)}</span>
      </div>
      {(!state || state.status === 'loading') && <p className="t-sm mut">Checking TFRs, SIGMETs, AIRMETs and PIREPs…</p>}
      {data && SECTIONS.map((s) => {
        const mine = items.filter((x) => s.kinds.includes(x.kind) && x.onCard);
        const main = mine.filter((x) => !x.high && x.level !== 'off');
        const folded = mine.filter((x) => x.high || x.level === 'off');
        const failed = s.kinds.includes('tfr') ? !data.tfr || data.tfr.status === 'error'
          : s.kinds.includes('sigmet') ? data.sigmets === null
          : s.kinds.includes('airmet') ? data.gairmets === null : data.pireps === null;
        return (
          <div key={s.name}>
            <h3 style={{ fontWeight: 800, fontSize: 15 }}>{s.name}</h3>
            {failed && <p className="t-sm c-ca" style={{ fontWeight: 700 }}>{s.kinds.includes('tfr') ? (data.tfr?.message ?? 'TFRs couldn’t be fetched. Check tfr.faa.gov before flight.') : 'Couldn’t get these from aviationweather.gov. Check with Flight Service before flight.'}</p>}
            {s.kinds.includes('tfr') && data.tfr?.status === 'notams' && <p className="t-sm c-ca">{data.tfr.message}</p>}
            {!failed && !main.length && <p className="t-sm mut">{s.none}</p>}
            {main.length > 0 && <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>{main.map((x) => <Row key={x.key} x={x} />)}</ul>}
            {folded.length > 0 && (
              <details className="t-sm">
                <summary className="mut">{folded.length} more not while you fly, not at your altitude, or above {HIGH_FT.toLocaleString('en-US')} ft</summary>
                <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>{folded.map((x) => <Row key={x.key} x={x} />)}</ul>
              </details>
            )}
          </div>
        );
      })}
      {data && (
        <p className="t-sm mut">
          TFRs within {data.tfr?.widthNm ?? '?'} NM of your route are listed; flying through an active one is NO-GO, within 3 NM is CAUTION.
          Stadium TFRs (3 NM, up to 3,000 ft AGL around big stadiums during games) and some others have no shape, so they aren’t shown: check them too.
          Always confirm TFRs at tfr.faa.gov or with Flight Service before flight.
        </p>
      )}
    </section>
  );
}
