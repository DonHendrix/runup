// The route map: OpenStreetMap tiles drawn by Leaflet (free, no API key).
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useState } from 'react';
import { Circle, MapContainer, Marker, Polygon, Polyline, Popup, TileLayer } from 'react-leaflet';
import type { Category } from '../lib/category';
import type { LatLon } from '../lib/geo';
import type { HazardItem } from '../lib/hazards';
import { readJson, writeJson } from '../lib/storage';

export interface MapStation {
  icao: string;
  position: LatLon;
  category: Category | null; // null = no METAR
  rawOb?: string;
  name?: string;
  isEndpoint: boolean; // departure or destination
  note?: string; // e.g. "Alternate"
}

/**
 * A dot drawn with HTML, so it can use the same color + shape as the category chips:
 * VFR filled circle · MVFR ring · IFR square · LIFR diamond. Gray when unknown.
 */
function dotIcon(category: Category | null, big: boolean, ringed = false) {
  const size = big ? 20 : 12;
  const cls = category ? `mdot c-${category.toLowerCase()} sh-${category.toLowerCase()}` : 'mdot c-none';
  return L.divIcon({
    className: '', // no default Leaflet styling
    html: `<i class="${cls}${big ? ' mdot-big' : ''}" style="width:${size}px;height:${size}px${ringed ? ';outline:2px solid currentColor;outline-offset:2px' : ''}"></i>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

/** A waypoint you typed in "Via". */
export interface MapWaypoint {
  id: string;
  pos: LatLon;
  name?: string;
  /** A fuel stop (drawn as a fuel square), with its weather if it reports any. */
  stop?: { category: Category | null; rawOb?: string };
}

/** A navaid near the route that has a NOTAM (an orange triangle). */
export interface MapNavaid {
  id: string;
  pos: LatLon;
  name?: string;
  notams: string[];
}

const wpIcon = (id: string, stop = false) => L.divIcon({
  className: '',
  html: `<span style="display:flex;align-items:center"><i class="${stop ? 'fuel-dot' : 'wp-dot'}"></i><span class="wp-label">${id.replace(/[^A-Z0-9]/g, '')}</span></span>`,
  iconSize: stop ? [16, 16] : [10, 10],
  iconAnchor: stop ? [8, 8] : [5, 5],
});

const navIcon = L.divIcon({ className: '', html: '<i class="nav-tri"></i>', iconSize: [16, 14], iconAnchor: [8, 10] });

type Layer = 'tfr' | 'sigmet' | 'airmet' | 'pirep';
const LAYERS: { id: Layer; name: string }[] = [
  { id: 'tfr', name: 'TFRs' }, { id: 'sigmet', name: 'SIGMETs' }, { id: 'airmet', name: 'AIRMETs' }, { id: 'pirep', name: 'PIREPs' },
];
const LAYER_KEY = 'runup.mapLayers';
const layerOf = (h: HazardItem): Layer => (h.kind === 'cwa' ? 'sigmet' : h.kind);

/** The class that colors a hazard's shape (styles.css): TFR red, SIGMET purple, AIRMETs by kind. */
function hzClass(h: HazardItem): string {
  const base = h.kind === 'tfr' ? 'hz-tfr' : h.kind === 'sigmet' ? 'hz-sig' : h.kind === 'cwa' ? 'hz-cwa' : `hz-air hz-${(h.sub ?? 'sierra').toLowerCase()}`;
  return `${base}${h.level === 'off' ? ' hz-off' : ''}`;
}

/** A PIREP: ∧ for turbulence, Ψ for icing; green light, orange moderate, red severe. */
const pirepIcon = (h: HazardItem, label: string) => L.divIcon({
  className: '',
  html: `<span class="pirep pirep-${h.intensity ?? 'none'}"><b>${h.sub === 'icing' ? 'Ψ' : h.sub === 'turbulence' ? '∧' : '•'}</b>${label}</span>`,
  iconSize: [60, 18],
  iconAnchor: [8, 9],
});

function HazardPopup({ h }: { h: HazardItem }) {
  return (
    <Popup>
      <strong>{h.title}</strong>
      <div className="t-sm" style={{ marginTop: 4 }}>{h.detail}</div>
      {h.raw && <div className="num" style={{ fontSize: 11, marginTop: 4, maxHeight: 120, overflowY: 'auto' }}>{h.raw}</div>}
    </Popup>
  );
}

export function RouteMap({ path, waypoints = [], navaids = [], stations, hazards = [] }: {
  /** Departure, waypoints, destination. */
  path: LatLon[];
  waypoints?: MapWaypoint[];
  navaids?: MapNavaid[];
  stations: MapStation[];
  /** TFRs, SIGMETs, AIRMETs and PIREPs (lib/hazards.ts), each with an on/off box. */
  hazards?: HazardItem[];
}) {
  // Draw small dots first, so departure and destination sit on top.
  const ordered = [...stations].sort((a, b) => Number(a.isEndpoint) - Number(b.isEndpoint));
  const [shown, setShown] = useState<Record<Layer, boolean>>(() => {
    const saved = readJson<Partial<Record<Layer, boolean>>>(LAYER_KEY, {});
    return { tfr: saved.tfr ?? true, sigmet: saved.sigmet ?? true, airmet: saved.airmet ?? true, pirep: saved.pirep ?? true };
  });
  const toggle = (id: Layer) => setShown((old) => { const next = { ...old, [id]: !old[id] }; writeJson(LAYER_KEY, next); return next; });
  // Big areas first, so TFRs and reports are on top and can be tapped.
  const drawn = hazards.filter((h) => !h.high && shown[layerOf(h)]);
  const areas = drawn.filter((h) => h.shapes.length).sort((a, b) => (a.kind === 'tfr' ? 1 : 0) - (b.kind === 'tfr' ? 1 : 0));
  const reports = drawn.filter((h) => h.point);
  return (
    <>
    {hazards.length > 0 && (
      <div className="map-layers t-sm" role="group" aria-label="Show on the map">
        <span className="mut">Show:</span>
        {LAYERS.map((l) => (
          <label key={l.id}>
            <input type="checkbox" checked={shown[l.id]} onChange={() => toggle(l.id)} /><i className={`sw sw-${l.id}`} aria-hidden="true" />{l.name}
            {` (${hazards.filter((h) => !h.high && layerOf(h) === l.id && (h.shapes.length || h.point)).length})`}
          </label>
        ))}
      </div>
    )}
    <MapContainer
      className="route-map"
      bounds={L.latLngBounds(path.map((p) => [p.lat, p.lon] as [number, number])).pad(0.25)}
      scrollWheelZoom={false}
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      {areas.flatMap((h) => h.shapes.map((sh, k) => sh.c
        ? <Circle key={`${h.key}-${k}`} center={sh.c} radius={(sh.r ?? 0) * 1852} pathOptions={{ className: hzClass(h), weight: 2 }}><HazardPopup h={h} /></Circle>
        : <Polygon key={`${h.key}-${k}`} positions={sh.p ?? []} pathOptions={{ className: hzClass(h), weight: 2 }}><HazardPopup h={h} /></Polygon>))}
      <Polyline positions={path.map((p) => [p.lat, p.lon] as [number, number])} pathOptions={{ className: 'route-line', weight: 4 }} />
      {reports.map((h) => (
        <Marker key={h.key} position={[h.point!.lat, h.point!.lon]} icon={pirepIcon(h, (/at (FL\d+|[\d,]+ ft)/.exec(h.title)?.[1] ?? '').replace(' ft', ''))} zIndexOffset={600}>
          <HazardPopup h={h} />
        </Marker>
      ))}
      {waypoints.map((w, k) => (
        <Marker key={`wp-${w.id}-${k}`} position={[w.pos.lat, w.pos.lon]} icon={wpIcon(w.id, !!w.stop)} zIndexOffset={w.stop ? 900 : 500}>
          <Popup>
            <strong>{w.id}</strong>{w.name && <> · {w.name}</>}
            <div className="t-sm">{w.stop ? `Fuel stop · ${w.stop.category ?? 'No METAR'}` : 'Waypoint'}</div>
            {w.stop?.rawOb && <div className="num" style={{ fontSize: 12, marginTop: 4 }}>{w.stop.rawOb}</div>}
          </Popup>
        </Marker>
      ))}
      {navaids.map((n) => (
        <Marker key={`nav-${n.id}`} position={[n.pos.lat, n.pos.lon]} icon={navIcon} zIndexOffset={800}>
          <Popup>
            <strong>{n.id}</strong>{n.name && <> · {n.name}</>}
            {n.notams.map((t, k) => <div key={k} className="t-sm" style={{ marginTop: 4 }}>{t}</div>)}
          </Popup>
        </Marker>
      ))}
      {ordered.map((s) => (
        <Marker key={s.icao} position={[s.position.lat, s.position.lon]} icon={dotIcon(s.category, s.isEndpoint, !!s.note)} zIndexOffset={s.isEndpoint ? 1000 : 0}>
          <Popup>
            <strong>{s.icao}</strong> {s.category ?? 'No METAR'}{s.note && <> · {s.note}</>}
            {s.name && <div>{s.name}</div>}
            {s.rawOb && <div className="num" style={{ fontSize: 12, marginTop: 4 }}>{s.rawOb}</div>}
          </Popup>
        </Marker>
      ))}
    </MapContainer>
    </>
  );
}
