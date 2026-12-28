/* P O L Y F I L L S */
import "whatwg-fetch";
import "core-js/stable";        // babel will rewrite this to match the polyfills needed for our browser targets
import "regenerator-runtime";
import "css.escape";
/* L I B R A R I E S */
import "react-hot-loader";
import React from "react";
import ReactDOM from "react-dom";
import { Provider } from "react-redux";
/* A U S P I C E   I M P O R T S */
import store from "./store";
import Root from "./root";
/* I N T E R N A T I O N A L I Z A T I O N */
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
/* S T Y L E S H E E T S */
import "./css/global.css";
import "./css/main.css";
import "./css/browserCompatability.css";
import "./css/bootstrapCustomized.css";
import "./css/static.css";
import "./css/notifications.css";
import "./css/select.css";

/* FONTS */
import 'typeface-lato';

/* set up non-redux state storage for the animation - use this conservitavely! */
if (!window.NEXTSTRAIN) {window.NEXTSTRAIN = {};}
/* Capture ?renderer=svg|webgl at page load. The value is kept for the life of the page
 * (and re-added to the URL by the changeURL middleware, which otherwise drops unknown keys). */
{
  const renderer = new URLSearchParams(window.location.search).get("renderer");
  if (renderer === "svg" || renderer === "webgl") {
    window.__AUSPICE_RENDERER__ = renderer;
  } else if (renderer !== null) {
    console.warn(`Ignoring unknown URL query renderer=${renderer} (expected "svg" or "webgl")`);
  }
}

/* service worker */
if (process.env.ENABLE_SERVICE_WORKER && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/service-worker.js')
      // Check for updates on each network-connected page load.
      .then((registration) => registration.update())
      .catch((error) => console.warn("Failed to register service worker", error)); // eslint-disable-line no-console
  });
}

i18n
  .use(initReactI18next)
  .init({
    resources: {},
    lng: "en",
    fallbackLng: "en",
    /* To debug any errors w.r.t. i18n, swith the second `false` to `true`
    (and this can be kept even after deployment if needed) */
    debug: process.env.NODE_ENV === 'production' ? false : false,  // eslint-disable-line no-unneeded-ternary
    interpolation: {
      escapeValue: false
    },
    defaultNS: 'translation'
  });

for (const ns of ["language", "sidebar", "translation"]) {
  import(/* webpackMode: "eager" */ `./locales/en/${ns}.json`)
    .then((res) => i18n.addResourceBundle("en", ns, res.default));
}

const renderApp = () => {
  ReactDOM.render(
    <Provider store={store}>
      <Root />
    </Provider>,
    document.getElementById('root')
  );
};

renderApp();
