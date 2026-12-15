// PAVE and IMSAFE checklists: the items, your answers, and how they add up.
//
// Saving and loading lives in aircraftStore.ts, next to the aircraft.
// This file is only the rules, so it's easy to test.
//
//   any Not fit / No-go             → NO-GO
//   concerns ≥ your NO-GO number    → NO-GO
//   1 or more concerns              → CAUTION
//   anything unanswered, or IMSAFE
//   older than your limit           → Checklist incomplete (never GO)
import type { Finding } from './verdict';

/** go = Fit / OK, ca = Concern, ng = Not fit / No-go */
export type Answer = 'go' | 'ca' | 'ng';
export type ListId = 'imsafe' | 'P' | 'A' | 'V' | 'E';

/** Items that fill themselves in. */
export type AutoKey = 'imsafe' | 'wb' | 'va' | 'category' | 'crosswind' | 'densityAlt' | 'runways';

export interface ChecklistItem {
  id: string;
  list: ListId;
  /** Big letter on the IMSAFE screens (I, M, S…). */
  letter?: string;
  title: string;
  prompt: string;
  help?: string;
  auto?: AutoKey;
  /** Auto items can't be deleted, only switched off. */
  off?: boolean;
}

export interface ChecklistSettings {
  /** This many concerns (or more) makes it NO-GO. */
  concernsForNoGo: number;
  /** Redo IMSAFE after this many hours. */
  imsafeMaxAgeHours: number;
}

export interface ItemAnswer {
  /** For an auto item, an answer here is your override. */
  answer?: Answer;
  note?: string;
}

export interface ChecklistData {
  items: ChecklistItem[];
  settings: ChecklistSettings;
  answers: Record<string, ItemAnswer>;
  imsafeCompletedAt: string | null; // ISO time
  paveCompletedAt: string | null;
  /** Your personal cancel deadline, like "10:30". */
  cancelBy: string;
}

/** What an auto item found. */
export interface AutoValue {
  answer: Answer;
  value: string; // "KTYR 14 kt (max 12)"
}

export const AUTO_SOURCE: Record<AutoKey, string> = {
  imsafe: 'From IMSAFE',
  wb: 'From W&B',
  va: 'From aircraft profile',
  category: 'From briefing',
  crosswind: 'From briefing',
  densityAlt: 'From briefing',
  runways: 'From briefing',
};

export const LISTS: { id: ListId; letter: string; name: string }[] = [
  { id: 'imsafe', letter: 'IMSAFE', name: 'Personal fitness' },
  { id: 'P', letter: 'P', name: 'Pilot' },
  { id: 'A', letter: 'A', name: 'Aircraft' },
  { id: 'V', letter: 'V', name: 'Environment' },
  { id: 'E', letter: 'E', name: 'External pressures' },
];
export const PAVE_LISTS = LISTS.slice(1);

export const DEFAULT_SETTINGS: ChecklistSettings = { concernsForNoGo: 3, imsafeMaxAgeHours: 3 };

