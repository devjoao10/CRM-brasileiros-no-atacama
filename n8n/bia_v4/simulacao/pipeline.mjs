// BIA-RESILIENCIA-01 — Task 5b: etapas do replay local da Bia V4 (funções puras + estado serializável).
//
// Gêmeo local do workflow "BIA V4 — Atendimento" (docs/bia_v4_arquitetura_resiliente.md, seção 2):
// roda o MESMO código de n8n/bia_v4/code/ e os MESMOS prompts de n8n/bia_v4/prompts/. Só as três
// chamadas de LLM (extrator, redator, reescrita) saem daqui: um agente as responde lendo e
// escrevendo arquivos de lote (replay.mjs), ou uma função falsa as responde nos testes.
//
// Cada caso é um registro (`reg`) JSON-serializável que ganha uma seção por etapa:
//   preparar   -> reg.entrada   normalização, pedido humano, CRM simulado, estado; pode já resolver
//   decidir    -> reg.decisao   extração -> triagem -> decisão -> handoff -> situação -> pedido do redator
//   guardar    -> reg.guarda    guarda de saída; pode resolver ou pedir a reescrita
//   finalizar  -> reg.final     resultado do caso (segunda guarda; escalada se ainda insegura)
// Cada etapa lê só as seções ANTERIORES e descarta as seguintes: refazer uma etapa dá sempre o
// mesmo resultado (idempotência) e invalida o que veio depois. Exceção nos módulos nunca derruba
// o lote: o caso vira escalada humana com `erro_codigo`, e a invariante I0 acusa.
//
// Fidelidade ao workflow da Task 4: as regras que moram nos Code nodes (n8n/bia_v4/workflow/nos/)
// e no build.mjs são portadas aqui função a função (semChaves, histórico sem o lote, dados
// conhecidos, título da SITUAÇÃO, handoff só com lead_id) e conferidas contra esses arquivos
// nos testes (replay.test.mjs), então um desvio entre os dois lados quebra o teste.
//
// Divisão em arquivos coesos: este arquivo tem as etapas e o que elas decidem (perfil de falha, CRM
// simulado, handoff, escalada, resultado). prompts_e_corpo.mjs tem os textos que entram nos prompts, o
// corpo do webhook e a data; invariantes.mjs tem I0–I5 e a comparação com o `esperado`. Tudo o que
// replay.mjs, relatorio.mjs, fontes.mjs e os testes importam continua exportado DAQUI.
import { createRequire } from 'node:module';
import { formatarKb } from './kb_local.mjs';
import { dataHoraBrasilia, fnv1a32, formatarDadosConhecidos, formatarHistorico, historicoSemLote, montarCorpo, montarPrompt, semChaves, situacaoParaPrompt } from './prompts_e_corpo.mjs';

export { ARQUIVOS_PROMPTS, TITULO_ANTES_DO_MARCADOR, TITULO_DA_SITUACAO, carregarPrompts, dataHoraBrasilia, fnv1a32, formatarDadosConhecidos, formatarHistorico, historicoSemLote, montarCorpo, montarPrompt, preencher, semChaves, situacaoParaPrompt } from './prompts_e_corpo.mjs';
export { TEXTOS_PRONTOS_PRODUCAO, compararEsperado, verificarInvariantes } from './invariantes.mjs';

const requireCjs = createRequire(import.meta.url);
const { normalizarEntrada, detectarPedidoHumano } = requireCjs('../code/entrada.js');
const { montarEstado } = requireCjs('../code/estado.js');
const { CAMPOS, normalizarCampos, mesclarCampos, camposFaltantes } = requireCjs('../code/triagem.js');
const { decidirAcao } = requireCjs('../code/decisao.js');
const { blocoExpedicoes2027 } = requireCjs('../code/expedicoes_2027.js');
const { montarSituacao } = requireCjs('../code/situacao.js');
const { avaliarSaida } = requireCjs('../code/guarda.js');

// ---------------------------------------------------------------------------------------
// Constantes
// ---------------------------------------------------------------------------------------

export const PERFIS = Object.freeze([
  'nominal',
  'crm_fora',
  'handoff_falha',
  'extrator_falha',
  'redator_falha',
  'todos_llm_falham',
  'kb_falha'
]);

