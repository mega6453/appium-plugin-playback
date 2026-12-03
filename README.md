# appium-plugin-playback

An Appium 3 plugin that serves a web page at `http://<appium-host>:<port>/playback`.
Paste the **JS - WebdriverIO** export from Appium Inspector's recorder, click **Run**, and the
script is played back against the Appium server. Options: repeat count, delay between repeats,
stop on failure, reuse one session across repeats, Appium URL / capabilities override.

## Install

From npm (once published):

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

Then open <http://127.0.0.1:4723/playback>. Use `--use-plugins=inspector,playback` to run it
together with the Inspector plugin. `--source=local` links the folder (no copy), so keep it in place.

The `npm install` step is required: a local install only links the folder and does not fetch the
plugin's dependencies (webdriverio).

## Security

The plugin executes whatever script is pasted, and Appium listens on all interfaces by default.
Requests are therefore accepted only from the same machine, with a loopback `Host` header and a
same-origin `Origin`. Set `APPIUM_PLAYBACK_ALLOW_REMOTE=1` to disable these checks (not advised).

## Notes

- Reuse session needs the recorder shape: `async function main()` called last as `main()` /
  `main().catch(...)`, with `import {remote} from 'webdriverio'` or `require("webdriverio")`.
- Scripts run in a child process; Stop deletes the Appium session, then ends the process.
- Temporary run files are written to `.runs/` inside the plugin folder.
