// Shared bits for choosing an aircraft and one of its saved loadings.
import { useEffect, useState } from 'react';
import type { AircraftProfile, Loading } from '../lib/aircraft';
import { listAircraft, listLoadings, onAircraftChange } from '../lib/aircraftStore';

/** All aircraft profiles, kept up to date when any screen changes them. */
export function useAircraftList(): AircraftProfile[] {
  const [list, setList] = useState<AircraftProfile[]>([]);
  useEffect(() => {
    const refresh = () => void listAircraft().then(setList).catch(() => {}); // the error bar explains
    refresh();
    return onAircraftChange(refresh);
  }, []);
  return list;
}

/** Saved loadings for one aircraft, kept up to date. */
export function useLoadings(aircraftId: string | null): Loading[] {
  const [list, setList] = useState<Loading[]>([]);
  useEffect(() => {
    if (!aircraftId) {
      setList([]);
      return;
    }
    const refresh = () => void listLoadings(aircraftId).then(setList).catch(() => {});
    refresh();
    return onAircraftChange(refresh);
  }, [aircraftId]);
  return list;
}

export function AircraftSelect({ id, value, onChange, aircraft }: { id: string; value: string | null; onChange: (id: string | null) => void; aircraft: AircraftProfile[] }) {
  return (
    <select id={id} className="inp" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">Choose an aircraft…</option>
      {aircraft.map((a) => (
        <option key={a.id} value={a.id}>{a.tailNumber} · {a.makeModel}</option>
      ))}
    </select>
  );
}
