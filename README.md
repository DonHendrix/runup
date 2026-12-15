# Runup

A go/no-go flight briefing app for pilots, for Windows. Enter your departure and destination and Runup pulls the weather (METAR, TAF, winds aloft, AIRMETs, SIGMETs, PIREPs), NOTAMs and TFRs, and checks them against your personal minimums, your aircraft's weight and balance and its POH performance.

**For planning only.** Runup is not an official briefing. Always get an official preflight briefing and check NOTAMs through an official source before you fly.

## Install

Download the file ending in **x64-setup.exe** from the [latest release](https://github.com/DonHendrix/runup/releases/latest) and run it. If Windows says "Windows protected your PC", click **More info → Run anyway** (the installer isn't code-signed yet).

Runup checks for new versions each time it opens and offers an **Update now** button.

## What it does

- Weather in plain English, runway winds with a crosswind dial, density altitude
- Aircraft profiles, weight and balance with the CG envelope, POH takeoff, landing, climb and cruise tables (typed in, or read from a POH PDF by your AI)
- Route planning: waypoints, best VFR altitude, fuel and reserves, fuel stops, alternates
- NOTAMs and TFRs along your route, with a button to open the FAA NOTAM Search
- PAVE and IMSAFE checklists, saved briefings and a printable kneeboard sheet
- An optional AI summary using your own key (Claude, ChatGPT, Gemini, or Ollama on your PC). Without a key, the AI parts are hidden.

Everything is saved on your PC. There's no account or sign-in. **Settings → Backup** saves a copy of your data to a file.

## Build from source

You need [Node.js](https://nodejs.org) 22 and [Rust](https://rustup.rs).

```
npm install
npm test               # run the tests
npm run desktop        # run the desktop app in development
npm run desktop:build  # build the Windows installer
```

The desktop app is a [Tauri](https://tauri.app) shell (`src-tauri/`) around a React app (`src/`). The code in `worker/` also runs as a Cloudflare Worker that serves the public NOTAM relay (`worker/relay.ts`). See [SETUP-DESKTOP.md](SETUP-DESKTOP.md) and [RELEASING.md](RELEASING.md).

The aircraft in `src/test/fixtures/` are made-up test data.
