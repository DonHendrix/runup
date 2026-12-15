# Runup for Windows: setup

Runup is a Windows desktop app. Everything is saved on your PC, so it needs no sign-in and no
account. NOTAMs come from the Runup NOTAM relay (a small Cloudflare Worker, `worker/`).

## 1. Install it

1. Download the file ending in **x64-setup.exe** from the
   [latest release](https://github.com/DonHendrix/runup/releases/latest) and run it.
2. Windows may show **"Windows protected your PC"**. That's because the installer isn't signed with
   a paid certificate yet. Click **More info → Run anyway**.
3. Runup installs for your Windows user only (no admin password needed) and adds a Start-menu
   shortcut. It opens on the "Welcome to Runup" notice.

If your PC doesn't have Microsoft Edge WebView2 (almost all Windows 10 and 11 PCs do), the
installer downloads it. Runup checks for new versions each time it opens.

To uninstall: Windows Settings → Apps → Runup → Uninstall.

## 2. Turn on the AI (optional)

Settings → **AI summary and POH import**: pick Claude, ChatGPT, Gemini or Ollama, paste the API
key, click **Save**, then **Test**.

- Claude key: https://console.anthropic.com/settings/keys
- ChatGPT key: https://platform.openai.com/api-keys
- Gemini key: https://aistudio.google.com/apikey
- Ollama: free, runs on your own PC (https://ollama.com/download). Slower and less accurate.

A chat subscription (such as Claude Pro or ChatGPT Plus) usually doesn't include API credit. The
key comes from the developer site, with pay-as-you-go credit; a briefing summary costs about a penny.

## 3. NOTAMs

Settings → **NOTAMs** has three choices:

- **Runup NOTAM relay** (the default): nothing to set up.
- **My own FAA keys**: if you have FAA NMS-API keys, Runup keeps its own copy of the NOTAMs.
- **Off**.

Every NOTAM box also has an **Open FAA NOTAM Search** button. Runup is not an official source:
always check NOTAMs through an official briefing.

## 4. Back up your data

Settings → **Backup and restore**. A backup file holds your aircraft, loadings, checklist,
settings, saved briefings and POH imports. API keys are never put in a backup.

Your data lives in `%APPDATA%\com.runup.desktop\runup.db` (SQLite).

## Running your own NOTAM relay

You need a Cloudflare account (Workers Paid plan, for the daily NOTAM download) and FAA
NMS-API keys. In cmd, in the `runup` folder:

1. `npm install`
2. Copy `wrangler.example.toml` to `wrangler.toml`.
3. `npx wrangler d1 create runup-db` and paste the `database_id` it prints into `wrangler.toml`.
4. `npm run db:remote`
5. `npx wrangler secret put FAA_NMS_CLIENT_ID`, then `npx wrangler secret put FAA_NMS_CLIENT_SECRET`
6. Set `RELAY_OPEN = "yes"` in `wrangler.toml` if anyone may use it. Otherwise set a key with
   `npx wrangler secret put RELAY_KEY`; requests then need it in the `X-Runup-Relay-Key` header.
7. `npm run deploy`

The timer in `wrangler.toml` keeps the copy up to date. Check it at
`https://<your worker>/relay/notams/status`. To point the app at your relay, change
`DEFAULT_RELAY_URL` in `src/lib/desktopPrefs.ts` and build the app.

## For developers

- `src-tauri/`: the Windows program (database file, plugins).
- `src/desktop/`: the app's local /api (`localApi.ts`), your data (`store.ts`), the database
  bridge and AI connectors.
- `worker/`: the NOTAM relay, plus the NOTAM, TFR, AI summary and POH code the app shares with it.
- `npm test` runs every test. `npm run desktop` opens a development window.
  `npm run desktop:build` builds the installer (needs Rust from https://rustup.rs and, on
  Windows, the Visual Studio C++ Build Tools).
- Releases: see [RELEASING.md](RELEASING.md).
