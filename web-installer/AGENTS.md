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

## The lamp designer — `designer/` (#1144)

Served at `<site>/designer/`: a static page (ES modules, no build, no third-party script) that draws a
custom lamp. `designer-logic.js` is DOM-free and holds shapes, hints and limits; `designer.js` is the
wiring. Embedded by the lamp's setup page it speaks the
[designer protocol](../docs/subsystems/web-ui.md#designer-protocol); opened directly it offers a board
picker, import/export and keeps the drawing in `localStorage`. Every phone browser in use and the
lamps already in the field load it from the site, so it must keep working with older firmware's page.

- `custom-lamp-logic.js` here only re-exports `data/js/custom-lamp-logic.js` for tests and local
  serving; `assemble_site.py` puts the real file in its place.
- Saved file: the firmware's [custom model](../docs/subsystems/geometry.md#custom-model) JSON. Each
  strip may carry a private `designer` key listing its shapes in wiring order:
  `["l",x,y,turn,ledsPerMetre,reversed,leds]`, `["a",…,leds,arcDegrees]`, `["r",…,across,up]`,
  `["m",…,columns,rows,rowSpacingMm]`, or `["s"]` for the next segment as it is. It is used only if it
  regenerates exactly the strip's `segs`, and is left out when it would not fit in 4096 bytes.
- LED type, supply voltage and LEDs per pixel (#1158) are set for the whole lamp, and shown only when the lamp's
  `load.board` lists `types`. Shapes count pixels and hints store pixels per metre; the field shows the reel's LEDs
  per metre (that times `group`). Changing `group` keeps both numbers, so shapes change size.
- `layout` is `surface` for a matrix, or LEDs in at least 8 of the 9 inner cells of a 5x5 grid over their
  bounding box, else `perimeter`.
- Board table (opened directly) and the files it writes are held to the firmware by
  `test/test_native_suite/test_designer_fixtures.cpp`; regenerate the fixtures with
  `WRITE_FIXTURES=1 node --test test/js/designer-logic.test.js`.

## Build & deploy

- `esp-web-tools` is loaded at an **exact pinned version**, never `@latest` —
  an upstream change would silently alter how strangers flash boards.
- `build-scripts/assemble_site.py` assembles the deployable site: this tree +
  the released boot parts + `css/common.css` and `custom-lamp-logic.js` copied out of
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
