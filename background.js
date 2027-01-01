"use strict";

const STRINGS = {
  "en": {
    skipped: "Skipped (no mail folders)",
    skippedLocal: "Skipped (local account)",
    unsupported: "Skipped (only IMAP and POP3 are supported)",
    listTimeout: "Account list timed out (10s)",
    accountTimeout: "Account lookup timed out (10s)",
    probeTimeout: "No response from the sync probe (25s)",
    missing: "Account unavailable",
    running: "Checking…"
  },
  "zh-CN": {
    skipped: "跳过（无邮件文件夹）",
    skippedLocal: "跳过（本地账户）",
    unsupported: "跳过（仅支持 IMAP 和 POP3）",
    listTimeout: "读取账户列表超时（10 秒）",
    accountTimeout: "核对账户超时（10 秒）",
    probeTimeout: "同步探测未响应（25 秒）",
    missing: "账户已不可用",
    running: "检测中…"
  }
};
const lang = (navigator.language || "en").startsWith("zh") ? "zh-CN" : "en";
const s = (key) => STRINGS[lang][key] ?? key;

let state = { running: false, runningOne: null, startedAt: 0, batch: null, results: [] };
let nextBatchId = 0, batchController = null;
let latestRead = 0, lastSuccessfulRead = 0;
let roster = new Map();
let rosterVersion = 0, rosterIncomplete = false;

function pauseBetweenChecks(signal) {
  return new Promise(resolve => {
    const timer = setTimeout(resume, 400);
    signal.addEventListener("abort", resume, { once: true });
    function resume() {
      clearTimeout(timer);
      signal.removeEventListener("abort", resume);
      resolve();
    }
  });
}

// Guard messaging as well as the native 20-second timer. A late result
// belongs to its original promise and cannot update a newer check.
async function withDeadline(promise, ms, message, signal) {
  let timer, cancel;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(s(message))), ms);
        if (signal) {
          cancel = () => reject(signal.reason);
          signal.addEventListener("abort", cancel, { once: true });
          if (signal.aborted) cancel();
        }
      })
    ]);
  } finally {
    clearTimeout(timer);
    if (cancel) signal.removeEventListener("abort", cancel);
  }
}

async function readAccounts(signal) {
  const request = ++latestRead;
  const accounts = await withDeadline(messenger.accounts.list(false), 10000, "listTimeout", signal);
  signal?.throwIfAborted();
  if (!Array.isArray(accounts) || accounts.some(a => !a?.id)) throw new Error(s("missing"));
  const snapshot = new Map();
  for (const account of accounts) {
    const info = accountInfo(account);
    // A slow lookup may predate a confirmed removal or change, even when
    // the account looks identical again by the time that lookup resolves.
    if (info.revision <= request) snapshot.set(info.id, info);
  }
  // Panel reads can overlap a check. Only a newer successful read can
  // invalidate results. A failed read says nothing about account removal.
  if (request > lastSuccessfulRead) {
    roster = snapshot;
    rosterVersion++;
    rosterIncomplete = false;
    lastSuccessfulRead = request;
    const results = state.results.filter(row =>
      row.id === 'error' ? request < latestRead : isCurrent(row));
    state = { ...state, results };
  }
  // A newer panel read may narrow a manual check, never add targets to it.
  return snapshot;
}

function errorDetail(error) {
  return String(error?.message || error).slice(0, 140);
}

function listFailure(error) {
  return { id: 'error', state: 'bad', name: errorDetail(error), detail: '', ms: null, ts: Date.now() };
}

function skipReasonFor(account) {
  if (account.type === 'none') return 'skippedLocal';
  if (account.type !== 'imap' && account.type !== 'pop3') return 'unsupported';
  if (account.type === 'imap' && !account.rootFolder) return 'skipped';
  return null;
}

function accountInfo(account) {
  const skipKey = skipReasonFor(account);
  const name = account.identities?.[0]?.email || account.name || account.id;
  const previous = roster.get(account.id);
  const unchanged = previous && previous.name === name && previous.type === account.type &&
    previous.skipKey === skipKey;
  return {
    id: account.id,
    name,
    type: account.type,
    // Earliest read consistent with all successful observations of this
    // account since the last change. Failed reads never advance this bound.
    revision: unchanged ? previous.revision : lastSuccessfulRead + 1,
    rootName: account.type === 'imap' ? account.rootFolder?.name || '' : '',
    hasMail: !skipKey,
    skipKey
  };
}

