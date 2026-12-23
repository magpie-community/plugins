(async () => {
  const bridge = window.magpie;
  if (!bridge) {
    location.replace('http://127.0.0.1:3473/');
    return;
  }
  try {
    const current = await bridge.ready;
    const options = await bridge.options.get();
    const port = Number(options?.port ?? 3473);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Skill Usage port');
    const destination = new URL(bridge.service || `http://127.0.0.1:${port}/`, location.href);
    if (typeof current?.lang === 'string') destination.searchParams.set('lang', current.lang);
    if (typeof current?.dark === 'boolean') destination.searchParams.set('theme', current.dark ? 'dark' : 'light');
    if (current?.wall) destination.searchParams.set('wall', '1');
    const inherited = ['bg', 'fg', 'muted', 'card', 'card2', 'pane', 'line', 'accent', 'accentSoft', 'accentFg', 'font', 'segTrack', 'segThumb'];
    const tokens = new URLSearchParams();
    for (const key of inherited) {
      const value = current?.tokens?.[key];
      if (typeof value === 'string') tokens.set(key, value);
    }
    destination.hash = tokens.toString();
    location.replace(destination.href);
  } catch {
    document.getElementById('status').textContent = '无法连接 Magpie。请重新打开技能用量。';
  }
})();
