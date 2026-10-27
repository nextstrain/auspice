/* eslint no-console: off */
/**
 * Webpack config for the self-contained, browser-importable ESM embed build.
 *
 * Output:
 *  - `embed-dist/auspice.js` — an ES module with *all* JS dependencies bundled
 *    in (React, ReactDOM, react-redux, styled-components, d3, …) and explicit
 *    file extensions on any emitted chunks, so it can be imported by a browser
 *    over a relative path with no import map and no bundler on the host side.
 *  - `embed-dist/auspice.css` — every stylesheet imported by the embed (its own
 *    `embed.css`, the shared `src/css/main.css` and
 *    `src/css/browserCompatability.css`, and those imported by the panel
 *    components, e.g. Leaflet's), extracted rather than injected at runtime.
 *    It is deliberately *not* wrapped in `@scope`: the host page decides how to
 *    load and scope it. (styled-components still injects its styles at render
 *    time; those can't be extracted.)
 *
 *   import { render } from "./auspice.js";
 */
const path = require("path");
const webpack = require("webpack");
const fs = require("fs");
const MiniCssExtractPlugin = require("mini-css-extract-plugin");

/* Pin React / ReactDOM / styled-components to auspice's own node_modules so the
 * bundle contains a single instance of each (duplicate styled-components would
 * break theming/context). We deliberately use plain `react-dom` here (not the
 * hot-loader variant the app build aliases in). */
const coreDeps = ["react", "react-dom", "styled-components"];
let baseDir = __dirname;
let foundNodeModules = false;
const resolvedCoreDeps = {};
while (!foundNodeModules) {
  foundNodeModules = true;
  for (const coreDep of coreDeps) {
    if (!resolvedCoreDeps[coreDep]) {
      const modulePath = path.join(baseDir, "node_modules", coreDep);
      if (fs.existsSync(modulePath)) resolvedCoreDeps[coreDep] = modulePath;
      else foundNodeModules = false;
    }
  }
  baseDir = path.resolve(baseDir, "..");
}

const config = {
  mode: "production",
  context: __dirname,
  target: "web",
  entry: "./src/embed/index.ts",
  experiments: {
    outputModule: true,
  },
  output: {
    path: path.resolve(__dirname, "embed-dist"),
    filename: "auspice.js",
    chunkFilename: "auspice.[name].js",
    module: true,
    library: { type: "module" },
    /* "auto" resolves (any) dynamically-imported chunks relative to the module
     * URL via import.meta.url, so relative-path loading works in the browser. */
    publicPath: "auto",
    clean: true,
  },
  resolve: {
    alias: {
      "@extensions": path.join(__dirname, ".null"), /* must provide a default, else it won't compile */
      "@auspice": path.join(__dirname, "src"),
      ...resolvedCoreDeps,
    },
    extensions: [".ts", ".tsx", "..."],
    fullySpecified: false,
    fallback: {
      buffer: require.resolve("buffer/"),
      fs: false,
    },
  },
  plugins: [
    new webpack.DefinePlugin({
      "process.env": {
        NODE_ENV: JSON.stringify("production"),
        SKIP_REDUX_CHECKS: JSON.stringify(process.env.SKIP_REDUX_CHECKS),
        ENABLE_SERVICE_WORKER: JSON.stringify(false),
        EXTENSION_DATA: JSON.stringify(undefined),
      },
    }),
    /* Some transitive deps reference a Node `Buffer` global. */
    new webpack.ProvidePlugin({
      Buffer: ["buffer", "Buffer"],
    }),
    new MiniCssExtractPlugin({
      filename: "auspice.css",
      chunkFilename: "auspice.[name].css",
    }),
  ],
  optimization: {
    /* Minify by default; set EMBED_MINIFY=false for a readable build (useful for
     * debugging the bundle — see examples/embed/run.sh). */
    minimize: process.env.EMBED_MINIFY !== "false",
    /* Keep everything in one file where possible (self-contained was chosen
     * deliberately); any unavoidable dynamic-import chunks are emitted as
     * sibling `auspice.<name>.js` ES modules. */
    runtimeChunk: false,
    splitChunks: false,
  },
  module: {
    rules: [
      {
        test: /\.(ts|js)x?$/,
        type: "javascript/auto",
        resolve: { fullySpecified: false },
      },
      {
        test: /\.(ts|js)x?$/,
        loader: "babel-loader",
        exclude: [
          /node_modules\/(core-js|regenerator-runtime)/,
          /node_modules\/maplibre-gl/,
        ],
        options: {
          cwd: path.resolve(__dirname),
        },
      },
      {
        test: /\.css$/,
        /* Extract into `auspice.css` (the app build instead uses style-loader,
         * which injects <style> tags into the document's <head> on import). */
        use: [MiniCssExtractPlugin.loader, "css-loader"],
      },
      {
        test: /\.(gif|png|jpe?g|svg|woff2?|eot|otf|ttf)$/i,
        /* Inline assets (e.g. images referenced by Leaflet's CSS) so that the
         * output is just the two files, with no sibling assets to copy. */
        type: "asset/inline",
      },
      {
        // esprima is a (large) dependency of js-yaml which is unnecessary in a browser
        // see https://github.com/nodeca/js-yaml/issues/230
        test: /node_modules\/esprima/,
        use: "null-loader",
      },
    ],
  },
};

module.exports = config;
