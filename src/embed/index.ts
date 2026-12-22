/**
 * Public entrypoint for embedding Auspice via a single imperative `render()`
 * function. See `docs/advanced-functionality/embed.md`.
 *
 * This module is the entry for a browser-importable ESM build (see
 * `webpack.embed.config.cjs`): all JS dependencies are bundled in, so a host
 * page can `import { render } from "./auspice.js"` over a relative path with no
 * bundler and no import map. All CSS, both imported here and by the panel
 * components, is extracted into a separate `auspice.css` which the host page
 * loads itself (typically wrapped in `@scope`), so importing the JS has no
 * styling side effects.
 */
/* Our browser targets ("cover 95%") cause babel to down-level async/await to
 * regenerator, which needs this runtime global. The standard app pulls it in via
 * `src/index.js`; the self-contained embed bundle must provide it itself. */
import "regenerator-runtime/runtime";

/* Stylesheets, in the same cascade order as the app (`src/index.js`). The
 * app's page-level `global.css` is deliberately not imported: `embed.css` holds
 * rewrites of the parts of it the embed needs, so it takes `global.css`'s place
 * at the front. `browserCompatability.css` (normalize.css) is shared: its
 * element rules give the panels the same baseline as in the app, e.g.
 * `button { color: inherit; font: inherit }`, which the tip-click panel's
 * mutation table relies on for its white button text. */
import "./embed.css";
import "../css/main.css";
import "../css/browserCompatability.css";

export { render } from "./render";
export type { RenderData, RenderOptions, RenderHandle } from "./render";
