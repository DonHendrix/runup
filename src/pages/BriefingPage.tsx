import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AirportCard } from '../components/AirportCard';
import { BriefAircraftCard, useBriefAircraft, wbChecks } from '../components/BriefAircraft';
import { autoValues } from '../components/checklistAuto';
import { AiSummaryCard, buildSnapshot, buildSummaryRequest, fetchNotams, fetchSummary, NavaidNotamSection, navaidFindings, NotamSection, RouteNotamSection, saveBriefing, SaveBriefingCard, type AiState, type StationView } from '../components/BriefingExtras';
import { plainText } from '../lib/notamPlain';
import type { NotamResult, RouteLine } from '../lib/apiTypes';
import { useChecklist } from '../components/useChecklist';
import { airportPerf, PerfCard, perfChecks, type AirportPerf, type PerfOverrides } from '../components/PerfCard';
import { RouteMap, type MapStation } from '../components/RouteMap';
import { localInput, RouteFuelCard, routeFuel, useWindsAloft, type AiPickView, type PowerSetting } from '../components/RouteFuelCard';
import { TripWeatherCard } from '../components/TripWeatherCard';
import { HazardsCard, useRouteHazards } from '../components/HazardsCard';
import { hazardChecks, hazardItems, hazardLines, TFR_NEAR_NM } from '../lib/hazards';
import { KneeboardSheet } from '../components/KneeboardSheet';
import { kneeboard } from '../lib/kneeboard';
import { loadFrequencies, type FreqData } from '../lib/frequencies';
import { AlternatesCard, useAlternateCandidates } from '../components/AlternatesCard';
import { alternateLines, findAlternates, type AltCandidate } from '../lib/alternates';
import { arrivalWindow, departureWindow, estimateArrival, nearestTaf, NEARBY_TAF_NM, tripLines, tripRow, type NearbyTaf } from '../lib/tafWindow';
import { checkPick, choicesFor, everyOption } from '../lib/altitudePick';
import { hm, isNight, planChecks } from '../lib/flightPlan';
import { FuelStopsCard, pickOf, planTrip, useStopSearch, type StopPick } from '../components/FuelStopsCard';
import { asStation, isFuelOutage, usableRunways } from '../lib/fuelStops';
import type { AltitudePick } from '../lib/userSettings';
import { computeWb, type WbResult } from '../lib/wb';

import { VerdictBanner } from '../components/VerdictBanner';
import { fetchMetarsInBox, fetchTafsInBox, fetchWeather, position, type Metar, type StationData } from '../lib/api';
import { flightCategory } from '../lib/category';
import { ceilingFt, parseVisibility } from '../lib/decode';
import { courseTrue, distanceNm, distanceToPathNm, fitRoute, pathBox, pathNm, routeBox, type LatLon } from '../lib/geo';
import { allAirways, expandAirways, mightBeAirway } from '../lib/airways';
import { lookupWaypoints, MAX_VIA, navaidsNear, nearNavaids, pickWaypoints, routeText, splitVia, type NearNavaid, type Waypoint } from '../lib/route';
import { ViaField } from '../components/ViaField';
import { RouteImport } from '../components/RouteImport';
import { variationFor, type Variation } from '../lib/magvar';
import type { Minimums } from '../lib/minimums';
import { readJson, writeJson } from '../lib/storage';
import { briefingVerdict, withChecklist, type ExtraChecks, type StationInput } from '../lib/verdict';
import type { ChecklistContext } from './ChecklistPage';

interface Briefing {
  from: string;
  to: string;
  /** Waypoints between them, in order (empty = direct). */
  via: Waypoint[];
  /** VORs and NDBs near the route, and waypoint navaids: their NOTAMs are checked. */
  navaids: NearNavaid[];
  stations: Record<string, StationData>;
  nearby: Metar[]; // other airports reporting weather near the route
  /** For an airport with no TAF: the closest one within 25 NM. */
  nearbyTafs: Record<string, NearbyTaf | null>;
  fetchedAt: number; // seconds since 1970
}

/** Show weather for airports within this many nautical miles of the route line. */
const NEARBY_NM = 25;

/** Running out of fuel is the Route & fuel check's NO-GO, so the W&B doesn't report it a second time. */
function briefingWb(r: WbResult): WbResult {
  const problems = r.problems.filter((p) => !p.fuelShort);
  return { ...r, problems, ok: !problems.some((p) => p.level === 'fail') };
}

const categoryOf = (m: Metar) => flightCategory(ceilingFt(m.clouds ?? [], m.vertVis), parseVisibility(m.visib));

/** Finds METARs within NEARBY_NM of the route (along every leg). Never fails the briefing: the map just shows fewer dots. */
async function nearbyMetars(stations: Record<string, StationData>, from: string, to: string, via: Waypoint[]): Promise<Metar[]> {
  const a = position(stations[from] ?? {});
  const b = position(stations[to] ?? {});
  if (!a || !b) return [];
  const path = [a, ...via.map((w) => w.pos), b];
  try {
    const all = await fetchMetarsInBox(pathBox(path, NEARBY_NM));
    return all.filter(
      (m) => m.icaoId !== from && m.icaoId !== to && m.lat !== undefined && m.lon !== undefined &&
        distanceToPathNm({ lat: m.lat, lon: m.lon }, path) <= NEARBY_NM,
    );
  } catch {
    return [];
  }
}

/** The closest TAF within NEARBY_TAF_NM, for each airport that has none. Never fails the briefing. */
async function borrowTafs(stations: Record<string, StationData>, ids: string[]): Promise<Record<string, NearbyTaf | null>> {
  const out: Record<string, NearbyTaf | null> = {};
  for (const id of ids) {
    const pos = position(stations[id] ?? {});
    if (stations[id]?.taf || !pos) continue;
    try {
      const box = routeBox(pos, pos, NEARBY_TAF_NM);
      const [tafs, metars] = await Promise.all([fetchTafsInBox(box), fetchMetarsInBox(box).catch(() => [] as Metar[])]);
      const where = Object.fromEntries(metars.filter((m) => m.lat !== undefined && m.lon !== undefined).map((m) => [m.icaoId, { lat: m.lat!, lon: m.lon! }]));
      out[id] = nearestTaf(pos, tafs, where, id);
    } catch {
      out[id] = null;
    }
  }
  return out;
}

const ICAO = /^[A-Z0-9]{4}$/;
const LAST_ROUTE = 'runup.lastRoute';

