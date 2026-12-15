// PAVE and IMSAFE checklists.
// Phone: one question per screen, then a summary. Desktop: everything on one page.
import { useEffect, useState, type ReactNode } from 'react';
import { autoMissing } from '../components/checklistAuto';
import { useChecklist, usePhone } from '../components/useChecklist';
import {
  active, answerWord, AUTO_SOURCE, markRestOk, PAVE_LISTS,
  type Answer, type AutoKey, type AutoValue, type ChecklistData, type ChecklistResult, type ItemStatus, type ListId,
} from '../lib/checklist';

export interface ChecklistContext {
  auto: Partial<Record<AutoKey, AutoValue>>;
  hasAircraft: boolean;
  hasBriefing: boolean;
  /** "KADS → KTYR · N101RU" */
  label: string;
}

type Update = (change: (d: ChecklistData) => ChecklistData) => void;

const ICON = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true, viewBox: '0 0 24 24' };
const Check = ({ s = 18 }) => <svg {...ICON} width={s} height={s} strokeWidth={3}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
const Warn = ({ s = 18 }) => <svg {...ICON} width={s} height={s} strokeWidth={2.6}><path d="M12 3.5L2.8 19.5h18.4z" /><path d="M12 10v4" /><path d="M12 17v.2" /></svg>;
const Cross = ({ s = 18 }) => <svg {...ICON} width={s} height={s} strokeWidth={3}><path d="M6 6l12 12M18 6L6 18" /></svg>;
const MARK: Record<Answer, string> = { go: '✓', ca: '!', ng: '✕' };

const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null);

// ---------- Changing answers ----------

/** Tapping an answer. Tapping it again clears it. On an auto item, choosing the auto answer removes your override. */
function setAnswer(update: Update, s: ItemStatus, v: Answer) {
  update((d) => {
    const cur = d.answers[s.item.id] ?? {};
    let answer: Answer | undefined = v;
    if (cur.answer === v) answer = undefined;
    else if (s.item.auto && s.auto?.answer === v) answer = undefined;
    return { ...d, answers: { ...d.answers, [s.item.id]: { ...cur, answer } } };
  });
}

function setNote(update: Update, id: string, note: string) {
  update((d) => ({ ...d, answers: { ...d.answers, [id]: { ...d.answers[id], note } } }));
}

function clearList(update: Update, which: 'imsafe' | 'all') {
  update((d) => {
    if (which === 'all') return { ...d, answers: {}, cancelBy: '' };
    const answers = { ...d.answers };
    for (const i of d.items) if (i.list === 'imsafe') delete answers[i.id];
    return { ...d, answers };
  });
}

// ---------- Small pieces ----------

function AnswerButtons({ s, update, size = 18 }: { s: ItemStatus; update: Update; size?: number }) {
  const l = s.item.list;
  return (
    <span style={{ display: 'flex', gap: 4, flex: 'none' }} role="group" aria-label={s.item.title}>
      {(['go', 'ca', 'ng'] as Answer[]).map((v) => (
        <button
          key={v}
          type="button"
          className={`tb ${s.answer === v ? `on-${v}` : ''}`}
          aria-pressed={s.answer === v}
          aria-label={answerWord(l, v)}
          title={answerWord(l, v)}
          onClick={() => setAnswer(update, s, v)}
        >
          {v === 'go' ? <Check s={size} /> : v === 'ca' ? <Warn s={size} /> : <Cross s={size} />}
        </button>
      ))}
    </span>
  );
}

/** "From W&B" tag, the value it found, and your override. */
function AutoLine({ s, ctx, update }: { s: ItemStatus; ctx: ChecklistContext; update: Update }) {
  const key = s.item.auto;
  if (!key) return null;
  const overridden = s.by === 'override';
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
      <span className="ai" style={{ height: 22, fontSize: 10 }}>{AUTO_SOURCE[key]}{overridden ? ': overridden' : ''}</span>
      {s.auto
        ? <span className={`t-sm ${overridden ? 'auto-was' : 'mut'}`}>{overridden ? `Auto said ${answerWord(s.item.list, s.auto.answer)}: ` : ''}{s.auto.value}</span>
        : <span className="t-sm mut">{autoMissing(key, ctx.hasAircraft, ctx.hasBriefing)}</span>}
      {overridden && s.auto && (
        <button type="button" className="btn btn-g btn-sm" style={{ minHeight: 32, padding: 0 }} onClick={() => update((d) => ({ ...d, answers: { ...d.answers, [s.item.id]: { ...d.answers[s.item.id], answer: undefined } } }))}>
          Use auto
        </button>
      )}
    </span>
  );
}

