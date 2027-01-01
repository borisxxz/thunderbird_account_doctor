"use strict";

const STRINGS = {
  "en": {
    title: "Account Doctor",
    run: "Check all accounts",
    running: "Checking…",
    retry: "Retry failed ({n})",
    retrying: "Retrying failed accounts…",
    noFailures: "The failed accounts have changed. Review the list before retrying.",
    reading: "Reading accounts…",
    progress: "{done} / {total} processed",
    stop: "Stop checking",
    stopHint: "Stopping lets the current check finish and keeps your results.",
    stopping: "Stopping…",
    stopPending: "Waiting for the current check to finish. No more checks will start.",
    stopped: "Stopped after processing {done} / {total} accounts.",
    stoppedEarly: "Stopped before checking any accounts.",
    stopFailed: "Could not confirm the stop. Check progress and try again.",
    hint: "IMAP syncs the inbox using your mail settings. POP3 checks login only. The add-on does not delete folders or send test mail. Checks run only on request.",
    ok: "Connected",
    bad: "Failed",
    listFailed: "Could not list accounts",
    keptResults: "Could not refresh the account list. Previous results are still shown.",
    skipLabel: "Skipped",
    noChecks: "No checks yet",
    unavailable: "Check status unavailable. Reopen this panel or try again.",
    submissionFailed: "Could not confirm the check. Verify the result before retrying.",
    targetChanged: "The account changed or was removed. No check ran. Please choose again.",
    selectionChanged: "The selected account changed or was removed. Please choose again.",
    unverified: "Could not verify the account. Not checked. Please retry.",
    checkName: "Check {name}",
    lastRun: "Last check: {ago}",
    justNow: "just now",
    minutesAgo: "{n} min ago",
    never: "No accounts found.",
    unchecked: "Not checked yet",
    skipped: "Skipped (no mail folders)",
    skippedLocal: "Skipped (local account)",
    unsupported: "Skipped (only IMAP and POP3 are supported)",
    checkOne: "Check",
  },
  "zh-CN": {
    title: "账户体检",
    run: "检测全部账户",
    running: "检测中…",
    retry: "仅重试失败账户（{n}）",
    retrying: "正在重试失败账户…",
    noFailures: "失败账户已变更，请核对列表后再试。",
    reading: "正在读取账户…",
    progress: "已处理 {done} / {total}",
    stop: "停止检测",
    stopHint: "停止后只等当前检测结束，保留已有结果。",
    stopping: "正在停止…",
    stopPending: "正在等待当前检测结束，后续账户不会再检测。",
    stopped: "已停止，本轮已处理 {done} / {total} 个账户。",
    stoppedEarly: "已停止，尚未开始检测。",
    stopFailed: "未能确认是否已停止，请核对进度后重试。",
    hint: "IMAP 按现有设置同步收件箱，POP3 只验证登录。插件不删除文件夹，也不发送测试邮件。仅在你点击时检测。",
    ok: "连接正常",
    bad: "连接失败",
    listFailed: "读取账户列表失败",
    keptResults: "未能读取最新账户列表。下方保留了先前的检测结果。",
    skipLabel: "已跳过",
    noChecks: "尚未检测",
    unavailable: "暂时无法读取检测状态，请重新打开面板或稍后重试。",
    submissionFailed: "未能确认检测是否完成，请核对结果后再试。",
    targetChanged: "账户已变更或移除，本次未检测。请重新选择。",
    selectionChanged: "所选账户已变更或移除，请重新选择。",
    unverified: "无法核对账户，本次未检测。请重试。",
    checkName: "检测 {name}",
    lastRun: "上次检测：{ago}",
    justNow: "刚刚",
    minutesAgo: "{n} 分钟前",
    never: "未找到账户。",
    unchecked: "未检测",
    skipped: "跳过（无邮件文件夹）",
    skippedLocal: "跳过（本地账户）",
    unsupported: "跳过（仅支持 IMAP 和 POP3）",
    checkOne: "检测",
  }
};
const lang = (navigator.language || "en").startsWith("zh") ? "zh-CN" : "en";
const s = (key, params) => {
  let text = STRINGS[lang][key] ?? STRINGS.en[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) text = text.replaceAll(`{${k}}`, () => String(v));
  return text;
};

