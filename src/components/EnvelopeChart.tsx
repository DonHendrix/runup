// The CG envelope chart, drawn as plain SVG: CG across the bottom, weight up the side.
import type { EnvelopePoint } from '../lib/aircraft';

export interface PlotPoint {
  kind: 'ramp' | 'takeoff' | 'landing';
  weight: number;
  cg: number;
  ok: boolean;
}

interface Props {
  normal: EnvelopePoint[];
  utility?: EnvelopePoint[] | null;
  maxTakeoff?: number;
  maxLanding?: number | null;
  points?: PlotPoint[];
}

const W = 580, H = 380, L = 64, R = 20, T = 20, B = 44;

/** A "nice" step for axis ticks: 1, 2 or 5 × a power of 10. */
function niceStep(range: number, ticks: number) {
  const raw = range / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const m = raw / pow;
  return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * pow;
}

export function EnvelopeChart({ normal, utility, maxTakeoff, maxLanding, points = [] }: Props) {
  const all = [...normal, ...(utility ?? []), ...points];
  if (normal.length < 3) {
    return <p className="t-sm mut">Add at least 3 envelope points to see the chart.</p>;
  }
  const cgs = all.map((p) => p.cg);
  const ws = all.map((p) => p.weight);
  if (maxTakeoff) ws.push(maxTakeoff);
  const cgPad = (Math.max(...cgs) - Math.min(...cgs)) * 0.08 || 1;
  const wPad = (Math.max(...ws) - Math.min(...ws)) * 0.08 || 50;
  const x0 = Math.min(...cgs) - cgPad, x1 = Math.max(...cgs) + cgPad;
  const y0 = Math.min(...ws) - wPad, y1 = Math.max(...ws) + wPad;
  const sx = (cg: number) => L + ((cg - x0) / (x1 - x0)) * (W - L - R);
  const sy = (w: number) => H - B - ((w - y0) / (y1 - y0)) * (H - T - B);
  const path = (poly: EnvelopePoint[]) => poly.map((p, i) => `${i ? 'L' : 'M'}${sx(p.cg).toFixed(1)} ${sy(p.weight).toFixed(1)}`).join('') + 'Z';

  const xStep = niceStep(x1 - x0, 7);
  const yStep = niceStep(y1 - y0, 6);
  const xTicks: number[] = [];
  for (let v = Math.ceil(x0 / xStep) * xStep; v <= x1; v += xStep) xTicks.push(+v.toFixed(6));
  const yTicks: number[] = [];
  for (let v = Math.ceil(y0 / yStep) * yStep; v <= y1; v += yStep) yTicks.push(+v.toFixed(6));

  const marker = (p: PlotPoint) => {
    const x = sx(p.cg), y = sy(p.weight);
    const color = p.ok ? 'var(--tx)' : 'var(--ng)';
    if (p.kind === 'ramp') return <circle key="r" cx={x} cy={y} r={7} style={{ fill: 'var(--sf)', stroke: color, strokeWidth: 2.5 }} />;
    if (p.kind === 'takeoff') return <rect key="t" x={x - 6} y={y - 6} width={12} height={12} rx={2} style={{ fill: color }} />;
    return <path key="l" d={`M${x} ${y - 7}l7.5 12.5h-15z`} style={{ fill: p.ok ? 'var(--ac)' : 'var(--ng)', stroke: 'var(--sf)', strokeWidth: 1.5 }} />;
  };

  const label = points.map((p) => `${p.kind} ${Math.round(p.weight)} lb at ${p.cg.toFixed(2)} in${p.ok ? '' : ' (out of limits)'}`).join(', ');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`CG envelope chart. ${label}`}>
        <g className="ch-grid">
          {xTicks.map((v) => <path key={`x${v}`} d={`M${sx(v)} ${T}V${H - B}`} />)}
          {yTicks.map((v) => <path key={`y${v}`} d={`M${L} ${sy(v)}H${W - R}`} />)}
        </g>
        <path className="ch-axis" d={`M${L} ${T}V${H - B}H${W - R}`} />
        <path className="ch-env" d={path(normal)} />
        {utility && utility.length >= 3 && (
          <path d={path(utility)} style={{ fill: 'none', stroke: 'var(--tx2)', strokeWidth: 1.5, strokeDasharray: '4 4' }} />
        )}
        {maxTakeoff ? (
          <>
            <path className="ch-limit" d={`M${L} ${sy(maxTakeoff)}H${W - R}`} />
            <text x={L + 6} y={sy(maxTakeoff) - 6} className="ch-tick" style={{ fill: 'var(--ng)', fontWeight: 700 }}>MAX TAKEOFF {maxTakeoff.toLocaleString('en-US')}</text>
          </>
        ) : null}
        {maxLanding && maxLanding !== maxTakeoff ? (
          <>
            <path d={`M${L} ${sy(maxLanding)}H${W - R}`} style={{ stroke: 'var(--ca)', strokeWidth: 1.5, strokeDasharray: '2 4' }} />
            <text x={L + 6} y={sy(maxLanding) - 6} className="ch-tick" style={{ fill: 'var(--ca)', fontWeight: 700 }}>MAX LANDING {maxLanding.toLocaleString('en-US')}</text>
          </>
        ) : null}
        {points.length > 1 && (
          <path className="ch-path" d={points.map((p, i) => `${i ? 'L' : 'M'}${sx(p.cg)} ${sy(p.weight)}`).join('')} />
        )}
        {points.map(marker)}
        <g className="ch-tick">
          {xTicks.map((v) => <text key={`xt${v}`} x={sx(v)} y={H - B + 18} textAnchor="middle">{v}</text>)}
          {yTicks.map((v) => <text key={`yt${v}`} x={L - 8} y={sy(v) + 4} textAnchor="end">{v.toLocaleString('en-US')}</text>)}
        </g>
        <text x={(L + W - R) / 2} y={H - 6} textAnchor="middle" className="ch-tick" style={{ fontFamily: 'Barlow' }}>CG (inches aft of datum)</text>
      </svg>
      {points.length > 0 && (
        <div className="t-sm" style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
          <span className="legend"><svg width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="5" style={{ fill: 'var(--sf)', stroke: 'var(--tx)', strokeWidth: 2.5 }} /></svg>Ramp</span>
          <span className="legend"><svg width="14" height="14" aria-hidden="true"><rect x="1" y="1" width="12" height="12" rx="2" style={{ fill: 'var(--tx)' }} /></svg>Takeoff</span>
          <span className="legend"><svg width="14" height="14" aria-hidden="true"><path d="M7 1l6 12H1z" style={{ fill: 'var(--ac)' }} /></svg>Landing</span>
          {utility && utility.length >= 3 && <span className="mut">Dashed = utility category</span>}
          <span className="mut">Red = out of limits</span>
        </div>
      )}
    </div>
  );
}
