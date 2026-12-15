import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Minimums } from './lib/minimums';
import { flushSettings, saveSettings } from './lib/settingsStore';
import type { AltitudePick, UserSettings } from './lib/userSettings';
import { readJson, writeJson } from './lib/storage';
import { AircraftPage } from './pages/AircraftPage';
import { BriefingPage } from './pages/BriefingPage';
import { ChecklistPage, type ChecklistContext } from './pages/ChecklistPage';
import { HistoryPage } from './pages/HistoryPage';
import { flushPending, onStoreError } from './lib/aircraftStore';
import { SettingsPage, type Theme } from './pages/SettingsPage';
import { WeightBalancePage } from './pages/WeightBalancePage';
import { HelpPage } from './pages/HelpPage';
import { SidebarClock } from './components/SidebarClock';
import { UpdateBanner } from './components/UpdateBanner';

type Tab = 'brief' | 'check' | 'history' | 'wb' | 'aircraft' | 'settings' | 'help';

const ICON = { width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'brief', label: 'Brief', icon: <svg {...ICON}><path d="M9 4L3 6.5v13L9 17l6 2.5 6-2.5v-13L15 6.5z" /><path d="M9 4v13M15 6.5v13" /></svg> },
  { id: 'check', label: 'Checklist', icon: <svg {...ICON}><path d="M9 6h11M9 12h11M9 18h11" /><path d="M3.5 6l1.5 1.5L7.5 5M3.5 12l1.5 1.5L7.5 11M3.5 18l1.5 1.5L7.5 17" /></svg> },
  { id: 'history', label: 'History', icon: <svg {...ICON}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg> },
  { id: 'wb', label: 'W&B', icon: <svg {...ICON}><path d="M12 4v16M5 20h14M4 8h16" /><path d="M4 8l-2.5 6a2.5 2.5 0 0 0 5 0zM20 8l-2.5 6a2.5 2.5 0 0 0 5 0z" /></svg> },
  { id: 'aircraft', label: 'Aircraft', icon: <svg {...ICON}><path d="M12 2.5c.8 0 1.5.7 1.5 1.5v4.8l7.5 4.7v2l-7.5-2.3v4.5l2 1.5v1.8L12 20l-3.5 1v-1.8l2-1.5v-4.5L3 15.5v-2l7.5-4.7V4c0-.8.7-1.5 1.5-1.5z" /></svg> },
  { id: 'settings', label: 'Settings', icon: <svg {...ICON}><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></svg> },
  { id: 'help', label: 'Help', icon: <svg {...ICON}><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.7" /><path d="M12 17h.01" /></svg> },
];

