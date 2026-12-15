// Settings that only the Windows desktop app has: your own AI, where NOTAMs come from,
// Backup / Restore, and About.
import { openHelp } from '../pages/HelpPage';
import { useEffect, useState, type ReactNode } from 'react';
import {
  AI_PROVIDERS, changeDesktopPrefs, getDesktopPrefs, providerInfo,
  type AiProvider, type DesktopPrefsChange, type DesktopPrefsView, type NotamSource,
} from '../lib/desktopPrefs';

type Note = { ok: boolean; text: string } | null;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="card" aria-labelledby={id} style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h2 id={id} className="t-h3">{title}</h2>
      {children}
    </section>
  );
}

const NoteLine = ({ note }: { note: Note }) => (note ? <p className={`t-sm ${note.ok ? 'c-go' : 'c-ng'}`} role="status" style={{ fontWeight: 700 }}>{note.text}</p> : null);

export function DesktopSettings() {
  const [prefs, setPrefs] = useState<DesktopPrefsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { getDesktopPrefs().then(setPrefs, (e) => setError(String(e?.message ?? e))); }, []);
  if (error) return <p className="card error">{error}</p>;
  if (!prefs) return null;
  const save = async (c: DesktopPrefsChange) => {
    const next = await changeDesktopPrefs(c);
    setPrefs(next);
    return next;
  };
  return (
    <>
      <AiSection prefs={prefs} save={save} />
      <NotamSection prefs={prefs} save={save} />
      <BackupSection />
      <Section id="about-h" title="About Runup">
        <p className="t-sm">Runup for Windows, version {prefs.version}.</p>
        <CheckUpdates />
        <p className="t-sm mut" style={{ overflowWrap: 'anywhere' }}>Your aircraft, settings and briefings are saved only on this PC, in {prefs.dataFile || 'the app’s data folder'}. Use Backup to keep a copy.</p>
        <p className="t-sm mut">Weather, winds aloft, airports, AIRMETs, SIGMETs and PIREPs come from aviationweather.gov; TFRs from tfr.faa.gov. Runup is a decision aid only, not an official briefing.</p>
      </Section>
    </>
  );
}

// ---------- AI ----------

