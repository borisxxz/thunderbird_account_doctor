// Passive observers only. The application timer must initiate the check.
const opts = arguments[0], done = arguments[arguments.length - 1];
const { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
const main = Services.wm.getMostRecentWindow("mail:3pane");
const prefs = Services.prefs;
const key = "app.update.lastUpdateTime.addon-background-update-timer";
const lastCheck = () => prefs.getIntPref(key, 0);
const pause = ms => new Promise(resolve => main.setTimeout(resolve, ms));
const events = [];
const followup = opts.phase === "followup";
let wake;
function record(name, value = 0) {
  events.push([name, Date.now(), value]);
  if (wake && (opts.earlySeconds || name === "addons-background-update-complete" ||
               name === "xpi" || name === "download" || name === "installed")) wake();
}
let stage = "guard";

function check(condition) {
  if (!condition) throw new Error("acceptance");
}

function guard() {
  check(main && Services.appinfo.OS === opts.os);
  const normalize = path => opts.os === "WINNT" ? path.replaceAll("\\", "/").toLowerCase() : path;
  check(normalize(Services.dirsvc.get("ProfD", Ci.nsIFile).path) === normalize(opts.profile));
  check(!Services.io.offline && !MailServices.accounts.accounts.length);
  check(Services.appinfo.appBuildID === opts.build && Services.appinfo.version === opts.version);
  check(!prefs.prefHasUserValue("xpinstall.signatures.required"));
  stage = "preferences";
  for (const name of ["extensions.update.enabled", "extensions.update.autoUpdateDefault"]) {
    check(prefs.getBoolPref(name) && !prefs.prefHasUserValue(name));
  }
  for (const name of ["extensions.update.interval", "app.update.timerFirstInterval",
                     "app.update.timerMinimumDelay"]) {
    check(!prefs.prefHasUserValue(name));
  }
  check(prefs.getIntPref("extensions.update.interval") === 86400);
  check(prefs.getIntPref("app.update.timerFirstInterval") === 30000);
  check(Services.catMan.getCategoryEntry("update-timer", "addonManager")
    .includes(",addon-background-update-timer,extensions.update.interval,"));
}

async function verify(version) {
  stage = "active";
  const addon = await AddonManager.getAddonByID(opts.id);
  check(addon?.version === version && addon.isActive && !addon.temporarilyInstalled);
  check(!addon.userDisabled && !addon.appDisabled && AddonManager.shouldAutoUpdate(addon));
  for (let i = 0; i < 50; i++) {
    const ext = ExtensionParent.GlobalManager.getExtension(opts.id);
    if (ext?.version === version && ext.manifest.browser_specific_settings.gecko.update_url === opts.feed) {
      return;
    }
    await pause(100);
  }
  stage = "manifest";
  throw new Error("extension inactive");
}

async function waitForFollowup() {
  // Keep all observers attached across the wait, without polling the client.
  const due = (opts.timer + prefs.getIntPref("extensions.update.interval")) * 1000;
  const limit = opts.earlySeconds ? opts.earlySeconds * 1000 + 100 :
    Math.max(0, due - Date.now()) + 360000;
  let timeout;
  try {
    await new Promise(resolve => {
      wake = resolve;
      timeout = main.setTimeout(resolve, limit);
    });
  } finally {
    wake = null;
    main.clearTimeout(timeout);
  }
  if (opts.earlySeconds) {
    check(events.length === 1 && Date.now() < due);
    record("quiet", lastCheck());
  } else {
    check(events.some(e => e[0] === "addons-background-update-complete"));
    // A background check can complete before a download or install does.
    await pause(opts.settleMs + 100);
    record("settled", lastCheck());
  }
}

async function observe() {
  const releases = opts.asset.split("/releases/download/")[0] + "/releases/download/";
  const topics = ["addons-background-update-start", "addons-background-update-complete",
    "http-on-modify-request", "http-on-examine-response"];
  const observer = (item, topic) => {
    if (topic === "nsPref:changed") {
      record("timer", lastCheck());
    } else if (topic.startsWith("addons-")) {
      record(topic, lastCheck());
    } else {
      const channel = item.QueryInterface(Ci.nsIHttpChannel);
      const url = channel.originalURI.spec;
      const packageRequest = url === opts.asset ||
        (followup && url.startsWith(releases) && /\.xpi(?:[?#]|$)/i.test(url));
      const kind = url === opts.feed ? "feed" : packageRequest ? "xpi" : null;
      if (!kind) return;
      // Follow redirects by their original URI. Never log signed CDN URLs.
      if (topic === "http-on-modify-request") {
        if (channel.URI.spec === url && channel.requestMethod === "GET") record(kind);
      } else if (channel.URI.scheme === "https" && channel.responseStatus === 200) {
        record(kind + "-response", channel.responseStatus);
      }
    }
  };
  const installs = {
    onDownloadStarted(install) {
      if (followup && (install.existingAddon?.id === opts.id || install.addon?.id === opts.id)) {
        record("download");
      }
    },
    onInstallEnded(install, addon) {
      if (addon.id === opts.id && (followup || addon.version === opts.current)) record("installed");
    }
  };
  stage = "observe";
  prefs.addObserver(key, observer);
  for (const topic of topics) Services.obs.addObserver(observer, topic);
  AddonManager.addInstallListener(installs);
  try {
    record("ready", lastCheck());
    if (followup) {
      check(lastCheck() === opts.timer);
      await waitForFollowup();
      return;
    }
    for (let i = 0; i < 600; i++) {
      if (events.some(e => e[0] === "installed") &&
          events.some(e => e[0] === "addons-background-update-complete")) return;
      await pause(250);
    }
    throw new Error("no scheduled update");
  } finally {
    prefs.removeObserver(key, observer);
    for (const topic of topics) Services.obs.removeObserver(observer, topic);
    AddonManager.removeInstallListener(installs);
  }
}

async function run() {
  guard();
  stage = "previous timer";
  if (opts.phase === "restarted" || followup) check(lastCheck() === opts.timer && opts.timer > 0);
  else check(!prefs.prefHasUserValue(key) && lastCheck() === 0);
  if (opts.phase === "empty") {
    check(!(await AddonManager.getAddonByID(opts.id)));
  } else if (opts.phase === "previous") {
    await verify(opts.previous);
  } else if (opts.phase === "scheduled" || followup) {
    await verify(followup ? opts.current : opts.previous);
    await observe();
    guard();
    await verify(opts.current);
  } else {
    check(opts.phase === "restarted");
    await verify(opts.current);
  }
  return { ok: true, events, timer: lastCheck() };
}

run().then(done, () => done({ ok: false, stage, events, timer: lastCheck() }));
