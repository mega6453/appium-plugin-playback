# appium-plugin-playback

An [Appium](https://appium.io) 3 plugin that **plays back scripts recorded in Appium Inspector**.

Appium Inspector's recorder gives you code, but no way to run it again. This plugin adds a page to
your Appium server where you paste the recorded **JS - WebdriverIO** script and click **Run**. It
connects to the Appium server it is running in and executes the script, with live output.

![Appium Playback page](https://raw.githubusercontent.com/mega6453/appium-plugin-playback/main/docs/screenshot.png)

## Features

- Paste a recorded script and run it against the local Appium server
- **Repeat** the run N times (no upper limit), with a live `x / y completed` counter
- **Delay** (seconds) between repeats
- **Stop on failure** or keep going and get a pass/fail summary
- **Reuse session**: create the Appium session once and repeat only the steps
- **Stop** button that ends the run and deletes the Appium session
- Optional **Appium URL** and **capabilities override**, so one script can target another server or device
- Works with both recorder formats: ES module (`import {remote} from 'webdriverio'`, webdriverio ≥ 9.7
  exports) and CommonJS (`require("webdriverio")`)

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

Then open <http://127.0.0.1:4723/playback>.

## Usage

1. In Appium Inspector, record your steps and pick **JS - WebdriverIO** in the code dropdown.
2. Copy the code and paste it into the **Script** box on the playback page.
3. Optionally set **Repeat**, **Delay (s)**, and whether to **reuse session**.
4. Click **Run** (or press Ctrl+Enter). Watch the output; click **Stop** to cancel.

### Using it together with other plugins

Appium only honours the **last** `--use-plugins` flag. To run several plugins, pass one combined flag:

```
appium --use-plugins=inspector,playback
```

Launchers that add their own `--use-plugins=...` flag after yours will override it.

### Log level

Unless your script sets `logLevel` in its `remote({...})` options, the plugin uses `warn`, so
webdriverio's per-command INFO trace is hidden. Add `logLevel: "info"` to the script to see it.

## Security

**This plugin executes whatever script is pasted into it.** Appium listens on all network
interfaces by default, so the plugin accepts requests only from the same machine, with a loopback
`Host` header and a same-origin `Origin` (this blocks other machines, other websites and DNS
rebinding). Set `APPIUM_PLAYBACK_ALLOW_REMOTE=1` to disable these checks. Do that only on a network
you fully trust.

## Notes and limitations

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

## Tested on

- Appium 3.6.0, Node 22, Windows 11, Android (UiAutomator2) device.
- The plugin route, ESM and CommonJS scripts, repeat, delay and reuse session were verified against
  a mock WebDriver server; the same playback engine was used on a real Android device.
- Not tested: iOS, macOS, Linux, Appium 2.

## License

[MIT](LICENSE)
