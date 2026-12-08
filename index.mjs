import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {fork, execFile} from 'node:child_process';

import {BasePlugin} from '@appium/base-plugin';

const ROOT = '/playback';
const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const RUNS_DIR = path.join(PLUGIN_DIR, '.runs'); // temp scripts; resolves webdriverio from PLUGIN_DIR/node_modules
const UI_FILE = path.join(PLUGIN_DIR, 'ui', 'index.html');
const PRELOAD = path.join(PLUGIN_DIR, 'lib', 'preload.cjs');
const RUNNER = path.join(PLUGIN_DIR, 'lib', 'runner.cjs');
const STEP_RUNNER = path.join(PLUGIN_DIR, 'lib', 'step-runner.cjs');
const RUNNER_UI_FILE = path.join(PLUGIN_DIR, 'ui', 'runner.html');
const STEPS = createRequire(import.meta.url)('./lib/steps.cjs'); // step command registry

const VERSION = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'package.json'), 'utf8')).version;
const page = (file) => fs.readFileSync(file, 'utf8').replaceAll('__VERSION__', VERSION); // fills the version badge

let current = null; // the one running playback: { child, file, stopped }

// ---------- request guard -------------------------------------------------------------------
// This plugin executes pasted code, and Appium listens on all interfaces by default.
// Allow only: loopback clients, loopback Host header (blocks DNS rebinding), and same-origin
// browser requests (blocks other web pages from POSTing to localhost). Opt out with
// APPIUM_PLAYBACK_ALLOW_REMOTE=1 if you really want to use it from another machine.
function isAllowed(req) {
  if (process.env.APPIUM_PLAYBACK_ALLOW_REMOTE === '1') return true;
  const addr = req.socket?.remoteAddress || '';
  const loopbackClient = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  const hostName = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const loopbackHost = ['localhost', '127.0.0.1', '::1'].includes(hostName);
  const origin = req.headers.origin;
  const sameOrigin = !origin || origin === `http://${req.headers.host}` || origin === `https://${req.headers.host}`;
  return loopbackClient && loopbackHost && sameOrigin;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      data += c;
      if (data.length > 5e6) req.destroy();
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function json(res, code, obj) {
  res.writeHead(code, {'Content-Type': 'application/json'});
  res.end(JSON.stringify(obj));
}

function killTree(child) {
  if (process.platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
  else child.kill('SIGKILL');
}

function requestStop(state) {
  state.stopped = true;
  const child = state.child;
  if (!child) return;
  try { child.send({type: 'stop'}); } catch { /* already gone */ }
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) killTree(child);
  }, 8000);
}

