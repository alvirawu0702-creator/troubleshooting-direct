const names = {
  "K135": "MAX G3 Series",
  "K145": "E3 Series",
  "K106": "GT3 Series",
  "K137": "F3 Series",
  "K139": "ZT3 Series",
  "K089": "E2 Series",
  "K097": "F2 Series",
  "K105": "MAX G2 Series",
  "K138": "Kids C2 Series",
  "K042": "SuperScooter Series",
  "K067": "P Series",
  "K025": "MAX Series",
  "K064": "D Series",
  "K023": "Air Series",
  "K014": "ES Series",
  "K049": "F Series",
  "K031": "Kids E Series",
  "K051": "Kids A Series",
  "K052": "Kids C Series"
};

export const seriesIds = Object.keys(names);
export const familySlug = id => names[id]?.replace(/ Series$/, '').toLowerCase().replaceAll(' ', '-');
const ids = new Map(seriesIds.map(id => [familySlug(id), id]));
export function identifySeries(value) {
  if (typeof value !== 'string') return undefined;
  const id = value.toUpperCase();
  return Object.hasOwn(names, id) ? id : ids.get(value.toLowerCase());
}
export function familyLabel(id, lang) {
  const name = names[id];
  return lang === 'zh' ? name.replace(/^Kids /, '儿童 ').replace(/ Series$/, ' 系列') : name;
}
export function journalText(text, lang) {
  if (typeof text !== 'string') return '';
  return text.replace(/\bK\d{3}\b/g, id => Object.hasOwn(names, id) ? familyLabel(id, lang) : id);
}
export function journalTitle(text, lang) {
  const name = journalText(text, lang);
  return name.replace(/^(?:Segway[-– ]Ninebot|Ninebot|Segway)\s+(?=\S)/i, '') || name;
}
