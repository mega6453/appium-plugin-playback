// Entry point used when "Reuse session" is on. Loads the (transformed) recorded script,
// which exports its main() as __main, and calls it once per iteration inside ONE process.
// preload.js makes webdriverio.remote() return the same session every time and turns the
// script's own deleteSession() into a no-op until we close the session at the very end.
'use strict';

const file = process.env.PLAYBACK_FILE;
const repeat = Number(process.env.REPEAT || 1);
const delayMs = Number(process.env.DELAY_MS || 0);
const stopOnFail = process.env.STOP_ON_FAIL === '1';

const send = (type, text) => { try { process.send({ type, text }); } catch {} };

(async () => {
  const mod = file.endsWith('.mjs')
    ? await import(require('url').pathToFileURL(file).href)
    : require(file);
  const main = mod.__main;
  if (typeof main !== 'function') throw new Error('Could not find main() in the script');

  let passed = 0, failed = 0;
  send('progress', `0/${repeat}`);
  for (let i = 1; i <= repeat; i++) {
    if (i > 1 && delayMs > 0) {
      send('exit', `Waiting ${delayMs / 1000}s before next run…`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
    if (repeat > 1) send('iteration', `── Iteration ${i} of ${repeat} ──`);
    try {
      await main();
      passed++;
    } catch (e) {
      failed++;
      console.error(e && e.stack ? e.stack : String(e));
    }
    send('progress', `${passed + failed}/${repeat}`);
    if (failed && stopOnFail) break;
  }

  await global.__playbackCloseSessions();
  if (repeat > 1) send('summary', `Summary: ${passed} passed, ${failed} failed (of ${repeat} requested)`);
  process.exit(failed ? 1 : 0);
})().catch(async (e) => {
  console.error(e && e.stack ? e.stack : String(e));
  try { await global.__playbackCloseSessions(); } catch {}
  process.exit(1);
});
