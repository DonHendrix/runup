// The Help tab: how Runup works, and how to connect your own AI.
import type { ReactNode } from 'react';

const link = (href: string, text?: string) => <a href={href} target="_blank" rel="noopener noreferrer">{text ?? href.replace('https://', '')}</a>;

function Topic({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="card help" aria-labelledby={`${id}-h`} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <h2 id={`${id}-h`} className="t-h3">{title}</h2>
      {children}
    </section>
  );
}

const TOPICS = [
  ['help-start', 'Getting started'],
  ['help-brief', 'Running a briefing'],
  ['help-import', 'Importing a ForeFlight route'],
  ['help-aircraft', 'Aircraft, W&B and performance'],
  ['help-ai', 'Connecting your own AI'],
  ['help-notams', 'NOTAMs and TFRs'],
  ['help-backup', 'Backups and updates'],
] as const;

export type HelpTopic = (typeof TOPICS)[number][0];

/** Opens the Help tab at a topic, from anywhere in the app. */
export function openHelp(topic: HelpTopic) {
  window.dispatchEvent(new CustomEvent('runup:help', { detail: topic }));
}

export function HelpPage() {
  const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return (
    <div className="content">
      <div className="page-head">
        <div>
          <h1 className="t-h1">Help</h1>
          <p className="t-sm mut">How Runup works, and how to set it up.</p>
        </div>
      </div>

      <div className="card c-ca" role="note" style={{ padding: 14, fontWeight: 700, borderLeft: '6px solid var(--ca)' }}>
        Runup is a planning aid, not an official briefing. Always get an official preflight briefing and check NOTAMs through an official source before you fly. You are the pilot in command.
      </div>

      <nav aria-label="Help topics" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {TOPICS.map(([id, title]) => <button key={id} type="button" className="btn btn-s btn-sm" onClick={() => go(id)}>{title}</button>)}
      </nav>

      <Topic id="help-start" title="Getting started">
        <ol className="help-list">
          <li><b>Settings:</b> set your personal minimums (ceiling, visibility, crosswind, gusts) and margins. Every briefing is checked against them.</li>
          <li><b>Aircraft:</b> add your aircraft from its POH and current weight &amp; balance record. This is optional, but without it there's no W&amp;B, performance or fuel check.</li>
          <li><b>Settings → AI</b> (optional): connect your own AI for a written summary and for reading POH tables. See <button type="button" className="btn-link" onClick={() => go('help-ai')}>Connecting your own AI</button>.</li>
          <li><b>Brief:</b> type your departure and destination and press <b>Run briefing</b>.</li>
        </ol>
        <p className="t-sm mut">Everything you enter is saved on this PC only. There's no account and nothing to sign in to.</p>
      </Topic>

      <Topic id="help-brief" title="Running a briefing">
        <p>Enter a departure and destination (for example KMSY and KTYR). Add waypoints in <b>Via</b> if you aren't flying direct, and change the departure time to check the forecast for later.</p>
        <p>The banner at the top gives the result:</p>
        <ul className="help-list">
          <li><b>GO:</b> everything checked is within your minimums and the aircraft's limits.</li>
          <li><b>CAUTION:</b> something is close to a limit. Read why before you go.</li>
          <li><b>NO-GO:</b> something is outside your minimums, the aircraft's limits or your checklist.</li>
          <li><b>CHECKLIST INCOMPLETE:</b> finish the PAVE and IMSAFE checklist (Checklist tab).</li>
        </ul>
        <p>Below the banner: each airport's weather in plain English with the raw METAR and TAF, runway winds, density altitude, the route map with hazards (AIRMETs, SIGMETs, PIREPs, TFRs), NOTAMs, and the fuel plan. <b>Save briefing</b> keeps a copy in History, and <b>Print kneeboard</b> prints a kneeboard sheet.</p>
      </Topic>

      <Topic id="help-import" title="Importing a ForeFlight route">
        <p>Plan the route in ForeFlight, then bring it into Runup instead of typing it again. Runup fills in <b>From</b>, <b>To</b> and <b>Via</b>; aircraft, altitude and departure time stay as you set them in Runup.</p>
        <h3 className="t-h4">From a file</h3>
        <ol className="help-list">
          <li>In ForeFlight, open the route, tap the share button and export it as a <b>Garmin flight plan (.fpl)</b> file.</li>
          <li>Get the file to this PC: email it to yourself, or save it to OneDrive, iCloud Drive or Google Drive.</li>
          <li>On the Briefing tab, click <b>Import ForeFlight route (.fpl)</b> and pick the file, or drag the file onto the Runup window.</li>
        </ol>
        <h3 className="t-h4">By pasting the route</h3>
        <p>Click <b>Paste a route</b> and paste the route text, for example <code>KTPL DCT CWK V17 ACT DCT KDAL</code>. It must start and end with a 4-character airport id.</p>
        <h3 className="t-h4">What comes in</h3>
        <ul className="help-list">
          <li>Airports, VORs, NDBs and named fixes come in by name. Your own user waypoints come in as lat/long points, such as <code>3045N09712W</code> (30°45'N 97°12'W). You can type points like that in Via too.</li>
          <li><b>Airways</b> (Victor, Jet, T and Q routes) are filled in with the points along them, from the FAA list Runup carries: <code>CWK V17 ACT</code> becomes CWK, DARTE, REDDA, CONRA, ROLAC, ACT. Two airways in a row (<code>V17 V15</code>) switch where they meet. This works when you type in Via too. An airway is only followed when the points on both sides of it are on it; otherwise it's left out and Runup says so.</li>
          <li>Departure and arrival procedures (SIDs and STARs) are left out, and Runup says so. A .fpl file already lists every point along the route.</li>
          <li>Up to 40 waypoints. Always check the waypoint names under Via before you run the briefing.</li>
        </ul>
      </Topic>

      <Topic id="help-aircraft" title="Aircraft, W&B and performance">
        <ul className="help-list">
          <li><b>Aircraft tab → Add aircraft:</b> empty weight and moment, stations, fuel tanks, CG envelope and speeds, from your POH and W&amp;B record.</li>
          <li><b>Performance tables:</b> takeoff, landing, climb and cruise tables let Runup check runway length and plan fuel. Type them in, or use <b>Import from POH PDF</b> if you've connected an AI. Check every number the AI reads against the POH page before you tick <b>Verified</b>; only verified numbers are used.</li>
          <li><b>W&amp;B tab:</b> enter people, bags and fuel for weight, CG and the envelope chart at ramp, takeoff and landing. Save loadings you use often.</li>
        </ul>
      </Topic>

      <Topic id="help-ai" title="Connecting your own AI">
        <p>The AI is optional. It writes a short summary of each briefing and can read performance tables from a POH PDF. It never changes the GO / CAUTION / NO-GO result. Without an AI, those parts are hidden and everything else works.</p>
        <p>Runup uses <b>your own</b> AI account, paid by you directly. A briefing summary usually costs about a penny, and reading a POH a little more. A chat subscription (such as Claude Pro or ChatGPT Plus) usually doesn't include this: you need an <b>API key</b> from the provider's developer site, with pay-as-you-go credit. Check each site for current prices.</p>

        <h3 className="t-h4">Claude (Anthropic)</h3>
        <ol className="help-list">
          <li>Go to {link('https://console.anthropic.com')} and sign in or create an account.</li>
          <li>Add credit under <b>Billing</b> (a few dollars lasts a long time).</li>
          <li>Open {link('https://console.anthropic.com/settings/keys', 'API keys')}, click <b>Create key</b>, name it "Runup" and copy it. It starts with <code>sk-ant-</code>.</li>
        </ol>

        <h3 className="t-h4">ChatGPT (OpenAI)</h3>
        <ol className="help-list">
          <li>Go to {link('https://platform.openai.com')} and sign in.</li>
          <li>Add credit under <b>Settings → Billing</b>.</li>
          <li>Open {link('https://platform.openai.com/api-keys', 'API keys')}, click <b>Create new secret key</b> and copy it. It starts with <code>sk-</code>.</li>
        </ol>

        <h3 className="t-h4">Gemini (Google)</h3>
        <ol className="help-list">
          <li>Go to {link('https://aistudio.google.com/apikey')} and sign in with a Google account.</li>
          <li>Click <b>Create API key</b> and copy it. Set up billing in Google AI Studio if you need more than its free use allows.</li>
        </ol>

        <h3 className="t-h4">Ollama (free, on this PC)</h3>
        <ol className="help-list">
          <li>Install Ollama from {link('https://ollama.com/download')}.</li>
          <li>Open a Command Prompt and run <code>ollama pull gemma3</code> (a model that can also read POH pages).</li>
          <li>No key needed. It's private and free, but slower and less accurate than the online AIs, and needs a fairly powerful PC.</li>
        </ol>

        <h3 className="t-h4">Then, in Runup</h3>
        <ol className="help-list">
          <li>Go to <b>Settings → AI summary and POH import</b>.</li>
          <li>Pick your AI under <b>Which AI</b>, paste the key, and click <b>Save</b>.</li>
          <li>Click <b>Test</b>. It should say the AI answered.</li>
        </ol>
        <p className="t-sm mut">Your key is kept only on this PC. It's never put in a backup file and never sent anywhere except to the AI you picked. Leave <b>Model</b> blank to use Runup's suggested model.</p>
      </Topic>

      <Topic id="help-notams" title="NOTAMs and TFRs">
        <p>By default, NOTAMs come from the <b>Runup NOTAM relay</b>, which keeps an up-to-date copy of the FAA's NOTAMs. You don't need to set anything up. Each airport's NOTAMs are shown in plain English, most important first, with the original FAA text underneath. Airspace NOTAMs and TFRs near your route are placed on the map.</p>
        <p>Every NOTAM box has an <b>Open FAA NOTAM Search</b> button. Runup's NOTAMs are not an official source: always check them in an official briefing.</p>
        <p className="t-sm mut">Settings → NOTAMs also lets you use your own FAA NOTAM API keys, or turn NOTAMs off.</p>
      </Topic>

      <Topic id="help-backup" title="Backups and updates">
        <ul className="help-list">
          <li><b>Settings → Backup and restore → Back up</b> saves your aircraft, loadings, checklist, settings, saved briefings and POH imports to one file. Keep a copy somewhere safe, such as a USB stick or cloud drive. <b>Restore</b> loads it back, for example on a new PC.</li>
          <li>Runup checks for a new version each time it opens and offers an <b>Update now</b> button. Your data is kept when you update. You can also check in Settings → About Runup.</li>
        </ul>
      </Topic>
    </div>
  );
}
