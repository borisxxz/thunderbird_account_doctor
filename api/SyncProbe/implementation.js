"use strict";

// IMAP retains the inbox sync. POP3 checks authentication without fetching mail.
var SyncProbe = class extends ExtensionCommon.ExtensionAPI {
  getAPI(context) {
    // Only ExtensionError messages reach the extension across the process boundary.
    const { ExtensionUtils } = ChromeUtils.importESModule("resource://gre/modules/ExtensionUtils.sys.mjs");
    const { ExtensionError } = ExtensionUtils;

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
          if (server.type !== "imap" && server.type !== "pop3") {
            throw new ExtensionError("Unsupported server type");
          }
          // An offline client can still reach a loopback POP3 server, while
          // IMAP may never complete its listener. Respect Work Offline first.
          if (Services.io.offline) {
            throw new ExtensionError(Services.locale.appLocaleAsBCP47.startsWith("zh")
              ? "Thunderbird 处于离线模式，请联机后重试。"
              : "Thunderbird is offline. Go online and retry.");
          }
          const operation = server.type === "imap" ? "Folder sync" : "POP3 login";

          return new Promise((resolve, reject) => {
            let settled = false;
            const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
            const finish = (err) => {
              if (settled) return;
              settled = true;
              try { timer.cancel(); } catch { /* Already stopped during teardown. */ }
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
                  finish(new ExtensionError(`${operation} failed (0x${hex})`));
                }
              },
            };
            timer.initWithCallback(
              () => finish(new ExtensionError(operation + " timed out (20s)")),
              20000,
              Ci.nsITimer.TYPE_ONE_SHOT
            );
            try {
              if (server.type === "imap") {
                const root = server.rootMsgFolder;
                if (!root) throw new ExtensionError(`Account has no root folder: ${accountKey}`);
                const inbox = root.getFolderWithFlags(Ci.nsMsgFolderFlags.Inbox);
                if (!inbox) throw new ExtensionError("IMAP account has no inbox");
                inbox.QueryInterface(Ci.nsIMsgImapMailFolder).updateFolderWithListener(null, listener);
              } else {
                // Older interfaces expect a nullable nsIMsgWindow, newer
                // versions an interactive flag. null supplies no window and
                // converts to false. Never fall back to downloading messages.
                if (typeof server.verifyLogon !== "function") {
                  throw new ExtensionError("POP3 login check is unavailable");
                }
                server.verifyLogon(listener, null);
              }
            } catch (error) {
              finish(new ExtensionError(String(error?.message || error)));
            }
          });
        },
      },
    };
  }
};