// ---------- run -----------------------------------------------------------------------------
function handleRun(req, res, body) {
  if (current) return json(res, 409, {error: 'A script is already running'});
  let p;
  try { p = JSON.parse(body); } catch { return json(res, 400, {error: 'Invalid JSON'}); }

  const script = String(p.script || '');
  if (!script.trim()) return json(res, 400, {error: 'Script is empty'});

  const override = {};
  if (p.appiumUrl && String(p.appiumUrl).trim()) {
    try { new URL(p.appiumUrl); override.url = p.appiumUrl.trim(); }
    catch { return json(res, 400, {error: 'Invalid Appium URL'}); }
  }
  if (p.capabilities && String(p.capabilities).trim()) {
    try { override.capabilities = JSON.parse(p.capabilities); }
    catch { return json(res, 400, {error: 'Capabilities override is not valid JSON'}); }
  }

  fs.mkdirSync(RUNS_DIR, {recursive: true});

  // Only column-0 import / await count (indented `await` lives inside async functions).
  const isEsm = /^(import\s[^\n]*\sfrom\s|import\s*['"{]|await\s)/m.test(script);
  // .cjs/.mjs explicitly: this package is "type": "module", so plain .js would be ESM.
  const file = path.join(RUNS_DIR, `run-${Date.now()}${isEsm ? '.mjs' : '.cjs'}`);

  // ES modules: rewrite `import { remote } from 'webdriverio'` so remote() goes through our
  // wrapper (URL/capabilities override, session reuse). Other import styles run unmodified.
  let code = script;
  let esmPatched = false;
  if (isEsm) {
    code = script.replace(/^import\s*\{([^}]*)\}\s*from\s*['"]webdriverio['"];?/m, (all, specs) => {
      const parts = specs.split(',').map((s) => s.trim()).filter(Boolean);
      const idx = parts.findIndex((s) => /^remote(\s+as\s+\w+)?$/.test(s));
      if (idx < 0) return all;
      const local = (parts[idx].match(/as\s+(\w+)$/) || [])[1] || 'remote';
      parts.splice(idx, 1, 'remote as __pb_remote');
      esmPatched = true;
      return `import { ${parts.join(', ')} } from 'webdriverio';\nconst ${local} = globalThis.__playbackWrapRemote(__pb_remote);`;
    });
  }
  fs.writeFileSync(file, code);

  res.writeHead(200, {'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache'});
  const send = (type, text) => {
    if (!res.writableEnded) res.write(JSON.stringify({type, text}) + '\n');
  };

  if (isEsm && !esmPatched) {
    send('warn', "ES module detected, but no `import { remote } from 'webdriverio'` found: URL/capabilities overrides and session reuse are not applied.");
  }

  const repeat = Math.max(1, parseInt(p.repeat, 10) || 1);
  const stopOnFail = p.stopOnFail !== false;
  const delaySec = Math.max(0, Math.min(3600, Number(p.delay) || 0)); // wait before each repeat
  const state = {child: null, file, stopped: false};
  current = state;

  // Reuse session: run all iterations in one process. Needs the recorder's trailing
  // `main().catch(...)` call, which we cut off so the runner can call main() itself.
  let reuse = false;
  if (p.reuseSession === true && repeat > 1) {
    const m = (!isEsm || esmPatched) && code.match(/\bmain\s*\(\s*\)\s*(\.\s*catch\s*\([\s\S]*?\))?\s*;?\s*$/);
    if (m) {
      fs.writeFileSync(file, code.slice(0, m.index) + (isEsm ? '\nexport { main as __main };\n' : '\nmodule.exports.__main = main;\n'));
      reuse = true;
    } else {
      send('warn', 'Reuse session needs the recorder format (an async main() called at the end). Falling back to a new session per iteration.');
    }
  }

  const runOnce = () => new Promise((resolve) => {
    const child = fork(reuse ? RUNNER : file, [], {
      cwd: PLUGIN_DIR,
      execArgv: ['-r', PRELOAD],
      env: {
        ...process.env,
        PLAYBACK_OVERRIDE: JSON.stringify(override),
        PLAYBACK_REUSE: reuse ? '1' : '',
        PLAYBACK_FILE: file,
        REPEAT: String(repeat),
        DELAY_MS: String(Math.round(delaySec * 1000)),
        STOP_ON_FAIL: stopOnFail ? '1' : '',
      },
      silent: true,
    });
    state.child = child;
    child.on('message', (m) => {
      if (m && m.type && m.text !== undefined) send(m.type, m.text);
    });

    const pipeLines = (stream, type) => {
      let buf = '';
      stream.on('data', (d) => {
        buf += d.toString();
        const lines = buf.split(/\r?\n/);
        buf = lines.pop();
        lines.forEach((l) => send(type, l));
      });
      stream.on('end', () => { if (buf) send(type, buf); });
    };
    pipeLines(child.stdout, 'log');
    pipeLines(child.stderr, 'error');

    let finished = false;
    const finish = (exitCode, signal) => {
      if (finished) return;
      finished = true;
      send('exit', `Process exited with code ${exitCode}${signal ? ' (' + signal + ')' : ''}`);
      resolve(exitCode === null ? 1 : exitCode);
    };
    child.on('exit', finish);
    child.on('error', (e) => { send('error', String(e)); finish(1); });
  });

  res.on('close', () => { if (current === state) requestStop(state); });

  (async () => {
    let passed = 0, failed = 0;
    if (reuse) {
      send('status', 'running');
      const exitCode = await runOnce();
      if (exitCode === 130) state.stopped = true;
      else if (exitCode !== 0) failed = 1;
      current = null;
      fs.unlink(file, () => {});
      send('status', state.stopped ? 'stopped' : (failed ? 'failed' : 'passed'));
      return res.end();
    }
    send('progress', `0/${repeat}`);
    for (let i = 1; i <= repeat && !state.stopped; i++) {
      if (i > 1 && delaySec > 0) {
        send('exit', `Waiting ${delaySec}s before next run…`);
        const until = Date.now() + delaySec * 1000;
        while (Date.now() < until && !state.stopped) await new Promise((r) => setTimeout(r, 200));
        if (state.stopped) break;
      }
      if (repeat > 1) send('iteration', `── Iteration ${i} of ${repeat} ──`);
      send('status', 'running');
      const exitCode = await runOnce();
      if (exitCode === 0) passed++;
      else if (exitCode === 130 || state.stopped) break;
      else failed++;
      send('progress', `${passed + failed}/${repeat}`);
      if (exitCode !== 0 && stopOnFail) break;
    }
    current = null;
    fs.unlink(file, () => {});
    if (repeat > 1) send('summary', `Summary: ${passed} passed, ${failed} failed (of ${repeat} requested)`);
    send('status', state.stopped ? 'stopped' : (failed ? 'failed' : 'passed'));
    res.end();
  })();
}

// ---------- step-based Test Runner (/playback/runner) ---------------------------------------
// Steps are plain data validated against the command registry; no user code is executed.
function handleStepsRun(req, res, body) {
  if (current) return json(res, 409, {error: 'A script is already running'});
  let p;
  try { p = JSON.parse(body); } catch { return json(res, 400, {error: 'Invalid JSON'}); }

  if (!Array.isArray(p.steps) || !p.steps.length) return json(res, 400, {error: 'No steps to run'});
  const steps = [];
  for (const [i, s] of p.steps.entries()) {
    const cmd = s && STEPS.byId[s.type];
    if (!cmd) return json(res, 400, {error: `Step ${i + 1}: unknown command "${s && s.type}"`});
    const props = {};
    for (const def of cmd.props) {
      const v = s.props && s.props[def.key];
      if (v !== undefined && v !== null) props[def.key] = String(v);
    }
    const enabled = s.enabled !== false;
    if (enabled) {
      try { STEPS.resolveProps(cmd, props); } // required fields + per-command checks, before anything runs
      catch (e) { return json(res, 400, {error: `Step ${i + 1} (${cmd.label}): ${e.message}`}); }
    }
    steps.push({type: cmd.id, enabled, props});
  }
  if (!steps.some((s) => s.enabled)) return json(res, 400, {error: 'All steps are unchecked'});

  let appiumUrl;
  if (p.appiumUrl && String(p.appiumUrl).trim()) {
    try { new URL(p.appiumUrl); appiumUrl = p.appiumUrl.trim(); }
    catch { return json(res, 400, {error: 'Invalid Appium URL'}); }
  }

  const runId = `steps-${Date.now()}`;
  fs.mkdirSync(RUNS_DIR, {recursive: true});
  const file = path.join(RUNS_DIR, `${runId}.json`);
  fs.writeFileSync(file, JSON.stringify({
    steps,
    repeat: Math.max(1, parseInt(p.repeat, 10) || 1),
    delayMs: Math.round(Math.max(0, Math.min(3600, Number(p.delay) || 0)) * 1000),
    stopOnFail: p.stopOnFail !== false,
    screenshotEach: p.screenshotEach === true,
    reuseSession: p.reuseSession === true,
    shotDir: path.join(RUNS_DIR, 'screenshots', runId),
  }));

  res.writeHead(200, {'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache'});
  const send = (type, text) => {
    if (!res.writableEnded) res.write(JSON.stringify({type, text}) + '\n');
  };

  const state = {child: null, file, stopped: false};
  current = state;
  send('status', 'running');

  const child = fork(STEP_RUNNER, [], {
    cwd: PLUGIN_DIR,
    execArgv: ['-r', PRELOAD],
    env: {
      ...process.env,
      PLAYBACK_OVERRIDE: JSON.stringify(appiumUrl ? {url: appiumUrl} : {}),
      PLAYBACK_STEPS_FILE: file,
    },
    silent: true,
  });
  state.child = child;
  child.on('message', (m) => {
    if (m && m.type && m.text !== undefined) send(m.type, m.text);
  });
  const pipeLines = (stream, type) => {
    let buf = '';
    stream.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      lines.forEach((l) => send(type, l));
    });
    stream.on('end', () => { if (buf) send(type, buf); });
  };
  pipeLines(child.stdout, 'log');
  pipeLines(child.stderr, 'error');

  let finished = false;
  const finish = (exitCode, signal) => {
    if (finished) return;
    finished = true;
    if (current === state) current = null;
    fs.unlink(file, () => {});
    const stopped = state.stopped || exitCode === 130;
    send('exit', `Process exited with code ${exitCode}${signal ? ' (' + signal + ')' : ''}`);
    send('status', stopped ? 'stopped' : (exitCode === 0 ? 'passed' : 'failed'));
    res.end();
  };
  child.on('exit', finish);
  child.on('error', (e) => { send('error', String(e)); finish(1); });
  res.on('close', () => { if (current === state) requestStop(state); });
}

