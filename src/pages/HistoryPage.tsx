// History: briefings you saved, newest first. Opening one shows it exactly as it was.
import { useEffect, useState } from 'react';
import { AiText, NOTAM_WARNING, type BriefingSnapshot } from '../components/BriefingExtras';
import { VerdictBanner } from '../components/VerdictBanner';
import type { BriefingListItem } from '../lib/apiTypes';
import { deleteBriefing, getBriefing, listBriefings, onBriefingsChange, setBriefingDecision } from '../lib/aircraftStore';

const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const lb = (n: number) => `${Math.round(n).toLocaleString('en-US')} lb`;
const CHIP: Record<string, string> = { GO: 'c-go', CAUTION: 'c-ca', 'NO-GO': 'c-ng', INCOMPLETE: 'c-ca' };

function Detail({ id, onBack }: { id: string; onBack: () => void }) {
  const [b, setB] = useState<BriefingSnapshot | null>(null);
  const [error, setError] = useState('');
  const [decision, setDecision] = useState('');
  const [saved, setSaved] = useState(true);
  useEffect(() => {
    getBriefing<BriefingSnapshot>(id).then((x) => { setB(x); setDecision(x.decision ?? ''); }).catch((e) => setError(String(e.message ?? e)));
  }, [id]);

  if (error) return <div className="content"><button className="btn btn-g" onClick={onBack}>← History</button><p className="c-ng">{error}</p></div>;
  if (!b) return <div className="content"><p className="mut">Loading…</p></div>;
  const notamsIn = b.ai?.notams.status === 'ok';

  return (
    <div className="content narrow-wide">
      <button type="button" className="btn btn-g" style={{ alignSelf: 'flex-start', padding: 0 }} onClick={onBack}>← History</button>
      <div className="page-head">
        <div>
          <h1 className="t-h1 num">{[b.route.from, ...(b.route.via ?? []), b.route.to].join(' → ')}</h1>
          <p className="t-sm mut">
            Saved {when(b.savedAt)} · weather fetched {new Date(b.fetchedAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            {b.route.distanceNm ? ` · ${Math.round(b.route.distanceNm)} nm` : ''}
          </p>
        </div>
      </div>

      <VerdictBanner verdict={b.verdict} />

      <section className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }} aria-labelledby="dec-h">
        <h2 id="dec-h" className="t-h3">Final decision</h2>
        <textarea className="inp" rows={3} style={{ padding: 12, minHeight: 90 }} value={decision} onChange={(e) => { setDecision(e.target.value); setSaved(false); }} />
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <button type="button" className="btn btn-p btn-sm" disabled={saved} onClick={async () => { await setBriefingDecision(id, decision); setSaved(true); }}>Save decision</button>
          {saved && decision && <span className="t-sm c-go" style={{ fontWeight: 700 }}>Saved</span>}
        </div>
      </section>

      <section className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }} aria-labelledby="hai-h">
        <div className="page-head" style={{ alignItems: 'center' }}><h2 id="hai-h" className="t-h3">AI summary</h2><span className="ai">AI-generated</span></div>
        {!notamsIn && <p className="c-ca" style={{ fontWeight: 800 }}>{NOTAM_WARNING}</p>}
        {!b.ai ? <p className="mut">No AI summary was saved with this briefing.</p> : b.ai.status === 'ok' ? <AiText text={b.ai.text} /> : <p className="mut">{b.ai.text}</p>}
      </section>

      {b.aircraft && (
        <section className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }} aria-labelledby="hac-h">
          <h2 id="hac-h" className="t-h3">{b.aircraft.tailNumber} · {b.aircraft.makeModel}</h2>
          <dl className="facts">
            <div><dt className="lbl">Loading</dt><dd>{b.aircraft.loadingName}</dd></div>
            <div><dt className="lbl">W&amp;B</dt><dd className={b.aircraft.ok ? 'c-go' : 'c-ng'}>{b.aircraft.ok ? 'OK' : 'Fails'}</dd></div>
            <div><dt className="lbl">Takeoff</dt><dd className="num">{lb(b.aircraft.takeoff.weight)} · CG {b.aircraft.takeoff.cg.toFixed(2)}</dd></div>
            <div><dt className="lbl">Landing</dt><dd className="num">{lb(b.aircraft.landing.weight)} · CG {b.aircraft.landing.cg.toFixed(2)}</dd></div>
          </dl>
          {[...b.aircraft.problems, ...b.aircraft.perf, ...(b.fuelPlan ?? [])].map((t, i) => <p key={i} className="t-sm">{t}</p>)}
        </section>
      )}

      {(b.tripWeather ?? []).length > 0 && (
        <section className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 6 }} aria-labelledby="htw-h">
          <h2 id="htw-h" className="t-h3">Weather for the trip and alternates</h2>
          {b.tripWeather!.map((t, i) => <p key={i} className="t-sm">{t}</p>)}
        </section>
      )}

      {b.stations.map((s) => (
        <section key={s.icao} className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }} aria-label={s.icao}>
          <span className="lbl">{s.role}</span>
          <h2 className="t-h3 num">{s.icao}{s.category ? ` · ${s.category}` : ''}</h2>
          {s.metar && <div className="well num raw">{s.metar}</div>}
          {s.runwayWinds.map((w, i) => <p key={i} className="t-sm">{w}</p>)}
          {s.densityAltitudeFt !== null && <p className="t-sm">Density altitude {Math.round(s.densityAltitudeFt).toLocaleString('en-US')} ft</p>}
          <details><summary>Decoded weather and forecast</summary>{s.decoded.map((d, i) => <p key={i} className="t-sm">{d}</p>)}</details>
          {s.taf && <details><summary>Raw TAF</summary><div className="well num raw">{s.taf}</div></details>}
        </section>
      ))}

      {b.checklist && (
        <section className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 6 }} aria-labelledby="hcl-h">
          <h2 id="hcl-h" className="t-h3">PAVE and IMSAFE</h2>
          <p className="t-sm mut">
            {b.checklist.imsafeCompletedAt ? `IMSAFE completed ${when(b.checklist.imsafeCompletedAt)}` : 'IMSAFE not finished'}
            {b.checklist.cancelBy ? ` · Cancel deadline ${b.checklist.cancelBy}` : ''}
          </p>
          <ul>
            {b.checklist.items.map((it, i) => (
              <li key={i} style={{ display: 'flex', gap: 10, borderTop: '1px solid var(--bd)', padding: '8px 0' }}>
                <span style={{ width: 64, fontWeight: 800, color: 'var(--ac)' }}>{it.list}</span>
                <span style={{ flex: 1 }}>{it.title}{it.note ? <span className="t-sm mut" style={{ display: 'block' }}>{it.note}</span> : null}</span>
                <span style={{ fontWeight: 800, fontSize: 12, letterSpacing: '.07em', textTransform: 'uppercase' }} className={/Not fit|No-go/.test(it.answer) ? 'c-ng' : it.answer === 'Concern' ? 'c-ca' : it.answer === 'Unanswered' ? 'mut' : 'c-go'}>{it.answer}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div>
        <button type="button" className="btn btn-d btn-sm" onClick={async () => { if (confirm('Delete this saved briefing? This can’t be undone.')) { await deleteBriefing(id); onBack(); } }}>
          Delete this briefing
        </button>
      </div>
    </div>
  );
}

export function HistoryPage({ visible }: { visible: boolean }) {
  const [list, setList] = useState<BriefingListItem[] | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    const refresh = () => void listBriefings().then((l) => { setList(l); setError(''); }).catch((e) => setError(String(e.message ?? e)));
    refresh();
    return onBriefingsChange(refresh);
  }, [visible]);

  if (open) return <Detail id={open} onBack={() => setOpen(null)} />;

  return (
    <div className="content narrow-wide">
      <div className="page-head">
        <div>
          <h1 className="t-h1">History</h1>
          <p className="t-sm mut">Briefings you saved, newest first.</p>
        </div>
      </div>
      {error && <p className="c-ng" role="alert">{error}</p>}
      {!list && !error && <p className="mut">Loading…</p>}
      {list && !list.length && <p className="mut">No saved briefings yet. Run a briefing, then press <b>Save briefing</b> at the bottom.</p>}
      {list && list.length > 0 && (
        <ul className="card" style={{ padding: '0 16px' }}>
          {list.map((b) => (
            <li key={b.id}>
              <button type="button" onClick={() => setOpen(b.id)} style={{ display: 'flex', alignItems: 'center', gap: 14, width: '100%', minHeight: 64, background: 'none', border: 0, borderBottom: '1px solid var(--bd)', textAlign: 'left', cursor: 'pointer', padding: '8px 0', color: 'inherit' }}>
                <span style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                  <span className="num" style={{ fontWeight: 700, fontSize: 17 }}>{b.route}{b.tailNumber ? <span className="mut" style={{ fontWeight: 500 }}> · {b.tailNumber}</span> : null}</span>
                  <span className="t-sm mut">{when(b.createdAt)}{b.decision ? ` · ${b.decision.slice(0, 80)}` : ''}</span>
                </span>
                <span className={`chip ${CHIP[b.level] ?? ''}`}>{b.level === 'INCOMPLETE' ? 'Incomplete' : b.level}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
