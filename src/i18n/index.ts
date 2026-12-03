import i18n from "i18next";
import { initReactI18next } from "react-i18next";

export const SUPPORTED_LANGUAGES = [
  { code: "vi", label: "Tiếng Việt" },
  { code: "en", label: "English" },
  { code: "zh-CN", label: "简体中文" },
] as const;

export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number]["code"];
export const LANGUAGE_STORAGE_KEY = "teledrive-language";
const DEFAULT_LANGUAGE: SupportedLanguage = "vi";
const supported = SUPPORTED_LANGUAGES.map((l) => l.code);

const modules = import.meta.glob<{ default: Record<string, unknown> }>("./locales/*/*.json", { eager: true });
const resources: Record<string, Record<string, Record<string, unknown>>> = {};
for (const [path, mod] of Object.entries(modules)) {
  const match = path.match(/\.\/locales\/([^/]+)\/([^/]+)\.json$/);
  if (!match) continue;
  const [, lng, ns] = match;
  if (!supported.includes(lng as SupportedLanguage)) continue;
  (resources[lng] ??= {})[ns] = mod.default;
}

function initialLanguage(): SupportedLanguage {
  try {
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (stored && supported.includes(stored as SupportedLanguage)) return stored as SupportedLanguage;
    if (stored?.toLowerCase().startsWith("zh")) return "zh-CN";
  } catch { /* Storage may be unavailable. */ }
  return DEFAULT_LANGUAGE;
}

function applyLanguage(lng: string) {
  if (typeof document !== "undefined") document.documentElement.lang = lng;
  try { localStorage.setItem(LANGUAGE_STORAGE_KEY, lng); } catch { /* Storage may be unavailable. */ }
}

i18n.on("languageChanged", applyLanguage);
void i18n.use(initReactI18next).init({
  resources,
  lng: initialLanguage(),
  fallbackLng: ["vi", "en"],
  supportedLngs: supported,
  nonExplicitSupportedLngs: false,
  load: "currentOnly",
  defaultNS: "common",
  ns: Object.keys(resources.en ?? {}),
  interpolation: { escapeValue: false },
  returnNull: false,
});
if (typeof document !== "undefined") document.documentElement.lang = i18n.resolvedLanguage ?? initialLanguage();

export default i18n;