export function defaultItems(): ChecklistItem[] {
  const i = (id: string, letter: string, title: string, prompt: string, help: string): ChecklistItem => ({ id, list: 'imsafe', letter, title, prompt, help });
  const p = (list: ListId, id: string, title: string, prompt: string, auto?: AutoKey): ChecklistItem => ({ id, list, title, prompt, ...(auto ? { auto } : {}) });
  return [
    i('i-ill', 'I', 'Illness', 'Any symptoms of illness today?', 'Cold, congestion, headache or upset stomach all count.'),
    i('i-med', 'M', 'Medication', 'Taken anything that could affect you?', 'Include over-the-counter cold, allergy and sleep aids.'),
    i('i-stress', 'S', 'Stress', 'Under pressure from work, family or money?', 'Stress narrows attention right when you need it widest.'),
    i('i-alc', 'A', 'Alcohol', 'Any alcohol in the last 8 hours, or still feeling it?', '8 hours bottle to throttle is the legal floor, not a target.'),
    i('i-fat', 'F', 'Fatigue', 'Rested enough for this flight?', 'Think about last night and how long your day will be.'),
    i('i-emo', 'E', 'Emotion', 'Emotionally steady?', 'Upset, angry or rushed all add risk.'),
    i('i-eat', 'E', 'Eating & water', 'Eaten and had enough water?', 'Hunger and dehydration slow your thinking.'),

    p('P', 'p-imsafe', 'Fit to fly', 'Your IMSAFE result.', 'imsafe'),
    p('P', 'p-recent', 'Recent experience', 'Current and proficient? Landings, hours in type, recent practice.'),
    p('P', 'p-route', 'Familiar with the route and airports', 'Flown it before? Know the airports, frequencies and procedures?'),

    p('A', 'a-wb', 'Weight & balance within limits', 'From the loading picked on the briefing.', 'wb'),
    p('A', 'a-va', 'Maneuvering speed (Va) for today’s weight', 'Know your Va before turbulence, not during it.', 'va'),
    p('A', 'a-fuel', 'Fuel plan and reserves', 'Enough fuel with your personal reserve? Fuel stop planned?'),
    p('A', 'a-equip', 'Equipment for this flight', 'Radios, GPS, lights and anything else this flight needs working?'),
    p('A', 'a-inop', 'Inoperative items', 'Anything inoperative? Still legal and safe to fly?'),

    p('V', 'v-cat', 'Flight category vs your minimums', 'Ceiling and visibility now and in the forecast.', 'category'),
    p('V', 'v-xwind', 'Crosswind and gusts vs your minimums', 'On the runway most into the wind.', 'crosswind'),
    p('V', 'v-da', 'Density altitude', 'Hot, high or low pressure hurts takeoff and climb.', 'densityAlt'),
    p('V', 'v-perf', 'Runways and performance', 'POH distances with your safety margin.', 'runways'),
    p('V', 'v-terrain', 'Terrain', 'High terrain or obstacles on the route? Safe altitudes planned?'),
    p('V', 'v-night', 'Night', 'Any part of the flight after sunset? Current and comfortable at night?'),
    p('V', 'v-airspace', 'Airspace', 'Class B or C, TFRs and special-use airspace checked?'),

    p('E', 'e-sched', 'Schedule', 'A deadline you must make? Meeting, event, rental return…'),
    p('E', 'e-pax', 'Passengers waiting', 'Anyone expecting to go? Talked about a delay before engine start?'),
    p('E', 'e-gti', 'Get-there-itis', 'Would you go if nobody were waiting at the other end?'),
    p('E', 'e-planb', 'Plan B or alternate', 'Alternate airport, drive, or stay over ready?'),
  ];
}

export function blankChecklist(): ChecklistData {
  return { items: defaultItems(), settings: { ...DEFAULT_SETTINGS }, answers: {}, imsafeCompletedAt: null, paveCompletedAt: null, cancelBy: '' };
}

/** Words for each answer, per checklist. */
export function answerWord(list: ListId, a: Answer): string {
  if (list === 'imsafe') return { go: 'Fit', ca: 'Concern', ng: 'Not fit' }[a];
  return { go: 'OK', ca: 'Concern', ng: 'No-go' }[a];
}

const worstOf = (xs: (Answer | null)[]): Answer | null =>
  xs.includes('ng') ? 'ng' : xs.includes('ca') ? 'ca' : xs.length && xs.every(Boolean) ? 'go' : null;

// ---------- Working it all out ----------

export interface ItemStatus {
  item: ChecklistItem;
  /** The answer that counts, or null if unanswered. */
  answer: Answer | null;
  /** you = typed by you; auto = filled in; override = you changed an auto answer. */
  by: 'you' | 'auto' | 'override' | null;
  /** What the auto source found (shown even when overridden). */
  auto: AutoValue | null;
  note: string;
}

export interface ListSummary {
  answered: number;
  total: number;
  worst: Answer | null; // null while incomplete with nothing flagged
}

export interface ChecklistResult {
  /** INCOMPLETE replaces GO while anything is unanswered or IMSAFE is stale. */
  level: 'GO' | 'CAUTION' | 'NO-GO' | 'INCOMPLETE';
  statuses: ItemStatus[];
  imsafe: ListSummary & { completedAt: string | null; ageHours: number | null; stale: boolean };
  pave: ListSummary;
  concerns: number;
  noGos: number;
  unanswered: number;
  /** Ready for the briefing banner. Auto items that just repeat a briefing check are left out. */
  findings: Finding[];
  /** "Checklist incomplete" and "redo IMSAFE": these stop a GO without making it CAUTION. */
  pending: Finding[];
  /** Answered items that count, and how many of them are OK (for the banner's "passed" line). */
  checked: number;
  passed: number;
}

/** Auto items whose problems the briefing banner already lists on its own. */
const IN_BRIEFING: AutoKey[] = ['wb', 'category', 'crosswind', 'runways'];

