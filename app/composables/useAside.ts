import {
  ASIDE_CLOSED,
  ASIDE_OPEN,
  ASIDE_STORAGE_KEY,
  DESKTOP_ASIDE_QUERY,
  parseAsidePreference,
  resolveAsideOpen,
} from "~/utils/aside";

const isDesktopViewport = () => {
  if (typeof window === "undefined") return true;
  return window.matchMedia(DESKTOP_ASIDE_QUERY).matches;
};

const readStoredAside = () => {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(ASIDE_STORAGE_KEY);
  } catch {
    return null;
  }
};

const removeStoredAside = () => {
  try {
    window.localStorage.removeItem(ASIDE_STORAGE_KEY);
  } catch {
    // storage unavailable
  }
};

const initialAsideOpen = () => {
  const raw = readStoredAside();
  const stored = parseAsidePreference(raw);
  if (raw !== null && stored === null) removeStoredAside();
  return resolveAsideOpen(stored === null ? null : raw, isDesktopViewport());
};

const persistAside = (value: boolean) => {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      ASIDE_STORAGE_KEY,
      value ? ASIDE_OPEN : ASIDE_CLOSED
    );
  } catch {
    // storage unavailable
  }
};

export const useAside = () => {
  const aside = useState<boolean>("aside", initialAsideOpen);

  const setAside = (value: boolean) => {
    aside.value = value;
    persistAside(value);
  };

  const toggle = () => {
    setAside(!aside.value);
  };

  const close = () => {
    setAside(false);
  };

  return { aside, toggle, close };
};
