(() => {
  'use strict';

  const queryInUrl = () => new URLSearchParams(location.search).get('q') || '';
  const lang = document.documentElement.lang.startsWith('zh') ? 'zh' : 'en';
  const detail = document.querySelector('.series-detail');
  if (detail) {
    const query = queryInUrl();
    if (query) {
      const back = detail.querySelector('.back-search');
      back.href = '/?' + new URLSearchParams({lang, q: query}) + '#browse-' + detail.dataset.seriesId;
      back.hidden = false;
    }
    return;
  }

  const form = document.querySelector('.catalog-search');
  if (!form) return;
  const input = form.querySelector('input[type="search"]');
  const clear = form.querySelector('.clear-search');
  const title = document.getElementById('catalog-title');
  const count = document.getElementById('model-count');
  const grid = document.querySelector('.series-grid');
  const empty = document.querySelector('.no-results');
  const more = document.getElementById('show-series');
  const initialLimit = 8;
  let expanded = false;
  const initialTitle = title.textContent;
  const initialCount = count.textContent;

  function words(value) {
    const normalized = value.normalize('NFKC').toLowerCase().replace(/\+/g, ' plus ')
      .replace(/\bk[\s-]*(\d{3})[\s-]+([a-z])\b/g, 'k$1$2')
      .replace(/dlx\s+(\d+)/g, 'dlx$1').replace(/\bmax(?=[a-z]\d)/g, 'max ')
      .replace(/(\d)(pro|plus|lite|go)\b/g, '$1 $2').replace(/(儿童|系列|九号)/g, ' $1 ');
    return normalized.match(/[a-z0-9]+|[\p{Script=Han}]+/gu) || [];
  }

  const catalog = [...grid.querySelectorAll('.series-card')].map(card => {
    const officialName = card.dataset.seriesName;
    const familyBase = officialName.replace(/\s*\(.*?\)/g, '');
    const common = words([card.querySelector('.model-name').textContent, familyBase, card.dataset.seriesCode,
      /\bKids\b/i.test(familyBase) ? '儿童 kids' : '', '九号 系列'].join(' '));
    const models = JSON.parse(card.dataset.models).map(([id, name]) => ({
      code: id.toLowerCase(), terms: [...new Set([...common, ...words(name)])],
    }));
    return {card, path: card.getAttribute('href'), name: words(officialName).join(' '), models};
  });

  function matchesModel(model, query) {
    return query.every(word => {
      if (model.code.startsWith(word) || model.terms.includes(word)) return true;
      // G3 and F2 are distinct from G30 and F20. Catalog codes support prefix search.
      if (/\d/.test(word)) return false;
      return model.terms.some(term => word.length === 1 ? term.startsWith(word) : term.includes(word));
    });
  }

  function display(value) {
    const query = value.trim();
    const terms = words(query);
    const phrase = terms.join(' ');
    let found = 0;
    for (const [index, family] of catalog.entries()) {
      // Test variants individually so a search cannot combine words belonging
      // to different models. A matching series still appears only once.
      const visible = !query || (terms.length > 0 &&
        (family.name === phrase || family.models.some(model => matchesModel(model, terms))));
      family.card.hidden = !visible || (!query && !expanded && index >= initialLimit);
      if (visible) {
        const target = new URL(family.path, location.origin);
        if (query) target.searchParams.set('q', query);
        family.card.setAttribute('href', target.pathname + target.search);
        found++;
      }
    }
    title.textContent = query ? (lang === 'en' ? 'Search results' : '系列搜索结果') : initialTitle;
    count.textContent = query ? (lang === 'en' ? found + ' series found' : '找到 ' + found + ' 个系列') : initialCount;
    more.hidden = Boolean(query) || expanded || catalog.length <= initialLimit;
    grid.hidden = !found;
    empty.hidden = found > 0;
    clear.hidden = !input.value;
  }

  function apply() {
    const query = input.value.trim();
    const previous = queryInUrl();
    display(input.value);
    if (query === previous) return;
    const url = new URL(location.href);
    if (query) url.searchParams.set('q', query);
    else url.searchParams.delete('q');
    url.hash = '';
    if (Boolean(previous) === Boolean(query)) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
    window.dispatchEvent(new Event('catalogquerychange'));
  }

  function restore() {
    const url = new URL(location.href);
    const id = url.hash.slice(1);
    const old = document.getElementById(id);
    if (id.startsWith('series-') && old) {
      const family = old.closest('.series-card');
      if (family) {
        const target = new URL(family.getAttribute('href'), location.origin);
        if (queryInUrl()) target.searchParams.set('q', queryInUrl());
        location.replace(target);
        return;
      }
    }
    input.value = queryInUrl();
    display(input.value);
    let anchor = old;
    if (id.startsWith('model-')) {
      const code = id.slice('model-'.length).toLowerCase();
      anchor = catalog.find(family => family.models.some(model => model.code === code))?.card;
      if (anchor) {
        url.hash = anchor.id;
        history.replaceState(null, '', url);
      }
    }
    if (anchor?.matches('.series-card') && anchor.hidden && !input.value.trim()) {
      expanded = true;
      display('');
    }
    if (anchor?.matches('.series-card') && !anchor.hidden) {
      requestAnimationFrame(() => { anchor.focus({preventScroll:true}); anchor.scrollIntoView({block:'nearest'}); });
    }
  }

  function reset() {
    input.value = '';
    apply();
    input.focus();
  }

  more.addEventListener('click', () => {
    expanded = true;
    display(input.value);
    catalog[initialLimit]?.card.focus();
  });
  clear.addEventListener('click', reset);
  document.getElementById('reset-models').addEventListener('click', reset);
  input.addEventListener('input', event => { if (!event.isComposing) apply(); });
  input.addEventListener('compositionend', apply);
  form.addEventListener('submit', event => {
    event.preventDefault();
    apply();
    const first = grid.querySelector('a:not([hidden])');
    if (first) first.focus();
    else empty.querySelector('button').focus();
  });
  grid.addEventListener('click', event => {
    const card = event.target.closest('.series-card');
    if (!card || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const current = new URL(location.href);
    current.hash = card.id;
    history.replaceState(null, '', current);
  });
  window.addEventListener('popstate', restore);
  window.addEventListener('hashchange', restore);
  window.addEventListener('pageshow', event => { if (event.persisted) restore(); });

  // Retain typing that started before the deferred script finished downloading.
  if (input.value.trim() && input.value.trim() !== queryInUrl()) apply();
  else restore();
})();