export const active = (items: ChecklistItem[]) => items.filter((i) => !i.off);

export function evaluateChecklist(data: ChecklistData, auto: Partial<Record<AutoKey, AutoValue>>, nowMs: number): ChecklistResult {
  const items = active(data.items);
  const ans = (id: string) => data.answers[id] ?? {};

  // IMSAFE first, because PAVE's "Fit to fly" comes from it.
  const imsItems = items.filter((i) => i.list === 'imsafe');
  const imsAnswers = imsItems.map((i) => ans(i.id).answer ?? null);
  const imsAnswered = imsAnswers.filter(Boolean).length;
  const completedAt = imsAnswered === imsItems.length && imsItems.length ? data.imsafeCompletedAt : null;
  const ageHours = completedAt ? (nowMs - Date.parse(completedAt)) / 3_600_000 : null;
  const stale = ageHours !== null && ageHours > data.settings.imsafeMaxAgeHours;
  const imsWorst = worstOf(imsAnswers);

  const autos: Partial<Record<AutoKey, AutoValue>> = { ...auto };
  delete autos.imsafe;
  if (imsItems.length && imsAnswered === imsItems.length && !stale && imsWorst) {
    const nCa = imsAnswers.filter((a) => a === 'ca').length;
    autos.imsafe = {
      answer: imsWorst,
      value: imsWorst === 'go' ? `IMSAFE ${imsItems.length} of ${imsItems.length} fit` : imsWorst === 'ng' ? 'IMSAFE: not fit' : `IMSAFE: ${nCa} concern${nCa > 1 ? 's' : ''}`,
    };
  }

  const statuses: ItemStatus[] = items.map((item) => {
    const a = ans(item.id);
    const av = item.auto ? autos[item.auto] ?? null : null;
    // A PAVE "Fit to fly" override can't hide an IMSAFE problem: those already count on their own.
    if (a.answer) return { item, answer: a.answer, by: item.auto ? (av && av.answer === a.answer ? 'auto' : 'override') : 'you', auto: av, note: a.note ?? '' };
    if (av) return { item, answer: av.answer, by: 'auto', auto: av, note: a.note ?? '' };
    return { item, answer: null, by: null, auto: null, note: a.note ?? '' };
  });

  const ims = statuses.filter((s) => s.item.list === 'imsafe');
  const pave = statuses.filter((s) => s.item.list !== 'imsafe');
  const summary = (xs: ItemStatus[]): ListSummary => ({
    answered: xs.filter((s) => s.answer).length,
    total: xs.length,
    worst: worstOf(xs.map((s) => s.answer)),
  });

  // "Fit to fly" mirrors IMSAFE, so it isn't counted twice.
  const counted = statuses.filter((s) => !(s.item.auto === 'imsafe' && s.by === 'auto'));
  const noGos = counted.filter((s) => s.answer === 'ng').length;
  const concerns = counted.filter((s) => s.answer === 'ca').length;
  const unanswered = statuses.filter((s) => !s.answer).length;
  const limit = Math.max(1, data.settings.concernsForNoGo);

  const findings: Finding[] = [];
  for (const s of counted) {
    if (!s.answer || s.answer === 'go') continue;
    // Auto items that weren't changed repeat a briefing check that's already in the banner.
    if (s.by === 'auto' && s.item.auto && IN_BRIEFING.includes(s.item.auto)) continue;
    const name = s.item.list === 'imsafe' ? `IMSAFE ${s.item.title}` : `PAVE ${s.item.title}`;
    findings.push({
      level: s.answer === 'ng' ? 'fail' : 'caution',
      title: `${name}: ${answerWord(s.item.list, s.answer)}`,
      detail: s.note || (s.by === 'override' ? 'You changed this from the automatic answer' : s.by === 'auto' && s.auto ? `${s.auto.value} (${AUTO_SOURCE[s.item.auto!].toLowerCase()})` : 'Your checklist answer'),
    });
  }
  if (concerns >= limit) {
    findings.push({ level: 'fail', title: `${concerns} checklist concerns`, detail: `Your limit is ${limit} concerns for NO-GO (Settings)` });
  }
  const pending: Finding[] = [];
  if (stale) {
    pending.push({ level: 'caution', title: `IMSAFE was done ${Math.floor(ageHours!)} h ago: redo it`, detail: `Your limit is ${data.settings.imsafeMaxAgeHours} h` });
  }
  if (unanswered) {
    pending.push({ level: 'caution', title: `Checklist incomplete: ${unanswered} item${unanswered > 1 ? 's' : ''} left`, detail: 'Open the Checklist tab to finish it' });
  }

  const level: ChecklistResult['level'] =
    noGos || concerns >= limit ? 'NO-GO' : unanswered || stale ? (concerns ? 'CAUTION' : 'INCOMPLETE') : concerns ? 'CAUTION' : 'GO';

  return {
    level,
    statuses,
    imsafe: { ...summary(ims), completedAt, ageHours, stale },
    pave: summary(pave),
    concerns,
    noGos,
    unanswered,
    findings,
    pending,
    checked: counted.filter((s) => s.answer).length,
    passed: counted.filter((s) => s.answer === 'go').length,
  };
}

