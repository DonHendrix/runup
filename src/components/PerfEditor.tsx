// Entering POH performance tables and correction rules (part of the aircraft editor).
import { useState } from 'react';
import { newId } from '../lib/aircraft';
import {
  cessnaCorrections, checkGrid, parsePastedRows, parseTemps, PERF_KINDS, PERF_LABEL, PERF_UNIT,
  type Correction, type CorrectionKind, type Performance, type PerfGrid, type PerfKind, type PerfTable,
} from '../lib/performance';

const DEFAULT_ALTS = [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000];
const DEFAULT_TEMPS = [0, 10, 20, 30, 40];

const emptyGrid = (weight: number | null, alts = DEFAULT_ALTS, temps = DEFAULT_TEMPS): PerfGrid => ({
  weight, altitudes: [...alts], temps: [...temps], values: alts.map(() => temps.map(() => null)),
});

/** The other half of a ground roll / 50 ft pair. */
const PARTNER: Partial<Record<PerfKind, PerfKind>> = { toRoll: 'to50', to50: 'toRoll', ldgRoll: 'ldg50', ldg50: 'ldgRoll' };

const toNum = (s: string): number | null => {
  const v = Number(s.replace(/,/g, '').replace('−', '-').trim());
  return s.trim() === '' || !Number.isFinite(v) ? null : v;
};