const $ = (id) => document.getElementById(id);
const send = (msg) => messenger.runtime.sendMessage(msg);

document.documentElement.lang = lang === "zh-CN" ? "zh-CN" : "en";
$("title").textContent = s("title");
$("run").textContent = s("run");
$("hint").textContent = s("hint");
$("okLabel").textContent = s("ok");
$("badLabel").textContent = s("bad");
$("skipLabel").textContent = s("skipLabel");

function agoLabel(ts) {
  const min = Math.floor((Date.now() - ts) / 60000);
  if (min < 1) return s("justNow");
  return s("minutesAgo", { n: min });
}

let accountList = null;
let rosterVersion;
let openingRoster = null;
let refreshRoster = null;
let retryTargets = [];
let activeBatchId = null;
let stopErrorId = null;

function currentResults(state) {
  // A full run builds a new list from scratch. A failed lookup cannot prove
  // deletion, so leave actual probe results visible alongside its warning.
  if (!accountList || state.running || accountList[0]?.id === "error") return state.results;
  const roster = new Map(accountList.map(a => [a.id, a]));
  return state.results.filter(row => {
    if (row.id === "error") return true;
    const account = roster.get(row.id);
    return account && account.revision === row.revision && account.name === row.name &&
      account.type === row.type && account.skipKey === row.skipKey && account.hasMail === (row.state !== "skip");
  });
}

function makeRow({ dot, name, detail, ms, id, revision, busy, checking }) {
  const row = document.createElement("div");
  row.className = "row";
  row.appendChild(dot);

  const main = document.createElement("div");
  main.className = "main";
  const nameEl = document.createElement("div");
  nameEl.className = "name";
  nameEl.textContent = name;
  nameEl.title = name;
  const detailEl = document.createElement("div");
  detailEl.className = "detail";
  detailEl.textContent = detail;
  detailEl.title = detail;
  main.append(nameEl, detailEl);
  row.appendChild(main);

  if (ms != null) {
    const msEl = document.createElement("span");
    msEl.className = "ms";
    msEl.textContent = ` ${ms} ms`;
    detailEl.appendChild(msEl);
  }
  if (id && id !== "error") {
    const btn = document.createElement("button");
    btn.className = "one";
    btn.type = "button";
    btn.textContent = checking ? s("running") : s("checkOne");
    Object.assign(btn.dataset, { account: id, revision: String(revision ?? "") });
    btn.setAttribute("aria-label", s("checkName", { name }));
    btn.disabled = Boolean(busy);
    btn.addEventListener("click", () => requestCheck(id, revision));
    row.appendChild(btn);
  }
  return row;
}

function renderListError(error) {
  const dot = document.createElement("span");
  dot.className = "dot bad";
  const detail = error.ts ? `${error.name} · ${agoLabel(error.ts)}` : error.name;
  return makeRow({ dot, name: s("listFailed"), detail });
}

function renderResultRow(r, busy) {
  if (r.id === "error") return renderListError(r);
  const dot = document.createElement("span");
  dot.className = `dot ${r.state}`;
  let detail = r.state === "skip" ? r.detail : s(r.state);
  if ((r.state === "bad" || r.state === "unverified") && r.detail) detail += ` · ${r.detail}`;
  if (r.ts && r.state !== "running") detail += ` · ${agoLabel(r.ts)}`;
  return makeRow({
    dot,
    name: r.name,
    detail,
    ms: r.state === "ok" ? r.ms : null,
    id: r.state === "skip" ? null : r.id,
    revision: r.revision,
    checking: r.state === "running",
    busy: busy || r.state === "running"
  });
}

