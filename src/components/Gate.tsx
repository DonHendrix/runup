// The door before the app: the welcome notice the first time, then the app itself.
import { useEffect, useState } from 'react';
import { App } from '../App';
import { acceptTerms, getWelcome, type Welcome } from '../lib/appApi';
import { cachedTheme, loadSettings } from '../lib/settingsStore';
import type { UserSettings } from '../lib/userSettings';
import { DESKTOP_TERMS_TEXT } from '../lib/desktopPrefs';

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; welcome: Welcome };

export function Gate() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    document.body.className = `rn t-${cachedTheme()}`;
    let alive = true;
    getWelcome().then(
      (welcome) => { if (alive) setState({ kind: 'ready', welcome }); },
      (e: unknown) => { if (alive) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) }); },
    );
    return () => { alive = false; };
  }, []);

  if (state.kind === 'loading') return <Screen title="Runup"><p className="mut">Starting…</p></Screen>;
  if (state.kind === 'error') {
    return (
      <Screen title="Runup can’t start">
        <p>{state.message}</p>
        <div><button className="btn btn-p" onClick={() => window.location.reload()}>Reload</button></div>
      </Screen>
    );
  }
  const { welcome } = state;
  if (!welcome.termsAccepted) {
    return <Notice version={welcome.termsVersion} onAccepted={() => setState({ kind: 'ready', welcome: { ...welcome, termsAccepted: true } })} />;
  }
  return <WithSettings />;
}

/** Loads your settings from the database, then opens the app. */
function WithSettings() {
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadSettings().then((s) => { document.body.className = `rn t-${s.theme}`; setSettings(s); }, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  if (error) {
    return (
      <Screen title="Runup can’t start">
        <p>Your settings couldn’t be loaded: {error}</p>
        <div><button className="btn btn-p" onClick={() => window.location.reload()}>Reload</button></div>
      </Screen>
    );
  }
  if (!settings) return <Screen title="Runup"><p className="mut">Loading your settings…</p></Screen>;
  return <App settings={settings} />;
}

function Screen({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="gate">
      <div className="card gate-card">
        <div className="brand" style={{ padding: 0 }}>
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M12 2.5c.8 0 1.5.7 1.5 1.5v4.8l7.5 4.7v2l-7.5-2.3v4.5l2 1.5v1.8L12 20l-3.5 1v-1.8l2-1.5v-4.5L3 15.5v-2l7.5-4.7V4c0-.8.7-1.5 1.5-1.5z" /></svg>
          Runup
        </div>
        <h1 className="t-h2">{title}</h1>
        {children}
      </div>
    </main>
  );
}

function Notice({ version, onAccepted }: { version: number; onAccepted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await acceptTerms(version);
      onAccepted();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <Screen title="Welcome to Runup">
      <div className="gate-notice" role="note">
        {DESKTOP_TERMS_TEXT.map((t) => <p key={t}>{t}</p>)}
      </div>
      {error && <p className="card error" role="alert" style={{ margin: 0 }}>{error}</p>}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <button className="btn btn-p" disabled={busy} onClick={accept}>I understand and accept</button>
      </div>
    </Screen>
  );
}
