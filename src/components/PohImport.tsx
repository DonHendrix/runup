// "Import from POH PDF" in the aircraft editor.
//
//   1. Pick the parts of the POH to import, and choose a PDF. It is read here in the browser.
//   2. Claude suggests the pages for each part; you confirm or change them.
//   3. Claude copies the numbers off those pages, one part at a time.
//   4. You check every number next to the page, fix any, and tick Verified.
//      Only verified parts can be copied into the aircraft profile.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AircraftProfile } from '../lib/aircraft';
import { looksScanned, openPdf, pageTexts, renderPage, trimTexts, type Pdf } from '../lib/pdfPages';
import {
  applyVerified, cellKey, CRUISE_CHUNK, mergeCruise, deleteDraft, draftSections, editSection, extractPages, GRID_TABLES, intentionalBlank, listDrafts,
  newDraft, saveDraft, scanPdf, sectionList, verifyBlockers, withSection,
} from '../lib/pohImport';
import {
  NOT_IN_POH, POH_SECTIONS, POH_SECTION_HINT, POH_SECTION_LABEL,
  type ClimbExtract, type ClimbTfdExtract, type CruiseExtract, type DistanceExtract, type EnvelopeExtract, type GridTable, type LimitsExtract, type LoadingExtract,
  type PohCorrection, type PohDraft, type PohDraftSection, type PohGrid, type PohPagePick, type PohPoint, type PohSection, type PohValue,
} from '../lib/pohTypes';
import { EnvelopeChart } from './EnvelopeChart';

const MAX_PAGES = 10; // pages sent for one part
/** The cruise table can run over many pages (one or two per altitude); they're read a few at a time. */
const maxPages = (s: PohSection) => (s === 'cruise' ? 16 : MAX_PAGES);
const SCAN_TEXT_CHARS = 340_000;
const SCAN_IMAGE_PAGES = 100;
const SMALL_PDF = 5; // this many pages or fewer: no need to ask Claude where the data is

type Step = 'start' | 'reading' | 'pick' | 'extracting' | 'review';
type PerSection<T> = Partial<Record<PohSection, T>>;

const toNum = (s: string): number | null => {
  const v = Number(s.replace(/,/g, '').replace('−', '-').trim());
  return s.trim() === '' || !Number.isFinite(v) ? null : v;
};

/** A cell box that allows blank while typing. */
function CellInput({ value, onChange, label, head, title, placeholder, className = 'cell', style, onFocus }: {
  value: number | null; onChange: (v: number | null) => void; label: string; head?: boolean; title?: string; placeholder?: string; className?: string; style?: React.CSSProperties; onFocus?: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      className={`${className} ${head ? 'cell-h' : ''}`}
      aria-label={label}
      title={title}
      placeholder={placeholder}
      inputMode="decimal"
      style={style}
      value={text ?? (value === null ? '' : String(value))}
      onFocus={(e) => { e.target.select(); onFocus?.(); }}
      onChange={(e) => { setText(e.target.value); onChange(toNum(e.target.value)); }}
      onBlur={() => setText(null)}
    />
  );
}

