// Marionette executes this only inside the temporary offline profile.
const options = arguments[0];
const finish = arguments[arguments.length - 1];
let stage = "profile";

async function run() {
  const { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
  const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
  const { ids, phase, mode, port } = options;
  const check = condition => { if (!condition) throw new Error("fixture assertion"); };
  const normalize = path => path.replaceAll("\\", "/").toLowerCase();
  check(normalize(Services.dirsvc.get("ProfD", Ci.nsIFile).path) === normalize(options.profile));
  check(Services.appinfo.appBuildID === options.build);
  check(!Services.prefs.prefHasUserValue("xpinstall.signatures.required"));
  if (!Services.io.offline) Services.io.offline = true;
  check(Services.io.offline);

  stage = "account";
  const accounts = MailServices.accounts;
  check([...accounts.accounts].every(a => a.incomingServer.type === "none"));
  if (options.guard) return [];
  if (!accounts.accounts.length) accounts.createLocalMailAccount();
  const all = [...accounts.accounts];
  check(all.length === 1 && all[0].incomingServer.type === "none");
  const account = all[0];
  const server = account.incomingServer;
  const root = server.rootFolder;
  if (phase === "previous" || (phase === "new" && mode === "clean")) {
    server.prettyName = "Synthetic mailbox";
    const identity = accounts.createIdentity();
    identity.fullName = "Fixture identity";
    identity.email = "test@thunderbird.invalid";
    account.addIdentity(identity);
    root.createSubfolder("FollowIn", null);
    root.createSubfolder("FollowOut", null);
    const inbox = root.getChildNamed("FollowIn").QueryInterface(Ci.nsIMsgLocalMailFolder);
    for (const n of [1, 2]) {
      inbox.addMessage([
        "X-Mozilla-Status: 0000", "X-Mozilla-Status2: 00000000", "X-Mozilla-Keys: " + " ".repeat(80),
        "Message-ID: <sample" + n + "@thunderbird.invalid>", "Subject: QA synthetic " + n,
        "From: Fixture <sender@thunderbird.invalid>", "To: Test <recipient@thunderbird.invalid>",
        "Date: Wed, 1 Jan 2025 00:00:00 +0000", "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8", "", "QA-LOCAL-ONLY-SYNTHETIC-BODY-" + n, ""
      ].join("\r\n"));
    }
  }
  const source = root.getChildNamed("FollowIn");
  const target = root.getChildNamed("FollowOut");
  const moved = !!ids.assistant && phase === "restarted";
  const counts = () => [source.getTotalMessages(false), target.getTotalMessages(false)].join(",");
  check(counts() === (moved ? "1,1" : "2,0"));

  stage = "extensions";
  const main = Services.wm.getMostRecentWindow("mail:3pane");
  const tabs = main.document.getElementById("tabmail");
  const delay = ms => new Promise(resolve => main.setTimeout(resolve, ms));
  const checks = [];
  for (const id of Object.values(ids)) {
    for (let i = 0; i < 50 && !ExtensionParent.GlobalManager.getExtension(id); i++) await delay(100);
    check(ExtensionParent.GlobalManager.getExtension(id)?.id === id);
  }

  // Use the installed extension pages. The frame receives only our fixed test
  // function and fixture parameters; no message bodies or diagnostics leave it.
  async function execute(key, page, action) {
    stage = key;
    const extension = ExtensionParent.GlobalManager.getExtension(ids[key]);
    const url = extension.baseURI.resolve(page);
    tabs.openTab("contentTab", {url, triggeringPrincipal: extension.principal, background: false});
    const tab = tabs.currentTabInfo;
    try {
      const browser = tab.browser;
      for (let i = 0; i < 60 && browser.currentURI.spec !== url; i++) await delay(100);
      check(browser.currentURI.spec === url && browser.currentURI.scheme === "moz-extension");
      await delay(650);
      const manager = browser.messageManager;
      const label = "acceptance:" + key;
      const params = JSON.stringify({key: account.key, phase, mode, port, id: ids[key]});
      const frame =
        "(async () => { try {" +
        "const args = " + params + ";" +
        "const win = content.wrappedJSObject; const api = win.messenger || win.browser;" +
        "const expect = ok => { if (!ok) throw new Error('fixture'); };" +
        "expect(api.runtime.id === args.id);" +
        "await (" + action.toString() + ")(api, x => Cu.cloneInto(x, content), args, expect);" +
        "sendAsyncMessage(" + JSON.stringify(label) + ", {ok:true});" +
        "} catch { sendAsyncMessage(" + JSON.stringify(label) + ", {ok:false}); } })()";
      const ok = await new Promise(resolve => {
        const receive = reply => {
          main.clearTimeout(timer);
          manager.removeMessageListener(label, receive);
          resolve(reply.data.ok);
        };
        const timer = main.setTimeout(() => {
          manager.removeMessageListener(label, receive);
          resolve(false);
        }, 18000);
        manager.addMessageListener(label, receive);
        manager.loadFrameScript("data:application/javascript;charset=UTF-8," + encodeURIComponent(frame), false);
      });
      check(ok);
    } finally {
      tabs.closeTab(tab, true);
    }
  }

  if (ids.doctor) {
    await execute("doctor", "popup.html", async (api, clone, args, expect) => {
      const send = (type, p = {}) => api.runtime.sendMessage(clone({type, ...p}));
      const rows = await send("doctor.accounts");
      expect(rows.length === 1 && rows[0].id === args.key && rows[0].hasMail === false);
      const one = await send("doctor.runOne", {accountId: args.key});
      expect(one.results.some(row => row.id === args.key && row.state === "skip"));
      if (args.phase === "previous") return;
      const bad = await send("doctor.runOne", {accountId: "qa-missing"});
      expect(bad.results.some(row => row.id === "qa-missing" && row.state === "bad"));
      let error = "";
      try { await api.SyncProbe.syncInbox(args.key); } catch (e) { error = e.message; }
      expect(error === "Local account has no remote server");
      const all = await send("doctor.run");
      expect(all.results.length === 1 && all.results[0].state === "skip" && !all.running);
    });
    checks.push("doctor");
  }
  if (ids.renamer) {
    await execute("renamer", "rename.html?kind=account&ref=" + encodeURIComponent(account.key),
      async (api, clone, args, expect) => {
        const name = async () => (await api.accounts.get(args.key, false)).name;
        const before = await name();
        const after = "QA 本地邮箱";
        expect(before === (args.phase === "restarted" ? after : "Synthetic mailbox"));
        if (args.phase !== "new") return;
        await api.AccountManager.renameAccount(args.key, "  " + after + "  ", before);
        expect(await name() === after);
        let stale = "";
        try { await api.AccountManager.renameAccount(args.key, "wrong", before); } catch (e) { stale = e.message; }
        expect(stale === "Account name changed. Reopen the dialog before saving.");
        const doc = content.document;
        const input = doc.getElementById("name-input");
        const save = doc.getElementById("save");
        const error = doc.getElementById("error");
        expect(input.value === before && !save.disabled);
        input.value = "Unsaved replacement";
        save.click();
        for (let i = 0; i < 40 && !error.textContent; i++) await new Promise(r => content.setTimeout(r, 80));
        expect(error.textContent.includes("Reopen the dialog") && input.value === "Unsaved replacement");
        expect(!save.disabled && !input.disabled && await name() === after);
      });
    checks.push("renamer");
  }
  if (ids.assistant) {
    stage = "assistant";
    if (phase === "new") {
      // The test grants only loopback after checking that installation or upgrade
      // left no web access. The restarted client must retain this exact grant.
      const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
      const ext = ExtensionParent.GlobalManager.getExtension(ids.assistant);
      check(Services.io.offline && ext.id === ids.assistant);
      check(!ext.activePermissions.origins.some(o => /^(?:https?:|\*:|<all_urls>$)/.test(o)));
      await ExtensionPermissions.add(ext.id, {permissions: [], origins: ["http://127.0.0.1/*"]}, ext);
    }
    await execute("assistant", "options.html", async (api, clone, args, expect) => {
      const granted = await api.permissions.getAll();
      expect(!granted.permissions.some(p => p === "compose" || p.startsWith("compose.")));
      const hosts = granted.origins.filter(o => /^(?:https?:|\*:|<all_urls>$)/.test(o));
      if (args.phase === "previous") {
        expect(hosts.length === 0);
        await api.storage.local.set(clone({qaUpgradeMarker: "previous version"}));
        return;
      }
      expect(hosts.length === 1 && hosts[0] === "http://127.0.0.1/*");
      const send = (type, p = {}) => api.runtime.sendMessage(clone({type, ...p}));
      const accounts = await api.accounts.list(false);
      expect(accounts.length === 1 && accounts[0].id === args.key);
      const folders = await api.folders.getSubFolders(accounts[0].rootFolder.id);
      const inbox = folders.find(f => f.name === "FollowIn");
      const archive = folders.find(f => f.name === "FollowOut");
      const list = async f => (await api.messages.list(f.id)).messages;
      const stored = await api.storage.local.get(clone(["qaUpgradeMarker", "lastBatch"]));
      expect(args.mode === "upgrade" ? stored.qaUpgradeMarker === "previous version" : !stored.qaUpgradeMarker);
      if (args.phase === "new") {
        const first = (await list(inbox)).find(m => m.subject === "QA synthetic 1");
        expect(first && !first.tags.length);
        await api.messages.update(first.id, clone({tags: ["$label1"]}));
        await api.storage.local.set(clone({
          provider: "ollama", ollamaBaseUrl: "http://127.0.0.1:" + args.port, ollamaModel: "qa-only",
          customTags: [{name: "QA follow", key: "qa_follow", prompt: "Synthetic only", color: "#007788",
                        folder: archive.id}],
          batchAction: "tag_move", maxAttempts: 1, concurrency: 1
        }));
        await send("ea.tags.ensure");
        await send("ea.batch.startWith", {messages: [{id: first.id, subject: first.subject, author: first.author}]});
        let batch;
        for (let i = 0; i < 80; i++) {
          await new Promise(r => content.setTimeout(r, 90));
          batch = await send("ea.batch.status");
          if (!["idle", "analyzing"].includes(batch.phase)) break;
        }
        expect(batch.phase === "reviewing" && batch.ok === 1 && !batch.fail);
        expect(batch.reviewItems[0].tags[0] === "qa_follow" && !(await list(archive)).length);
        expect(!(await api.messages.get(first.id)).tags.includes("qa_follow"));
        const done = await send("ea.batch.apply", {batchId: batch.batchId, items: [
          {n: 1, id: first.id, subject: first.subject, tags: ["qa_follow"]}
        ]});
        expect(done.phase === "done" && done.ok === 1 && done.moved === 1 && !done.fail);
      } else {
        const batch = stored.lastBatch;
        expect(batch.phase === "done" && batch.ok === 1 && batch.moved === 1 && !batch.fail);
      }
      const src = await list(inbox), dst = await list(archive);
      expect(src.length === 1 && dst.length === 1 && src[0].subject === "QA synthetic 2");
      expect(!src[0].tags.length && dst[0].subject === "QA synthetic 1");
      expect(dst[0].tags.includes("$label1") && dst[0].tags.includes("qa_follow"));
    });
    checks.push("assistant");
  }
  stage = "account";
  check(account.identities.length === 1 && account.identities[0].fullName === "Fixture identity" &&
        account.identities[0].email === "test@thunderbird.invalid");
  check(counts() === (ids.assistant && phase !== "previous" ? "1,1" : "2,0"));
  Services.prefs.savePrefFile(null);
  return checks.sort();
}

run().then(checks => finish({ok: true, checks}), () => finish({ok: false, stage}));
