// "Weather for your trip": the forecast at your departure and arrival times,
// and a warning when the destination gets worse before you land.
import { zTime } from '../lib/decode';
import type { TripRow } from '../lib/tafWindow';
import { CategoryChip } from './CategoryChip';

export function TripWeatherCard({ rows, departSec, arriveSec, estimated }: { rows: TripRow[]; departSec: number; arriveSec: number; estimated: boolean }) {
  return (
    <section className="card" aria-labelledby="trip-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h2 id="trip-h" className="t-h3">Weather for your trip</h2>
        <span className="t-sm mut num">Depart {zTime(departSec)} · Arrive about {zTime(arriveSec)}</span>
      </div>
      {estimated && <p className="t-sm mut">Arrival time is the straight-line distance at 100 kt. Pick an aircraft with climb and cruise tables for the fuel plan’s time.</p>}
      {rows.map((r) => (
        <div key={`${r.icao}-${r.label}`} className="taf-p" style={{ flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="num" style={{ fontWeight: 700, fontSize: 17 }}>{r.icao}</span>
            <span className="t-sm mut">at {r.label} {zTime(r.at)}</span>
            {r.category ? <CategoryChip category={r.category} /> : <span className="t-sm mut">Unknown</span>}
          </div>
          {r.trend && <span className="c-ca" style={{ fontWeight: 700 }}>▼ {r.trend}</span>}
          {r.lines.map((l, i) => (
            <span key={i} className={`t-sm ${l.temporary ? 'mut' : ''}`} style={l.temporary ? { paddingLeft: 12, borderLeft: '3px dashed var(--bd2)' } : undefined}>
              <span className="num">{l.category}</span> · {l.text}
            </span>
          ))}
          {r.notes.map((n, i) => <span key={`n${i}`} className="t-sm mut">{n}</span>)}
        </div>
      ))}
      <p className="t-sm mut">
        {rows.some((r) => r.label === 'arrival') ? 'Arrival is checked from 1 hour before to 1 hour after. ' : ''}
        Main forecast failing your minimums at your time is NO-GO; a TEMPO or PROB failing is CAUTION.
      </p>
    </section>
  );
}
