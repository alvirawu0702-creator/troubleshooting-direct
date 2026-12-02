export function renderLanguageSwitch(lang, pathname = '') {
  const next = lang === 'en' ? 'zh' : 'en';
  return '<span class="language-switch"><a data-lang="' + next + '" lang="' + (next === 'zh' ? 'zh-CN' : 'en') +
    '" hreflang="' + next + '" href="' + pathname + '?lang=' + next + '">' + (next === 'zh' ? '中文' : 'EN') + '</a></span>';
}
export function renderHeader(lang, pathname = '') {
  const zh = lang === 'zh';
  return '<header class="site-header"><div class="shell header-inner"><a class="wordmark" href="/?lang=' + lang +
    '"><span class="mark" aria-hidden="true"></span>Segway Ride Notes</a><nav class="site-nav" aria-label="' +
    (zh ? '主导航' : 'Main') + '"><a href="/?lang=' + lang + '"' + (pathname === '/' ? ' aria-current="page"' : '') +
    '>' + (zh ? '首页' : 'Home') + '</a><a href="/series/?lang=' + lang + '"' +
    (pathname === '/' ? '' : ' aria-current="location"') + '>' + (zh ? '系列' : 'Series') +
    '</a>' + renderLanguageSwitch(lang, pathname) + '</nav></div></header>';
}
export function renderFooter(lang) {
  return '<footer class="site-footer"><div class="shell footer-inner"><b>Segway Ride Notes</b><span>' +
    (lang === 'zh' ? '个人滑板车笔记' : 'Personal scooter journal') + '</span></div></footer>';
}