function AiSection({ prefs, save }: { prefs: DesktopPrefsView; save: (c: DesktopPrefsChange) => Promise<DesktopPrefsView> }) {
  const [key, setKey] = useState('');
  const [model, setModel] = useState(prefs.aiModel);
  const [ollamaUrl, setOllamaUrl] = useState(prefs.ollamaUrl);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const p = prefs.aiProvider;
  const info = providerInfo(p);
  const keyEnd = prefs.aiKeySet[p];
  useEffect(() => { setModel(prefs.aiModel); setKey(''); }, [prefs.aiProvider, prefs.aiModel]);

  const run = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setNote(null);
    try { await what(); } catch (e) { setNote({ ok: false, text: e instanceof Error ? e.message : String(e) }); } finally { setBusy(false); }
  };
  const saveAll = () => run(async () => {
    await save({ aiModel: model, ...(p === 'ollama' ? { ollamaUrl } : {}), ...(key.trim() ? { aiKey: { provider: p, key: key.trim() } } : {}) });
    setKey('');
    setNote({ ok: true, text: 'Saved.' });
  });
  const test = () => run(async () => {
    const r = await fetch('/api/desktop/ai-test', { method: 'POST' });
    const body = await r.json();
    setNote({ ok: !!body.ok, text: body.message ?? body.error ?? `Test answered ${r.status}` });
  });

  return (
    <Section id="ai-h" title="AI summary and POH import">
      <p className="t-sm mut">Runup uses your own AI account. A briefing summary costs about a penny; reading a POH costs a little more. Without an AI, the summary and POH import are simply hidden. Note: a Claude Pro or ChatGPT Plus subscription doesn’t include an API key; the key comes from the developer site linked below, with pay-as-you-go credit.</p>
      <p className="t-sm"><button type="button" className="btn-link" onClick={() => openHelp('help-ai')}>How do I get a key? Step-by-step help</button></p>
      <label className="t-sm" style={{ fontWeight: 700 }} htmlFor="ai-prov">Which AI</label>
      <select id="ai-prov" className="inp" value={p} disabled={busy} onChange={(e) => void run(() => save({ aiProvider: e.target.value as AiProvider }))}>
        {AI_PROVIDERS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
      </select>
      {p !== 'none' && (
        <>
          {p !== 'ollama' ? (
            <>
              <label className="t-sm" style={{ fontWeight: 700 }} htmlFor="ai-key">API key {keyEnd ? <span className="mut">(saved, ends in …{keyEnd})</span> : null}</label>
              <input id="ai-key" className="inp" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={keyEnd ? 'Paste a new key to replace it' : info.keyHint} />
              <p className="t-sm mut">Get a key at <a href={info.keyUrl} target="_blank" rel="noopener noreferrer">{info.keyUrl.replace('https://', '')}</a>. It’s kept only on this PC and never put in a backup.</p>
            </>
          ) : (
            <>
              <label className="t-sm" style={{ fontWeight: 700 }} htmlFor="ai-ollama">Ollama address</label>
              <input id="ai-ollama" className="inp" value={ollamaUrl} onChange={(e) => setOllamaUrl(e.target.value)} />
              <p className="t-sm mut">Install Ollama from <a href="https://ollama.com/download" target="_blank" rel="noopener noreferrer">ollama.com</a>, then download a model that can read pictures (for POH import), for example <b>ollama pull gemma3</b>. Free and private, but slower and less accurate than the online AIs.</p>
            </>
          )}
          <label className="t-sm" style={{ fontWeight: 700 }} htmlFor="ai-model">Model</label>
          <input id="ai-model" className="inp" value={model} onChange={(e) => setModel(e.target.value)} placeholder={info.defaultModel} />
          <p className="t-sm mut">Leave blank to use {info.defaultModel}.</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-p btn-sm" disabled={busy} onClick={() => void saveAll()}>Save</button>
            {p === 'ollama' || keyEnd ? <button type="button" className="btn btn-s btn-sm" disabled={busy} onClick={() => void test()}>{busy ? 'Working…' : 'Test'}</button> : null}
            {keyEnd && p !== 'ollama' && <button type="button" className="btn btn-d btn-sm" disabled={busy} onClick={() => void run(async () => { await save({ aiKey: { provider: p, key: '' } }); setNote({ ok: true, text: 'Key removed.' }); })}>Remove key</button>}
          </div>
        </>
      )}
      <NoteLine note={note} />
    </Section>
  );
}

// ---------- NOTAMs ----------

const SOURCES: { id: NotamSource; label: string; about: string }[] = [
  { id: 'relay', label: 'Runup NOTAM relay', about: 'A copy of the FAA’s NOTAMs, kept up to date by the Runup NOTAM service. Nothing to set up.' },
  { id: 'faa', label: 'My own FAA keys', about: 'For pilots with their own FAA NOTAM API keys (from 7-AWA-NAIMES@faa.gov). Runup keeps its own copy on this PC while it’s open: a large download once a day, then small updates every few minutes.' },
  { id: 'off', label: 'Off', about: 'No NOTAMs in Runup. Each airport gets a button that opens the FAA NOTAM Search.' },
];

interface CopyStatus { source?: string; answered?: number | null; downloaded?: boolean; notamsInCopy?: number; minutesOld?: number | null; lastError?: string | null; upToDateAsOf?: string | null }

