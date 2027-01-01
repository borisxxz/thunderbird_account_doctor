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

### Development panel (unreleased)

The counters show the latest completed check per account in this session. Pending checks, unchecked accounts and account list errors are excluded. Use Tab to select a check and Enter to run it. The panel refreshes existing results without starting probes. If the background stops responding, checks are disabled and the last visible results stay in place. Verify the outcome before retrying.

The panel checks the account list when reopened and after checks finish. When the list confirms a removal or a change to the displayed email, name, protocol or reason for skipping, the background discards the old result. It stays out of the totals even if the next lookup fails or the old name returns. Starting a retry immediately excludes the previous result for that account while keeping unchanged accounts visible.

When you select **Check** for one account, the add-on verifies the selection. If the account is gone or its displayed email, name, protocol or eligibility has changed, the panel refreshes the list and asks you to choose again. The old button cannot start a connection for a replacement account or clear its existing result.

A full check only processes accounts from its original lookup. Before connecting to each account that waited in the queue, the background [checks its details](https://webextension-api.thunderbird.net/en/mv2/accounts.html) even if the panel is closed. A confirmed change or removal retires that target for the rest of the run. If the lookup fails or times out after 10 seconds, the add-on makes no connection for that account, marks it as “Not checked” and excludes it from the totals. The queue continues. You can retry that account individually.

If an account changes during a probe, the network request may continue. When the panel refreshes the list, it removes the obsolete result and keeps keyboard focus off the replacement account.

Run `node --test test/*.test.mjs` and `python test/package-check.py` from the repository root for local checks. The release interruption fixture `python3 test/mirror-feed.test.py` assumes Linux paths, Bash and Git hooks. Run that fixture in WSL on Windows. The actual sync command still works in PowerShell.

## How it works

Version 0.0.11 restores error details from Thunderbird. If a probe fails or times out, the results show the status code or timeout message.

- The development version immediately shows the latest account list error in red and excludes it from failed connection counts. If this happens during a single-account check, only that account's previous result clears. The panel retries the list on the next idle refresh. Once the list loads, the warning clears and you decide whether to retry the check. This fix is pending release after 0.0.11.
- IMAP still uses Thunderbird’s inbox sync, which can update local caches. POP3 checks login without fetching messages. Other protocols and local accounts are skipped.
- The development build checks Thunderbird’s Work Offline setting before each probe. While offline it prompts you to reconnect and starts no IMAP sync or POP3 login. After going online, click Check or Check all accounts to update the results. This guard is pending release after 0.0.11.
- In the development version, a missing IMAP inbox fails the check and leaves the account root untouched. This guard is pending release after 0.0.11.
- The add-on never sends test messages or deletes folders, including names with the old .doctor-probe- prefix. The manifest requests only accountsRead. The experimental API still has access to Thunderbird internals.
- Listing accounts times out after 10 seconds. The native probe has a 20-second timer and the background bridge has a 25-second deadline. Late replies cannot replace newer results. The underlying connection may continue after a timeout. Repeated clicks do not start concurrent probes.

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

Run `node --test test/session.test.mjs` to exercise the panel, background and probe together with synthetic accounts. These tests simulate removal, renaming, protocol changes, failed and overlapping lookups, and late callbacks after timeouts. To compare actual Thunderbird folder counts with server records, follow the [isolated IMAP and POP3 checks](test/protocol/README.md).

### Check the public update feeds

Once both sites have published the release, run `python -I -B test/public-updates.py` from the repository root. The script connects directly over HTTPS and checks the feeds, download links, XPI versions, IDs, permissions and update URLs in a temporary directory. It checks each channel's SHA-256 against `doctor.current` in the [acceptance data](test/windows/addons.json), compares runtime files across all three XPIs and verifies that each ZIP matches its channel's XPI byte for byte. It needs no token and never starts Thunderbird. The check fails if the local manifest, CNB feed or acceptance data is out of sync.

Both checks on 2026-12-30 passed for version 0.0.11. GitHub and CNB built their CNB packages separately. The archive timestamps and hashes differed, but all 13 entries had identical contents.

### Verified coverage and remaining checks

On Windows x64, [Thunderbird 153.9.0 ESR](https://github.com/borisxxz/thunderbird_account_doctor/actions/runs/52124615047) and [162.0](https://github.com/borisxxz/thunderbird_account_doctor/actions/runs/52124504966) passed fresh installation of 0.0.11, in-place file upgrades from 0.0.10 and restarts on both channels. A synthetic local account exercised skipping, missing-account errors and recovery. Select `target=doctor` in the [shared acceptance workflow](test/windows/README.md) to repeat these checks.

- **The development build passed protocol checks** on Thunderbird 153.9.0 ESR and 162.0 for Linux against an isolated Dovecot server. Both clients handled refused connections, 20-second timeouts and manual retries after recovery. The local IMAP inbox grew from 0 to 2 messages and then to 3 after adding a sample and retrying. POP3 authenticated without downloading or deleting mail. Both accounts retained their old probe folders and messages. External providers, TLS, OAuth and system network outages remain untested.
- **The first scheduled update passed on both channels** with Thunderbird 153.9.0 ESR and 162.0 on Linux and Windows Server 2022 x64. Each fresh, account-free profile started with a permanent installation of 0.0.10. The first scheduled check upgraded it to 0.0.11 from the corresponding public GitHub or CNB feed. In all eight cases, the package matched its expected digest and the extension stayed active after restart. On Linux, no early check occurred during the observation windows. The next daily check remains unverified. See the [timestamps and reproduction steps](test/scheduled/README.md).
- **Next release.** Both sites already serve the verified 0.0.11 packages and feeds. The local sync tool passed offline recovery tests. Verify its first live write during the next authorized release.

### Publish on GitHub and sync CNB locally

1. Leave `updates-cnb.json` on the previous downloadable version while preparing the release. Set `transition` in `test/update-channel.test.mjs` to the previous version and the new one. Verify the extension ID, permissions and both update URLs in an isolated profile. Fast-forward GitHub `main` to the release commit and push only the new annotated `v<version>` tag for that commit.
2. GitHub Actions uploads the ZIP, both XPI files and `updates.json` to a draft before publishing it. Manual runs only build and check. GitHub Actions does not need CNB credentials or push to CNB.
3. Once the GitHub release is public, run these commands from the root of your reviewed local repository. Replace `vX.Y.Z` with the new tag. Use Python 3, Git and Bash. On Windows, run this in PowerShell with Git for Windows installed. The script uses its bundled `bin/bash.exe` and does not require WSL. Git uses your existing HTTPS access to both hosts. Keep credentials out of the command line and repository.

```bash
python test/sync-cnb.py vX.Y.Z
python test/sync-cnb.py vX.Y.Z --apply
```

The first command checks the annotated GitHub tag, sizes and SHA-256 digests of all four assets, package contents against Git, and the latest GitHub feed. The second repeats these checks, then uses a temporary repository to fast-forward CNB `main` and add only this tag. Once the CNB build matches the GitHub-hosted CNB package, the command publishes one feed commit to GitHub and then CNB. It checks both branches, tags, feeds and downloads. Your working tree stays unchanged. Pull the new `main` after completion.

**Feed commit identity** comes from the `GIT_AUTHOR_*` and `GIT_COMMITTER_*` environment variables and the project's effective Git name and email. If no identity is configured, the command uses `Account Doctor Mirror <account-doctor-mirror@localhost>` for that commit only. It leaves project and global settings unchanged. Incomplete identities stop the first push. Reusing an existing commit needs no identity.

**After an interruption**, check that the release assets are still available and rerun the same `--apply` command. If GitHub already has a feed commit, it must be a direct, single-parent child of the tag with only the byte-for-byte verified feed change. CNB must have the same tag object and its `main` must point to the tag commit or the feed commit. A retry reuses the original commit and skips a completed push. Investigate later commits, divergence or mismatched contents before proceeding. Preserve existing tags.

## Compatibility

Thunderbird 121+. Uses an Experiment API (`api/SyncProbe/`); unrestricted for personal use, requires source review if published on ATN.

## License

[MIT](./LICENSE)
