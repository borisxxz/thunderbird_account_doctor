"use strict";

const STRINGS = {
  "en": {
    skipped: "Skipped (no mail folders)",
    skippedLocal: "Skipped (local account)",
    running: "Checking…"
  },
  "zh-CN": {
    skipped: "跳过（无邮件文件夹）",
    skippedLocal: "跳过（本地账户）",
    running: "检测中…"
  }
};
const lang = (navigator.language || "en").startsWith("zh") ? "zh-CN" : "en";
const s = (key) => STRINGS[lang][key] ?? key;

let state = { running: false, runningOne: null, startedAt: 0, results: [] };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Probe via a real folder sync (Experiment API) — the same internal
// action as clicking "Get Messages". Read-only, works with empty inboxes.

// One-time cleanup for leftover probe folders from buggy earlier versions.
async function cleanProbeFolders(rootId) {
  let subs = [];
  try {
    subs = await messenger.folders.getSubFolders(rootId);
  } catch { return; }
  for (const f of subs) {
    if (String(f.name).startsWith('.doctor-probe-')) {
      await messenger.folders.delete(f.id);
    }
  }
}

async function checkAccount(account) {
  // Clean leftovers from earlier versions (best effort, silent).
  if (typeof messenger.folders.delete === 'function') {
    try { await cleanProbeFolders(account.rootFolder.id); } catch { /* ignore */ }
  }
  const t0 = Date.now();
  await messenger.SyncProbe.syncInbox(account.id);
  return Date.now() - t0;
}

function skipReasonFor(account) {
  if (!account.rootFolder) return 'skipped';
  if (account.type === 'none') return 'skippedLocal';
  return null;
}

async function run() {
  if (state.running || state.runningOne) return state;
  state = { running: true, runningOne: null, startedAt: Date.now(), results: [] };

  let accounts = [];
  try {
    accounts = await messenger.accounts.list(false);
  } catch (error) {
    state = { running: false, runningOne: null, startedAt: Date.now(), results: [{ id: 'error', state: 'bad', name: String(error.message || error), detail: '', ms: null, ts: Date.now() }] };
    return state;
  }

  const results = [];
  for (const account of accounts) {
    const name = (account.identities && account.identities[0] && account.identities[0].email) || account.name || account.id;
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
      results[results.length - 1] = { id: account.id, state: 'ok', name, detail: account.rootFolder.name || '', ms, ts: Date.now() };
    } catch (error) {
      results[results.length - 1] = { id: account.id, state: 'bad', name, detail: String(error.message || error).slice(0, 140), ms: null, ts: Date.now() };
    }
    state = { ...state, results: [...results] };
    await sleep(400);
  }

  state = { running: false, runningOne: null, startedAt: state.startedAt, results };
  return state;
}

async function runOne(accountId) {
  if (state.running || state.runningOne) return state;
  let account;
  try {
    account = (await messenger.accounts.list(false)).find(a => a.id === accountId);
  } catch { return state; }
  if (!account || skipReasonFor(account)) return state;

  const name = (account.identities && account.identities[0] && account.identities[0].email) || account.name || account.id;
  state = { ...state, runningOne: accountId };
  const setResult = (r) => {
    const results = [...state.results];
    const idx = results.findIndex(x => x.id === r.id);
    if (idx >= 0) results[idx] = r; else results.push(r);
    state = { ...state, results };
  };
  setResult({ id: accountId, state: 'running', name, detail: s('running'), ms: null, ts: Date.now() });
  try {
    const ms = await checkAccount(account);
    setResult({ id: accountId, state: 'ok', name, detail: account.rootFolder.name || '', ms, ts: Date.now() });
  } catch (error) {
    setResult({ id: accountId, state: 'bad', name, detail: String(error.message || error).slice(0, 140), ms: null, ts: Date.now() });
  }
  state = { ...state, runningOne: null };
  return state;
}

async function listAccounts() {
  try {
    const accounts = await messenger.accounts.list(false);
    return accounts.map(a => {
      const skipKey = skipReasonFor(a);
      return {
        id: a.id,
        name: (a.identities && a.identities[0] && a.identities[0].email) || a.name || a.id,
        hasMail: !skipKey,
        skipKey
      };
    });
  } catch (error) {
    return [{ id: 'error', name: String(error.message || error), hasMail: false }];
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
