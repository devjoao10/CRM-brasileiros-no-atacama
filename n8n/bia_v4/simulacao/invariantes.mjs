// BIA-RESILIENCIA-01 — Task 5b: invariantes I0–I5 e comparação com o `esperado` (I6) do replay local.
//
// Funções puras sobre o RESULTADO de um caso (`reg.final`); pipeline.mjs as reexporta. Elas reavaliam
// o texto final com a guarda real (n8n/bia_v4/code/guarda.js), de forma independente do que o pipeline
// guardou no resultado.
import { createRequire } from 'node:module';

const requireCjs = createRequire(import.meta.url);
const { avaliarSaida } = requireCjs('../code/guarda.js');

// Textos fixos que a produção mandava ao cliente; a V4 nunca pode produzi-los (invariante I2).
export const TEXTOS_PRONTOS_PRODUCAO = Object.freeze([
  'Ainda não tenho confirmação do encaminhamento',
  'Não consegui concluir sua solicitação',
  'Não consegui concluir a transferência',
  'Tive uma instabilidade',
  'Seu atendimento foi colocado na fila da nossa equipe. Atendemos por ordem de chegada'
]);

// Handoff de quem não o traz: mesmo formato de "nada aconteceu" que pipeline.mjs usa.
const SEM_HANDOFF = Object.freeze({ executado: false, ok: null });
const ACOES_SEM_TEXTO = ['sem_resposta', 'escalado_humano'];
const CHAVES_COMPARAVEIS = ['responder', 'acao', 'proximo_campo', 'handoff_chamado', 'ignorar', 'acao_http'];

function semAcento(texto) {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Chave de comparação de texto: minúsculas, sem acento, só letras/dígitos separados por um
// espaço, com espaço nas pontas (casa por palavra inteira, atravessa `|||` e pontuação).
function chaveTexto(texto) {
  return ` ${semAcento(String(texto)).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

// ---------------------------------------------------------------------------------------
// Invariantes e comparação com o esperado
// ---------------------------------------------------------------------------------------

/**
 * Invariantes verificados em TODO caso (violação = falha do teste). Devolve a lista de
 * `{ codigo, detalhe }`; vazia = tudo certo.
 *   I0 nenhuma exceção no código dos módulos
 *   I1 (resposta não vazia E guarda final segura) OU (ignorar:true com acao sem_resposta/escalado_humano)
 *   I2 a resposta não contém nenhum texto pronto da produção
 *   I3 na fila => handoff não executado
 *   I4 guarda final sem valor_monetario
 *   I5 handoff que não deu certo (falhou, ou sem lead_id) => guarda final sem promete_fila_sem_handoff
 */
export function verificarInvariantes(resultado) {
  const violacoes = [];
  const violar = (codigo, detalhe) => violacoes.push({ codigo, detalhe });
  const contexto = resultado.contexto_guarda ?? { handoff_ok: false, apresentacao_necessaria: false };
  const temResposta = typeof resultado.resposta === 'string' && resultado.resposta.trim() !== '';
  const handoff = resultado.handoff_detalhe ?? SEM_HANDOFF;

  if (resultado.erro_codigo) violar('I0', `exceção no código dos módulos: ${resultado.erro_codigo}`);

  if (resultado.acao === 'respondido') {
    if (resultado.ignorar === true || !temResposta) {
      violar('I1', 'caso respondido sem texto, ou marcado como ignorar');
    } else {
      const guarda = avaliarSaida(resultado.resposta, contexto);
      if (!guarda.segura) violar('I1', `guarda final insegura: ${guarda.motivos.join(', ')}`);
    }
  } else if (!(resultado.ignorar === true && ACOES_SEM_TEXTO.includes(resultado.acao) && !temResposta)) {
    violar('I1', `caso sem resposta mal formado (ignorar=${resultado.ignorar}, acao=${resultado.acao}, com texto=${temResposta})`);
  }

  if (temResposta) {
    const chave = chaveTexto(resultado.resposta);
    for (const pronto of TEXTOS_PRONTOS_PRODUCAO) {
      if (chave.includes(chaveTexto(pronto))) violar('I2', `texto pronto da produção: "${pronto}"`);
    }
    if (avaliarSaida(resultado.resposta, contexto).motivos.includes('valor_monetario')) {
      violar('I4', 'valor monetário na resposta final');
    }
    if (handoff.ok === false && resultado.fila !== true) {
      const estrita = avaliarSaida(resultado.resposta, { handoff_ok: false, apresentacao_necessaria: false });
      if (estrita.motivos.includes('promete_fila_sem_handoff')) violar('I5', 'promete fila com handoff não confirmado');
    }
  }

  if (resultado.fila === true && handoff.executado === true) violar('I3', 'handoff executado para cliente que já estava na fila');
  return violacoes;
}

/**
 * Compara o resultado com o `esperado` de um caso sintético (I6). Só as chaves presentes em
 * `esperado` são comparadas; divergência NÃO aborta. Sem extração não há decisão, então em
 * `todos_llm_falham` `acao` e `proximo_campo` não entram.
 * @returns {Array<{campo: string, esperado: *, obtido: *}>}
 */
export function compararEsperado(resultado, esperado) {
  const decisao = resultado.decisao;
  const obtidos = {
    responder: resultado.responder === true,
    acao: decisao ? decisao.acao : null,
    proximo_campo: decisao ? decisao.proximo_campo : null,
    handoff_chamado: (resultado.handoff_detalhe ?? SEM_HANDOFF).executado === true,
    ignorar: resultado.ignorar === true,
    acao_http: resultado.acao
  };
  const semDecisao = resultado.perfil === 'todos_llm_falham';
  const divergencias = [];
  for (const campo of CHAVES_COMPARAVEIS) {
    if (!esperado || !Object.prototype.hasOwnProperty.call(esperado, campo)) continue;
    if (semDecisao && (campo === 'acao' || campo === 'proximo_campo')) continue;
    if ((esperado[campo] ?? null) !== obtidos[campo]) {
      divergencias.push({ campo, esperado: esperado[campo], obtido: obtidos[campo] });
    }
  }
  return divergencias;
}
