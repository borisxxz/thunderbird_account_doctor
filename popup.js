"use strict";

const STRINGS = {
  "en": {
    title: "Account Doctor",
    run: "Check all accounts",
    running: "Checking…",
    hint: "Each check runs a real inbox sync (same as clicking Get Messages) — strictly read-only: nothing is created, written, or deleted. Results are kept; nothing re-runs until you ask.",
    ok: "Connected",
    bad: "Failed",
    done: "{ok} connected, {bad} failed.",
    lastRun: "Last check: {ago}",
    justNow: "just now",
    minutesAgo: "{n} min ago",
    never: "No results yet — click the button above to run a check.",
    unchecked: "Not checked yet",
    checkOne: "Check",
  },
  "zh-CN": {
    title: "账户体检",
    run: "检测全部账户",
    running: "检测中…",
    hint: "检测方式：对该账户执行一次真实的收件箱同步（等同于点一次“获取消息”）——纯只读，不创建、不写入、不删除任何东西。检测结果会保留，不会自动重新检测。",
    ok: "连接正常",
    bad: "连接失败",
    done: "{ok} 个正常，{bad} 个失败。",
    lastRun: "上次检测：{ago}",
    justNow: "刚刚",
    minutesAgo: "{n} 分钟前",
    never: "还没有检测结果——点击上方按钮开始检测。",
    unchecked: "未检测",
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
      try { await send({ type: "doctor.runOne", accountId: id }); } catch { /* ignore */ }
      refresh();
    });
    row.appendChild(btn);
  }
  return row;
}

function render(state) {
  const list = $("list");
  list.replaceChildren();

  const busy = state.running || state.runningOne;
  if (!state.results.length) {
    if (accountList && accountList.length) {
      for (const a of accountList) {
        list.appendChild(makeRow({
          dot: null,
          name: a.name,
          detail: a.hasMail ? s("unchecked") : s("skipped"),
          ms: null,
          id: a.hasMail ? a.id : null,
          busy
        }));
      }
    } else {
      const empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = s("never");
      list.appendChild(empty);
    }
    return;
  }

  for (const r of state.results) {
    const dot = document.createElement("span");
    dot.className = "dot" + (r.state === "ok" ? " ok" : r.state === "bad" ? " bad" : "");
    const label = r.state === "ok" ? s("ok") : r.state === "bad" ? s("bad") : r.state === "running" ? s("running") : r.detail;
    let detail = r.state === "skip" ? r.detail : `${label}${r.detail && r.state === "bad" ? " · " + r.detail : ""}`;
    if (r.ts && r.state !== "running") detail += ` · ${agoLabel(r.ts)}`;
    list.appendChild(makeRow({
      dot,
      name: r.name,
      detail,
      ms: r.state === "ok" ? r.ms : null,
      id: r.id,
      busy: busy || r.state === "running"
    }));
  }

  if (!busy) {
    const ok = state.results.filter(r => r.state === "ok").length;
    const bad = state.results.filter(r => r.state === "bad").length;
    if (ok + bad > 0) {
      const foot = document.createElement("p");
      foot.className = "hint";
      foot.textContent = s("done", { ok, bad });
      list.appendChild(foot);
    }
  }
}

let pollTimer = null;

async function refresh() {
  let state = { running: false, runningOne: null, startedAt: 0, results: [] };
  try {
    state = await send({ type: "doctor.status" }) || state;
  } catch { /* background not ready */ }
  if (!accountList) {
    try { accountList = await send({ type: "doctor.accounts" }); } catch { accountList = null; }
  }

  render(state);
  const busy = state.running || state.runningOne;
  $("run").disabled = busy;
  $("run").textContent = state.running ? s("running") : s("run");

  clearTimeout(pollTimer);
  pollTimer = setTimeout(refresh, busy ? 800 : 10000);
}

$("run").addEventListener("click", async () => {
  $("run").disabled = true;
  try { await send({ type: "doctor.run" }); } catch { /* ignore */ }
  refresh();
});

refresh();