function NoteField({ s, update, open }: { s: ItemStatus; update: Update; open?: boolean }) {
  const [show, setShow] = useState(open || !!s.note);
  const mustSay = s.by === 'override';
  if (!show && !mustSay) {
    return <button type="button" className="btn btn-g btn-sm" style={{ minHeight: 32, padding: 0, alignSelf: 'flex-start' }} onClick={() => setShow(true)}>Add note</button>;
  }
  return (
    <input
      className="inp"
      style={{ minHeight: 40, fontSize: 15 }}
      value={s.note}
      placeholder={mustSay ? 'Why did you change it?' : 'Note (optional)'}
      aria-label={`Note for ${s.item.title}`}
      onChange={(e) => setNote(update, s.item.id, e.target.value)}
    />
  );
}

function ItemRow({ s, ctx, update }: { s: ItemStatus; ctx: ChecklistContext; update: Update }) {
  return (
    <li className="cl-row">
      {s.item.list === 'imsafe' && <span style={{ fontSize: 28, fontWeight: 800, width: 28, color: 'var(--ac)', alignSelf: 'flex-start' }}>{s.item.letter}</span>}
      <span style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 0 }}>
        <span style={{ fontWeight: 700 }}>{s.item.title}</span>
        <span className="t-sm mut">{s.item.prompt}</span>
        <AutoLine s={s} ctx={ctx} update={update} />
        <NoteField s={s} update={update} />
      </span>
      <AnswerButtons s={s} update={update} />
    </li>
  );
}

function CancelBy({ data, update }: { data: ChecklistData; update: Update }) {
  return (
    <div className="well" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
      <label htmlFor="cancel-by" style={{ fontWeight: 700 }}>Set your personal cancel deadline</label>
      <span className="t-sm mut">If you’re not airborne by this time, you cancel. Decide now, before the pressure builds.</span>
      <input id="cancel-by" type="time" className="inp num" style={{ maxWidth: 180 }} value={data.cancelBy} onChange={(e) => update((d) => ({ ...d, cancelBy: e.target.value }))} />
    </div>
  );
}

const SUM = {
  GO: ['st-go', 'GO', 'Every item is clear.'],
  CAUTION: ['st-ca', 'CAUTION', ''],
  'NO-GO': ['st-ng', 'NO-GO', ''],
  INCOMPLETE: ['st-ca', 'CHECKLIST INCOMPLETE', ''],
} as const;

function sumLine(r: ChecklistResult, limit: number): string {
  const parts: string[] = [];
  if (r.noGos) parts.push(`${r.noGos} item${r.noGos > 1 ? 's' : ''} marked no-go / not fit`);
  if (r.concerns) parts.push(`${r.concerns} concern${r.concerns > 1 ? 's' : ''} (NO-GO at ${limit})`);
  if (r.imsafe.stale) parts.push('IMSAFE needs redoing');
  if (r.unanswered) parts.push(`${r.unanswered} still unanswered`);
  return parts.length ? `${parts.join(' · ')}.` : SUM[r.level][2];
}

function SummaryBanner({ r, data }: { r: ChecklistResult; data: ChecklistData }) {
  const [cls, word] = SUM[r.level];
  return (
    <section className={`banner ${cls}`} aria-live="polite" style={{ padding: '18px 22px', alignItems: 'center', flexWrap: 'wrap', gap: '10px 24px' }}>
      <span style={{ fontSize: r.level === 'INCOMPLETE' ? 26 : 38, lineHeight: 1, fontWeight: 800, letterSpacing: '.02em' }}>{word}</span>
      <span style={{ fontWeight: 600, fontSize: 17, flex: '1 1 260px' }}>{sumLine(r, data.settings.concernsForNoGo)}</span>
      <span className="t-sm" style={{ fontWeight: 700, background: 'var(--sf)', color: 'var(--tx)', padding: '6px 12px', borderRadius: 8 }}>
        IMSAFE {r.imsafe.answered} of {r.imsafe.total} · PAVE {r.pave.answered} of {r.pave.total}
      </span>
    </section>
  );
}

