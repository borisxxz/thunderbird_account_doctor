# Account Doctor

English | **[中文](./README.md)**

![Thunderbird](https://img.shields.io/badge/Thunderbird-121%2B-%230F8FFF?logo=thunderbird&logoColor=white)
![Version](https://img.shields.io/badge/version-0.0.8-indigo)
![License](https://img.shields.io/badge/license-MIT-green)

> One-click health check add-on for Thunderbird: tests every mail account's live inbox sync connection and latency.

## Features

- **Check all accounts**: Click the toolbar icon → **Check all accounts** to probe each mail account sequentially and report status + round-trip latency (ms).
- **Single-account check**: Re-check any individual account via its **Check** button.
- **Persistent session results**: Results stay cached in memory until you trigger another run, with relative timestamps.
- **Bilingual & theme-aware**: Follows Thunderbird's locale (English / Simplified Chinese) and system light/dark colors.

## How it works

Uses a Thunderbird Experiment API (`api/SyncProbe/`) to trigger an inbox folder sync probe (equivalent to clicking **Get Messages**) without creating or sending test emails (includes best-effort cleanup of leftover `.doctor-probe-*` folders from earlier versions).

## Installation & Auto-Update

- **Permanent install (recommended, with auto-update)**: Download `account_doctor-*.xpi` from [CNB Releases](https://cnb.cool/boris007/thunderbird_account_doctor/-/releases) → Thunderbird `Tools → Add-ons and Themes` → gear menu → **Install Add-on From File…**. Updates are checked automatically via `updates-cnb.json` on CNB.
- **Temporary debug load**: Download `.zip` (or run `npx web-ext build`) → gear menu → **Debug Add-ons** → **Load Temporary Add-on…** (unloaded on restart).

## Testing & Release

```bash
# Run zero-dependency unit tests
node --test test/*.test.mjs

# Bump version in both manifest.json and updates-cnb.json → commit →
git tag v0.0.8
git push cnb main v0.0.8   # CNB tests, builds .xpi/.zip, and attaches release assets
```

## Compatibility

Thunderbird 121+. Uses an Experiment API (`api/SyncProbe/`); unrestricted for personal use, requires source review if published on ATN.

## License

[MIT](./LICENSE)
