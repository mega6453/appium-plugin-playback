// Child-process entry for the step-based Test Runner. Preloaded with preload.cjs, so
// require('webdriverio').remote() already honours the Appium URL override and "Stop"
// closes any open session.
'use strict';
const fs = require('fs');
const {remote} = require('webdriverio');
const steps = require('./steps.cjs');

const cfg = JSON.parse(fs.readFileSync(process.env.PLAYBACK_STEPS_FILE, 'utf8'));
const send = (type, text) => { try { process.send({type, text}); } catch { /* parent gone */ } };

// With "reuse session" one ctx (and so one Appium session) is shared by every iteration.
const sharedCtx = {driver: null, remote, shotDir: cfg.shotDir};
const closeSession = async (ctx) => {
  if (ctx.driver) { try { await ctx.driver.deleteSession(); } catch { /* ignore */ } ctx.driver = null; }
};

async function runIteration(iter) {
  const ctx = cfg.reuseSession ? sharedCtx : {driver: null, remote, shotDir: cfg.shotDir};
  try {
    for (let i = 0; i < cfg.steps.length; i++) {
      const step = cfg.steps[i];
      const cmd = steps.byId[step.type];
      const n = i + 1;
      if (step.enabled === false) { send('exit', `Step ${n}: skipped (${cmd.label})`); continue; }
      if (cfg.reuseSession && cmd.id === 'setDevice' && ctx.driver) {
        send('exit', `Step ${n}: reusing session ${ctx.driver.sessionId} (${cmd.label} skipped)`);
        continue;
      }
      let p;
      try {
        p = steps.resolveProps(cmd, step.props);
        send('log', `▶ Step ${n}: ${steps.fill(cmd.summary, p)}`);
        const msg = await cmd.run(ctx, p);
        if (typeof msg === 'string' && msg) send('log', '    ' + msg);
        if (cfg.screenshotEach && ctx.driver && cmd.id !== 'takeScreenshot') {
          send('log', '    ' + await steps.saveScreenshot(ctx, `iter${iter}-step${n}`));
        }
      } catch (e) {
        send('error', `✖ Step ${n} (${cmd.label}) failed: ${e && e.message ? e.message : e}`);
        return false;
      }
    }
    return true;
  } finally {
    if (!cfg.reuseSession) await closeSession(ctx);
  }
}

(async () => {
  const repeat = cfg.repeat;
  let passed = 0, failed = 0;
  send('progress', `0/${repeat}`);
  for (let i = 1; i <= repeat; i++) {
    if (i > 1 && cfg.delayMs > 0) {
      send('exit', `Waiting ${cfg.delayMs / 1000}s before next run…`);
      await new Promise((r) => setTimeout(r, cfg.delayMs));
    }
    if (repeat > 1) send('iteration', `── Iteration ${i} of ${repeat} ──`);
    if (await runIteration(i)) passed++; else failed++;
    send('progress', `${passed + failed}/${repeat}`);
    if (failed && cfg.stopOnFail) break;
  }
  await closeSession(sharedCtx);
  if (repeat > 1) send('summary', `Summary: ${passed} passed, ${failed} failed (of ${repeat} requested)`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  send('error', e && e.stack ? e.stack : String(e));
  process.exit(1);
});
