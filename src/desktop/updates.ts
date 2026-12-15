// Checking GitHub for a new version of Runup for Windows, and installing it.
// New versions are published on https://github.com/DonHendrix/runup/releases (see RELEASING.md);
// each one is signed, and the app only installs updates signed with Runup's own key.
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';

export interface Available {
  version: string;
  notes: string;
  update: Update;
}

/** The newer version on GitHub, or null (also null when offline). */
export async function findUpdate(): Promise<Available | null> {
  const update = await check({ timeout: 15_000 });
  return update ? { version: update.version, notes: update.body ?? '', update } : null;
}

/** Downloads, installs and restarts Runup. `progress` gets 0–100 while downloading. */
export async function installUpdate(a: Available, progress: (pct: number) => void): Promise<void> {
  let total = 0;
  let got = 0;
  await a.update.downloadAndInstall((e) => {
    if (e.event === 'Started') total = e.data.contentLength ?? 0;
    if (e.event === 'Progress') { got += e.data.chunkLength; if (total) progress(Math.min(100, Math.round((got / total) * 100))); }
    if (e.event === 'Finished') progress(100);
  });
  await relaunch();
}
