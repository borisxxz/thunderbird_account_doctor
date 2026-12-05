"use strict";

// Experiment API: performs a real IMAP folder sync (SELECT + status), the
// same internal action Thunderbird runs when you click "Get Messages".
// Strictly read-only — nothing is created, written or deleted.
var SyncProbe = class extends ExtensionCommon.ExtensionAPI {
  getAPI(context) {
    const { ExtensionError } = ExtensionCommon;

    function loadMailServices() {
      try {
        return ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs").MailServices;
      } catch {
        return ChromeUtils.import("resource:///modules/MailServices.jsm").MailServices;
      }
    }

    return {
      SyncProbe: {
        async syncInbox(accountKey) {
          const MailServices = loadMailServices();
          const account = MailServices.accounts.getAccount(accountKey);
          if (!account) throw new ExtensionError(`Account not found: ${accountKey}`);
          const server = account.incomingServer;
          if (!server) throw new ExtensionError(`Account has no incoming server: ${accountKey}`);
          if (server.type === "none") throw new ExtensionError("Local account has no remote server");
          const root = server.rootMsgFolder;
          if (!root) throw new ExtensionError(`Account has no root folder: ${accountKey}`);
          const inbox = root.getFolderWithFlags(Ci.nsMsgFolderFlags.Inbox) || root;

          return new Promise((resolve, reject) => {
            let settled = false;
            const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
            const finish = (err) => {
              if (settled) return;
              settled = true;
              timer.cancel();
              if (err) reject(err);
              else resolve();
            };
            const listener = {
              QueryInterface: ChromeUtils.generateQI(["nsIUrlListener"]),
              OnStartRunningUrl() {},
              OnStopRunningUrl(aUrl, aExitCode) {
                if (Components.isSuccessCode(aExitCode)) {
                  finish();
                } else {
                  const hex = (aExitCode >>> 0).toString(16).padStart(8, "0");
                  finish(new ExtensionError(`Folder sync failed (0x${hex})`));
                }
              },
            };
            timer.initWithCallback(
              () => finish(new ExtensionError("Folder sync timed out (20s)")),
              20000,
              Ci.nsITimer.TYPE_ONE_SHOT
            );
            try {
              if (server.type === "imap") {
                inbox.QueryInterface(Ci.nsIMsgImapMailFolder).updateFolderWithListener(null, listener);
              } else {
                server.getNewMessages(inbox, null, listener);
              }
            } catch (error) {
              finish(new ExtensionError(String(error.message || error)));
            }
          });
        },
      },
    };
  }
};