function isCurrent(row) {
  const account = roster.get(row.id);
  return account && account.revision === row.revision;
}

async function checkAccount({ rootName, ...info }, queued = false, signal) {
  const previous = state.results.find(r => r.id === info.id);
  const row = { ...info, state: info.skipKey ? 'skip' : 'running',
    detail: s(info.skipKey || 'running'), ms: null, ts: Date.now() };
  state = { ...state, results: previous
    ? state.results.map(r => r === previous ? row : r)
    : [...state.results, row] };
  if (info.skipKey) return false;

  // A panel read can retire this row while either operation is pending.
  function finish(result) {
    state = { ...state, results: result
      ? state.results.map(r => r === row ? result : r)
      : state.results.filter(r => r !== row) };
  }

  if (queued) {
    // The panel may have closed minutes ago. Recheck only this target, not
    // the full roster or its subfolders, before handing its ID to the probe.
    let current;
    try {
      const live = await withDeadline(messenger.accounts.get(info.id, false), 10000, 'accountTimeout', signal);
      signal.throwIfAborted();
      if (live !== null && (live?.id !== info.id || !live.type)) throw new Error(s('missing'));
      current = live && accountInfo(live);
    } catch (error) {
      // No probe was sent. Stopping a retry leaves its original failure
      // available, unless a newer roster has already retired this row.
      if (signal.aborted) finish(previous);
      else finish({ ...row, state: 'unverified', detail: errorDetail(error), ts: Date.now() });
      return false;
    }
    if (!isCurrent(row)) return false;
    if (current?.revision !== info.revision) {
      // Retire the original selection even if the old name returns later.
      roster.delete(info.id);
      rosterVersion++;
      // A replacement needs a full list read before it can be selected.
      if (current) rosterIncomplete = true;
      finish(null);
      return false;
    }
  }

  // The native operation has no cancellation API. Keep the lock and record
  // its real outcome even if the user stops the rest of the batch.
  const t0 = Date.now();
  let result;
  try {
    await withDeadline(messenger.SyncProbe.syncInbox(info.id), 25000, 'probeTimeout');
    result = { ...row, state: 'ok', detail: rootName, ms: Date.now() - t0, ts: Date.now() };
  } catch (error) {
    result = { ...row, state: 'bad', detail: errorDetail(error), ts: Date.now() };
  }
  finish(result);
  return true;
}

function failedTargets(targets) {
  // Intersect the failures the user saw with current results. An old panel
  // must not select a replacement or a failure from another check.
  const selected = new Map();
  if (Array.isArray(targets)) {
    for (const target of targets) {
      if (target?.id) selected.set(target.id, target.revision);
    }
  }
  const failed = new Map();
  for (const row of state.results) {
    if (row.state === 'bad' && row.hasMail && isCurrent(row) && selected.get(row.id) === row.revision) {
      failed.set(row.id, row.revision);
    }
  }
  return failed;
}

async function runQueue(failed, signal) {
  let accounts;
  try {
    accounts = await readAccounts(signal);
  } catch (error) {
    if (!signal.aborted) {
      // No check started. Another panel may already have retired some
      // results during the lookup, so keep only what is still current.
      state = { ...state, batch: null, results: [...state.results, listFailure(error)] };
    }
    return;
  }
  if (signal.aborted) return;
  const queue = [...accounts.values()].filter(a =>
    isCurrent(a) && (!failed || failed.get(a.id) === a.revision));
  // Progress is scoped to this fixed queue, separate from session totals.
  state = { ...state, results: failed ? state.results : [],
    batch: { ...state.batch, total: queue.length } };

  let queued = false;
  for (const account of queue) {
    if (signal.aborted) break;
    const probed = isCurrent(account) && await checkAccount(account, queued, signal);
    if (signal.aborted && !probed) break;
    const done = state.batch.done + 1;
    state = { ...state, batch: { ...state.batch, done } };
    if (probed && !signal.aborted && done < queue.length) {
      queued = true;
      await pauseBetweenChecks(signal);
    }
  }
}

