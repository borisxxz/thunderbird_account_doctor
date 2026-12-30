"use strict";

const STRINGS = {
  "en": {
    title: "Account Doctor",
    run: "Check all accounts",
    running: "Checking…",
    hint: "IMAP syncs the inbox using your mail settings. POP3 checks login only. The add-on does not delete folders or send test mail. Checks run only on request.",
    ok: "Connected",
    bad: "Failed",
    listFailed: "Could not list accounts",
    skipLabel: "Skipped",
    noChecks: "No checks yet",
    unavailable: "Check status unavailable. Reopen this panel or try again.",
    submissionFailed: "Could not confirm the check. Verify the result before retrying.",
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
    hint: "IMAP 按现有设置同步收件箱，POP3 只验证登录。插件不删除文件夹，也不发送测试邮件。仅在你点击时检测。",
    ok: "连接正常",
    bad: "连接失败",
    listFailed: "读取账户列表失败",
    skipLabel: "已跳过",
    noChecks: "尚未检测",
    unavailable: "暂时无法读取检测状态，请重新打开面板或稍后重试。",
    submissionFailed: "未能确认检测是否完成，请核对结果后再试。",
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
let refreshRoster = false;

function currentResults(state) {
  // A full run builds a new list from scratch. A failed lookup cannot prove
  // deletion, so leave actual probe results visible alongside its warning.
  if (state.running || accountList[0]?.id === "error") return state.results;
  const roster = new Map(accountList.map(a => [a.id, a]));
  return state.results.filter(row => {
    if (row.id === "error") return true;
    const account = roster.get(row.id);
    return account && account.name === row.name && account.hasMail === (row.state !== "skip");
  });
}

function makeRow({ dot, name, detail, ms, id, busy, checking }) {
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
    btn.dataset.account = id;
    btn.setAttribute("aria-label", s("checkName", { name }));
    btn.disabled = Boolean(busy);
    btn.addEventListener("click", () => requestCheck(id));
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
  if (r.state === "bad" && r.detail) detail += ` · ${r.detail}`;
  if (r.ts && r.state !== "running") detail += ` · ${agoLabel(r.ts)}`;
  return makeRow({
    dot,
    name: r.name,
    detail,
    ms: r.state === "ok" ? r.ms : null,
    id: r.state === "skip" ? null : r.id,
    checking: r.state === "running",
    busy: busy || r.state === "running"
  });
}

function render(state) {
  const list = $("list");
  const focusedId = document.activeElement?.dataset?.account;
  list.replaceChildren();

  const busy = Boolean(state.running || state.runningOne);
  const byId = new Map(state.results.map(r => [r.id, r]));

  if (accountList && accountList.length) {
    const seen = new Set();
    for (const a of accountList) {
      seen.add(a.id);
      const r = byId.get(a.id);
      if (r) {
        list.appendChild(renderResultRow(r, busy));
      } else if (a.id === "error") {
        list.appendChild(renderListError(a));
      } else {
        const checking = state.runningOne === a.id;
        list.appendChild(makeRow({
          checking,
          dot: Object.assign(document.createElement("span"), { className: checking ? "dot running" : "dot" }),
          name: a.name,
          detail: checking ? s("running") : a.hasMail ? s("unchecked") : s(a.skipKey || "skipped"),
          ms: null,
          id: a.hasMail ? a.id : null,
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
  $("last").textContent = busy ? s("running") : latest ? s("lastRun", { ago: agoLabel(latest) }) : s("noChecks");
  if (focusedId) focusAccount(focusedId);
}

function focusAccount(id) {
  const button = [...$("list").querySelectorAll("button.one")].find(b => b.dataset.account === id);
  (button || $("run")).focus({ preventScroll: true });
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

async function refresh() {
  const ticket = ++generation;
  let state;
  try {
    state = await send({ type: "doctor.status" });
    if (!Array.isArray(state?.results)) throw new Error();
  } catch {
    if (ticket !== generation) return;
    // Preserve the last known results until the background answers again.
    setNotice(s("unavailable"));
    $("run").disabled = true;
    for (const btn of $("list").querySelectorAll("button.one")) btn.disabled = true;
    scheduleRefresh(2000);
    return;
  }
  if (ticket !== generation) return;
  const busy = Boolean(state.running || state.runningOne);
  if (busy) refreshRoster = true;
  // A failed check already waited for account discovery. Show its error
  // immediately instead of blocking the panel on a second 10s timeout.
  const listFailed = state.results.some(row => row.id === "error");
  if (!accountList || (!busy && ((!listFailed && refreshRoster) || accountList[0]?.id === "error"))) {
    let accounts;
    try { accounts = await send({ type: "doctor.accounts" }); } catch { /* retry while idle */ }
    if (ticket !== generation) return;
    refreshRoster = busy;
    accountList = Array.isArray(accounts) ? accounts : [{ id: "error", name: s("unavailable") }];
  }
  setNotice(requestError);
  $("run").disabled = busy || pending;
  $("run").textContent = state.running ? s("running") : s("run");
  render({ ...state, results: currentResults(state), running: busy || pending });
  scheduleRefresh(busy || pending ? 800 : 10000);
}

async function requestCheck(id) {
  if (pending || $("run").disabled) return;
  pending = true;
  generation++;
  requestError = "";
  setNotice("");
  $("run").disabled = true;
  if (!id) $("run").textContent = s("running");
  for (const btn of $("list").querySelectorAll("button.one")) {
    btn.disabled = true;
    if (id === btn.dataset.account) btn.textContent = s("running");
  }
  scheduleRefresh(150);
  try {
    const reply = await send(id ? { type: "doctor.runOne", accountId: id } : { type: "doctor.run" });
    if (!Array.isArray(reply?.results)) requestError = s("submissionFailed");
  } catch {
    requestError = s("submissionFailed");
  } finally {
    pending = false;
    refreshRoster = true;
    clearTimeout(pollTimer);
    await refresh();
    if (document.hasFocus() && document.activeElement === document.body && !$("run").disabled) {
      if (id) focusAccount(id); else $("run").focus({ preventScroll: true });
    }
  }
}

$("run").addEventListener("click", () => requestCheck());

refresh();