function NotamSection({ prefs, save }: { prefs: DesktopPrefsView; save: (c: DesktopPrefsChange) => Promise<DesktopPrefsView> }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const [faaId, setFaaId] = useState('');
  const [faaSecret, setFaaSecret] = useState('');
  const [status, setStatus] = useState<CopyStatus | null>(null);

  const refresh = () => fetch('/api/notams/status').then((r) => r.json()).then(setStatus, () => setStatus(null));
  useEffect(() => { void refresh(); }, [prefs.notamSource]);

  const run = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setNote(null);
    try { await what(); } catch (e) { setNote({ ok: false, text: e instanceof Error ? e.message : String(e) }); } finally { setBusy(false); void refresh(); }
  };

  return (
    <Section id="notam-h" title="NOTAMs">
      <p className="t-sm c-ca" style={{ fontWeight: 700 }}>NOTAMs in Runup are not an official FAA source. Always check NOTAMs with an official source (1800wxbrief.com or the FAA NOTAM Search) before flight.</p>
      <div className="seg" role="group" aria-label="Where NOTAMs come from" style={{ width: '100%', flexWrap: 'wrap' }}>
        {SOURCES.map((s) => (
          <button key={s.id} type="button" className={`seg-i ${prefs.notamSource === s.id ? 'on' : ''}`} aria-pressed={prefs.notamSource === s.id} disabled={busy}
            onClick={() => void run(() => save({ notamSource: s.id }))} style={{ flex: 1, justifyContent: 'center', minHeight: 44 }}>
            {s.label}
          </button>
        ))}
      </div>
      <p className="t-sm mut">{SOURCES.find((s) => s.id === prefs.notamSource)?.about}</p>

      {prefs.notamSource === 'relay' && status && <p className="t-sm">{relayText(status)}</p>}

      {prefs.notamSource === 'faa' && (
        <>
          <label className="t-sm" style={{ fontWeight: 700 }} htmlFor="faa-id">FAA client ID (KEY) {prefs.faaKeysSet && <span className="mut">(saved)</span>}</label>
          <input id="faa-id" className="inp" type="password" autoComplete="off" value={faaId} onChange={(e) => setFaaId(e.target.value)} placeholder={prefs.faaKeysSet ? 'Paste to replace' : ''} />
          <label className="t-sm" style={{ fontWeight: 700 }} htmlFor="faa-secret">FAA client secret (SECRET)</label>
          <input id="faa-secret" className="inp" type="password" autoComplete="off" value={faaSecret} onChange={(e) => setFaaSecret(e.target.value)} placeholder={prefs.faaKeysSet ? 'Paste to replace' : ''} />
          <label className="t-sm" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" checked={prefs.faaEnv === 'test'} disabled={busy} onChange={(e) => void run(() => save({ faaEnv: e.target.checked ? 'test' : 'production' }))} />
            My keys are for the FAA test environment (sample NOTAMs, not for flight)
          </label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-p btn-sm" disabled={busy || !faaId.trim() || !faaSecret.trim()} onClick={() => void run(async () => {
              await save({ faaClientId: faaId.trim(), faaClientSecret: faaSecret.trim() });
              setFaaId(''); setFaaSecret('');
              setNote({ ok: true, text: 'Saved. The first download has started; it can take a few minutes.' });
            })}>Save keys</button>
            <button type="button" className="btn btn-s btn-sm" disabled={busy || !prefs.faaKeysSet} onClick={() => void run(async () => {
              const r = await (await fetch('/api/desktop/sync', { method: 'POST' })).json();
              setNote({ ok: !/fail/i.test(r.notams), text: `NOTAMs: ${r.notams}` });
            })}>{busy ? 'Working…' : 'Update now'}</button>
            {prefs.faaKeysSet && <button type="button" className="btn btn-d btn-sm" disabled={busy} onClick={() => void run(() => save({ faaClientId: '', faaClientSecret: '' }))}>Remove keys</button>}
          </div>
          {status && <p className="t-sm">{copyText(status)}</p>}
        </>
      )}
      <NoteLine note={note} />
    </Section>
  );
}

function relayText(s: CopyStatus): string {
  if (s.answered === null || s.answered === undefined) return 'The relay can’t be reached right now (no internet?).';
  if (s.answered === 403) return 'The relay isn’t open to the public yet.';
  if (s.answered !== 200) return `The relay answered ${s.answered}.`;
  return s.minutesOld !== null && s.minutesOld !== undefined
    ? `Relay working: ${s.notamsInCopy?.toLocaleString() ?? '?'} NOTAMs, updated ${s.minutesOld} min ago.`
    : 'Relay working.';
}

