// The W&B tab: load the aircraft, see weight and CG at ramp, takeoff and landing.
import { useEffect, useState } from 'react';
import { AircraftSelect, useAircraftList, useLoadings } from '../components/AircraftPicker';
import { EnvelopeChart, type PlotPoint } from '../components/EnvelopeChart';
import { blankLoading, FUEL_DENSITY, newId, type AircraftProfile, type Loading } from '../lib/aircraft';
import { deleteLoading, getWorkingLoading, saveLoading, saveWorkingLoading } from '../lib/aircraftStore';
import { cgRangeAt } from '../lib/envelope';
import { VA_NOTE, vaAt } from '../lib/va';
import { computeWb, type Condition, type WbResult } from '../lib/wb';

export const VERIFY_LABEL = 'Verify against the aircraft’s POH and current W&B record';

const lb = (n: number) => `${Math.round(n).toLocaleString('en-US')}`;
const mom = (n: number) => Math.round(n).toLocaleString('en-US');

/** A number box for the loading table. */
function Amount({ value, onChange, label, unit }: { value: number; onChange: (v: number) => void; label: string; unit: string }) {
  return (
    <div className="unit" style={{ minHeight: 44, width: 120 }}>
      <input
        className="inp inp-num"
        aria-label={label}
        type="number"
        inputMode="decimal"
        min={0}
        step="any"
        value={Number.isFinite(value) ? +value.toFixed(2) : ''}
        style={{ minHeight: 41, fontSize: 16, padding: '0 6px' }}
        onChange={(e) => onChange(Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0)}
      />
      <span style={{ padding: '0 8px' }}>{unit}</span>
    </div>
  );
}

/** Which plot points are within limits. */
export function plotPoints(p: AircraftProfile, r: WbResult): PlotPoint[] {
  return [
    { kind: 'ramp', weight: r.ramp.weight, cg: r.ramp.cg, ok: p.maxRampWeight === null || r.ramp.weight <= p.maxRampWeight },
    { kind: 'takeoff', weight: r.takeoff.weight, cg: r.takeoff.cg, ok: r.takeoffEnvelope.inside && r.takeoff.weight <= p.maxTakeoffWeight },
    { kind: 'landing', weight: r.landing.weight, cg: r.landing.cg, ok: r.landingEnvelope.inside && r.landing.weight <= (p.maxLandingWeight ?? p.maxTakeoffWeight) },
  ];
}

