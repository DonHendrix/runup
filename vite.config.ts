import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// The PDF reader (pdf.js, for POH import) needs a few helper files at run time:
// image decoders for scanned pages, fonts and character maps. This serves them at
// /pdfjs/... while developing and copies them into the built app.
const PDFJS = new URL('./node_modules/pdfjs-dist/', import.meta.url);
const PDFJS_DIRS = ['wasm', 'standard_fonts', 'cmaps', 'iccs'];
function pdfjsFiles(): Plugin {
  return {
    name: 'pdfjs-files',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const [dir, file] = (req.url ?? '').split('?')[0].split('/').filter(Boolean);
        if (!PDFJS_DIRS.includes(dir) || !file || file.includes('..')) return next();
        try {
          const body = readFileSync(new URL(`${dir}/${file}`, PDFJS));
          if (file.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
          res.end(body);
        } catch {
          next();
        }
      });
    },
    generateBundle() {
      for (const dir of PDFJS_DIRS) {
        for (const file of readdirSync(new URL(`${dir}/`, PDFJS))) {
          if (file.startsWith('LICENSE')) continue;
          this.emitFile({ type: 'asset', fileName: `pdfjs/${dir}/${file}`, source: readFileSync(new URL(`${dir}/${file}`, PDFJS)) });
        }
      }
    },
  };
}

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  plugins: [react(), pdfjsFiles()],
  // The app's version, shown in Settings (desktop: keep package.json and src-tauri/tauri.conf.json the same).
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  // The desktop app (npm run desktop) always uses port 5173 while developing.
  clearScreen: false,
});
