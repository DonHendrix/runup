import type { Verdict } from '../lib/verdict';

const STYLE = {
  GO: { cls: 'st-go', summary: 'All checks are within your minimums' },
  CAUTION: { cls: 'st-ca', summary: 'Within minimums, but close to a limit or forecast to get worse' },
  'NO-GO': { cls: 'st-ng', summary: 'Something is outside your minimums, the aircraft’s limits or your checklist' },
  INCOMPLETE: { cls: 'st-ca', summary: 'Weather and aircraft look fine, but your PAVE / IMSAFE checklist isn’t finished' },
} as const;

function BigIcon({ level }: { level: Verdict['level'] }) {
  const common = { width: 52, height: 52, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true, className: 'icon' };
  if (level === 'GO') return <svg {...common}><circle cx="12" cy="12" r="9.5" /><path d="M7.5 12.5l3 3L16.5 9" /></svg>;
  if (level === 'CAUTION' || level === 'INCOMPLETE') return <svg {...common}><path d="M12 3L2.5 20h19z" /><path d="M12 10v4.5" /><path d="M12 17.3v.2" /></svg>;
  return <svg {...common}><path d="M8.3 2.5h7.4l5.8 5.8v7.4l-5.8 5.8H8.3l-5.8-5.8V8.3z" /><path d="M9 9l6 6M15 9l-6 6" /></svg>;
}

function SmallIcon({ fail }: { fail: boolean }) {
  const common = { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  return fail
    ? <svg {...common}><path d="M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3z" /><path d="M9 9l6 6M15 9l-6 6" /></svg>
    : <svg {...common}><path d="M12 3.5L2.8 19.5h18.4z" /><path d="M12 10v4" /><path d="M12 17v.2" /></svg>;
}

export function VerdictBanner({ verdict, onOpenChecklist, checklistNote }: { verdict: Verdict; onOpenChecklist?: () => void; checklistNote?: string }) {
  const s = STYLE[verdict.level];
  return (
    <section className={`banner ${s.cls}`} aria-live="polite" aria-label="Briefing result" style={{ flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <BigIcon level={verdict.level} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span className="t-display" style={{ fontSize: verdict.level === 'INCOMPLETE' ? 32 : 46 }}>{verdict.level === 'INCOMPLETE' ? 'CHECKLIST INCOMPLETE' : verdict.level}</span>
          <span style={{ fontWeight: 600 }}>{s.summary}</span>
        </div>
      </div>

      {(verdict.findings.length > 0 || !!checklistNote) && (
        <ul className="findings">
          {verdict.findings.map((f, i) => (
            <li key={i}>
              <span className={f.level === 'fail' ? 'c-ng' : 'c-ca'} style={{ paddingTop: 2 }}>
                <SmallIcon fail={f.level === 'fail'} />
              </span>
              <span style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ fontWeight: 700 }}>
                  <span className="sr-only">{f.level === 'fail' ? 'Fails: ' : 'Caution: '}</span>
                  {f.title}
                </span>
                <span className="t-sm mut">{f.detail}</span>
              </span>
            </li>
          ))}
          <li className="t-sm" style={{ borderTop: '1px solid var(--bd)', paddingTop: 10 }}>
            <span className="c-go" style={{ fontWeight: 700 }}>{verdict.passed} of {verdict.checked}</span>
            <span className="mut"> current checks passed cleanly</span>
          </li>
          {(checklistNote || onOpenChecklist) && (
            <li className="t-sm" style={{ alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
              <span className="mut">{checklistNote}</span>
              {onOpenChecklist && <button type="button" className="btn btn-s btn-sm" onClick={onOpenChecklist}>Open checklist</button>}
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