// Nos casos reais o perfil de falha vem do hash FNV-1a do id: estável entre execuções e
// independente da ordem do corpus. Os percentuais somam 100.
export const DISTRIBUICAO_PERFIS_REAIS = Object.freeze({
  semente: 'bia-v4-replay-1',
  faixas: Object.freeze(
    [
      ['nominal', 70],
      ['crm_fora', 6],
      ['handoff_falha', 6],
      ['extrator_falha', 6],
      ['redator_falha', 6],
      ['todos_llm_falham', 3],
      ['kb_falha', 3]
    ].map((faixa) => Object.freeze(faixa))
  )
});

export const INCIDENTES = Object.freeze({
  PAYLOAD_INVALIDO: 'payload_invalido',
  POSSIVEL_LACO_BOT: 'possivel_laco_bot',
  CRM_INDISPONIVEL: 'crm_indisponivel',
  EXTRATOR_PRINCIPAL_FALHOU: 'extrator_principal_falhou',
  EXTRACAO_INVALIDA: 'extracao_invalida',
  HANDOFF_FALHOU: 'handoff_falhou',
  HANDOFF_SEM_LEAD: 'handoff_sem_lead',
  REDATOR_PRINCIPAL_FALHOU: 'redator_principal_falhou',
  TODOS_LLM_FALHARAM: 'todos_llm_falharam',
  GUARDA_REPROVOU_REESCRITA: 'guarda_reprovou_reescrita',
  ERRO_CODIGO: 'erro_codigo'
});

const KB_RESERVA = '(sem ferramenta: o redator reserva não consulta a base de conhecimento)';
const KB_INDISPONIVEL = 'ferramenta indisponível: a consulta a consultar_contexto_bna falhou e devolveu {"ok": false}.';

// Faixa dos ids de lead sintéticos (lead "existente sem dados"), longe dos ids reais do CRM.
const BASE_ID_LEAD_SINTETICO = 900000;

const SECOES = ['entrada', 'decisao', 'guarda', 'final'];
const SEM_HANDOFF = Object.freeze({ executado: false, ok: null });

// ---------------------------------------------------------------------------------------
// Perfil de falha
// ---------------------------------------------------------------------------------------

/**
 * Perfil de falha do caso: sintético usa `perfil_falha` (null = nominal; desconhecido é erro de
 * dados); real é sorteado de forma determinística pelo hash do id.
 */
export function perfilDeFalha(caso, fonte) {
  if (fonte === 'sint') {
    const perfil = caso.perfil_falha;
    if (perfil === null || perfil === undefined || perfil === '') return 'nominal';
    if (!PERFIS.includes(perfil)) throw new Error(`perfil_falha desconhecido: ${perfil}`);
    return perfil;
  }
  const alvo = fnv1a32(`${DISTRIBUICAO_PERFIS_REAIS.semente}:${caso.id}`) % 100;
  let limite = 0;
  for (const [perfil, percentual] of DISTRIBUICAO_PERFIS_REAIS.faixas) {
    limite += percentual;
    if (alvo < limite) return perfil;
  }
  return 'nominal';
}

// ---------------------------------------------------------------------------------------
// Auxiliares das etapas
// ---------------------------------------------------------------------------------------

function incidente(tipo, detalhe) {
  return detalhe === undefined ? { tipo } : { tipo, detalhe };
}

function mensagemDe(erro) {
  return erro instanceof Error ? erro.message : String(erro);
}

// Id de lead estável para o lead "existente sem dados" (ver simularCrm).
function idDeLeadSintetico(conv) {
  return BASE_ID_LEAD_SINTETICO + (fnv1a32(`lead:${String(conv)}`) % 100000);
}

// CRM simulado a partir do snapshot do corpus (`lead`). `lead: null` = sem snapshot (era do WF-01
// ou caminho que pulou a consulta): na produção o Conversas cria o lead antes de chamar o n8n (0
// respostas 404 em 915 consultas), então vira um lead EXISTENTE sem dados, com id sintético.
// `{s: 404}` é lead novo (sem id, sem handoff); erro do CRM e o perfil crm_fora são CRM indisponível.
function simularCrm(lead, perfil, { nome, idSintetico }) {
  if (perfil === 'crm_fora') return { statusCode: 503, error: 'crm_fora' };
  if (lead === null || lead === undefined) return { statusCode: 200, body: { id: idSintetico, nome } };
  const { s: status, ...campos } = lead;
  if (status === 200) return { statusCode: 200, body: campos };
  if (status === 404) return { statusCode: 404 };
  return { statusCode: Number.isInteger(status) ? status : 500, error: 'crm_erro' };
}