function renderActions(state, busy) {
  const batch = state.running ? state.batch : null;
  activeBatchId = batch?.id ?? null;
  $("actions").className = batch ? "batch" : "";
  retryTargets = state.results
    .filter(r => r.state === "bad" && r.id !== "error" && r.hasMail)
    .map(({ id, revision }) => ({ id, revision }));

  $("run").disabled = busy;
  $("run").hidden = Boolean(batch);
  $("run").textContent = state.running ? s("running") : s("run");
  $("retry").hidden = Boolean(batch) || !retryTargets.length;
  $("retry").disabled = busy || !retryTargets.length;
  $("retry").textContent = s("retry", { n: retryTargets.length });
  $("stop").hidden = !batch;
  $("stop").disabled = !batch || batch.stopRequested;
  $("stop").textContent = s(batch?.stopRequested ? "stopping" : "stop");
  $("progressBox").hidden = !batch;
  $("progress").hidden = !batch?.total;
  let note = "";
  if (batch) {
    const label = batch.total ? s("progress", batch) : s("reading");
    if ($("progressLabel").textContent !== label) $("progressLabel").textContent = label;
    if (batch.total) {
      $("progress").max = batch.total;
      $("progress").value = batch.done;
    }
    note = s(batch.stopRequested ? "stopPending" : "stopHint");
  } else if (state.batch?.stopRequested) {
    note = state.batch.total ? s("stopped", state.batch) : s("stoppedEarly");
  }
  if ($("batchNote").textContent !== note) $("batchNote").textContent = note;
}

function render(state, busy = Boolean(state.running || state.runningOne)) {
  const list = $("list");
  const focused = document.activeElement;
  list.replaceChildren();

  const byId = new Map(state.results.map(r => [r.id, r]));

  if (accountList && accountList.length) {
    const seen = new Set();
    for (const a of accountList) {
      seen.add(a.id);
      const r = byId.get(a.id);
      if (a.id === "error") {
        list.appendChild(renderListError(a));
      } else if (r) {
        list.appendChild(renderResultRow(r, busy));
      } else {
        const checking = state.runningOne === a.id;
        list.appendChild(makeRow({
          checking,
          dot: Object.assign(document.createElement("span"), { className: checking ? "dot running" : "dot" }),
          name: a.name,
          detail: checking ? s("running") : a.hasMail ? s("unchecked") : s(a.skipKey || "skipped"),
          ms: null,
          id: a.hasMail ? a.id : null,
          revision: a.revision,
          busy
        }));
      }
    }
    for (const r of state.results) {
      if (!seen.has(r.id)) list.appendChild(renderResultRow(r, busy));
    }
  } else if (state.results.length) {
    for (const r of state.results) {
      list.appendChild(renderResultRow(r, busy));
    }
  } else {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = s(busy ? "running" : "never");
    list.appendChild(empty);
  }

  // Count only completed results. List errors are not failed mailboxes.
  const counts = { ok: 0, bad: 0, skip: 0 };
  let latest = 0;
  for (const result of state.results) {
    if (result.id === "error" || !Object.hasOwn(counts, result.state)) continue;
    counts[result.state]++;
    latest = Math.max(latest, result.ts || 0);
  }
  for (const [id, count] of [["connected", counts.ok], ["failed", counts.bad], ["skipped", counts.skip]]) {
    // Avoid announcing unchanged totals on every poll.
    if ($(id).textContent !== String(count)) $(id).textContent = String(count);
  }
  const activity = !state.running && !state.runningOne ? "reading"
    : state.batch?.mode === "failed" ? "retrying" : "running";
  $("last").textContent = busy ? s(activity) : latest ? s("lastRun", { ago: agoLabel(latest) }) : s("noChecks");
  renderActions(state, busy);
  // A just-disabled button can retain focus until the next paint. Only
  // restore it on ordinary polls, never over an explicit return target.
  if (!busy && focusOnReady === null && document.hasFocus()) {
    if (focused?.dataset?.account) focusAccount(focused.dataset, true);
    else if (focused === $("retry") && $("retry").hidden) $("run").focus();
  }
}

