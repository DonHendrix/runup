// Reading a PDF in the browser (with pdf.js): the text of each page, and pictures
// of pages. The PDF itself never leaves your computer; only the text or pictures
// of the pages you confirm are sent on to Claude.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { PohPageImage, PohPageText } from './pohTypes';

export type Pdf = PDFDocumentProxy;

/**
 * Loaded only when you import a PDF, so the rest of the app stays quick to open.
 * The "legacy" build works in browsers that are a year or two old, too.
 */
async function pdfjs() {
  const lib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (!lib.GlobalWorkerOptions.workerSrc) {
    lib.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
  }
  return lib;
}

export async function openPdf(file: Blob): Promise<Pdf> {
  const lib = await pdfjs();
  return lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    // Helper files copied into the app by vite.config.ts: decoders for scanned pages, fonts, character maps.
    wasmUrl: '/pdfjs/wasm/',
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    iccUrl: '/pdfjs/iccs/',
  }).promise;
}

/** The text on every page (blank for a scanned page). */
export async function pageTexts(pdf: Pdf, onProgress?: (done: number) => void): Promise<PohPageText[]> {
  const out: PohPageText[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    const text = content.items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : ' ') : '')).join('').replace(/[ \t]+/g, ' ').trim();
    out.push({ page: n, text });
    page.cleanup();
    onProgress?.(n);
  }
  return out;
}

/** True when most pages have no text, i.e. the PDF is a scan and Claude needs pictures to find the pages. */
export const looksScanned = (texts: PohPageText[]) => texts.filter((t) => t.text.length > 40).length < texts.length * 0.3;

/** Shortens each page's text so the whole scan fits in one request. */
export function trimTexts(texts: PohPageText[], maxTotal: number): PohPageText[] {
  const per = Math.max(300, Math.floor(maxTotal / Math.max(1, texts.length)));
  return texts.map((t) => ({ page: t.page, text: t.text.slice(0, Math.min(per, 2500)) }));
}

/** A JPEG picture of one page, at most `longSide` pixels on its longer side. */
export async function renderPage(pdf: Pdf, n: number, longSide: number, quality = 0.85): Promise<PohPageImage & { url: string; width: number; height: number }> {
  const page = await pdf.getPage(n);
  const base = page.getViewport({ scale: 1 });
  const scale = longSide / Math.max(base.width, base.height);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport, background: '#ffffff' }).promise;
  page.cleanup();
  const url = canvas.toDataURL('image/jpeg', quality);
  return { page: n, jpeg: url.slice(url.indexOf(',') + 1), url, width: canvas.width, height: canvas.height };
}
