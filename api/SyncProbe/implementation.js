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
          const account = MailServices.accounts.getAccountById(accountKey);
          if (!account) throw new ExtensionError(`Account not found: ${accountKey}`);
          const root = account.incomingServer.rootMsgFolder;
          const inbox = root.getFolderWithFlags(Ci.nsMsgFolderFlags.Inbox) || root;

          return new Promise((resolve, reject) => {
            const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
            const listener = {
              OnStartRunningUrl() {},
              OnStopRunningUrl(aUrl, aExitCode) {
                timer.cancel();
                if (Components.isSuccessCode(aExitCode)) resolve();
                else reject(new ExtensionError(`Folder sync failed (0x${aExitCode.toString(16)})`));
              }
            };
            timer.initWithCallback(
              () => reject(new ExtensionError("Folder sync timed out (20s)")),
              20000,
              Ci.nsITimer.TYPE_ONE_SHOT
            );
            try {
              inbox.updateFolder(null, listener);
            } catch (error) {
              timer.cancel();
              reject(new ExtensionError(String(error.message || error)));
            }
          });
        },
      },
    };
  }
};
