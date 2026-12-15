// A small compass picture of the runways and the wind, drawn next to the runway winds table.
//
// Everything is drawn in MAGNETIC degrees (runway headings and the wind, already
// converted), so the picture matches the runway numbers. Each shape is drawn
// pointing north and then turned to its heading.
import type { RunwayWinds as Winds, WindOnRunway } from '../lib/crosswind';

const RAD = Math.PI / 180;
const C = 60; // centre of the 120×120 picture

/** One runway strip: the end we draw it from and its sideways shift (parallel runways). */
interface Strip {
  end: WindOnRunway;
  shift: number;
}

/** "16L" → "L". */
const side = (name: string) => name.replace(/^\d+/, '');

/** Pairs runway ends into strips ("16" and "34" are the same piece of concrete). */
export function runwayStrips(rows: WindOnRunway[], best?: WindOnRunway): Strip[] {
  const strips: Strip[] = [];
  const used = new Set<WindOnRunway>();
  // Start with the best end so its strip is drawn the way you'd land.
  const order = best ? [best, ...rows.filter((r) => r !== best)] : rows;
  for (const end of order) {
    if (used.has(end)) continue;
    used.add(end);
    const s = side(end.runway);
    const other = s === 'L' ? 'R' : s === 'R' ? 'L' : s;
    const twin = rows.find((r) => !used.has(r) && side(r.runway) === other && Math.abs(Math.abs(r.heading - end.heading) - 180) < 3);
    if (twin) used.add(twin);
    // Looking along the landing direction, L is to the left and R to the right.
    strips.push({ end, shift: s === 'L' ? -9 : s === 'R' ? 9 : 0 });
  }
  return strips;
}

/** `shown` is the runway drawn wide with its number (the best one unless you picked another). */
export function RunwayDial({ winds, speed, gust, shown }: { winds: Winds; speed: number; gust: number | null; shown?: WindOnRunway }) {
  const best = shown ?? winds.best;
  const isBest = best === winds.best;
  const windMag = winds.windMag;
  if (!best || windMag === null) return null;

  const strips = runwayStrips(winds.rows, best);
  // Arrow colour for the runway shown: green = headwind, red = tailwind, blue = straight across.
  const head = Math.round(best.headwind);
  const arrow = head > 0 ? 'var(--go-s)' : head < 0 ? 'var(--ng-s)' : 'var(--ac)';
  // Arrow grows with the wind: 8 kt is short, 20 kt and up reaches the middle.
  const len = Math.min(40, 18 + speed * 1.1);
  // The best runway's number sits at the end you'd land from (the bottom of the strip before it's turned).
  const shift = strips.find((s) => s.end === best)?.shift ?? 0;
  const h = best.heading * RAD;
  const bx = C + shift * Math.cos(h) - 41 * Math.sin(h);
  const by = C + shift * Math.sin(h) + 41 * Math.cos(h);
  const windText = `${String(Math.round(windMag) || 360).padStart(3, '0')}° magnetic at ${speed}${gust ? ` gusting ${gust}` : ''} knots`;

  return (
    <svg width="128" height="128" viewBox="0 0 120 120" role="img" className="rw-dial"
      aria-label={`Runway picture: runway ${best.runway}${isBest ? ' (best)' : ''}, ${head > 0 ? 'headwind' : head < 0 ? 'tailwind' : 'crosswind only'}, wind from ${windText}`}>
      <circle cx={C} cy={C} r="54" style={{ fill: 'var(--sf2)', stroke: 'var(--bd2)' }} />
      {[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((d) => (
        <path key={d} d={`M60 6v${d % 90 ? 3 : 6}`} transform={`rotate(${d} 60 60)`} style={{ stroke: 'var(--bd2)', strokeWidth: 1.5 }} />
      ))}

      {strips.filter((s) => s.end !== best).map((s) => (
        <g key={s.end.runway} transform={`rotate(${s.end.heading} 60 60)`}>
          <rect x={55.5 + s.shift} y="26" width="9" height="68" rx="2" style={{ fill: 'var(--bd2)' }} />
        </g>
      ))}
      {strips.filter((s) => s.end === best).map((s) => (
        <g key={s.end.runway} transform={`rotate(${s.end.heading} 60 60)`}>
          <rect x={53 + s.shift} y="18" width="14" height="84" rx="2" style={{ fill: 'var(--tx2)' }} />
          <path d={`M${60 + s.shift} 26v10M${60 + s.shift} 46v10M${60 + s.shift} 66v10`} style={{ stroke: 'var(--sf)', strokeWidth: 2 }} />
        </g>
      ))}
      {/* N goes on top of the runways so it always shows. */}
      <text x="60" y="20" textAnchor="middle" style={{ fill: 'var(--tx2)', font: '700 9px Barlow, sans-serif' }}>N</text>
      <circle cx={bx} cy={by} r="9" style={{ fill: isBest ? 'var(--go-s)' : 'var(--ac)' }} />
      <text x={bx} y={by + 3.5} textAnchor="middle" style={{ fill: isBest ? 'var(--go-on)' : 'var(--ac-on)', font: `700 ${best.runway.length > 2 ? 7 : 9}px 'JetBrains Mono', monospace` }}>{best.runway}</text>

      <g transform={`rotate(${windMag} 60 60)`}>
        <path d={`M60 4V${4 + len - 6}`} style={{ stroke: arrow, strokeWidth: 3.5, strokeLinecap: 'round' }} />
        <path d={`M52 ${4 + len - 12}l8 10 8-10z`} style={{ fill: arrow }} />
      </g>
    </svg>
  );
}
