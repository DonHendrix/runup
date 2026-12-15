// Reads the FAA's daily "initial load" file: every active NOTAM, in AIXM 5.1 XML,
// usually gzip-compressed and tens of megabytes. It is read piece by piece as it
// downloads, so the whole file never has to fit in the Worker's memory.
//
// Each NOTAM is one <AIXMBasicMessage> ... </AIXMBasicMessage> block. We only pull
// out the few fields the app shows; everything else in the block is skipped.
import type { Notam } from '../src/lib/apiTypes';
import { isRouteKind, navaidRef, shapeFromAixm, shapeFromText, type NavRef, type Shape } from './notamShapes';

/** One NOTAM as it is kept in the shared copy. */
export interface MirrorRow {
  id: string;
  location: string | null; // FAA location, e.g. "HOU"
  icaoLocation: string | null; // e.g. "KHOU" (missing for small fields like "8WC")
  endsAt: number | null; // milliseconds; null = permanent
  cancelled: boolean;
  /** Where an airspace-type NOTAM is, so a briefing can find it along a route; null if not that kind or no position. */
  shape: Shape | null;
  /** An airspace-type NOTAM with no position but a place from a navaid ("3NM RADIUS OF ACT VOR"). */
  nav?: NavRef | null;
  notam: Notam;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e.toLowerCase()]);

function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? unescape(m[1]).trim() : null;
}

/** "202508210234" → "2025-08-21T02:34:00.000Z"; "PERM" or junk → null. */
function faaTime(t: string | null): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(t ?? '');
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00.000Z` : null;
}

/** The shape, or (an airspace NOTAM with none) where it is from a navaid. */
export function withPlace(raw: string, shape: Shape | null): { shape: Shape | null; nav: NavRef | null } {
  return { shape, nav: !shape && isRouteKind(raw) ? navaidRef(raw) : null };
}

/** Turns one <AIXMBasicMessage> block into a row, or null if it has no NOTAM in it. */
export function parseAixmMessage(xml: string): MirrorRow | null {
  const id = /<(?:\w+:)?AIXMBasicMessage[^>]*\sgml:id="([^"]+)"/.exec(xml)?.[1];
  const notamXml = /<event:NOTAM[\s>][\s\S]*?<\/event:NOTAM>/.exec(xml)?.[0];
  if (!id || !notamXml) return null;

  // The translations repeat some tag names (type), so read them separately.
  const translations = notamXml.match(/<event:NOTAMTranslation[\s>][\s\S]*?<\/event:NOTAMTranslation>/g) ?? [];
  const local = translations.map((t) => (tag(t, 'event:type') === 'LOCAL_FORMAT' ? tag(t, 'event:simpleText') : null)).find(Boolean);
  const core = notamXml.replace(/<event:translation[\s>][\s\S]*?<\/event:translation>/g, '');

  const type = tag(core, 'event:type');
  const location = tag(core, 'event:location');
  const text = tag(core, 'event:text');
  const effectiveEnd = tag(core, 'event:effectiveEnd');
  const start = faaTime(tag(core, 'event:effectiveStart')) ?? tag(xml, 'gml:beginPosition');
  const end = faaTime(effectiveEnd);
  const icaoLocation = tag(xml, 'fnse:icaoLocation');
  const number = /^!\S+\s+(\S+\/\S+)/.exec(local ?? '')?.[1] ?? tag(core, 'event:number') ?? undefined;
  const raw = (local || [number, text].filter(Boolean).join(' ')).trim();
  if (!raw) return null;

  return {
    id,
    location,
    icaoLocation,
    endsAt: end ? Date.parse(end) : null,
    cancelled: type === 'C',
    ...withPlace(raw, isRouteKind(raw) ? shapeFromAixm(xml) ?? shapeFromText(raw) : null),
    notam: {
      id,
      icao: icaoLocation || location || '',
      text: raw,
      number,
      start: start ?? undefined,
      end: end ?? undefined,
      estimated: /EST$/i.test(effectiveEnd ?? ''),
      schedule: tag(core, 'event:schedule') || undefined,
    },
  };
}

/** Unzips the download if it is gzip (it starts with bytes 1F 8B); otherwise passes it through. */
export async function maybeGunzip(body: ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array>> {
  const reader = body.getReader();
  const first = await reader.read();
  const rest = new ReadableStream<Uint8Array>({
    start(c) {
      if (first.value) c.enqueue(first.value);
      if (first.done) c.close();
    },
    async pull(c) {
      const { done, value } = await reader.read();
      if (done) c.close();
      else c.enqueue(value);
    },
    cancel: (why) => reader.cancel(why),
  });
  const b = first.value;
  return b && b[0] === 0x1f && b[1] === 0x8b ? rest.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>) : rest;
}

const OPEN = /<(?:\w+:)?AIXMBasicMessage[\s>]/g;
const CLOSE = /<\/(?:\w+:)?AIXMBasicMessage>/g;

/**
 * Reads the file block by block. Calls onHeader once with the file's timeStamp
 * (when the FAA made it), then yields each NOTAM block's XML.
 */
export async function* aixmMessages(xml: ReadableStream<Uint8Array>, onHeader?: (timeStamp: string | null) => void): AsyncGenerator<string> {
  const reader = xml.pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>).getReader();
  let buf = '';
  let headerSeen = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buf += value;
    if (!headerSeen) {
      const at = buf.search(/<(?:\w+:)?(?:member|AIXMBasicMessage)[\s>]/);
      if (at >= 0 || done) {
        headerSeen = true;
        onHeader?.(/\stimeStamp="([^"]+)"/.exec(at >= 0 ? buf.slice(0, at) : buf)?.[1] ?? null);
      }
    }
    let used = 0;
    for (;;) {
      OPEN.lastIndex = used;
      const open = OPEN.exec(buf);
      if (!open) break;
      CLOSE.lastIndex = open.index;
      const close = CLOSE.exec(buf);
      if (!close) { used = open.index; break; }
      yield buf.slice(open.index, close.index + close[0].length);
      used = close.index + close[0].length;
    }
    if (done) return;
    // Keep only what may be the start of the next block (and the header until it's read).
    if (headerSeen) {
      const pending = buf.slice(used);
      const next = pending.search(OPEN);
      buf = pending.slice(next >= 0 ? next : Math.max(0, pending.length - 40));
    }
  }
}
