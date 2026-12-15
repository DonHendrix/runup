import { DesktopSettings } from '../components/DesktopSettings';
import { ChecklistEditor } from '../components/ChecklistEditor';
import { CAUTION_BUFFER, DEFAULT_MINIMUMS, type Minimums } from '../lib/minimums';

import type { Theme } from '../lib/userSettings';
export type { Theme };

interface Props {
  minimums: Minimums;
  onMinimumsChange: (m: Minimums) => void;
  theme: Theme;
  onThemeChange: (t: Theme) => void;
}

// Describes each minimum: its label, unit, and how much the − / + buttons change it.
const ROWS: { key: keyof Minimums; name: string; hint: string; unit: string; step: number; max: number }[] = [
  { key: 'ceilingFt', name: 'Ceiling', hint: 'Lowest, ft AGL', unit: 'ft', step: 100, max: 20000 },
  { key: 'visibilitySm', name: 'Visibility', hint: 'Lowest, miles', unit: 'SM', step: 0.5, max: 10 },
  { key: 'maxCrosswindKt', name: 'Crosswind', hint: 'Highest, knots', unit: 'kt', step: 1, max: 50 },
  { key: 'maxGustKt', name: 'Gusts', hint: 'Highest, knots', unit: 'kt', step: 1, max: 60 },
  { key: 'routeNotamNm', name: 'NOTAMs along route', hint: 'Show TFRs and airspace NOTAMs this close to your route', unit: 'NM', step: 5, max: 100 },
  { key: 'navaidNm', name: 'Navaids near route', hint: 'Check NOTAMs for VORs and NDBs this close to your route (waypoint navaids are always checked)', unit: 'NM', step: 5, max: 100 },
  { key: 'pirepNm', name: 'PIREPs near route', hint: 'Show pilot reports this close to your route', unit: 'NM', step: 5, max: 100 },
  { key: 'pirepHours', name: 'PIREP age', hint: 'Show pilot reports this recent', unit: 'h', step: 0.5, max: 6 },
  { key: 'fuelReserveMin', name: 'Fuel reserve', hint: 'Fuel left at landing, minutes at cruise burn. The legal minimum (30 day, 45 night) is always checked too', unit: 'min', step: 5, max: 240 },
  { key: 'maxCruiseAltFt', name: 'Highest cruise altitude', hint: 'The fuel plan won’t suggest higher. Above 12,500 ft you need oxygen after 30 minutes', unit: 'ft', step: 500, max: 18000 },
  { key: 'alternateNm', name: 'Alternate search distance', hint: 'When the destination is marginal, look for alternates this close to it', unit: 'NM', step: 5, max: 150 },
  { key: 'shortestRunwayFt', name: 'Shortest runway (alternates and fuel stops)', hint: 'Used when the aircraft has no POH landing or takeoff table; with one, the POH distance over 50 ft plus your margin must fit', unit: 'ft', step: 100, max: 10000 },
  { key: 'stopGroundMin', name: 'Time at a fuel stop', hint: 'On the ground at each fuel stop: sets when the next flight leaves (its forecast, winds aloft and daylight)', unit: 'min', step: 5, max: 240 },
  { key: 'perfMarginPct', name: 'Distance safety margin', hint: 'Added on top of POH takeoff and landing distances', unit: '%', step: 5, max: 300 },
];

export function SettingsPage({ minimums, onMinimumsChange, theme, onThemeChange }: Props) {
  const set = (key: keyof Minimums, value: number, max: number) => {
    if (!Number.isFinite(value)) return;
    onMinimumsChange({ ...minimums, [key]: Math.min(max, Math.max(0, value)) });
  };

  return (
    <div className="content narrow">
      <div className="page-head">
        <div>
          <h1 className="t-h1">Settings</h1>
          <p className="t-sm mut">Saved on this PC. Minimums apply to every briefing.</p>
        </div>
      </div>

      <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }} aria-labelledby="min-h">
        <h2 id="min-h" className="t-h3">Personal minimums</h2>
        <div className="card" style={{ padding: '4px 16px' }}>
          {ROWS.map((r) => (
            <div className="min-row" key={r.key}>
              <label htmlFor={`min-${r.key}`} style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                <span style={{ fontWeight: 700 }}>{r.name}</span>
                <span className="t-sm mut">{r.hint}</span>
              </label>
              <div className="stepper">
                <button type="button" className="ib" aria-label={`Decrease ${r.name}`} onClick={() => set(r.key, minimums[r.key] - r.step, r.max)}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg>
                </button>
                <input
                  id={`min-${r.key}`}
                  className="inp num"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={r.max}
                  step={r.step}
                  value={minimums[r.key]}
                  onChange={(e) => set(r.key, e.target.valueAsNumber, r.max)}
                  aria-describedby={`unit-${r.key}`}
                />
                <span id={`unit-${r.key}`} className="t-sm mut" style={{ width: 22 }}>{r.unit}</span>
                <button type="button" className="ib" aria-label={`Increase ${r.name}`} onClick={() => set(r.key, minimums[r.key] + r.step, r.max)}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                </button>
              </div>
            </div>
          ))}
        </div>
        <p className="t-sm mut">
          Anything within {CAUTION_BUFFER * 100}% of a limit shows as CAUTION. Crosswind uses the gust speed when it’s gusting. The safety margin multiplies the POH distances: +50% turns 1,000 ft into 1,500 ft.
        </p>
        <div>
          <button type="button" className="btn btn-s btn-sm" onClick={() => onMinimumsChange(DEFAULT_MINIMUMS)}>
            Reset to defaults
          </button>
        </div>
      </section>

      <ChecklistEditor />

      <section className="card" aria-labelledby="disp-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h2 id="disp-h" className="t-h3">Display</h2>
        <div className="seg" role="group" aria-label="Display mode" style={{ width: '100%' }}>
          {(['day', 'dusk', 'night'] as Theme[]).map((t) => (
            <button
              key={t}
              type="button"
              className={`seg-i ${theme === t ? 'on' : ''}`}
              aria-pressed={theme === t}
              onClick={() => onThemeChange(t)}
              style={{ flex: 1, justifyContent: 'center', minHeight: 48, textTransform: 'capitalize' }}
            >
              {t}
            </button>
          ))}
        </div>
        <p className="t-sm mut">Day is high contrast for sunlight. Night is dim and red to protect your night vision.</p>
      </section>

      <DesktopSettings />
    </div>
  );
}
