import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { buildCatalog, familyName } from './catalog-pages.mjs';
import { renderHeader, renderFooter } from './site-shell.mjs';
import { siteOrigin } from './site-origin.mjs';

const root = new URL('./', import.meta.url);
const out = new URL('dist/', root);
const articlePath = 'troubleshoot/alarm-14/';
const brand = 'Segway Ride Notes';
const flow = JSON.parse(await readFile(new URL('flow.json', root), 'utf8'));
const series = JSON.parse(await readFile(new URL('series.json', root), 'utf8'));
const description = '仪表显示 14 号报警或“油门转把异常”时，按车辆配置逐步检查，确认故障码是否消失，并了解适用的售后服务。';
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = value => String(value).replace(/[&<>"']/g, char => entities[char]);

// Remove obsolete generated routes and fingerprinted assets from the release.
await rm(out, { recursive: true, force: true });
await mkdir(new URL('assets/', out), { recursive: true });
for (const media of Object.values(flow.media)) {
  const name = basename(media.url);
  if (media.url !== '/assets/' + name) throw new Error('Invalid article media path');
  await copyFile(new URL('media/' + name, root), new URL('assets/' + name, out));
}

async function emitAsset(filename) {
  const body = await readFile(new URL(filename, root));
  const hash = createHash('sha256').update(body).digest('hex').slice(0, 12);
  const url = 'assets/' + filename.replace('.', '.' + hash + '.');
  await writeFile(new URL(url, out), body);
  return '/' + url;
}
const [css, js] = await Promise.all(['styles.css', 'reader.js'].map(emitAsset));
const ownerAssets=new URL('assets/owner/',out);
await mkdir(ownerAssets,{recursive:true});
await cp(new URL('journal/',root),new URL('assets/journal/',out),{recursive:true});
const [guideCss, shellCss, guideJs] = await Promise.all(
  ['owner/owner.css', 'owner/language-switch.css', 'owner/owner-reader.js'].map(emitAsset)
);
for(const file of ['journal-series.js','owner-reader.js','reader-events.js','owner.css','step-body.js','body-layout.js','service-links.js','series-list.js','guide-summary.js','language-switch.css','language-switch.js','compact-graph.js','compact-graph.css','compact-reader.js','compact-reader.css','compact-logo.jpg']){
  await copyFile(new URL('owner/'+file,root),new URL(file,ownerAssets));
}
await mkdir(new URL('guides/',out),{recursive:true});
await cp(new URL('owner/compact-icons/',root),new URL('compact-icons/',ownerAssets),{recursive:true});
await cp(new URL('owner/compact-graph-assets/',root),new URL('compact-graph-assets/',ownerAssets),{recursive:true});
const shell=await readFile(new URL('owner/reader.html',root),'utf8');
const compactShell=await readFile(new URL('owner/compact-reader.html',root),'utf8');
await mkdir(new URL('compact/',out),{recursive:true});
for (const lang of ['en','zh']) {
  const t = (en,zh) => lang === 'en' ? en : zh;
  const fields = {
    GUIDE_CSS: guideCss, SHELL_CSS: shellCss, GUIDE_JS: guideJs,
    DIRECTORY: t('Product series','产品系列'),
    COMPACT: t('Compact view','精简版'),
    SERIES_NAMES: escape(JSON.stringify(Object.fromEntries(series.map(item => [item.id, familyName(item, lang)])))),
    HTML_LANG: t('en','zh-CN'), LANG: lang, SHARED_CSS: css, HEADER: renderHeader(lang), FOOTER: renderFooter(lang),
    GUIDE: t('Troubleshooting','自助排障'), SERIES: t('Browse product series','返回系列目录'),
    BEGIN: t('Start troubleshooting','开始自助排障'), BREADCRUMB: t('Breadcrumb','当前位置'),
    OVERVIEW: t('Guide overview','流程说明'), PATH: t('Your troubleshooting steps','我的排查路径'),
    LOADING: t('Loading guide…','正在读取流程…'), NAV: t('Step navigation','排障导航'),
    UNAVAILABLE: t('This guide is unavailable in English','此流程暂无中文版'),
    BROWSE_HINT: t('Browse published guides in English, or switch languages to read this guide.',
      '你可以查看已发布的中文流程，也可以切换语言来阅读这篇指南。'),
    NOSCRIPT: t('Enable JavaScript to open this troubleshooting guide.','请启用 JavaScript 以读取已发布的排障流程。')
  };
  const output = shell.replace(/__([A-Z_]+)__/g, (_, key) => {
    if (!Object.hasOwn(fields,key)) throw Error('Missing reader template field '+key);
    return fields[key];
  });
  await writeFile(new URL('guides/'+t('index.html','index.zh.html'),out),output);
  await writeFile(new URL('compact/'+t('index.html','index.zh.html'),out),compactShell.replaceAll('__HTML_LANG__',fields.HTML_LANG));
}

function renderBlock(block, flow) {
  if (block.kind === 'text') return '<p>' + escape(block.text) + '</p>';
  if (block.kind === 'list') {
    return '<ol>' + block.items.map(item => '<li>' + escape(item) + '</li>').join('') + '</ol>';
  }
  if (block.kind === 'media') {
    return '<div class="media-list">' + block.items.map(id => {
      const media = flow.media[id];
      return '<figure><img loading="lazy" src="' + escape(media.url) + '" alt="' + escape(media.caption) + '"><figcaption>' + escape(media.caption) + '</figcaption></figure>';
    }).join('') + '</div>';
  }
  if (block.kind === 'link' && new URL(block.url).protocol === 'https:') {
    return '<p><a href="' + escape(block.url) + '">' + escape(block.label) + '</a></p>';
  }
  throw new Error('Unsupported article block');
}

function staticSteps(flow) {
  return Object.entries(flow.nodes).map(([id, node]) => {
    const answers = node.choices.map(choice => {
      if (!Object.hasOwn(flow.nodes, choice.to)) throw new Error('Missing destination ' + choice.to);
      return '<li><a href="#step-' + escape(choice.to) + '">' + escape(choice.label) + '</a></li>';
    }).join('');
    const question = answers ? '<h3>' + escape(node.question) + '</h3><ul>' + answers + '</ul>' : '';
    return '<section id="step-' + escape(id) + '"><h2>' + escape(node.title) + '</h2>' +
      node.blocks.map(block => renderBlock(block, flow)).join('') + question + '</section>';
  }).join('\n');
}

async function writeGuide(flow, route, description) {
  const canonical = new URL(route+'?lang=zh', siteOrigin).href;
  const title = [flow.title, flow.modelUrl && flow.product, brand].filter(Boolean).join(' · ');
  const page = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(title)}</title>
  <meta name="description" content="${escape(description)}">
  <link rel="canonical" href="${canonical}">
  <meta property="og:type" content="article">
  <meta property="og:locale" content="zh_CN">
  <meta property="og:url" content="${canonical}">
  <meta property="og:site_name" content="${brand}">
  <meta property="og:title" content="${escape(title)}">
  <meta property="og:description" content="${escape(description)}">
  <link rel="stylesheet" href="${css}">
  <link rel="stylesheet" href="/assets/journal/blog.css"><link rel="stylesheet" href="/assets/journal/chrome.css">
  <script defer src="/assets/owner/language-switch.js"></script>
  <script defer src="${js}"></script>
</head>
<body>
  ${renderHeader('zh','/'+route)}
  <main id="view" class="frame">
    <article class="readable-guide">
      <p class="eyebrow">${escape(flow.product)}</p>
      <h1>${escape(flow.title)}</h1>
      <p>${escape(flow.intro)}</p>
      ${flow.symptoms.length ? '<h2>车辆可能出现的表现</h2><ul>' + flow.symptoms.map(symptom => '<li>' + escape(symptom) + '</li>').join('') + '</ul>' : ''}
      ${flow.notice ? '<p><strong>安全提示</strong>　' + escape(flow.notice) + '</p>' : ''}
      ${flow.modelUrl ? '<p><a href="' + escape(flow.modelUrl) + '">返回车型排障列表</a></p>' : ''}
      <a href="#step-${escape(flow.start)}">开始自助排障</a>
      ${staticSteps(flow)}
    </article>
  </main>
  ${renderFooter('zh')}
  <script type="application/json" id="flow">${JSON.stringify(flow).replaceAll('<', '\\u003c')}</script>
</body></html>\n`;
  const directory = new URL(route, out);
  await mkdir(directory, { recursive: true });
  await writeFile(new URL('index.zh.html', directory), page);
  const english = `<!doctype html><html lang="en"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Guide unavailable in English · ${brand}</title>
    <link rel="stylesheet" href="${css}"><link rel="stylesheet" href="/assets/journal/blog.css"><link rel="stylesheet" href="/assets/journal/chrome.css">
    <script defer src="/assets/owner/language-switch.js"></script>
    </head><body>${renderHeader('en','/'+route)}
    <main class="frame"><article class="intro-page"><div class="intro-copy">
    <a class="back-link" href="/series/?lang=en">Browse product series</a>
    <h1>This guide is available in Chinese</h1>
    <p class="intro-summary">An English version has yet to be published.</p>
    <a class="primary" href="?lang=zh" hreflang="zh-CN">Read in Chinese</a>
    </div></article></main>
    ${renderFooter('en')}
    </body></html>`;
  await writeFile(new URL('index.html', directory), english);
}

await writeGuide(flow, articlePath, description);
const models = JSON.parse(await readFile(new URL('catalog.json', root), 'utf8'));
await buildCatalog({ models, series, outDir: out, siteOrigin });
console.log('Built %d series guides, %d legacy model redirects, and /%s', series.length, models.length, articlePath);
