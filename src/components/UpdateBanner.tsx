// Runup for Windows: when the app opens, it asks GitHub whether there's a newer version.
// If there is, this banner offers to install it (the app then restarts by itself).
import { useEffect, useState } from 'react';
import type { Available } from '../desktop/updates';

type State = { kind: 'none' } | { kind: 'available'; a: Available } | { kind: 'installing'; a: Available; pct: number } | { kind: 'failed'; a: Available; why: string } | { kind: 'later' };

export function UpdateBanner() {
  const [state, setState] = useState<State>({ kind: 'none' });
  useEffect(() => {
    let live = true;
    // A few seconds after opening, so it doesn't slow down the start.
    const t = setTimeout(() => {
      import('../desktop/updates').then((u) => u.findUpdate()).then((a) => { if (live && a) setState({ kind: 'available', a }); }, () => undefined);
    }, 4000);
    return () => { live = false; clearTimeout(t); };
  }, []);

  if (state.kind === 'none' || state.kind === 'later') return null;
  const install = async () => {
    const a = state.a;
    setState({ kind: 'installing', a, pct: 0 });
    try {
      const u = await import('../desktop/updates');
      await u.installUpdate(a, (pct) => setState({ kind: 'installing', a, pct }));
    } catch (e) {
      setState({ kind: 'failed', a, why: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <div className="card" role="status" style={{ margin: '16px 32px 0', padding: '12px 16px', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        <span style={{ fontWeight: 700 }}>Runup {state.a.version} is available (you have {__APP_VERSION__}).</span>
        {state.kind === 'available' && state.a.notes && <span className="t-sm mut" style={{ whiteSpace: 'pre-line' }}>{state.a.notes.slice(0, 400)}</span>}
        {state.kind === 'installing' && <span className="t-sm mut">Downloading… {state.pct}%. Runup restarts by itself when it’s done.</span>}
        {state.kind === 'failed' && <span className="t-sm c-ng">The update didn’t install: {state.why}</span>}
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        {state.kind !== 'installing' && <button type="button" className="btn btn-p btn-sm" onClick={() => void install()}>{state.kind === 'failed' ? 'Try again' : 'Update now'}</button>}
        {state.kind !== 'installing' && <button type="button" className="btn btn-s btn-sm" onClick={() => setState({ kind: 'later' })}>Later</button>}
      </div>
    </div>
  );
}