/**
 * After an answer changes: stamp the time when a list becomes complete.
 * Changing an answer on a finished IMSAFE counts as redoing it.
 */
export function stampCompletion(before: ChecklistData, after: ChecklistData, nowIso: string, auto: Partial<Record<AutoKey, AutoValue>>): ChecklistData {
  const r = evaluateChecklist(after, auto, Date.parse(nowIso));
  const imsAll = active(after.items).filter((i) => i.list === 'imsafe');
  const imsDone = imsAll.length > 0 && imsAll.every((i) => after.answers[i.id]?.answer);
  const imsChanged = imsAll.some((i) => before.answers[i.id]?.answer !== after.answers[i.id]?.answer);
  const paveDone = r.pave.total > 0 && r.pave.answered === r.pave.total;
  const paveChanged = active(after.items).some((i) => i.list !== 'imsafe' && before.answers[i.id]?.answer !== after.answers[i.id]?.answer);
  return {
    ...after,
    imsafeCompletedAt: imsDone ? (imsChanged || !after.imsafeCompletedAt ? nowIso : after.imsafeCompletedAt) : null,
    paveCompletedAt: paveDone ? (paveChanged || !after.paveCompletedAt ? nowIso : after.paveCompletedAt) : null,
  };
}

/** Fills every unanswered item you answer yourself with OK / Fit. Auto items waiting on a briefing stay empty. */
export function markRestOk(data: ChecklistData, auto: Partial<Record<AutoKey, AutoValue>>, nowIso: string, list?: ListId): ChecklistData {
  const r = evaluateChecklist(data, auto, Date.parse(nowIso));
  const answers = { ...data.answers };
  for (const s of r.statuses) {
    if (s.answer || s.item.auto || (list && s.item.list !== list)) continue;
    answers[s.item.id] = { ...answers[s.item.id], answer: 'go' };
  }
  return stampCompletion(data, { ...data, answers }, nowIso, auto);
}

/** Item ids that must stay (auto items). */
export const canDelete = (i: ChecklistItem) => !i.auto;

let counter = 0;
export const newItemId = () => `c-${Date.now().toString(36)}-${(counter++).toString(36)}`;

/** Turns any older saved shape into the current one. */
export function upgradeChecklist(raw: Partial<ChecklistData> | null | undefined): ChecklistData {
  const base = blankChecklist();
  if (!raw || typeof raw !== 'object') return base;
  const items = Array.isArray(raw.items) && raw.items.length ? raw.items.filter((i) => i && typeof i.id === 'string' && typeof i.title === 'string') : base.items;
  // Auto items are part of the app: put back any that are missing (switched off, so nothing changes for you).
  for (const d of base.items.filter((i) => i.auto)) if (!items.some((i) => i.auto === d.auto)) items.push({ ...d, off: true });
  const s = raw.settings ?? base.settings;
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);
  return {
    items,
    settings: { concernsForNoGo: num(s.concernsForNoGo, DEFAULT_SETTINGS.concernsForNoGo), imsafeMaxAgeHours: num(s.imsafeMaxAgeHours, DEFAULT_SETTINGS.imsafeMaxAgeHours) },
    answers: raw.answers && typeof raw.answers === 'object' ? raw.answers : {},
    imsafeCompletedAt: typeof raw.imsafeCompletedAt === 'string' ? raw.imsafeCompletedAt : null,
    paveCompletedAt: typeof raw.paveCompletedAt === 'string' ? raw.paveCompletedAt : null,
    cancelBy: typeof raw.cancelBy === 'string' ? raw.cancelBy : '',
  };
}
