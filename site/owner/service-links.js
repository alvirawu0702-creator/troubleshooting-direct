const reservedHost=/(^|\.)(invalid|example|test|localhost|example\.(com|net|org))$/i;

function parse(value) {
  if(typeof value!=='string' || !/^https:\/\//i.test(value) || /[\s\\]/.test(value))return null;
  try {
    const url=new URL(value);
    return url.hostname && !url.username && !url.password?url:null;
  } catch {return null;}
}
function demo(url) {
  const hostname=url.hostname.replace(/\.$/,'');
  return reservedHost.test(hostname) || /^127\./.test(hostname) || ['[::1]','0.0.0.0'].includes(hostname);
}
export function serviceState(value) {
  if(value==null || value==='')return 'missing';
  const url=parse(value);
  return !url?'invalid':demo(url)?'demo':'ready';
}
export function serviceHref(value) {
  const url=parse(value);
  return url && !demo(url)?url.href:null;
}

// Legacy snapshots do not have the language tag saved with newer drafts.
// Count natural-language words, ignoring URLs and model/section identifiers.
const words={
  en:'a an the and to of is are if you your for with check stop service',
  fr:'le la les des du une et est si vous votre pour avec vérifiez',
  de:'der die das den dem ein eine und ist wenn sie mit prüfen',
  es:'el la los las una y de del si su para con compruebe',
  it:'il lo la gli una e di del se per con controllare',
  pt:'o os um uma e do da não se você seu com verifique',
  nl:'de het een en van als u uw voor met controleer'
};
export function articleTag(tag) {
  if(typeof tag==='string' && tag.length<=35) {
    try {
      const language=new Intl.Locale(tag).language;
      if(language && language!=='und')return language;
    } catch { /* An old or invalid tag carries no language information. */ }
  }
}
export function articleLanguageLabel(tag) {
  const language=articleTag(tag);
  if(!language)return '待确认';
  if(language==='en')return 'English（英文）';
  if(language==='zh')return '中文';
  return new Intl.DisplayNames(['zh-CN'],{type:'language'}).of(language) || language;
}
export function articleLocale(graph,blocks) {
  const tagged=articleTag(graph?.language);
  if(tagged)return tagged;
  const text=(blocks?.length ? blocks.map(b=>b?.text) :
    [graph?.title,graph?.description,...(Array.isArray(graph?.steps)?graph.steps.flatMap(s=>[s?.title,s?.body]):[])])
    .filter(value=>typeof value==='string').join(' ').replace(/https?:\/\/\S+/gi,'').slice(0,32000);
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja';
  if (/\p{Script=Hangul}/u.test(text)) return 'ko';
  const han=text.match(/\p{Script=Han}/gu)?.length || 0;
  const latin=text.toLowerCase().match(/\p{Script=Latin}+/gu) || [];
  if (han>0 && han*2>=latin.length) return 'zh';
  const counts=new Map();
  for (const word of latin) counts.set(word,(counts.get(word)||0)+1);
  let language='und',best=0;
  for (const [code,markers] of Object.entries(words)) {
    const score=markers.split(' ').reduce((n,word)=>n+(counts.get(word)||0),0);
    if(score>best){language=code;best=score;}
  }
  return language;
}

const serviceText={
  zh:['请停止自助排障并联系售后','提交工单','查找门店','购买配件'],
  en:['Stop troubleshooting and contact support','Submit a service ticket','Find a service center','Buy parts'],
  fr:['Arrêtez le dépannage et contactez le service après-vente','Envoyer une demande de réparation','Trouver un centre de service','Acheter des pièces'],
  de:['Beenden Sie die Fehlersuche und wenden Sie sich an den Kundendienst','Serviceanfrage stellen','Servicezentrum finden','Ersatzteile kaufen'],
  es:['Detenga el diagnóstico y contacte con el servicio técnico','Enviar una solicitud de reparación','Buscar un centro de servicio','Comprar repuestos'],
  it:['Interrompi la diagnosi e contatta l’assistenza','Invia una richiesta di assistenza','Trova un centro assistenza','Acquista ricambi'],
  pt:['Interrompa o diagnóstico e contacte a assistência técnica','Enviar pedido de assistência','Encontrar um centro de assistência','Comprar peças'],
  nl:['Stop met het oplossen van het probleem en neem contact op met de klantenservice','Een serviceverzoek indienen','Een servicecentrum zoeken','Onderdelen kopen'],
  ja:['トラブルシューティングを中止し、サポートにご連絡ください','修理を依頼','サービスセンターを探す','部品を購入'],
  ko:['점검을 중단하고 고객 지원 센터에 문의하세요','수리 요청','서비스 센터 찾기','부품 구매']
};
const riskNotices={
  zh:['专业维修风险提示','操作不当可能造成人身伤害或设备损坏。请先阅读安全说明，如无把握，请联系专业维修人员。'],
  en:['Professional repair step: safety warning','Incorrect handling can cause injury or damage the equipment. Read the safety instructions before you begin. If you are unsure, contact a qualified technician.'],
  fr:['Étape de réparation spécialisée : consignes de sécurité','Une mauvaise manipulation peut entraîner des blessures ou endommager le matériel. Lisez les consignes de sécurité avant de commencer. En cas de doute, contactez un technicien qualifié.'],
  de:['Fachgerechte Reparatur: Sicherheitshinweis','Eine unsachgemäße Handhabung kann zu Verletzungen oder Geräteschäden führen. Lesen Sie zuerst die Sicherheitshinweise. Wenden Sie sich im Zweifel an eine Fachkraft.'],
  es:['Reparación especializada: aviso de seguridad','Una manipulación incorrecta puede causar lesiones o dañar el equipo. Lea las instrucciones de seguridad antes de empezar. Si tiene dudas, contacte con un técnico cualificado.'],
  it:['Riparazione specialistica: avvertenza di sicurezza','Una manovra errata può causare lesioni o danneggiare il dispositivo. Leggere le istruzioni di sicurezza prima di iniziare. In caso di dubbi, rivolgersi a un tecnico qualificato.'],
  pt:['Reparação especializada: aviso de segurança','O manuseamento incorreto pode causar ferimentos ou danificar o equipamento. Leia as instruções de segurança antes de começar. Em caso de dúvida, contacte um técnico qualificado.'],
  nl:['Gespecialiseerde reparatie: veiligheidswaarschuwing','Onjuist handelen kan letsel of schade aan het apparaat veroorzaken. Lees eerst de veiligheidsinstructies. Raadpleeg bij twijfel een gekwalificeerde technicus.'],
  ja:['専門的な修理手順に関する注意','誤った操作はけがや機器の破損につながるおそれがあります。作業前に安全上の注意をお読みください。不明な点がある場合は専門の修理担当者にご相談ください。'],
  ko:['전문 수리 단계 안전 주의사항','잘못 조작하면 다치거나 장비가 손상될 수 있습니다. 시작하기 전에 안전 지침을 읽으세요. 확신이 서지 않으면 전문 수리 기사에게 문의하세요.']
};
const validCopy=(value,max)=>typeof value==='string' && value.trim() && value.length<=max && !/[\u0000-\u001f<>]/u.test(value);
export function articleServiceText(graph) {
  if(!graph || typeof graph!=='object' || Object.hasOwn(serviceText,articleLocale(graph)))return;
  const input=graph.readerService;
  if(!input || typeof input!=='object')return;
  const result={};
  for(const key of ['stop','ticket','store','purchase']) {
    const value=input[key];
    if(!validCopy(value,key==='stop'?240:80))return;
    result[key]=value.trim();
  }
  if(validCopy(input.riskTitle,120) && validCopy(input.riskBody,600)) {
    result.riskTitle=input.riskTitle.trim();result.riskBody=input.riskBody.trim();
  }
  return result;
}
export function professionalRiskNotice(article) {
  const locale=articleLocale(typeof article==='string'?{language:article}:article);
  const custom=articleServiceText(article);
  if(custom?.riskTitle && custom.riskBody)return {title:custom.riskTitle,body:custom.riskBody};
  const [title,body]=Object.hasOwn(riskNotices,locale)?riskNotices[locale]:riskNotices.en;
  return {title,body};
}
export function serviceCopy(article) {
  const locale=typeof article==='string'?article:articleLocale(article);
  const [stop,ticket,store,purchase]=Object.hasOwn(serviceText,locale)?serviceText[locale]:serviceText.en;
  const scopePending={zh:'适用范围待确认',en:'Applicability pending review',fr:'Applicabilité à confirmer',de:'Geltungsbereich noch zu bestätigen',
    es:'Aplicabilidad pendiente de confirmar',it:'Applicabilità da confermare',pt:'Aplicabilidade a confirmar',nl:'Toepassingsgebied nog te bevestigen',
    ja:'適用範囲は確認中です',ko:'적용 범위 확인 중'};
  return {stop,ticket,store,purchase,...articleServiceText(article),scopePending:Object.hasOwn(scopePending,locale)?scopePending[locale]:scopePending.en};
}
