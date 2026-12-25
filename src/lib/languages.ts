export type LanguagePreference = "english" | "regional" | "hinglish";

export interface RegionalLanguageInfo {
  languageName: string;
  nativeLabel: string;
  speechLocale: string;
}

const CITY_REGIONAL_LANGUAGES: Record<string, RegionalLanguageInfo> = {
  Bengaluru: {
    languageName: "Kannada",
    nativeLabel: "ಕನ್ನಡ",
    speechLocale: "kn-IN",
  },
  Chennai: {
    languageName: "Tamil",
    nativeLabel: "தமிழ்",
    speechLocale: "ta-IN",
  },
  Hyderabad: {
    languageName: "Telugu",
    nativeLabel: "తెలుగు",
    speechLocale: "te-IN",
  },
  Mumbai: {
    languageName: "Marathi",
    nativeLabel: "मराठी",
    speechLocale: "mr-IN",
  },
  Pune: {
    languageName: "Marathi",
    nativeLabel: "मराठी",
    speechLocale: "mr-IN",
  },
  Delhi: {
    languageName: "Hindi",
    nativeLabel: "हिन्दी",
    speechLocale: "hi-IN",
  },
};

export function getRegionalLanguageForCity(city?: string | null): RegionalLanguageInfo {
  if (!city) return CITY_REGIONAL_LANGUAGES.Bengaluru;
  const key = Object.keys(CITY_REGIONAL_LANGUAGES).find(
    (c) => c.toLowerCase() === city.trim().toLowerCase()
  );
  return key ? CITY_REGIONAL_LANGUAGES[key] : CITY_REGIONAL_LANGUAGES.Bengaluru;
}

export function getSpeechLocaleForPreference(
  pref: LanguagePreference,
  city?: string | null
): string {
  if (pref === "regional") {
    return getRegionalLanguageForCity(city).speechLocale;
  }
  return "en-IN";
}
