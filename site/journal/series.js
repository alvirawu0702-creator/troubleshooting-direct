const input = document.querySelector('#series-search');
const rows = Array.from(document.querySelectorAll('#series-grid li'));
const zh = document.documentElement.lang === 'zh-CN';
const normalize = s => s.toLowerCase().replace(/[\s-]/g, '');
const series = rows.map(row => ({row, text: normalize(row.querySelector('strong').textContent+'|'+row.dataset.models)}));
function filter() {
  const q = normalize(input.value.trim());
  const literal = q.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  const match = new RegExp(literal + (/\d$/.test(q) ? '(?!\\d)' : ''));
  let count=0;
  for (const item of series) {
    item.row.hidden = !match.test(item.text);
    if (!item.row.hidden) count++;
  }
  document.querySelector('#match-count').textContent = zh ? count+' 个系列' : count+(q?' of '+rows.length:'')+' series';
  document.querySelector('#no-matches').hidden = count>0;
  const url = new URL(location.href);
  if (input.value) url.searchParams.set('q',input.value); else url.searchParams.delete('q');
  history.replaceState(history.state,'',url);
  window.dispatchEvent(new Event('catalogquerychange'));
}
input.value=new URL(location.href).searchParams.get('q') || '';
document.querySelector('#search-form').hidden=false;
input.addEventListener('input',filter);
document.querySelector('#search-form').addEventListener('submit', event => { event.preventDefault(); filter(); });
document.querySelector('#reset-search').addEventListener('click',()=>{ input.value=''; filter(); input.focus(); });
window.addEventListener('pageshow',filter);
filter();