function Stamps({ r, data }: { r: ChecklistResult; data: ChecklistData }) {
  const ims = time(r.imsafe.completedAt);
  const pave = time(data.paveCompletedAt);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {r.imsafe.stale && (
        <p className="c-ca" style={{ fontWeight: 800 }} role="alert">
          IMSAFE was done {Math.floor(r.imsafe.ageHours!)} h ago, more than your {data.settings.imsafeMaxAgeHours} h limit: redo it.
        </p>
      )}
      <p className="t-sm mut">
        {ims ? `IMSAFE completed ${ims}` : 'IMSAFE not finished'} · {pave && r.pave.answered === r.pave.total ? `PAVE completed ${pave}` : 'PAVE not finished'}
        {data.cancelBy ? ` · Cancel deadline ${data.cancelBy}` : ''}
      </p>
    </div>
  );
}

// ---------- Desktop: one page ----------

function Desktop({ data, r, ctx, update }: { data: ChecklistData; r: ChecklistResult; ctx: ChecklistContext; update: Update }) {
  const ims = r.statuses.filter((s) => s.item.list === 'imsafe');
  return (
    <div className="content" style={{ maxWidth: 1440 }}>
      <div className="page-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <h1 className="t-h1">Risk checklists</h1>
          <span className="t-sm mut">{ctx.label ? `${ctx.label} · ` : ''}items with a tag fill themselves in from your briefing</span>
        </div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-s" onClick={() => update((d) => markRestOk(d, ctx.auto, new Date().toISOString()))}>Mark the rest OK</button>
          <button type="button" className="btn btn-s" onClick={() => clearList(update, 'imsafe')}>Redo IMSAFE</button>
          <button type="button" className="btn btn-s" onClick={() => confirm('Clear every answer and note?') && clearList(update, 'all')}>Start over</button>
        </div>
      </div>
      <SummaryBanner r={r} data={data} />
      <Stamps r={r} data={data} />
      <div className="cl-cols">
        <section className="card cl-ims" aria-labelledby="ims-h" style={{ padding: '20px 20px 8px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', padding: '0 4px 6px' }}>
            <h2 id="ims-h" style={{ fontSize: 22, fontWeight: 800, letterSpacing: '.06em' }}>IMSAFE</h2>
            <span className="t-sm mut">Personal fitness</span>
          </div>
          <ul>{ims.map((s) => <ItemRow key={s.item.id} s={s} ctx={ctx} update={update} />)}</ul>
        </section>
        <div className="cl-pave">
          {PAVE_LISTS.map((l) => (
            <section key={l.id} className="card" style={{ padding: '20px 20px 8px' }} aria-label={l.name}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, padding: '0 4px 6px' }}>
                <span style={{ fontSize: 30, fontWeight: 800, color: 'var(--ac)', lineHeight: 1 }}>{l.letter}</span>
                <h2 className="t-h3">{l.name}</h2>
              </div>
              <ul>{r.statuses.filter((s) => s.item.list === l.id).map((s) => <ItemRow key={s.item.id} s={s} ctx={ctx} update={update} />)}</ul>
              {l.id === 'E' && <CancelBy data={data} update={update} />}
            </section>
          ))}
        </div>
      </div>
      <p className="t-sm mut">On a phone the same checklists run one question per screen. Change the items and thresholds in Settings.</p>
    </div>
  );
}

// ---------- Phone: one question per screen ----------

type Step = { kind: 'ims'; id: string } | { kind: 'pave'; list: ListId } | { kind: 'summary' };

function phoneSteps(data: ChecklistData): Step[] {
  return [
    ...active(data.items).filter((i) => i.list === 'imsafe').map((i) => ({ kind: 'ims', id: i.id }) as Step),
    ...PAVE_LISTS.map((l) => ({ kind: 'pave', list: l.id }) as Step),
    { kind: 'summary' },
  ];
}

/** Where to start: the first thing still unanswered. */
function firstOpen(steps: Step[], r: ChecklistResult): number {
  const i = steps.findIndex((st) =>
    st.kind === 'ims' ? !r.statuses.find((s) => s.item.id === st.id)?.answer || r.imsafe.stale
      : st.kind === 'pave' ? r.statuses.some((s) => s.item.list === st.list && !s.answer) : false);
  return i < 0 ? steps.length - 1 : i;
}

