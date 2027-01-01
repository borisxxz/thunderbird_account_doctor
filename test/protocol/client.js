// Marionette chrome script for the isolated profile only.
const options = arguments[0], done = arguments[arguments.length - 1];
const { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
const main = Services.wm.getMostRecentWindow("mail:3pane");
const accounts = MailServices.accounts;
const wait = ms => new Promise(resolve => main.setTimeout(resolve, ms));
const check = condition => { if (!condition) throw new Error("fixture"); };
const id = "account-doctor@borisxxz.github.io";

async function setup() {
  check(!accounts.accounts.length);
  accounts.createLocalMailAccount();
  // A new profile's setup dialog otherwise keeps focus outside the panel.
  main.document.querySelector("account-hub-container")?.modal?.close();
  for (const type of ["imap", "pop3"]) {
    const name = type === "imap" ? "qa-imap" : "qa-pop";
    const server = accounts.createIncomingServer(name, "127.0.0.1", type);
    server.port = type === "imap" ? 11143 : 11110;
    server.socketType = Ci.nsMsgSocketType.plain;
    server.authMethod = Ci.nsMsgAuthMethod.passwordCleartext;
    server.password = options.password;
    server.doBiff = false;
    server.loginAtStartUp = false;
    if (type === "imap") {
      const imap = server.QueryInterface(Ci.nsIImapIncomingServer);
      imap.useIdle = false;
      imap.usingSubscription = false;
    }
    const account = accounts.createAccount();
    const identity = accounts.createIdentity();
    identity.email = name + "@example.invalid";
    identity.fullName = "Protocol fixture";
    account.addIdentity(identity);
    account.incomingServer = server;
    if (type === "imap") server.performExpand(null);
    else server.rootFolder.createSubfolder(".doctor-probe-keep", null);
  }
  // Settle the historical folder before the baseline. Newer Thunderbird
  // builds can populate its count asynchronously, even without the add-on.
  const history = type => [...accounts.accounts].find(a => a.incomingServer.type === type)
    .incomingServer.rootFolder.getChildNamed(".doctor-probe-keep");
  for (let n = 0; n < 100; n++) {
    if (folders().filter(a => ".doctor-probe-keep" in a.counts).length === 2) break;
    await wait(100);
  }
  history("pop3").QueryInterface(Ci.nsIMsgLocalMailFolder).addMessage([
    "X-Mozilla-Status: 0000", "X-Mozilla-Status2: 00000000", "X-Mozilla-Keys: " + " ".repeat(80),
    "Message-ID: <legacy@example.invalid>", "From: sample@example.invalid", "Subject: Keep",
    "Date: Wed, 1 Jan 2025 00:00:00 +0000", "", "Local fixture", ""
  ].join("\r\n"));
  history("imap").QueryInterface(Ci.nsIMsgImapMailFolder).updateFolderWithListener(null, null);
  for (let n = 0; n < 100; n++) {
    if (["imap", "pop3"].every(type => history(type).getTotalMessages(false) === 1)) return;
    await wait(100);
  }
  throw new Error("missing fixture message");
}

function folders() {
  return [...accounts.accounts].map(account => {
    const server = account.incomingServer;
    const children = [...server.rootFolder.subFolders];
    const inbox = children.find(f => f.flags & Ci.nsMsgFolderFlags.Inbox);
    return { key: account.key, type: server.type, inbox: inbox?.name,
      counts: Object.fromEntries(children.map(f => [f.name, f.getTotalMessages(false)])) };
  });
}

// Only a test target and a flag cross into the extension page. The fixture
// password stays in the parent process.
async function exercise(target, changed) {
  const win = content.wrappedJSObject;
  const api = win.messenger || win.browser;
  const doc = win.document;
  const get = name => doc.getElementById(name);
  const pause = ms => new Promise(resolve => content.setTimeout(resolve, ms));
  const ready = async () => {
    for (let n = 0; n < 540; n++) {
      if (get("run")?.disabled === false && get("list").children.length === 3) return;
      await pause(50);
    }
    throw new Error("panel unavailable");
  };
  await ready();
  if (target === "queue") {
    // Keep this panel open. Reopening it would independently refresh the
    // roster and hide a missing check between two queued connections.
    const pop = [...doc.querySelectorAll("button.one")].find(button =>
      button.getAttribute("aria-label") === "Check changed@example.invalid");
    if (!pop) throw new Error("missing queued POP3 account");
    get("run").click();
    for (let i = 0; i < 100; i++) {
      const state = await api.runtime.sendMessage(Cu.cloneInto({ type: "doctor.status" }, content));
      const imap = state.results.find(row => row.type === "imap");
      if (state.running && imap && !state.results.some(row => row.type === "pop3")) {
        return { queued: pop.dataset.account };
      }
      await pause(10);
    }
    throw new Error("missed the queued account");
  }
  if (target === "layout") {
    // Exercise the real renderer with the maximum detail length. The next
    // opening must still show the original, unmodified background results.
    const state = await api.runtime.sendMessage(Cu.cloneInto({ type: "doctor.status" }, content));
    const { id, name } = state.results.find(row => row.type === "imap");
    const detail = "X".repeat(140);
    win.render(Cu.cloneInto({ results: [{ id, name, state: "bad", detail, ts: Date.now() }] }, content));
    await pause(250);
    const line = doc.querySelector(".dot.bad + .main .detail");
    const root = doc.documentElement;
    return { width: root.clientWidth, fits: line.textContent.includes(detail) &&
      line.clientWidth > 0 && line.scrollWidth <= line.clientWidth && root.scrollWidth <= root.clientWidth };
  }
  if (target === "observe") {
    // Load a separate copy of the popup against the same background. The
    // original stays open and misses the entire offline check.
    const find = (page, email) => page?.querySelector('button[aria-label="Check ' + email + '"]');
    const stale = find(doc, "queued@example.invalid");
    if (!stale) throw new Error("missing original account");
    const peer = doc.createElement("iframe");
    peer.hidden = true;
    peer.src = doc.documentURI;
    doc.body.appendChild(peer);
    try {
      const updated = () => find(peer.contentDocument, "peer@example.invalid");
      for (let i = 0; i < 150 && !updated(); i++) await pause(20);
      const button = updated();
      if (!button || button.disabled) throw new Error("second popup unavailable");
      button.click();
      for (let i = 0; i < 150 && updated()?.disabled !== false; i++) await pause(20);
      if (peer.contentDocument.getElementById("failed")?.textContent !== "1") {
        throw new Error("missing failure in second popup");
      }
    } finally {
      peer.remove();
    }
    stale.focus();
    await win.refresh();
    if (find(doc, "queued@example.invalid") || !find(doc, "peer@example.invalid") ||
        get("retry").hidden || get("retry").textContent !== "Retry failed (1)" ||
        doc.activeElement !== get("run")) throw new Error("stale panel after status refresh");
  } else if (target) {
    const retry = target === "retry" || target === "stopRetry";
    const all = target === "all" || target === "stopAll";
    const find = () => retry ? get("retry") : all ? get("run") : doc.querySelector('button[data-account="' + target + '"]');
    const button = find();
    if (!button || button.disabled || button.hidden) throw new Error("button unavailable");
    if (retry && button.textContent !== (target === "retry" ? "Retry failed (1)" : "Retry failed (2)")) {
      throw new Error("wrong retry selection");
    }
    if (changed && button.getAttribute("aria-label") !== "Check qa-pop@example.invalid") {
      throw new Error("expected original POP3 button");
    }
    button.focus();
    button.click();
    if (!get("run").disabled) throw new Error("missing check lock");
    if (target === "stopAll" || target === "stopRetry") {
      // Stop before the second connection. The first IMAP operation may
      // already have finished, but the inter-account pause is still active.
      const total = retry ? 2 : 3;
      for (let i = 0; i < 100 && get("progress").hidden; i++) await pause(10);
      const progress = get("progress");
      const stop = get("stop");
      if (stop.disabled || stop.hidden || !stop.getBoundingClientRect().width ||
          progress.hidden || progress.max !== total || progress.value >= total ||
          !get("progressLabel").textContent.includes(progress.value + " / " + total)) {
        throw new Error("missing batch controls");
      }
      stop.focus();
      stop.click();
      if (!stop.disabled) throw new Error("duplicate stop available");
    }
    await ready();
    const focused = doc.activeElement;
    const expected = all || changed || target === "retry" ? get("run") : find();
    if (!doc.hasFocus() || focused !== expected) {
      throw new Error("focus lost after check");
    }
    if (changed && (!get("notice").textContent.includes("choose again") ||
        find()?.getAttribute("aria-label") !== "Check changed@example.invalid")) {
      throw new Error("expected warning and refreshed account");
    }
    if (!changed && get("notice").textContent) throw new Error("unexpected check warning");
  }
  const state = await api.runtime.sendMessage(Cu.cloneInto({ type: "doctor.status" }, content));
  if (state.batch?.stopRequested) {
    const fraction = state.batch.done + " / " + state.batch.total;
    if (!get("batchNote").textContent.includes(fraction) || !get("stop").hidden || !get("progressBox").hidden) {
      throw new Error("stopped progress lost");
    }
  }
  const results = {};
  for (const row of state.results) {
    if (row.state === "bad" && !get("list").textContent.includes(row.detail)) throw new Error("error hidden");
    results[row.id] = { state: row.state, ts: row.ts, ms: row.ms,
      error: row.state === "bad" ? row.detail : "" };
  }
  return { results, counts: ["connected", "failed", "skipped"].map(k => get(k).textContent),
    stoppedAt: state.batch?.stopRequested ? [state.batch.done, state.batch.total] : null };
}

async function panel() {
  const doc = main.document;
  const url = ExtensionParent.GlobalManager.getExtension(id).baseURI.resolve("popup.html");
  const button = doc.querySelector('#unifiedToolbarContent [extension="' + id + '"]');
  check(button?.getBoundingClientRect().width > 0 && !button.disabled);
  main.focus();
  button.click();
  let browser;
  for (let i = 0; i < 100; i++) {
    browser = [...doc.querySelectorAll("panel browser")].find(b =>
      b.currentURI?.spec === url && b.closest("panel").state === "open");
    if (browser) break;
    await wait(80);
  }
  check(browser && browser.currentURI.scheme === "moz-extension");
  const popup = browser.closest("panel");
  function inspect(target, changed = false) {
    const manager = browser.messageManager;
    const label = "doctor-protocol";
    const frame = "Promise.resolve((" + exercise.toString() + ")(" + JSON.stringify(target) + "," + changed + "))" +
      ".then(r => sendAsyncMessage('doctor-protocol', r), () => sendAsyncMessage('doctor-protocol', {failed:true}))";
    return new Promise(resolve => {
      const receive = reply => {
        main.clearTimeout(timer);
        manager.removeMessageListener(label, receive);
        resolve(reply.data);
      };
      const timer = main.setTimeout(() => {
        manager.removeMessageListener(label, receive);
        resolve({ failed: true });
      }, 29000);
      manager.addMessageListener(label, receive);
      manager.loadFrameScript("data:application/javascript;charset=UTF-8," + encodeURIComponent(frame), false);
    });
  }
  try {
    if (options.target === "queue") {
      const { queued } = await inspect("queue");
      const account = accounts.getAccount(queued);
      check(account.incomingServer.type === "pop3" && account.defaultIdentity.email === "changed@example.invalid");
      account.defaultIdentity.email = "queued@example.invalid";
      return await inspect(null);
    }
    if (options.target === "observe") {
      const before = await inspect(null);
      const pop = [...accounts.accounts].find(a => a.incomingServer.type === "pop3");
      check(Services.io.offline && before.results?.[pop.key]?.state === "ok" &&
        pop.defaultIdentity.email === "queued@example.invalid");
      pop.defaultIdentity.email = "peer@example.invalid";
    }
    if (options.changeEmail) {
      // Leave the popup open while the parent changes the synthetic identity.
      const before = await inspect(null);
      const account = accounts.getAccount(options.target);
      check(before.results?.[options.target] && account.incomingServer.type === "pop3" &&
        account.defaultIdentity.email === "qa-pop@example.invalid");
      account.defaultIdentity.email = "changed@example.invalid";
    }
    return await inspect(options.target, Boolean(options.changeEmail));
  } finally {
    popup.hidePopup();
    for (let i = 0; i < 60 && popup.state !== "closed"; i++) await wait(50);
    check(popup.state === "closed");
  }
}

async function run() {
  check(Services.dirsvc.get("ProfD", Ci.nsIFile).path === "/tmp/qa/profile");
  check(main);
  if (options.action === "guard") {
    check(!Services.io.offline && !accounts.accounts.length &&
      !Services.prefs.prefHasUserValue("xpinstall.signatures.required"));
    return { build: Services.appinfo.appBuildID, version: Services.appinfo.version };
  }
  if (options.action === "offline") {
    Services.io.manageOfflineStatus = false;
    Services.io.offline = options.value;
    await wait(500);
    check(Services.io.offline === options.value);
    return { offline: Services.io.offline };
  }
  if (options.action === "setup") await setup();
  if (options.action === "panel") {
    const page = await panel();
    return { ...page, offline: Services.io.offline };
  }
  if (options.action === "disconnect") {
    for (const account of accounts.accounts) {
      const server = account.incomingServer;
      if (server.type === "imap") server.closeCachedConnections();
    }
    await wait(300);
  }
  return { folders: folders() };
}

run().then(done, () => done({ failed: true }));
