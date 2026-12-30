// Parser-blocking same-origin script. React reuses this exact resolver.
(() => {
  if (location.pathname === '/' && new URLSearchParams(location.search).get('season') !== 'off') {
    const mobile = window.matchMedia?.('(width < 768px)')?.matches;
    const image = document.createElement('link');
    image.rel = 'preload';
    image.as = 'image';
    image.href = mobile ? '/tet-town-mobile.webp' : '/tet-town.webp';
    image.setAttribute('fetchpriority', 'high');
    document.head.append(image);

    const posters = document.createElement('link');
    posters.rel = 'preconnect';
    posters.href = 'https://image.tmdb.org';
    document.head.append(posters);
  }

  const key = 'cinebook-theme';
  const validate = (value) => (['dark', 'light', 'system'].includes(value) ? value : '');
  function read() {
    try {
      return validate(window.localStorage.getItem(key));
    } catch {
      return '';
    }
  }
  function save(value) {
    try {
      if (validate(value)) window.localStorage.setItem(key, value);
      else window.localStorage.removeItem(key);
    } catch {
      // The provider keeps the current choice in memory.
    }
  }
  function systemLight() {
    return window.matchMedia?.('(prefers-color-scheme: light)');
  }
  function apply(pathname, preference, media) {
    const backoffice = /^\/(admin|manager|staff)(\/|$)/i.test(pathname);
    let theme = preference || (backoffice ? 'light' : 'dark');
    if (theme === 'system') theme = media?.matches ? 'light' : 'dark';
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
  }
  window.cinebookTheme = Object.freeze({ key, validate, read, save, systemLight, apply });
  const preference = read();
  apply(location.pathname, preference, preference === 'system' ? systemLight() : null);
})();
