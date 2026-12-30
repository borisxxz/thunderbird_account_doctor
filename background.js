"use strict";

const STRINGS = {
  "en": {
    skipped: "Skipped (no mail folders)",
    skippedLocal: "Skipped (local account)",
    unsupported: "Skipped (only IMAP and POP3 are supported)",
    listTimeout: "Account list timed out (10s)",
    probeTimeout: "No response from the sync probe (25s)",
    missing: "Account unavailable",
    running: "Checking…"
  },
  "zh-CN": {
    skipped: "跳过（无邮件文件夹）",
    skippedLocal: "跳过（本地账户）",
    unsupported: "跳过（仅支持 IMAP 和 POP3）",
    listTimeout: "读取账户列表超时（10 秒）",
    probeTimeout: "同步探测未响应（25 秒）",
    missing: "账户已不可用",
    running: "检测中…"
  }
};
const lang = (navigator.language || "en").startsWith("zh") ? "zh-CN" : "en";
const s = (key) => STRINGS[lang][key] ?? key;

let state = { running: false, runningOne: null, startedAt: 0, results: [] };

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
  const accounts = await withDeadline(messenger.accounts.list(false), 10000, "listTimeout");
  if (!Array.isArray(accounts) || accounts.some(a => !a?.id)) throw new Error(s("missing"));
  return accounts;
}

async function checkAccount(account) {
  const t0 = Date.now();
  await withDeadline(messenger.SyncProbe.syncInbox(account.id), 25000, "probeTimeout");
  return Date.now() - t0;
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
  if (!account.rootFolder && account.type === 'imap') return 'skipped';
  return null;
}

async function run() {
  if (state.running || state.runningOne) return state;
  state = { running: true, runningOne: null, startedAt: Date.now(), results: [] };

  let accounts = [];
  try {
    accounts = await readAccounts();
  } catch (error) {
    state = { running: false, runningOne: null, startedAt: Date.now(), results: [listFailure(error)] };
    return state;
  }

  const results = [];
  for (const account of accounts) {
    const name = account.identities?.[0]?.email || account.name || account.id;
    const skipKey = skipReasonFor(account);
    if (skipKey) {
      results.push({ id: account.id, state: 'skip', name, detail: s(skipKey), ms: null, ts: Date.now() });
      state = { ...state, results: [...results] };
      continue;
    }
    results.push({ id: account.id, state: 'running', name, detail: s('running'), ms: null, ts: Date.now() });
    state = { ...state, results: [...results] };
    try {
      const ms = await checkAccount(account);
      results[results.length - 1] = { id: account.id, state: 'ok', name, detail: account.rootFolder?.name || '', ms, ts: Date.now() };
    } catch (error) {
      results[results.length - 1] = { id: account.id, state: 'bad', name, detail: errorDetail(error), ms: null, ts: Date.now() };
    }
    state = { ...state, results: [...results] };
    await sleep(400);
  }

  state = { running: false, runningOne: null, startedAt: state.startedAt, results };
  return state;
}

async function runOne(accountId) {
  if (!accountId || state.running || state.runningOne) return state;
  // Reserve before the first await. Otherwise two rapid clicks can both pass.
  const previous = state.results.find(r => r.id === accountId);
  // Account discovery can take up to 10s. Retire the old outcome immediately.
  state = { ...state, runningOne: accountId, startedAt: Date.now(),
    results: state.results.filter(row => row.id !== accountId) };
  let name = previous?.name || accountId;
  function setResult(status, detail, ms = null) {
    const row = { id: accountId, state: status, name, detail, ms, ts: Date.now() };
    const results = [...state.results];
    const idx = results.findIndex(x => x.id === accountId);
    if (idx >= 0) results[idx] = row; else results.push(row);
    state = { ...state, results };
  }
  let accounts;
  try {
    accounts = await readAccounts();
  } catch (error) {
    // No probe ran. Replace the stale result for this account and any older
    // list error, without reclassifying other accounts or counting a failure.
    const results = state.results.filter(row => row.id !== accountId && row.id !== 'error');
    state = { ...state, runningOne: null, results: [...results, listFailure(error)] };
    return state;
  }
  try {
    const account = accounts.find(a => a.id === accountId);
    if (!account) throw new Error(s("missing"));
    // The account list is readable again. Keep actual probe results, but do
    // not count the old list failure as another failed account in the popup.
    state = { ...state, results: state.results.filter(row => row.id !== 'error') };
    name = account.identities?.[0]?.email || account.name || accountId;
    const skip = skipReasonFor(account);
    if (skip) {
      setResult("skip", s(skip));
    } else {
      setResult("running", s("running"));
      const ms = await checkAccount(account);
      setResult("ok", account.rootFolder?.name || "", ms);
    }
  } catch (error) {
    setResult("bad", errorDetail(error));
  } finally {
    state = { ...state, runningOne: null };
  }
  return state;
}

async function listAccounts() {
  try {
    const accounts = await readAccounts();
    return accounts.map(a => {
      const skipKey = skipReasonFor(a);
      return {
        id: a.id,
        name: a.identities?.[0]?.email || a.name || a.id,
        hasMail: !skipKey,
        skipKey
      };
    });
  } catch (error) {
    return [{ id: 'error', name: errorDetail(error), hasMail: false }];
  }
}

messenger.runtime.onMessage.addListener((msg) => {
  switch (msg && msg.type) {
    case 'doctor.accounts':
      return listAccounts();
    case 'doctor.run':
      return run();
    case 'doctor.runOne':
      return runOne(msg.accountId);
    case 'doctor.status':
      return Promise.resolve(state);
    default:
      return undefined;
  }
});
