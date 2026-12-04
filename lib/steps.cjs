// Command registry for the step-based Test Runner (/playback/runner).
// One place defines each command: its properties (rendered by the UI), help text, and run().
// Loaded by the server (for metadata + validation) and by the step-runner child (for run()).
'use strict';
const fs = require('fs');
const path = require('path');

const W3C_ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';
const STRATEGIES = [
  'accessibility id', 'id', 'xpath', 'class name',
  '-android uiautomator', '-ios predicate string', '-ios class chain',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function needDriver(ctx) {
  if (!ctx.driver) throw new Error('No device session. Add a "Set Device" step first.');
  return ctx.driver;
}

// One findElement attempt. Returns {id} or {err}.
async function findOnce(driver, p) {
  try {
    const ref = await driver.findElement(p.strategy, p.locator);
    // wdio returns an error-shaped object instead of throwing for "no such element" in some versions
    const id = ref && (ref[W3C_ELEMENT] || ref.ELEMENT);
    if (id) return {id};
    return {err: (ref && ref.message) || 'no such element'};
  } catch (e) {
    return {err: e && e.message ? e.message.split('\n')[0] : String(e)};
  }
}

const timeoutMsOf = (p) => Math.max(0, Number(p.timeout) || 0) * 1000;

// Polls findElement until it matches or the timeout passes; returns the element id.
async function waitForElement(ctx, p) {
  const driver = needDriver(ctx);
  const timeoutMs = timeoutMsOf(p);
  const end = Date.now() + timeoutMs;
  let r;
  for (;;) {
    r = await findOnce(driver, p);
    if (r.id || Date.now() >= end) break;
    await sleep(500);
  }
  if (r.id) return r.id;
  throw new Error(`Element not found (${p.strategy}: ${p.locator}) within ${timeoutMs / 1000}s — ${r.err}`);
}

async function isDisplayed(driver, id) {
  try { return !!(await driver.isElementDisplayed(id)); } catch { return false; } // stale = gone
}

function randomText(kind, length) {
  const sets = {
    Letters: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ',
    Numbers: '0123456789',
    Alphanumeric: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  };
  const chars = sets[kind] || sets.Alphanumeric;
  let out = '';
  for (let i = 0; i < length; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

// Types into whatever currently has focus, using W3C key actions.
async function typeIntoFocus(driver, text) {
  const actions = [];
  for (const ch of Array.from(text)) actions.push({type: 'keyDown', value: ch}, {type: 'keyUp', value: ch});
  await driver.performActions([{type: 'key', id: 'keyboard', actions}]);
  await driver.releaseActions();
}

const appIdProp = {key: 'appId', label: 'App Id', type: 'text', required: true,
  help: 'Android package name (e.g. com.android.settings) or iOS bundle id.'};

const locatorProps = [
  {key: 'strategy', label: 'Locator Strategy', type: 'select', options: STRATEGIES, default: 'accessibility id',
    help: 'How to find the element.'},
  {key: 'locator', label: 'Locator', type: 'text', required: true,
    help: 'The locator value, e.g. the accessibility id, resource id or XPath.'},
];
const timeoutProp = {key: 'timeout', label: 'Timeout (s)', type: 'number', default: '10',
  help: 'How long to keep looking for the element before failing.'};

const COMMANDS = [
  {
    id: 'setDevice',
    label: 'Set Device',
    summary: 'Set device to {deviceName|first available device} ({platform})',
    help: 'Starts an Appium session on the device. Add this as the first step; every run creates a fresh session and ends it when the run finishes.\n\nIf neither Device Name nor UDID is given, Appium picks the first device it finds.',
    props: [
      {key: 'platform', label: 'Platform', type: 'select', options: ['Android', 'iOS'], default: 'Android',
        help: 'Device platform. Android uses UiAutomator2, iOS uses XCUITest.'},
      {key: 'deviceName', label: 'Device Name (optional)', type: 'text',
        help: 'Device name, e.g. "emulator-5554" or "mc\'s iPhone". If both Device Name and UDID are empty, Appium picks the first device it finds.'},
      {key: 'udid', label: 'UDID (optional)', type: 'text',
        help: 'Device UDID. If both UDID and Device Name are empty, Appium picks the first device it finds. Real iOS devices generally need a UDID.'},
      {key: 'extraCaps', label: 'Extra Capabilities (JSON, optional)', type: 'text',
        help: 'JSON object merged into the capabilities, e.g. {"appium:app":"/path/app.apk"}.'},
    ],
    async run(ctx, p) {
      let extra = {};
      if (p.extraCaps && p.extraCaps.trim()) {
        try { extra = JSON.parse(p.extraCaps); } catch { throw new Error('Extra Capabilities is not valid JSON'); }
      }
      const ios = p.platform === 'iOS';
      const caps = {
        platformName: ios ? 'iOS' : 'Android',
        'appium:automationName': ios ? 'XCUITest' : 'UiAutomator2',
        ...(p.deviceName && p.deviceName.trim() ? {'appium:deviceName': p.deviceName.trim()} : {}),
        ...(p.udid && p.udid.trim() ? {'appium:udid': p.udid.trim()} : {}),
        ...extra,
      };
      if (ctx.driver) { try { await ctx.driver.deleteSession(); } catch { /* already gone */ } ctx.driver = null; }
      ctx.driver = await ctx.remote({capabilities: caps});
      ctx.platform = p.platform;
      return `Session ${ctx.driver.sessionId}`;
    },
  },
  {
    id: 'clickElement',
    label: 'Click Element',
    summary: 'Click {strategy}: {locator}',
    help: 'Finds an element and taps it.',
    props: [...locatorProps, timeoutProp],
    async run(ctx, p) {
      const id = await waitForElement(ctx, p);
      await ctx.driver.elementClick(id);
    },
  },
  {
    id: 'clickCoordinates',
    label: 'Click on coordinates',
    summary: 'Click at ({x}, {y})',
    help: 'Taps a point on the screen. Coordinates are in pixels from the top-left corner.',
    props: [
      {key: 'x', label: 'X', type: 'number', required: true, help: 'Horizontal position in pixels.'},
      {key: 'y', label: 'Y', type: 'number', required: true, help: 'Vertical position in pixels.'},
    ],
    async run(ctx, p) {
      const driver = needDriver(ctx);
      const x = Number(p.x), y = Number(p.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('X and Y must be numbers');
      await driver.performActions([{
        type: 'pointer', id: 'finger1', parameters: {pointerType: 'touch'},
        actions: [
          {type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y)},
          {type: 'pointerDown', button: 0},
          {type: 'pause', duration: 50},
          {type: 'pointerUp', button: 0},
        ],
      }]);
      await driver.releaseActions();
    },
  },
  {
    id: 'sendText',
    label: 'Send Text',
    summary: 'Send text "{text}" to {locator}',
    help: 'Finds an input element and types text into it.',
    props: [
      ...locatorProps,
      {key: 'text', label: 'Text', type: 'text', help: 'The text to type.'},
      {key: 'clear', label: 'Clear First', type: 'select', options: ['Yes', 'No'], default: 'Yes',
        help: 'Clear the field before typing.'},
      timeoutProp,
    ],
    async run(ctx, p) {
      const id = await waitForElement(ctx, p);
      if (p.clear !== 'No') await ctx.driver.elementClear(id);
      await ctx.driver.elementSendKeys(id, p.text || '');
    },
  },
  {
    id: 'sendRandomText',
    label: 'Send Text With Random Values',
    summary: 'Send random {kind} ({length}) to {locator}',
    help: 'Finds an input element and types a randomly generated value. The value is printed in the log.',
    props: [
      ...locatorProps,
      {key: 'kind', label: 'Type', type: 'select', options: ['Alphanumeric', 'Letters', 'Numbers'], default: 'Alphanumeric',
        help: 'Characters to generate.'},
      {key: 'length', label: 'Length', type: 'number', required: true, default: '8', help: 'Number of characters.'},
      {key: 'clear', label: 'Clear First', type: 'select', options: ['Yes', 'No'], default: 'Yes',
        help: 'Clear the field before typing.'},
      timeoutProp,
    ],
    async run(ctx, p) {
      const len = parseInt(p.length, 10);
      if (!(len >= 1) || len > 1000) throw new Error('Length must be between 1 and 1000');
      const id = await waitForElement(ctx, p);
      if (p.clear !== 'No') await ctx.driver.elementClear(id);
      const text = randomText(p.kind, len);
      await ctx.driver.elementSendKeys(id, text);
      return `Typed: ${text}`;
    },
  },
  {
    id: 'sendTextNoElement',
    label: 'Send Text Without Element',
    summary: 'Send text "{text}" to focused field',
    help: 'Types into whichever field currently has focus (for example right after tapping a field by coordinates).',
    props: [{key: 'text', label: 'Text', type: 'text', required: true, help: 'The text to type.'}],
    async run(ctx, p) {
      await typeIntoFocus(needDriver(ctx), p.text);
    },
  },
  {
    id: 'waitVisible',
    label: 'Wait for element visible',
    summary: 'Wait until {locator} is visible',
    help: 'Waits until the element exists and is displayed. Fails if the timeout passes first.',
    props: [...locatorProps, {...timeoutProp, default: '30'}],
    async run(ctx, p) {
      const driver = needDriver(ctx);
      const end = Date.now() + timeoutMsOf(p);
      for (;;) {
        const r = await findOnce(driver, p);
        if (r.id && await isDisplayed(driver, r.id)) return;
        if (Date.now() >= end) throw new Error(`Element still not visible after ${timeoutMsOf(p) / 1000}s (${p.strategy}: ${p.locator})`);
        await sleep(500);
      }
    },
  },
  {
    id: 'waitVanish',
    label: 'Wait for element to vanish',
    summary: 'Wait until {locator} is gone',
    help: 'Waits until the element no longer exists or is no longer displayed. Fails if the timeout passes first.',
    props: [...locatorProps, {...timeoutProp, default: '30'}],
    async run(ctx, p) {
      const driver = needDriver(ctx);
      const end = Date.now() + timeoutMsOf(p);
      for (;;) {
        const r = await findOnce(driver, p);
        if (!r.id || !(await isDisplayed(driver, r.id))) return;
        if (Date.now() >= end) throw new Error(`Element still visible after ${timeoutMsOf(p) / 1000}s (${p.strategy}: ${p.locator})`);
        await sleep(500);
      }
    },
  },
  {
    id: 'sleep',
    label: 'Sleep',
    summary: 'Sleep {seconds}s',
    help: 'Pauses the run.',
    props: [{key: 'seconds', label: 'Seconds', type: 'number', required: true, default: '1', help: 'How long to wait.'}],
    async run(ctx, p) {
      const s = Number(p.seconds);
      if (!(s >= 0) || s > 3600) throw new Error('Seconds must be a number between 0 and 3600');
      await sleep(s * 1000);
    },
  },
  {
    id: 'installApp',
    label: 'Install App',
    summary: 'Install {appPath}',
    help: 'Installs an app from a file on the machine running Appium (.apk, .ipa or .app).',
    props: [{key: 'appPath', label: 'App Path', type: 'text', required: true, help: 'Full path to the app file on the Appium host.'}],
    async run(ctx, p) {
      await needDriver(ctx).installApp(p.appPath);
    },
  },
  {
    id: 'launchApp',
    label: 'Launch App',
    summary: 'Launch {appId}',    help: 'Starts the app, or brings it to the foreground if it is already running.\n\nFresh Launch: on = kill the app first so it starts from scratch; off = just bring it from the background (it keeps its current state).',
    props: [
      {...appIdProp, label: 'App Id (or package/activity)',
        help: 'Package name / bundle id, e.g. com.android.settings. On Android you can also give package/activity, e.g. com.example.app/com.example.app.ui.SplashActivity, to start that specific activity.'},
      {key: 'fresh', label: 'Fresh Launch', type: 'boolean', default: 'false',
        help: 'On: terminate the app first, then launch it so it starts fresh. Off: launch it, or bring it from the background if it is already running.'},
    ],
    async run(ctx, p) {
      const driver = needDriver(ctx);
      let note;
      const appId = p.appId.trim();
      const slash = appId.indexOf('/');
      if (slash > 0) {
        // package/activity (Android): kill by package, then start that exact activity
        if (ctx.platform === 'iOS') throw new Error('package/activity is only supported on Android');
        const pkg = appId.slice(0, slash);
        const fresh = p.fresh === 'true';
        if (fresh) {
          try { await driver.terminateApp(pkg); } catch { /* not running */ }
        }
        await driver.execute('mobile: startActivity', {intent: appId, stop: fresh});
        return fresh ? `Fresh launch: stopped ${pkg}, started ${appId.slice(slash + 1)}` : `Started ${appId.slice(slash + 1)}`;
      }
      if (p.fresh === 'true') {
        try {
          const killed = await driver.terminateApp(p.appId);
          note = killed === false ? 'Fresh launch: app was not running, launching' : 'Fresh launch: app terminated, launching';
        } catch (e) {
          note = `Fresh launch: could not terminate (${e && e.message ? e.message.split('\n')[0] : e}), launching anyway`;
        }
      }
      await driver.activateApp(p.appId);
      return note;
    },
  },
  {
    id: 'killApp',
    label: 'Kill App',
    summary: 'Kill {appId}',
    help: 'Terminates the running app.',
    props: [appIdProp],
    async run(ctx, p) {
      const ok = await needDriver(ctx).terminateApp(p.appId);
      return ok === false ? 'App was not running' : undefined;
    },
  },
  {
    id: 'uninstallApp',
    label: 'Uninstall App',
    summary: 'Uninstall {appId}',
    help: 'Removes the app from the device.',
    props: [appIdProp],
    async run(ctx, p) {
      const ok = await needDriver(ctx).removeApp(p.appId);
      return ok === false ? 'App was not installed' : undefined;
    },
  },
  {
    id: 'takeScreenshot',
    label: 'Take Screenshot',
    summary: 'Take screenshot {fileName}',
    help: 'Saves a PNG of the current screen into this run\'s screenshot folder.',
    props: [{key: 'fileName', label: 'File Name (optional)', type: 'text',
      help: 'Name of the PNG file. Defaults to screenshot-<timestamp>.png.'}],
    async run(ctx, p) {
      const name = path.basename(String(p.fileName || '').trim()) || `screenshot-${Date.now()}`;
      return saveScreenshot(ctx, name);
    },
  },
  {
    id: 'deviceAction',
    label: 'Device Action',
    summary: 'Device action: {action}',
    help: 'Presses a device button or changes device state. Back, Recent Apps and Enter are Android only.',
    props: [{key: 'action', label: 'Action', type: 'select', default: 'Back',
      options: ['Back', 'Home', 'Recent Apps', 'Enter', 'Hide Keyboard', 'Lock', 'Unlock', 'Landscape', 'Portrait'],
      help: 'The action to perform.',
      optionHelp: {
        'Back': 'Presses the Back button. Android only.',
        'Home': 'Presses the Home button (Android and iOS).',
        'Recent Apps': 'Opens the recent apps / app switcher screen. Android only.',
        'Enter': 'Presses the Enter key. Android only.',
        'Hide Keyboard': 'Dismisses the on-screen keyboard if it is showing.',
        'Lock': 'Locks the device screen.',
        'Unlock': 'Unlocks the device screen.',
        'Landscape': 'Rotates the screen to landscape orientation.',
        'Portrait': 'Rotates the screen to portrait orientation.',
      }}],
    async run(ctx, p) {
      const driver = needDriver(ctx);
      const android = ctx.platform !== 'iOS';
      const key = (keycode) => driver.execute('mobile: pressKey', {keycode});
      const androidOnly = () => { if (!android) throw new Error(`"${p.action}" is only supported on Android`); };
      switch (p.action) {
        case 'Back': androidOnly(); return key(4);
        case 'Recent Apps': androidOnly(); return key(187);
        case 'Enter': androidOnly(); return key(66);
        case 'Home':
          return android ? key(3) : driver.execute('mobile: pressButton', {name: 'home'});
        case 'Hide Keyboard': return driver.hideKeyboard();
        case 'Lock': return driver.lock();
        case 'Unlock': return driver.unlock();
        case 'Landscape': return driver.setOrientation('LANDSCAPE');
        case 'Portrait': return driver.setOrientation('PORTRAIT');
        default: throw new Error(`Unknown action "${p.action}"`);
      }
    },
  },
];

async function saveScreenshot(ctx, name) {
  const driver = needDriver(ctx);
  const b64 = await driver.takeScreenshot();
  fs.mkdirSync(ctx.shotDir, {recursive: true});
  const file = path.join(ctx.shotDir, /\.png$/i.test(name) ? name : name + '.png');
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
  return `Screenshot saved: ${file}`;
}

const byId = Object.fromEntries(COMMANDS.map((c) => [c.id, c]));

// Defaults applied, required properties checked. Values are always strings.
function resolveProps(cmd, given) {
  const out = {};
  for (const def of cmd.props) {
    const v = given && given[def.key] !== undefined ? String(given[def.key]) : (def.default || '');
    if (def.required && !v.trim()) throw new Error(`"${def.label}" is required`);
    out[def.key] = v;
  }
  return out;
}

// {key} or {key|fallback text when empty}
const fill = (tpl, p) => tpl.replace(/\{(\w+)(?:\|([^}]*))?\}/g, (_, k, d) => (p[k] && p[k].trim() ? p[k] : (d || '…')));

// JSON-safe view for the UI (no functions).
const meta = () => COMMANDS.map(({run, ...rest}) => rest);

module.exports = {COMMANDS, byId, resolveProps, fill, meta, saveScreenshot};
