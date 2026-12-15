import { fieldElevationFt, type StationData } from '../lib/api';
import { flightCategory } from '../lib/category';
import { runwayWinds } from '../lib/crosswind';
import { ceilingFt, decodeMetar, describeTafPeriod, hPaToInHg, parseVisibility, tafPeriodTitle } from '../lib/decode';
import { DA_HIGHLIGHT_FT, densityAltitude } from '../lib/densityAltitude';
import type { Variation } from '../lib/magvar';
import { completeTafPeriods } from '../lib/verdict';
import { CategoryChip } from './CategoryChip';
import { RunwayWinds } from './RunwayWinds';

interface Props {
  role: 'Departure' | 'Destination' | 'Fuel stop';
  icao: string;
  data: StationData;
  nowSec: number;
  variation: Variation;
  maxCrosswind: number;
}

const ft = (n: number) => `${Math.round(n).toLocaleString('en-US')} ft`;

export function AirportCard({ role, icao, data, nowSec, variation, maxCrosswind }: Props) {
  const { metar, taf, airport } = data;
  const name = metar?.name ?? airport?.name;

  if (!metar) {
    return (
      <article className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span className="lbl">{role}</span>
        <span className="num" style={{ fontSize: 28, fontWeight: 700 }}>{icao}</span>
        <p className="c-ng" style={{ fontWeight: 700 }}>No current METAR for {icao}.</p>
        <p className="t-sm mut">Check the code is a 4-letter ICAO identifier (KMSY, not MSY). Some small airports don’t report weather.</p>
      </article>
    );
  }

  const d = decodeMetar(metar);
  const category = flightCategory(ceilingFt(metar.clouds ?? [], metar.vertVis), parseVisibility(metar.visib));
  const winds = runwayWinds(metar.wdir, metar.wspd, metar.wgst, airport?.runways, variation.degrees);

  // Density altitude needs elevation, temperature and altimeter.
  const elev = fieldElevationFt(data);
  const da = elev !== null && metar.temp !== null && metar.altim
    ? densityAltitude(elev, metar.temp, hPaToInHg(metar.altim)).densityAltitude
    : null;
  const daHigh = da !== null && elev !== null && da - elev >= DA_HIGHLIGHT_FT;
  const ageMin = Math.round((nowSec - metar.obsTime) / 60);

  // Only show TAF periods that haven't ended yet.
  const periods = taf ? completeTafPeriods(taf.fcsts ?? []).filter((p) => p.timeTo > nowSec) : [];

  return (
    <article className="card" aria-label={`${role} weather ${icao}`} style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16, borderColor: `var(--${category.toLowerCase()})` }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <span className="lbl">{role}</span>
          <span className="num" style={{ fontSize: 28, fontWeight: 700, lineHeight: 1.1 }}>{icao}</span>
          {name && <span className="t-sm mut">{name}</span>}
        </div>
        <CategoryChip category={category} large />
      </header>

      <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h3 className="lbl">Now · observed {d.observed} ({ageMin} min ago)</h3>
        <div className="well num raw">{metar.rawOb}</div>
        <dl className="facts">
          <div><dt className="lbl">Wind</dt><dd>{d.wind}</dd></div>
          <div><dt className="lbl">Visibility</dt><dd>{d.visibility}</dd></div>
          <div><dt className="lbl">Ceiling</dt><dd>{d.ceiling}</dd></div>
          <div><dt className="lbl">Clouds</dt><dd>{d.clouds}</dd></div>
          {d.weather && <div><dt className="lbl">Weather</dt><dd>{d.weather}</dd></div>}
          <div><dt className="lbl">Temp / dew point</dt><dd>{d.tempDew}</dd></div>
          <div><dt className="lbl">Altimeter</dt><dd>{d.altimeter}</dd></div>
          <div><dt className="lbl">Field elevation</dt><dd>{elev !== null ? ft(elev) : 'Unknown'}</dd></div>
          <div>
            <dt className="lbl">Density altitude</dt>
            <dd className={daHigh ? 'da-high' : ''}>
              {da !== null ? ft(da) : 'Unknown'}
              {daHigh && elev !== null && <span className="t-sm" style={{ display: 'block' }}>{ft(da! - elev)} above field: expect longer takeoff, slower climb</span>}
            </dd>
          </div>
        </dl>
      </section>

      <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <h3 className="lbl">Runway winds</h3>
        <RunwayWinds winds={winds} windTrue={metar.wdir} speed={metar.wspd} gust={metar.wgst} variation={variation} maxCrosswind={maxCrosswind} />
      </section>

      <section style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <h3 className="lbl" style={{ paddingBottom: 6 }}>Forecast (TAF)</h3>
        {!taf && <p className="t-sm mut">No TAF is issued for {icao}. Check a nearby airport’s forecast.</p>}
        {periods.map((p, i) => {
          const cat = flightCategory(ceilingFt(p.clouds ?? [], p.vertVis), parseVisibility(p.visib));
          const temporary = p.fcstChange === 'TEMPO' || p.fcstChange === 'PROB';
          return (
            <div key={i} className={`taf-p ${temporary ? 'temp' : ''}`}>
              <CategoryChip category={cat} />
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span className="num" style={{ fontWeight: 700, fontSize: 14 }}>{tafPeriodTitle(p)}</span>
                <span className="t-sm">{describeTafPeriod(p)}</span>
              </div>
            </div>
          );
        })}
        {taf && (
          <details>
            <summary>Raw TAF</summary>
            <div className="well num raw">{taf.rawTAF}</div>
          </details>
        )}
      </section>
    </article>
  );
}
