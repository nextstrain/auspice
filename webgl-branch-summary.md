# `webgl` branch — reviewer's summary

This branch adds a second way to draw the phylogenetic tree. The existing SVG renderer makes one DOM element per branch and tip. The new WebGL2 renderer draws **branches, tips and confidence intervals** onto a `<canvas>` with the GPU. Everything else stays SVG: axes, grid, labels, streams, vaccines, regression, the measurements crosshair and the hover highlight. Those SVG pieces are layered in front of and behind the canvas.

Commits covered (oldest first; the bundlesize bump `79cbb85c` is skipped):

| # | Commit | Summary |
|---|--------|---------|
| 1 | `797814e6` | The renderer itself: shaders, GPU buffers, CPU hit-testing (self-contained, not wired in) |
| 2 | `7bfe6891` | Wiring it into PhyloTree / TreeComponent, DOM layering, SVG fallback |
| 3 | `0d0242c3` | "Download SVG" still works when the tree is on a canvas |
| 4 | `699d4d14` | Animated transitions for big trees + layout morphing |
| 5 | `271767f3` | Branch (clade) labels move with the morph rather than vanishing |

---

## Part 0 — WebGL as it is used in this branch

### The mental model: retained DOM vs. "paint everything every frame"

SVG is a *retained* model. You create a `<path>` per branch, and the browser keeps it, paints it, hit-tests it for mouse events and re-paints it when you change an attribute. With 100k+ tips the cost comes from the DOM itself: creating elements, style/layout, and d3 transitions interpolating attributes on each element.

WebGL is *immediate*. You hand the GPU some arrays of numbers and a small program, and say "draw N of these". The GPU writes pixels into the canvas, and that is all. The browser does not know there are "branches" in there, so:

* To change anything, you update the numbers and **redraw the whole canvas**. That is fast: one draw call can render hundreds of thousands of shapes.
* There are **no mouse events per shape**. The code has to work out what is under the cursor itself (see `hitTest.ts`).
* There is **no SVG to serialize** for "Download SVG". Commit 3 regenerates one.

### The pieces of WebGL2 this branch uses

