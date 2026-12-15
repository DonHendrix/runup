// Entering the POH "time, fuel and distance to climb" and cruise performance tables
// (part of the aircraft editor). The briefing's Route & fuel card uses them.
import { useState } from 'react';
import {
  cruiseHasMp, cruiseMps, cruiseRpms, parseClimbRows, parseCruiseRows,
  type ClimbTfd, type ClimbTfdRow, type ClimbTfdTable, type CruiseCell, type CruiseRow, type CruiseTable, type GridOrigin, type Performance,
} from '../lib/performance';

type Tab = 'climbTfd' | 'cruise';

const toNum = (s: string): number | null => {
  const v = Number(s.replace(/,/g, '').replace('−', '-').trim());
  return s.trim() === '' || !Number.isFinite(v) ? null : v;
};

function Cell({ value, onChange, label, head }: { value: number | null; onChange: (v: number | null) => void; label: string; head?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      className={`cell ${head ? 'cell-h' : ''}`}
      aria-label={label}
      inputMode="decimal"
      value={text ?? (value === null ? '' : String(value))}
      onFocus={(e) => e.target.select()}
      onChange={(e) => { setText(e.target.value); onChange(toNum(e.target.value)); }}
      onBlur={() => setText(null)}
    />
  );
}

const blankClimb = (): ClimbTfd => ({ tables: [], startTaxiGal: null, hotPctPer10C: null });
const blankCruise = (): CruiseTable => ({ weight: null, isaDevs: [-20, 0, 20], rows: [] });

function Origin({ o }: { o?: GridOrigin }) {
  if (!o) return null;
  return (
    <p className="t-sm mut" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      {o.fromGraph && <span className="chip c-ca">From graph</span>}
      Imported from the POH PDF, page {o.page}{o.printedPage ? ` (POH ${o.printedPage})` : ''}, verified {o.verifiedAt.slice(0, 10)}.
    </p>
  );
}

