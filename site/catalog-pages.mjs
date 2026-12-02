import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {renderHeader, renderFooter} from './site-shell.mjs';
import {familyLabel, familySlug, journalTitle, journalText} from './owner/journal-series.js';
import {firstGuideParagraph} from './owner/guide-summary.js';

const entities = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const esc = value => String(value).replace(/[&<>"']/g, ch => entities[ch]);
const arrow = '<span class="arrow" aria-hidden="true">→</span>';
export const familyName = (family, lang) => familyLabel(family.id, lang);
export function modelSlug(id) {
  const value = String(id).trim();
  if (!value) throw new Error('Empty model id');
  return /^[a-z\d][a-z\d_-]*$/i.test(value) ? value.toLowerCase() : 'm-' + createHash('sha256').update(value).digest('hex').slice(0,16);
}

export function renderGuideList(flows, lang) {
  if (!flows.length) return '<p>' + (lang === 'zh' ? '这个系列暂时没有中文排障笔记。' : 'There are no English notes for this series yet.') + '</p>';
  return '<ul>' + flows.map(flow => {
    const excerpt = journalText(firstGuideParagraph(flow.description), lang);
    return '<li><a class="note-row" href="' + esc(flow.href) + '"><span><strong>' + esc(journalTitle(flow.title, lang)) +
      '</strong>' + (excerpt ? '<small>' + esc(excerpt) + '</small>' : '') + '</span>' + arrow + '</a></li>';
  }).join('') + '</ul>';
}

function page(lang, path, origin, title, description, content, mainClass, scripts='') {
  const uri = new URL(path, origin).href;
  return '<!doctype html><html lang="' + (lang === 'zh' ? 'zh-CN' : 'en') + '"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + ' · Segway Ride Notes</title>' +
    '<meta name="description" content="' + esc(description) + '"><meta property="og:site_name" content="Segway Ride Notes">' +
    '<meta property="og:title" content="' + esc(title) + ' · Segway Ride Notes"><meta property="og:description" content="' + esc(description) + '">' +
    '<link rel="canonical" href="' + esc(uri) + '?lang=' + lang + '">' +
    ['en','zh','x-default'].map(l => '<link rel="alternate" hreflang="' + l + '" href="' + esc(uri) + '?lang=' + (l==='x-default'?'en':l) + '">').join('') +
    '<link rel="stylesheet" href="/assets/journal/blog.css"><link rel="stylesheet" href="/assets/journal/guide.css"><link rel="stylesheet" href="/assets/journal/chrome.css">' +
    '<script defer src="/assets/owner/language-switch.js"></script>' + scripts + '</head><body><a class="skip-link" href="#main">' +
    (lang === 'zh' ? '跳至正文' : 'Skip to content') + '</a>' + renderHeader(lang, path) + '<main class="shell ' + mainClass + '" id="main">' +
    content + '</main>' + renderFooter(lang) + '</body></html>';
}

export async function buildCatalog({models, series, outDir, siteOrigin}) {
  const out = fileURLToPath(outDir);
  const write = async (path, render) => {
    const folder = join(out, path);
    await mkdir(folder, {recursive:true});
    await Promise.all(['en','zh'].map(lang => writeFile(join(folder, lang==='en'?'index.html':'index.zh.html'), render(lang))));
  };
  const homeLink = lang => '<a href="/?lang='+lang+'">'+(lang==='zh'?'首页':'Home')+'</a>';
  const divider = '<span aria-hidden="true">/</span>';
  await write('/', lang => {
    const zh = lang==='zh';
    const lead = zh ? '这里记录我整理的电动滑板车排障笔记。选好系列，就能查找报警提示、逐步检查，并了解何时该停下来。' : 'I keep my electric scooter troubleshooting notes here. Choose your series to look up a warning, work through the checks and see when to stop.';
    const content = '<section class="cover" aria-labelledby="cover-title"><div class="cover-copy"><p class="eyebrow"><span class="rule" aria-hidden="true"></span>' +
      (zh?'个人滑板车笔记':'Independent scooter journal') + '</p><h1 id="cover-title">' +
      (zh?'电动滑板车<br>排障手记':'A field guide to<br>scooter faults') + '<span class="blue-dot">.</span></h1><p class="intro">'+lead+
      '</p><a class="primary-action" href="/series/?lang='+lang+'">'+(zh?'查看系列':'Browse series')+arrow+'</a></div><figure class="cover-figure">' +
      '<img src="/assets/journal/blog-assets/workbench.webp" alt="'+(zh?'摆放滑板车轮和工具的工作台':'Scooter wheel and hand tools on a workbench')+'" width="1100" height="900" fetchpriority="high"></figure></section>';
    return page(lang,'/',siteOrigin,zh?'滑板车排障手记':'A scooter troubleshooting journal',lead,content,'cover-main','<script defer src="/assets/journal/legacy-anchor.js"></script>');
  });
  await write('/series/', lang => {
    const zh = lang==='zh';
    const title = zh?'选择你的滑板车系列':'Find your series';
    const lead = zh?'选择滑板车所属系列，查看对应的排障笔记。':'Choose your scooter’s series to see the troubleshooting notes in this journal.';
    const cards = series.map(s => {
      const slug = familySlug(s.id);
      if (!slug) throw new Error('Missing public series name for '+s.id);
      const variants = models.filter(m=>m.seriesId===s.id).map(m=>m.name).join('|');
      return '<li id="browse-'+slug+'" data-models="'+esc(variants)+'"><a class="series-card" href="/series/'+slug+'/?lang='+lang+'"><span><strong>'+esc(familyName(s,lang))+
        '</strong><small><!--count-'+slug+'--></small></span>'+arrow+'</a></li>';
    }).join('');
    const content = '<nav class="breadcrumbs" aria-label="'+(zh?'当前位置':'Breadcrumb')+'">'+homeLink(lang)+divider+
      '<span>'+(zh?'系列':'Series')+'</span></nav><section class="search-hero"><h1>'+title+'</h1><p>'+lead+'</p>'+
      '<form class="search-field" role="search" id="search-form" hidden><span class="search-icon" aria-hidden="true"></span>'+
      '<input type="search" id="series-search" name="q" placeholder="'+(zh?'例如 MAX G3 或 E3':'Try MAX G3 or E3')+'" aria-label="'+(zh?'搜索系列或型号':'Search by series or model')+'" autocomplete="off"></form></section>'+
      '<section><div class="directory-heading"><h2>'+(zh?'系列目录':'Series index')+'</h2><p id="match-count" role="status">'+series.length+(zh?' 个系列':' series')+'</p></div>'+
      '<ul class="series-grid" id="series-grid">'+cards+'</ul><div class="no-matches" id="no-matches" hidden><p>'+(zh?'未找到匹配的系列。':'No matching series.')+'</p>'+
      '<button class="link-button" type="button" id="reset-search">'+(zh?'清除搜索':'Clear search')+'</button></div></section>';
    return page(lang,'/series/',siteOrigin,title,lead,content,'directory-main','<script defer src="/assets/journal/series.js"></script>');
  });
  for (const s of series) {
    const path='/series/'+familySlug(s.id)+'/';
    await write(path, lang => {
      const zh=lang==='zh', name=familyName(s,lang), title=zh?'排障笔记':'Troubleshooting notes';
      const content='<nav class="breadcrumbs" aria-label="'+(zh?'当前位置':'Breadcrumb')+'">'+homeLink(lang)+divider+'<a href="/series/?lang='+lang+'">'+(zh?'系列':'Series')+'</a>'+divider+
        '<span aria-current="page">'+esc(name)+'</span></nav><section class="guide-hero"><div><h1>'+esc(name)+'</h1>'+
        '<a class="guide-link" href="/series/?lang='+lang+'">'+(zh?'查看其他系列':'Browse all series')+'</a></div></section>'+
        '<section class="note-section"><h2>'+title+'</h2><!--published-flows--><!--/published-flows--></section>';
      return page(lang,path,siteOrigin,name,name+' · '+title,content,'guide-main');
    });
  }
}

