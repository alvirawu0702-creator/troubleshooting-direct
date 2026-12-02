(() => {
  const links = [...document.querySelectorAll('.language-switch a[data-lang]')];
  const refresh = () => {
    const current = new URL(location.href);
    for (const link of links) {
      const dest = new URL(link.getAttribute('href'), location.href);
      if (dest.pathname !== current.pathname) continue;
      dest.search = '';
      dest.searchParams.set('lang', link.dataset.lang);
      for (const key of ['q', 'series']) {
        const value = current.searchParams.get(key);
        if (value) dest.searchParams.set(key, value);
      }
      dest.hash = current.pathname === '/' || current.pathname.startsWith('/series/') ? current.hash : '';
      link.href = dest.pathname + dest.search + dest.hash;
    }
  };
  const menus = [...document.querySelectorAll('.sg-disclosure')];
  document.addEventListener('click', event => {
    for (const menu of menus) if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
  document.addEventListener('keydown', event => {
    const menu = event.target.closest('.sg-disclosure[open]');
    if (event.key === 'Escape' && menu) {
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });
  refresh();
  for (const event of ['catalogquerychange','popstate','hashchange','pageshow']) window.addEventListener(event, refresh);
})();
