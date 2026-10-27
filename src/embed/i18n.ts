import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import languageBundle from "../locales/en/language.json";
import sidebarBundle from "../locales/en/sidebar.json";
import translationBundle from "../locales/en/translation.json";

/**
 * The standard app initialises i18next as a side effect of `src/index.js`. The
 * embed entry cannot rely on that having run, so this provides an idempotent
 * initialisation which bundles the English locale resources directly (rather
 * than fetching them asynchronously as the app does).
 *
 * `i18n.isInitialized` is a sufficient guard: because `resources` is provided,
 * i18next initialises synchronously, so it is already `true` when `init()`
 * returns (even if `render()` is called several times in the same tick).
 */
export function ensureI18n(): typeof i18n {
  if (i18n.isInitialized) return i18n;

  i18n
    .use(initReactI18next)
    .init({
      resources: {},
      lng: "en",
      fallbackLng: "en",
      interpolation: {
        escapeValue: false
      },
      defaultNS: 'translation'
    });

  i18n.addResourceBundle("en", "language", languageBundle);
  i18n.addResourceBundle("en", "sidebar", sidebarBundle);
  i18n.addResourceBundle("en", "translation", translationBundle);

  return i18n;
}
