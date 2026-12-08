// BIA-RESILIENCIA-01 — 15p Planejar pós-resposta: a resposta já saiu; daqui em diante nada
// muda o que o cliente lê (falha vira incidente). Decide o que gravar no CRM (lead, tags e
// nota) e monta a linha da telemetria.
// modulos: decisao.js
// auxiliares: noDados, noLeadDoCrm
const entrada = noDados('01 Normalizar entrada') || {};
const conversa = entrada.conversa && typeof entrada.conversa === 'object' ? entrada.conversa : {};
const estadoNo = noDados('04 Estado da conversa');
const estado = estadoNo && estadoNo.ok === true ? estadoNo.estado : null;
const leadId = noLeadDoCrm(estadoNo);
const decisaoNo = noDados('06 Decidir ação');
const decidiu = !!(decisaoNo && decisaoNo.ok === true);
const campos = decidiu ? decisaoNo.campos : {};
const escalada = noDados('13 Escalar sem texto') !== null;

// Handoff confirmado nesta execução: antes da redação ("08c") ou na escalada ("13c").
const handoffOk = ['08c Conferir handoff', '13c Conferir handoff (escalada)'].some((nome) => {
  const dados = noDados(nome);
  return !!(dados && dados.handoff && dados.handoff.ok === true);
});
const naFila = conversa.na_fila_humana === true;

// Lead: PUT só com campo gravável alterado (periodo_viagem não tem coluna no CRM; vai só na
// nota); POST só para lead novo (404) com nome. CRM indisponível: nada (evita lead duplicado).
let lead = { acao: 'nenhuma', corpo: null };
if (decidiu && leadId !== null) {
  const alterados = decisaoNo.alterados.filter((campo) => campo !== 'periodo_viagem');
  const corpo = corpoAtualizacaoLead(Object.fromEntries(alterados.map((campo) => [campo, campos[campo]])));
  if (alterados.length > 0 && Object.keys(corpo).length > 0) lead = { acao: 'atualizar', corpo };
} else if (decidiu && estado && estado.status_consulta === 'novo' && typeof campos.nome === 'string' && campos.nome !== '') {
  lead = { acao: 'criar', corpo: { ...corpoAtualizacaoLead(campos), whatsapp: conversa.whatsapp } };
}

// Tags: quem está na fila humana (agora ou desde antes) leva as de atendimento humano.
const tags = { gravar: leadId !== null, nomes: tagsDesejadas({ destinos: campos.destinos, handoff: handoffOk || naFila }) };

let nota = { gravar: false, texto: null };
if (leadId !== null && handoffOk) {
  const resumo = resumoNota({ campos, motivo: decidiu ? decisaoNo.decisao.motivo : null, conversation_id: conversa.conversation_id });
  const texto = escalada ? `Escalada: a Bia não respondeu a última mensagem do cliente. ${resumo}` : resumo;
  nota = { gravar: true, texto: texto.slice(0, 1000) };
}

const guarda = noDados('12 Guarda de saída');
const guardaFinal = noDados('12g Guarda após reescrita');
const motivosDa = (avaliacao) => (avaliacao.falha ? 'falha_guarda' : avaliacao.motivos.join(',')) || 'segura';
let guardaMotivos = guarda ? motivosDa(guarda) : '';
if (guarda && guardaFinal) guardaMotivos = `${guardaMotivos} -> ${motivosDa(guardaFinal)}`;
let papel = '';
if (!escalada) papel = guardaFinal ? 'reescrita' : guarda ? guarda.papel : '';

return [{
  json: {
    plano: { lead_id: leadId, lead, tags, nota },
    telemetria: {
      execucao_id: String($execution.id),
      conversation_id: Number.isSafeInteger(conversa.conversation_id) ? String(conversa.conversation_id) : '',
      acao: escalada ? 'escalado_humano' : 'respondido',
      handoff: handoffOk,
      papel,
      guarda_motivos: guardaMotivos,
      latencia_ms: Number.isFinite(entrada.inicio_ms) ? Date.now() - entrada.inicio_ms : null,
      criado_em: new Date().toISOString()
    }
  }
}];
// --- seguro ---
// Nada é gravado no CRM; a telemetria registra a falha do planejamento.
return [{
  json: {
    plano: { lead_id: null, lead: { acao: 'nenhuma', corpo: null }, tags: { gravar: false, nomes: [] }, nota: { gravar: false, texto: null } },
    telemetria: {
      execucao_id: typeof $execution === 'object' && $execution !== null ? String($execution.id) : '',
      conversation_id: '',
      acao: 'desconhecida',
      handoff: false,
      papel: '',
      guarda_motivos: `falha ao planejar o pós-resposta: ${falha.erro}`.slice(0, 300),
      latencia_ms: null,
      criado_em: new Date().toISOString()
    }
  }
}];
