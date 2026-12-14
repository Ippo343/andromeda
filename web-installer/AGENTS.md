# `web-installer/` — browser firmware flasher

The source for `https://ippo343.github.io/andromeda/` — flashes a board over
Web Serial (desktop Chrome / Edge / Opera) with no toolchain, using
[ESP Web Tools](https://esphome.github.io/esp-web-tools/). Always serves the
newest **stable** release by default, with a link to the previous stable release
when available. When the site carries a `dev/` slot (a pre-release has been
published), a checkbox on the page switches the install button to the newest
**pre-release** instead. Each choice has its own manifest and same-origin flash
parts.

## Layout — same logic/wiring split as `data/`

| wiring (`*.js`, untested) | logic (`*-logic.js`, unit-tested) | purpose |
|---|---|---|
| `installer.js` | `installer-logic.js` | fetch `version.json` (and `dev/version.json` for the pre-release toggle), render the page, run ESP Web Tools |
| `model-select.js` | `model-select-logic.js` | post-flash "set model" step — sends a `MODEL` command over the same serial link right after flashing (#105/#187) |
| `console.js` | `console-logic.js` | recovery console drawer — read back a device's `.local` addresses over USB when nothing else worked (#135) |
| `serial.js` | — | shared Web Serial helpers for the two post-flash steps |
| — | `wifi-provision-logic.js` | the optional WiFi-provisioning step's DOM-free logic (#245) — builds the `wifi_credentials` line and parses the ack / `wifi_result` reply. The wiring lives inside `model-select.js` (there is no `wifi-provision.js`), which sends credentials on the same already-open port *before* the `model`/`reboot` commands. |
| `models.js` | — | the model list the "set model" step offers — a hand-maintained mirror of `include/geometry/model_config.h`, guarded by `test/test_native_suite/test_installer_model_list.cpp` |

`*-logic.test.js` files live in [`../test/js/`](../test/js/); run with
`npm run test:web`.

## Build & deploy

- `esp-web-tools` is loaded at an **exact pinned version**, never `@latest` —
  an upstream change would silently alter how strangers flash boards.
- `build-scripts/assemble_site.py` assembles the deployable site: this tree +
  the released boot parts + `css/common.css` copied out of
  `data/` (so the installer matches the on-device UI).
- `tools/release-local.ps1` syncs these sources into the release repo
  (`Ippo343/andromeda`) as part of a publish; that repo's `pages.yml` runs
  `assemble_site.py` against the two highest distinct stable version codes and
  deploys to GitHub Pages.
- The pipeline (offset validation, manifest shape, styling) is exercised twice:
  by `tools/release-local.ps1` before every release, and by `test.yml`'s
  `web-installer-assemble` job when the Linux toolchain canary is dispatched —
  no release needed, and nothing depends on CI having run.

Full chain: [`../docs/subsystems/ota.md`](../docs/subsystems/ota.md).
