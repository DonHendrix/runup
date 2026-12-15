// The kneeboard printout: two 5.5 × 8.5 in halves on one landscape letter sheet.
// Left: the briefing. Right: alternates, NOTAMs and boxes to write in.
// Printed in color (verdict, headings, NO-GO / CAUTION / ✓, flight categories); still readable on a black-and-white printer.
// Hidden on screen; "Print kneeboard" opens the browser's print window, and the
// print rules in styles.css show only this sheet.
import { createPortal } from 'react-dom';
import type { Kneeboard } from '../lib/kneeboard';

/** Colors the words that matter: NO-GO red, CAUTION amber, ✓ green, and flight categories in their usual colors. */
function Hi({ text }: { text: string }) {
  const parts = text.split(/(NO-GO|CAUTION|✓|\bLIFR\b|\bMVFR\b|\bIFR\b|\bVFR\b)/);
  return <>{parts.map((p, k) => (k % 2 ? <span key={k} className={`kb-hi kb-hi-${p === '✓' ? 'ok' : p.toLowerCase()}`}>{p}</span> : p))}</>;
}

function Rows({ rows }: { rows: [string, string][] }) {
  return (
    <table className="kb-rows">
      <tbody>{rows.map(([k, v]) => <tr key={k}><th>{k}</th><td><Hi text={v} /></td></tr>)}</tbody>
    </table>
  );
}

/** A labelled box with room to write. */
function Box({ label, lines = 1, wide }: { label: string; lines?: number; wide?: boolean }) {
  return <div className={`kb-box${wide ? ' kb-wide' : ''}`} style={{ minHeight: `${0.06 + lines * 0.24}in` }}><span>{label}</span></div>;
}

/** One row per airport, to copy the ATIS / AWOS into. */
function Atis({ ids }: { ids: string[] }) {
  return (
    <div className="kb-sec">
      <h3>ATIS / AWOS</h3>
      <table className="kb-log kb-atis">
        <thead><tr><th /><th>Info</th><th>Time</th><th>Wind</th><th>Vis</th><th>Sky</th><th>T / Td</th><th>Alt</th><th>Rwy</th></tr></thead>
        <tbody>{ids.map((id) => <tr key={id}><td>{id}</td>{Array.from({ length: 8 }, (_, k) => <td key={k} />)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function KneeboardSheet({ kb }: { kb: Kneeboard }) {
  const known = kb.airports.filter((a) => a.freqs.length);
  const unknown = kb.airports.filter((a) => !a.freqs.length).map((a) => a.icao);
  return createPortal(
    <div className="kb-print" aria-hidden="true">
      <div className="kb-sheet">
        <section className="kb-half">
          <header className="kb-head">
            <div>
              <div className="kb-title">{kb.title}</div>
              <div className="kb-sub">{kb.sub}</div>
              <div className="kb-sub">{kb.times}</div>
            </div>
            <div className={`kb-verdict kb-${kb.level.toLowerCase()}`}>{kb.level}</div>
          </header>
          {kb.reasons.length > 0 && <ul className="kb-reasons">{kb.reasons.map((r) => <li key={r}><Hi text={r} /></li>)}</ul>}

          {kb.airports.map((a) => (
            <div key={a.icao} className="kb-sec">
              <h3>{a.role} {a.icao}<span>{a.name}{a.field ? ` · ${a.field}` : ''}</span></h3>
              <div className="kb-raw">{a.raw}</div>
              <div className="kb-strong"><Hi text={a.metar} /></div>
              {a.forecast.map((f, i) => <div key={i} className={i ? 'kb-small' : ''}><Hi text={f} /></div>)}
              <div><Hi text={a.wind} /></div>
              {a.perf && <div><Hi text={a.perf} /></div>}
            </div>
          ))}

          {kb.route.length > 0 && <div className="kb-sec"><h3>Route &amp; fuel</h3><Rows rows={kb.route} /></div>}
          {kb.wb.length > 0 && <div className="kb-sec"><h3>Weight &amp; balance</h3><Rows rows={kb.wb} /></div>}
          <footer className="kb-foot">{kb.footer}</footer>
        </section>

        <section className="kb-half">
          {kb.navlog && (
            <div className="kb-sec">
              <h3>Nav log<span>at {kb.navlog.altitude} · course and heading magnetic</span></h3>
              <table className="kb-log">
                <thead><tr><th>Leg</th><th>Crs</th><th>NM</th><th>Hdg</th><th>GS</th><th>ETE</th><th>Gal</th><th>ATA</th></tr></thead>
                <tbody>
                  {kb.navlog.rows.map((r, k) => <tr key={k}>{r.map((c, j) => <td key={j}>{c}</td>)}<td className="kb-write" /></tr>)}
                </tbody>
              </table>
              {kb.navlog.more > 0 && <div className="kb-small">+{kb.navlog.more} more leg{kb.navlog.more === 1 ? '' : 's'}, see the app.</div>}
            </div>
          )}
          {kb.alternates.length > 0 && (
            <div className="kb-sec"><h3>Alternates</h3>{kb.alternates.map((a) => <div key={a}><Hi text={a} /></div>)}</div>
          )}
          <div className="kb-sec"><h3>NOTAMs</h3>{kb.notams.map((n, i) => <div key={i} className="kb-small">{n}</div>)}</div>

          <Atis ids={kb.airports.map((a) => a.icao)} />

          <div className="kb-sec">
            <h3>Frequencies{known.length > 0 && <span>from Runup's list · check the Chart Supplement</span>}</h3>
            {known.map((a) => (
              <div key={a.icao} className="kb-freq"><b>{a.icao}</b>{a.freqs.map(([k, f]) => <span key={k}>{k} <b>{f}</b></span>)}</div>
            ))}
            {unknown.length > 0 ? (
              <div className="kb-grid">
                <Box label={`ATIS ${unknown.join(' / ')}`} /><Box label="Clearance" /><Box label="Ground" /><Box label="Tower" />
                <Box label="Departure" /><Box label="Center / FF" /><Box label="Approach" /><Box label="CTAF / Unicom" />
              </div>
            ) : (
              <div className="kb-grid"><Box label="Center / FF" /><Box label="FSS" /><Box label="Other" /><Box label="Other" /></div>
            )}
          </div>
          <div className="kb-sec">
            <h3>Clearance</h3>
            <div className="kb-grid">
              <Box label="C  Clearance limit" wide /><Box label="R  Route" wide lines={2} />
              <Box label="A  Altitude" /><Box label="F  Frequency" /><Box label="T  Squawk" /><Box label="Expect" />
            </div>
          </div>
          <div className="kb-sec">
            <h3>Times &amp; fuel</h3>
            <div className="kb-grid">
              <Box label="Off" /><Box label="On" /><Box label="Hobbs out" /><Box label="Hobbs in" />
              <Box label="Fuel start" /><Box label="Fuel end" /><Box label="Tach out" /><Box label="Tach in" />
            </div>
          </div>
          <Box label="Notes" wide />
        </section>
      </div>
    </div>,
    document.body,
  );
}