/** A small text box for a grid cell; allows blank while typing. */
function Cell({ value, onChange, label, head }: { value: number | null; onChange: (v: number | null) => void; label: string; head?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (value === null ? '' : String(value));
  return (
    <input
      className={`cell ${head ? 'cell-h' : ''}`}
      aria-label={label}
      inputMode="decimal"
      value={shown}
      onFocus={(e) => e.target.select()}
      onChange={(e) => { setText(e.target.value); onChange(toNum(e.target.value)); }}
      onBlur={() => setText(null)}
    />
  );
}

export function PerfEditor({ value, onChange }: { value: Performance; onChange: (p: Performance) => void }) {
  const [kind, setKind] = useState<PerfKind>('toRoll');
  const [gi, setGi] = useState(0);
  const [paste, setPaste] = useState<{ temps: string; text: string; weight: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; lines: string[] } | null>(null);

  const table: PerfTable = value.tables[kind] ?? { grids: [] };
  const grids = table.grids;
  const g = grids[Math.min(gi, grids.length - 1)] as PerfGrid | undefined;
  const gIndex = Math.min(gi, grids.length - 1);

  const setTables = (patch: Partial<Record<PerfKind, PerfTable>>) => onChange({ ...value, tables: { ...value.tables, ...patch } });
  const setGrids = (k: PerfKind, next: PerfGrid[]) => setTables({ [k]: { grids: next } });
  const setGrid = (patch: Partial<PerfGrid>) => {
    if (!g) return;
    setGrids(kind, grids.map((x, i) => (i === gIndex ? { ...x, ...patch } : x)));
  };

  function switchKind(k: PerfKind) {
    setKind(k);
    setGi(0);
    setPaste(null);
    setMsg(null);
  }

  function openPaste() {
    setPaste({ temps: (g?.temps ?? DEFAULT_TEMPS).join(', '), text: '', weight: g?.weight != null ? String(g.weight) : '' });
    setMsg(null);
  }

  /** Puts a grid into a table at the given weight, replacing one with the same weight. */
  const placeGrid = (list: PerfGrid[], grid: PerfGrid): PerfGrid[] => {
    if (grid.weight === null) return [grid];
    const rest = list.filter((x) => x.weight !== null && x.weight !== grid.weight);
    return [...rest, grid].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
  };

  function applyPaste() {
    if (!paste) return;
    const temps = parseTemps(paste.temps);
    if (temps.length < 1) return setMsg({ ok: false, lines: ['Type the temperatures across the top of the table first, e.g. 0, 10, 20, 30, 40.'] });
    const r = parsePastedRows(paste.text, temps.length);
    if (!r.altitudes.length) {
      return setMsg({ ok: false, lines: [`No rows matched ${temps.length} temperatures. Each row needs the altitude, then ${temps.length} values (or ${temps.length * 2} if ground roll and 50 ft alternate).`, ...r.skipped] });
    }
    const weight = toNum(paste.weight);
    const lines: string[] = [];
    const make = (values: (number | null)[][]): PerfGrid => ({ weight, altitudes: r.altitudes, temps, values });
    const next: Partial<Record<PerfKind, PerfTable>> = {};
    const wLabel = weight === null ? '' : ` at ${weight.toLocaleString('en-US')} lb`;
    if (r.grids.length === 2) {
      const partner = PARTNER[kind];
      if (!partner) return setMsg({ ok: false, lines: ['Two values per temperature only works on the takeoff and landing tabs.'] });
      const rollKind = kind === 'toRoll' || kind === 'to50' ? 'toRoll' : 'ldgRoll';
      const totalKind = rollKind === 'toRoll' ? 'to50' : 'ldg50';
      next[rollKind] = { grids: placeGrid(value.tables[rollKind]?.grids ?? [], make(r.grids[0])) };
      next[totalKind] = { grids: placeGrid(value.tables[totalKind]?.grids ?? [], make(r.grids[1])) };
      lines.push(`Read ${r.altitudes.length} rows with two values per temperature. Filled “${PERF_LABEL[rollKind]}” and “${PERF_LABEL[totalKind]}”${wLabel}. Check both tabs against the POH.`);
    } else {
      next[kind] = { grids: placeGrid(grids, make(r.grids[0])) };
      lines.push(`Read ${r.altitudes.length} rows into “${PERF_LABEL[kind]}”${wLabel}. Check it against the POH.`);
    }
    if (r.skipped.length) lines.push(`Skipped ${r.skipped.length} ${r.skipped.length === 1 ? 'line' : 'lines'} that didn’t fit:`, ...r.skipped);
    setTables(next);
    const placed = next[kind]?.grids ?? grids;
    setGi(Math.max(0, placed.findIndex((x) => x.weight === weight)));
    setPaste(null);
    setMsg({ ok: true, lines });
  }

  const addWeight = () => {
    const base = g ?? emptyGrid(null);
    if (grids.length === 1 && g && g.weight === null) {
      return setMsg({ ok: false, lines: ['Give this grid its weight first (the box below), then add another weight.'] });
    }
    const w = window.prompt('Weight for the new grid (lb)', '');
    const n = w ? toNum(w) : null;
    if (n === null) return;
    const next = placeGrid(grids, emptyGrid(n, base.altitudes, base.temps));
    setGrids(kind, next);
    setGi(next.findIndex((x) => x.weight === n));
  };

  const problems = g ? checkGrid(g) : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div role="tablist" aria-label="Table" className="tabs">
        {PERF_KINDS.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={k === kind} className={`tab ${k === kind ? 'on' : ''}`} onClick={() => switchKind(k)}>
            {PERF_LABEL[k]}
            {value.tables[k]?.grids.length ? <span className="dot" style={{ color: 'var(--go)', width: 8, height: 8 }} aria-label="has data" /> : null}
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" className="btn btn-p btn-sm" onClick={openPaste}>Paste from spreadsheet</button>
        {!g && <button type="button" className="btn btn-s btn-sm" onClick={() => setGrids(kind, [emptyGrid(null)])}>Start an empty grid</button>}
        {g && (
          <>
            <button type="button" className="btn btn-s btn-sm" onClick={() => setGrid({ altitudes: [...g.altitudes, (g.altitudes.at(-1) ?? -1000) + 1000], values: [...g.values, g.temps.map(() => null)] })}>Add row</button>
            <button type="button" className="btn btn-s btn-sm" onClick={() => setGrid({ temps: [...g.temps, (g.temps.at(-1) ?? -10) + 10], values: g.values.map((r) => [...r, null]) })}>Add column</button>
            <button type="button" className="btn btn-s btn-sm" disabled={g.altitudes.length < 2} onClick={() => setGrid({ altitudes: g.altitudes.slice(0, -1), values: g.values.slice(0, -1) })}>Remove last row</button>
            <button type="button" className="btn btn-s btn-sm" disabled={g.temps.length < 2} onClick={() => setGrid({ temps: g.temps.slice(0, -1), values: g.values.map((r) => r.slice(0, -1)) })}>Remove last column</button>
          </>
        )}
      </div>

      {paste && (
        <div className="well" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p className="t-sm">
            Copy the table’s rows from a spreadsheet or PDF and paste them below. Each row is the pressure altitude, then the values left to right.
            On the takeoff and landing tabs you can paste the POH’s alternating “ground roll | 50 ft” columns as they are; both tables get filled.
            Heading lines are skipped.
          </p>
          <div className="grid2">
            <div className="fld">
              <label className="fld-l" htmlFor="pp-t">Temperatures across the top (°C)</label>
              <input id="pp-t" className="inp" style={{ minHeight: 44, fontSize: 16 }} value={paste.temps} onChange={(e) => setPaste({ ...paste, temps: e.target.value })} />
            </div>
            <div className="fld">
              <label className="fld-l" htmlFor="pp-w">Table weight (lb)</label>
              <input id="pp-w" className="inp inp-num" inputMode="decimal" style={{ minHeight: 44, fontSize: 16 }} value={paste.weight} placeholder="blank if one weight" onChange={(e) => setPaste({ ...paste, weight: e.target.value })} />
            </div>
          </div>
          <textarea
            className="inp num"
            aria-label="Pasted table rows"
            style={{ minHeight: 160, padding: 12, fontSize: 14, whiteSpace: 'pre' }}
            placeholder={'S.L.\t1465\t1575\t1690\t1810\t1945\n1000\t1605\t1730\t1860\t1995\t2140\n…'}
            value={paste.text}
            onChange={(e) => setPaste({ ...paste, text: e.target.value })}
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-p btn-sm" onClick={applyPaste} disabled={!paste.text.trim()}>Use these rows</button>
            <button type="button" className="btn btn-s btn-sm" onClick={() => setPaste(null)}>Cancel</button>
          </div>
        </div>
      )}

      {msg && (
        <div className={`card ${msg.ok ? '' : 'error'}`} role="status" style={{ padding: 12, borderLeft: `6px solid var(--${msg.ok ? 'go' : 'ng'})` }}>
          {msg.lines.map((l, i) => <p key={i} className={i ? 't-sm mut' : 't-sm'}>{l}</p>)}
        </div>
      )}

      {g && (
        <>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="fld-l">Weight</span>
            <div className="seg" role="group" aria-label="Table weight">
              {grids.map((x, i) => (
                <button key={i} type="button" className={`seg-i ${i === gIndex ? 'on' : ''}`} aria-pressed={i === gIndex} onClick={() => setGi(i)}>
                  {x.weight === null ? 'One weight' : `${x.weight.toLocaleString('en-US')} lb`}
                </button>
              ))}
              <button type="button" className="seg-i" onClick={addWeight}>+ weight</button>
            </div>
            <label className="t-sm" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              This grid’s weight
              <input
                className="inp inp-num"
                inputMode="decimal"
                style={{ width: 110, minHeight: 40, fontSize: 15 }}
                value={g.weight ?? ''}
                placeholder={grids.length === 1 ? 'any' : ''}
                onChange={(e) => setGrid({ weight: toNum(e.target.value) })}
                onBlur={() => setGrids(kind, [...grids].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0)))}
              />
              lb
            </label>
            <button type="button" className="btn btn-d btn-sm" onClick={() => { setGrids(kind, grids.filter((_, i) => i !== gIndex)); setGi(0); }}>
              {grids.length > 1 ? 'Remove this weight' : 'Clear table'}
            </button>
          </div>

          {g.origin && (
            <p className="t-sm mut" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              {g.origin.fromGraph && <span className="chip c-ca">From graph</span>}
              Imported from the POH PDF, page {g.origin.page}{g.origin.printedPage ? ` (POH ${g.origin.printedPage})` : ''}, verified {g.origin.verifiedAt.slice(0, 10)}.
              {g.origin.fromGraph && ' These numbers were read off a chart, so they are estimates.'}
            </p>
          )}
          <div className="tbl-wrap" style={{ borderRadius: 10, border: '1px solid var(--bd)' }}>
            <table className="grid-tbl num">
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', whiteSpace: 'nowrap' }}>Press. alt ↓ · °C →</th>
                  {g.temps.map((t, j) => (
                    <th key={j}><Cell head label={`Column ${j + 1} temperature`} value={t} onChange={(v) => setGrid({ temps: g.temps.map((x, k) => (k === j ? v ?? 0 : x)) })} /></th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {g.altitudes.map((a, i) => (
                  <tr key={i}>
                    <th><Cell head label={`Row ${i + 1} pressure altitude`} value={a} onChange={(v) => setGrid({ altitudes: g.altitudes.map((x, k) => (k === i ? v ?? 0 : x)) })} /></th>
                    {g.temps.map((t, j) => (
                      <td key={j}>
                        <Cell
                          label={`${PERF_LABEL[kind]} at ${a} ft, ${t} °C`}
                          value={g.values[i]?.[j] ?? null}
                          onChange={(v) => setGrid({ values: g.values.map((r, ri) => (ri === i ? g.temps.map((_, cj) => (cj === j ? v : r[cj] ?? null)) : r)) })}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="t-sm mut">
            {PERF_UNIT[kind] === 'ft' ? 'Feet, from the POH table as printed (usually paved, dry, zero wind).' : 'Feet per minute.'} Runup blends between rows, columns and weights, never past the top of the table.
          </p>
          {problems.length > 0 && <ul className="t-sm c-ca" style={{ listStyle: 'disc', paddingLeft: 20 }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        </>
      )}

      <div className="hr" />
      <Corrections value={value.corrections} onChange={(corrections) => onChange({ ...value, corrections })} />
    </div>
  );
}

const KIND_LABEL: Record<CorrectionKind, string> = {
  headwind: 'Headwind: decrease',
  tailwind: 'Tailwind: increase',
  grass: 'Dry grass: add % of ground roll',
  custom: 'Other (named)',
};

function Corrections({ value, onChange }: { value: Correction[]; onChange: (c: Correction[]) => void }) {
  const set = (id: string, patch: Partial<Correction>) => onChange(value.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const add = (kind: CorrectionKind) => onChange([...value, { id: newId(), kind, appliesTo: 'both', percent: 10, perKt: kind === 'tailwind' ? 2 : 9, maxKt: null, name: '', when: 'ask' }]);
  const n = (v: number | null, f: (x: number | null) => void, label: string, width = 80) => (
    <input className="inp inp-num" aria-label={label} inputMode="decimal" style={{ width, minHeight: 40, fontSize: 15 }} value={v ?? ''} onChange={(e) => f(toNum(e.target.value))} />
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div>
        <h3 className="t-h3" style={{ fontSize: 18 }}>POH corrections</h3>
        <p className="t-sm mut">From the notes under each POH table. Applied in this order: wind, grass, others, then your safety margin.</p>
      </div>
      {value.map((c) => (
        <div key={c.id} className="well corr">
          <select className="inp" aria-label="Correction type" style={{ minHeight: 40, fontSize: 15 }} value={c.kind} onChange={(e) => set(c.id, { kind: e.target.value as CorrectionKind })}>
            {(Object.keys(KIND_LABEL) as CorrectionKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
          {c.kind === 'custom' && (
            <input className="inp" aria-label="Correction name" placeholder="e.g. Wet grass" style={{ minHeight: 40, fontSize: 15, width: 180 }} value={c.name} onChange={(e) => set(c.id, { name: e.target.value })} />
          )}
          <span className="corr-f">
            {c.kind === 'custom' && c.percent >= 0 ? '+' : ''}
            {n(c.percent, (v) => set(c.id, { percent: v ?? 0 }), 'Percent', 70)} %
          </span>
          {(c.kind === 'headwind' || c.kind === 'tailwind') && (
            <span className="corr-f">per {n(c.perKt, (v) => set(c.id, { perKt: v ?? 0 }), 'Knots', 60)} kt</span>
          )}
          {c.kind === 'tailwind' && (
            <span className="corr-f">max {n(c.maxKt, (v) => set(c.id, { maxKt: v }), 'Maximum tailwind', 60)} kt</span>
          )}
          <select className="inp" aria-label="Applies to" style={{ minHeight: 40, fontSize: 15, width: 'auto' }} value={c.appliesTo} onChange={(e) => set(c.id, { appliesTo: e.target.value as Correction['appliesTo'] })}>
            <option value="both">Takeoff and landing</option>
            <option value="takeoff">Takeoff only</option>
            <option value="landing">Landing only</option>
          </select>
          {c.kind === 'custom' && (
            <select className="inp" aria-label="When" style={{ minHeight: 40, fontSize: 15, width: 'auto' }} value={c.when} onChange={(e) => set(c.id, { when: e.target.value as Correction['when'] })}>
              <option value="ask">Checkbox on the briefing</option>
              <option value="always">Always</option>
            </select>
          )}
          <button type="button" className="ib" aria-label="Remove correction" style={{ width: 40, height: 40, marginLeft: 'auto' }} onClick={() => onChange(value.filter((x) => x.id !== c.id))}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-s btn-sm" onClick={() => add('custom')}>Add correction</button>
        {value.length === 0 && (
          <button type="button" className="btn btn-s btn-sm" onClick={() => onChange(cessnaCorrections(newId))}>Start with typical Cessna notes</button>
        )}
      </div>
      {value.length === 0 && <p className="t-sm mut">Typical Cessna notes: headwind −10% per 9 kt, tailwind +10% per 2 kt up to 10 kt, dry grass +15% (takeoff) and +45% (landing) of ground roll. Check them against your POH.</p>}
    </div>
  );
}
