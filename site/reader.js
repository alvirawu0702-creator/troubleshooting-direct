(() => {
  'use strict';

  const flow = JSON.parse(document.getElementById('flow').textContent);
  const view = document.getElementById('view');
  const siteName = document.querySelector('meta[property="og:site_name"]').content;

  function element(tag, className = '', text = '') {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (text) item.textContent = text;
    return item;
  }

  function link(label, href, className) {
    const item = element('a', className, label);
    item.setAttribute('href', href);
    return item;
  }

  function safeMediaUrl(value, embeddedImage = false) {
    if (typeof value !== 'string') return null;
    if (embeddedImage && /^\/assets\/[\w.-]+\.(?:jpe?g|png|webp|avif)$/i.test(value)) return value;
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch {
      return null;
    }
    return null;
  }

  function mediaFigure(key) {
    const item = flow.media?.[key];
    if (!item) return null;
    const type = item.kind || 'image';
    const source = safeMediaUrl(item.url, type === 'image');
    if (!source) return null;
    const figure = element('figure');
    const caption = item.caption || '';
    if (type === 'image') {
      const image = element('img');
      image.alt = item.alt || caption;
      image.loading = 'lazy';
      image.decoding = 'async';
      image.src = source;
      figure.append(image);
    } else if (type === 'video') {
      const video = element('video');
      video.controls = true;
      video.playsInline = true;
      video.preload = 'none';
      const poster = safeMediaUrl(item.poster, true);
      if (poster) video.poster = poster;
      video.src = source;
      video.setAttribute('aria-label', caption || '操作视频');
      figure.append(video);
    } else if (type === 'link') {
      const tutorial = link(caption || '打开操作教程', source, 'tutorial-link');
      tutorial.target = '_blank';
      tutorial.rel = 'noopener noreferrer';
      figure.append(tutorial);
      return figure;
    } else {
      return null;
    }
    if (caption) figure.append(element('figcaption', '', caption));
    return figure;
  }

  function renderBlocks(blocks) {
    const content = element('div', 'step-content');
    for (const block of blocks) {
      if (block.kind === 'text') {
        content.append(element('p', '', block.text));
      } else if (block.kind === 'link') {
        const href = safeMediaUrl(block.url);
        if (href) content.append(link(block.label, href, 'support-link'));
      } else if (block.kind === 'list') {
        const list = element('ol', 'operations');
        for (const item of block.items) list.append(element('li', '', item));
        content.append(list);
      } else if (block.kind === 'media') {
        const figures = element('div', 'media-list');
        for (const key of block.items) {
          const figure = mediaFigure(key);
          if (figure) figures.append(figure);
        }
        if (figures.childElementCount) content.append(figures);
      }
    }
    return content;
  }

  // The address stores answers, so refreshing restores the exact branch even when
  // different answers lead to the same node. A revised answer starts a new suffix.
  function route(answerIds, start = flow.start) {
    const prefix = start === flow.start ? '#/run' : '#/from/' + encodeURIComponent(start);
    return prefix + answerIds.map(id => '/' + encodeURIComponent(id)).join('');
  }

  function nodeFromFragment(encoded) {
    try {
      const id = decodeURIComponent(encoded);
      return Object.hasOwn(flow.nodes, id) ? id : null;
    } catch {
      return null;
    }
  }

  function readRoute() {
    if (location.hash.startsWith('#step-')) {
      // A static link can be followed before this script loads. Its destination
      // is known, but a shared node does not identify the visitor's past answers.
      const start = nodeFromFragment(location.hash.slice('#step-'.length));
      if (start === null) return null;
      history.replaceState(history.state, '', route([], start));
      return [{nodeId: start}];
    }
    if (!location.hash.startsWith('#/')) return null;
    const [prefix, ...parts] = location.hash.slice(2).split('/');
    let start = flow.start;
    if (prefix === 'from' && parts.length) start = nodeFromFragment(parts.shift());
    else if (prefix !== 'run') return null;
    if (start === null) return null;
    const path = [{nodeId: start}];
    for (const encoded of parts) {
      let id;
      try {
        id = decodeURIComponent(encoded);
      } catch {
        break;
      }
      const previous = path[path.length - 1];
      const action = flow.nodes[previous.nodeId].choices.find(choice => choice.id === id);
      if (!action || !Object.hasOwn(flow.nodes, action.to)) break;
      previous.choice = action;
      path.push({ nodeId: action.to });
    }
    return path;
  }

  function introPage() {
    const page = element('article', 'intro-page');
    const hero = element('div', 'intro-hero');
    const copy = element('div', 'intro-copy');
    if (flow.modelUrl) copy.append(link('返回车型排障列表', flow.modelUrl, 'back-link'));
    const title = element('h1');
    for (const part of flow.title.split(' / ')) {
      const group = element('span', 'title-group');
      if (title.childElementCount) group.append(element('span', 'title-separator', ' / '));
      group.append(element('span', 'title-phrase', part));
      title.append(group);
    }
    copy.append(element('p', 'eyebrow', flow.product), title);
    if (flow.intro) copy.append(element('p', 'intro-summary', flow.intro));
    copy.append(link('开始自助排障', route([]), 'primary'));
    hero.append(copy);
    if (flow.heroImage) {
      const visual = mediaFigure(flow.heroImage);
      if (visual) {
        visual.classList.add('intro-visual');
        hero.append(visual);
      }
    }
    page.append(hero);
    const detail = element('div', 'intro-detail');
    if (flow.symptoms?.length) {
      const symptoms = element('section', 'symptoms');
      const list = element('ul');
      for (const text of flow.symptoms) list.append(element('li', '', text));
      symptoms.append(element('h2', '', '车辆可能出现的表现'), list);
      detail.append(symptoms);
    }
    if (flow.notice) {
      const notice = element('aside', 'notice');
      const heading = element('h2', '', '安全提示');
      const icon = element('span', 'notice-icon', '!');
      icon.setAttribute('aria-hidden', 'true');
      heading.prepend(icon);
      notice.append(heading, element('p', '', flow.notice));
      detail.append(notice);
    }
    if (detail.childElementCount) page.append(detail);
    return page;
  }

  function historyPanel(path, answers) {
    const panel = element('details', 'path-panel');
    panel.open = window.matchMedia('(min-width: 51rem)').matches;
    panel.append(element('summary', '', '我的排查路径'));
    const list = element('ol', 'path-list');
    path.forEach(({ nodeId, choice }, index) => {
      const item = element('li', choice ? '' : 'is-current');
      const title = flow.nodes[nodeId].title;
      if (choice) {
        item.append(link(title, route(answers.slice(0, index), path[0].nodeId), 'path-link'));
        item.append(element('small', 'path-answer', choice.label));
      } else {
        const current = element('strong', 'path-link', title);
        current.setAttribute('aria-current', 'step');
        item.append(current);
      }
      list.append(item);
    });
    panel.append(list);
    return panel;
  }

  function stepPage(path) {
    const node = flow.nodes[path[path.length - 1].nodeId];
    const answers = path.slice(0, -1).map(step => step.choice.id);
    const page = element('div', 'step-page');
    const breadcrumb = element('nav', 'breadcrumb');
    breadcrumb.setAttribute('aria-label', '当前位置');
    if (flow.modelUrl) breadcrumb.append(link(flow.product, flow.modelUrl, 'crumb-link'), ' / ');
    breadcrumb.append(link(flow.title, '#/', 'crumb-link'));
    page.append(breadcrumb);
    const layout = element('div', 'step-layout');
    layout.append(historyPanel(path, answers));
    const article = element('article', 'step-panel');
    article.append(element('p', 'eyebrow', node.stage), element('h1', '', node.title), renderBlocks(node.blocks));
    if (node.choices.length) {
      const question = element('section', 'question-block');
      const heading = element('h2', '', node.question);
      const choices = element('div', 'answers');
      for (const choice of node.choices) {
        if (Object.hasOwn(flow.nodes, choice.to)) {
          choices.append(link(choice.label, route([...answers, choice.id], path[0].nodeId), 'answer'));
        }
      }
      question.append(heading, choices);
      article.append(question);
    } else {
      article.classList.add('is-terminal');
    }
    const tools = element('nav', 'step-tools');
    tools.setAttribute('aria-label', '排障导航');
    const previousRoute = answers.length ? route(answers.slice(0, -1), path[0].nodeId) : '#/';
    tools.append(link(answers.length ? '返回上一步' : '返回故障说明', previousRoute, 'back-link'));
    if (!node.choices.length) tools.append(link('重新开始排障', route([]), 'restart-link'));
    article.append(tools);
    layout.append(article);
    page.append(layout);
    return page;
  }

  function render(focus = false) {
    const path = readRoute();
    const page = path ? stepPage(path) : introPage();
    view.replaceChildren(page);
    const title = view.querySelector('h1');
    document.title = [title.textContent, flow.modelUrl && flow.product, siteName].filter(Boolean).join(' · ');
    if (focus) {
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }

  window.addEventListener('hashchange', () => render(true));
  render(location.hash.startsWith('#step-'));
})();