export function App({ settings }: { settings: UserSettings }) {
  const [tab, setTab] = useState<Tab>('brief');
  // Your settings come from the database (Gate loads them).
  const [minimums, setMinimums] = useState<Minimums>(settings.minimums);
  const [theme, setTheme] = useState<Theme>(settings.theme);
  const [altitudePick, setAltitudePick] = useState<AltitudePick>(settings.altitudePick);
  // What the briefing found, for the PAVE items that fill themselves in.
  // Shown when Runup's database can't be reached or refuses a change.
  const [storeError, setStoreError] = useState<string | null>(null);
  useEffect(() => onStoreError(setStoreError), []);
  // Send any last unsent change (a note being typed) when the page is closed.
  useEffect(() => {
    const flush = () => { void flushPending(); void flushSettings(); };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, []);
  const [checkCtx, setCheckCtx] = useState<ChecklistContext>({ auto: {}, hasAircraft: false, hasBriefing: false, label: '' });
  // The aircraft open on the W&B tab (remembered between visits).
  const [wbAircraft, setWbAircraft] = useState<string | null>(() => readJson<string | null>('runup.wb.aircraft', null));

  const chooseWbAircraft = useCallback((id: string | null) => {
    setWbAircraft(id);
    writeJson('runup.wb.aircraft', id);
  }, []);

  function go(t: Tab) {
    setTab(t);
    window.scrollTo(0, 0);
  }

  // "How do I get a key?" and other links open the Help tab at a topic (pages/HelpPage.tsx).
  useEffect(() => {
    const open = (e: Event) => {
      setTab('help');
      const id = (e as CustomEvent<string>).detail;
      setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }), 0);
    };
    window.addEventListener('runup:help', open);
    return () => window.removeEventListener('runup:help', open);
  }, []);

  // Put the theme's colors on the whole page.
  useEffect(() => {
    document.body.className = `rn t-${theme}`;
  }, [theme]);

  function changeMinimums(m: Minimums) {
    setMinimums(m);
    saveSettings({ minimums: m, theme, altitudePick }, setStoreError);
  }
  function changeTheme(t: Theme) {
    setTheme(t);
    saveSettings({ minimums, theme: t, altitudePick }, setStoreError);
  }
  function changeAltitudePick(a: AltitudePick) {
    setAltitudePick(a);
    saveSettings({ minimums, theme, altitudePick: a }, setStoreError);
  }

  const nextTheme: Record<Theme, Theme> = { day: 'dusk', dusk: 'night', night: 'day' };

  const [clearCount, setClearCount] = useState(0);
  function clearBriefing() {
    if (!confirm('Clear the briefing? Save it first if you want it in History. Your aircraft and checklist answers are kept.')) return;
    setClearCount((n) => n + 1);
    go('brief');
  }

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M12 2.5c.8 0 1.5.7 1.5 1.5v4.8l7.5 4.7v2l-7.5-2.3v4.5l2 1.5v1.8L12 20l-3.5 1v-1.8l2-1.5v-4.5L3 15.5v-2l7.5-4.7V4c0-.8.7-1.5 1.5-1.5z" /></svg>
          Runup
        </div>
        <nav className="nav" aria-label="Main">
          {TABS.map((t) => (
            <button key={t.id} className={`nav-i ${tab === t.id ? 'on' : ''}`} aria-current={tab === t.id ? 'page' : undefined} onClick={() => go(t.id)}>
              {t.icon}
              {t.label}
            </button>
          ))}
        </nav>
        <div className="side-foot">
          <SidebarClock />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-s btn-sm" onClick={() => changeTheme(nextTheme[theme])} aria-label={`Display mode: ${theme}. Click to change.`}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" /></svg>
              <span style={{ textTransform: 'capitalize' }}>{theme}</span>
            </button>
            <button className="btn btn-s btn-sm" onClick={clearBriefing}>Clear briefing</button>
          </div>
        </div>
      </aside>

      <main className="main">
        <UpdateBanner />
        {storeError && (
          <div className="card error" role="alert" style={{ margin: '16px 32px 0', display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 700 }}>Your saved data couldn’t be reached: {storeError}</span>
            <button type="button" className="btn btn-s btn-sm" onClick={() => window.location.reload()}>Reload</button>
          </div>
        )}
        {/* Pages stay mounted so the briefing isn't lost when you visit another tab. */}
        <div hidden={tab !== 'brief'}><BriefingPage minimums={minimums} altitudePick={altitudePick} onAltitudePick={changeAltitudePick} clearCount={clearCount} onOpenWb={(id) => { chooseWbAircraft(id); go('wb'); }} onOpenChecklist={() => go('check')} onChecklistContext={setCheckCtx} /></div>
        <div hidden={tab !== 'check'}><ChecklistPage ctx={checkCtx} visible={tab === 'check'} onDone={() => go('brief')} /></div>
        <div hidden={tab !== 'history'}><HistoryPage visible={tab === 'history'} /></div>
        <div hidden={tab !== 'wb'}>
          <WeightBalancePage aircraftId={wbAircraft} onAircraftChange={chooseWbAircraft} onGoToAircraft={() => go('aircraft')} />
        </div>
        <div hidden={tab !== 'aircraft'}>
          <AircraftPage onOpenWb={(id) => { chooseWbAircraft(id); go('wb'); }} />
        </div>
        <div hidden={tab !== 'settings'}>
          <SettingsPage minimums={minimums} onMinimumsChange={changeMinimums} theme={theme} onThemeChange={changeTheme} />
        </div>
        <div hidden={tab !== 'help'}><HelpPage /></div>
      </main>
    </div>
  );
}
