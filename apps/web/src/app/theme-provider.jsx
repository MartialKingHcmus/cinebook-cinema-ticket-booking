import { createContext, useContext, useLayoutEffect, useState } from 'react';

const ThemeContext = createContext(null);

export function ThemeProvider({ router, children }) {
  const theme = window.cinebookTheme;
  const [preference, setPreference] = useState(theme.read);
  const [isDark, setIsDark] = useState(() => document.documentElement.dataset.theme !== 'light');

  useLayoutEffect(() => {
    function sync(event) {
      if (event.key !== null && event.key !== theme.key) return;
      try {
        if (event.storageArea && event.storageArea !== window.localStorage) return;
      } catch {
        // Access may have been revoked after a storage event was queued.
        return;
      }
      setPreference(event.key === null ? '' : theme.validate(event.newValue));
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [theme]);

  useLayoutEffect(() => {
    const media = preference === 'system' ? theme.systemLight() : null;
    const update = () => {
      theme.apply(router.state.location.pathname, preference, media);
      setIsDark(document.documentElement.dataset.theme !== 'light');
    };
    update();
    const unsubscribe = preference ? null : router.subscribe(update);
    media?.addEventListener('change', update);
    return () => {
      unsubscribe?.();
      media?.removeEventListener('change', update);
    };
  }, [router, theme, preference]);

  function choose(value) {
    const next = theme.validate(value);
    setPreference(next);
    theme.save(next);
  }

  function toggleTheme() {
    choose(isDark ? 'light' : 'dark');
  }

  return (
    <ThemeContext.Provider value={{ preference, isDark, choose, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}

export function ThemeControl() {
  const { preference, choose } = useContext(ThemeContext);
  return (
    <label className="flex max-w-full flex-wrap items-center gap-2 text-sm">
      Giao diện
      <select
        className="min-h-11 max-w-full rounded-lg border border-border-interactive bg-surface px-1 text-foreground"
        value={preference}
        onChange={(event) => choose(event.target.value)}
      >
        <option value="">Mặc định (Default)</option>
        <option value="dark">Tối (Dark)</option>
        <option value="light">Sáng (Light)</option>
        <option value="system">Hệ thống (System)</option>
      </select>
    </label>
  );
}