export function ClimbCruiseEditor({ value, onChange }: { value: Performance; onChange: (p: Performance) => void }) {
  const [tab, setTab] = useState<Tab>('climbTfd');
  const [paste, setPaste] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const [ti, setTi] = useState(0);

  const climb = value.climbTfd ?? blankClimb();
  const cruise = value.cruise ?? blankCruise();
  const setClimb = (c: ClimbTfd) => onChange({ ...value, climbTfd: c });
  const setCruise = (c: CruiseTable) => onChange({ ...value, cruise: c });
  const tIndex = Math.min(ti, climb.tables.length - 1);
  const t = climb.tables[tIndex] as ClimbTfdTable | undefined;
  const setTable = (patch: Partial<ClimbTfdTable>) => setClimb({ ...climb, tables: climb.tables.map((x, i) => (i === tIndex ? { ...x, ...patch } : x)) });
  const rpms = cruiseRpms(value.cruise);
  const [mpCol, setMpCol] = useState(() => cruiseHasMp(value.cruise));
  const hasMp = mpCol || cruiseHasMp(value.cruise);
  const mps = cruiseMps(value.cruise, value.cruiseRpm);

  function switchTab(next: Tab) {
    setTab(next);
    setPaste(null);
    setMsg(null);
  }

  function applyPaste() {
    if (paste === null) return;
    if (tab === 'climbTfd') {
      const r = parseClimbRows(paste);
      if (!r.rows.length) return setMsg({ ok: false, lines: ['No rows matched. Each row needs the pressure altitude first and time, fuel and distance last.', ...r.skipped] });
      if (t) setTable({ rows: r.rows });
      else setClimb({ ...climb, tables: [{ weight: null, rows: r.rows }] });
      setMsg({ ok: true, lines: [`Read ${r.rows.length} rows. Check them against the POH.`, ...(r.skipped.length ? [`Skipped ${r.skipped.length} lines that didn’t fit:`, ...r.skipped] : [])] });
    } else {
      const r = parseCruiseRows(paste, cruise.isaDevs.length, hasMp);
      if (!r.rows.length) return setMsg({ ok: false, lines: [`No rows matched. Each row needs altitude, RPM, then % power, KTAS and GPH for each of the ${cruise.isaDevs.length} temperature columns. A row can start with the RPM to use the altitude above it.`, ...r.skipped] });
      const next = { ...cruise, rows: r.rows };
      const list = cruiseRpms(next);
      const rpm = value.cruiseRpm && list.includes(value.cruiseRpm) ? value.cruiseRpm : null;
      onChange({ ...value, cruise: next, cruiseRpm: rpm, cruiseMp: value.cruiseMp && cruiseMps(next, rpm).includes(value.cruiseMp) ? value.cruiseMp : null });
      setMsg({ ok: true, lines: [`Read ${r.rows.length} rows. Check them against the POH, then pick your usual cruise RPM.`, ...(r.skipped.length ? [`Skipped ${r.skipped.length} lines that didn’t fit:`, ...r.skipped] : [])] });
    }
    setPaste(null);
  }

  const climbRow = (i: number, patch: Partial<ClimbTfdRow>) => t && setTable({ rows: t.rows.map((r, k) => (k === i ? { ...r, ...patch } : r)) });
  const cruiseRow = (i: number, patch: Partial<CruiseRow>) => setCruise({ ...cruise, rows: cruise.rows.map((r, k) => (k === i ? { ...r, ...patch } : r)) });
  const cruiseCell = (i: number, j: number, k: keyof CruiseCell, v: number | null) =>
    cruiseRow(i, { cells: cruise.isaDevs.map((_, c) => (c === j ? { ...(cruise.rows[i].cells[c] ?? { pct: null, ktas: null, gph: null }), [k]: v } : cruise.rows[i].cells[c] ?? { pct: null, ktas: null, gph: null })) });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <h3 className="t-h3" style={{ fontSize: 18 }}>Climb &amp; cruise (fuel planning)</h3>
        <p className="t-sm mut">From POH Section 5. The briefing’s Route &amp; fuel card uses these for climb fuel, cruise speed and fuel flow.</p>
      </div>
      <div role="tablist" aria-label="Fuel planning table" className="tabs">
        {([['climbTfd', 'Time, fuel & distance to climb', climb.tables.some((x) => x.rows.length)], ['cruise', 'Cruise performance', cruise.rows.length > 0]] as const).map(([k, label, has]) => (
          <button key={k} type="button" role="tab" aria-selected={k === tab} className={`tab ${k === tab ? 'on' : ''}`} onClick={() => switchTab(k)}>
            {label}
            {has ? <span className="dot" style={{ color: 'var(--go)', width: 8, height: 8 }} aria-label="has data" /> : null}
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" className="btn btn-p btn-sm" onClick={() => { setPaste(''); setMsg(null); }}>Paste from spreadsheet</button>
        {tab === 'climbTfd' && (
          <>
            {!t && <button type="button" className="btn btn-s btn-sm" onClick={() => setClimb({ ...climb, tables: [{ weight: null, rows: [{ altitude: 0, timeMin: 0, fuelGal: 0, distNm: 0 }] }] })}>Start an empty table</button>}
            {t && <button type="button" className="btn btn-s btn-sm" onClick={() => setTable({ rows: [...t.rows, { altitude: (t.rows.at(-1)?.altitude ?? -1000) + 1000, timeMin: null, fuelGal: null, distNm: null }] })}>Add row</button>}
            {t && <button type="button" className="btn btn-s btn-sm" disabled={t.rows.length < 2} onClick={() => setTable({ rows: t.rows.slice(0, -1) })}>Remove last row</button>}
          </>
        )}
        {tab === 'cruise' && (
          <>
            <button type="button" className="btn btn-s btn-sm" onClick={() => {
              const last = cruise.rows.at(-1);
              setCruise({ ...cruise, rows: [...cruise.rows, { altitude: last?.altitude ?? 2000, rpm: last ? last.rpm - 100 : 2500, cells: cruise.isaDevs.map(() => ({ pct: null, ktas: null, gph: null })) }] });
            }}>Add row</button>
            <button type="button" className="btn btn-s btn-sm" disabled={!cruise.rows.length} onClick={() => setCruise({ ...cruise, rows: cruise.rows.slice(0, -1) })}>Remove last row</button>
          </>
        )}
      </div>

      {paste !== null && (
        <div className="well" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p className="t-sm">
            {tab === 'climbTfd'
              ? 'Paste the rows: pressure altitude first, and time (min), fuel (gal) and distance (NM) from sea level as the last three numbers. Columns in between (temperature, climb speed, rate) are skipped.'
              : `Paste the rows: altitude, RPM${hasMp ? ', manifold pressure' : ''}, then % power, KTAS and GPH for each temperature column (${cruise.isaDevs.map((d) => (d === 0 ? 'standard' : `${d > 0 ? '+' : ''}${d} °C`)).join(', ')}). A row can leave out the altitude${hasMp ? ' (and RPM)' : ''} to use the one above it, as the POH prints it, and a heading like “PRESSURE ALTITUDE 4000 FEET” sets the altitude for the rows under it. Dashes count as blank.`}
            {' '}Heading lines are skipped.
          </p>
          <textarea className="inp num" aria-label="Pasted table rows" style={{ minHeight: 160, padding: 12, fontSize: 14, whiteSpace: 'pre' }}
            placeholder={tab === 'climbTfd' ? 'S.L.\t15\t74\t730\t0\t0.0\t0\n1000\t13\t73\t695\t1\t0.4\t2\n…' : '2000\t2550\t83\t117\t11.1\t77\t118\t10.5\t72\t117\t9.9\n\t2500\t78\t115\t10.6\t73\t115\t10.0\t68\t115\t9.4\n…'}
            value={paste} onChange={(e) => setPaste(e.target.value)} />
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-p btn-sm" onClick={applyPaste} disabled={!paste.trim()}>Use these rows</button>
            <button type="button" className="btn btn-s btn-sm" onClick={() => setPaste(null)}>Cancel</button>
          </div>
        </div>
      )}

      {msg && (
        <div className={`card ${msg.ok ? '' : 'error'}`} role="status" style={{ padding: 12, borderLeft: `6px solid var(--${msg.ok ? 'go' : 'ng'})` }}>
          {msg.lines.map((l, i) => <p key={i} className={i ? 't-sm mut' : 't-sm'}>{l}</p>)}
        </div>
      )}

      {tab === 'climbTfd' && (
        <>
          {climb.tables.length > 0 && (
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              {climb.tables.length > 1 && (
                <div className="seg" role="group" aria-label="Table weight">
                  {climb.tables.map((x, i) => (
                    <button key={i} type="button" className={`seg-i ${i === tIndex ? 'on' : ''}`} aria-pressed={i === tIndex} onClick={() => setTi(i)}>
                      {x.weight === null ? 'One weight' : `${x.weight.toLocaleString('en-US')} lb`}
                    </button>
                  ))}
                </div>
              )}
              {t && (
                <label className="t-sm" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  Table weight
                  <input className="inp inp-num" inputMode="decimal" style={{ width: 110, minHeight: 40, fontSize: 15 }} value={t.weight ?? ''} placeholder="any"
                    onChange={(e) => setTable({ weight: toNum(e.target.value) })} /> lb
                </label>
              )}
              <button type="button" className="btn btn-s btn-sm" onClick={() => {
                const w = window.prompt('Weight for the new table (lb)', '');
                const n = w ? toNum(w) : null;
                if (n === null) return;
                setClimb({ ...climb, tables: [...climb.tables, { weight: n, rows: (t?.rows ?? []).map((r) => ({ ...r, timeMin: null, fuelGal: null, distNm: null })) }] });
                setTi(climb.tables.length);
              }}>+ weight</button>
              {t && <button type="button" className="btn btn-d btn-sm" onClick={() => { setClimb({ ...climb, tables: climb.tables.filter((_, i) => i !== tIndex) }); setTi(0); }}>{climb.tables.length > 1 ? 'Remove this weight' : 'Clear table'}</button>}
            </div>
          )}
          <Origin o={t?.origin} />
          {t && (
            <div className="tbl-wrap" style={{ borderRadius: 10, border: '1px solid var(--bd)' }}>
              <table className="grid-tbl num">
                <thead><tr><th>Press. alt (ft)</th><th>Time (min)</th><th>Fuel (gal)</th><th>Distance (NM)</th></tr></thead>
                <tbody>
                  {t.rows.map((r, i) => (
                    <tr key={i}>
                      <th><Cell head label={`Row ${i + 1} pressure altitude`} value={r.altitude} onChange={(v) => climbRow(i, { altitude: v ?? 0 })} /></th>
                      <td><Cell label={`Time to ${r.altitude} ft`} value={r.timeMin} onChange={(v) => climbRow(i, { timeMin: v })} /></td>
                      <td><Cell label={`Fuel to ${r.altitude} ft`} value={r.fuelGal} onChange={(v) => climbRow(i, { fuelGal: v })} /></td>
                      <td><Cell label={`Distance to ${r.altitude} ft`} value={r.distNm} onChange={(v) => climbRow(i, { distNm: v })} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="grid2">
            <div className="fld">
              <label className="fld-l" htmlFor="cl-taxi">POH start, taxi &amp; takeoff fuel (gal)</label>
              <input id="cl-taxi" className="inp inp-num" inputMode="decimal" style={{ minHeight: 44, fontSize: 16 }} placeholder="e.g. 1.4" value={climb.startTaxiGal ?? ''} onChange={(e) => setClimb({ ...climb, startTaxiGal: toNum(e.target.value) })} />
            </div>
            <div className="fld">
              <label className="fld-l" htmlFor="cl-hot">Increase per 10 °C above standard (%)</label>
              <input id="cl-hot" className="inp inp-num" inputMode="decimal" style={{ minHeight: 44, fontSize: 16 }} placeholder="e.g. 10" value={climb.hotPctPer10C ?? ''} onChange={(e) => setClimb({ ...climb, hotPctPer10C: toNum(e.target.value) })} />
            </div>
          </div>
          <p className="t-sm mut">
            Totals from sea level, as the POH prints them. The briefing subtracts the departure field’s row, as the POH’s note says. The taxi fuel used is the larger of this and your loading’s taxi fuel.
          </p>
        </>
      )}

      {tab === 'cruise' && (
        <>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <div className="fld" style={{ maxWidth: 220 }}>
              <label className="fld-l" htmlFor="cr-rpm">Your usual cruise RPM</label>
              <select id="cr-rpm" className="inp" disabled={!rpms.length} value={value.cruiseRpm ?? ''} onChange={(e) => { const rpm = toNum(e.target.value); onChange({ ...value, cruiseRpm: rpm, cruiseMp: value.cruiseMp && cruiseMps(value.cruise, rpm).includes(value.cruiseMp) ? value.cruiseMp : null }); }} style={{ minHeight: 44, fontSize: 16 }}>
                <option value="">{rpms.length ? 'Pick one' : 'Enter the table first'}</option>
                {rpms.map((r) => <option key={r} value={r}>{r} RPM</option>)}
              </select>
            </div>
            {hasMp && (
              <div className="fld" style={{ maxWidth: 220 }}>
                <label className="fld-l" htmlFor="cr-mp">Your usual manifold pressure</label>
                <select id="cr-mp" className="inp" disabled={!mps.length} value={value.cruiseMp ?? ''} onChange={(e) => onChange({ ...value, cruiseMp: toNum(e.target.value) })} style={{ minHeight: 44, fontSize: 16 }}>
                  <option value="">{mps.length ? 'Pick one' : 'Pick the RPM first'}</option>
                  {mps.map((m) => <option key={m} value={m}>{m} in. Hg</option>)}
                </select>
              </div>
            )}
            <label className="t-sm" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="checkbox" className="chk" checked={hasMp} disabled={cruiseHasMp(value.cruise)} onChange={(e) => setMpCol(e.target.checked)} />
              Constant-speed propeller (MP column)
            </label>
            <label className="t-sm" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              Table weight
              <input className="inp inp-num" inputMode="decimal" style={{ width: 110, minHeight: 40, fontSize: 15 }} value={cruise.weight ?? ''} placeholder="any" onChange={(e) => setCruise({ ...cruise, weight: toNum(e.target.value) })} /> lb
            </label>
            {cruise.rows.length > 0 && <button type="button" className="btn btn-d btn-sm" onClick={() => onChange({ ...value, cruise: blankCruise(), cruiseRpm: null })}>Clear table</button>}
          </div>
          <Origin o={cruise.origin} />
          {cruise.rows.length > 0 && (
            <div className="tbl-wrap" style={{ borderRadius: 10, border: '1px solid var(--bd)' }}>
              <table className="grid-tbl num">
                <thead>
                  <tr>
                    <th rowSpan={2}>Press. alt</th><th rowSpan={2}>RPM</th>{hasMp && <th rowSpan={2}>MP</th>}
                    {cruise.isaDevs.map((d, j) => (
                      <th key={j} colSpan={3}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 4, justifyContent: 'center' }}>
                          <Cell head label={`Column ${j + 1}: °C from standard`} value={d} onChange={(v) => setCruise({ ...cruise, isaDevs: cruise.isaDevs.map((x, k) => (k === j ? v ?? 0 : x)) })} />
                          °C
                        </span>
                      </th>
                    ))}
                  </tr>
                  <tr>{cruise.isaDevs.map((_, j) => ['% BHP', 'KTAS', 'GPH'].map((h) => <th key={`${j}${h}`}>{h}</th>))}</tr>
                </thead>
                <tbody>
                  {cruise.rows.map((r, i) => (
                    <tr key={i} style={value.cruiseRpm === r.rpm && (!hasMp || value.cruiseMp === r.mp) ? { boxShadow: 'inset 4px 0 0 var(--ac)' } : undefined}>
                      <th><Cell head label={`Row ${i + 1} pressure altitude`} value={r.altitude} onChange={(v) => cruiseRow(i, { altitude: v ?? 0 })} /></th>
                      <th><Cell head label={`Row ${i + 1} RPM`} value={r.rpm} onChange={(v) => cruiseRow(i, { rpm: v ?? 0 })} /></th>
                      {hasMp && <th><Cell head label={`Row ${i + 1} manifold pressure`} value={r.mp ?? null} onChange={(v) => cruiseRow(i, { mp: v })} /></th>}
                      {cruise.isaDevs.map((d, j) => (['pct', 'ktas', 'gph'] as const).map((k) => (
                        <td key={`${j}${k}`}>
                          <Cell label={`${k === 'pct' ? '% power' : k.toUpperCase()} at ${r.altitude} ft, ${r.rpm} RPM, ${d} °C from standard`} value={r.cells[j]?.[k] ?? null} onChange={(v) => cruiseCell(i, j, k, v)} />
                        </td>
                      )))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="t-sm mut">
            Column headings are °C from standard temperature (−20, 0, +20 in most Cessna POHs). The briefing reads your usual RPM at each altitude, blending between altitudes and temperature columns. An altitude where the table has no figure for that RPM is left out.{hasMp ? ' Where the table doesn’t list your manifold pressure at an altitude (the engine can’t make it), the highest one it lists is used: full throttle.' : ''} Blank cells are fine where the POH prints dashes.
          </p>
        </>
      )}
    </div>
  );
}
