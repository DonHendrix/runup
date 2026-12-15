import { useState } from 'react';
import type { RunwayWinds as Winds, WindOnRunway } from '../lib/crosswind';
import type { Variation } from '../lib/magvar';
import { formatVariation } from '../lib/magvar';
import { RunwayDial } from './RunwayDial';

interface Props {
  winds: Winds;
  windTrue: number | 'VRB' | null;
  speed: number | null;
  gust: number | null;
  variation: Variation;
  maxCrosswind: number;
}

const kt = (n: number) => Math.round(n);
const deg = (n: number) => `${String(Math.round(((n % 360) + 360) % 360)).padStart(3, '0')}°`;

/** "12 H" for headwind, "5 T" for tailwind. */
const headTail = (n: number) => (kt(n) === 0 ? '0' : n > 0 ? `${kt(n)} H` : `${kt(-n)} T`);
/** "6 L" or "6 R". */
const cross = (n: number, from: WindOnRunway['from']) => (kt(n) === 0 ? '0' : `${kt(n)} ${from === 'left' ? 'L' : 'R'}`);

/** The step-by-step math for one runway, so you can check it with a calculator. */
function TheMath({ w, windTrue, windMag, speed, gust, variation }: { w: WindOnRunway; windTrue: number; windMag: number; speed: number; gust: number | null; variation: Variation }) {
  const sin = Math.abs(Math.sin((w.angle * Math.PI) / 180));
  const cos = Math.cos((w.angle * Math.PI) / 180);
  const v = Math.round(variation.degrees);
  const step1 = v === 0
    ? `${deg(windTrue)} true, no variation = ${deg(windMag)} magnetic`
    : `${deg(windTrue)} true ${v > 0 ? '−' : '+'} ${Math.abs(v)}° (${v > 0 ? 'east' : 'west'}) = ${deg(windMag)} magnetic`;
  return (
    <ol className="t-sm math">
      <li><b>Wind to magnetic:</b> {step1}</li>
      <li><b>Angle:</b> wind {deg(windMag)} − runway {deg(w.heading)} = {Math.round(Math.abs(w.angle))}° from the {w.angle >= 0 ? 'right' : 'left'}</li>
      <li><b>Crosswind:</b> {speed} × sin {Math.round(Math.abs(w.angle))}° = {speed} × {sin.toFixed(2)} = {(speed * sin).toFixed(1)} kt</li>
      <li><b>{cos >= 0 ? 'Headwind' : 'Tailwind'}:</b> {speed} × cos {Math.round(Math.abs(w.angle))}° = {speed} × {cos.toFixed(2)} = {(speed * cos).toFixed(1)} kt{cos < 0 ? ' (negative = tailwind)' : ''}</li>
      {gust !== null && (
        <li><b>In gusts ({gust} kt):</b> crosswind {gust} × {sin.toFixed(2)} = {(gust * sin).toFixed(1)} kt</li>
      )}
    </ol>
  );
}

export function RunwayWinds({ winds, windTrue, speed, gust, variation, maxCrosswind }: Props) {
  const [open, setOpen] = useState<string | null>(null);
  // Which runway the picture shows; the best one until you pick another.
  const [picked, setPicked] = useState<string | null>(null);

  if (!winds.rows.length || typeof windTrue !== 'number' || speed === null || winds.windMag === null) {
    return <p className="t-sm mut">{winds.note}</p>;
  }
  const windMag = winds.windMag;
  const shown = winds.rows.find((w) => w.runway === picked) ?? winds.best;
  const overLimit = winds.rows
    .filter((w) => Math.round(w.gustCrosswind ?? w.crosswind) > maxCrosswind)
    .map((w) => w.runway);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <p className="t-sm mut">
        Wind {deg(windTrue)} true = <b>{deg(windMag)} magnetic</b> (variation {formatVariation(variation.degrees)}, from {variation.source}).
        {gust !== null && ' Gust values use the same angle.'}
      </p>
      <div className="rw-wrap"><div className="rw-layout">
      <figure className="rw-fig">
        <RunwayDial winds={winds} speed={speed} gust={gust} shown={shown} />
        <figcaption className="t-sm">
          {shown && (
            <span className="num" style={{ display: 'block', fontWeight: 700 }}>
              Rwy {shown.runway}: {headTail(shown.headwind)} · {cross(shown.crosswind, shown.from)}{shown.gustCrosswind !== null && ` · gusts ${cross(shown.gustCrosswind, shown.from)}`}
            </span>
          )}
          <span className="mut">Arrow: green = headwind, red = tailwind. Tap a runway to see it here</span>
        </figcaption>
      </figure>
      <div className="tbl-wrap">
      <table className="tbl num" style={{ fontSize: 14 }}>
        <thead>
          <tr>
            <th>Runway</th>
            <th className="r">Head / tail</th>
            <th className="r">Cross</th>
            {gust !== null && <th className="r">Gust X</th>}
            <th className="r"><span className="sr-only">Math</span></th>
          </tr>
        </thead>
        <tbody>
          {winds.rows.map((w) => {
            const steadyOver = Math.round(w.crosswind) > maxCrosswind;
            const gustOver = w.gustCrosswind !== null && Math.round(w.gustCrosswind) > maxCrosswind;
            const isBest = w === winds.best;
            return [
              <tr key={w.runway} className={`${isBest ? 'best' : ''} ${w === shown ? 'shown' : ''}`} onClick={() => setPicked(w.runway)} style={{ cursor: 'pointer' }}>
                <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                  <button type="button" className="rw-pick" aria-pressed={w === shown} aria-label={`Show runway ${w.runway} in the picture`}
                    onClick={() => setPicked(w.runway)}>{w.runway}</button>
                  {isBest && <span className="chip c-go" style={{ height: 20, fontSize: 10, marginLeft: 8, padding: '0 6px' }}>Best</span>}
                </td>
                <td className={`r ${w.headwind < -0.5 ? 'c-ca' : ''}`}>{headTail(w.headwind)}</td>
                <td className={`r ${steadyOver ? 'c-ng' : ''}`} style={{ fontWeight: steadyOver ? 800 : undefined }}>{cross(w.crosswind, w.from)}</td>
                {gust !== null && (
                  <td className={`r ${gustOver ? 'c-ng' : ''}`} style={{ fontWeight: gustOver ? 800 : undefined }}>{cross(w.gustCrosswind ?? 0, w.from)}</td>
                )}
                <td className="r">
                  <button type="button" className="btn btn-g btn-sm" style={{ minHeight: 32, padding: '0 6px', fontSize: 13 }}
                    aria-expanded={open === w.runway} onClick={() => setOpen(open === w.runway ? null : w.runway)}>
                    {open === w.runway ? 'Hide' : 'Math'}
                  </button>
                </td>
              </tr>,
              open === w.runway && (
                <tr key={`${w.runway}-math`}>
                  <td colSpan={5} style={{ fontFamily: 'Barlow, sans-serif', background: 'var(--sf2)' }}>
                    <TheMath w={w} windTrue={windTrue} windMag={windMag} speed={speed} gust={gust} variation={variation} />
                  </td>
                </tr>
              ),
            ];
          })}
        </tbody>
      </table>
      </div>
      </div></div>
      {overLimit.length > 0 && (
        <p className="t-sm c-ng" style={{ fontWeight: 700 }}>
          Over your {maxCrosswind} kt crosswind limit: runway {overLimit.join(', ')}
        </p>
      )}
    </div>
  );
}
