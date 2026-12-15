// Loads the PAVE / IMSAFE checklist, keeps it fresh, and saves changes.
import { useEffect, useState } from 'react';
import { getChecklist, onChecklistChange, saveChecklist } from '../lib/aircraftStore';
import { evaluateChecklist, stampCompletion, type AutoKey, type AutoValue, type ChecklistData } from '../lib/checklist';

/** The current time, updated every minute (so "IMSAFE is 3 h old" appears on its own). */
export function useNow(everyMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

/** True on phone-sized screens (the same width where the sidebar becomes a tab bar). */
export function usePhone(): boolean {
  const q = '(max-width: 820px)';
  const [phone, setPhone] = useState(() => window.matchMedia?.(q).matches ?? false);
  useEffect(() => {
    const m = window.matchMedia?.(q);
    if (!m) return;
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}

export function useChecklist(auto: Partial<Record<AutoKey, AutoValue>>) {
  const [data, setData] = useState<ChecklistData | null>(null);
  const now = useNow();
  useEffect(() => {
    const refresh = () => void getChecklist().then(setData).catch(() => {});
    refresh();
    return onChecklistChange(refresh);
  }, []);

  /** Change the checklist; completion times are stamped automatically. */
  function update(change: (d: ChecklistData) => ChecklistData) {
    if (!data) return;
    const next = stampCompletion(data, change(data), new Date().toISOString(), auto);
    setData(next);
    void saveChecklist(next);
  }

  /** Save without touching completion times (for Settings: items and thresholds). */
  function edit(change: (d: ChecklistData) => ChecklistData) {
    if (!data) return;
    const next = change(data);
    setData(next);
    void saveChecklist(next);
  }

  const result = data ? evaluateChecklist(data, auto, now) : null;
  return { data, result, update, edit, now };
}
