# Publishing a new version of Runup for Windows

Runup checks GitHub a few seconds after it opens. When there's a newer version on
https://github.com/DonHendrix/runup/releases it shows **"Runup X is available — Update now"**.
Settings → About Runup → **Check for updates** does the same on demand.

GitHub builds the installer for you: you only change the version number and push a tag.

## Every release

In cmd, in your `runup-app` folder:

1. Raise the version (for example 1.0.2 → 1.0.3) in **both** files:
   - `package.json` → `"version": "1.0.3"`
   - `src-tauri\tauri.conf.json` → `"version": "1.0.3"`
2. Save the change to GitHub and start the build:

   ```
   git add -A
   git commit -m "Runup 1.0.3"
   git push
   git tag v1.0.3
   git push origin v1.0.3
   ```

3. Watch it on https://github.com/DonHendrix/runup/actions (about 10–15 minutes).
   When it's green, the new version is on the Releases page, and everyone's Runup offers it
   the next time it opens.

To write what's new, edit the release on the Releases page; the text shows in the update banner.

## The update signing key (once)

Each update is signed, and Runup only installs updates signed with this key, so nobody else
can push a fake update. The key lives in two places:

- on your PC: `runup-app\.tauri-keys\runup-updater.key` (never on GitHub; back it up somewhere safe)
- on GitHub: repository **Settings → Secrets and variables → Actions → TAURI_SIGNING_PRIVATE_KEY**

If the key is lost, installed copies can't update any more; people would have to download a
new installer once. The matching public key is in `src-tauri/tauri.conf.json`.

## Not on GitHub

`wrangler.toml` (your Cloudflare settings; `wrangler.example.toml` is the blank copy), your
aircraft and POH files, and `.notes`. Some tests use the aircraft file, so `npm test` only fully
runs on your PC.
