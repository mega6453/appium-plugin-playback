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

// ---- gestures -------------------------------------------------------------

const DIRECTIONS = ['Up', 'Down', 'Left', 'Right'];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const num = (v, name) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
};

// Optional target: an element (strategy + locator) or screen coordinates (x, y).
// prefix '' -> strategy/locator/x/y ; 'from' -> fromStrategy/fromLocator/fromX/fromY
function pointProps(prefix, what) {
  const k = (n) => (prefix ? prefix + cap(n) : n);
  return [
    {key: k('strategy'), label: `${what} Locator Strategy`, type: 'select', options: STRATEGIES, default: 'accessibility id',
      help: 'How to find the element. Ignored when the locator is empty.'},
    {key: k('locator'), label: `${what} Locator (optional)`, type: 'text',
      help: `Element to use as the ${what.toLowerCase()} point (its center). Leave empty to use X / Y instead.`},
    {key: k('x'), label: `${what} X (optional)`, type: 'number', help: 'Horizontal pixel position. Used only when the locator is empty.'},
    {key: k('y'), label: `${what} Y (optional)`, type: 'number', help: 'Vertical pixel position. Used only when the locator is empty.'},
  ];
}

// Pre-run check: an element locator, or both X and Y, must be given.
function checkPoint(p, prefix, what) {
  const k = (n) => (prefix ? prefix + cap(n) : n);
  const has = (key) => String(p[key] === undefined ? '' : p[key]).trim() !== '';
  if (has(k('locator'))) return;
  if (!has(k('x')) || !has(k('y'))) throw new Error(`${what}: give a Locator, or both X and Y`);
  num(p[k('x')], `${what} X`);
  num(p[k('y')], `${what} Y`);
}

async function resolvePoint(ctx, p, prefix, what) {
  const k = (n) => (prefix ? prefix + cap(n) : n);
  const driver = needDriver(ctx);
  if (p[k('locator')] && p[k('locator')].trim()) {
    const id = await waitForElement(ctx, {strategy: p[k('strategy')], locator: p[k('locator')], timeout: p.timeout});
    const r = await driver.getElementRect(id);
    return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)};
  }
  if (!String(p[k('x')]).trim() || !String(p[k('y')]).trim()) {
    throw new Error(`${what}: give a locator, or both X and Y`);
  }
  return {x: Math.round(num(p[k('x')], `${what} X`)), y: Math.round(num(p[k('y')], `${what} Y`))};
}

const touch = (actions) => ({type: 'pointer', id: 'finger1', parameters: {pointerType: 'touch'}, actions});
async function perform(driver, actions) {
  await driver.performActions([touch(actions)]);
  await driver.releaseActions();
}
const tapActions = (pt) => [
  {type: 'pointerMove', duration: 0, x: pt.x, y: pt.y},
  {type: 'pointerDown', button: 0},
  {type: 'pause', duration: 50},
  {type: 'pointerUp', button: 0},
];

// Area to swipe inside: an element's rect when a locator is given, otherwise the whole screen.
async function swipeArea(ctx, p) {
  const driver = needDriver(ctx);
  if (p.locator && p.locator.trim()) {
    const id = await waitForElement(ctx, p);
    return driver.getElementRect(id);
  }
  const w = await driver.getWindowRect();
  return {x: 0, y: 0, width: w.width, height: w.height};
}

// One swipe inside rect. `direction` is the way the finger moves; percent is of the area's length on that axis.
async function swipeOnce(driver, rect, direction, percent, durationMs) {
  const horizontal = direction === 'Left' || direction === 'Right';
  const sign = direction === 'Down' || direction === 'Right' ? 1 : -1;
  const len = (horizontal ? rect.width : rect.height) * (percent / 100);
  const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  const half = len / 2;
  const from = horizontal ? {x: cx - sign * half, y: cy} : {x: cx, y: cy - sign * half};
  const to = horizontal ? {x: cx + sign * half, y: cy} : {x: cx, y: cy + sign * half};
  await perform(driver, [
    {type: 'pointerMove', duration: 0, x: Math.round(from.x), y: Math.round(from.y)},
    {type: 'pointerDown', button: 0},
    {type: 'pointerMove', duration: durationMs, x: Math.round(to.x), y: Math.round(to.y)},
    {type: 'pointerUp', button: 0},
  ]);
}

