# appium-plugin-playback

An [Appium](https://appium.io) 3 plugin that adds two ways to run mobile tests from a web page on your
Appium server, with live output and no extra tooling:

1. **Script Playback**: paste a script recorded in Appium Inspector and run it again, as many times as you like.
2. **Step Runner**: build a test from ready-made steps (tap, type, swipe, wait, launch app...) without writing any code.

Both pages connect to the Appium server they are running in.

| Feature | Page | Use it when |
|---|---|---|
| Script Playback | `http://127.0.0.1:4723/playback` | You already have a recorded **JS - WebdriverIO** script and want to replay it |
| Step Runner | `http://127.0.0.1:4723/playback/runner` | You want to compose a test from steps, save it as a file and re-run it |

## Install

> **Do not use `npm i appium-plugin-playback`**, even though the npm page shows it. This is an
> Appium plugin, so install it with the `appium plugin` command below. A plain `npm i` only drops
> the package into a folder, and Appium will not know about it.

From npm:

```
appium plugin install --source=npm appium-plugin-playback
appium --use-plugins=playback
```

From source: Appium's installer cannot handle spaces in the path, so keep the plugin in a folder
without spaces.

```
cd C:\appium-plugins\appium-plugin-playback
npm install --omit=dev --legacy-peer-deps
appium plugin install --source=local C:\appium-plugins\appium-plugin-playback
appium --use-plugins=playback
```

The `npm install` step is required: a local install only links the folder and does not fetch the
plugin's dependencies (webdriverio). `--source=local` links the folder (no copy), so keep it in place.

Then open the page for the feature you want (see the table above).

### Using it together with other plugins

Appium only honours the **last** `--use-plugins` flag. To run several plugins, pass one combined flag:

```
appium --use-plugins=inspector,playback
```

Launchers that add their own `--use-plugins=...` flag after yours will override it.

---

## 1. Script Playback

Appium Inspector's recorder gives you code, but no way to run it again. Script Playback adds a page
where you paste the recorded **JS - WebdriverIO** script and click **Run**. It executes the script
against the Appium server, with live output.

![Appium Playback page](https://raw.githubusercontent.com/mega6453/appium-plugin-playback/main/docs/screenshot.png)

### Features

- Paste a recorded script and run it against the local Appium server
- **Repeat** the run N times (no upper limit), with a live `x / y completed` counter
- **Delay** (seconds) between repeats
- **Stop on failure** or keep going and get a pass/fail summary
- **Reuse session**: create the Appium session once and repeat only the steps
- **Stop** button that ends the run and deletes the Appium session
- Optional **Appium URL** and **capabilities override**, so one script can target another server or device
- Works with both recorder formats: ES module (`import {remote} from 'webdriverio'`, webdriverio ≥ 9.7
  exports) and CommonJS (`require("webdriverio")`)

### Usage

1. In Appium Inspector, record your steps and pick **JS - WebdriverIO** in the code dropdown.
2. Copy the code and paste it into the **Script** box on the playback page.
3. Optionally set **Repeat**, **Delay (s)**, and whether to **reuse session**.
4. Click **Run** (or press Ctrl+Enter). Watch the output; click **Stop** to cancel.

### Log level

Unless your script sets `logLevel` in its `remote({...})` options, the plugin uses `warn`, so
webdriverio's per-command INFO trace is hidden. Add `logLevel: "info"` to the script to see it.

### Notes and limitations

- **Reuse session** needs the recorder shape: an `async function main()` called last as `main()` or
  `main().catch(...)`, with `import {remote} from 'webdriverio'` or `require("webdriverio")`. Other
  shapes fall back to a new session per iteration and show a warning. Code outside `main()` runs
  once, not per iteration, and the app stays wherever the previous iteration left it.
- Other import styles (`import * as wdio ...`, default imports) run unmodified, so the URL and
  capabilities overrides and reuse session do not apply to them.
- Without reuse session, a recorder script ends with `main().catch(console.log)`, which swallows
  errors, so a failing step can still count as passed. With reuse session, a thrown error is
  counted as a failure.
- Only one script runs at a time. Scripts run in a child process; temporary files go to `.runs/`
  inside the plugin folder.
- The bundled webdriverio is v8. Commands that exist only in v9 are not available.
- Only the JS - WebdriverIO export is supported (not Python, Java, .NET, Ruby or Robot Framework).

---

## 2. Step Runner

The Step Runner lets you build a test from a list of steps instead of writing code. Each step is a
command with a few properties, shown in a table on the right; a help box explains the selected
property (and, for dropdowns such as Device Action, the selected option). Steps are plain data
checked against the command list, so no user code is executed.

### Features

- **Add** a command, fill in its properties, and reorder steps with ▲ / ▼
- **Untick** a step to skip it without deleting it
- **Save Script** / **Load Script**: keep tests as JSON files and share them
- **Run Once**, or **Repeat Count** with **Delay (s)** between repeats and **stop on failure**
- Live execution log with a `x / y completed` counter and a **Stop** button
- **Take Screenshot after every step**: PNGs go to `.runs/screenshots/` in the plugin folder
- Steps are checked **before the run starts**: a missing required field, or a gesture with no
  locator and no X / Y, is reported with its step number and nothing runs
- Optional **Appium URL**, so a test can target another server

### Usage

1. Open the Step Runner page and add **Set Device** as the first step. Choose the platform and,
   optionally, a device name or UDID. Every run creates its own Appium session and ends it when the run finishes.
2. Add more steps, for example Launch App, Click Element, Send Text, Swipe / Scroll.
3. Select a step to edit its properties.
4. Click **Run Once** (or set a repeat count). Watch the log; click **Stop** to cancel.

### Commands

| Group | Commands |
|---|---|
| Session | Set Device |
| Tap and type | Click Element, Click on coordinates, Send Text, Send Text With Random Values, Send Text Without Element, Clear Text |
| Gestures | Swipe / Scroll, Scroll to Element, Long Press, Double Tap, Drag and Drop |
| Waiting | Wait for element visible, Wait for element to vanish, Sleep |
| App and device | Install App, Launch App (optional fresh launch), Kill App, Uninstall App, Take Screenshot, Device Action (Back, Home, Recent Apps, Enter, Hide Keyboard, Lock, Unlock, Landscape, Portrait) |

Elements are found with an accessibility id, id, XPath, class name, Android UiAutomator, or iOS
predicate string / class chain.

### Notes on the gestures

- **Swipe direction** is the way the finger moves, so swipe **Up** to scroll a list further down.
- **Swipe / Scroll** works across the whole screen, or inside an element if you give an area locator.
- **Scroll to Element** swipes until the target is visible, up to **Max Swipes**, and can tap it once found.
- **Long Press**, **Double Tap** and **Drag and Drop** take either an element locator (its center) or X / Y pixels.
- On Android these use W3C touch actions. On iOS they use WebDriverAgent's native gestures
  (touch and hold, double tap, drag with press duration).
- Drag and Drop has a **Pick-up Hold** (how long to press the source first) and a **Drag Duration**.
  On the iOS home screen, try a hold of about 1500 ms and a duration of about 1200 ms.
- Back, Recent Apps and Enter are Android only.

### Notes and limitations

- Only one run at a time, shared with Script Playback.
- Run output and screenshots are kept under `.runs/` inside the plugin folder.

---

## Security

**This plugin executes whatever script is pasted into Script Playback.** Appium listens on all network
interfaces by default, so the plugin accepts requests only from the same machine, with a loopback
`Host` header and a same-origin `Origin` (this blocks other machines, other websites and DNS
rebinding). Set `APPIUM_PLAYBACK_ALLOW_REMOTE=1` to disable these checks. Do that only on a network
you fully trust.

## License

[MIT](LICENSE)