function focusAccount(target, keepScroll = false) {
  if (target.retry && !$("retry").hidden) {
    $("retry").focus();
    return;
  }
  const button = [...$("list").querySelectorAll("button.one")].find(b =>
    b.dataset.account === target.account && b.dataset.revision === target.revision);
  // Preserve the reading position during an ordinary poll, but reveal the
  // target after a check or when a removed account forces a fallback.
  (button || $("run")).focus({ preventScroll: keepScroll && Boolean(button) });
}

// Disabling a focused button can move focus to the document body.
let focusOnReady = null;
function rememberFocus() {
  const active = document.activeElement;
  if (active?.disabled) return;
  if (active === $("retry")) focusOnReady = { retry: true };
  if (active === $("stop")) {
    // A transient failure may disable Stop. Keep the original button as
    // the return target when this batch eventually finishes.
    focusOnReady ??= {};
    focusOnReady.stopId = activeBatchId;
  }
  if (active === $("run") || active?.dataset?.account) focusOnReady = { ...active.dataset };
}

let pollTimer = null;
let generation = 0;
let pending = false;
let requestError = "";

function setNotice(message) {
  if ($("notice").textContent !== message) $("notice").textContent = message;
}

function scheduleRefresh(delayMs) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(refresh, delayMs);
}

function showStatus(state, busy) {
  const stopFailed = state.running && state.batch?.id === stopErrorId && !state.batch.stopRequested;
  const results = currentResults(state);
  const listFailed = accountList?.[0]?.id === "error" || results.some(row => row.id === "error");
  const retained = listFailed && !busy && results.some(row => row.id !== "error");
  setNotice(stopFailed ? s("stopFailed") : requestError || (retained ? s("keptResults") : ""));
  if (busy) rememberFocus();
  render({ ...state, results }, busy || pending);
  if (focusOnReady?.stopId != null && !$("stop").disabled) {
    if (focusOnReady.stopId === activeBatchId && document.hasFocus() && document.activeElement === document.body) {
      $("stop").focus();
    }
    delete focusOnReady.stopId;
  }
}

function loadRoster() {
  const read = () => send({ type: "doctor.accounts", includeStatus: true });
  if (accountList) return read();
  // Progress polls and Stop can overlap the very first panel lookup.
  openingRoster ??= read().finally(() => { openingRoster = null; });
  return openingRoster;
}

async function refresh() {
  const ticket = ++generation;
  let state;
  try {
    state = await send({ type: "doctor.status", rosterVersion });
    if (!Array.isArray(state?.results)) throw new Error();
  } catch {
    if (ticket !== generation) return;
    // Preserve the last known results until the background answers again.
    setNotice(s("unavailable"));
    rememberFocus();
    $("run").disabled = true;
    $("retry").disabled = true;
    $("stop").disabled = true;
    for (const btn of $("list").querySelectorAll("button.one")) btn.disabled = true;
    scheduleRefresh(2000);
    return;
  }
  if (ticket !== generation) return;
  let busy = Boolean(state.running || state.runningOne);
  const listError = state.results.find(row => row.id === "error");
  if (accountList && Array.isArray(state.accounts)) {
    accountList = state.accounts;
    rosterVersion = state.rosterVersion;
    // A fresh list satisfies an idle retry. A queue that dropped a changed
    // account only knows the old selection is invalid, so finish the lookup.
    if (state.rosterIncomplete) refreshRoster ??= "afterCheck";
    else if (refreshRoster === "retry" && !listError) refreshRoster = null;
  }
  // Keep progress and Stop live while the opening roster is in flight.
  if (!accountList && state.running && state.batch) {
    showStatus(state, true);
    scheduleRefresh(350);
  }
  // Do not wait for the same list again immediately after failure or stop.
  const stoppedReading = state.batch?.stopRequested && state.batch.total === null;
  const deferRead = (!refreshRoster && listError) || (refreshRoster === "afterCheck" && (listError || stoppedReading));
  if (accountList && !busy && deferRead) {
    if (listError && accountList[0]?.id === "error") accountList = [listError];
    refreshRoster = "retry";
  } else if (!accountList || (!busy && refreshRoster)) {
    // A completed batch should not look stoppable while the final roster
    // is loading. Show its results but keep the check buttons locked.
    if (!busy && activeBatchId !== null) showStatus(state, true);
    let snapshot;
    try { snapshot = await loadRoster(); } catch { /* retry while idle */ }
    if (ticket !== generation) return;
    if (Array.isArray(snapshot?.results)) {
      state = snapshot;
      busy = Boolean(state.running || state.runningOne);
    }
    const accounts = snapshot?.accounts ?? snapshot;
    accountList = Array.isArray(accounts) ? accounts : [{ id: "error", name: s("unavailable") }];
    rosterVersion = snapshot?.rosterVersion;
    refreshRoster = accountList[0]?.id === "error" ? "retry" : null;
  }
  if (busy) refreshRoster = "afterCheck";
  // The selection can change after dispatch, while the probe is running.
  // Do not claim it never started or hand its keyboard focus to a replacement.
  if (!busy && !pending && !requestError && focusOnReady?.account && accountList[0]?.id !== "error" &&
      !accountList.some(a => a.id === focusOnReady.account && String(a.revision ?? "") === focusOnReady.revision)) {
    requestError = s("selectionChanged");
  }
  showStatus(state, busy);
  if (focusOnReady !== null && !$("run").disabled) {
    // Thunderbird may keep a hidden button focused until the next paint.
    // Restore immediately, but never steal focus from another active control.
    const active = document.activeElement;
    if (document.hasFocus() && (active === document.body || active?.hidden || active?.disabled)) {
      focusAccount(focusOnReady);
    }
    focusOnReady = null;
  }
  scheduleRefresh(state.running ? 350 : busy || pending ? 800 : 10000);
}