function copyText(s: CopyStatus): string {
  if (!s.downloaded) return s.lastError ? `Not downloaded yet. Last try: ${s.lastError}` : 'Not downloaded yet.';
  return `${s.notamsInCopy?.toLocaleString()} NOTAMs on this PC, updated ${s.minutesOld} min ago.${s.lastError ? ` Last problem: ${s.lastError}` : ''}`;
}

// ---------- Backup / Restore ----------

function BackupSection() {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const run = async (what: () => Promise<string | null>) => {
    setBusy(true);
    setNote(null);
    try {
      const text = await what();
      if (text) setNote({ ok: true, text });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const backup = () => run(async () => {
    const [{ save }, { writeTextFile }] = await Promise.all([import('@tauri-apps/plugin-dialog'), import('@tauri-apps/plugin-fs')]);
    const path = await save({ title: 'Save Runup backup', defaultPath: `runup-backup-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'Runup backup', extensions: ['json'] }] });
    if (!path) return null;
    const data = await (await fetch('/api/desktop/backup')).json();
    await writeTextFile(path, JSON.stringify(data, null, 2));
    return `Saved ${data.aircraft?.length ?? 0} aircraft and ${data.briefings?.length ?? 0} briefings to ${path}.`;
  });

  const restore = () => run(async () => {
    const [{ open }, { readTextFile }] = await Promise.all([import('@tauri-apps/plugin-dialog'), import('@tauri-apps/plugin-fs')]);
    const path = await open({ title: 'Open a Runup backup', multiple: false, directory: false, filters: [{ name: 'Runup backup', extensions: ['json'] }] });
    if (!path || Array.isArray(path)) return null;
    let body: unknown;
    try { body = JSON.parse(await readTextFile(path)); } catch { throw new Error('That file isn’t a Runup backup.'); }
    if (!confirm('Restore this backup? Your aircraft, loadings, checklist and settings here are replaced by the ones in the file. Briefings in the file are added to your History.')) return null;
    const r = await fetch('/api/desktop/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error ?? `Restore answered ${r.status}`);
    alert(`Restored ${j.aircraft} aircraft, added ${j.briefings} briefings and ${j.drafts} POH imports. Runup will now reload.`);
    window.location.reload();
    return null;
  });

  return (
    <Section id="backup-h" title="Backup and restore">
      <p className="t-sm mut">Everything is saved on this PC only. A backup file holds your aircraft, loadings, checklist, settings, briefings and POH imports (not your AI or FAA keys). Use it to move to a new PC. You can also restore a file from Runup on the web (Settings → Your account → Export). To give one aircraft to a friend, use Export on the Aircraft page.</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-p btn-sm" disabled={busy} onClick={() => void backup()}>Back up…</button>
        <button type="button" className="btn btn-s btn-sm" disabled={busy} onClick={() => void restore()}>Restore…</button>
      </div>
      <NoteLine note={note} />
    </Section>
  );
}

// ---------- Updates ----------

function CheckUpdates() {
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<import('../desktop/updates').Available | null>(null);
  const checkNow = async () => {
    setBusy(true);
    setNote(null);
    try {
      const u = await import('../desktop/updates');
      const a = await u.findUpdate();
      setFound(a);
      setNote(a ? { ok: true, text: `Runup ${a.version} is available.` } : { ok: true, text: 'You have the newest version.' });
    } catch (e) {
      setNote({ ok: false, text: `Couldn’t check for updates: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  };
  const install = async () => {
    if (!found) return;
    setBusy(true);
    try {
      const u = await import('../desktop/updates');
      await u.installUpdate(found, (pct) => setNote({ ok: true, text: `Downloading… ${pct}%. Runup restarts by itself when it’s done.` }));
    } catch (e) {
      setNote({ ok: false, text: `The update didn’t install: ${e instanceof Error ? e.message : String(e)}` });
      setBusy(false);
    }
  };
  return (
    <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-s btn-sm" disabled={busy} onClick={() => void checkNow()}>{busy ? 'Working…' : 'Check for updates'}</button>
        {found && <button type="button" className="btn btn-p btn-sm" disabled={busy} onClick={() => void install()}>Update to {found.version}</button>}
      </div>
      <NoteLine note={note} />
    </>
  );
}