async function run(mode = 'all', targets) {
  if (state.running || state.runningOne) return state;
  const failed = mode === 'failed' ? failedTargets(targets) : null;
  if (failed && !failed.size) return { ...state, noFailures: true };

  batchController = new AbortController();
  state = { ...state, running: true, startedAt: Date.now(),
    results: state.results.filter(row => row.id !== 'error'),
    batch: { id: ++nextBatchId, mode, total: null, done: 0, stopRequested: false } };
  try {
    await runQueue(failed, batchController.signal);
  } finally {
    batchController = null;
    state = { ...state, running: false };
  }
  return state;
}

function stop(batchId) {
  if (state.running && state.batch && state.batch.id === batchId && !state.batch.stopRequested) {
    state = { ...state, batch: { ...state.batch, stopRequested: true } };
    batchController.abort();
  }
  return state;
}

async function runOne(accountId, revision) {
  if (!accountId || state.running || state.runningOne) return state;
  // A second panel may already have checked a replacement with the same ID.
  // Reject the old button before retiring that newer result.
  const changed = () => revision !== undefined && roster.get(accountId)?.revision !== revision;
  if (changed()) return { ...state, targetChanged: true };
  // Reserve before the first await. Otherwise two rapid clicks can both pass.
  const previous = state.results.find(r => r.id === accountId);
  // Account discovery can take up to 10s. Retire the old outcome immediately.
  state = { ...state, runningOne: accountId, startedAt: Date.now(), batch: null,
    results: state.results.filter(row => row.id !== accountId && row.id !== 'error') };
  let account;
  try {
    account = (await readAccounts()).get(accountId);
  } catch (error) {
    state = { ...state, runningOne: null, results: [...state.results, listFailure(error)] };
    return state;
  }
  if (!account || !isCurrent(account) || changed()) {
    // Report an unavailable target to the caller, but no connection was tried.
    state = { ...state, runningOne: null };
    if (revision !== undefined) return { ...state, targetChanged: true };
    const missing = { id: accountId, state: 'bad', name: previous?.name || accountId,
      detail: s('missing'), ms: null, ts: Date.now() };
    return { ...state, results: [...state.results, missing] };
  }
  await checkAccount(account);
  state = { ...state, runningOne: null };
  return state;
}

function panelAccounts() {
  return Array.from(roster.values(), ({ rootName, ...info }) => info);
}

async function listAccounts(includeStatus) {
  const previousRequest = latestRead;
  let accounts;
  try {
    await readAccounts();
  } catch (error) {
    // A newer lookup can supply the opening list before this one fails.
    // Never use a list from before the failed request to hide its error.
    if (!includeStatus || lastSuccessfulRead <= previousRequest || rosterIncomplete) {
      accounts = [{ id: 'error', name: errorDetail(error), hasMail: false }];
    }
  }
  accounts ??= panelAccounts();
  // The panel needs the results after reconciliation, even if a long lookup
  // overlapped a probe. Keep the plain list for callers requesting only that.
  return includeStatus ? { accounts, rosterVersion, ...state } : accounts;
}

messenger.runtime.onMessage.addListener((msg) => {
  switch (msg && msg.type) {
    case 'doctor.accounts':
      return listAccounts(msg.includeStatus);
    case 'doctor.run':
      return run();
    case 'doctor.retryFailed':
      return run('failed', msg.targets);
    case 'doctor.stop':
      return Promise.resolve(stop(msg.batchId));
    case 'doctor.runOne':
      return runOne(msg.accountId, msg.revision);
    case 'doctor.status':
      // A complete check in another window can fit between two polls.
      // Return the matching roster only when this panel's copy is stale.
      if (msg.rosterVersion != null && msg.rosterVersion !== rosterVersion) {
        return Promise.resolve({ accounts: panelAccounts(), rosterVersion, rosterIncomplete, ...state });
      }
      return Promise.resolve(state);
    default:
      return undefined;
  }
});
