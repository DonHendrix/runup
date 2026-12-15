// The aircraft part of the briefing: pick an aircraft and loading, see takeoff weight and W&B status.
import { useEffect, useState } from 'react';
import type { AircraftProfile, Loading } from '../lib/aircraft';
import { getWorkingLoading, onAircraftChange, saveLoading, saveWorkingLoading } from '../lib/aircraftStore';
import { readJson, writeJson } from '../lib/storage';
import { vaAt } from '../lib/va';
import type { ExtraChecks } from '../lib/verdict';
import { computeWb, type WbResult } from '../lib/wb';
import { AircraftSelect, useAircraftList, useLoadings } from './AircraftPicker';

const PICK_KEY = 'runup.brief.aircraft';
const WORKING = 'working';

export interface BriefAircraftChoice {
  profile: AircraftProfile;
  loading: Loading;
  loadingName: string;
  result: WbResult;
  /** True when it's a named saved loading, false for the W&B tab's working loading. */
  isSaved: boolean;
  /** Set when the briefing used the Route & fuel plan's taxi and trip fuel instead of the loading's. */
  fuelNote?: string;
  planned?: { taxiGal: number; tripGal: number };
}

/** The chosen aircraft and loading, worked out, plus the controls to change them. */
export function useBriefAircraft() {
  const aircraft = useAircraftList();
  const [pick, setPick] = useState(() => readJson<{ aircraftId: string | null; loadingId: string }>(PICK_KEY, { aircraftId: null, loadingId: WORKING }));
  const profile = aircraft.find((a) => a.id === pick.aircraftId) ?? null;
  const saved = useLoadings(profile?.id ?? null);
  const [working, setWorking] = useState<Loading | undefined>();

  useEffect(() => {
    if (!profile) return;
    const refresh = () => void getWorkingLoading(profile.id).then(setWorking).catch(() => {});
    refresh();
    return onAircraftChange(refresh);
  }, [profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  function choose(next: typeof pick) {
    setPick(next);
    writeJson(PICK_KEY, next);
  }

  // A saved loading if one is picked; else the W&B tab's loading; else the first saved one.
  const workingHere = working?.aircraftId === profile?.id ? working : undefined;
  const fromSaved = saved.find((l) => l.id === pick.loadingId) ?? (workingHere ? undefined : saved[0]);
  const loading = fromSaved ?? workingHere;
  const choice: BriefAircraftChoice | null = profile && loading
    ? { profile, loading, loadingName: fromSaved ? fromSaved.name : 'W&B tab loading', isSaved: !!fromSaved, result: computeWb(profile, loading) }
    : null;

  return { aircraft, pick, choose, saved, profile, choice, selectValue: fromSaved ? fromSaved.id : WORKING };
}

/** W&B results as briefing findings: any failure is NO-GO, notes are CAUTION. */
export function wbChecks(c: BriefAircraftChoice | null): ExtraChecks | undefined {
  if (!c) return undefined;
  return {
    checked: 1,
    passed: c.result.ok ? 1 : 0,
    findings: c.result.problems.map((p) => ({
      level: p.level === 'fail' ? 'fail' : 'caution',
      title: `${c.profile.tailNumber}: ${p.text}`,
      detail: `Weight & balance, loading “${c.loadingName}”`,
    })),
  };
}

export function BriefAircraftCard({ state, onOpenWb }: { state: ReturnType<typeof useBriefAircraft>; onOpenWb: (aircraftId: string) => void }) {
  const { aircraft, pick, choose, saved, profile, choice, selectValue } = state;
  if (!aircraft.length) {
    return <p className="t-sm mut">Add an aircraft on the Aircraft tab to include weight &amp; balance in the briefing.</p>;
  }
  const r = choice?.result;
  const va = choice ? vaAt(choice.result.takeoff.weight, choice.profile).va : null;
  return (
    <section className="card" aria-labelledby="brief-ac-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h2 id="brief-ac-h" className="t-h3">Aircraft</h2>
      <div className="grid2">
        <div className="fld">
          <label className="fld-l" htmlFor="brief-ac">Aircraft</label>
          <AircraftSelect id="brief-ac" value={pick.aircraftId} aircraft={aircraft} onChange={(id) => choose({ aircraftId: id, loadingId: WORKING })} />
        </div>
        <div className="fld">
          <label className="fld-l" htmlFor="brief-load">Loading</label>
          <select id="brief-load" className="inp" disabled={!profile} value={selectValue} onChange={(e) => choose({ ...pick, loadingId: e.target.value })}>
            <option value={WORKING}>Current loading on the W&amp;B tab</option>
            {saved.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
      </div>
      {profile && !choice && (
        <p className="t-sm mut">No loading yet. Open the W&amp;B tab to enter people, bags and fuel.</p>
      )}
      {choice && r && (
        <div className="brief-ac">
          <dl className="facts" style={{ flex: 1 }}>
            <div><dt className="lbl">Takeoff weight</dt><dd className="num">{Math.round(r.takeoff.weight).toLocaleString('en-US')} lb <span className="mut">/ {choice.profile.maxTakeoffWeight.toLocaleString('en-US')}</span></dd></div>
            <div><dt className="lbl">Takeoff CG</dt><dd className="num">{r.takeoff.cg.toFixed(2)} in</dd></div>
            <div><dt className="lbl">Landing weight</dt><dd className="num">{Math.round(r.landing.weight).toLocaleString('en-US')} lb</dd></div>
            <div><dt className="lbl">Va at takeoff</dt><dd className="num">{va === null ? '—' : `${Math.round(va)} KIAS`}</dd></div>
          </dl>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-start' }}>
            <span className={`chip chip-lg ${r.ok ? 'c-go' : 'c-ng'}`}><i className="dot" />W&amp;B {r.ok ? 'OK' : 'fails'}</span>
            <button type="button" className="btn btn-s btn-sm" onClick={() => onOpenWb(choice.profile.id)}>Open W&amp;B</button>
          </div>
        </div>
      )}
      {choice && r && r.problems.filter((p) => p.level === 'fail').map((p, i) => <p key={i} className="t-sm c-ng" style={{ fontWeight: 700 }}>{p.text}</p>)}
      {choice?.fuelNote && <p className="t-sm mut">{choice.fuelNote}</p>}
      {choice && <CopyFuel choice={choice} />}
    </section>
  );
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Copies the Route & fuel plan's taxi and trip fuel into the loading, only when you press it. */
function CopyFuel({ choice }: { choice: BriefAircraftChoice }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const p = choice.planned;
  if (!p) return null;
  const taxi = round1(p.taxiGal), trip = round1(p.tripGal);
  const same = Math.abs(choice.loading.taxiGal - taxi) < 0.05 && Math.abs(choice.loading.tripGal - trip) < 0.05;
  if (same) return done ? <p className="t-sm c-go" style={{ fontWeight: 700 }}>{done}</p> : null;
  async function copy() {
    setBusy(true);
    try {
      const next = { ...choice.loading, taxiGal: taxi, tripGal: trip };
      await (choice.isSaved ? saveLoading(next) : saveWorkingLoading(next));
      setDone(`Updated “${choice.loadingName}”: taxi ${taxi.toFixed(1)} gal, trip ${trip.toFixed(1)} gal.`);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <button type="button" className="btn btn-s btn-sm" disabled={busy} onClick={() => void copy()}>
        {busy ? 'Updating…' : `Update W&B loading with these (taxi ${taxi.toFixed(1)}, trip ${trip.toFixed(1)} gal)`}
      </button>
    </div>
  );
}
