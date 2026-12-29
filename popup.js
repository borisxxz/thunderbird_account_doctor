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
    done: "{ok} connected, {bad} failed.",
    lastRun: "Last check: {ago}",
    justNow: "just now",
    minutesAgo: "{n} min ago",
    never: "No results yet — click the button above to run a check.",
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
    done: "{ok} 个正常，{bad} 个失败。",
    lastRun: "上次检测：{ago}",
    justNow: "刚刚",
    minutesAgo: "{n} 分钟前",
    never: "还没有检测结果——点击上方按钮开始检测。",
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
  if (params) for (const [k, v] of Object.entries(params)) text = text.replaceAll(`{${k}}`, String(v));
  return text;
};

const $ = (id) => document.getElementById(id);
const send = (msg) => messenger.runtime.sendMessage(msg);

document.documentElement.lang = lang === "zh-CN" ? "zh-CN" : "en";
$("title").textContent = s("title");
$("run").textContent = s("run");
$("hint").textContent = s("hint");

function agoLabel(ts) {
  if (!ts) return s("never");
  const min = Math.floor((Date.now() - ts) / 60000);
  if (min < 1) return s("justNow");
  return s("minutesAgo", { n: min });
}

let accountList = null; // cached accounts for the empty state

function makeRow({ dot, name, detail, ms, id, busy }) {
  const row = document.createElement("div");
  row.className = "row";
  if (dot) row.appendChild(dot);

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
    msEl.textContent = ms + "ms";
    row.appendChild(msEl);
  }
  if (id && id !== "error") {
    const btn = document.createElement("button");
    btn.className = "one";
    btn.type = "button";
    btn.textContent = busy ? s("running") : s("checkOne");
    btn.disabled = Boolean(busy);
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      btn.textContent = s("running");
      $("run").disabled = true;
      scheduleRefresh(150);
      try { await send({ type: "doctor.runOne", accountId: id }); } catch { /* ignore */ }
      refresh();
    });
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
  dot.className = "dot" + (r.state === "ok" ? " ok" : r.state === "bad" ? " bad" : "");
  const label = r.state === "ok" ? s("ok") : r.state === "bad" ? s("bad") : r.state === "running" ? s("running") : r.detail;
  let detail = r.state === "skip" ? r.detail : `${label}${r.detail && r.state === "bad" ? " · " + r.detail : ""}`;
  if (r.ts && r.state !== "running") detail += ` · ${agoLabel(r.ts)}`;
  return makeRow({
    dot,
    name: r.name,
    detail,
    ms: r.state === "ok" ? r.ms : null,
    id: r.state === "skip" ? null : r.id,
    busy: busy || r.state === "running"
  });
}

function render(state) {
  const list = $("list");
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
        list.appendChild(makeRow({
          dot: null,
          name: a.name,
          detail: a.hasMail ? s("unchecked") : s(a.skipKey || "skipped"),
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
    empty.className = "hint";
    empty.textContent = s("never");
    list.appendChild(empty);
    return;
  }

  if (!busy && state.results.length) {
    const ok = state.results.filter(r => r.state === "ok").length;
    const bad = state.results.filter(r => r.id !== "error" && r.state === "bad").length;
    if (ok + bad > 0) {
      const foot = document.createElement("p");
      foot.className = "hint";
      foot.textContent = s("done", { ok, bad });
      list.appendChild(foot);
    }
  }
}

let pollTimer = null;

function scheduleRefresh(delayMs) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(refresh, delayMs);
}

async function refresh() {
  let state = { running: false, runningOne: null, startedAt: 0, results: [] };
  try {
    state = await send({ type: "doctor.status" }) || state;
  } catch { /* background not ready */ }
  if (!accountList || (!state.running && !state.runningOne && accountList[0]?.id === "error")) {
    try { accountList = await send({ type: "doctor.accounts" }); } catch { accountList = null; }
  }

  render(state);
  const busy = Boolean(state.running || state.runningOne);
  $("run").disabled = busy;
  $("run").textContent = state.running ? s("running") : s("run");

  scheduleRefresh(busy ? 800 : 10000);
}

$("run").addEventListener("click", async () => {
  $("run").disabled = true;
  $("run").textContent = s("running");
  scheduleRefresh(150);
  try { await send({ type: "doctor.run" }); } catch { /* ignore */ }
  refresh();
});

refresh();