function checkSwipe(p) {
  const percent = num(p.percent, 'Distance');
  if (!(percent > 0 && percent <= 100)) throw new Error('Distance must be between 1 and 100');
  const duration = num(p.duration, 'Duration');
  if (!(duration >= 0)) throw new Error('Duration must be 0 or more');
  return {percent, duration};
}

const swipeProps = [
  {key: 'direction', label: 'Direction', type: 'select', options: DIRECTIONS, default: 'Up',
    help: 'Direction the finger moves. To scroll a list further down, swipe Up.'},
  {key: 'percent', label: 'Distance (%)', type: 'number', default: '50',
    help: 'How far to swipe, as a percentage of the screen (or element) length. 1 to 100.'},
  {key: 'duration', label: 'Duration (ms)', type: 'number', default: '500',
    help: 'How long the swipe takes. Shorter is faster and may fling the content.'},
];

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
    id: 'clearText',
    label: 'Clear Text',
    summary: 'Clear text in {locator}',
    help: 'Finds an input element and empties it.',
    props: [...locatorProps, timeoutProp],
    async run(ctx, p) {
      const id = await waitForElement(ctx, p);
      await ctx.driver.elementClear(id);
    },
  },
  {
    id: 'swipe',
    label: 'Swipe / Scroll',
    summary: 'Swipe {direction} {percent}%',
    help: 'Swipes on the screen, or inside an element if a locator is given (useful for scrolling a specific list or carousel).',
    props: [
      ...swipeProps,
      {key: 'strategy', label: 'Area Locator Strategy', type: 'select', options: STRATEGIES, default: 'accessibility id',
        help: 'How to find the area element. Ignored when the locator is empty.'},
      {key: 'locator', label: 'Area Locator (optional)', type: 'text',
        help: 'Element to swipe inside. Leave empty to swipe across the whole screen.'},
      timeoutProp,
    ],
    async run(ctx, p) {
      const {percent, duration} = checkSwipe(p);
      const rect = await swipeArea(ctx, p);
      await swipeOnce(ctx.driver, rect, p.direction, percent, duration);
    },
  },
  {
    id: 'scrollToElement',
    label: 'Scroll to Element',
    summary: 'Scroll {direction} until {locator} is visible',
    help: 'Swipes repeatedly until the element is visible, then optionally taps it. Fails if it is still not visible after the maximum number of swipes.',
    props: [
      ...locatorProps,
      ...swipeProps,
      {key: 'maxSwipes', label: 'Max Swipes', type: 'number', default: '10',
        help: 'Give up after this many swipes.'},
      {key: 'areaStrategy', label: 'Area Locator Strategy', type: 'select', options: STRATEGIES, default: 'accessibility id',
        help: 'How to find the scrollable area. Ignored when the area locator is empty.'},
      {key: 'areaLocator', label: 'Area Locator (optional)', type: 'text',
        help: 'Element to swipe inside (e.g. the list). Leave empty to swipe across the whole screen.'},
      {key: 'click', label: 'Click When Found', type: 'select', options: ['No', 'Yes'], default: 'No',
        help: 'Tap the element once it is visible.'},
    ],
    async run(ctx, p) {
      const driver = needDriver(ctx);
      const {percent, duration} = checkSwipe(p);
      const max = Math.floor(num(p.maxSwipes, 'Max Swipes'));
      if (!(max >= 0) || max > 200) throw new Error('Max Swipes must be between 0 and 200');
      const area = {strategy: p.areaStrategy, locator: p.areaLocator, timeout: '10'};
      for (let swipes = 0; ; swipes++) {
        const r = await findOnce(driver, p);
        if (r.id && await isDisplayed(driver, r.id)) {
          if (p.click === 'Yes') await driver.elementClick(r.id);
          return swipes ? `Found after ${swipes} swipe${swipes === 1 ? '' : 's'}` : 'Already visible';
        }
        if (swipes >= max) throw new Error(`Element not visible after ${max} swipes (${p.strategy}: ${p.locator})`);
        await swipeOnce(driver, await swipeArea(ctx, area), p.direction, percent, duration);
        await sleep(300);
      }
    },
  },
  {
    id: 'longPress',
    label: 'Long Press',
    summary: 'Long press {locator|at ({x}, {y})}',
    help: 'Presses and holds an element (its center) or a screen point.',
    validate: (p) => checkPoint(p, '', 'Target'),
    props: [
      ...pointProps('', 'Target'),
      {key: 'holdMs', label: 'Hold (ms)', type: 'number', default: '1000', help: 'How long to hold before releasing.'},
      timeoutProp,
    ],
    async run(ctx, p) {
      const hold = num(p.holdMs, 'Hold');
      if (!(hold >= 0)) throw new Error('Hold must be 0 or more');
      const pt = await resolvePoint(ctx, p, '', 'Target');
      // iOS: W3C press+pause is often treated as a plain tap, so use WDA's native touch-and-hold.
      if (ctx.platform === 'iOS') {
        await ctx.driver.execute('mobile: touchAndHold', {x: pt.x, y: pt.y, duration: hold / 1000});
        return;
      }
      await perform(needDriver(ctx), [
        {type: 'pointerMove', duration: 0, x: pt.x, y: pt.y},
        {type: 'pointerDown', button: 0},
        {type: 'pause', duration: hold},
        {type: 'pointerUp', button: 0},
      ]);
    },
  },
  {
    id: 'doubleTap',
    label: 'Double Tap',
    summary: 'Double tap {locator|at ({x}, {y})}',
    help: 'Taps an element (its center) or a screen point twice in quick succession.',
    validate: (p) => checkPoint(p, '', 'Target'),
    props: [...pointProps('', 'Target'), timeoutProp],
    async run(ctx, p) {
      const pt = await resolvePoint(ctx, p, '', 'Target');
      if (ctx.platform === 'iOS') {
        await ctx.driver.execute('mobile: doubleTap', {x: pt.x, y: pt.y});
        return;
      }
      await perform(needDriver(ctx), [
        ...tapActions(pt),
        {type: 'pause', duration: 80},
        {type: 'pointerDown', button: 0},
        {type: 'pause', duration: 50},
        {type: 'pointerUp', button: 0},
      ]);
    },
  },
  {
    id: 'dragAndDrop',
    label: 'Drag and Drop',
    summary: 'Drag {fromLocator|({fromX}, {fromY})} to {toLocator|({toX}, {toY})}',
    help: 'Presses on the source (element center or point), drags to the target, and releases.',
    validate: (p) => { checkPoint(p, 'from', 'Source'); checkPoint(p, 'to', 'Target'); },
    props: [
      ...pointProps('from', 'Source'),
      ...pointProps('to', 'Target'),
      {key: 'holdMs', label: 'Pick-up Hold (ms)', type: 'number', default: '500',
        help: 'How long to hold the source before dragging. Many apps need a press-and-hold before an item can be moved.'},
      {key: 'duration', label: 'Drag Duration (ms)', type: 'number', default: '800', help: 'How long the drag itself takes.'},
      timeoutProp,
    ],
    async run(ctx, p) {
      const hold = num(p.holdMs, 'Pick-up Hold');
      const dur = num(p.duration, 'Drag Duration');
      if (!(hold >= 0) || !(dur >= 0)) throw new Error('Hold and duration must be 0 or more');
      const a = await resolvePoint(ctx, p, 'from', 'Source');
      const b = await resolvePoint(ctx, p, 'to', 'Target');
      // iOS: press-and-hold then drag is a native WDA gesture; velocity is derived from the drag duration.
      if (ctx.platform === 'iOS') {
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        await ctx.driver.execute('mobile: dragFromToWithVelocity', {
          fromX: a.x, fromY: a.y, toX: b.x, toY: b.y,
          pressDuration: hold / 1000,
          holdDuration: 0.3,
          velocity: Math.max(50, Math.round(dist / Math.max(dur / 1000, 0.1))),
        });
        return;
      }
      await perform(needDriver(ctx), [
        {type: 'pointerMove', duration: 0, x: a.x, y: a.y},
        {type: 'pointerDown', button: 0},
        {type: 'pause', duration: hold},
        {type: 'pointerMove', duration: dur, x: b.x, y: b.y},
        {type: 'pointerUp', button: 0},
      ]);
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
  if (cmd.validate) cmd.validate(out);
  return out;
}

// {key} or {key|fallback text when empty}
// The fallback may itself contain {key} placeholders, e.g. {locator|({x}, {y})}.
const fill = (tpl, p) => tpl.replace(/\{(\w+)(?:\|((?:[^{}]|\{\w+\})*))?\}/g, (_, k, d) => (p[k] && p[k].trim() ? p[k] : (d ? fill(d, p) : '…')));

// JSON-safe view for the UI (no functions).
const meta = () => COMMANDS.map(({run, validate, ...rest}) => rest);

module.exports = {COMMANDS, byId, resolveProps, fill, meta, saveScreenshot};
