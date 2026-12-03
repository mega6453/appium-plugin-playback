// Preloaded (node -r) into the child process that runs the pasted script.
// - Overrides Appium host/port/path and (optionally) capabilities passed to webdriverio.remote()
// - Tracks created sessions so "Stop" can end them cleanly on the Appium server.
// - With PLAYBACK_REUSE=1: creates the session once, hands the same client to every remote()
//   call, and makes the script's deleteSession() a no-op until the session is closed for real.
'use strict';
const Module = require('module');

const override = JSON.parse(process.env.PLAYBACK_OVERRIDE || '{}');
const reuse = process.env.PLAYBACK_REUSE === '1';
const clients = [];
let closing = false;
let reusedClient = null;

function patchOpts(opts) {
  const o = Object.assign({}, opts || {});
  if (override.url) {
    const u = new URL(override.url);
    o.protocol = u.protocol.replace(':', '');
    o.hostname = u.hostname;
    o.port = u.port ? Number(u.port) : (o.protocol === 'https' ? 443 : 80);
    o.path = u.pathname || '/';
    delete o.host; // legacy key
  }
  if (override.capabilities) o.capabilities = override.capabilities;
  if (!o.logLevel) o.logLevel = 'warn';
  return o;
}

// Wraps webdriverio's remote(). Used for require() scripts (via Module._load below) and for
// ES-module scripts, whose `import {remote}` the server rewrites to call this.
function wrapRemote(fn) {
  return async (opts, ...rest) => {
    if (reuse && reusedClient) return reusedClient;
    const client = await fn(patchOpts(opts), ...rest);
    if (reuse) {
      // The script's own deleteSession() should not end the session between iterations.
      client.overwriteCommand('deleteSession', async function (orig, ...args) {
        if (closing) return orig(...args);
      });
      reusedClient = client;
    }
    clients.push(client);
    return client;
  };
}
global.__playbackWrapRemote = wrapRemote;

global.__playbackCloseSessions = async () => {
  closing = true;
  await Promise.allSettled(clients.map((c) => c.deleteSession()));
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const mod = origLoad.apply(this, arguments);
  if (request !== 'webdriverio' || mod.__playbackPatched) return mod;

  const wrap = wrapRemote;
  const patched = Object.create(mod);
  for (const k of Object.keys(mod)) patched[k] = mod[k];
  if (typeof mod.remote === 'function') patched.remote = wrap(mod.remote);
  Object.defineProperty(patched, '__playbackPatched', { value: true });
  return patched;
};

process.on('message', async (msg) => {
  if (msg && msg.type === 'stop') {
    await global.__playbackCloseSessions();
    process.exit(130);
  }
});

// The IPC channel keeps the process alive after the script finishes. Unref it so the
// process exits naturally when the script is done.
if (process.channel && process.channel.unref) process.channel.unref();

process.on('unhandledRejection', (err) => {
  console.error('Unhandled rejection:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
