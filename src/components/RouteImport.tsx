// "Import route" on the briefing form: a ForeFlight .fpl file (picked, or dropped anywhere on
// the window), or route text pasted in. Fills From, To and Via; what came in is said below.
import { useEffect, useRef, useState } from 'react';
import { allAirways } from '../lib/airways';
import { decodeText, parseRouteFile, parseRouteText, type ImportedRoute } from '../lib/flightPlanImport';

type Note = { ok: true; text: string; warnings: string[]; info: string[] } | { ok: false; text: string };

export function RouteImport({ onImport }: { onImport: (r: ImportedRoute) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState('');
  const [note, setNote] = useState<Note | null>(null);
  const [dragging, setDragging] = useState(false);

  const use = (r: ImportedRoute, where: string) => {
    onImport(r);
    const n = r.via.length;
    setNote({ ok: true, text: `Imported ${r.from} → ${r.to}${n ? ` with ${n} waypoint${n === 1 ? '' : 's'}` : ', direct'} from ${where}. Check the waypoints below before you run the briefing.`, warnings: r.warnings, info: r.info ?? [] });
  };
  const fail = (e: unknown) => setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });

  async function readFile(file: File) {
    try {
      if (file.size > 2_000_000) throw new Error('That file is too big to be a flight plan.');
      use(parseRouteFile(file.name, decodeText(new Uint8Array(await file.arrayBuffer())), await allAirways()), file.name);
      setPasting(false);
    } catch (e) {
      fail(e);
    }
  }

  // Drop a .fpl file anywhere on the window while the briefing is open.
  const readRef = useRef(readFile);
  readRef.current = readFile;
  useEffect(() => {
    const hasFile = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const over = (e: DragEvent) => { if (hasFile(e)) { e.preventDefault(); setDragging(true); } };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
    const drop = (e: DragEvent) => {
      if (!hasFile(e)) return;
      e.preventDefault();
      setDragging(false);
      const f = e.dataTransfer?.files[0];
      if (f) void readRef.current(f);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  const usePasted = async () => {
    try {
      use(parseRouteText(pasted, await allAirways()), 'the pasted route');
      setPasting(false);
      setPasted('');
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div className="route-import" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" className="btn btn-s btn-sm" onClick={() => fileRef.current?.click()}>Import ForeFlight route (.fpl)</button>
        <button type="button" className="btn btn-s btn-sm" aria-expanded={pasting} onClick={() => { setPasting(!pasting); setNote(null); }}>Paste a route</button>
        <span className="t-sm mut">{dragging ? 'Drop the .fpl file to import it.' : 'or drop a .fpl file on this window'}</span>
        <input
          ref={fileRef}
          type="file"
          accept=".fpl,.xml,.txt"
          aria-label="Flight plan file"
          style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void readFile(f); }}
        />
      </div>
      {pasting && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label className="fld-l" htmlFor="paste-route">Route <span className="mut" style={{ fontWeight: 500, textTransform: 'none', letterSpacing: 0 }}>(departure, waypoints, destination, e.g. KTPL CWK ACT KDAL)</span></label>
          <textarea
            id="paste-route"
            className="inp inp-icao"
            style={{ minHeight: 72, fontSize: 16, padding: 10 }}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void usePasted(); } }}
            placeholder="KTPL DCT CWK V17 ACT DCT KDAL"
            autoComplete="off"
            spellCheck={false}
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-p btn-sm" disabled={!pasted.trim()} onClick={() => void usePasted()}>Use this route</button>
            <button type="button" className="btn btn-g btn-sm" onClick={() => { setPasting(false); setPasted(''); }}>Cancel</button>
          </div>
        </div>
      )}
      {note && (
        <div role="status" className="t-sm" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className={note.ok ? '' : 'c-ng'} style={{ fontWeight: 700 }}>{note.ok ? '✓ ' : ''}{note.text}</span>
          {note.ok && note.info.map((w) => <span key={w}>{w}</span>)}
          {note.ok && note.warnings.map((w) => <span key={w} className="c-ca">⚠ {w}</span>)}
        </div>
      )}
    </div>
  );
}