export function BriefingPage({ minimums, altitudePick, onAltitudePick, onOpenWb, onOpenChecklist, onChecklistContext, clearCount }: {
  minimums: Minimums;
  /** What the Route & fuel card suggests (saved in your settings). */
  altitudePick: AltitudePick;
  onAltitudePick: (a: AltitudePick) => void;
  /** Goes up by one each time "Clear briefing" is pressed. */
  clearCount: number;
  onOpenWb: (aircraftId: string) => void;
  onOpenChecklist: () => void;
  /** Tells the Checklist tab what the briefing found, for the auto-filled PAVE items. */
  onChecklistContext: (ctx: ChecklistContext) => void;
}) {
  const ac = useBriefAircraft();
  const [perfOverrides, setPerfOverrides] = useState<PerfOverrides>({ lengths: {}, grass: {}, askOn: [] });
  const last = readJson(LAST_ROUTE, { from: '', to: '', via: '' });
  const [from, setFrom] = useState(last.from);
  const [to, setTo] = useState(last.to);
  const [viaText, setViaText] = useState(last.via ?? '');
  const [freqs, setFreqs] = useState<FreqData | null>(null);
  const [viaFound, setViaFound] = useState<Record<string, Waypoint[]> | null>(null);
  const [viaChecking, setViaChecking] = useState(false);
  const [viaError, setViaError] = useState<string | null>(null);
  const [viaNote, setViaNote] = useState<string | null>(null); // airways filled in
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [ai, setAi] = useState<AiState | null>(null);
  const [notams, setNotams] = useState<NotamResult | null>(null);
  const [depart, setDepart] = useState(''); // "" = now
  const [altitude, setAltitude] = useState<number | null>(null); // null = the suggested one
  const [power, setPower] = useState<{ aircraftId: string; setting: PowerSetting } | null>(null); // null = the aircraft's usual
  const [altAsked, setAltAsked] = useState<number | null>(null); // "Find alternates" pressed for this briefing
  // Fuel stops you picked, for one route (from, waypoints, to), with your altitude for each flight.
  const [stopState, setStopState] = useState<{ route: string; stops: StopPick[]; alts: (number | null)[] } | null>(null);
  const [stopsAsked, setStopsAsked] = useState<string | null>(null); // "Add a fuel stop" pressed for this route
  const [stopData, setStopData] = useState<Record<string, StationData>>({}); // the stops' weather

  // "Clear briefing" (bottom left): back to an empty form. Aircraft and checklist answers are kept.
  useEffect(() => {
    if (!clearCount) return;
    setFrom('');
    setTo('');
    setViaText('');
    setViaError(null);
    setViaNote(null);
    setBriefing(null);
    setAi(null);
    setNotams(null);
    setError(null);
    setPerfOverrides({ lengths: {}, grass: {}, askOn: [] });
    setDepart('');
    setAltitude(null);
    setPower(null);
    setStopState(null);
    setStopsAsked(null);
    writeJson(LAST_ROUTE, { from: '', to: '', via: '' });
  }, [clearCount]);

  /**
   * Fills in airways typed in "Via" ("CWK V17 ACT" → the points along V17 from CWK to ACT),
   * changes the box to match, and says what was filled in. Returns the new text.
   */
  async function expandVia(text: string): Promise<string> {
    const typed = text.toUpperCase().split(/[\s,;>]+/).filter(Boolean);
    if (!typed.some(mightBeAirway)) return text;
    const ids = splitVia(text);
    const r = expandAirways([from, ...ids, to], await allAirways());
    if (!r.filled.length && !r.warnings.length) return text;
    const inner = r.ids.slice(1, -1);
    const next = inner.join(' ');
    const notes = [...(r.filled.length ? [`Filled in ${r.filled.join('; ')}.`] : []), ...r.warnings];
    if (inner.length > MAX_VIA) notes.push(`That's ${inner.length} waypoints; Runup takes ${MAX_VIA}, so the last ${inner.length - MAX_VIA} were left out. Check the route.`);
    setViaText(next);
    setViaNote(notes.join(' '));
    return next;
  }

  /** Looks up what's typed in "Via", for the chips (filling in any airways first). */
  async function checkVia(text0 = viaText) {
    const text = await expandVia(text0);
    const ids = splitVia(text);
    if (!ids.length) { setViaFound(null); setViaError(null); return {}; }
    setViaChecking(true);
    try {
      const found = await lookupWaypoints(ids);
      setViaFound(found);
      const missing = ids.filter((id) => !found[id]?.length);
      setViaError(missing.length ? `Not found: ${missing.join(', ')}. Check the spelling, or remove ${missing.length === 1 ? 'it' : 'them'}.` : null);
      return found;
    } finally {
      setViaChecking(false);
    }
  }

  const fromOk = ICAO.test(from);
  const toOk = ICAO.test(to);
  const to0 = to;

  async function run(e?: FormEvent, toOverride?: string) {
    e?.preventDefault();
    const to = toOverride ?? to0;
    if (!fromOk || !ICAO.test(to)) return;
    setLoading(true);
    setError(null);
    writeJson(LAST_ROUTE, { from, to, via: viaText });
    try {
      // Waypoints first: a name that isn't found stops the briefing, so you can fix it.
      const viaNow = from === to ? '' : await expandVia(viaText);
      const viaIds = splitVia(viaNow);
      if (viaNow !== viaText) writeJson(LAST_ROUTE, { from, to, via: viaNow });
      const found = viaIds.length ? await checkVia(viaNow) : {};
      if (viaIds.some((id) => !found[id]?.length)) return;
      const ids = from === to ? [from] : [from, to];
      const stations = await fetchWeather(ids);
      const start = position(stations[from] ?? {});
      const via = start ? pickWaypoints(viaIds, found, start).filter((w): w is Waypoint => !!w) : [];
      const end = position(stations[to] ?? {});
      const legsPath = start && end && from !== to ? [start, ...via.map((w) => w.pos), end] : [];
      const [nearby, nearbyTafs, navaids] = await Promise.all([
        nearbyMetars(stations, from, to, via), borrowTafs(stations, ids),
        legsPath.length ? navaidsNear(legsPath, minimums.navaidNm, via).catch(() => nearNavaids([], legsPath, minimums.navaidNm, via)) : Promise.resolve([]),
      ]);
      setAi({ status: 'loading' });
      setNotams(null);
      setBriefing({ from, to, via, navaids, stations, nearby, nearbyTafs, fetchedAt: Date.now() / 1000 });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  // Magnetic variation for each airport (from the airport data, else the World Magnetic Model).
  const variations: Record<string, Variation> = {};
  if (briefing) {
    for (const [icao, s] of Object.entries(briefing.stations)) {
      const pos = position(s);
      variations[icao] = variationFor(s.airport?.magdec, pos?.lat, pos?.lon);
    }
  }

  // Route & fuel: winds aloft, best altitude and the fuel plan.
  const windsState = useWindsAloft(briefing?.fetchedAt ?? null);
  const departSec = depart ? new Date(depart).getTime() / 1000 : (briefing?.fetchedAt ?? Date.now() / 1000);
  const myPower = power && power.aircraftId === ac.choice?.profile.id ? power.setting : null;
  const fuelArgs = briefing && briefing.from !== briefing.to
    ? {
        choice: ac.choice, from: briefing.from, to: briefing.to, stations: briefing.stations,
        variation: variations[briefing.from]?.degrees ?? 0, windsState, departSec, minimums,
        pickBy: altitudePick === 'fuel' ? 'fuel' as const : 'time' as const,
        via: briefing.via,
      }
    : null;
  const rf0 = fuelArgs ? routeFuel({ ...fuelArgs, chosenAltitude: altitude, power: myPower }) : null;
  // Every altitude at every power setting: sent to Claude, and used to check its pick.
  const everything = rf0?.input ? everyOption(rf0.input) : [];
  // Claude's pick (AI recommendation): used unless you've changed the altitude or power since.
  const aiDone = ai && ai.status !== 'loading' ? ai : null;
  const outcome = aiDone?.altitudePick ? checkPick(everything, aiDone.altitudePick) : null;
  const yours = myPower !== null || altitude !== null;
  const aiOk = altitudePick === 'ai' && outcome && outcome.status !== 'not-found' ? outcome.pick : null;
  const useAi = aiOk && !yours ? aiOk : null;
  // Change just the altitude and Claude's power setting stays; change the power and the altitude is the quickest at it.
  const rf = fuelArgs && aiOk
    ? routeFuel({ ...fuelArgs, chosenAltitude: altitude ?? (myPower ? null : aiOk.option.altitude), power: myPower ?? { rpm: aiOk.rpm, mp: aiOk.mp } })
    : rf0;
  const aiPick: AiPickView | null = altitudePick !== 'ai' ? null
    : !aiDone ? { status: 'waiting' }
    : aiDone.status !== 'ok' ? { status: 'none', why: aiDone.text.replace(/^AI summary unavailable:\s*/, '').replace(/\.$/, '') }
    : !outcome ? { status: 'none', why: aiDone.altitudePick === undefined ? 'the briefing was run before the plan was ready (hit Refresh briefing)' : 'Claude didn’t give a usable pick' }
    : { status: 'checked', outcome, applied: !yours };
  // Fuel stops: suggested when the trip is too long for your fuel (or on request); picked ones split the trip into flights.
  const routeKey = briefing ? [briefing.from, ...briefing.via.map((w) => w.id), briefing.to].join(' ') : '';
  const stops = fuelArgs && stopState?.route === routeKey ? stopState.stops : [];
  const stopIds = stops.map((s) => s.id).join(',');
  useEffect(() => {
    if (!briefing || !stopIds) return;
    let live = true;
    fetchWeather(stopIds.split(',')).then((d) => { if (live) setStopData((old) => ({ ...old, ...d })); }).catch(() => undefined);
    return () => { live = false; };
  }, [stopIds, briefing?.fetchedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const allStations: Record<string, StationData> = briefing ? { ...briefing.stations } : {};
  for (const st of stops) {
    const got = stopData[st.id];
    const base = asStation(st.fa);
    allStations[st.id] = got ? { metar: got.metar, taf: got.taf, airport: got.airport?.runways?.length ? got.airport : base.airport } : base;
    const pos = position(allStations[st.id]) ?? st.pos;
    variations[st.id] ??= variationFor(allStations[st.id].airport?.magdec, pos.lat, pos.lon);
  }
  const fuelType = ac.choice?.profile.fuelTanks[0]?.fuelType ?? 'avgas';
  const tripBase = fuelArgs && ac.choice
    ? {
        choice: ac.choice, from: fuelArgs.from, to: fuelArgs.to, via: briefing!.via, stations: allStations,
        variations: Object.fromEntries(Object.entries(variations).map(([k, v]) => [k, v.degrees])),
        windsState, departSec, minimums, power: myPower, pickBy: fuelArgs.pickBy,
      }
    : null;
  const trip = tripBase && stops.length ? planTrip({ ...tripBase, stops, altitudes: stopState?.alts }) : null;
  const directStatus = rf?.plan?.chosen?.status ?? null;
  const stopsWanted = !!tripBase && (stopsAsked === routeKey || (!stops.length && directStatus === 'fail'));
  const searchKey = tripBase
    ? JSON.stringify([briefing!.fetchedAt, routeKey, ac.choice!.profile.id, ac.choice!.profile.updatedAt, ac.choice!.loading, departSec, myPower, windsState?.status, minimums, fuelArgs!.pickBy])
    : '';
  const search = useStopSearch(tripBase ? { ...tripBase, stations: briefing!.stations } : null, rf?.plan?.chosen?.option.timeMin ?? null, stopsWanted, searchKey);
  const setStopAlt = (k: number, alt: number | null) => setStopState((old) => old && { ...old, alts: Object.assign([...old.alts], { [k]: alt }) });

  // The planned taxi and trip fuel go into the W&B, so the landing weight is right (with stops: the first flight).
  const planned = trip ? trip.flights[0].rf.plan?.chosen : rf?.plan?.chosen;
  const g = (n: number) => `${n.toFixed(1)} gal`;
  const choice = ac.choice && planned
    ? {
        ...ac.choice,
        result: briefingWb(computeWb(ac.choice.profile, { ...ac.choice.loading, taxiGal: planned.taxi, tripGal: Math.max(0, planned.option.tripGal) })),
        fuelNote: Math.abs(ac.choice.loading.taxiGal - planned.taxi) < 0.05 && Math.abs(ac.choice.loading.tripGal - Math.max(0, planned.option.tripGal)) < 0.05 ? undefined : `Weights here use the Route & fuel plan: taxi ${g(planned.taxi)}, trip ${g(Math.max(0, planned.option.tripGal))}. The W&B tab uses your loading’s taxi ${g(ac.choice.loading.taxiGal)} and trip ${g(ac.choice.loading.tripGal)}, so its landing weight can differ.`,
        planned: { taxiGal: planned.taxi, tripGal: Math.max(0, planned.option.tripGal) },
      }
    : ac.choice;
  const acState = { ...ac, choice };

  // Takeoff at the departure, landing at the destination, from the POH tables.
  const perf: AirportPerf[] = [];
  if (briefing && choice) {
    const { profile, result } = choice;
    // With stops: landing and takeoff at each stop, at that flight's weights.
    const list: [string, 'takeoff' | 'landing', number][] = [[briefing.from, 'takeoff', result.takeoff.weight]];
    if (trip) {
      trip.flights.slice(0, -1).forEach((f, k) => {
        list.push([f.to, 'landing', f.wb?.landing.weight ?? result.landing.weight]);
        list.push([f.to, 'takeoff', trip.flights[k + 1].wb?.takeoff.weight ?? result.takeoff.weight]);
      });
      list.push([briefing.to, 'landing', trip.flights[trip.flights.length - 1].wb?.landing.weight ?? result.landing.weight]);
    } else {
      list.push([briefing.to, 'landing', result.landing.weight]);
    }
    for (const [icao, phase, weight] of list) {
      perf.push(airportPerf(profile, icao, phase, weight, allStations[icao] ?? {}, variations[icao]?.degrees ?? 0, minimums.perfMarginPct, perfOverrides));
    }
  }
  const fuelChecks = !choice ? [] : trip
    ? trip.flights.map((f): ExtraChecks | undefined => f.rf.missing
        ? { checked: 1, passed: 0, findings: [{ level: 'fail', title: `${choice.profile.tailNumber} ${f.from} → ${f.to}: no fuel plan`, detail: f.rf.missing }] }
        : planChecks(f.rf.plan, `${choice.profile.tailNumber} ${f.from} → ${f.to}`))
    : [planChecks(rf?.plan ?? null, choice.profile.tailNumber)];
  const extra = [wbChecks(choice), perf.length ? perfChecks(perf) : undefined, ...fuelChecks].filter(Boolean) as ExtraChecks[];
  const extraChecks: ExtraChecks = {
    checked: extra.reduce((s, x) => s + x.checked, 0),
    passed: extra.reduce((s, x) => s + x.passed, 0),
    findings: extra.flatMap((x) => x.findings),
  };
  // A waypoint VOR or NDB that's out of service: CAUTION (nearby ones are only shown).
  if (briefing) extraChecks.findings.push(...navaidFindings(briefing.navaids, notams));
  // The same finding from two flights (e.g. no winds aloft) is shown once.
  extraChecks.findings = extraChecks.findings.filter((f, k, all) => all.findIndex((x) => x.title === f.title && x.level === f.level) === k);
  // Each fuel stop: the W&B after refuelling, a lit runway after dark, and NOTAMs saying the fuel is out.
  if (trip && choice) {
    trip.flights.forEach((f, k) => {
      if (k > 0 && f.wb) {
        for (const pr of f.wb.problems.filter((x) => x.level === 'fail')) {
          extraChecks.findings.push({ level: 'fail', title: `${choice.profile.tailNumber} ${f.from} → ${f.to}: ${pr.text}`, detail: `Weight & balance after refuelling at ${f.from} to ${f.refuel?.toGal.toFixed(1)} gal` });
        }
      }
      const st = stops.find((x) => x.id === f.to);
      const next = trip.flights[k + 1];
      if (st && next && (isNight(st.pos, f.result.arriveSec) || isNight(st.pos, next.result.departSec)) && !usableRunways(st.fa, true).length) {
        extraChecks.findings.push({ level: 'fail', title: `${st.id}: no lit hard-surface runway, and you’d be there after dark`, detail: 'Fuel stop' });
      }
    });
    for (const st of stops) {
      const out = notams?.notams.filter((n) => n.icao === st.id && isFuelOutage(n.text, fuelType)) ?? [];
      if (out.length) extraChecks.findings.push({ level: 'caution', title: `${st.id}: a NOTAM says fuel isn’t available`, detail: plainText(out[0].text) });
    }
  }

  // Your departure and arrival times: the forecast for those times is checked.
  const fromP = briefing ? position(briefing.stations[briefing.from] ?? {}) : null;
  const toP = briefing ? position(briefing.stations[briefing.to] ?? {}) : null;
  // The route: departure, waypoints, destination.
  // With fuel stops, the path goes through them (in order among the waypoints).
  const routeWps: (Waypoint & { stop?: boolean })[] = briefing && briefing.from !== briefing.to
    ? [...briefing.via.map((w, k) => ({ w, at: k + 0.5 })), ...stops.map((st) => ({ w: { id: st.id, kind: 'airport' as const, name: st.name, pos: st.pos, stop: true }, at: st.insertAt }))]
        .sort((a, b) => a.at - b.at).map((x) => x.w)
    : [];
  const path: LatLon[] = fromP && toP && briefing ? [fromP, ...routeWps.map((w) => w.pos), toP] : [];
  const viaIds = routeWps.map((w) => w.id);
  const routeName = briefing ? routeText(briefing.from, viaIds, briefing.to) : '';
  const tripNm = path.length ? pathNm(path) : 0;
  const lastFlight = trip?.flights[trip.flights.length - 1];
  const { arriveSec, estimated: arriveEstimated } = estimateArrival(departSec, tripNm, briefing && briefing.from !== briefing.to ? (lastFlight ? (lastFlight.rf.plan?.chosen ? lastFlight.result.arriveSec : null) : planned?.arriveSec) : departSec);
  const stationInputs: StationInput[] = briefing
    ? [...new Set([briefing.from, briefing.to])].map((icao, i) => {
        const borrowed = briefing.stations[icao]?.taf ? null : briefing.nearbyTafs[icao] ?? null;
        return {
          icao,
          metar: briefing.stations[icao]?.metar,
          taf: briefing.stations[icao]?.taf ?? borrowed?.taf,
          tafFrom: borrowed ? { icao: borrowed.icao, distNm: borrowed.distNm } : undefined,
          runways: briefing.stations[icao]?.airport?.runways,
          variation: variations[icao]?.degrees,
          window: i === 0 && briefing.from !== briefing.to ? departureWindow(departSec) : arrivalWindow(arriveSec),
        };
      })
    : [];
  // Each fuel stop: from an hour before you land until an hour after you leave again.
  if (trip) {
    trip.flights.slice(0, -1).forEach((f, k) => {
      const s = allStations[f.to] ?? {};
      const leave = trip.flights[k + 1].result.departSec;
      // In trip order: after the departure and any earlier stop, before the destination.
      stationInputs.splice(k + 1, 0, {
        icao: f.to, metar: s.metar, taf: s.taf, runways: s.airport?.runways, variation: variations[f.to]?.degrees,
        window: { label: 'arrival', at: f.result.arriveSec, from: f.result.arriveSec - 3600, to: leave + 3600 },
      });
    });
  }
  // A local flight (same airport) is checked from departure to return.
  if (briefing && briefing.from === briefing.to && stationInputs[0]) {
    stationInputs[0].window = { label: 'departure', at: departSec, from: departSec, to: Math.max(departSec + 3600, arriveSec) };
  }
  const tripRows = briefing ? stationInputs.map((s) => tripRow({ ...s, window: s.window! }, briefing.fetchedAt)) : [];

  // Alternates: looked for when the destination is marginal (fails or is close, now or at arrival), or on request.
  const dest = briefing?.to ?? '';
  const destInput = stationInputs.find((s) => s.icao === dest);
  const destMarginal = !!briefing && !!destInput && briefingVerdict([destInput], minimums, briefing.fetchedAt).level !== 'GO';
  const altWanted = !!briefing && (destMarginal || altAsked === briefing.fetchedAt);
  const altState = useAlternateCandidates(briefing?.fetchedAt ?? null, dest, toP, minimums.alternateNm, briefing ? [briefing.from, briefing.to] : [], altWanted);
  const altReady = altState && altState.status === 'ready' && altState.at === briefing?.fetchedAt ? altState : null;
  // Alternates are reached from the last flight (with stops), so its fuel counts.
  const finalPlan = trip ? lastFlight?.rf.plan?.chosen : planned;
  const cruise = finalPlan?.option;
  const alternates = altReady && toP
    ? findAlternates(altReady.candidates, {
        destPos: toP, arriveSec, nowSec: briefing!.fetchedAt, minimums,
        speedKt: cruise?.tas ?? 100,
        fuel: finalPlan && cruise ? { landingGal: finalPlan.landing, gph: cruise.gph } : null,
        landing: choice ? (c: AltCandidate) => {
          const a = airportPerf(choice.profile, c.icao, 'landing', choice.result.landing.weight, { metar: c.metar, taf: c.taf, airport: c.airport }, c.variation, minimums.perfMarginPct, { lengths: {}, grass: {}, askOn: [] });
          if (a.missing || !a.best) return null;
          const b = a.best;
          return b.status === 'ok'
            ? { status: 'ok', text: `${b.runway}: ${b.result.totalReq !== null ? `${Math.round(b.result.totalReq).toLocaleString('en-US')} ft over 50 ft` : 'lands'} of ${b.lengthFt !== null ? `${b.lengthFt.toLocaleString('en-US')} ft` : '?'} ✓` }
            : { status: b.status, text: `runway ${b.runway}: ${b.reason}` };
        } : undefined,
      })
    : null;
  if (destMarginal && altState?.at === briefing?.fetchedAt) {
    if (alternates && !alternates.passing.length) {
      extraChecks.findings.push({ level: 'caution', title: `No alternate within ${minimums.alternateNm} NM meets your minimums`, detail: `${dest} is marginal; the Alternates card shows the closest ones and why they don’t work` });
    } else if (altState?.status === 'failed') {
      extraChecks.findings.push({ level: 'caution', title: `Couldn’t look for alternates near ${dest}`, detail: 'Nearby airports’ weather couldn’t be fetched' });
    }
  }

  // TFRs, SIGMETs, AIRMETs and PIREPs along the route, at your times and cruise altitude.
  const hazardRoute: RouteLine | null = briefing && briefing.from !== briefing.to && path.length >= 2
    ? { from: path[0], to: path[path.length - 1], widthNm: Math.max(minimums.routeNotamNm, TFR_NEAR_NM), path }
    : null;
  const hazardKey = briefing && hazardRoute
    ? [briefing.fetchedAt, path.map((p) => `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`).join(' '), Math.round(departSec / 1800), Math.round(arriveSec / 10800), hazardRoute.widthNm, minimums.pirepNm, minimums.pirepHours].join('|')
    : null;
  const hazState = useRouteHazards(hazardKey, hazardRoute, briefing?.fetchedAt ?? 0, departSec, arriveSec, minimums);
  const cruiseFt = trip
    ? Math.max(...trip.flights.map((f) => f.result.altitude ?? 0)) || null
    : planned?.option.altitude ?? null;
  const hazData = hazState?.status === 'ready' ? hazState.data : null;
  const hazItems = hazData && briefing
    ? hazardItems(hazData, { path, departSec, arriveSec, nowSec: briefing.fetchedAt, cruiseFt, minimums })
    : [];
  const hazChecks = hazardChecks(hazData, hazItems);
  extraChecks.checked += hazChecks.checked;
  extraChecks.passed += hazChecks.passed;
  extraChecks.findings.push(...hazChecks.findings);

  // PAVE items that fill themselves in, and your checklist answers.
  const auto = autoValues({
    aircraft: choice,
    briefing: briefing ? { stations: stationInputs, data: briefing.stations, nowSec: briefing.fetchedAt } : null,
    minimums,
    perf,
  });
  const checklist = useChecklist(auto);
  const ctx: ChecklistContext = {
    auto,
    hasAircraft: !!choice,
    hasBriefing: !!briefing,
    label: [routeName, choice?.profile.tailNumber ?? ''].filter(Boolean).join(' · '),
  };
  const ctxKey = JSON.stringify(ctx);
  useEffect(() => onChecklistContext(ctx), [ctxKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // The verdict is recalculated whenever the briefing, your minimums or the checklist change.
  const verdict = briefing && checklist.result
    ? withChecklist(briefingVerdict(stationInputs, minimums, briefing.fetchedAt, extraChecks), checklist.result)
    : null;

  // AI summary and NOTAMs: asked for once per briefing, after the weather arrives.
  const fromPos0 = briefing ? position(briefing.stations[briefing.from] ?? {}) : null;
  const toPos0 = briefing ? position(briefing.stations[briefing.to] ?? {}) : null;
  const stationViews: StationView[] = briefing
    ? [...new Set([briefing.from, briefing.to])].map((icao, i) => ({ icao, role: i === 0 ? 'Departure' : 'Destination', data: briefing.stations[icao] ?? {}, variation: variations[icao]?.degrees ?? 0 }))
    : [];
  const summaryRequest = () => buildSummaryRequest({
    from: briefing!.from, to: briefing!.to, via: viaIds,
    distanceNm: fromPos0 && toPos0 && briefing!.from !== briefing!.to ? tripNm : null,
    courseTrue: fromPos0 && toPos0 && briefing!.from !== briefing!.to ? courseTrue(fromPos0, toPos0) : null,
    stations: stationViews, nowSec: briefing!.fetchedAt, minimums, verdict: verdict!, aircraft: choice,
    routeLine: routeLine(),
    tripWeather: tripWeatherLines(),
  });
  /** The trip weather and alternates as plain lines (AI summary and History). */
  function tripWeatherLines(): string[] {
    const lines = tripLines(tripRows, arriveEstimated);
    if (alternates) lines.push(...alternateLines(dest, minimums.alternateNm, alternates));
    lines.push(...stopLines());
    lines.push(...hazardLines(hazData, hazItems));
    return lines;
  }
  // The route for NOTAMs along it (none for a local flight): the legs, with waypoints
  // (a long route is sent with fewer points and a wider search, see fitRoute).
  const routeLine = (): RouteLine | null =>
    fromPos0 && toPos0 && briefing!.from !== briefing!.to
      ? fitRoute({
          from: fromPos0, to: toPos0, widthNm: minimums.routeNotamNm, ...(viaIds.length ? { path } : {}),
          navaids: briefing!.navaids.map((n) => ({ id: n.id, lat: n.pos.lat, lon: n.pos.lon })),
        })
      : null;
  useEffect(() => {
    if (!briefing || !verdict) return;
    let live = true;
    void fetchNotams([...new Set([briefing.from, ...stops.map((x) => x.id), briefing.to])], routeLine()).then((n) => { if (live) setNotams(n); });
    return () => { live = false; };
  }, [briefing?.fetchedAt, stopIds]); // eslint-disable-line react-hooks/exhaustive-deps
  // The summary waits for the winds aloft, so Claude gets the full list of altitude options.
  const current = useRef<number | null>(null);
  current.current = briefing?.fetchedAt ?? null;
  const sentFor = useRef<number | null>(null);
  const [aiStops, setAiStops] = useState(''); // the fuel stops the summary was written for
  const windsReady = !fuelArgs || (windsState !== null && windsState.status !== 'loading' && windsState.at === briefing?.fetchedAt);
  // …and for the alternates, when they're being looked for.
  const altSettled = !altWanted || (altState !== null && altState.status !== 'loading' && altState.at === briefing?.fetchedAt);
  // …and for the TFRs and weather advisories.
  const hazSettled = !hazardKey || hazState?.status === 'ready';
  useEffect(() => {
    if (!briefing || !verdict || !windsReady || !altSettled || !hazSettled || sentFor.current === briefing.fetchedAt) return;
    sentFor.current = briefing.fetchedAt;
    askSummary();
  }, [briefing?.fetchedAt, windsReady, altSettled, hazSettled]); // eslint-disable-line react-hooks/exhaustive-deps
  function askSummary() {
    if (!briefing) return;
    const at = briefing.fetchedAt;
    setAiStops(stopIds);
    setAi({ status: 'loading' });
    void fetchSummary({ ...summaryRequest(), altitudeOptions: rf0?.input ? choicesFor(rf0.input, everything) : null })
      .then((r) => { if (current.current === at) setAi(r); });
  }
  // Picking or removing a fuel stop changes the plan, so the summary (asked for once) is out of date.
  const aiOutdated = !!ai && ai.status !== 'loading' && aiStops !== stopIds;

  async function save(decision: string) {
    if (!briefing || !verdict) return;
    await saveBriefing(buildSnapshot({
      req: summaryRequest(), fetchedAt: briefing.fetchedAt, verdict,
      ai: ai && ai.status !== 'loading' ? ai : null,
      aircraft: choice, perf,
      checklist: checklist.data && checklist.result ? { data: checklist.data, result: checklist.result } : null,
      minimums, decision, fuelPlan: fuelPlanLines(),
    }));
  }

  /** The fuel stops as plain lines (AI summary, History, kneeboard). */
  function stopLines(): string[] {
    if (!trip) return [];
    const lines = [`Fuel stop${stops.length > 1 ? 's' : ''}: ${stops.map((x) => `${x.id} (${x.name})`).join(', ')}; ${minimums.stopGroundMin} min on the ground each; total ${hm(trip.plan.totalMin)}.`];
    for (const f of trip.flights) {
      const r = f.result;
      lines.push(`Flight ${f.n} ${f.from} → ${f.to}: ${r.altitude !== null ? `${r.altitude.toLocaleString('en-US')} ft, ` : ''}${hm(r.timeMin)}, ${r.tripGal.toFixed(1)} gal trip, ${r.onBoardGal.toFixed(1)} gal on board, ${r.landingGal.toFixed(1)} gal at landing${r.status !== 'ok' ? ` (${r.status === 'fail' ? 'NO-GO' : 'CAUTION'}: ${r.reasons.join('; ')})` : ''}.`);
      if (f.refuel) lines.push(`Refuel at ${f.refuel.at} to ${f.refuel.toGal.toFixed(1)} gal${f.refuel.capped ? ` (not full: W&B limit)` : ' (full)'}.`);
    }
    return lines;
  }

  /** The Route & fuel result as History shows it. */
  function fuelPlanLines(): string[] {
    if (trip) return stopLines();
    const c = rf?.plan?.chosen;
    if (!c || !rf?.power?.rpm) return [];
    const by = useAi ? 'AI recommendation' : yours ? 'your choice' : altitudePick === 'fuel' ? 'least fuel' : 'quickest time';
    const lines = [`Route & fuel: ${c.option.altitude.toLocaleString('en-US')} ft at ${rf.power.rpm} RPM${rf.power.mp !== null ? `, ${rf.power.mp} in` : ''} (${by}): ${hm(c.option.timeMin)}, ${c.option.tripGal.toFixed(1)} gal trip, ${c.landing.toFixed(1)} gal at landing. ${c.reason}.`];
    if (useAi && outcome && outcome.status !== 'not-found') lines.push(`AI recommendation: ${outcome.reason}${outcome.status === 'replaced' ? ' (Claude’s first pick cut into the reserve, so the app used the quickest option that keeps it.)' : ''}`);
    return lines;
  }

  // Everything the map needs.
  const fromPos = briefing ? position(briefing.stations[briefing.from] ?? {}) : null;
  const toPos = briefing ? position(briefing.stations[briefing.to] ?? {}) : null;
  const mapStations: MapStation[] = [];
  if (briefing) {
    for (const icao of new Set([briefing.from, briefing.to])) {
      const s = briefing.stations[icao] ?? {};
      const pos = position(s);
      if (pos) mapStations.push({ icao, position: pos, category: s.metar ? categoryOf(s.metar) : null, rawOb: s.metar?.rawOb, name: s.metar?.name ?? s.airport?.name, isEndpoint: true });
    }
    for (const m of briefing.nearby) {
      mapStations.push({ icao: m.icaoId, position: { lat: m.lat!, lon: m.lon! }, category: categoryOf(m), rawOb: m.rawOb, name: m.name, isEndpoint: false });
    }
    for (const a of alternates?.passing ?? []) {
      const c = altReady!.candidates.find((x) => x.icao === a.icao);
      const old = mapStations.find((x) => x.icao === a.icao);
      if (old) old.note = 'Alternate';
      else mapStations.push({ icao: a.icao, position: a.pos, category: c?.metar ? categoryOf(c.metar) : null, rawOb: c?.metar?.rawOb, name: a.name, isEndpoint: false, note: 'Alternate' });
    }
  }

  // The kneeboard printout: the same results, shortened for paper.
  useEffect(() => {
    if (briefing && !freqs) void loadFrequencies().then(setFreqs);
  }, [briefing, freqs]);
  const kb = briefing && verdict
    ? kneeboard({
        from: briefing.from, to: briefing.to, stations: briefing.stations,
        variations: Object.fromEntries(Object.entries(variations).map(([k, v]) => [k, v.degrees])),
        fetchedAt: briefing.fetchedAt, departSec, arriveSec, arriveEstimated: arriveEstimated && briefing.from !== briefing.to,
        via: viaIds, navaids: briefing.navaids,
        distanceNm: fromPos && toPos && briefing.from !== briefing.to ? tripNm : null,
        courseTrue: fromPos && toPos && briefing.from !== briefing.to ? courseTrue(fromPos, toPos) : null,
        verdict, tripRows, perf, rf: trip ? trip.flights[0].rf : rf, choice, alternates, notams, freqs,
        stopsRoute: trip ? trip.flights.flatMap((f): [string, string][] => {
          const r = f.result;
          const row: [string, string] = [`Flight ${f.n}`, `${f.from} → ${f.to} · ${r.altitude !== null ? `${r.altitude.toLocaleString('en-US')} ft · ` : ''}${hm(r.timeMin)} · ${r.tripGal.toFixed(1)} gal · land ${r.landingGal.toFixed(1)}${r.status === 'ok' ? ' ✓' : r.status === 'caution' ? ' CAUTION' : ' NO-GO'}`];
          return f.refuel ? [[`Stop ${f.from}`, `Refuel to ${f.refuel.toGal.toFixed(1)} gal${f.refuel.capped ? ' (W&B limit)' : ''} · ${minimums.stopGroundMin} min`], row] : [row];
        }) : undefined,
      })
    : null;
  const printButton = <button type="button" className="btn btn-s btn-sm" onClick={() => window.print()}>Print kneeboard</button>;

  const icaoInput = (id: string, label: string, value: string, set: (v: string) => void, ok: boolean) => (
    <div className="fld">
      <label className="fld-l" htmlFor={id}>{label}</label>
      <input
        id={id}
        className={`inp inp-icao ${value.length === 4 && !ok ? 'inp-err' : ''}`}
        style={{ minHeight: 60, fontSize: 28 }}
        value={value}
        onChange={(e) => set(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))}
        placeholder="KMSY"
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        inputMode="text"
      />
    </div>
  );

  return (
    <div className="content">
      <div className="page-head">
        <h1 className="t-h1">Briefing</h1>
      </div>

      <form className="card" onSubmit={run} style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <RouteImport
          onImport={(r) => {
            const via = r.via.join(' ');
            setFrom(r.from);
            setTo(r.to);
            setViaText(via);
            setViaError(null);
            setViaNote(null);
            void checkVia(via);
          }}
        />
        <div className="route">
          {icaoInput('from', 'From', from, setFrom, fromOk)}
          <button type="button" className="ib" aria-label="Swap departure and destination" onClick={() => { setFrom(to); setTo(from); setViaText(splitVia(viaText).reverse().join(' ')); }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 3L4 7l4 4M4 7h14M16 21l4-4-4-4M20 17H6" /></svg>
          </button>
          {icaoInput('to', 'To', to, setTo, toOk)}
        </div>
        <ViaField
          value={viaText}
          onChange={(v) => { setViaText(v); setViaError(null); setViaNote(null); }}
          found={viaFound}
          used={briefing && splitVia(viaText).join(' ') === briefing.via.map((w) => w.id).join(' ') ? briefing.via : []}
          checking={viaChecking}
          onCheck={() => void checkVia()}
        />
        {viaError && <p className="t-sm c-ng" role="alert" style={{ fontWeight: 700, marginTop: -8 }}>{viaError}</p>}
        {viaNote && <p className="t-sm" role="status" style={{ marginTop: -8 }}>{viaNote}</p>}
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div className="fld" style={{ maxWidth: 260 }}>
            <label className="fld-l" htmlFor="depart">Departure time</label>
            <input id="depart" className="inp" type="datetime-local" value={depart || localInput(briefing?.fetchedAt ?? Date.now() / 1000)} onChange={(e) => setDepart(e.target.value)} style={{ minHeight: 44, fontSize: 16 }} />
          </div>
          {depart ? <button type="button" className="btn btn-g btn-sm" onClick={() => setDepart('')}>Use now</button> : <span className="t-sm mut">Now. Change it to check the forecast for a later departure.</span>}
        </div>
        <button className="btn btn-p btn-lg" type="submit" disabled={!fromOk || !toOk || loading} style={{ width: '100%' }}>
          {loading ? 'Getting weather…' : briefing ? 'Refresh briefing' : 'Run briefing'}
        </button>
      </form>

      <BriefAircraftCard state={acState} onOpenWb={onOpenWb} />

      {error && (
        <div className="card error" role="alert">
          <p style={{ fontWeight: 700 }}>Couldn’t get the weather.</p>
          <p className="t-sm mut">{error}. Check your connection and try again.</p>
        </div>
      )}

      {briefing && verdict && (
        <>
          <div className="page-head">
            <div>
              <h2 className="num t-h2">{routeName}</h2>
              {fromPos && toPos && briefing.from !== briefing.to && (
                viaIds.length
                  ? <span className="num t-sm mut">{Math.round(tripNm)} nm along {viaIds.length + 1} legs · direct {Math.round(distanceNm(fromPos, toPos))} nm</span>
                  : <span className="num t-sm mut">{Math.round(distanceNm(fromPos, toPos))} nm · course {String(Math.round(courseTrue(fromPos, toPos))).padStart(3, '0')}° true</span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="t-sm mut">Fetched {new Date(briefing.fetchedAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              {printButton}
            </div>
          </div>
          <VerdictBanner
            verdict={verdict}
            onOpenChecklist={onOpenChecklist}
            checklistNote={checklist.result && checklist.data ? checklistNote(checklist.result.imsafe.completedAt, checklist.data.paveCompletedAt, checklist.result.pave.answered === checklist.result.pave.total, checklist.data.cancelBy) : ''}
          />

          <TripWeatherCard rows={tripRows} departSec={departSec} arriveSec={arriveSec} estimated={arriveEstimated && briefing.from !== briefing.to} />

          {hazardRoute && <HazardsCard state={hazState} items={hazItems} departSec={departSec} arriveSec={arriveSec} route={routeName} />}

          <AiSummaryCard state={ai} outdated={aiOutdated ? (stopIds ? 'You changed the fuel stops after this summary was written, so it may be about the old plan.' : 'You removed the fuel stops after this summary was written, so it may be about the old plan.') : null} onUpdate={askSummary} />

          {fromPos && toPos && (
            <section className="card" aria-labelledby="map-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="page-head">
                <h2 id="map-h" className="t-h3">Route</h2>
                <span className="t-sm mut">{briefing.nearby.length} other airports reporting within {NEARBY_NM} nm of the route</span>
              </div>
              <RouteMap path={path} stations={mapStations} hazards={hazItems}
                waypoints={routeWps.map((w) => {
                  const m = w.stop ? allStations[w.id]?.metar : undefined;
                  return { id: w.id, pos: w.pos, name: w.name, ...(w.stop ? { stop: { category: m ? categoryOf(m) : null, rawOb: m?.rawOb } } : {}) };
                })}
                navaids={briefing.navaids.flatMap((n) => {
                  const list = notams?.navaids?.notams.filter((x) => x.navaid === n.id) ?? [];
                  return list.length ? [{ id: n.id, pos: n.pos, name: n.name, notams: list.map((x) => plainText(x.text)) }] : [];
                })} />
              <div className="map-legend t-sm">
                <span className="c-vfr"><i className="dot" />VFR</span>
                <span className="c-mvfr"><i className="dot sh-mvfr" />MVFR</span>
                <span className="c-ifr"><i className="dot sh-ifr" />IFR</span>
                <span className="c-lifr"><i className="dot sh-lifr" />LIFR</span>
                {notams?.navaids?.notams.length ? <span><i className="nav-tri" style={{ display: 'inline-block', verticalAlign: 'middle', marginRight: 4, transform: 'scale(.8)' }} />Navaid with a NOTAM</span> : null}
              </div>
            </section>
          )}

          {rf && tripBase && (
            <FuelStopsCard trip={trip} stops={stops} search={search} wanted={stopsWanted} directStatus={directStatus}
              groundMin={minimums.stopGroundMin} aiNote={altitudePick === 'ai'}
              onPick={(o) => { setStopState({ route: routeKey, stops: o.stops.map(pickOf), alts: [] }); setStopsAsked(null); }}
              onRemove={() => setStopState(null)}
              onAsk={() => setStopsAsked(routeKey)}
              onHide={() => setStopsAsked(null)} />
          )}

          {rf && !trip && (
            <RouteFuelCard rf={rf} windsState={windsState} tail={choice?.profile.tailNumber ?? null} from={briefing.from} to={briefing.to}
              onAltitude={setAltitude}
              onPower={(p) => setPower(p && ac.choice ? { aircraftId: ac.choice.profile.id, setting: p } : null)}
              mode={altitudePick} onMode={onAltitudePick} aiPick={aiPick}
              onBackToAi={() => { setAltitude(null); setPower(null); }} />
          )}
          {trip && trip.flights.map((f, k) => (
            <RouteFuelCard key={`${f.from}-${f.to}`} rf={f.rf} windsState={windsState} tail={choice?.profile.tailNumber ?? null} from={f.from} to={f.to}
              onAltitude={(alt) => setStopAlt(k, alt)}
              onPower={(p) => setPower(p && ac.choice ? { aircraftId: ac.choice.profile.id, setting: p } : null)}
              mode={altitudePick === 'fuel' ? 'fuel' : 'time'} onMode={onAltitudePick} aiPick={null}
              onBackToAi={() => undefined}
              flight={{ n: f.n, of: trip.flights.length, refuelAt: f.refuel?.at ?? null }} />
          ))}

          {choice && perf.length > 0 && (
            <PerfCard profile={choice.profile} list={perf} marginPct={minimums.perfMarginPct} overrides={perfOverrides} onOverrides={setPerfOverrides} />
          )}

          <div className="stations">
            {[...new Set([briefing.from, ...stops.map((x) => x.id), briefing.to])].map((icao, i, all) => (
              <AirportCard
                key={icao}
                role={i === 0 ? 'Departure' : i === all.length - 1 ? 'Destination' : 'Fuel stop'}
                icao={icao}
                data={allStations[icao] ?? {}}
                nowSec={briefing.fetchedAt}
                variation={variations[icao] ?? { degrees: 0, source: 'unknown' }}
                maxCrosswind={minimums.maxCrosswindKt}
              />
            ))}
          </div>
          {altState && altState.at === briefing.fetchedAt && altState.dest === briefing.to ? (
            <AlternatesCard dest={briefing.to} nm={minimums.alternateNm} state={altState} result={alternates}
              onBrief={(icao) => { setTo(icao); setAltitude(null); void run(undefined, icao); }} />
          ) : (
            <div><button type="button" className="btn btn-s btn-sm" onClick={() => setAltAsked(briefing.fetchedAt)}>Find alternates near {briefing.to}</button></div>
          )}

          <div className="stations">
            {stationViews.map((s) => <NotamSection key={s.icao} icao={s.icao} result={notams} />)}
            {stops.map((x) => <NotamSection key={x.id} icao={x.id} result={notams} />)}
          </div>
          {briefing.from !== briefing.to && <RouteNotamSection result={notams} />}
          {briefing.from !== briefing.to && <NavaidNotamSection navaids={briefing.navaids} result={notams} nm={minimums.navaidNm} />}

          <SaveBriefingCard key={briefing.fetchedAt} onSave={save} />
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            {printButton}
            <span className="t-sm mut">One sheet, cut in half: the briefing on the left, boxes for ATIS, frequencies and your clearance on the right. Pick “Save as PDF” to keep it on a tablet.</span>
          </div>
          {kb && <KneeboardSheet kb={kb} />}

          <p className="t-sm mut">
            For planning only. Always get an official briefing (1-800-WX-BRIEF or 1800wxbrief.com) before flight.
          </p>
        </>
      )}
    </div>
  );
}

const hhmm = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null);

/** "IMSAFE 07:42 · PAVE 07:50 · Cancel by 10:30" under the banner's findings. */
function checklistNote(imsafeAt: string | null, paveAt: string | null, paveDone: boolean, cancelBy: string): string {
  return [
    imsafeAt ? `IMSAFE completed ${hhmm(imsafeAt)}` : 'IMSAFE not finished',
    paveAt && paveDone ? `PAVE completed ${hhmm(paveAt)}` : 'PAVE not finished',
    cancelBy ? `Cancel deadline ${cancelBy}` : '',
  ].filter(Boolean).join(' · ');
}
