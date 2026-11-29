// Only wording inserted by the compiler belongs here. Source text and authored
// button labels are kept as written, including for languages outside this catalogue.
const catalogue={
  zh:{
    tools:'工具和配件确认',power:'断电确认',risk:'风险与操作条件确认',safety:'安全条件确认',
    ready:'是否已备齐上述工具和配件？',off:'是否已按上述警告彻底断电？',understood:'你是否理解上述提示，并满足继续操作的全部条件？',
    yes:'已确认，继续',no:'未满足，停止检查',persists:'故障仍存在',complete:'排障完成',completed:'本次排障流程已完成。'
  },
  en:{
    tools:'Tools and parts check',power:'Power-off confirmation',risk:'Risk and prerequisites',safety:'Safety confirmation',
    ready:'Do you have all the listed tools and parts?',off:'Is the power completely off as instructed?',understood:'Do you understand this notice and meet all the conditions to proceed?',
    yes:'Confirmed, continue',no:'Not ready, stop here',persists:'Issue persists',complete:'Troubleshooting Complete',completed:'You have completed this troubleshooting path.'
  },
  fr:{
    tools:'Outils et pièces',power:'Mise hors tension',risk:'Risques et prérequis',safety:'Consignes de sécurité',
    ready:'Disposez-vous de tous les outils et pièces indiqués ?',off:'L’appareil est-il complètement hors tension conformément aux instructions ?',understood:'Avez-vous compris cet avertissement et remplissez-vous toutes les conditions nécessaires pour continuer ?',
    yes:'Je confirme et je continue',no:'Arrêter la vérification',persists:'Le problème persiste',complete:'Diagnostic terminé',completed:'Vous avez terminé cette procédure de diagnostic.'
  },
  de:{
    tools:'Werkzeuge und Ersatzteile',power:'Stromversorgung prüfen',risk:'Risiken und Voraussetzungen',safety:'Sicherheitshinweis',
    ready:'Haben Sie alle aufgeführten Werkzeuge und Teile?',off:'Ist das Gerät wie angewiesen vollständig ausgeschaltet?',understood:'Haben Sie diesen Hinweis verstanden und erfüllen Sie alle Voraussetzungen zum Fortfahren?',
    yes:'Bestätigen und fortfahren',no:'Prüfung abbrechen',persists:'Das Problem besteht weiterhin',complete:'Fehlersuche abgeschlossen',completed:'Sie haben diese Fehlersuche abgeschlossen.'
  },
  es:{
    tools:'Herramientas y repuestos',power:'Confirmación de apagado',risk:'Riesgos y requisitos',safety:'Advertencia de seguridad',
    ready:'¿Tiene todas las herramientas y piezas indicadas?',off:'¿Está el equipo completamente apagado según las instrucciones?',understood:'¿Ha leído el aviso y cumple todos los requisitos para continuar?',
    yes:'Confirmar y continuar',no:'Detener la comprobación',persists:'El problema persiste',complete:'Diagnóstico finalizado',completed:'Ha completado este procedimiento de diagnóstico.'
  },
  it:{
    tools:'Attrezzi e ricambi',power:'Conferma dello spegnimento',risk:'Rischi e requisiti',safety:'Avvertenza di sicurezza',
    ready:'Hai tutti gli attrezzi e i ricambi elencati?',off:'Il dispositivo è completamente spento come indicato?',understood:'Hai compreso l’avvertenza e soddisfi tutte le condizioni per procedere?',
    yes:'Confermo e continuo',no:'Interrompi la verifica',persists:'Il problema persiste',complete:'Diagnosi completata',completed:'Hai completato questa procedura di diagnosi.'
  },
  pt:{
    tools:'Ferramentas e peças',power:'Confirmação de desligamento',risk:'Riscos e pré-requisitos',safety:'Aviso de segurança',
    ready:'Tem todas as ferramentas e peças indicadas?',off:'O equipamento está completamente desligado conforme indicado?',understood:'Compreendeu o aviso e cumpre todas as condições para continuar?',
    yes:'Confirmar e continuar',no:'Interromper a verificação',persists:'O problema persiste',complete:'Diagnóstico concluído',completed:'Concluiu este procedimento de diagnóstico.'
  },
  nl:{
    tools:'Gereedschap en onderdelen',power:'Uitschakeling bevestigen',risk:'Risico’s en voorwaarden',safety:'Veiligheidswaarschuwing',
    ready:'Hebt u alle genoemde gereedschappen en onderdelen?',off:'Is het apparaat helemaal uitgeschakeld zoals aangegeven?',understood:'Begrijpt u de waarschuwing en voldoet u aan alle voorwaarden om verder te gaan?',
    yes:'Bevestigen en doorgaan',no:'Controle stoppen',persists:'Het probleem blijft bestaan',complete:'Probleemoplossing voltooid',completed:'U hebt deze controleprocedure voltooid.'
  },
  ja:{
    tools:'工具と部品の確認',power:'電源オフの確認',risk:'リスクと作業条件',safety:'安全上の注意',
    ready:'記載されている工具と部品がすべてそろっていますか？',off:'指示に従って電源を完全に切りましたか？',understood:'注意事項を理解し、作業に必要な条件をすべて満たしていますか？',
    yes:'確認して続ける',no:'点検を中止する',persists:'問題が解決しない',complete:'点検完了',completed:'この点検手順は完了しました。'
  },
  ko:{
    tools:'공구 및 부품 확인',power:'전원 차단 확인',risk:'위험 및 작업 조건',safety:'안전 주의 사항',
    ready:'목록에 있는 모든 공구와 부품을 준비하셨나요?',off:'안내에 따라 전원을 완전히 끄셨나요?',understood:'주의 사항을 이해하고 작업에 필요한 모든 조건을 충족하셨나요?',
    yes:'확인하고 계속',no:'점검 중단',persists:'문제가 계속됨',complete:'점검 완료',completed:'이 점검 절차를 완료했습니다.'
  }
};
export function documentCopy(language:string) {
  return Object.hasOwn(catalogue,language)?catalogue[language as keyof typeof catalogue]:catalogue.en;
}
