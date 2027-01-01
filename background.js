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

let state = { running: false, runningOne: null, startedAt: 0, results: [] };
let latestRead = 0, lastSuccessfulRead = 0;
let roster = new Map();

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Guard messaging as well as the native 20-second timer. A late result
// belongs to its original promise and cannot update a newer check.
async function withDeadline(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(s(message))), ms);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function readAccounts() {
  const request = ++latestRead;
  const accounts = await withDeadline(messenger.accounts.list(false), 10000, "listTimeout");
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

async function checkAccount({ rootName, ...info }, queued = false) {
  const row = { ...info, state: info.skipKey ? 'skip' : 'running',
    detail: s(info.skipKey || 'running'), ms: null, ts: Date.now() };
  state = { ...state, results: [...state.results, row] };
  if (info.skipKey) return false;

  // A panel read can retire this row while either operation is pending.
  function finish(result) {
    state = { ...state, results: state.results.map(r => r === row ? result : r) };
  }

  if (queued) {
    // The panel may have closed minutes ago. Recheck only this target, not
    // the full roster or its subfolders, before handing its ID to the probe.
    let matches;
    try {
      const live = await withDeadline(messenger.accounts.get(info.id, false), 10000, 'accountTimeout');
      if (live !== null && (live?.id !== info.id || !live.type)) throw new Error(s('missing'));
      matches = live && accountInfo(live).revision === info.revision;
    } catch (error) {
      finish({ ...row, state: 'unverified', detail: errorDetail(error), ts: Date.now() });
      return false;
    }
    if (!isCurrent(row)) return false;
    if (!matches) {
      // Retire the original selection even if the old name returns later.
      roster.delete(info.id);
      state = { ...state, results: state.results.filter(r => r !== row) };
      return false;
    }
  }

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

async function run() {
  if (state.running || state.runningOne) return state;
  state = { running: true, runningOne: null, startedAt: Date.now(), results: [] };

  let accounts;
  try {
    accounts = await readAccounts();
  } catch (error) {
    state = { running: false, runningOne: null, startedAt: Date.now(), results: [listFailure(error)] };
    return state;
  }

  let queued = false;
  for (const account of accounts.values()) {
    if (!isCurrent(account)) continue;
    if (await checkAccount(account, queued)) {
      queued = true;
      await sleep(400);
    }
  }

  state = { ...state, running: false };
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
  state = { ...state, runningOne: accountId, startedAt: Date.now(),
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

async function listAccounts(includeStatus) {
  let accounts;
  try {
    await readAccounts();
    accounts = Array.from(roster.values(), ({ rootName, ...info }) => info);
  } catch (error) {
    accounts = [{ id: 'error', name: errorDetail(error), hasMail: false }];
  }
  // The panel needs the results after reconciliation, even if a long lookup
  // overlapped a probe. Keep the plain list for callers requesting only that.
  return includeStatus ? { accounts, ...state } : accounts;
}

messenger.runtime.onMessage.addListener((msg) => {
  switch (msg && msg.type) {
    case 'doctor.accounts':
      return listAccounts(msg.includeStatus);
    case 'doctor.run':
      return run();
    case 'doctor.runOne':
      return runOne(msg.accountId, msg.revision);
    case 'doctor.status':
      return Promise.resolve(state);
    default:
      return undefined;
  }
});
