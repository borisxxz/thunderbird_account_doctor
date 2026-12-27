# Account Doctor

English | **[中文](./README.md)**

![Thunderbird](https://img.shields.io/badge/Thunderbird-121%2B-%230F8FFF?logo=thunderbird&logoColor=white)
![Version](https://img.shields.io/badge/version-0.0.11-indigo)
![License](https://img.shields.io/badge/license-MIT-green)

> One-click health check add-on for Thunderbird: checks IMAP inbox sync, POP3 login and response times.

## Features

- **Check all accounts**: Click the toolbar icon → **Check all accounts** to probe each supported account sequentially and report status + round-trip latency (ms).
- **Single-account check**: Re-check any individual account via its **Check** button.
- **Persistent session results**: Results stay cached in memory until you trigger another run, with relative timestamps.
- **Bilingual & theme-aware**: Follows Thunderbird's locale (English / Simplified Chinese) and system light/dark colors.

## How it works

Version 0.0.11 restores error details from Thunderbird. If a probe fails or times out, the results show the status code or timeout message.

- IMAP still uses Thunderbird’s inbox sync, which can update local caches. POP3 checks login without fetching messages. Other protocols and local accounts are skipped.
- The add-on never sends test messages or deletes folders, including names with the old .doctor-probe- prefix. The manifest requests only accountsRead. The experimental API still has access to Thunderbird internals.
- Listing accounts times out after 10 seconds. The native probe has a 20-second timer and the background bridge has a 25-second deadline. Late replies cannot replace newer results. The underlying connection may continue after a timeout. Repeated clicks do not start concurrent probes.
- If listing accounts fails, retry an individual account. Once the list is readable and the account is found, the old list error clears while other account results remain.

## Installation & Dual-Channel Auto-Update

- **CNB channel (fast in China)**: Download `account_doctor-*-cnb.xpi` from [CNB Releases](https://cnb.cool/boris007/thunderbird_account_doctor/-/releases) (or GitHub Releases) → Thunderbird `Tools → Add-ons and Themes` → gear menu → **Install Add-on From File…**.
- **GitHub channel**: Download `account_doctor-*-github.xpi` from [GitHub Releases](https://github.com/borisxxz/thunderbird_account_doctor/releases) and install the same way.
- **Temporary debug load**: Download `.zip` (or run `npx web-ext build`) → gear menu → **Debug Add-ons** → **Load Temporary Add-on…** (unloaded on restart, no auto-updates).

## Testing & Release

```bash
node --test test/*.test.mjs
python test/package-check.py
```

The first command runs mock tests and checks the update feeds. The optional packaging check needs Python 3 and npx. It downloads web-ext 8 on the first run, builds both flavors in temporary directories and verifies their names, contents, CRC, update URLs, ID and version. It does not install an add-on or access mail.

Check timeouts, repeated clicks and the preservation of historical folders in a test profile.

1. Choose a new version and leave the live CNB feed on the previous downloadable XPI while preparing it. Fast-forward main, verify identity, permissions, channel URLs and loading, then push only the matching `v<version>` tag for the tested GitHub main commit.
2. GitHub validates both flavors before publishing the draft with all four attachments. Manual workflow runs only build and verify. Existing releases and tags are never overwritten.
3. Only upstream tag pushes run `sync-cnb`. If `CNB_TOKEN` is missing, the mirror job fails and the GitHub release stays published. Restore the secret and rerun only the failed job, or follow the next step for manual recovery. The workflow fast-forwards CNB main and adds only this tag. It advances both copies of the feed after the CNB download matches the staged XPI contents. Review any divergence before continuing.
4. For manual recovery, confirm both sites point to the tested commit, then push this tag only where missing. Download the GitHub release’s `*-cnb.xpi` to a temporary directory, run `python test/release-check.py promote <path>` and inspect the change to `updates-cnb.json`. Fast-forward both sites to the same feed commit. Investigate mismatched packages before continuing. Check both links in isolated profiles.

## Compatibility

Thunderbird 121+. Uses an Experiment API (`api/SyncProbe/`); unrestricted for personal use, requires source review if published on ATN.

## License

[MIT](./LICENSE)