**Context.** `canvas.getContext("webgl2", {...})` returns a `WebGL2RenderingContext` (`gl`), and every call goes through it. The branch asks for `alpha: true` (the canvas is transparent so the SVG behind it shows through), `premultipliedAlpha: true`, `antialias: false` (it does its own anti-aliasing, see below) and no depth/stencil buffers (it's 2-D; draw order decides what is on top).

**Shaders (GLSL ES 3.00).** These are two small programs, written in a C-like language and compiled at runtime by the driver (`compileProgram` in `shaders.ts`):

* The **vertex shader** runs once per *vertex*. It outputs where that vertex lands on screen (`gl_Position`) plus any values to pass on.
* The GPU then *rasterizes* the triangles, working out which pixels they cover.
* The **fragment shader** runs once per covered *pixel*. It outputs that pixel's colour (`fragColor`) or `discard`s it.

A vertex shader + fragment shader pair, linked together, is a **program**. This branch has two:

* **segment program**: draws a thick line segment, used for branch stems, branch tees and confidence intervals.
* **tip program**: draws a filled, stroked circle.

**Buffers, attributes and VAOs.** Data reaches shaders through *buffers* (`gl.createBuffer`, called VBOs: vertex buffer objects), which are GPU-side copies of JS typed arrays (`Float32Array`, `Uint8Array`). An **attribute** (`layout(location = N) in vec2 a_p0;` in GLSL) says "read the next value of this input from that buffer, at this offset and stride" (`gl.vertexAttribPointer`). A **VAO** (vertex array object) records the whole set of attribute→buffer bindings so a draw only has to bind the VAO. Each "layer" class (`SegmentLayer`, `TipLayer`) in `renderer.ts` owns one VAO plus two VBOs:

* a `Float32Array` of geometry. For a segment that is `[x0, y0, x1, y1, strokeWidth, capStyle]` (6 floats = 24 bytes per segment). For a tip it is `[cx, cy, r]`.
* a `Uint8Array` of colours: RGBA bytes, which the GPU normalizes to 0..1 (`normalized = true`).

Data goes to the GPU with `gl.bufferData` (allocate/resize) and `gl.bufferSubData` (overwrite a range). The CPU-side typed array is kept as the master copy, so the code can patch a few entries and re-upload just that range.

**Uniforms.** These are per-draw constants that every vertex and pixel sees, e.g. `u_resolution` (canvas size in CSS px), `u_dpr` (device pixel ratio), `u_strokeWidth`, and later `u_alphaScale`. They are set with `gl.uniform1f` / `gl.uniform2f`.

**Instanced drawing.** This is the core trick. Every branch is drawn as a rectangle (2 triangles, 4 vertices). Rather than writing 4 vertices per branch, the branch stores **one shared "unit quad"** (`UNIT_QUAD`: corners at (±1, ±1)) and calls

```js
gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count)
```

which says "draw this 4-vertex quad `count` times". `gl.vertexAttribDivisor(loc, 1)` marks an attribute as *per-instance*: it advances once per copy of the quad, not once per vertex. So inside the vertex shader `a_corner` is one of the 4 quad corners, while `a_p0`, `a_p1`, `a_color` are the values for *this* branch. The shader stretches and rotates the unit quad to cover the branch. One draw call renders all stems, another all tips.

**Clip space.** WebGL wants positions in "normalized device coordinates" (NDC): −1..+1 in both axes, with +y pointing **up**. Auspice works in CSS pixels with +y pointing **down**. Each vertex shader converts:

```glsl
vec2 ndc = (pos / u_resolution) * 2.0 - 1.0;
ndc.y = -ndc.y;
```

So the GPU buffers hold the *same pixel coordinates* the SVG code computes (`d.xTip`, `d.yBase`, …). No new layout maths is introduced.

**Anti-aliasing with signed distance functions (SDFs).** The quad is drawn slightly larger than the shape. For each pixel, the fragment shader computes the *distance from that pixel to the edge of the ideal shape* (negative inside, positive outside), then turns that into a coverage value:

```glsl
float cov = clamp(0.5 - dist * u_dpr, 0.0, 1.0);
```

That gives a smooth 1-device-pixel edge, which is why the context is created with `antialias: false`. The segment shader has two SDFs: a *capsule* (round line caps, matching `stroke-linecap: round` on stems) and an *oriented box* (butt caps, used for rect-layout tees). The tip shader computes distance from the centre and blends fill → stroke across the stroke band. This matches SVG's centred stroke.

**Blending.** `gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)` with premultiplied colours (`rgb * alpha`) is standard "draw this on top" (source-over) compositing. With no depth test, **draw order is paint order**, and `render()` draws in the same order as the SVG groups: tees → stems → tips → confidence intervals.

**Device pixel ratio.** The canvas has a CSS size (`style.width/height`) and a *backing store* size (`canvas.width/height`). `resize()` sets the backing store to CSS size × `devicePixelRatio` (capped at 3), so lines are sharp on retina screens. `gl.viewport` maps NDC onto that backing store. Shaders work in CSS px and use `u_dpr` only for the anti-aliasing width.

**Scissor test.** SVG clips the tree with `clip-path="url(#treeClip)"`. The WebGL equivalent is `gl.scissor(x, y, w, h)`: pixels outside the rectangle are not written. WebGL's y-origin is the *bottom*, hence the `fbH - syBottom` flip in `render()`.

**Context loss.** The browser can take a WebGL context away (GPU reset, too many contexts, tab backgrounded on mobile). The renderer listens for `webglcontextlost` / `webglcontextrestored` and rebuilds its buffers. (Caveat for review: after a restore the programs, VBOs and VAOs are all invalid and need recreating, and `rebuildAll` does not do that.)

**Animation.** WebGL has no transitions. The branch drives its own `requestAnimationFrame` loop: each frame it interpolates (lerps) between a "start" and a "target" copy of the typed arrays, re-uploads them, and redraws.

---

## Commit 1 — `797814e6` Add WebGL2 instanced tree renderer, shaders, and spatial hit-tester

**What:** four new files under `src/components/tree/phyloTree/webgl/` and some type additions. Nothing calls this code yet, so the commit is self-contained.

### `shaders.ts`

The two programs described above.

*Segment vertex shader.* Its inputs are the corner, `a_p0`, `a_p1`, `a_widthCap = (strokeWidth, cap)` and `a_color`. It computes the segment's tangent and normal, then maps the unit-quad corner to a rectangle running from `p0 − endPad` to `p1 + endPad` along the segment and `±(halfWidth + aa)` across it. `endPad` is half the width for round caps and roughly zero for butt caps, plus `aa` (≈1 device px) of anti-aliasing slack. It passes the *local* coordinate (distance along the segment, distance across it) to the fragment shader. It also "culls" invisible instances by moving them off-screen (`gl_Position = vec4(2,2,2,1)`) when alpha or width is 0. **That is how visibility works everywhere in this renderer: hidden things stay in the buffers with alpha 0 or width 0.** Indices then stay stable.

*Segment fragment shader.* From the local coordinate it evaluates either the capsule SDF (round cap) or the box SDF (butt cap), converts that to coverage, and outputs a premultiplied colour.

*Tip shaders.* The quad is sized to `r + strokeWidth/2 + aa`. The fragment shader computes `outerAlpha` (inside the outer edge of the stroke) and `strokeMix` (how far into the stroke band this pixel is) and outputs `mix(fill, stroke, strokeMix)`.

`compileProgram()` is the usual compile/link boilerplate and throws with the driver's log on error.

### `colorParser.ts`

The GPU needs colours as RGBA bytes, but auspice's nodes carry CSS colour strings (`d.branchStroke`, `d.fill`, …). `parseCssColor()` hand-parses `#rgb`, `#rrggbb` and `rgb()/rgba()` (the common cases), falls back to `d3-color` for anything else, and caches results in a `Map` (cleared at 8192 entries). Colourings have few distinct colours, so the cache hit rate is high, and this keeps a 100k-node colour-by change cheap.

### `hitTest.ts` — `TreeHitIndex`

Hover and click have to be done by hand. The obvious approach, "loop over 200k nodes on every mousemove", is too slow, so this is a **uniform grid spatial index**:

* The canvas is divided into 24 × 24 px cells. Each cell has a bucket of tips and a bucket of branch segments whose (padded) extent touches it.
* Tips go into every cell their padded circle overlaps. Straight or short segments go into every cell of their bounding box. Long diagonal segments (unrooted, radial, scatter) are *sampled* along their length, so they don't fill a huge bounding box.
* `query(x, y)` looks only at the one cell under the cursor. First it checks tips, last-inserted first, so the top-most tip wins as in SVG paint order, with a small tolerance (`r + 1.5`). Then it checks branches, picking the closest segment within `halfWidth + 3` px. Tips beat branches because they're drawn on top.
* Clicks outside the clip rectangle return nothing.
* The index is **lazy**. Anything that moves or hides geometry calls `markDirty()`, and the rebuild happens on the next mouse query. Animations and colour-only changes therefore don't pay for it.

### `renderer.ts` — `WebGLTreeRenderer`

This is the core class (~1400 lines at this commit). Its structure:

* **Layers.** `SegmentLayer` × 3 (`teeLayer`, `stemLayer`, `confLayer`) and one `TipLayer`. Each owns a VAO, a geometry VBO and a colour VBO, plus CPU-side typed arrays. `ensureCapacity()` grows them by 1.25× (minimum 256) and re-allocates the GPU buffer.
* **Constructor.** Creates the context, uploads the unit quad, compiles both programs, looks up uniform locations, creates the four layers, and sets blending.
* **`rebuildBranches()`.** Rebuilds the stem and tee arrays from `tree.nodes`.
  * *Stems* get one slot per node, at index = position in `tree.nodes`. This fixed slot is what allows cheap partial updates later. Geometry comes from the same `xBase/yBase/xTip/yTip` the SVG path strings use, including the `stemOffset` trick in rect/radial layouts. Colour comes from `branchStroke`. Invisible stems get alpha 0.
  * *Tees* depend on the layout. **rect**: one butt-capped vertical segment per internal node, from `displayOrderRange[0]` to `[1]`. **radial**: SVG draws an elliptical arc (`A` path command), but the GPU only draws straight segments, so each arc is *tessellated* into 1–96 short round-capped segments (about one per 3.5 px of arc). It uses new `angleCBar1/2` values that commit 2 stores on each node in `radialLayout`. Two `Int32Array`s, `teeStart` and `teeSegCount`, map node index → range of tee slots. **unrooted/clock/scatter** have no tees.
* **`rebuildTips()`.** One slot per visible-layout tip with `[xTip, yTip, r]`. `r` is set to 0 when the tip is not `NODE_VISIBLE`, which culls it in the shader. Fill and stroke colours go into 8 bytes per tip.
* **`rebuildConfidence()`.** Only in rect layout with `num_date`. These are 0.5-alpha butt-capped segments of width `calcConfidenceWidth(d)`.
* **`applyIncrementalUpdate(opts)`.** This is the WebGL counterpart of `modifySVG`. The caller says *what* changed (tip XY / radius / colour / visibility, branch geometry / width / colour / visibility, confidences) and the renderer loops over nodes with `d.update === true`. That is the same flag the SVG path uses. It rewrites only those slots and tracks the min/max dirty index, so it can `bufferSubData` just that range. If `transitionTime > 0`, it instead copies the "before" arrays, writes the "after" arrays, and runs a rAF loop that lerps between them with cubic easing over `transitionTime`. If radial geometry changed, the tee tessellation may change size, so it does a full `rebuildBranches()` and (at this commit) does not animate.
* **Hover.** On hover, the highlighted (enlarged) tip and the emphasised-colour branch are **not** drawn in WebGL. The renderer adds a small `<g id="webglHover">` group (a `<circle>` and two `<path>`s) to the *foreground SVG* and moves it around. So the GPU buffers never change on hover.
* **Mouse handling.** `attachInteractionTarget(svg)` adds `mousemove`/`mouseleave`/`click` listeners to the foreground SVG. When the event target is the SVG itself, meaning the cursor is not over a real SVG element such as a label, the handler queries the hit index and calls the *existing* `tree.callbacks.onTipHover/onBranchHover/onTipClick/...`. So tooltips, selection and so on are untouched.
* **`render()`.** Clear → set scissor from the clip rect → segment program: tees, stems → tip program: tips → segment program: confidence intervals.
* **`scaleX/scaleY`.** Fast inline linear scale using a new `tree._screenScale` cache (populated in commit 2), with a fallback to `tree.xScale/yScale`.
* **`destroy()`.** Frees GPU objects and listeners.

`types.ts` gains `angleCBar1/2` on `PhyloNode`, the `ScreenScaleCache` interface, and the `bgSvg`, `useWebGL`, `webglRenderer` and `_screenScale` fields on `PhyloTreeType`.

---

## Commit 2 — `7bfe6891` Wire WebGL2 tree renderer into PhyloTree and TreeComponent with SVG fallback

**What:** this turns the renderer on. It does three things: (a) changes the DOM to a three-layer sandwich, (b) decides per render whether to use WebGL, and (c) adds a short-circuit to every PhyloTree drawing function so that in WebGL mode it feeds the GPU instead of building SVG.

### DOM layering (`tree.tsx`, `initialRender.ts`)

Each tree used to be a single `<svg id="MainTree">`. It is now a `position: relative` `<div>` containing three stacked, same-size layers:

1. `<svg id="MainTreeBg">`, **behind**, `pointer-events: none`. Holds the temporal-slice window and the major/minor gridlines, which must appear *under* branches.
2. `<canvas id="MainTreeCanvas">`, `pointer-events: none`. The WebGL drawing surface.
3. `<svg id="MainTree">`, **in front**, `pointer-events: auto`. This is the original SVG, and it still receives all mouse events. In WebGL mode it holds only overlays (labels, axis text, streams, vaccines, regression, hover highlight). In SVG mode it holds everything as before, and the other two layers stay empty.

New `domRefs` (`mainTreeBg`, `mainTreeCanvas`, and the same for the second tree) are passed into `phylotree.render({ svg, bgSvg, canvas, ... })`. `componentWillUnmount` now destroys the renderers, freeing their GL contexts; browsers cap live contexts at around 16. Turning off the second tree calls `clearSVG()` on it.

### Choosing the renderer (`renderers.ts` `render()`)

`render()` destroys any previous renderer and then sets `this.useWebGL = shouldUseWebGL(canvas)`. That is **true whenever a canvas exists and WebGL2 is supported**, unless the SVG override is set (see the final section). There is no tip-count threshold: a 10-tip tree is drawn with WebGL too. When WebGL is used, it builds a `WebGLTreeRenderer`, attaches mouse handling to the foreground SVG, and stores a back-pointer `svg.node().__phyloTree = this`, which commit 3 uses.

### Short-circuits in PhyloTree

* `drawBranches()` → `webglRenderer.rebuildBranches()`, return.
* `drawTips()` → `webglRenderer.rebuildTips()`, return.
* `drawConfidence()` / `removeConfidence()` → `rebuildConfidence()`.
* `render()`, `change()` and `modifySVGInStages()` call `webglRenderer.render()` once their draw calls finish.
* `modifySVG()` (`change.ts`) gets a new first branch: in WebGL mode it converts `elemsToUpdate`/`svgPropsToUpdate` into the boolean flags of `applyIncrementalUpdate` (for example `.tip` + `fill` → `tipColor`, `.branch.T` + `d` → `updateBranchGeom`). Vaccine overlays are still updated through d3, since they're SVG. The SVG `.conf` update is skipped in WebGL mode.
* `modifySVGInStages()` (used for layout changes, which the SVG version runs as fade-out → move → fade-in stages) takes the "no transition" fast path in WebGL mode: redraw everything at once. Commit 4 turns this into a morph.
* `branchStrokeForHover/Leave` and `onTipHover/onTipLeave` (`callbacks.ts`) route to `setHoveredBranch/Tip`, i.e. the SVG hover overlay, instead of mutating the per-branch SVG element.
* `setClipMask()` also creates a matching `<clipPath id="treeClipBg_{id}">` in the background SVG. SVG `url(#id)` references don't cross `<svg>` elements reliably, so the background layer needs its own. It also passes the rectangle to `webglRenderer.setClipRect()`, which feeds the scissor test and the hit-tester.
* `grid.js` `addSVGGroupsIfNeeded` puts `temporalWindow`, `majorGrid` and `minorGrid` into `bgSvg` in WebGL mode. `gridText` stays in the front SVG.
* `clearSVG()` destroys the renderer and empties `bgSvg` too.

### Layout changes (`layouts.ts`)

* `radialLayout` stores `d.angleCBar1/2` (the angular extent of each internal node's arc) for the tessellation in commit 1.
* `setScales` calls `webglRenderer.resize(width, height)`. This is where the canvas backing store tracks the SVG size.
* `mapToScreen` stores the linear-scale coefficients in `this._screenScale`. It also **skips building the `d.branch` SVG path strings** (and `d.confLine`) in WebGL mode, because the renderer reads the numeric coordinates directly. That avoids a lot of string concatenation on big trees, and is why `drawSingleCI` gains a fallback for a missing `confLine`. `updateBranchStemsForUpdated` becomes a no-op for the same reason.

### `index.js`

Checks `location.search` for `renderer=svg` at startup and records it as `window.__AUSPICE_RENDERER__ = "svg"`. This happens before redux's URL middleware rewrites the query string, which drops unknown keys.

---

## Commit 3 — `0d0242c3` Add on-demand full-vector SVG download support for WebGL2 trees

**Problem:** auspice's "Download SVG" (`download/helperFunctions.js`) serializes the live `<svg>` elements on the page. In WebGL mode the tree SVG has no branches or tips (they're pixels on a canvas), and the grid sits in a different SVG. Without a fix, the download would contain labels floating over nothing.

**Fix:** `svgElementToPanel(el)` checks for the `el.__phyloTree` back-pointer set in commit 2. If that tree is in WebGL mode, it uses `buildTreeVectorSvgInner(tree)` from the new `webgl/svgExport.ts` instead of serializing `el`'s children.

`buildTreeVectorSvgInner` builds the SVG markup as strings, in the same visual stacking order as on screen:

1. the `clipGroup` (the `#treeClip` definition) from the foreground SVG, then every child of the **background SVG** (temporal window, gridlines);
2. a `<g id="branchTee">` of `<path>`s: rect tees as vertical lines, and radial tees as real SVG **elliptical arcs** (`A` command), not the tessellated GPU version, so the export is clean vector output;
3. a `<g id="branchStem">` with stem paths built with the same `stemOffset` logic as the old `mapToScreen`, including the `+0.01` jitter and the hidden-position check for scatter/clock;
4. a `<g id="tips">` of `<circle>`s;
5. confidence intervals if shown;
6. every remaining child of the **foreground SVG** (axis/grid text, tip labels, streams, branch labels, vaccines, regression). The `webglHover` overlay is excluded.

Only visible elements are emitted, and attribute values are escaped. Element ids and classes match what the SVG renderer would produce, so the output looks like an SVG-mode export. It reads `xScale/yScale` directly rather than `_screenScale`. Nothing here touches WebGL. This code is effectively a third copy of the branch-path logic (SVG `mapToScreen`, GPU `writeStemGeometry`, and this), and the three must be kept in sync.

---

## Commit 4 — `699d4d14` Enable WebGL2 transitions up to 500k tips and smooth layout morphing

**What:** this commit makes animations available for large trees and adds an animated morph when the layout changes (rect ↔ radial ↔ unrooted ↔ clock).

### Animation threshold (`change.ts` `change()`)

Before, the transition time dropped to 0 when the `skipTreeAnimation` performance flag was set, which happens for trees over 4,000 tips. Now:

* **Hardware WebGL:** animate unless the tree has more than **500,000** tips.
* **SVG, or WebGL on a *software* rasterizer:** keep the old 4,000-tip flag. A software rasterizer is a CPU emulation of a GPU, such as SwiftShader, llvmpipe or "Microsoft Basic Render". The constructor detects it by reading the `WEBGL_debug_renderer_info` extension's `UNMASKED_RENDERER_WEBGL` string, stored as `isSoftwareRenderer`.
* `animationInProgress` (the date-slider "play" animation) now also forces `transitionTime = 0`. **This applies to the SVG renderer too.** It is a small behaviour change outside WebGL; worth confirming it's intended.

### Smoother incremental transitions (`renderer.ts`)

The rAF loop is factored out into `startTransition(tr)` and is shared. Two interpolation helpers replace the plain lerp where needed:

* `lerpStems`: if a stem is going from hidden (alpha 0) to visible, it is placed at its *target* position for the whole animation and only fades in. Visible → hidden fades out in place at its *start* position. The old code lerped coordinates as well, so a stem appearing at (0, 0) would streak across the screen.
* `lerpTips`: the same idea for radius. Appearing tips grow from r = 0 at their target, and disappearing tips shrink at their start position.
* When the stem geometry changes, the stem colours are now snapshotted too, because `lerpStems` needs the start and target alpha values.

### Tee crossfade

Tees can't be interpolated across a layout change: radial tees are tessellated into a *different number* of segments, and unrooted has none at all. So tees **crossfade** instead. A new uniform `u_alphaScale` is multiplied into the segment fragment shader's alpha. It's 1.0 for stems and confidence intervals, and `teeAlphaScale` for the tee layer. Over the eased time `t`:

* `t` < 0.25: old tees fade out (1 → 0);
* 0.25 ≤ `t` < 0.75: no tees are drawn while stems and tips move;
* `t` ≥ 0.75: the tee buffers are swapped for the new set (once), which then fade in (0 → 1).

`TeeCrossfade` holds both the old and new tee arrays. `cancelTransition(true)` (snap to end) installs the new set. The crossfade is used by `commitLayoutTransition` and also by `applyIncrementalUpdate` when radial geometry needs re-tessellating. In commit 1 that case didn't animate; now it does.

### Layout morph (`beginLayoutTransition` / `commitLayoutTransition`)

`modifySVGInStages()` handles a layout change. It already ran "remove stuff → `setClipMask`/`drawBranches`/`drawTips` → re-add stuff" in WebGL mode. Two calls now bracket the rebuild:

* `beginLayoutTransition()`, before `drawBranches()`: finishes any running transition, clears hover, and **snapshots** the current stem/tip/tee typed arrays.
* `drawBranches()` / `drawTips()` rebuild the buffers for the new layout as before, which become the **target**.
* `commitLayoutTransition(min(transitionTimeMoveTips, 750) ms)`: builds a transition from snapshot → target and starts it. Stems and tips can be lerped because they use the fixed slot-per-node layout. If the counts don't match, which can happen if the stream-tree state changed, it just renders the final frame.

This only applies when `transitionTimeFadeOut > 0`, i.e. when animation wasn't skipped.

During the morph, the overlays that were removed (temporal slice, confidence intervals, regression, tip labels, branch labels) are drawn at their *final* positions straight away, while the tree is still moving. Commit 5 fixes this for branch labels. `clearActiveHover()` is called at the start of geometry animations, because the hit index would be stale mid-flight.

---

## Commit 5 — `271767f3` Transition clade labels smoothly during WebGL2 layout morphs

**What:** this commit fixes branch labels jumping to their final positions during the morph.

In `modifySVGInStages` (WebGL fast path), `animateLayout` and `morphDuration` are now computed up front. Branch labels are **kept and moved** (`keepAndMorphBranchLabels`) rather than removed and redrawn when all of these hold:

* the layout is animating (WebGL and `transitionTimeFadeOut > 0`),
* the branch-label key is not changing (`!extras.newBranchLabellingKey`) and is not `"none"`,
* the label group exists and `.branchLabel` is in `elemsToUpdate`.

In that case `removeBranchLabels()` is skipped, and the end of the block calls `updateBranchLabels(morphDuration)` instead of `drawBranchLabels()`. That runs a d3 transition of the existing `<text>` elements' `x`/`y` over the same duration as the GPU morph, so labels and branches move together. Both use cubic-in-out easing (d3's default, and `easeCubicInOut` in the renderer), so they stay in step.