async function requestStop() {
  if (activeBatchId === null || $("stop").disabled) return;
  const batchId = activeBatchId;
  const ticket = ++generation;
  stopErrorId = null;
  rememberFocus();
  focusOnReady ??= {};
  $("stop").disabled = true;
  $("stop").textContent = s("stopping");
  setNotice("");
  // A lost acknowledgement must not stop status polling.
  scheduleRefresh(800);
  try {
    const reply = await send({ type: "doctor.stop", batchId });
    if (!Array.isArray(reply?.results)) throw new Error();
  } catch {
    if (ticket === generation) stopErrorId = batchId;
  }
  if (ticket === generation) await refresh();
}

async function requestCheck(id, revision, targets) {
  if (pending || $("run").disabled) return;
  pending = true;
  generation++;
  requestError = "";
  setNotice("");
  focusOnReady = targets ? { retry: true } : { account: id, revision: String(revision ?? "") };
  $("run").disabled = true;
  $("retry").disabled = true;
  if (targets) $("retry").textContent = s("retrying");
  else if (!id) $("run").textContent = s("running");
  for (const btn of $("list").querySelectorAll("button.one")) {
    btn.disabled = true;
    if (id === btn.dataset.account) btn.textContent = s("running");
  }
  scheduleRefresh(150);
  let reply;
  try {
    const message = targets ? { type: "doctor.retryFailed", targets }
      : id ? { type: "doctor.runOne", accountId: id, revision } : { type: "doctor.run" };
    reply = await send(message);
    if (!Array.isArray(reply?.results)) requestError = s("submissionFailed");
    else if (targets && (reply.noFailures || reply.batch?.total === 0)) requestError = s("noFailures");
    else if (reply.targetChanged) {
      requestError = s("targetChanged");
      setNotice(requestError);
      // The old ID may now point at a different account.
      focusOnReady = {};
    }
  } catch {
    requestError = s("submissionFailed");
  } finally {
    pending = false;
    refreshRoster = reply?.targetChanged ? "selection" : "afterCheck";
    clearTimeout(pollTimer);
    await refresh();
  }
}

$("run").addEventListener("click", () => requestCheck());
$("retry").addEventListener("click", () => {
  if (!$("retry").disabled) return requestCheck(null, null, retryTargets);
});
$("stop").addEventListener("click", requestStop);

refresh();
