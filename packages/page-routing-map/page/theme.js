(() => {
  const root = document.documentElement;
  const scheme = matchMedia('(prefers-color-scheme: dark)');

  function apply(dark, tokens = {}) {
    root.dataset.theme = dark ? 'dark' : 'light';
    for (const [source, target] of [['accent', '--primary'], ['accent-fg', '--primary-foreground']]) {
      const color = tokens[source];
      if (typeof color === 'string' && CSS.supports('color', color)) {
        root.style.setProperty(target, color);
      } else {
        root.style.removeProperty(target);
      }
    }
  }

  const useSystem = () => apply(scheme.matches);
  useSystem();
  scheme.addEventListener('change', useSystem);

  const host = window.magpie;
  if (host?.ready && typeof host.onTheme === 'function') {
    const useHost = (theme) => {
      if (typeof theme?.dark !== 'boolean') return;
      scheme.removeEventListener('change', useSystem);
      apply(theme.dark, theme.tokens);
    };
    host.onTheme(useHost);
    host.ready.then(useHost).catch(() => {});
  }
})();
