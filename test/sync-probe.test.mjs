import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const implSource = fs.readFileSync(path.join(root, 'api', 'SyncProbe', 'implementation.js'), 'utf8');

class ExtensionError extends Error {}

function loadApi(accounts, { triggerTimeout = false, cancelFails = false } = {}) {
  const calls = [];
  let timerCanceled = false;

  const ctx = {
    ExtensionCommon: {
      ExtensionAPI: class {},
    },
    ChromeUtils: {
      importESModule(url) {
        if (url === 'resource://gre/modules/ExtensionUtils.sys.mjs') {
          return { ExtensionUtils: { ExtensionError } };
        }
        assert.equal(url, 'resource:///modules/MailServices.sys.mjs');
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
              if (cancelFails) throw new Error("Timer already destroyed");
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

test('returns a Thunderbird ExtensionError for a rejected account probe', async () => {
  const { api } = loadApi({ local: { incomingServer: { type: 'none' } } });
  await assert.rejects(api.syncInbox('local'), error =>
    error instanceof ExtensionError && error.message === 'Local account has no remote server');
});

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

test('an IMAP account without an Inbox never syncs the account root', async () => {
  let rootSyncs = 0;
  const rootMsgFolder = {
    getFolderWithFlags(flag) { assert.equal(flag, 0x1000); return null; },
    QueryInterface() { return this; },
    updateFolderWithListener(_win, listener) {
      rootSyncs++;
      listener.OnStopRunningUrl(null, 0);
    }
  };
  const { api, isTimerCanceled } = loadApi({
    account: { incomingServer: { type: 'imap', rootMsgFolder } },
  });
  await assert.rejects(api.syncInbox('account'), err => err instanceof ExtensionError && /no inbox/i.test(err.message));
  assert.equal(rootSyncs, 0);
  assert.equal(isTimerCanceled(), true);
});

test('POP3 verifies login without downloading messages and formats signed nsresult as unsigned hex', async () => {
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
        getNewMessages() { assert.fail('must not retrieve POP3 mail'); },
        verifyLogon(listener, win) {
          calledPop = win === null;
          listener.OnStopRunningUrl(null, -2142568435); // 0x804b000d
        },
      },
    },
  });

  await assert.rejects(() => api.syncInbox('account2'), /POP3 login failed \(0x804b000d\)/);
  assert.equal(calledPop, true);
  assert.equal(isTimerCanceled(), true);
});

test('a missing POP3 verifier fails closed and unknown protocols never fetch mail', async () => {
  let calls = 0;
  const getNewMessages = () => { calls++; };
  const { api } = loadApi({
    pop: { incomingServer: { type: 'pop3', getNewMessages } },
    rss: { incomingServer: { type: 'rss', getNewMessages } },
  });
  await assert.rejects(api.syncInbox('pop'), /unavailable/);
  await assert.rejects(api.syncInbox('rss'), /Unsupported/);
  assert.equal(calls, 0);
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
  }, { triggerTimeout: true, cancelFails: true });

  await assert.rejects(() => api.syncInbox('slow'), /timed out \(20s\)/);
  assert.doesNotThrow(() => savedListener.OnStopRunningUrl(null, 0));
});

test('CNB updates are scoped to this add-on ID', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const updates = JSON.parse(fs.readFileSync(path.join(root, 'updates-cnb.json'), 'utf8'));
  const id = manifest.browser_specific_settings.gecko.id;
  assert.deepEqual(Object.keys(updates.addons), [id]);
  assert.equal(updates.addons[id].updates.length, 1);
});

test('successful POP3 login needs no inbox or message access', async () => {
  const { api, isTimerCanceled } = loadApi({
    mail: { incomingServer: { type: 'pop3',
      get rootMsgFolder() { throw new Error('folder access'); },
      verifyLogon(listener) { listener.OnStopRunningUrl(null, 0); },
    } },
  });
  await api.syncInbox('mail');
  assert.equal(isTimerCanceled(), true);
});
