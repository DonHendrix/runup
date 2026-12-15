// The Aircraft tab: list of profiles, add/edit/delete, and backup.
import { useRef, useState } from 'react';
import { useAircraftList } from '../components/AircraftPicker';
import { blankProfile, emptyArm, type AircraftProfile } from '../lib/aircraft';
import { applyUpdate, deleteAircraft, exportAll, importAll, isUpdateFile, parseBackup, previewUpdate, type ImportSummary } from '../lib/aircraftStore';
import { AircraftEditor } from './AircraftEditor';

/** Saves text as a file in Downloads. */
function downloadJson(text: string, name: string) {
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

const lb = (n: number) => `${Math.round(n).toLocaleString('en-US')} lb`;

/** "Saved in the database: N101RU 1,736.28 lb / 74,209.14 lb-in ✓ …" */
function importReport(r: ImportSummary, how: string): { ok: boolean; text: string } {
  const bad = r.check.filter((c) => !c.matches);
  const rows = r.check.map((c) => `${c.tailNumber} ${c.emptyWeight.toLocaleString('en-US', { maximumFractionDigits: 4 })} lb / ${c.emptyMoment.toLocaleString('en-US', { maximumFractionDigits: 4 })} lb-in${c.matches ? ' ✓' : ' ✗ DIFFERENT'}`);
  return {
    ok: !bad.length,
    text: `Imported ${r.aircraft} aircraft and ${r.loadings} saved loadings (${how}). Read back from the database, empty weight / moment: ${rows.join(' · ')}${bad.length ? `. ${bad.length} did NOT match the file: don’t delete your backup.` : '. All match the file.'}`,
  };
}

export function AircraftPage({ onOpenWb }: { onOpenWb: (aircraftId: string) => void }) {
  const aircraft = useAircraftList();
  const [editing, setEditing] = useState<{ profile: AircraftProfile; isNew: boolean } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  if (editing) {
    return <AircraftEditor initial={editing.profile} isNew={editing.isNew} onDone={() => setEditing(null)} />;
  }

  async function doExport() {
    downloadJson(await exportAll(), `runup-backup-${new Date().toISOString().slice(0, 10)}.json`);
  }

  async function doImport(file: File) {
    try {
      const text = await file.text();
      if (isUpdateFile(text)) {
        const preview = await previewUpdate(text); // checks it before asking anything
        const lines = preview.map((p) => `${p.tailNumber}: ${p.fields.join(', ')}`).join('\n');
        const skipped = preview.flatMap((p) => p.ignored);
        const ok = window.confirm(
          `This adds data to aircraft you already have:\n\n${lines}\n\nEmpty weight and moment are NOT changed.${skipped.length ? `\n(Skipped from the file: ${[...new Set(skipped)].join(', ')})` : ''}\nSaved loadings carry over.\n\nOK to update?`,
        );
        if (!ok) return;
        await applyUpdate(text);
        setMessage({ ok: true, text: `Updated ${preview.map((p) => p.tailNumber).join(', ')}. Empty weight and moment were not changed.` });
        return;
      }
      const parsed = parseBackup(text); // check it before asking anything
      // Merging is the safe choice, so it's what OK does. Replacing everything needs a second, explicit yes.
      let replace = false;
      if (aircraft.length > 0) {
        const tails = parsed.aircraft.map((a) => a.tailNumber).join(', ');
        const merge = window.confirm(
          `This file has ${parsed.aircraft.length} aircraft: ${tails}.\n\nOK = ADD them. Aircraft with the same tail number are replaced by the file's version; all others are kept.\nCancel = more choices.`,
        );
        if (!merge) {
          replace = window.confirm(`Delete ALL ${aircraft.length} aircraft you have now and keep only the ${parsed.aircraft.length} in this file?\n\nOK = replace everything. Cancel = don't import.`);
          if (!replace) return;
        }
      }
      const r = await importAll(text, replace ? 'replace' : 'merge');
      setMessage(importReport(r, replace ? 'replaced' : 'merged'));
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  async function doDelete(a: AircraftProfile) {
    if (window.confirm(`Delete ${a.tailNumber} and its saved loadings? This can’t be undone (unless you exported a backup).`)) {
      try {
        await deleteAircraft(a.id);
      } catch (e) {
        setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  return (
    <div className="content">
      <div className="page-head">
        <div>
          <h1 className="t-h1">Aircraft</h1>
          <p className="t-sm mut">{aircraft.length} {aircraft.length === 1 ? 'profile' : 'profiles'} · saved on this PC</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-s" onClick={() => fileRef.current?.click()}>Import</button>
          <button type="button" className="btn btn-s" onClick={doExport} disabled={!aircraft.length}>Export</button>
          <button type="button" className="btn btn-p" onClick={() => setEditing({ profile: blankProfile(), isNew: true })}>Add aircraft</button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void doImport(f); e.target.value = ''; }} />
        </div>
      </div>

      {message && (
        <div className={`card ${message.ok ? '' : 'error'}`} role="status" style={{ padding: 14, borderLeft: `6px solid var(--${message.ok ? 'go' : 'ng'})` }}>
          {message.text}
        </div>
      )}

      <div className="ac-grid">
        {aircraft.map((a) => {
          const fuel = a.fuelTanks.reduce((s, t) => s + t.usableGal, 0);
          return (
            <article key={a.id} className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <span className="num" style={{ fontSize: 28, fontWeight: 700, lineHeight: 1.1, display: 'block' }}>{a.tailNumber}</span>
                <span style={{ fontWeight: 600 }}>{a.makeModel || 'Make/model not set'}</span>
                <span className="t-sm mut" style={{ display: 'block', marginTop: 2 }}>
                  {a.wbVerified ? `W&B data verified ${a.wbVerified.on}` : 'W&B data not marked verified'}
                </span>
              </div>
              <dl className="facts">
                <div><dt className="lbl">Max takeoff</dt><dd className="num">{lb(a.maxTakeoffWeight)}</dd></div>
                <div><dt className="lbl">Empty weight</dt><dd className="num">{lb(a.emptyWeight)} @ {emptyArm(a).toFixed(2)}</dd></div>
                <div><dt className="lbl">Usable fuel</dt><dd className="num">{fuel} gal</dd></div>
                <div><dt className="lbl">Useful load</dt><dd className="num">{lb(a.maxTakeoffWeight - a.emptyWeight)}</dd></div>
              </dl>
              {a.speeds.length > 0 && (
                <p className="t-sm num">{a.speeds.map((v) => `${v.name} ${v.kias}`).join(' · ')} <span className="mut">KIAS</span></p>
              )}
              {a.notes && <p className="t-sm mut" style={{ whiteSpace: 'pre-wrap' }}>{a.notes}</p>}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 'auto' }}>
                <button type="button" className="btn btn-p btn-sm" onClick={() => onOpenWb(a.id)}>Weight &amp; balance</button>
                <button type="button" className="btn btn-s btn-sm" onClick={() => setEditing({ profile: structuredClone(a), isNew: false })}>Edit</button>
                <button type="button" className="btn btn-d btn-sm" onClick={() => void doDelete(a)}>Delete</button>
              </div>
            </article>
          );
        })}
        <button type="button" className="ac-add" onClick={() => setEditing({ profile: blankProfile(), isNew: true })}>
          <span style={{ fontWeight: 700, fontSize: 18, color: 'var(--tx)' }}>Add aircraft</span>
          <span className="t-sm">Enter it from the POH and the aircraft’s W&amp;B record, or use Import to load a backup file.</span>
        </button>
      </div>
    </div>
  );
}
