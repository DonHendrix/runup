// "Via" on the briefing form: waypoints typed in order ("CWK ACT"), each shown as a
// chip with its name once it's been looked up, so you can see the right one was found.
import { splitVia, type Waypoint } from '../lib/route';

export function ViaField({ value, onChange, found, used, checking, onCheck }: {
  value: string;
  onChange: (v: string) => void;
  /** What each id was found as (after looking up); undefined = not looked up yet. */
  found: Record<string, Waypoint[]> | null;
  /** The waypoints the current briefing used (the one picked when a name has several places). */
  used: Waypoint[];
  checking: boolean;
  /** Look up what's typed (when you leave the box). */
  onCheck: () => void;
}) {
  const ids = splitVia(value);
  const remove = (k: number) => onChange(ids.filter((_, i) => i !== k).join(' '));
  return (
    <div className="fld">
      <label className="fld-l" htmlFor="via">Via <span className="mut" style={{ fontWeight: 500, textTransform: 'none', letterSpacing: 0 }}>(optional: waypoints in order, e.g. CWK ACT; leave empty to fly direct)</span></label>
      <input
        id="via"
        className="inp inp-icao"
        style={{ minHeight: 48, fontSize: 20 }}
        value={value}
        onChange={(e) => onChange(e.target.value.toUpperCase().replace(/[^A-Z0-9 ,]/g, ''))}
        onBlur={onCheck}
        placeholder="CWK ACT"
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
      />
      {ids.length > 0 && (
        <div className="via-chips" aria-live="polite">
          {ids.map((id, k) => {
            const list = found?.[id];
            const w = used.find((u) => u.id === id) ?? list?.[0];
            const missing = list !== undefined && !list.length;
            return (
              <span key={`${id}-${k}`} className={`via-chip ${missing ? 'via-bad' : ''}`}>
                <b className="num">{id}</b>
                <span>{missing ? 'not found' : w ? (w.name ?? w.kind) : checking ? 'looking…' : ''}</span>
                {w && list && list.length > 1 && !used.find((u) => u.id === id) && <span className="mut" title="Several places have this name; the one nearest your route is used">+{list.length - 1}</span>}
                <button type="button" aria-label={`Remove ${id}`} onClick={() => remove(k)}>✕</button>
              </span>
            );
          })}
        </div>
      )}
      <span className="t-sm mut">Airports (KTPL, T82), VORs and NDBs (ACT), named fixes (5 letters), lat/long points (3045N09712W = 30°45'N 97°12'W), or airways between two of their points (CWK V17 ACT fills in the points along V17). Up to 40. Fly-over only; fuel stops are on the Fuel stops card.</span>
    </div>
  );
}
