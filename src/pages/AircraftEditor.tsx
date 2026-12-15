// Create or edit one aircraft profile.
import { useState, type ReactNode } from 'react';
import { EnvelopeChart } from '../components/EnvelopeChart';
import { ClimbCruiseEditor } from '../components/ClimbCruiseEditor';
import { PerfEditor } from '../components/PerfEditor';
import { PohImport } from '../components/PohImport';
import {
  FUEL_LABEL, newId, validateProfile,
  type AircraftProfile, type EnvelopePoint, type FuelType,
} from '../lib/aircraft';
import { saveAircraft } from '../lib/aircraftStore';

type EmptyMode = 'arm' | 'moment' | 'moment1000';

interface Props {
  initial: AircraftProfile;
  isNew: boolean;
  onDone: () => void;
}

/** A number box that allows an empty value (null) while typing. */
function Num({ id, value, onChange, step = 'any', width, label, placeholder }: { id?: string; value: number | null; onChange: (v: number | null) => void; step?: string; width?: number; label?: string; placeholder?: string }) {
  return (
    <input
      id={id}
      aria-label={label}
      placeholder={placeholder}
      className="inp inp-num"
      type="number"
      inputMode="decimal"
      step={step}
      value={value ?? ''}
      style={{ width, minHeight: 44, fontSize: 16 }}
      onChange={(e) => onChange(Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : null)}
    />
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div>
        <h2 className="t-h3">{title}</h2>
        {hint && <p className="t-sm mut">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

const RemoveBtn = ({ onClick, label }: { onClick: () => void; label: string }) => (
  <button type="button" className="ib" aria-label={label} onClick={onClick} style={{ width: 40, height: 40 }}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
  </button>
);

function EnvelopeRows({ points, onChange, name }: { points: EnvelopePoint[]; onChange: (p: EnvelopePoint[]) => void; name: string }) {
  const set = (i: number, patch: Partial<EnvelopePoint>) => onChange(points.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="erow lbl"><span>#</span><span>Weight (lb)</span><span>CG (in)</span><span /></div>
      {points.map((p, i) => (
        <div className="erow" key={i}>
          <span className="num mut">{i + 1}</span>
          <Num label={`${name} point ${i + 1} weight`} value={p.weight} onChange={(v) => set(i, { weight: v ?? 0 })} />
          <Num label={`${name} point ${i + 1} CG`} value={p.cg} onChange={(v) => set(i, { cg: v ?? 0 })} />
          <RemoveBtn label={`Remove ${name} point ${i + 1}`} onClick={() => onChange(points.filter((_, j) => j !== i))} />
        </div>
      ))}
      <div>
        <button type="button" className="btn btn-s btn-sm" onClick={() => onChange([...points, { weight: 0, cg: 0 }])}>Add point</button>
      </div>
    </div>
  );
}

export function AircraftEditor({ initial, isNew, onDone }: Props) {
  const [p, setP] = useState<AircraftProfile>(initial);
  const [emptyMode, setEmptyMode] = useState<EmptyMode>('moment');
  const [emptyValue, setEmptyValue] = useState<number | null>(initial.emptyMoment ? +initial.emptyMoment.toFixed(2) : null);
  const [errors, setErrors] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState<string | null>(null);

  const update = (patch: Partial<AircraftProfile>) => setP((old) => ({ ...old, ...patch }));

  // The empty moment follows whichever form you typed it in.
  const momentFrom = (mode: EmptyMode, value: number | null, weight: number) =>
    value === null ? 0 : mode === 'arm' ? value * weight : mode === 'moment' ? value : value * 1000;
  const setEmpty = (mode: EmptyMode, value: number | null, weight = p.emptyWeight) => {
    setEmptyMode(mode);
    setEmptyValue(value);
    update({ emptyWeight: weight, emptyMoment: momentFrom(mode, value, weight) });
  };
  const switchMode = (mode: EmptyMode) => {
    const m = p.emptyMoment;
    const value = !m ? null : mode === 'arm' ? +(m / p.emptyWeight).toFixed(3) : mode === 'moment' ? +m.toFixed(2) : +(m / 1000).toFixed(3);
    setEmpty(mode, value);
  };

  async function save() {
    const errs = validateProfile(p);
    setErrors(errs);
    if (errs.length) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    try {
      await saveAircraft({ ...p, tailNumber: p.tailNumber.trim().toUpperCase() });
      onDone();
    } catch (e) {
      setErrors([e instanceof Error ? e.message : String(e)]);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  const today = new Date().toISOString().slice(0, 10);

  const arm = p.emptyWeight ? p.emptyMoment / p.emptyWeight : 0;
  const hasUtility = p.envelopeUtility !== null;
  const ul = p.utilityLimits ?? { maxRampWeight: null, maxTakeoffWeight: 0, maxLandingWeight: null, emptyStationIds: [] };

  return (
    <div className="content narrow-wide">
      <div className="page-head">
        <div>
          <h1 className="t-h1">{isNew ? 'Add aircraft' : `Edit ${p.tailNumber}`}</h1>
          <p className="t-sm mut">Take every number from this aircraft’s POH and current W&B record. Units: lb, inches, gallons.</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn btn-s" onClick={onDone}>Cancel</button>
          <button type="button" className="btn btn-p" onClick={save}>Save aircraft</button>
        </div>
      </div>

      {errors.length > 0 && (
        <div className="card error" role="alert">
          <p style={{ fontWeight: 700 }}>Fix these before saving:</p>
          <ul className="t-sm" style={{ listStyle: 'disc', paddingLeft: 20 }}>{errors.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      )}

      <Section title="W&B record" hint="When someone last checked the empty weight, CG envelope and stations against this aircraft’s current W&B record.">
        <p style={{ margin: 0 }}>
          {p.wbVerified
            ? <>W&amp;B data last verified on <b>{p.wbVerified.on}</b></>
            : 'Not marked verified yet.'}
        </p>
        <div>
          <button type="button" className="btn btn-s btn-sm" disabled={p.wbVerified?.on === today}
            onClick={() => update({ wbVerified: { on: today, by: '' } })}>
            Mark W&amp;B verified today
          </button>
        </div>
      </Section>

      <Section title="Basics">
        <div className="grid2">
          <div className="fld"><label className="fld-l" htmlFor="tail">Tail number</label><input id="tail" className="inp inp-icao" style={{ fontSize: 22 }} value={p.tailNumber} onChange={(e) => update({ tailNumber: e.target.value.toUpperCase() })} placeholder="N12345" /></div>
          <div className="fld"><label className="fld-l" htmlFor="mm">Make / model</label><input id="mm" className="inp" value={p.makeModel} onChange={(e) => update({ makeModel: e.target.value })} placeholder="Cessna 172S" /></div>
        </div>
        <div className="fld"><label className="fld-l" htmlFor="notes">Notes</label><textarea id="notes" className="inp" style={{ minHeight: 80, padding: 12, fontSize: 16 }} value={p.notes} onChange={(e) => update({ notes: e.target.value })} /></div>
      </Section>

      <Section title="Basic empty weight" hint="From this aircraft’s weight & balance record (not the POH sample).">
        <div className="grid2">
          <div className="fld"><label className="fld-l" htmlFor="ew">Empty weight (lb)</label><Num id="ew" value={p.emptyWeight || null} onChange={(v) => setEmpty(emptyMode, emptyValue, v ?? 0)} /></div>
          <div className="fld">
            <span className="fld-l">The record gives</span>
            <div className="seg" role="group" aria-label="Empty weight figure">
              {(['arm', 'moment', 'moment1000'] as EmptyMode[]).map((m) => (
                <button key={m} type="button" className={`seg-i ${emptyMode === m ? 'on' : ''}`} aria-pressed={emptyMode === m} onClick={() => switchMode(m)}>
                  {m === 'arm' ? 'Arm' : m === 'moment' ? 'Moment' : 'Moment/1000'}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="grid2">
          <div className="fld">
            <label className="fld-l" htmlFor="ev">{emptyMode === 'arm' ? 'Arm (in)' : emptyMode === 'moment' ? 'Moment (lb-in)' : 'Moment ÷ 1000'}</label>
            <Num id="ev" value={emptyValue} onChange={(v) => setEmpty(emptyMode, v)} />
          </div>
          <div className="fld"><span className="fld-l">Works out to</span><span className="num" style={{ lineHeight: '44px' }}>arm {arm.toFixed(2)} in · moment {Math.round(p.emptyMoment).toLocaleString('en-US')}</span></div>
        </div>
      </Section>

      <Section title="Loading stations" hint="Seats and baggage areas. Max weight is optional.">
        <div className="srow lbl"><span>Name</span><span>Arm (in)</span><span>Max (lb)</span><span /></div>
        {p.stations.map((s, i) => (
          <div className="srow" key={s.id}>
            <input className="inp" aria-label={`Station ${i + 1} name`} placeholder="Station name" style={{ minHeight: 44, fontSize: 16 }} value={s.name} onChange={(e) => update({ stations: p.stations.map((x) => (x.id === s.id ? { ...x, name: e.target.value } : x)) })} />
            <Num placeholder="Arm in" label={`${s.name} arm`} value={s.arm} onChange={(v) => update({ stations: p.stations.map((x) => (x.id === s.id ? { ...x, arm: v ?? 0 } : x)) })} />
            <Num placeholder="Max lb" label={`${s.name} max weight`} value={s.maxWeight} onChange={(v) => update({ stations: p.stations.map((x) => (x.id === s.id ? { ...x, maxWeight: v } : x)) })} />
            <RemoveBtn label={`Remove ${s.name}`} onClick={() => update({ stations: p.stations.filter((x) => x.id !== s.id), combinedLimits: p.combinedLimits.map((c) => ({ ...c, stationIds: c.stationIds.filter((id) => id !== s.id) })) })} />
          </div>
        ))}
        <div><button type="button" className="btn btn-s btn-sm" onClick={() => update({ stations: [...p.stations, { id: newId(), name: '', arm: 0, maxWeight: null }] })}>Add station</button></div>

        <h3 className="lbl" style={{ paddingTop: 8 }}>Combined limits (optional)</h3>
        <p className="t-sm mut">For limits across stations, like “Baggage A + B max 120 lb”.</p>
        {p.combinedLimits.map((c) => (
          <div key={c.id} className="well" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="crow">
              <input className="inp" aria-label="Combined limit name" style={{ minHeight: 44, fontSize: 16 }} value={c.name} onChange={(e) => update({ combinedLimits: p.combinedLimits.map((x) => (x.id === c.id ? { ...x, name: e.target.value } : x)) })} />
              <Num label={`${c.name} max weight`} value={c.maxWeight} onChange={(v) => update({ combinedLimits: p.combinedLimits.map((x) => (x.id === c.id ? { ...x, maxWeight: v ?? 0 } : x)) })} />
              <RemoveBtn label={`Remove ${c.name}`} onClick={() => update({ combinedLimits: p.combinedLimits.filter((x) => x.id !== c.id) })} />
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              {p.stations.map((s) => (
                <label key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }} className="t-sm">
                  <input type="checkbox" className="chk" checked={c.stationIds.includes(s.id)}
                    onChange={(e) => update({ combinedLimits: p.combinedLimits.map((x) => (x.id === c.id ? { ...x, stationIds: e.target.checked ? [...x.stationIds, s.id] : x.stationIds.filter((id) => id !== s.id) } : x)) })} />
                  {s.name || 'Unnamed'}
                </label>
              ))}
            </div>
          </div>
        ))}
        <div><button type="button" className="btn btn-s btn-sm" onClick={() => update({ combinedLimits: [...p.combinedLimits, { id: newId(), name: 'Baggage combined', stationIds: [], maxWeight: 0 }] })}>Add combined limit</button></div>
      </Section>

      <Section title="Fuel tanks" hint="Usable fuel only.">
        <div className="trow lbl"><span>Name</span><span>Usable gal</span><span>Arm (in)</span><span>Fuel</span><span /></div>
        {p.fuelTanks.map((t) => (
          <div className="trow" key={t.id}>
            <input className="inp" aria-label="Tank name" placeholder="Tank name" style={{ minHeight: 44, fontSize: 16 }} value={t.name} onChange={(e) => update({ fuelTanks: p.fuelTanks.map((x) => (x.id === t.id ? { ...x, name: e.target.value } : x)) })} />
            <Num placeholder="Usable gal" label={`${t.name} usable gallons`} value={t.usableGal} onChange={(v) => update({ fuelTanks: p.fuelTanks.map((x) => (x.id === t.id ? { ...x, usableGal: v ?? 0 } : x)) })} />
            <Num placeholder="Arm in" label={`${t.name} arm`} value={t.arm} onChange={(v) => update({ fuelTanks: p.fuelTanks.map((x) => (x.id === t.id ? { ...x, arm: v ?? 0 } : x)) })} />
            <select className="inp" aria-label={`${t.name} fuel type`} style={{ minHeight: 44, fontSize: 15 }} value={t.fuelType} onChange={(e) => update({ fuelTanks: p.fuelTanks.map((x) => (x.id === t.id ? { ...x, fuelType: e.target.value as FuelType } : x)) })}>
              {(Object.keys(FUEL_LABEL) as FuelType[]).map((f) => <option key={f} value={f}>{FUEL_LABEL[f]}</option>)}
            </select>
            <RemoveBtn label={`Remove ${t.name}`} onClick={() => update({ fuelTanks: p.fuelTanks.filter((x) => x.id !== t.id) })} />
          </div>
        ))}
        <div><button type="button" className="btn btn-s btn-sm" onClick={() => update({ fuelTanks: [...p.fuelTanks, { id: newId(), name: '', usableGal: 0, arm: 0, fuelType: 'avgas' }] })}>Add tank</button></div>
        <div className="fld" style={{ maxWidth: 260 }}><label className="fld-l" htmlFor="taxi">Usual taxi & run-up fuel (gal)</label><Num id="taxi" value={p.defaultTaxiGal} onChange={(v) => update({ defaultTaxiGal: v ?? 0 })} /></div>
      </Section>

      <Section title="Weight limits" hint="Leave ramp or landing blank if the POH doesn’t list them.">
        <div className="grid3">
          <div className="fld"><label className="fld-l" htmlFor="mr">Max ramp (lb)</label><Num id="mr" value={p.maxRampWeight} onChange={(v) => update({ maxRampWeight: v })} /></div>
          <div className="fld"><label className="fld-l" htmlFor="mt">Max takeoff (lb)</label><Num id="mt" value={p.maxTakeoffWeight || null} onChange={(v) => update({ maxTakeoffWeight: v ?? 0 })} /></div>
          <div className="fld"><label className="fld-l" htmlFor="ml">Max landing (lb)</label><Num id="ml" value={p.maxLandingWeight} onChange={(v) => update({ maxLandingWeight: v })} /></div>
        </div>
      </Section>

      <Section title="CG envelope" hint="Enter the corners of the envelope in order around the shape, from the POH chart.">
        <div className="env-grid">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h3 className="lbl">Normal category</h3>
            <EnvelopeRows name="Normal" points={p.envelopeNormal} onChange={(pts) => update({ envelopeNormal: pts })} />
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 8 }}>
              <input type="checkbox" className="chk" checked={hasUtility} onChange={(e) => update({ envelopeUtility: e.target.checked ? [] : null })} />
              <span style={{ fontWeight: 600 }}>This aircraft has a separate utility category envelope</span>
            </label>
            {hasUtility && (
              <>
                <h3 className="lbl">Utility category</h3>
                <EnvelopeRows name="Utility" points={p.envelopeUtility ?? []} onChange={(pts) => update({ envelopeUtility: pts })} />
                <h3 className="lbl">Utility category limits</h3>
                <div className="grid3">
                  {(['maxRampWeight', 'maxTakeoffWeight', 'maxLandingWeight'] as const).map((k) => (
                    <div className="fld" key={k}>
                      <label className="fld-l" htmlFor={`u-${k}`}>{k === 'maxRampWeight' ? 'Ramp' : k === 'maxTakeoffWeight' ? 'Takeoff' : 'Landing'} (lb)</label>
                      <Num id={`u-${k}`} value={p.utilityLimits?.[k] ?? null} onChange={(v) => update({ utilityLimits: { ...ul, [k]: k === 'maxTakeoffWeight' ? v ?? 0 : v } })} />
                    </div>
                  ))}
                </div>
                <span className="fld-l">Must be empty for utility</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                  {p.stations.map((s) => (
                    <label key={s.id} className="t-sm" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input type="checkbox" className="chk" checked={ul.emptyStationIds.includes(s.id)}
                        onChange={(e) => update({ utilityLimits: { ...ul, emptyStationIds: e.target.checked ? [...ul.emptyStationIds, s.id] : ul.emptyStationIds.filter((x) => x !== s.id) } })} />
                      {s.name}
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
          <EnvelopeChart normal={p.envelopeNormal} utility={p.envelopeUtility} maxTakeoff={p.maxTakeoffWeight || undefined} maxLanding={p.maxLandingWeight} />
        </div>
      </Section>

      <Section title="Maneuvering speed (Va)" hint="Either Va at max weight, or the POH’s table of Va at several weights. The table wins if it has 2 or more rows.">
        <div className="grid2">
          <div className="fld"><label className="fld-l" htmlFor="va">Va (KIAS)</label><Num id="va" value={p.vaMax} onChange={(v) => update({ vaMax: v })} /></div>
          <div className="fld"><label className="fld-l" htmlFor="vaw">…at weight (lb)</label><Num id="vaw" value={p.vaMaxWeight} onChange={(v) => update({ vaMaxWeight: v })} /><span className="fld-h">Blank = max takeoff weight</span></div>
        </div>
        <h3 className="lbl">Va table (optional)</h3>
        {p.vaTable.length > 0 && (
          <div className="erow t-sm mut" style={{ gridTemplateColumns: '1fr 1fr 40px' }} aria-hidden="true">
            <span>Va (KIAS)</span><span>…at weight (lb)</span><span />
          </div>
        )}
        {p.vaTable.some((r) => r.weight > 0 && r.va > 0 && r.va > r.weight) && (
          <p className="t-sm c-ca" role="alert">A row has the speed bigger than the weight. Va goes on the left, weight on the right (e.g. 110, then 3100).</p>
        )}
        {p.vaTable.map((r, i) => (
          <div className="erow" key={i} style={{ gridTemplateColumns: '1fr 1fr 40px' }}>
            <Num label={`Va table row ${i + 1} speed`} placeholder="KIAS" value={r.va} onChange={(v) => update({ vaTable: p.vaTable.map((x, j) => (j === i ? { ...x, va: v ?? 0 } : x)) })} />
            <Num label={`Va table row ${i + 1} weight`} placeholder="lb" value={r.weight} onChange={(v) => update({ vaTable: p.vaTable.map((x, j) => (j === i ? { ...x, weight: v ?? 0 } : x)) })} />
            <RemoveBtn label={`Remove Va row ${i + 1}`} onClick={() => update({ vaTable: p.vaTable.filter((_, j) => j !== i) })} />
          </div>
        ))}
        <div><button type="button" className="btn btn-s btn-sm" onClick={() => update({ vaTable: [...p.vaTable, { weight: 0, va: 0 }] })}>Add Va row (Va KIAS, weight lb)</button></div>
      </Section>

      <Section title="Airspeeds" hint="Limiting speeds from POH Section 2, in KIAS. Shown on the aircraft card.">
        {p.speeds.map((v, i) => (
          <div className="crow" key={i} style={{ gridTemplateColumns: '90px 100px minmax(0,1fr) 40px' }}>
            <input className="inp" aria-label="Speed name" placeholder="VNE" style={{ minHeight: 44, fontSize: 16 }} value={v.name} onChange={(e) => update({ speeds: p.speeds.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
            <Num label={`${v.name} KIAS`} placeholder="KIAS" value={v.kias || null} onChange={(n) => update({ speeds: p.speeds.map((x, j) => (j === i ? { ...x, kias: n ?? 0 } : x)) })} />
            <input className="inp" aria-label={`${v.name} note`} placeholder="Note" style={{ minHeight: 44, fontSize: 16 }} value={v.note} onChange={(e) => update({ speeds: p.speeds.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)) })} />
            <RemoveBtn label={`Remove ${v.name}`} onClick={() => update({ speeds: p.speeds.filter((_, j) => j !== i) })} />
          </div>
        ))}
        <div><button type="button" className="btn btn-s btn-sm" onClick={() => update({ speeds: [...p.speeds, { name: '', kias: 0, note: '' }] })}>Add speed</button></div>
      </Section>

      <Section title="Performance tables" hint="Takeoff, landing, climb and cruise tables from the POH’s performance section. Used on the briefing to check runway lengths and plan fuel.">
        {!importing && (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-s btn-sm" onClick={() => { setImporting(true); setImported(null); }}>Import from POH PDF…</button>
            <span className="t-sm mut">Claude reads the table off the page; you check every number before it’s used.</span>
          </div>
        )}
        {importing && (
          <PohImport
            profile={p}
            onClose={() => setImporting(false)}
            onApply={(next, message) => { setP(next); setImporting(false); setImported(message); }}
          />
        )}
        {imported && <div className="card" role="status" style={{ padding: 12, borderLeft: '6px solid var(--go)' }}><p className="t-sm">{imported}</p></div>}
        <PerfEditor value={p.performance} onChange={(performance) => update({ performance })} />
        <div className="hr" />
        <ClimbCruiseEditor value={p.performance} onChange={(performance) => update({ performance })} />
      </Section>

      {p.sources.length > 0 && (
        <Section title="Where the numbers came from" hint="Recorded when POH data was imported. Edit a value above and its source here may no longer apply.">
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>Item</th><th>Source</th></tr></thead>
              <tbody>{p.sources.map((s, i) => <tr key={i}><td>{s.item}</td><td className="t-sm">{s.source}</td></tr>)}</tbody>
            </table>
          </div>
        </Section>
      )}

      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button type="button" className="btn btn-s" onClick={onDone}>Cancel</button>
        <button type="button" className="btn btn-p" onClick={save}>Save aircraft</button>
      </div>
    </div>
  );
}
