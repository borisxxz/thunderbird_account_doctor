import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const implSource = fs.readFileSync(path.join(root, 'api', 'SyncProbe', 'implementation.js'), 'utf8');

function loadApi(accounts, { triggerTimeout = false } = {}) {
  const calls = [];
  let timerCanceled = false;

  const ctx = {
    ExtensionCommon: {
      ExtensionAPI: class {},
      ExtensionError: class ExtensionError extends Error {},
    },
    ChromeUtils: {
      importESModule() {
        return {
          MailServices: {
            accounts: {
              getAccount: (key) => accounts[key] ?? null,
            },
          },
        };
      },
      generateQI(ifaces) {
        return () => ifaces;
      },
    },
    Ci: {
      nsMsgFolderFlags: { Inbox: 0x1000 },
      nsIMsgImapMailFolder: 'nsIMsgImapMailFolder',
      nsITimer: { TYPE_ONE_SHOT: 0 },
    },
    Cc: {
      '@mozilla.org/timer;1': {
        createInstance() {
          return {
            initWithCallback(cb) {
              if (triggerTimeout) queueMicrotask(cb);
            },
            cancel() {
              timerCanceled = true;
            },
          };
        },
      },
    },
    Components: {
      isSuccessCode: (code) => (code >>> 0) < 0x80000000,
    },
  };

  vm.runInNewContext(implSource, ctx);
  const api = new ctx.SyncProbe().getAPI({}).SyncProbe;
  return { api, calls, isTimerCanceled: () => timerCanceled };
}

test('IMAP account uses QueryInterface(nsIMsgImapMailFolder).updateFolderWithListener', async () => {
  let seen = null;
  const { api, isTimerCanceled } = loadApi({
    account1: {
      incomingServer: {
        type: 'imap',
        rootMsgFolder: {
          getFolderWithFlags() {
            return {
              QueryInterface(iface) {
                assert.equal(iface, 'nsIMsgImapMailFolder');
                return {
                  updateFolderWithListener(win, listener) {
                    seen = { win, hasQI: typeof listener.QueryInterface === 'function' };
                    listener.OnStopRunningUrl(null, 0);
                  },
                };
              },
            };
          },
        },
      },
    },
  });

  await api.syncInbox('account1');
  assert.deepEqual(seen, { win: null, hasQI: true });
  assert.equal(isTimerCanceled(), true);
});

test('POP3 account calls server.getNewMessages and formats signed nsresult as unsigned hex', async () => {
  let calledPop = false;
  const { api, isTimerCanceled } = loadApi({
    account2: {
      incomingServer: {
        type: 'pop3',
        rootMsgFolder: {
          getFolderWithFlags() {
            return { name: 'Inbox' };
          },
        },
        getNewMessages(folder, win, listener) {
          calledPop = folder.name === 'Inbox' && win === null;
          listener.OnStopRunningUrl(null, -2142568435); // 0x804b000d
        },
      },
    },
  });

  await assert.rejects(() => api.syncInbox('account2'), /Folder sync failed \(0x804b000d\)/);
  assert.equal(calledPop, true);
  assert.equal(isTimerCanceled(), true);
});

test('rejects local accounts, missing accounts, and accounts without incomingServer', async () => {
  const { api } = loadApi({
    local: { incomingServer: { type: 'none' } },
    broken: { incomingServer: null },
  });

  await assert.rejects(() => api.syncInbox('missing'), /Account not found/);
  await assert.rejects(() => api.syncInbox('broken'), /no incoming server/);
  await assert.rejects(() => api.syncInbox('local'), /Local account/);
});

test('rejects once on timeout even if listener fires later', async () => {
  let savedListener = null;
  const { api } = loadApi({
    slow: {
      incomingServer: {
        type: 'imap',
        rootMsgFolder: {
          getFolderWithFlags() {
            return {
              QueryInterface() {
                return {
                  updateFolderWithListener(_win, listener) {
                    savedListener = listener;
                  },
                };
              },
            };
          },
        },
      },
    },
  }, { triggerTimeout: true });

  await assert.rejects(() => api.syncInbox('slow'), /timed out \(20s\)/);
  assert.doesNotThrow(() => savedListener.OnStopRunningUrl(null, 0));
});

test('manifest.json and updates-cnb.json are valid JSON with matching version', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const updates = JSON.parse(fs.readFileSync(path.join(root, 'updates-cnb.json'), 'utf8'));
  const id = manifest.browser_specific_settings.gecko.id;
  assert.equal(updates.addons[id].updates[0].version, manifest.version);
});