function ehLeadId(valor) {
  return Number.isSafeInteger(valor) && valor > 0;
}

/**
 * Handoff simulado. Espelha "07l Lead para handoff?" + "08 Executar handoff" (e o nó 13): só
 * chama com `lead_id` inteiro > 0. Sem ele nada é chamado (`executado:false, ok:false`), a conversa
 * não entra na fila e o incidente `handoff_sem_lead` registra isso.
 * @returns {{handoff: {executado: boolean, ok: boolean}, incidentes: Array<{tipo: string}>}}
 */
function tentarHandoff(perfil, leadId, detalhe) {
  if (!ehLeadId(leadId)) {
    return { handoff: { executado: false, ok: false }, incidentes: [incidente(INCIDENTES.HANDOFF_SEM_LEAD, detalhe)] };
  }
  const handoff = { executado: true, ok: perfil !== 'handoff_falha' };
  return { handoff, incidentes: handoff.ok ? [] : [incidente(INCIDENTES.HANDOFF_FALHOU, detalhe)] };
}

function ehObjetoSimples(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

// Chaves que identificam uma extração: os campos da triagem mais quer_humano e intencao.
const CHAVES_DA_EXTRACAO = [...CAMPOS, 'quer_humano', 'intencao'];

// A saída do extrator vale como objeto, como JSON cru ou como JSON dentro de cerca ```json
// (o parser estruturado do n8n também tolera a cerca). Um objeto sem NENHUMA das chaves da
// extração (ex.: `{}` ou `{"foo": 1}`) não é uma extração: conta como inválida, não como vazia.
function interpretarExtracao(saida) {
  let valor = saida;
  if (typeof valor === 'string') {
    let corpo = valor.trim();
    const cerca = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(corpo);
    if (cerca) corpo = cerca[1].trim();
    try {
      valor = JSON.parse(corpo);
    } catch {
      valor = null;
    }
  }
  const valida = ehObjetoSimples(valor) && CHAVES_DA_EXTRACAO.some((chave) => Object.prototype.hasOwnProperty.call(valor, chave));
  return valida ? { extracao: valor, valida: true } : { extracao: {}, valida: false };
}

// Contexto "útil" da busca na KB: a mensagem mais os destinos já conhecidos.
function consultaKb(mensagem, campos) {
  const destinos = Array.isArray(campos.destinos) ? campos.destinos : [];
  return [mensagem, ...destinos].join(' ');
}

function kbDoRedator(tipo, perfil, mensagem, campos, ctx) {
  if (tipo === 'reserva') return KB_RESERVA;
  if (perfil === 'kb_falha') return KB_INDISPONIVEL;
  return formatarKb(ctx.kb(consultaKb(mensagem, campos)));
}

function saidaSemResposta() {
  return { ignorar: true, acao: 'sem_resposta', resposta: null, handoff: SEM_HANDOFF, incidentes: [] };
}

function saidaRespondida(texto, handoff) {
  return { ignorar: false, acao: 'respondido', resposta: texto, handoff, incidentes: [] };
}

/**
 * Escalada sem texto: o cliente não recebe mensagem e a conversa vai para um humano. Como o nó 13,
 * o handoff só é tentado fora da fila, sem um handoff anterior confirmado (não é idempotente) e
 * com `lead_id` do CRM; sem lead_id vira `{executado:false, ok:false}` + `handoff_sem_lead`.
 */
function escalar(reg, handoffAnterior, leadId, tipo, detalhe) {
  const incidentes = [incidente(tipo, detalhe)];
  let handoff = handoffAnterior;
  const jaNaFila = reg.fila || (handoffAnterior.executado === true && handoffAnterior.ok === true);
  if (!jaNaFila) {
    const tentativa = tentarHandoff(reg.perfil, leadId, 'escalada');
    handoff = tentativa.handoff;
    incidentes.push(...tentativa.incidentes);
  }
  return { ignorar: true, acao: 'escalado_humano', resposta: null, handoff, incidentes };
}

// lead_id do CRM no estado da conversa (null enquanto não houve o estado ou sem lead).
function leadIdDe(reg) {
  return reg.entrada && reg.entrada.estado ? reg.entrada.estado.lead_id : null;
}

// Handoff já ocorrido nas seções anteriores (a escalada não pode esquecê-lo).
function handoffAnteriorDe(reg) {
  return reg.decisao && reg.decisao.handoff ? reg.decisao.handoff : SEM_HANDOFF;
}

function ate(reg, secao) {
  const copia = { ...reg };
  for (const seguinte of SECOES.slice(SECOES.indexOf(secao))) delete copia[seguinte];
  return copia;
}

function resolvidoDe(reg) {
  return (reg.entrada && reg.entrada.resolvido) || (reg.decisao && reg.decisao.resolvido) || (reg.guarda && reg.guarda.resolvido) || null;
}

// Executa o cálculo de uma seção; exceção vira escalada com `erro_codigo` (nunca derruba o lote).
// `calcular` recebe um `progresso` ({incidentes, handoff}) onde registra o que já aconteceu: se a
// exceção vier depois de um handoff, a escalada não o repete nem esquece os incidentes.
function comProtecao(reg, secao, calcular) {
  const anterior = ate(reg, secao);
  const progresso = { incidentes: [], handoff: null };
  try {
    return { ...anterior, [secao]: calcular(anterior, progresso) };
  } catch (erro) {
    const detalhe = mensagemDe(erro);
    const handoff = progresso.handoff ?? handoffAnteriorDe(anterior);
    return {
      ...anterior,
      [secao]: {
        erro_codigo: detalhe,
        incidentes: progresso.incidentes,
        resolvido: escalar(anterior, handoff, leadIdDe(anterior), INCIDENTES.ERRO_CODIGO, detalhe)
      }
    };
  }
}

function contextoGuarda(reg) {
  return {
    handoff_ok: reg.decisao.handoff.ok === true || reg.fila,
    apresentacao_necessaria: reg.entrada.estado.apresentacao_necessaria
  };
}

// ---------------------------------------------------------------------------------------
// Etapa 1 — preparar (nós 01–04 do workflow)
// ---------------------------------------------------------------------------------------

function calcularEntrada(caso, ctx, reg) {
  const norma = normalizarEntrada(montarCorpo(caso, ctx.conversas));
  const base = {
    valido: norma.valido,
    responder: norma.responder,
    motivo_silencio: norma.motivo_silencio,
    mensagem: norma.conversa.mensagem,
    incidentes: []
  };
  if (!norma.valido) {
    return { ...base, incidentes: [incidente(INCIDENTES.PAYLOAD_INVALIDO, norma.motivo)], resolvido: saidaSemResposta() };
  }
  if (!norma.responder) {
    // Nó R0i do workflow: `alerta_laco` (primeiro silêncio de um laço robô↔robô) abre um incidente, sem texto do cliente.
    const incidentes = norma.alerta_laco === true ? [incidente(INCIDENTES.POSSIVEL_LACO_BOT)] : [];
    return { ...base, incidentes, resolvido: saidaSemResposta() };
  }

  const conversa = norma.conversa;
  const { hoje, dataHora } = dataHoraBrasilia(caso.em);
  const estado = montarEstado({
    respostaCrm: simularCrm(caso.lead, reg.perfil, { nome: conversa.nome, idSintetico: idDeLeadSintetico(caso.conv) }),
    historico: conversa.historico,
    agoraISO: caso.em
  });
  const historicoAnterior = historicoSemLote(conversa.historico, conversa.mensagem);
  const incidentes = estado.status_consulta === 'indisponivel' ? [incidente(INCIDENTES.CRM_INDISPONIVEL)] : [];
  const entrada = {
    ...base,
    hoje,
    data_hora: dataHora,
    estado,
    pedido_humano: detectarPedidoHumano(conversa.mensagem),
    historico_anterior: historicoAnterior,
    historico_prompt: formatarHistorico(historicoAnterior),
    mensagem_prompt: semChaves(conversa.mensagem),
    incidentes
  };
  if (reg.perfil === 'todos_llm_falham') {
    return { ...entrada, resolvido: escalar(reg, SEM_HANDOFF, estado.lead_id, INCIDENTES.TODOS_LLM_FALHARAM) };
  }
  return {
    ...entrada,
    pedido_extracao: {
      etapa: 'extrator',
      id: reg.id,
      template: 'extrator',
      variaveis: {
        DATA_HORA: dataHora,
        DADOS_CONHECIDOS: formatarDadosConhecidos(estado.campos_crm),
        HISTORICO: entrada.historico_prompt,
        MENSAGEM: entrada.mensagem_prompt
      }
    }
  };
}

/**
 * Etapa `preparar`: tudo o que não depende de LLM. Casos que não precisam de LLM (silêncio,
 * payload inválido, todos_llm_falham) já saem resolvidos; os demais ganham `pedido_extracao`.
 * @param {object} caso  item de `casos` do corpus
 * @param {{fonte: 'real'|'sint', conversas: object}} ctx
 */
export function prepararCaso(caso, ctx) {
  const base = {
    id: String(caso.id),
    fonte: ctx.fonte,
    categoria: caso.categoria ?? null,
    perfil: perfilDeFalha(caso, ctx.fonte),
    em: caso.em,
    fila: caso.fila === true
  };
  return comProtecao(base, 'entrada', (reg) => calcularEntrada(caso, ctx, reg));
}

// ---------------------------------------------------------------------------------------
// Etapa 2 — decidir (nós 05–10 do workflow)
// ---------------------------------------------------------------------------------------

function calcularDecisao(reg, saidaExtrator, ctx, progresso) {
  const entrada = reg.entrada;
  const incidentes = progresso.incidentes;
  if (reg.perfil === 'extrator_falha') incidentes.push(incidente(INCIDENTES.EXTRATOR_PRINCIPAL_FALHOU));
  const { extracao, valida } = interpretarExtracao(saidaExtrator);
  if (!valida) incidentes.push(incidente(INCIDENTES.EXTRACAO_INVALIDA));

  // Composição documentada em triagem.js para o nó "06 Decidir ação".
  const antes = normalizarCampos(entrada.estado.campos_crm, entrada.hoje).campos;
  const novos = normalizarCampos(extracao, entrada.hoje);
  const campos = normalizarCampos(mesclarCampos(antes, novos.campos), entrada.hoje).campos;
  const faltantes = camposFaltantes(campos);
  const quererHumano = extracao.quer_humano === true;
  const pedidoHumano = entrada.pedido_humano.explicito || quererHumano;
  const decisao = decidirAcao({ campos, faltantes, naFilaHumana: reg.fila, pedidoHumano });

  let handoff = SEM_HANDOFF;
  if (decisao.acao === 'handoff') {
    const tentativa = tentarHandoff(reg.perfil, entrada.estado.lead_id);
    handoff = tentativa.handoff;
    incidentes.push(...tentativa.incidentes);
  }
  progresso.handoff = handoff;

  const expedicoes = blocoExpedicoes2027({ agoraISO: reg.em, mensagem: entrada.mensagem, historicoTexto: entrada.historico_anterior });
  const situacao = montarSituacao({
    conversa: { na_fila_humana: reg.fila },
    estado: entrada.estado,
    decisao,
    handoff,
    expedicoes,
    agoraISO: reg.em
  });

  const tipo = reg.perfil === 'redator_falha' ? 'reserva' : 'principal';
  if (tipo === 'reserva') incidentes.push(incidente(INCIDENTES.REDATOR_PRINCIPAL_FALHOU));
  const template = tipo === 'reserva' ? 'redator_reserva' : 'redator';
  return {
    extracao_valida: valida,
    quer_humano: quererHumano,
    pedido_humano: pedidoHumano,
    campos,
    faltantes,
    descartados: novos.descartados,
    decisao,
    handoff,
    expedicoes: { ativo: expedicoes.ativo, relevante: expedicoes.relevante },
    situacao,
    incidentes,
    pedido_redacao: {
      etapa: 'redator',
      id: reg.id,
      tipo,
      template,
      variaveis: {
        SITUACAO: situacaoParaPrompt(situacao, ctx.prompts[template]),
        HISTORICO: entrada.historico_prompt,
        MENSAGEM: entrada.mensagem_prompt,
        DATA_HORA: entrada.data_hora
      },
      kb: kbDoRedator(tipo, reg.perfil, entrada.mensagem, campos, ctx)
    }
  };
}

/**
 * Etapa `decidir`: aplica a saída do extrator (objeto, JSON cru ou texto inválido) e o código
 * real de triagem/decisão; simula o handoff e monta o pedido do redator.
 * @param {object} reg  registro após `prepararCaso`
 * @param {*} saidaExtrator  `saida` do extrator para este caso (ignorada se o caso já está resolvido)
 * @param {{kb: function(string): Array<{caminho: string, texto: string}>, prompts: object}} ctx
 *   `prompts` (carregarPrompts) decide, por template, se {{SITUACAO}} leva ou não o título repetido.
 */
export function decidirCaso(reg, saidaExtrator, ctx) {
  if (!ctx || typeof ctx.prompts !== 'object' || ctx.prompts === null) throw new TypeError('decidirCaso: ctx.prompts é obrigatório');
  const anterior = ate(reg, 'decisao');
  if (resolvidoDe(anterior)) return anterior;
  return comProtecao(anterior, 'decisao', (r, progresso) => calcularDecisao(r, saidaExtrator, ctx, progresso));
}

// ---------------------------------------------------------------------------------------
// Etapa 3 — guardar (nó 12 do workflow)
// ---------------------------------------------------------------------------------------

function calcularGuarda(reg, textoRedator, ctx) {
  const original = typeof textoRedator === 'string' ? textoRedator : '';
  const contexto = contextoGuarda(reg);
  const avaliacao = avaliarSaida(original, contexto);
  const passada1 = { segura: avaliacao.segura, motivos: avaliacao.motivos };
  if (avaliacao.segura) {
    return { passada1, contexto, incidentes: [], resolvido: saidaRespondida(avaliacao.texto_normalizado, reg.decisao.handoff) };
  }
  return {
    passada1,
    contexto,
    incidentes: [],
    pedido_reescrita: {
      etapa: 'reescrita',
      id: reg.id,
      template: 'reescrita',
      variaveis: {
        MOTIVOS: avaliacao.motivos.join(', '),
        SITUACAO: situacaoParaPrompt(reg.decisao.situacao, ctx.prompts.reescrita),
        MENSAGEM: reg.entrada.mensagem_prompt,
        TEXTO_ORIGINAL: semChaves(original)
      }
    }
  };
}

/**
 * Etapa `guardar`: avalia o texto do redator. Segura => o caso fecha como `respondido`;
 * insegura => `pedido_reescrita` (a reescrita acontece uma vez, na etapa seguinte).
 * @param {{prompts: object}} ctx  `prompts.reescrita` define o valor de {{SITUACAO}} da reescrita
 */
export function guardarCaso(reg, textoRedator, ctx) {
  if (!ctx || typeof ctx.prompts !== 'object' || ctx.prompts === null) throw new TypeError('guardarCaso: ctx.prompts é obrigatório');
  const anterior = ate(reg, 'guarda');
  if (resolvidoDe(anterior)) return anterior;
  return comProtecao(anterior, 'guarda', (r) => calcularGuarda(r, textoRedator, ctx));
}

// ---------------------------------------------------------------------------------------
// Etapa 4 — finalizar (reescrita, segunda guarda, escalada)
// ---------------------------------------------------------------------------------------

function montarResultado(reg, saida, guarda2 = null) {
  const entrada = reg.entrada || {};
  const secoes = [reg.entrada, reg.decisao, reg.guarda].filter(Boolean);
  const erro = secoes.map((secao) => secao.erro_codigo).find(Boolean);
  // Seção que falhou por exceção só tem `erro_codigo` e `resolvido`: conta como não calculada.
  const decisao = reg.decisao && reg.decisao.decisao ? reg.decisao : null;
  const guarda = reg.guarda && reg.guarda.passada1 ? reg.guarda : null;
  const pedidoHumano = decisao ? decisao.pedido_humano : entrada.pedido_humano ? entrada.pedido_humano.explicito : null;
  return {
    id: reg.id,
    fonte: reg.fonte,
    categoria: reg.categoria,
    perfil: reg.perfil,
    em: reg.em,
    mensagem: entrada.mensagem ?? '',
    responder: entrada.responder === true,
    motivo_silencio: entrada.motivo_silencio ?? null,
    fila: reg.fila,
    status_consulta: entrada.estado ? entrada.estado.status_consulta : null,
    pedido_humano: pedidoHumano,
    decisao: decisao ? decisao.decisao : null,
    faltantes: decisao ? decisao.faltantes : null,
    descartados_n: decisao ? decisao.descartados.length : 0,
    expedicoes: decisao ? decisao.expedicoes : null,
    redator: decisao ? decisao.pedido_redacao.tipo : null,
    guarda1: guarda ? guarda.passada1 : null,
    guarda2,
    reescrita: Boolean(guarda && guarda.pedido_reescrita),
    contexto_guarda: guarda ? guarda.contexto : null,
    ignorar: saida.ignorar,
    acao: saida.acao,
    resposta: saida.resposta,
    handoff: saida.handoff.executado === true && saida.handoff.ok === true,
    handoff_detalhe: saida.handoff,
    incidentes: [...secoes.flatMap((secao) => secao.incidentes), ...saida.incidentes],
    ...(erro ? { erro_codigo: erro } : {})
  };
}

function calcularFinal(reg, textoReescrita) {
  const resolvido = resolvidoDe(reg);
  if (resolvido) return montarResultado(reg, resolvido);
  const original = typeof textoReescrita === 'string' ? textoReescrita : '';
  const avaliacao = avaliarSaida(original, reg.guarda.contexto);
  const passada2 = { segura: avaliacao.segura, motivos: avaliacao.motivos };
  const saida = avaliacao.segura
    ? saidaRespondida(avaliacao.texto_normalizado, reg.decisao.handoff)
    : escalar(reg, reg.decisao.handoff, leadIdDe(reg), INCIDENTES.GUARDA_REPROVOU_REESCRITA);
  return montarResultado(reg, saida, passada2);
}

/**
 * Etapa `finalizar`: fecha o caso. Se a guarda barrou o primeiro texto, avalia a reescrita; a
 * segunda reprovação escala para humano. Casos resolvidos antes só ganham o resultado.
 */
export function finalizarCaso(reg, textoReescrita) {
  const anterior = ate(reg, 'final');
  try {
    return { ...anterior, final: calcularFinal(anterior, textoReescrita) };
  } catch (erro) {
    const detalhe = mensagemDe(erro);
    const saida = escalar(anterior, handoffAnteriorDe(anterior), leadIdDe(anterior), INCIDENTES.ERRO_CODIGO, detalhe);
    return { ...anterior, final: { ...montarResultado(anterior, saida), erro_codigo: detalhe } };
  }
}

// ---------------------------------------------------------------------------------------
// Pedidos ao LLM e execução completa em memória
// ---------------------------------------------------------------------------------------

/**
 * O pedido ao LLM de uma etapa ('extrator' | 'redator' | 'reescrita'), ou null quando o caso
 * não precisa de LLM nessa etapa (já resolvido, ou etapa ainda não calculada).
 */
export function pedidoDe(reg, etapa) {
  if (etapa === 'extrator') return (reg.entrada && reg.entrada.pedido_extracao) || null;
  if (etapa === 'redator') return (reg.decisao && reg.decisao.pedido_redacao) || null;
  if (etapa === 'reescrita') return (reg.guarda && reg.guarda.pedido_reescrita) || null;
  throw new Error(`etapa de LLM desconhecida: ${etapa}`);
}

function chamarLlm(papel, pedido, prompts) {
  return pedido ? papel({ ...pedido, prompt: montarPrompt(pedido, prompts) }) : undefined;
}

/**
 * Roda as 4 etapas em memória com um LLM injetável (modo falso dos testes):
 * `llm = { extrator(pedido), redator(pedido), reescrita(pedido) }`, cada um devolvendo a saída
 * do papel. O `pedido` traz `prompt` já preenchido com os prompts reais de `ctx.prompts`.
 */
export function simularCaso(caso, ctx, llm) {
  let reg = prepararCaso(caso, ctx);
  reg = decidirCaso(reg, chamarLlm(llm.extrator, pedidoDe(reg, 'extrator'), ctx.prompts), ctx);
  reg = guardarCaso(reg, chamarLlm(llm.redator, pedidoDe(reg, 'redator'), ctx.prompts), ctx);
  return finalizarCaso(reg, chamarLlm(llm.reescrita, pedidoDe(reg, 'reescrita'), ctx.prompts));
}
