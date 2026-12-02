import { firstGuideParagraph } from './guide-summary.js';

const section = document.querySelector('[data-published-series]');
const code = section.dataset.publishedSeries;
const lang = document.documentElement.lang.startsWith('zh') ? 'zh' : 'en';
const text = lang === 'en'
  ? {empty: 'No English guides have been published for this series yet.', error: 'Unable to refresh the troubleshooting guides.', retry: 'Try again'}
  : {empty: '该系列暂无已发布的中文排障流程。', error: '暂时无法刷新排障流程。', retry: '重新加载'};
const slot = section.querySelector('.published-list');
let request;

function paragraph(value) {
  const p = document.createElement('p');
  p.className = 'empty-flows';
  p.textContent = value;
  return p;
}

function guideItem(flow) {
  const li = document.createElement('li');
  const link = document.createElement('a');
  link.href = '/guides/' + flow.slug + '/?' + new URLSearchParams({series: code, lang});
  const title = document.createElement('span');
  title.className = 'flow-title';
  title.textContent = flow.title;
  const copy = document.createElement('span');
  copy.className = 'flow-copy';
  copy.append(title);
  const summary = firstGuideParagraph(flow.description);
  if (summary) {
    const desc = document.createElement('span');
    desc.className = 'flow-desc';
    desc.textContent = summary;
    copy.append(desc);
  }
  link.append(copy);
  li.append(link);
  return li;
}

async function load() {
  request?.abort();
  request = new AbortController();
  const {signal} = request;
  slot.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch('/api/public/series/' + encodeURIComponent(code) + '/flows?lang=' + lang, {
      cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(12000)])
    });
    if (!response.ok) throw Error();
    const data = await response.json();
    if (!Array.isArray(data.flows) || data.seriesCode !== code || data.language !== lang) throw Error();
    const list = document.createElement('ul');
    list.className = 'series-flows';
    for (const flow of data.flows) {
      if (flow?.language !== lang) continue;
      if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(flow.slug) || typeof flow.title !== 'string') throw Error();
      list.append(guideItem(flow));
    }
    if (!signal.aborted) {
      const count = document.createElement('span');
      count.className = 'guide-count';
      count.textContent = lang === 'en'
        ? list.childElementCount + (list.childElementCount === 1 ? ' guide' : ' guides')
        : list.childElementCount + ' 篇指南';
      slot.replaceChildren(count, list.childElementCount ? list : paragraph(text.empty));
    }
  } catch {
    if (signal.aborted) return;
    // Keep the server-rendered list available after an unsuccessful refresh.
    slot.querySelector('[data-refresh-error]')?.remove();
    const notice = paragraph(text.error);
    notice.dataset.refreshError = '';
    const retry = document.createElement('button');
    retry.className = 'back-link';
    retry.type = 'button';
    retry.textContent = text.retry;
    retry.addEventListener('click', load);
    notice.append(' ', retry);
    slot.append(notice);
  } finally {
    if (!signal.aborted) slot.removeAttribute('aria-busy');
  }
}

load();
window.addEventListener('pageshow', event => { if (event.persisted) load(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