export function WeightBalancePage({ aircraftId, onAircraftChange, onGoToAircraft }: {
  aircraftId: string | null;
  onAircraftChange: (id: string | null) => void;
  onGoToAircraft: () => void;
}) {
  const aircraft = useAircraftList();
  const profile = aircraft.find((a) => a.id === aircraftId) ?? null;
  const saved = useLoadings(profile?.id ?? null);
  const [loading, setLoading] = useState<Loading | null>(null);

  // When the aircraft changes, bring back where you left off (or start with full tanks).
  useEffect(() => {
    if (!profile) {
      setLoading(null);
      return;
    }
    let live = true;
    void getWorkingLoading(profile.id).then((w) => {
      if (live) setLoading(w ?? blankLoading(profile));
    }).catch(() => {
      if (live) setLoading(blankLoading(profile));
    });
    return () => { live = false; };
    // Only when the chosen aircraft changes, not on every edit to it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id]);

  // Pick the first aircraft automatically if none is chosen.
  useEffect(() => {
    if (!aircraftId && aircraft.length) onAircraftChange(aircraft[0].id);
  }, [aircraftId, aircraft, onAircraftChange]);

  function change(patch: Partial<Loading>) {
    if (!loading) return;
    const next = { ...loading, ...patch };
    setLoading(next);
    void saveWorkingLoading(next);
  }

  if (!aircraft.length) {
    return (
      <div className="content">
        <h1 className="t-h1">Weight &amp; balance</h1>
        <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-start' }}>
          <p>Add an aircraft first, or import your aircraft file.</p>
          <button type="button" className="btn btn-p" onClick={onGoToAircraft}>Go to Aircraft</button>
        </div>
      </div>
    );
  }

  const result = profile && loading ? computeWb(profile, loading) : null;
  const savedMatch = loading ? saved.find((s) => s.id === loading.id) : undefined;
  const dirty = !!savedMatch && loading !== null &&
    JSON.stringify({ ...savedMatch, updatedAt: '' }) !== JSON.stringify({ ...loading, updatedAt: '' });

  async function saveAs() {
    if (!loading) return;
    const name = window.prompt('Name this loading (e.g. "Me + 1, full fuel")', loading.name || '');
    if (!name?.trim()) return;
    const isUpdate = savedMatch && savedMatch.name === name.trim();
    const next = { ...loading, id: isUpdate ? loading.id : newId(), name: name.trim() };
    await saveLoading(next);
    change(next);
  }

  async function removeSaved() {
    if (!savedMatch) return;
    if (!window.confirm(`Delete the saved loading "${savedMatch.name}"?`)) return;
    await deleteLoading(savedMatch.id);
    change({ id: newId(), name: '' });
  }

  return (
    <div className="content">
      <div className="page-head">
        <div>
          <h1 className="t-h1">Weight &amp; balance</h1>
          <p className="ai" style={{ marginTop: 8 }}>{VERIFY_LABEL}</p>
        </div>
      </div>

      <section className="card wb-pick" style={{ padding: 16 }}>
        <div className="fld">
          <label className="fld-l" htmlFor="wb-ac">Aircraft</label>
          <AircraftSelect id="wb-ac" value={aircraftId} onChange={onAircraftChange} aircraft={aircraft} />
        </div>
        <div className="fld">
          <label className="fld-l" htmlFor="wb-load">Saved loading</label>
          <select
            id="wb-load"
            className="inp"
            value={savedMatch?.id ?? ''}
            onChange={(e) => {
              const s = saved.find((x) => x.id === e.target.value);
              if (s) change(structuredClone(s));
            }}
          >
            <option value="">{saved.length ? 'Not saved (pick one to load it)' : 'No saved loadings yet'}</option>
            {saved.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          {dirty && <span className="fld-h c-ca">Changed since you saved it. Save again to keep the changes.</span>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignSelf: 'end' }}>
          <button type="button" className="btn btn-s btn-sm" onClick={() => void saveAs()} disabled={!loading}>Save loading…</button>
          <button type="button" className="btn btn-s btn-sm" onClick={() => profile && change(blankLoading(profile))} disabled={!profile}>Start over</button>
          {savedMatch && <button type="button" className="btn btn-d btn-sm" onClick={() => void removeSaved()}>Delete saved</button>}
        </div>
      </section>

      {profile && loading && result && (
        <>
          <StatusBanner tail={profile.tailNumber} result={result} />

          <div className="wb-cols">
            <section className="card" aria-labelledby="load-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <h2 id="load-h" className="t-h3">Loading</h2>
              <div className="tbl-wrap">
                <table className="tbl wb-tbl">
                  <thead>
                    <tr><th>Item</th><th>Amount</th><th className="r">Weight</th><th className="r">Arm</th><th className="r">Moment</th></tr>
                  </thead>
                  <tbody>
                    {result.items.map((it, i) => {
                      const station = profile.stations[i - 1];
                      const tank = profile.fuelTanks[i - 1 - profile.stations.length];
                      let amount = <span className="t-sm mut">fixed</span>;
                      if (i > 0 && station) {
                        amount = <Amount label={`${station.name} weight in pounds`} unit="lb" value={loading.stationWeights[station.id] ?? 0}
                          onChange={(v) => change({ stationWeights: { ...loading.stationWeights, [station.id]: v } })} />;
                      } else if (tank) {
                        amount = <Amount label={`${tank.name} fuel in gallons`} unit="gal" value={loading.fuelGal[tank.id] ?? 0}
                          onChange={(v) => change({ fuelGal: { ...loading.fuelGal, [tank.id]: v } })} />;
                      }
                      const max = station?.maxWeight ?? null;
                      return (
                        <tr key={i}>
                          <td>
                            <span style={{ fontWeight: 600 }}>{it.name}</span>
                            {i > 0 && station && max !== null && <span className="t-sm mut" style={{ display: 'block' }}>max {max} lb</span>}
                            {i > 0 && station?.note && <span className="t-sm mut" style={{ display: 'block' }}>{station.note}</span>}
                            {tank && <span className="t-sm mut" style={{ display: 'block' }}>{tank.usableGal} gal usable · {FUEL_DENSITY[tank.fuelType]} lb/gal</span>}
                          </td>
                          <td>{amount}</td>
                          <td className="r num">{lb(it.weight)}</td>
                          <td className="r num">{it.arm.toFixed(2)}</td>
                          <td className="r num">{mom(it.moment)}</td>
                        </tr>
                      );
                    })}
                    <tr className="best">
                      <td style={{ fontWeight: 700 }}>Ramp</td><td />
                      <td className="r num" style={{ fontWeight: 700 }}>{lb(result.ramp.weight)}</td>
                      <td className="r num" style={{ fontWeight: 700 }}>{result.ramp.cg.toFixed(2)}</td>
                      <td className="r num" style={{ fontWeight: 700 }}>{mom(result.ramp.moment)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div className="grid2">
                <div className="fld">
                  <span className="fld-l">Taxi and run-up fuel</span>
                  <Amount label="Taxi and run-up fuel in gallons" unit="gal" value={loading.taxiGal} onChange={(v) => change({ taxiGal: v })} />
                </div>
                <div className="fld">
                  <span className="fld-l">Trip fuel burn</span>
                  <Amount label="Trip fuel burn in gallons" unit="gal" value={loading.tripGal} onChange={(v) => change({ tripGal: v })} />
                </div>
              </div>
              <p className="t-sm mut">Fuel left at landing: <span className="num">{result.fuelAtLandingGal.toFixed(1)} gal</span>. Burn comes out of each tank in proportion to what’s in it.</p>
            </section>

            <section className="card" aria-labelledby="env-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <h2 id="env-h" className="t-h3">CG envelope</h2>
              <EnvelopeChart normal={profile.envelopeNormal} utility={profile.envelopeUtility} maxTakeoff={profile.maxTakeoffWeight} maxLanding={profile.maxLandingWeight} points={plotPoints(profile, result)} />
            </section>
          </div>

          <Totals profile={profile} result={result} />
          {result.utility && (
            <section className="card" style={{ padding: 16, display: 'flex', gap: 12, alignItems: 'flex-start' }} aria-label="Utility category">
              <span className={`chip ${result.utility.eligible ? 'c-go' : 'c-ca'}`} style={{ flex: 'none' }}>Utility {result.utility.eligible ? 'OK' : 'No'}</span>
              <span className="t-sm">
                {result.utility.eligible
                  ? 'This loading is within the utility category limits.'
                  : <>Normal category only, so no spins or utility maneuvers: {result.utility.reasons.join('; ')}.</>}
              </span>
            </section>
          )}
          <VaCard profile={profile} result={result} />
          <PohCheck result={result} />
          <p className="t-sm mut">{VERIFY_LABEL}. This calculator is a planning aid; the pilot in command is responsible for weight and balance.</p>
        </>
      )}
    </div>
  );
}

function StatusBanner({ tail, result }: { tail: string; result: WbResult }) {
  const fails = result.problems.filter((p) => p.level === 'fail');
  const notes = result.problems.filter((p) => p.level === 'note');
  return (
    <section className={`banner ${result.ok ? 'st-go' : 'st-ng'}`} aria-live="polite" aria-label="Weight and balance result" style={{ flexDirection: 'column', gap: 12, padding: 18 }}>
      <div>
        <span className="t-h2" style={{ display: 'block' }}>{result.ok ? 'Within limits' : 'Out of limits'}</span>
        <span style={{ fontWeight: 600 }}>
          {tail} takeoff {lb(result.takeoff.weight)} lb, CG {result.takeoff.cg.toFixed(2)} in
        </span>
      </div>
      {(fails.length > 0 || notes.length > 0) && (
        <ul className="findings">
          {[...fails, ...notes].map((p, i) => (
            <li key={i}>
              <span className={p.level === 'fail' ? 'c-ng' : 'c-ca'} style={{ fontWeight: 800 }}>{p.level === 'fail' ? 'FAILS' : 'NOTE'}</span>
              <span>{p.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Totals({ profile, result }: { profile: AircraftProfile; result: WbResult }) {
  const rows: { name: string; c: Condition; max: number | null; checked: boolean; ok: boolean }[] = plotPoints(profile, result).map((pt) => ({
    name: pt.kind === 'ramp' ? 'Ramp' : pt.kind === 'takeoff' ? 'Takeoff' : 'Landing',
    c: result[pt.kind],
    max: pt.kind === 'ramp' ? profile.maxRampWeight : pt.kind === 'takeoff' ? profile.maxTakeoffWeight : profile.maxLandingWeight,
    checked: pt.kind !== 'ramp',
    ok: pt.ok,
  }));
  return (
    <section className="card" aria-labelledby="tot-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h2 id="tot-h" className="t-h3">Totals</h2>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr><th /><th className="r">Weight</th><th className="r">Max</th><th className="r">Moment</th><th className="r">CG</th><th className="r">CG limits here</th><th /></tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const range = cgRangeAt(r.c.weight, profile.envelopeNormal);
              return (
                <tr key={r.name}>
                  <td style={{ fontWeight: 700 }}>{r.name}</td>
                  <td className="r num">{lb(r.c.weight)}</td>
                  <td className="r num mut">{r.max === null ? '—' : lb(r.max)}</td>
                  <td className="r num">{mom(r.c.moment)}</td>
                  <td className="r num" style={{ fontWeight: 700 }}>{r.c.cg.toFixed(2)}</td>
                  <td className="r num mut">{range ? `${range.forward.toFixed(2)} – ${range.aft.toFixed(2)}` : '—'}</td>
                  <td>
                    <span className={`chip ${r.ok ? 'c-go' : 'c-ng'}`} style={{ height: 24, fontSize: 11 }}>{r.ok ? 'OK' : 'Fails'}</span>
                    {!r.checked && <span className="t-sm mut" style={{ display: 'block' }}>weight only</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="t-sm mut">Weights in lb, arms and CG in inches aft of datum, moments in lb-in. Ramp is a ground condition, so only its weight is checked.</p>
    </section>
  );
}

function VaCard({ profile, result }: { profile: AircraftProfile; result: WbResult }) {
  const rows = [
    { name: 'At takeoff weight', w: result.takeoff.weight },
    { name: 'At landing weight', w: result.landing.weight },
  ].map((r) => ({ ...r, va: vaAt(r.w, profile) }));
  return (
    <section className="card" aria-labelledby="va-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h2 id="va-h" className="t-h3">Maneuvering speed (Va)</h2>
      <div className="grid2">
        {rows.map((r) => (
          <div key={r.name} className="well" style={{ padding: 14 }}>
            <span className="lbl">{r.name} · {lb(r.w)} lb</span>
            <span className="num" style={{ display: 'block', fontSize: 30, fontWeight: 700 }}>{r.va.va === null ? '—' : `${Math.round(r.va.va)} KIAS${r.va.estimate ? ' (est.)' : ''}`}</span>
            <span className="t-sm mut">{r.va.method}</span>
          </div>
        ))}
      </div>
      <p className="t-sm" style={{ fontWeight: 600 }}>{VA_NOTE}</p>
    </section>
  );
}

/** Lets you type in a POH sample problem's answer and see if this calculator agrees. */
function PohCheck({ result }: { result: WbResult }) {
  const [which, setWhich] = useState<'ramp' | 'takeoff' | 'landing'>('takeoff');
  const [weight, setWeight] = useState<number | null>(null);
  const [moment, setMoment] = useState<number | null>(null);
  const [per1000, setPer1000] = useState(true);
  const c = result[which];
  const momentLbIn = moment === null ? null : per1000 ? moment * 1000 : moment;
  const expectedCg = weight && momentLbIn ? momentLbIn / weight : null;

  // POH samples round: allow 1 lb, 0.2% of moment (≥100 lb-in), 0.05 in of CG.
  const checks = [
    weight !== null && { name: 'Weight', ours: `${c.weight.toFixed(1)} lb`, theirs: `${weight} lb`, ok: Math.abs(c.weight - weight) <= 1 },
    momentLbIn !== null && { name: 'Moment', ours: per1000 ? `${(c.moment / 1000).toFixed(2)} /1000` : `${mom(c.moment)} lb-in`, theirs: per1000 ? `${moment} /1000` : `${mom(momentLbIn)} lb-in`, ok: Math.abs(c.moment - momentLbIn) <= Math.max(100, Math.abs(momentLbIn) * 0.002) },
    expectedCg !== null && { name: 'CG', ours: `${c.cg.toFixed(2)} in`, theirs: `${expectedCg.toFixed(2)} in`, ok: Math.abs(c.cg - expectedCg) <= 0.05 },
  ].filter(Boolean) as { name: string; ours: string; theirs: string; ok: boolean }[];

  const num = (v: number | null, set: (v: number | null) => void, label: string) => (
    <input className="inp inp-num" aria-label={label} type="number" inputMode="decimal" step="any" value={v ?? ''} style={{ minHeight: 44, fontSize: 16 }}
      onChange={(e) => set(Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : null)} />
  );

  return (
    <details className="card" style={{ padding: 16 }}>
      <summary>Check this calculator against a POH sample loading</summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 12 }}>
        <ol className="math t-sm">
          <li>Find the sample loading problem in the POH (Section 6), or a loading you worked by hand.</li>
          <li>Enter the same station weights and fuel in the Loading table above. Set taxi and trip fuel to match (0 if the sample has none).</li>
          <li>Type the sample’s answer below. Each line should say Matches.</li>
        </ol>
        <div className="grid3">
          <div className="fld">
            <label className="fld-l" htmlFor="poh-which">Compare with</label>
            <select id="poh-which" className="inp" style={{ minHeight: 44, fontSize: 16 }} value={which} onChange={(e) => setWhich(e.target.value as typeof which)}>
              <option value="ramp">Ramp (before taxi)</option>
              <option value="takeoff">Takeoff</option>
              <option value="landing">Landing</option>
            </select>
          </div>
          <div className="fld"><span className="fld-l">POH total weight (lb)</span>{num(weight, setWeight, 'POH total weight')}</div>
          <div className="fld">
            <span className="fld-l">POH total moment</span>
            {num(moment, setMoment, 'POH total moment')}
            <label className="t-sm" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="checkbox" className="chk" checked={per1000} onChange={(e) => setPer1000(e.target.checked)} />
              Moment is ÷ 1000 (lb-in/1000)
            </label>
          </div>
        </div>
        {checks.length > 0 && (
          <table className="tbl">
            <thead><tr><th /><th className="r">This app</th><th className="r">POH</th><th /></tr></thead>
            <tbody>
              {checks.map((k) => (
                <tr key={k.name}>
                  <td style={{ fontWeight: 600 }}>{k.name}</td>
                  <td className="r num">{k.ours}</td>
                  <td className="r num">{k.theirs}</td>
                  <td><span className={`chip ${k.ok ? 'c-go' : 'c-ng'}`} style={{ height: 24, fontSize: 11 }}>{k.ok ? 'Matches' : 'Differs'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="t-sm mut">If something differs, compare the Moment column in the Loading table line by line with the POH. The usual causes are a wrong arm, a moment entered ÷1000 when it shouldn’t be, or fuel at the wrong lb/gal.</p>
      </div>
    </details>
  );
}