Two small fixes in `labels.js` `updateBranchLabels`:

* The x-padding now respects tree orientation (`orientation[0] > 0 ? -5 : 5`) instead of always using `-5`. This matters for the right-hand tree in tanglegram view, which is mirrored. `drawBranchLabels` already did this, but the update path had never been used to move labels before.
* With `dt = 0`, any running transition on the labels is `interrupt()`ed first, so an instant update isn't overwritten by an in-flight one.

---

## Forcing WebGL vs SVG via URL

The branch's original `?renderer=svg` switch has been reworked (uncommitted changes on top of the branch):

* `?renderer=svg` forces SVG; `?renderer=webgl` requests WebGL2. With no value, WebGL2 is used whenever the browser supports it. If `webgl` is requested but WebGL2 is unavailable, it falls back to SVG and says so in the console log.
* `src/index.js` parses the query with `URLSearchParams` at page load and stores a valid value in `window.__AUSPICE_RENDERER__`. Any other value is ignored with a `console.warn`.
* `src/middleware/changeURL.js` adds `renderer=...` back to the URL every time it rewrites the query string, so the URL survives reloads, sharing and narratives.
* `shouldUseWebGL()` in `renderers.ts` reads only the global and logs its decision once per tree render, e.g. `Tree rendering via WebGL2 (forced via URL query renderer=webgl)`.
* The value is read when `render()` runs (initial render or a tree swap). Changing it means reloading the page.