function handleStop(res) {
  if (!current) return json(res, 200, {ok: true, running: false});
  requestStop(current);
  json(res, 200, {ok: true, running: true});
}

async function handleAppiumStatus(res, url) {
  try {
    const u = new URL(url);
    u.pathname = u.pathname.replace(/\/$/, '') + '/status';
    const r = await fetch(u, {signal: AbortSignal.timeout(2500)});
    const j = await r.json();
    const v = j.value || {};
    json(res, 200, {ok: r.ok, ready: v.ready, build: v.build});
  } catch (e) {
    json(res, 200, {ok: false, error: String(e.message || e)});
  }
}

async function route(req, res) {
  if (!isAllowed(req)) {
    res.writeHead(403, {'Content-Type': 'text/plain'});
    return res.end('Appium Playback only accepts local requests (set APPIUM_PLAYBACK_ALLOW_REMOTE=1 to change this).');
  }
  try {
    const sub = req.path.slice(ROOT.length) || '/';
    if (req.method === 'GET' && (sub === '/' || sub === '/index.html')) {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      return res.end(page(UI_FILE));
    }
    if (req.method === 'GET' && sub === '/runner') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      return res.end(page(RUNNER_UI_FILE));
    }
    if (req.method === 'GET' && sub === '/api/steps/commands') return json(res, 200, STEPS.meta());
    if (req.method === 'POST' && sub === '/api/steps/run') return handleStepsRun(req, res, await readBody(req));
    if (req.method === 'POST' && sub === '/api/run') return handleRun(req, res, await readBody(req));
    if (req.method === 'POST' && sub === '/api/stop') return handleStop(res);
    if (req.method === 'GET' && sub === '/api/appium-status') {
      return handleAppiumStatus(res, new URL(req.url, 'http://x').searchParams.get('url') || '');
    }
    res.writeHead(404, {'Content-Type': 'text/plain'});
    res.end('Not found');
  } catch (e) {
    if (!res.headersSent) json(res, 500, {error: String(e)});
    else res.end();
  }
}

/**
 * Appium Playback plugin. Serves the playback page at <appium>/playback.
 * @extends {BasePlugin}
 */
export class PlaybackPlugin extends BasePlugin {
  constructor(name, cliArgs) {
    super(name, cliArgs);
  }

  /**
   * @param {import('express').Application} expressApp
   */
  static async updateServer(expressApp) {
    expressApp.all([ROOT, `${ROOT}/*all`], route);
  }
}
