// The PAVE items that fill themselves in, worked out from the briefing,
// the chosen aircraft and its weight & balance.
import { fieldElevationFt, type StationData } from '../lib/api';
import { flightCategory } from '../lib/category';
import type { AutoKey, AutoValue, Answer } from '../lib/checklist';
import { ceilingFt, hPaToInHg, parseVisibility } from '../lib/decode';
import { DA_HIGHLIGHT_FT, densityAltitude } from '../lib/densityAltitude';
import type { Minimums } from '../lib/minimums';
import { vaAt } from '../lib/va';
import { checkConditions, upcomingPeriods, type StationInput } from '../lib/verdict';
import type { BriefAircraftChoice } from './BriefAircraft';
import type { AirportPerf } from './PerfCard';

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const ANSWER = { ok: 'go', caution: 'ca', fail: 'ng' } as const;
const worst = (xs: Answer[]): Answer => (xs.includes('ng') ? 'ng' : xs.includes('ca') ? 'ca' : 'go');

export interface AutoInput {
  aircraft: BriefAircraftChoice | null;
  /** Only when a briefing has been run. */
  briefing: { stations: StationInput[]; data: Record<string, StationData>; nowSec: number } | null;
  minimums: Minimums;
  perf: AirportPerf[];
}

export function autoValues({ aircraft, briefing, minimums, perf }: AutoInput): Partial<Record<AutoKey, AutoValue>> {
  const out: Partial<Record<AutoKey, AutoValue>> = {};

  if (aircraft) {
    const r = aircraft.result;
    out.wb = {
      answer: !r.ok ? 'ng' : r.problems.length ? 'ca' : 'go',
      value: `${aircraft.profile.tailNumber}: ${fmt(r.takeoff.weight)} lb takeoff · CG ${r.takeoff.cg.toFixed(2)}${r.ok ? '' : ` · ${r.problems.find((p) => p.level === 'fail')?.text}`}`,
    };
    const va = vaAt(r.takeoff.weight, aircraft.profile);
    if (va.va !== null) out.va = { answer: 'go', value: `Va ${Math.round(va.va)} KIAS at ${fmt(r.takeoff.weight)} lb${va.estimate ? ' (est.)' : ''}` };
  }

  if (briefing) {
    const cat: Answer[] = [], catText: string[] = [];
    const xw: Answer[] = [], xwText: string[] = [];
    const da: Answer[] = [], daText: string[] = [];
    for (const s of briefing.stations) {
      if (!s.metar) {
        cat.push('ng'); catText.push(`${s.icao} no METAR`);
        xw.push('ng'); xwText.push(`${s.icao} no METAR`);
        continue;
      }
      const checks = checkConditions(s.metar, minimums, s.runways, s.variation);
      const [ceil, vis, cross, gust] = checks;
      let a = worst([ANSWER[ceil.result], ANSWER[vis.result]]);
      // A forecast below your minimums soon is a concern, same as the banner.
      if (a === 'go' && s.taf && upcomingPeriods(s.taf, briefing.nowSec).some((p) => checkConditions(p, minimums, s.runways, s.variation).slice(0, 2).some((o) => o.result === 'fail'))) a = 'ca';
      cat.push(a);
      const m = s.metar;
      catText.push(`${s.icao} ${flightCategory(ceilingFt(m.clouds ?? [], m.vertVis), parseVisibility(m.visib))}${a === 'ca' && ceil.result === 'ok' && vis.result === 'ok' ? ' (forecast worse)' : ''}`);

      xw.push(worst([ANSWER[cross.result], ANSWER[gust.result]]));
      xwText.push(`${s.icao} ${cross.value}${gust.value !== 'none' ? `, gusts ${gust.value}` : ''}`);

      const elev = fieldElevationFt(briefing.data[s.icao] ?? {});
      if (elev !== null && m.temp !== null && m.altim) {
        const d = densityAltitude(elev, m.temp, hPaToInHg(m.altim)).densityAltitude;
        da.push(d - elev >= DA_HIGHLIGHT_FT ? 'ca' : 'go');
        daText.push(`${s.icao} ${fmt(d)} ft (${d >= elev ? '+' : '−'}${fmt(Math.abs(d - elev))})`);
      }
    }
    if (cat.length) out.category = { answer: worst(cat), value: `${catText.join(' · ')} (ceiling ${fmt(minimums.ceilingFt)}, vis ${minimums.visibilitySm} SM)` };
    if (xw.length) out.crosswind = { answer: worst(xw), value: `${xwText.join(' · ')} (max ${minimums.maxCrosswindKt} / gust ${minimums.maxGustKt})` };
    if (da.length) out.densityAlt = { answer: worst(da), value: daText.join(' · ') };

    const done = perf.filter((p) => p.best);
    if (done.length && done.length === perf.length) {
      out.runways = {
        answer: worst(done.map((p) => ANSWER[p.best!.status])),
        value: done.map((p) => `${p.icao} ${p.best!.runway} ${p.phase}: ${p.best!.status === 'ok' ? 'fits' : p.best!.reason}`).join(' · '),
      };
    }
  }
  return out;
}

/** Why an auto item has no value yet. */
export function autoMissing(key: AutoKey, hasAircraft: boolean, hasBriefing: boolean): string {
  if (key === 'imsafe') return 'Finish IMSAFE to fill this in';
  if (key === 'wb' || key === 'va') return hasAircraft ? 'No Va in this aircraft’s profile: answer it yourself' : 'Pick an aircraft and loading on the Brief tab';
  if (!hasBriefing) return 'Run a briefing to fill this in';
  if (key === 'runways') return hasAircraft ? 'No POH table or runway data: answer it yourself' : 'Pick an aircraft on the Brief tab';
  return 'Not in the weather data: answer it yourself';
}