function Phone({ data, r, ctx, update, onDone }: { data: ChecklistData; r: ChecklistResult; ctx: ChecklistContext; update: Update; onDone: () => void }) {
  const steps = phoneSteps(data);
  const [i, setI] = useState(() => firstOpen(steps, r));
  const at = Math.min(i, steps.length - 1);
  const step = steps[at];
  const go = (n: number) => { setI(Math.max(0, Math.min(steps.length - 1, n))); window.scrollTo(0, 0); };
  const imsSteps = steps.filter((s) => s.kind === 'ims') as { kind: 'ims'; id: string }[];
  const firstPave = imsSteps.length;
  const byId = (id: string) => r.statuses.find((s) => s.item.id === id)!;

  const header = (title: string, sub: string) => (
    <header style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
        <h1 style={{ fontSize: 22, fontWeight: 800, letterSpacing: '.04em' }}>{title}</h1>
        <span className="t-sm mut">{sub}</span>
      </div>
      {step.kind !== 'summary' && <button type="button" className="btn btn-g btn-sm" onClick={() => go(steps.length - 1)}>Summary</button>}
    </header>
  );

  let body;
  if (step.kind === 'ims') {
    const s = byId(step.id);
    const n = imsSteps.findIndex((x) => x.id === step.id);
    const pick = (v: Answer) => {
      update((d) => ({ ...d, answers: { ...d.answers, [s.item.id]: { ...d.answers[s.item.id], answer: v } } }));
      go(at + 1);
    };
    const BIG: [Answer, string, ReactNode][] = [['go', 'Fit', <Check s={28} />], ['ca', 'Some concern', <Warn s={28} />], ['ng', 'Not fit to fly', <Cross s={28} />]];
    body = (
      <>
        {header('IMSAFE', `Step ${n + 1} of ${imsSteps.length} · personal fitness`)}
        <nav className="pg-strip" aria-label="IMSAFE progress">
          {imsSteps.map((x, k) => {
            const a = byId(x.id).answer;
            return (
              <button key={x.id} type="button" className={`pg ${a ? `ti-${a}` : ''} ${x.id === step.id ? 'cur' : ''}`} aria-label={`${byId(x.id).item.title}: ${a ? answerWord('imsafe', a) : 'not answered'}`} onClick={() => go(k)}>
                <span>{byId(x.id).item.letter}</span><span style={{ fontSize: 12 }}>{a ? MARK[a] : ''}</span>
              </button>
            );
          })}
        </nav>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minHeight: 220 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 14 }}>
            <span style={{ fontSize: 96, lineHeight: 0.9, fontWeight: 800, color: 'var(--ac)' }}>{s.item.letter}</span>
            <span className="t-h1" style={{ fontSize: 32 }}>{s.item.title}</span>
          </div>
          <p style={{ fontSize: 24, lineHeight: '31px', fontWeight: 600 }}>{s.item.prompt}</p>
          {s.item.help && <p className="t-bodyl mut">{s.item.help}</p>}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {BIG.map(([v, label, icon]) => (
            <button key={v} type="button" className={`ans c-${v} ${s.answer === v ? `on-${v}` : ''}`} aria-pressed={s.answer === v} onClick={() => pick(v)}>
              {icon}<span style={{ color: 'var(--tx)' }}>{label}</span>
            </button>
          ))}
        </div>
        <NoteField key={s.item.id} s={s} update={update} />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <button type="button" className="btn btn-g" disabled={at === 0} onClick={() => go(at - 1)}>← Previous</button>
          <span className="t-sm mut">One tap answers and moves on</span>
        </div>
      </>
    );
  } else if (step.kind === 'pave') {
    const n = at - firstPave;
    const l = PAVE_LISTS[n];
    const list = r.statuses.filter((s) => s.item.list === l.id);
    body = (
      <>
        {header('PAVE', `Step ${n + 1} of 4${ctx.label ? ` · ${ctx.label}` : ''}`)}
        <nav className="pg-strip" aria-label="PAVE progress">
          {PAVE_LISTS.map((p, k) => {
            const xs = r.statuses.filter((s) => s.item.list === p.id);
            const w: Answer | null = xs.some((s) => s.answer === 'ng') ? 'ng' : xs.some((s) => s.answer === 'ca') ? 'ca' : xs.every((s) => s.answer) ? 'go' : null;
            return (
              <button key={p.id} type="button" className={`pg ${w ? `ti-${w}` : ''} ${k === n ? 'cur' : ''}`} aria-label={`${p.name}: ${w ? answerWord('P', w) : 'not finished'}`} onClick={() => go(firstPave + k)}>
                <span>{p.letter}</span><span style={{ fontSize: 12 }}>{w ? MARK[w] : ''}</span>
              </button>
            );
          })}
        </nav>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
          <span style={{ fontSize: 64, lineHeight: 0.9, fontWeight: 800, color: 'var(--ac)' }}>{l.letter}</span>
          <span className="t-h1" style={{ fontSize: 30 }}>{l.name}</span>
        </div>
        <ul className="card" style={{ padding: '0 14px' }}>
          {list.map((s) => <ItemRow key={s.item.id} s={s} ctx={ctx} update={update} />)}
        </ul>
        {l.id === 'E' && <CancelBy data={data} update={update} />}
        <button type="button" className="btn btn-p btn-lg" style={{ width: '100%', minHeight: 60 }} onClick={() => go(at + 1)}>
          {n < 3 ? `Next: ${PAVE_LISTS[n + 1].name}` : 'Finish'}
        </button>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <button type="button" className="btn btn-g" onClick={() => go(at - 1)}>← Previous</button>
          <button type="button" className="btn btn-s btn-sm" onClick={() => update((d) => markRestOk(d, ctx.auto, new Date().toISOString(), l.id))}>Mark the rest OK</button>
        </div>
      </>
    );
  } else {
    const flagged = r.statuses.filter((s) => s.answer === 'ca' || s.answer === 'ng');
    const open = r.statuses.filter((s) => !s.answer);
    const jump = (s: ItemStatus) => go(s.item.list === 'imsafe' ? imsSteps.findIndex((x) => x.id === s.item.id) : firstPave + PAVE_LISTS.findIndex((p) => p.id === s.item.list));
    const row = (s: ItemStatus) => (
      <li key={s.item.id}>
        <button type="button" onClick={() => jump(s)} style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 56, width: '100%', background: 'none', border: 0, borderBottom: '1px solid var(--bd)', textAlign: 'left', cursor: 'pointer', padding: 0 }}>
          <span style={{ fontWeight: 800, fontSize: 18, width: 24, color: 'var(--ac)' }}>{s.item.list === 'imsafe' ? s.item.letter : s.item.list}</span>
          <span style={{ flex: 1, fontWeight: 600 }}>{s.item.title}{s.note ? <span className="t-sm mut" style={{ display: 'block', fontWeight: 400 }}>{s.note}</span> : null}</span>
          <span className={s.answer ? `c-${s.answer}` : 'mut'} style={{ fontWeight: 800, fontSize: 12, letterSpacing: '.07em', textTransform: 'uppercase' }}>{s.answer ? answerWord(s.item.list, s.answer) : 'Open'}</span>
        </button>
      </li>
    );
    body = (
      <>
        {header('Summary', 'PAVE and IMSAFE')}
        <SummaryBanner r={r} data={data} />
        <Stamps r={r} data={data} />
        <ul className="card" style={{ padding: '0 16px' }}>
          {flagged.length || open.length ? [...flagged, ...open].map(row) : <li style={{ minHeight: 56, display: 'flex', alignItems: 'center', fontWeight: 600 }}>✓ Nothing flagged</li>}
        </ul>
        <button type="button" className="btn btn-p btn-lg" style={{ width: '100%' }} onClick={onDone}>Back to briefing</button>
        <button type="button" className="btn btn-s" style={{ width: '100%' }} onClick={() => { clearList(update, 'imsafe'); go(0); }}>Redo IMSAFE</button>
        <button type="button" className="btn btn-s" style={{ width: '100%' }} onClick={() => { if (confirm('Clear every answer and note?')) { clearList(update, 'all'); go(0); } }}>Start over</button>
      </>
    );
  }
  return <div className="content" style={{ gap: 18 }}>{body}</div>;
}

export function ChecklistPage({ ctx, visible, onDone }: { ctx: ChecklistContext; visible: boolean; onDone: () => void }) {
  const { data, result, update } = useChecklist(ctx.auto);
  const phone = usePhone();
  // Start the phone flow fresh (at the first open item) each time the tab is opened.
  const [visit, setVisit] = useState(0);
  useEffect(() => { if (visible) setVisit((v) => v + 1); }, [visible]);
  if (!data || !result) return <div className="content"><p className="mut">Loading…</p></div>;
  return phone
    ? <Phone key={visit} data={data} r={result} ctx={ctx} update={update} onDone={onDone} />
    : <Desktop data={data} r={result} ctx={ctx} update={update} />;
}