export function PohImport({ profile, onApply, onClose }: { profile: AircraftProfile; onApply: (p: AircraftProfile, message: string) => void; onClose: () => void }) {
  const [step, setStep] = useState<Step>('start');
  const [drafts, setDrafts] = useState<PohDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<PerSection<string>>({});
  const [progress, setProgress] = useState('');
  const [wanted, setWanted] = useState<PohSection[]>(POH_SECTIONS);
  const [file, setFile] = useState<File | null>(null);
  const [pdf, setPdf] = useState<Pdf | null>(null);
  const [picks, setPicks] = useState<PohPagePick[]>([]);
  const [note, setNote] = useState('');
  const [chosen, setChosen] = useState<PerSection<number[]>>({});
  const [listed, setListed] = useState<PerSection<number[]>>({}); // pages shown to pick from
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [pages, setPages] = useState<Record<number, string>>({});
  const [draft, setDraft] = useState<PohDraft | null>(null);
  const [addPage, setAddPage] = useState<PerSection<string>>({});

  useEffect(() => {
    listDrafts(profile.id).then(setDrafts).catch(() => setDrafts([]));
  }, [profile.id]);

  // Small pictures for the page lists.
  const allListed = [...new Set(Object.values(listed).flat())].sort((a, b) => a - b);
  useEffect(() => {
    if (!pdf || step !== 'pick') return;
    let stop = false;
    (async () => {
      for (const n of allListed) {
        if (stop || thumbs[n]) continue;
        const r = await renderPage(pdf, n, 420, 0.7).catch(() => null);
        if (r && !stop) setThumbs((t) => ({ ...t, [n]: r.url }));
      }
    })();
    return () => { stop = true; };
  }, [pdf, step, allListed.join(','), thumbs]); // eslint-disable-line react-hooks/exhaustive-deps

  const fail = (e: unknown, back: Step) => {
    setError(e instanceof Error ? e.message : 'Something went wrong');
    setStep(back);
  };

  async function choose(f: File) {
    setError(null);
    setFailed({});
    setFile(f);
    setStep('reading');
    setProgress('Opening the PDF…');
    try {
      const doc = await openPdf(f);
      setPdf(doc);
      setThumbs({});
      if (doc.numPages <= SMALL_PDF) {
        const all = Array.from({ length: doc.numPages }, (_, i) => i + 1);
        setPicks([]);
        setChosen(Object.fromEntries(wanted.map((s) => [s, all])));
        setListed(Object.fromEntries(wanted.map((s) => [s, all])));
        setNote(`This PDF has only ${doc.numPages} ${doc.numPages === 1 ? 'page' : 'pages'}, so it wasn’t searched: every page is ticked for each part. Untick the pages a part isn’t on.`);
        setStep('pick');
        return;
      }
      setProgress(`Reading the text of ${doc.numPages} pages…`);
      const texts = await pageTexts(doc, (n) => setProgress(`Reading page ${n} of ${doc.numPages}…`));
      let req;
      if (!looksScanned(texts)) {
        req = { fileName: f.name, pageCount: doc.numPages, wanted, text: trimTexts(texts, SCAN_TEXT_CHARS) };
      } else {
        if (doc.numPages > SCAN_IMAGE_PAGES) throw new Error(`This PDF is a scan (pictures of pages, no text) with ${doc.numPages} pages. Claude can look through up to ${SCAN_IMAGE_PAGES} scanned pages at once. Save just the pages you need as a smaller PDF and choose that.`);
        const images = [];
        for (let n = 1; n <= doc.numPages; n++) {
          setProgress(`It’s a scan, so making small pictures of the pages: ${n} of ${doc.numPages}…`);
          const r = await renderPage(doc, n, 760, 0.5);
          images.push({ page: r.page, jpeg: r.jpeg });
        }
        req = { fileName: f.name, pageCount: doc.numPages, wanted, images };
      }
      setProgress('Claude is looking for the pages with the data…');
      const r = await scanPdf(req);
      setPicks(r.picks);
      setNote(r.note);
      const bySection = (s: PohSection) => [...new Set(r.picks.filter((p) => p.section === s).map((p) => p.page))];
      setChosen(Object.fromEntries(wanted.map((s) => [s, bySection(s).slice(0, maxPages(s))])));
      setListed(Object.fromEntries(wanted.map((s) => [s, bySection(s).sort((a, b) => a - b)])));
      setStep('pick');
    } catch (e) {
      fail(e, 'start');
    }
  }

  const toRead = wanted.filter((s) => chosen[s]?.length);

  async function extract() {
    if (!pdf || !file || !toRead.length) return;
    setError(null);
    setFailed({});
    setStep('extracting');
    const imgs: Record<number, string> = { ...pages };
    const jpegs: Record<number, string> = {};
    const problems: PerSection<string> = {};
    let d = newDraft(profile.id, file.name);
    try {
      const need = [...new Set(toRead.flatMap((s) => chosen[s]!))].sort((a, b) => a - b);
      for (const [i, n] of need.entries()) {
        setProgress(`Making a picture of page ${n} (${i + 1} of ${need.length})…`);
        const r = await renderPage(pdf, n, 2000, 0.85);
        imgs[n] = r.url;
        jpegs[n] = r.jpeg;
      }
      setPages(imgs);
      for (const [i, s] of toRead.entries()) {
        const list = [...chosen[s]!].sort((a, b) => a - b);
        setProgress(`Claude is reading ${POH_SECTION_LABEL[s].toLowerCase()} (${i + 1} of ${toRead.length}). Each part can take a minute…`);
        try {
          if (s === 'cruise' && list.length > CRUISE_CHUNK) {
            // A long cruise table: a few pages at a time, then put together.
            let merged: CruiseExtract | null = null;
            for (let k = 0; k < list.length; k += CRUISE_CHUNK) {
              const part = list.slice(k, k + CRUISE_CHUNK);
              setProgress(`Claude is reading cruise performance, pages ${part.join(', ')} (${i + 1} of ${toRead.length})…`);
              const r = await extractPages({ section: 'cruise', pages: part.map((n) => ({ page: n, jpeg: jpegs[n] })) });
              merged = merged ? mergeCruise(merged, r.data) : r.data;
            }
            d = withSection(d, s, merged!, list);
          } else {
            const r = await extractPages({ section: s, pages: list.map((n) => ({ page: n, jpeg: jpegs[n] })) });
            d = withSection(d, s, r.data, list);
          }
        } catch (e) {
          problems[s] = e instanceof Error ? e.message : 'Something went wrong';
        }
      }
      setFailed(problems);
      if (!draftSections(d).length) throw new Error(Object.entries(problems).map(([s, m]) => `${POH_SECTION_LABEL[s as PohSection]}: ${m}`).join(' ') || 'Nothing was read.');
      setDraft(d);
      await saveDraft(d).catch(() => undefined);
      setStep('review');
    } catch (e) {
      fail(e, 'pick');
    }
  }

  /** Reopening an import saved earlier: its numbers are saved, the pictures need the PDF again. */
  async function reopen(d: PohDraft, f?: File) {
    setFailed({});
    setDraft(d);
    setStep('review');
    if (!f) return;
    try {
      const doc = await openPdf(f);
      setPdf(doc);
      const imgs: Record<number, string> = {};
      for (const n of d.pages) if (n <= doc.numPages) imgs[n] = (await renderPage(doc, n, 2000, 0.85)).url;
      setPages(imgs);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t open that PDF');
    }
  }

  const togglePage = (s: PohSection, n: number, on: boolean) => setChosen({ ...chosen, [s]: on ? [...(chosen[s] ?? []), n] : (chosen[s] ?? []).filter((x) => x !== n) });

  return (
    <div className="poh-overlay" role="dialog" aria-modal="true" aria-labelledby="poh-title">
      <div className="card poh-sheet">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div>
            <h3 className="t-h3" id="poh-title">Import from POH PDF · {profile.tailNumber || 'new aircraft'}</h3>
            <p className="t-sm mut">Nothing is used until you check it and tick Verified.</p>
          </div>
          <button type="button" className="btn btn-s btn-sm" onClick={onClose}>Close</button>
        </div>

        {error && <div className="card error" role="alert" style={{ padding: 12, borderLeft: '6px solid var(--ng)' }}><p className="t-sm">{error}</p></div>}

        {step === 'start' && (
          <>
            <fieldset className="poh-parts">
              <legend className="lbl">What to import</legend>
              {POH_SECTIONS.map((s) => (
                <label key={s} className="poh-part">
                  <input type="checkbox" className="chk" checked={wanted.includes(s)} onChange={(e) => setWanted(e.target.checked ? POH_SECTIONS.filter((x) => x === s || wanted.includes(x)) : wanted.filter((x) => x !== s))} />
                  <span><b>{POH_SECTION_LABEL[s]}</b><br /><span className="t-sm mut">{POH_SECTION_HINT[s]}</span></span>
                </label>
              ))}
            </fieldset>
            <div className="well" style={{ padding: 12 }}>
              <p className="t-sm">
                <b>Tip:</b> Claude can find the pages in a whole POH, but it’s quicker, cheaper and more reliable if you first save just the pages
                you need as one small PDF and choose that. Your aircraft’s own weight & balance record can be a separate PDF: import it on its own with “Stations, fuel & empty weight”.
              </p>
            </div>
            <label className={`btn btn-p ${wanted.length ? '' : 'btn-off'}`} style={{ alignSelf: 'flex-start' }} aria-disabled={!wanted.length}>
              Choose a PDF…
              <input type="file" accept="application/pdf,.pdf" className="sr-only" disabled={!wanted.length} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) choose(f); }} />
            </label>
            <p className="t-sm mut">Searching a PDF for the pages uses 1 AI request, and reading each part uses 1 more. A PDF of {SMALL_PDF} pages or fewer isn’t searched.</p>
            {drafts.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <h4 className="lbl">Imports saved earlier</h4>
                {drafts.map((d) => {
                  const parts = draftSections(d);
                  const done = parts.filter((s) => d.sections[s]!.verified);
                  return (
                    <div key={d.id} className="well" style={{ padding: 10, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span className="t-sm" style={{ flex: '1 1 260px' }}>
                        <b>{d.fileName}</b> · {new Date(d.updatedAt).toLocaleDateString()} · {sectionList(parts)} · <span className={done.length === parts.length ? 'c-go' : 'c-ca'}>{done.length} of {parts.length} verified</span>
                      </span>
                      <label className="btn btn-s btn-sm">
                        Open with the PDF…
                        <input type="file" accept="application/pdf,.pdf" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) reopen(d, f); }} />
                      </label>
                      <button type="button" className="btn btn-g btn-sm" onClick={() => reopen(d)}>Open without pictures</button>
                      <button type="button" className="btn btn-d btn-sm" onClick={async () => { await deleteDraft(d.id).catch(() => undefined); setDrafts(drafts.filter((x) => x.id !== d.id)); }}>Discard</button>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {(step === 'reading' || step === 'extracting') && (
          <p className="t-sm" role="status" aria-live="polite" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <span className="dot c-ca" aria-hidden="true" /> {progress}
          </p>
        )}

        {step === 'pick' && pdf && (
          <>
            <div>
              <h4 className="t-h3" style={{ fontSize: 18 }}>Confirm the pages for each part</h4>
              <p className="t-sm mut">
                {picks.length ? `Claude’s suggestions from ${file?.name} are ticked. Untick any that aren’t right, or add a page. ` : ''}
                {note}
                {' '}Up to {MAX_PAGES} pages per part (cruise performance: up to 16, read {CRUISE_CHUNK} at a time, each counting as one AI request). A part with no pages ticked is skipped.
              </p>
            </div>
            {wanted.map((s) => (
              <section key={s} className="poh-pick">
                <h5 style={{ fontWeight: 700, fontSize: 16 }}>{POH_SECTION_LABEL[s]} <span className="t-sm mut" style={{ fontWeight: 400 }}>· {POH_SECTION_HINT[s]}</span></h5>
                {!(listed[s] ?? []).length && <p className="t-sm c-ca">Claude didn’t find this part. Add its page below, or leave it to skip it.</p>}
                <div className="poh-thumbs">
                  {(listed[s] ?? []).map((n) => {
                    const pick = picks.find((p) => p.page === n && p.section === s);
                    const on = (chosen[s] ?? []).includes(n);
                    return (
                      <label key={n} className={`poh-thumb ${on ? 'on' : ''}`}>
                        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <input type="checkbox" className="chk" checked={on} disabled={!on && (chosen[s] ?? []).length >= maxPages(s)} onChange={(e) => togglePage(s, n, e.target.checked)} />
                          <b>Page {n}</b>
                        </span>
                        {thumbs[n] ? <img src={thumbs[n]} alt={`Page ${n}`} /> : <span className="poh-thumb-ph t-sm mut">Loading…</span>}
                        <span className="t-sm mut">{pick ? pick.contains : picks.length ? 'Added by you' : `Page ${n} of your PDF`}</span>
                      </label>
                    );
                  })}
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <label className="t-sm" htmlFor={`poh-add-${s}`}>Add page</label>
                  <input id={`poh-add-${s}`} className="inp inp-num" inputMode="numeric" style={{ width: 90, minHeight: 40, fontSize: 15 }} value={addPage[s] ?? ''} placeholder={`1–${pdf.numPages}`} onChange={(e) => setAddPage({ ...addPage, [s]: e.target.value })} />
                  <button type="button" className="btn btn-s btn-sm" disabled={(chosen[s] ?? []).length >= maxPages(s)} onClick={() => {
                    const n = Math.round(toNum(addPage[s] ?? '') ?? 0);
                    if (n >= 1 && n <= pdf.numPages && !(chosen[s] ?? []).includes(n)) {
                      setChosen({ ...chosen, [s]: [...(chosen[s] ?? []), n] });
                      setListed({ ...listed, [s]: [...new Set([...(listed[s] ?? []), n])].sort((a, b) => a - b) });
                    }
                    setAddPage({ ...addPage, [s]: '' });
                  }}>Add</button>
                </div>
              </section>
            ))}
            <p className="t-sm mut">Page numbers are the PDF’s (as your PDF viewer counts them), not the POH’s printed ones.</p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-p" disabled={!toRead.length} onClick={extract}>
                {toRead.length ? `Read ${toRead.length === 1 ? '1 part' : `${toRead.length} parts`} (${toRead.length} AI ${toRead.length === 1 ? 'request' : 'requests'})` : 'Tick some pages first'}
              </button>
              <button type="button" className="btn btn-s" onClick={() => { setStep('start'); setPdf(null); }}>Start again</button>
            </div>
          </>
        )}

        {step === 'review' && draft && (
          <>
            {Object.keys(failed).length > 0 && (
              <div className="card" style={{ padding: 12, borderLeft: '6px solid var(--ng)' }}>
                <p className="t-sm" style={{ fontWeight: 700 }}>Not read:</p>
                <ul className="t-sm" style={{ listStyle: 'disc', paddingLeft: 20 }}>
                  {Object.entries(failed).map(([s, m]) => <li key={s}>{POH_SECTION_LABEL[s as PohSection]}: {m}</li>)}
                </ul>
              </div>
            )}
            <Review
              draft={draft}
              pages={pages}
              onChange={setDraft}
              onApply={() => {
                const { profile: next, applied } = applyVerified(profile, draft);
                onApply(next, `Copied the verified ${sectionList(applied)} into ${profile.tailNumber || 'this aircraft'}. Check them below, then press Save aircraft.`);
              }}
            />
          </>
        )}
      </div>
    </div>
  );
}

// ---------- Checking what Claude read ----------

/** Lets any value say which page it came from, so the picture can follow. */
interface Ctx {
  edited: string[];
  showPage: (n: number) => void;
}

/** Red: blank and needs you. Dashed: Claude wasn't sure. Amber: from a graph. Blue: you changed it. */
function valueClass(c: { v: number | null; why: string | null }, edited: boolean, graph: boolean) {
  return [intentionalBlank(c) ? 'pc-skip' : c.v === null ? 'pc-blank' : c.why ? 'pc-unsure' : '', graph ? 'pc-graph' : '', edited ? 'pc-edit' : ''].join(' ');
}

/** One number with its label, page and flags. */
function ValueField({ label, unit, value, onChange, k, ctx, wide }: { label: string; unit?: string; value: PohValue; onChange: (v: PohValue) => void; k: string; ctx: Ctx; wide?: boolean }) {
  const title = [value.why, `PDF page ${value.page}`, value.source === 'graph' ? 'read off a graph: an estimate' : `from ${value.source}`].filter(Boolean).join(' · ');
  return (
    <div className="poh-val">
      <span className="t-sm" style={{ fontWeight: 600 }}>{label}</span>
      <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className={`poh-box ${valueClass(value, ctx.edited.includes(k), value.source === 'graph')}`} style={{ width: wide ? 120 : 96 }}>
          <CellInput label={label} title={title} value={value.v} className="cell" onFocus={() => ctx.showPage(value.page)}
            onChange={(v) => onChange({ ...value, v, why: v === null ? NOT_IN_POH : null })} />
        </span>
        {unit && <span className="t-sm mut">{unit}</span>}
        {value.source === 'graph' && <span className="chip c-ca" style={{ height: 22, fontSize: 11 }}>Graph</span>}
        {value.v === null && !intentionalBlank(value) && (
          <button type="button" className="btn btn-g btn-sm" style={{ minHeight: 30, padding: '0 8px' }} onClick={() => onChange({ ...value, why: NOT_IN_POH })}>Not in POH</button>
        )}
      </span>
      {value.why && <span className={`t-sm ${value.v === null && !intentionalBlank(value) ? 'c-ng' : intentionalBlank(value) ? 'mut' : 'c-ca'}`}>{intentionalBlank(value) ? 'Not in the POH: left out' : value.why}</span>}
    </div>
  );
}

const RemoveBtn = ({ onClick, label }: { onClick: () => void; label: string }) => (
  <button type="button" className="poh-x" aria-label={label} title={label} onClick={onClick}>×</button>
);

function Problems({ list }: { list: string[] }) {
  if (!list.length) return null;
  return (
    <div className="card" style={{ padding: 12, borderLeft: '6px solid var(--ca-s)' }}>
      <p className="t-sm" style={{ fontWeight: 700 }}>Claude noted:</p>
      <ul className="t-sm" style={{ listStyle: 'disc', paddingLeft: 20 }}>{list.map((p, i) => <li key={i}>{p}</li>)}</ul>
    </div>
  );
}

function Review({ draft, pages, onChange, onApply }: { draft: PohDraft; pages: Record<number, string>; onChange: (d: PohDraft) => void; onApply: () => void }) {
  const sections = draftSections(draft);
  const [section, setSection] = useState<PohSection>(sections[0]);
  const s = draft.sections[section]! as PohDraftSection;
  const secPages = s.pages?.length ? s.pages : draft.pages;
  const [page, setPage] = useState<number>(secPages[0]);
  const [zoom, setZoom] = useState(1);
  const [saved, setSaved] = useState<'saved' | 'saving' | 'failed'>('saved');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const blockers = verifyBlockers(section, s);
  const verifiedCount = sections.filter((x) => draft.sections[x]!.verified).length;

  /** Every change is saved to the draft (a second later). */
  const commit = (next: PohDraftSection) => {
    const d = { ...draft, sections: { ...draft.sections, [section]: next } };
    onChange(d);
    setSaved('saving');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => saveDraft(d).then(() => setSaved('saved'), () => setSaved('failed')), 800);
  };
  /** Changes the section's data (on a copy) and un-verifies it. */
  const change = <T,>(fn: (d: T) => void, key: string) => {
    const data = structuredClone(s.data) as T;
    fn(data);
    commit(editSection(s as PohDraftSection<T>, data, key) as PohDraftSection);
  };
  const ctx: Ctx = { edited: s.edited, showPage: (n) => { if (pages[n]) setPage(n); } };

  const pickSection = (x: PohSection) => {
    setSection(x);
    const p = draft.sections[x]!.pages;
    setPage((p?.length ? p : draft.pages)[0]);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <h4 className="t-h3" style={{ fontSize: 18 }}>Check every number against the page</h4>
        <p className="t-sm mut">
          Fix any that are wrong. <span className="pc-key pc-blank">Red</span> is blank because Claude couldn’t read it for sure.
          {' '}<span className="pc-key pc-unsure">Dashed</span> was read but Claude wasn’t completely sure. <span className="pc-key pc-graph">Amber</span> was read off a graph.
          {' '}<span className="pc-key pc-edit">Blue</span> you changed. From {draft.fileName}.{' '}
          {saved === 'saving' ? 'Saving…' : saved === 'failed' ? <span className="c-ng">Couldn’t save your changes; they’re kept on this screen.</span> : 'Your changes are saved.'}
        </p>
      </div>

      <div role="tablist" aria-label="Part" className="tabs">
        {sections.map((x) => {
          const v = draft.sections[x]!.verified;
          return (
            <button key={x} type="button" role="tab" aria-selected={x === section} className={`tab ${x === section ? 'on' : ''}`} onClick={() => pickSection(x)}>
              {POH_SECTION_LABEL[x]}
              <span className={v ? 'c-go' : 'c-ca'} style={{ fontSize: 12, fontWeight: 800 }}>{v ? '✓ Verified' : 'To check'}</span>
            </button>
          );
        })}
      </div>

      <Problems list={(s.data as { problems: string[] }).problems} />

      <div className="poh-review">
        <div className="poh-page-col">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {secPages.length > 1 && (
              <div className="seg" role="group" aria-label="Page">
                {secPages.map((n) => <button key={n} type="button" className={`seg-i ${n === page ? 'on' : ''}`} aria-pressed={n === page} onClick={() => setPage(n)}>Page {n}</button>)}
              </div>
            )}
            <div className="seg" role="group" aria-label="Zoom">
              {[1, 1.5, 2.5].map((z) => <button key={z} type="button" className={`seg-i ${z === zoom ? 'on' : ''}`} aria-pressed={z === zoom} onClick={() => setZoom(z)}>{z === 1 ? 'Fit' : `${z}×`}</button>)}
            </div>
          </div>
          <div className="poh-page">
            {pages[page]
              ? <img src={pages[page]} alt={`PDF page ${page}`} style={{ width: `${zoom * 100}%`, display: 'block' }} />
              : <p className="t-sm mut" style={{ padding: 16 }}>To see page {page} here, close this and choose “Open with the PDF…” with {draft.fileName}.</p>}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          {(section === 'takeoff' || section === 'landing' || section === 'climb') && (
            <GridSection key={section} tables={GRID_TABLES[section]} data={s.data as DistanceExtract | ClimbExtract} change={change} ctx={ctx} />
          )}
          {(section === 'takeoff' || section === 'landing') && <Corrections data={s.data as DistanceExtract} change={change} ctx={ctx} />}
          {section === 'climbTfd' && <ClimbTfdSection data={s.data as ClimbTfdExtract} change={change} ctx={ctx} />}
          {section === 'cruise' && <CruiseSection data={s.data as CruiseExtract} change={change} ctx={ctx} />}
          {section === 'limits' && <LimitsSection data={s.data as LimitsExtract} change={change} ctx={ctx} />}
          {section === 'envelope' && <EnvelopeSection data={s.data as EnvelopeExtract} change={change} ctx={ctx} />}
          {section === 'loading' && <LoadingSection data={s.data as LoadingExtract} change={change} ctx={ctx} />}

          <div className="well" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10, borderColor: s.verified ? 'var(--go)' : 'var(--bd)' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 700 }}>
              <input type="checkbox" className="chk" checked={s.verified} disabled={!s.verified && blockers.length > 0}
                onChange={(e) => commit({ ...s, verified: e.target.checked, verifiedAt: e.target.checked ? new Date().toISOString() : null })} />
              Verified: I checked every number in {POH_SECTION_LABEL[section].toLowerCase()} against the POH
            </label>
            {!s.verified && blockers.length > 0 && <ul className="t-sm c-ca" style={{ listStyle: 'disc', paddingLeft: 20 }}>{blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-p" disabled={!verifiedCount} onClick={onApply}>
                {verifiedCount ? `Use the ${verifiedCount} verified ${verifiedCount === 1 ? 'part' : 'parts'} in this aircraft` : 'Verify a part to use it'}
              </button>
              <span className="t-sm mut">{verifiedCount} of {sections.length} parts verified. Parts not verified are left out; you can come back to them.</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

type Change = <T>(fn: (d: T) => void, key: string) => void;

// ---------- Tables: takeoff, landing, climb ----------

const TABLE_LABEL: Record<GridTable, string> = { groundRoll: 'Roll', over50: '50 ft', rate: 'ft/min' };

function GridSection({ tables, data, change, ctx }: { tables: GridTable[]; data: DistanceExtract | ClimbExtract; change: Change; ctx: Ctx }) {
  const [gi, setGi] = useState(0);
  const gIndex = Math.min(gi, data.grids.length - 1);
  const g = data.grids[gIndex] as PohGrid | undefined;
  if (!g) return <p className="t-sm c-ng">No table was read from these pages.</p>;
  const grid = (fn: (x: PohGrid) => void, key: string) => change<DistanceExtract | ClimbExtract>((d) => fn(d.grids[gIndex]), key);
  const cells = (t: GridTable) => g[t] ?? [];

  const blanks = tables.flatMap((t) => cells(t).flatMap((row, i) => row.flatMap((c, j) => (c.v === null && !intentionalBlank(c) ? [{ t, i, j, why: c.why }] : []))));
  const dashed = tables.filter((t) => !cells(t).flat().every(intentionalBlank)).flatMap((t) => cells(t).flat()).filter(intentionalBlank).length;
  const unsure = tables.flatMap((t) => cells(t).flatMap((row, i) => row.flatMap((c, j) => (c.v !== null && c.why ? [{ t, i, j, why: c.why }] : []))));
  const where = (x: { t: GridTable; i: number; j: number }) => `${g.altitudes[x.i] ?? '?'} ft, ${g.temps[x.j] ?? '?'} °C${tables.length > 1 ? `, ${TABLE_LABEL[x.t]}` : ''}`;

  return (
    <>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        {data.grids.length > 1 && (
          <div className="seg" role="group" aria-label="Table weight">
            {data.grids.map((x, i) => (
              <button key={i} type="button" className={`seg-i ${i === gIndex ? 'on' : ''}`} aria-pressed={i === gIndex} onClick={() => { setGi(i); ctx.showPage(x.page); }}>
                {x.weight === null ? 'No weight' : `${x.weight.toLocaleString('en-US')} lb`}
              </button>
            ))}
          </div>
        )}
        <label className="t-sm" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          Weight
          <CellInput className="inp inp-num" style={{ width: 100, minHeight: 40, fontSize: 15 }} label="Table weight in pounds" value={g.weight} onChange={(v) => grid((x) => { x.weight = v; }, `weight/${gIndex}`)} /> lb
        </label>
        <button type="button" className="btn btn-g btn-sm" style={{ minHeight: 30, padding: '0 10px' }}
          onClick={() => { change<DistanceExtract | ClimbExtract>((d) => { d.grids.splice(gIndex, 1); }, `table/${gIndex}`); setGi(0); }}>
          Remove this table
        </button>
        {g.source === 'graph' && <span className="chip c-ca">From graph: estimates</span>}
        <span className="t-sm mut">PDF page {g.page}{g.printedPage ? ` · POH ${g.printedPage}` : ''}</span>
      </div>

      <div className="tbl-wrap" style={{ borderRadius: 10, border: '1px solid var(--bd)' }}>
        <table className="grid-tbl num poh-tbl">
          <thead>
            <tr>
              <th rowSpan={tables.length > 1 ? 2 : 1} style={{ textAlign: 'left', whiteSpace: 'nowrap' }}>Press. alt ↓<br />°C →</th>
              {g.temps.map((t, j) => (
                <th key={j} colSpan={tables.length} className={t === null ? 'pc-blank' : ''}>
                  <div style={{ display: 'flex', alignItems: 'center' }}>
                    <CellInput head label={`Column ${j + 1} temperature`} value={t} onChange={(v) => grid((x) => { x.temps[j] = v; }, `temp/${gIndex}/${j}`)} />
                    <RemoveBtn label={`Remove the ${t ?? '?'} °C column`} onClick={() => grid((x) => { x.temps.splice(j, 1); for (const tb of tables) x[tb]?.forEach((r) => r.splice(j, 1)); }, `col/${gIndex}/${j}`)} />
                  </div>
                </th>
              ))}
            </tr>
            {tables.length > 1 && <tr>{g.temps.map((_, j) => tables.map((tb) => <th key={`${j}${tb}`}>{TABLE_LABEL[tb]}</th>))}</tr>}
          </thead>
          <tbody>
            {g.altitudes.map((a, i) => (
              <tr key={i}>
                <th className={a === null ? 'pc-blank' : ''}>
                  <div style={{ display: 'flex', alignItems: 'center' }}>
                    <RemoveBtn label={`Remove the ${a ?? '?'} ft row`} onClick={() => grid((x) => { x.altitudes.splice(i, 1); for (const tb of tables) x[tb]?.splice(i, 1); }, `row/${gIndex}/${i}`)} />
                    <CellInput head label={`Row ${i + 1} pressure altitude`} value={a} onChange={(v) => grid((x) => { x.altitudes[i] = v; }, `alt/${gIndex}/${i}`)} />
                  </div>
                </th>
                {g.temps.map((t, j) => tables.map((tb) => {
                  const c = cells(tb)[i]?.[j] ?? { v: null, why: 'not read' };
                  const key = cellKey(gIndex, tb, i, j);
                  return (
                    <td key={`${j}${tb}`} className={valueClass(c, ctx.edited.includes(key), g.source === 'graph')}>
                      <CellInput label={`${TABLE_LABEL[tb]} at ${a ?? '?'} ft, ${t ?? '?'} °C`} title={c.why ?? undefined} value={c.v} placeholder={intentionalBlank(c) ? '- - -' : undefined}
                        onChange={(v) => grid((x) => { x[tb]![i][j] = { v, why: v === null ? 'blank' : null }; }, key)} />
                    </td>
                  );
                }))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(blanks.length > 0 || unsure.length > 0) && (
        <ul className="t-sm" style={{ listStyle: 'disc', paddingLeft: 20 }}>
          {blanks.map((x) => (
            <li key={`b${x.t}${x.i}${x.j}`} className="c-ng">
              Blank: {where(x)}{x.why ? `: ${x.why}` : ''}{' '}
              <button type="button" className="btn btn-g btn-sm" style={{ minHeight: 28, padding: '0 8px' }}
                onClick={() => grid((g2) => { g2[x.t]![x.i][x.j] = { v: null, why: NOT_IN_POH }; }, cellKey(gIndex, x.t, x.i, x.j))}>
                Not in POH
              </button>
            </li>
          ))}
          {unsure.map((x) => <li key={`u${x.t}${x.i}${x.j}`} className="c-ca">Check: {where(x)}: {x.why}</li>)}
        </ul>
      )}
      {dashed > 0 && (
        <p className="t-sm mut">
          <span className="pc-key pc-skip">Grey</span> {dashed === 1 ? 'cell is' : `${dashed} cells are`} not in the POH (dashes on the page).
          Briefings in those conditions will show “Outside the POH table” as a no-go.
        </p>
      )}
      {tables.some((t) => cells(t).length && cells(t).flat().every(intentionalBlank)) && (
        <p className="t-sm mut">The POH doesn’t give {tables.filter((t) => cells(t).length && cells(t).flat().every(intentionalBlank)).map((t) => TABLE_LABEL[t]).join(' or ')} figures, so that table is left out.</p>
      )}
      {data.conditions && <p className="t-sm"><span className="lbl">Conditions </span>{data.conditions}</p>}
    </>
  );
}

function Corrections({ data, change, ctx }: { data: DistanceExtract; change: Change; ctx: Ctx }) {
  const set = (i: number, patch: Partial<PohCorrection>) => change<DistanceExtract>((d) => { Object.assign(d.corrections[i], patch); }, `corr/${i}`);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <h5 className="lbl">Corrections from the notes</h5>
      {!data.corrections.length && <p className="t-sm mut">None were read. You can add them under POH corrections after copying.</p>}
      {data.corrections.map((c, i) => (
        <div key={i} className={`well corr ${ctx.edited.includes(`corr/${i}`) ? 'pc-edit' : ''}`} style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <select className="inp" aria-label="Correction type" style={{ minHeight: 40, fontSize: 15, width: 'auto' }} value={c.kind} onChange={(e) => set(i, { kind: e.target.value as PohCorrection['kind'] })}>
              <option value="headwind">Headwind: decrease</option>
              <option value="tailwind">Tailwind: increase</option>
              <option value="grass">Dry grass: add % of ground roll</option>
              <option value="custom">Other (named)</option>
            </select>
            {c.kind === 'custom' && <input className="inp" aria-label="Correction name" style={{ minHeight: 40, fontSize: 15, width: 160 }} value={c.name} onChange={(e) => set(i, { name: e.target.value })} />}
            <span className={`corr-f ${c.percent === null ? 'c-ng' : ''}`}>
              <CellInput className={`inp inp-num ${c.percent === null ? 'inp-err' : ''}`} label="Percent" style={{ width: 70, minHeight: 40, fontSize: 15 }} value={c.percent} onChange={(v) => set(i, { percent: v })} onFocus={() => ctx.showPage(c.page)} /> %
            </span>
            {(c.kind === 'headwind' || c.kind === 'tailwind') && (
              <span className="corr-f">per <CellInput className={`inp inp-num ${!c.perKt ? 'inp-err' : ''}`} label="Knots" style={{ width: 60, minHeight: 40, fontSize: 15 }} value={c.perKt} onChange={(v) => set(i, { perKt: v })} /> kt</span>
            )}
            {c.kind === 'tailwind' && (
              <span className="corr-f">max <CellInput className="inp inp-num" label="Maximum tailwind" style={{ width: 60, minHeight: 40, fontSize: 15 }} value={c.maxKt} onChange={(v) => set(i, { maxKt: v })} /> kt</span>
            )}
            <button type="button" className="btn btn-g btn-sm" style={{ marginLeft: 'auto' }} onClick={() => change<DistanceExtract>((d) => { d.corrections.splice(i, 1); }, `corr/${i}`)}>Remove</button>
          </div>
          <span className="t-sm mut">Page {c.page}: “{c.quote}”</span>
        </div>
      ))}
    </div>
  );
}

// ---------- Time, fuel & distance to climb ----------

/** One editable cell with its flags. */
function PohCellBox({ c, k, label, ctx, page, graph, onChange }: { c: { v: number | null; why: string | null }; k: string; label: string; ctx: Ctx; page: number; graph?: boolean; onChange: (v: number | null) => void }) {
  return (
    <td className={valueClass(c, ctx.edited.includes(k), !!graph)}>
      <CellInput label={label} title={c.why ?? undefined} value={c.v} placeholder={intentionalBlank(c) ? '- - -' : undefined} onFocus={() => ctx.showPage(page)} onChange={onChange} />
    </td>
  );
}

const cellFrom = (v: number | null) => ({ v, why: v === null ? 'blank' : null });

/** "Not in POH" buttons for each blank, like the other tables. */
function BlankList({ items, onSkip }: { items: { key: string; where: string; why: string | null }[]; onSkip: (key: string) => void }) {
  if (!items.length) return null;
  return (
    <ul className="t-sm" style={{ listStyle: 'disc', paddingLeft: 20 }}>
      {items.map((x) => (
        <li key={x.key} className="c-ng">
          Blank: {x.where}{x.why ? `: ${x.why}` : ''}{' '}
          <button type="button" className="btn btn-g btn-sm" style={{ minHeight: 28, padding: '0 8px' }} onClick={() => onSkip(x.key)}>Not in POH</button>
        </li>
      ))}
    </ul>
  );
}

function ClimbTfdSection({ data, change, ctx }: { data: ClimbTfdExtract; change: Change; ctx: Ctx }) {
  const [ti, setTi] = useState(0);
  const tIndex = Math.min(ti, data.tables.length - 1);
  const t = data.tables[tIndex];
  const cols = [['time', 'Time (min)'], ['fuel', 'Fuel (gal)'], ['dist', 'Distance (NM)']] as const;
  const blanks = t ? cols.flatMap(([k, label]) => t[k].flatMap((c, i) => (c.v === null && !intentionalBlank(c) ? [{ key: `tfd/${tIndex}/${k}/${i}`, where: `${t.altitudes[i] ?? '?'} ft, ${label}`, why: c.why }] : []))) : [];
  return (
    <>
      {!t && <p className="t-sm c-ng">No table was read from these pages.</p>}
      {t && (
        <>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            {data.tables.length > 1 && (
              <div className="seg" role="group" aria-label="Table weight">
                {data.tables.map((x, i) => (
                  <button key={i} type="button" className={`seg-i ${i === tIndex ? 'on' : ''}`} aria-pressed={i === tIndex} onClick={() => { setTi(i); ctx.showPage(x.page); }}>
                    {x.weight === null ? 'No weight' : `${x.weight.toLocaleString('en-US')} lb`}
                  </button>
                ))}
              </div>
            )}
            <label className="t-sm" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              Weight
              <CellInput className="inp inp-num" style={{ width: 100, minHeight: 40, fontSize: 15 }} label="Table weight in pounds" value={t.weight}
                onChange={(v) => change<ClimbTfdExtract>((d) => { d.tables[tIndex].weight = v; }, `tfd/${tIndex}/w`)} /> lb
            </label>
            <button type="button" className="btn btn-g btn-sm" style={{ minHeight: 30, padding: '0 10px' }} onClick={() => { change<ClimbTfdExtract>((d) => { d.tables.splice(tIndex, 1); }, `tfd/${tIndex}`); setTi(0); }}>Remove this table</button>
            {t.source === 'graph' && <span className="chip c-ca">From graph: estimates</span>}
            <span className="t-sm mut">PDF page {t.page}{t.printedPage ? ` · POH ${t.printedPage}` : ''}</span>
          </div>
          <div className="tbl-wrap" style={{ borderRadius: 10, border: '1px solid var(--bd)' }}>
            <table className="grid-tbl num poh-tbl">
              <thead><tr><th>Press. alt</th>{cols.map(([k, label]) => <th key={k}>{label}</th>)}</tr></thead>
              <tbody>
                {t.altitudes.map((a, i) => (
                  <tr key={i}>
                    <th className={a === null ? 'pc-blank' : ''}>
                      <div style={{ display: 'flex', alignItems: 'center' }}>
                        <RemoveBtn label={`Remove the ${a ?? '?'} ft row`} onClick={() => change<ClimbTfdExtract>((d) => { const x = d.tables[tIndex]; x.altitudes.splice(i, 1); x.time.splice(i, 1); x.fuel.splice(i, 1); x.dist.splice(i, 1); }, `tfd/${tIndex}/row/${i}`)} />
                        <CellInput head label={`Row ${i + 1} pressure altitude`} value={a} onChange={(v) => change<ClimbTfdExtract>((d) => { d.tables[tIndex].altitudes[i] = v; }, `tfd/${tIndex}/alt/${i}`)} />
                      </div>
                    </th>
                    {cols.map(([k, label]) => (
                      <PohCellBox key={k} c={t[k][i] ?? { v: null, why: 'not read' }} k={`tfd/${tIndex}/${k}/${i}`} label={`${label} at ${a ?? '?'} ft`} ctx={ctx} page={t.page} graph={t.source === 'graph'}
                        onChange={(v) => change<ClimbTfdExtract>((d) => { d.tables[tIndex][k][i] = cellFrom(v); }, `tfd/${tIndex}/${k}/${i}`)} />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <BlankList items={blanks} onSkip={(key) => {
            const [, , k, i] = key.split('/');
            change<ClimbTfdExtract>((d) => { d.tables[tIndex][k as 'time' | 'fuel' | 'dist'][Number(i)] = { v: null, why: NOT_IN_POH }; }, key);
          }} />
        </>
      )}
      <Group title="Notes under the table">
        <div className="poh-vals">
          <ValueField k="tfd/taxi" label="Start, taxi & takeoff fuel" unit="gal" value={data.startTaxiGal} ctx={ctx} onChange={(v) => change<ClimbTfdExtract>((d) => { d.startTaxiGal = v; }, 'tfd/taxi')} />
          <ValueField k="tfd/hot" label="Increase per 10 °C above standard" unit="%" value={data.hotPctPer10C} ctx={ctx} onChange={(v) => change<ClimbTfdExtract>((d) => { d.hotPctPer10C = v; }, 'tfd/hot')} />
        </div>
      </Group>
      {data.conditions && <p className="t-sm"><span className="lbl">Conditions </span>{data.conditions}</p>}
    </>
  );
}

// ---------- Cruise performance ----------

function CruiseSection({ data, change, ctx }: { data: CruiseExtract; change: Change; ctx: Ctx }) {
  const hasMp = data.rows.some((r) => r.mp != null);
  const ks = [['pct', '% BHP'], ['ktas', 'KTAS'], ['gph', 'GPH']] as const;
  const blanks = data.rows.flatMap((r, i) => r.cells.flatMap((c, j) => ks.flatMap(([k, label]) => (c[k].v === null && !intentionalBlank(c[k])
    ? [{ key: `cr/${i}/${j}/${k}`, where: `${r.altitude ?? '?'} ft, ${r.rpm ?? '?'} RPM, ${data.isaDevs[j] ?? '?'} °C from standard, ${label}`, why: c[k].why }] : []))));
  return (
    <>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <label className="t-sm" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          Weight
          <CellInput className="inp inp-num" style={{ width: 100, minHeight: 40, fontSize: 15 }} label="Table weight in pounds" value={data.weight} onChange={(v) => change<CruiseExtract>((d) => { d.weight = v; }, 'cr/w')} /> lb
        </label>
        <span className="t-sm mut">PDF page {data.page}{data.printedPage ? ` · POH ${data.printedPage}` : ''}</span>
      </div>
      {!data.rows.length && <p className="t-sm c-ng">No rows were read from these pages.</p>}
      {data.rows.length > 0 && (
        <div className="tbl-wrap" style={{ borderRadius: 10, border: '1px solid var(--bd)' }}>
          <table className="grid-tbl num poh-tbl">
            <thead>
              <tr>
                <th rowSpan={2}>Press. alt</th><th rowSpan={2}>RPM</th>{hasMp && <th rowSpan={2}>MP</th>}
                {data.isaDevs.map((x, j) => (
                  <th key={j} colSpan={3} className={x === null ? 'pc-blank' : ''}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 4, justifyContent: 'center' }}>
                      <CellInput head label={`Column ${j + 1}: °C from standard`} value={x} onChange={(v) => change<CruiseExtract>((d) => { d.isaDevs[j] = v; }, `cr/dev/${j}`)} /> °C
                    </span>
                  </th>
                ))}
              </tr>
              <tr>{data.isaDevs.map((_, j) => ks.map(([k, label]) => <th key={`${j}${k}`}>{label}</th>))}</tr>
            </thead>
            <tbody>
              {data.rows.map((r, i) => (
                <tr key={i}>
                  <th className={r.altitude === null ? 'pc-blank' : ''}>
                    <div style={{ display: 'flex', alignItems: 'center' }}>
                      <RemoveBtn label={`Remove row ${i + 1}`} onClick={() => change<CruiseExtract>((d) => { d.rows.splice(i, 1); }, `cr/row/${i}`)} />
                      <CellInput head label={`Row ${i + 1} pressure altitude`} value={r.altitude} onFocus={() => ctx.showPage(r.page)} onChange={(v) => change<CruiseExtract>((d) => { d.rows[i].altitude = v; }, `cr/alt/${i}`)} />
                    </div>
                  </th>
                  <th className={r.rpm === null ? 'pc-blank' : ''}><CellInput head label={`Row ${i + 1} RPM`} value={r.rpm} onChange={(v) => change<CruiseExtract>((d) => { d.rows[i].rpm = v; }, `cr/rpm/${i}`)} /></th>
                  {hasMp && <th className={r.mp === null ? 'pc-blank' : ''}><CellInput head label={`Row ${i + 1} manifold pressure`} value={r.mp ?? null} onChange={(v) => change<CruiseExtract>((d) => { d.rows[i].mp = v; }, `cr/mp/${i}`)} /></th>}
                  {data.isaDevs.map((_, j) => ks.map(([k, label]) => (
                    <PohCellBox key={`${j}${k}`} c={r.cells[j]?.[k] ?? { v: null, why: 'not read' }} k={`cr/${i}/${j}/${k}`} label={`${label} at ${r.altitude ?? '?'} ft, ${r.rpm ?? '?'} RPM`} ctx={ctx} page={r.page}
                      onChange={(v) => change<CruiseExtract>((d) => { d.rows[i].cells[j][k] = cellFrom(v); }, `cr/${i}/${j}/${k}`)} />
                  )))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <BlankList items={blanks} onSkip={(key) => {
        const [, i, j, k] = key.split('/');
        change<CruiseExtract>((d) => { d.rows[Number(i)].cells[Number(j)][k as 'pct' | 'ktas' | 'gph'] = { v: null, why: NOT_IN_POH }; }, key);
      }} />
      <p className="t-sm mut">Column headings are °C from standard temperature. {data.rows.length} rows{hasMp ? ' (MP = manifold pressure, in. Hg)' : ''}. After copying, pick your usual cruise RPM{hasMp ? ' and manifold pressure' : ''} under Performance tables → Cruise performance.</p>
      {data.conditions && <p className="t-sm"><span className="lbl">Conditions </span>{data.conditions}</p>}
    </>
  );
}

// ---------- Weight limits & airspeeds ----------

function Group({ title, children, hint }: { title: string; children: ReactNode; hint?: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <h5 className="lbl">{title}</h5>
      {hint && <p className="t-sm mut">{hint}</p>}
      {children}
    </div>
  );
}

function LimitsSection({ data, change, ctx }: { data: LimitsExtract; change: Change; ctx: Ctx }) {
  type K = 'maxRampWeight' | 'maxTakeoffWeight' | 'maxLandingWeight' | 'utilityRampWeight' | 'utilityTakeoffWeight' | 'utilityLandingWeight' | 'va' | 'vaWeight';
  const field = (k: K, label: string, unit: string) => (
    <ValueField key={k} k={k} label={label} unit={unit} value={data[k]} ctx={ctx} onChange={(v) => change<LimitsExtract>((d) => { d[k] = v; }, k)} />
  );
  return (
    <>
      <Group title="Weight limits">
        <div className="poh-vals">{field('maxRampWeight', 'Max ramp', 'lb')}{field('maxTakeoffWeight', 'Max takeoff', 'lb')}{field('maxLandingWeight', 'Max landing', 'lb')}</div>
      </Group>
      <Group title="Utility category" hint="Leave as “not in the POH” if the aircraft has no utility category.">
        <div className="poh-vals">{field('utilityRampWeight', 'Ramp', 'lb')}{field('utilityTakeoffWeight', 'Takeoff', 'lb')}{field('utilityLandingWeight', 'Landing', 'lb')}</div>
      </Group>
      <Group title="Maneuvering speed (Va)">
        <div className="poh-vals">{field('va', 'Va', 'KIAS')}{field('vaWeight', 'at weight', 'lb')}</div>
        {data.vaTable.map((r, i) => (
          <div key={i} className="poh-row">
            <ValueField k={`vat/${i}/va`} label="Va" unit="KIAS" value={r.va} ctx={ctx} onChange={(v) => change<LimitsExtract>((d) => { d.vaTable[i].va = v; }, `vat/${i}/va`)} />
            <ValueField k={`vat/${i}/w`} label={`Row ${i + 1} weight`} unit="lb" value={r.weight} ctx={ctx} onChange={(v) => change<LimitsExtract>((d) => { d.vaTable[i].weight = v; }, `vat/${i}/w`)} />
            <RemoveBtn label={`Remove Va row ${i + 1}`} onClick={() => change<LimitsExtract>((d) => { d.vaTable.splice(i, 1); }, `vat/${i}`)} />
          </div>
        ))}
      </Group>
      <Group title="Airspeed limits">
        {!data.speeds.length && <p className="t-sm mut">None were read.</p>}
        {data.speeds.map((x, i) => (
          <div key={i} className="poh-row">
            <label className="poh-val"><span className="t-sm" style={{ fontWeight: 600 }}>Name</span>
              <input className="inp" style={{ minHeight: 40, fontSize: 15, width: 110 }} aria-label={`Speed ${i + 1} name`} value={x.name} onChange={(e) => change<LimitsExtract>((d) => { d.speeds[i].name = e.target.value; }, `spd/${i}/n`)} />
            </label>
            <ValueField k={`spd/${i}`} label="KIAS" value={x.kias} ctx={ctx} onChange={(v) => change<LimitsExtract>((d) => { d.speeds[i].kias = v; }, `spd/${i}`)} />
            <span className="t-sm mut" style={{ flex: '1 1 140px', alignSelf: 'center' }}>{x.note}</span>
            <RemoveBtn label={`Remove ${x.name}`} onClick={() => change<LimitsExtract>((d) => { d.speeds.splice(i, 1); }, `spd/${i}`)} />
          </div>
        ))}
      </Group>
    </>
  );
}

// ---------- CG envelope ----------

function EnvelopeSection({ data, change, ctx }: { data: EnvelopeExtract; change: Change; ctx: Ctx }) {
  const pts = (l: PohPoint[]) => l.filter((p) => p.weight.v !== null && p.cg.v !== null).map((p) => ({ weight: p.weight.v!, cg: p.cg.v! }));
  const rows = (which: 'normal' | 'utility') => (
    <Group title={which === 'normal' ? 'Normal category corners' : 'Utility category corners'} hint={which === 'normal' ? 'In order around the shape.' : data.utility.length ? undefined : 'None read (no utility category).'}>
      {data[which].map((p, i) => (
        <div key={i} className="poh-row">
          <span className="num mut" style={{ alignSelf: 'center', width: 20 }}>{i + 1}</span>
          <ValueField k={`${which}/${i}/w`} label="Weight" unit="lb" value={p.weight} ctx={ctx} onChange={(v) => change<EnvelopeExtract>((d) => { d[which][i].weight = v; }, `${which}/${i}/w`)} />
          <ValueField k={`${which}/${i}/cg`} label="CG" unit="in" value={p.cg} ctx={ctx} onChange={(v) => change<EnvelopeExtract>((d) => { d[which][i].cg = v; }, `${which}/${i}/cg`)} />
          <RemoveBtn label={`Remove ${which} point ${i + 1}`} onClick={() => change<EnvelopeExtract>((d) => { d[which].splice(i, 1); }, `${which}/${i}`)} />
        </div>
      ))}
    </Group>
  );
  return (
    <>
      {rows('normal')}
      {rows('utility')}
      {data.notes && <p className="t-sm"><span className="lbl">POH says </span>{data.notes}</p>}
      <div className="well" style={{ padding: 10 }}>
        <EnvelopeChart normal={pts(data.normal)} utility={data.utility.length ? pts(data.utility) : null} />
      </div>
    </>
  );
}

// ---------- Stations, fuel & empty weight ----------

function LoadingSection({ data, change, ctx }: { data: LoadingExtract; change: Change; ctx: Ctx }) {
  return (
    <>
      <Group title="Basic empty weight" hint="From this aircraft’s weight & balance record. Leave as “not in the POH” if the record isn’t in these pages.">
        <div className="poh-vals">
          <ValueField k="ew" label="Empty weight" unit="lb" value={data.emptyWeight} ctx={ctx} onChange={(v) => change<LoadingExtract>((d) => { d.emptyWeight = v; }, 'ew')} />
          <ValueField k="ea" label="Arm" unit="in" value={data.emptyArm} ctx={ctx} onChange={(v) => change<LoadingExtract>((d) => { d.emptyArm = v; }, 'ea')} />
          <ValueField k="em" label="Moment" unit={data.emptyMomentUnit === 'lb-in/1000' ? 'lb-in ÷ 1000' : 'lb-in'} wide value={data.emptyMoment} ctx={ctx} onChange={(v) => change<LoadingExtract>((d) => { d.emptyMoment = v; }, 'em')} />
        </div>
      </Group>
      <Group title="Stations" hint="Matched to this aircraft’s stations by name, so saved loadings keep working.">
        {data.stations.map((x, i) => (
          <div key={i} className="poh-row">
            <label className="poh-val"><span className="t-sm" style={{ fontWeight: 600 }}>Name</span>
              <input className="inp" style={{ minHeight: 40, fontSize: 15, width: 150 }} aria-label={`Station ${i + 1} name`} value={x.name} onChange={(e) => change<LoadingExtract>((d) => { d.stations[i].name = e.target.value; }, `st/${i}/n`)} />
            </label>
            <ValueField k={`st/${i}/arm`} label="Arm" unit="in" value={x.arm} ctx={ctx} onChange={(v) => change<LoadingExtract>((d) => { d.stations[i].arm = v; }, `st/${i}/arm`)} />
            <ValueField k={`st/${i}/max`} label="Max" unit="lb" value={x.maxWeight} ctx={ctx} onChange={(v) => change<LoadingExtract>((d) => { d.stations[i].maxWeight = v; }, `st/${i}/max`)} />
            {x.note && <span className="t-sm mut" style={{ alignSelf: 'center' }}>{x.note}</span>}
            <RemoveBtn label={`Remove ${x.name}`} onClick={() => change<LoadingExtract>((d) => { d.stations.splice(i, 1); }, `st/${i}`)} />
          </div>
        ))}
      </Group>
      <Group title="Fuel">
        {data.fuelTanks.map((t, i) => (
          <div key={i} className="poh-row">
            <label className="poh-val"><span className="t-sm" style={{ fontWeight: 600 }}>Name</span>
              <input className="inp" style={{ minHeight: 40, fontSize: 15, width: 150 }} aria-label={`Tank ${i + 1} name`} value={t.name} onChange={(e) => change<LoadingExtract>((d) => { d.fuelTanks[i].name = e.target.value; }, `tk/${i}/n`)} />
            </label>
            <ValueField k={`tk/${i}/gal`} label="Usable" unit="gal" value={t.usableGal} ctx={ctx} onChange={(v) => change<LoadingExtract>((d) => { d.fuelTanks[i].usableGal = v; }, `tk/${i}/gal`)} />
            <ValueField k={`tk/${i}/arm`} label="Arm" unit="in" value={t.arm} ctx={ctx} onChange={(v) => change<LoadingExtract>((d) => { d.fuelTanks[i].arm = v; }, `tk/${i}/arm`)} />
            <RemoveBtn label={`Remove ${t.name}`} onClick={() => change<LoadingExtract>((d) => { d.fuelTanks.splice(i, 1); }, `tk/${i}`)} />
          </div>
        ))}
      </Group>
      {data.combinedLimits.length > 0 && (
        <Group title="Combined limits">
          {data.combinedLimits.map((c, i) => (
            <div key={i} className="poh-row">
              <span className="t-sm" style={{ alignSelf: 'center', flex: '1 1 160px' }}><b>{c.name}</b><br /><span className="mut">{c.stations.join(' + ')}</span></span>
              <ValueField k={`cl/${i}`} label="Max" unit="lb" value={c.maxWeight} ctx={ctx} onChange={(v) => change<LoadingExtract>((d) => { d.combinedLimits[i].maxWeight = v; }, `cl/${i}`)} />
              <RemoveBtn label={`Remove ${c.name}`} onClick={() => change<LoadingExtract>((d) => { d.combinedLimits.splice(i, 1); }, `cl/${i}`)} />
            </div>
          ))}
        </Group>
      )}
    </>
  );
}
