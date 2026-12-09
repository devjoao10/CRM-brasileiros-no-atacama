// BIA-RESILIENCIA-01 — Task 5b: prompts, corpo do webhook, data/hora e os textos que entram nos prompts.
//
// Parte do replay local da Bia V4 (pipeline.mjs usa e reexporta tudo o que está aqui). Este módulo só
// importa de n8n/bia_v4/code/ o corte do lote atual (entrada.js); o resto lê os prompts e monta os
// textos que entram neles.
//   - hash FNV-1a, data/hora em Brasília ({{DATA_HORA}}) e o corpo equivalente ao que o Conversas manda;
//   - carga e preenchimento dos prompts (linha 1 descartada, marcadores trocados numa passada só);
//   - regras dos Code nodes do workflow que decidem o TEXTO dos marcadores: sem chaves, dados
//     conhecidos e SITUAÇÃO sem o título repetido (portas, comparadas com o arquivo do nó ou do build
//     nos testes de paridade) e o histórico sem o lote atual (a própria função de entrada.js).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A única função do código de n8n/bia_v4/code/ que este módulo usa: o corte do lote atual (entrada.js).
const { separarLoteAtual } = createRequire(import.meta.url)('../code/entrada.js');

const PASTA_PROMPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'prompts');

const WHATSAPP_FICTICIO = '5511900000000';
const HISTORICO_VAZIO = '(sem mensagens anteriores)';

// Brasil não tem horário de verão desde 2019: America/Sao_Paulo é UTC-3 o ano todo.
const DESLOCAMENTO_BRASILIA_MS = -3 * 60 * 60 * 1000;
const DIAS_SEMANA = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const INSTANTE_COM_FUSO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

// ---------------------------------------------------------------------------------------
// Hash, data/hora e corpo do webhook
// ---------------------------------------------------------------------------------------

/** FNV-1a de 32 bits sobre os bytes UTF-8 do texto. */
export function fnv1a32(texto) {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(texto)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Data de hoje (AAAA-MM-DD) e o texto de {{DATA_HORA}} ("domingo, 15/11/2026 12:00") em
 * America/Sao_Paulo. Exige instante com fuso explícito (Z ou ±hh:mm).
 */
export function dataHoraBrasilia(emISO) {
  const texto = typeof emISO === 'string' ? emISO.trim() : '';
  if (!INSTANTE_COM_FUSO.test(texto)) {
    throw new TypeError(`data/hora inválida ou sem fuso explícito: ${JSON.stringify(emISO)}`);
  }
  const instante = Date.parse(texto.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (!Number.isFinite(instante)) throw new TypeError(`data/hora inválida: ${JSON.stringify(emISO)}`);
  const local = new Date(instante + DESLOCAMENTO_BRASILIA_MS);
  const dois = (numero) => String(numero).padStart(2, '0');
  const dia = dois(local.getUTCDate());
  const mes = dois(local.getUTCMonth() + 1);
  const ano = local.getUTCFullYear();
  return {
    hoje: `${ano}-${mes}-${dia}`,
    dataHora: `${DIAS_SEMANA[local.getUTCDay()]}, ${dia}/${mes}/${ano} ${dois(local.getUTCHours())}:${dois(local.getUTCMinutes())}`
  };
}

// O Conversas real só tem ids numéricos. Número passa como está (inclusive o inválido, para
// exercitar o payload inválido); texto numérico vira número; outro texto ("s-001") vira um
// inteiro positivo estável derivado do hash.
function idDaConversa(conv) {
  if (typeof conv === 'number') return conv;
  if (typeof conv === 'string' && conv.trim() !== '') {
    if (/^\d+$/.test(conv.trim())) return Number(conv.trim());
    return 1_000_000 + (fnv1a32(`conv:${conv}`) % 9_000_000);
  }
  return conv ?? null;
}

function historicoDoCaso(caso, conversas) {
  const mensagens = conversas[String(caso.conv)];
  if (!Array.isArray(mensagens)) throw new TypeError(`conversa ${String(caso.conv)} não existe no corpus`);
  const [inicio, fim] = caso.h;
  return mensagens.slice(inicio, fim).map((mensagem) => ({
    direction: mensagem.d === 'c' ? 'inbound' : 'outbound',
    content: mensagem.t,
    type: 'text'
  }));
}

/** Corpo equivalente ao que o Conversas manda ao webhook `agent-bia`. */
export function montarCorpo(caso, conversas) {
  const lead = caso.lead !== null && typeof caso.lead === 'object' ? caso.lead : null;
  return {
    conversation_id: idDaConversa(caso.conv),
    lead_id: lead !== null && lead.id !== undefined ? lead.id : null,
    whatsapp: WHATSAPP_FICTICIO,
    nome: lead !== null && typeof lead.nome === 'string' ? lead.nome : '',
    mensagem: caso.msg,
    historico: historicoDoCaso(caso, conversas),
    na_fila_humana: caso.fila === true
  };
}

// ---------------------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------------------

export const ARQUIVOS_PROMPTS = {
  extrator: 'extrator.md',
  redator: 'redator_sistema.md',
  redator_reserva: 'redator_reserva.md',
  reescrita: 'reescrita.md'
};

/**
 * Lê os 4 prompts do workflow e descarta a linha 1 (comentário de cabeçalho), como a montagem
 * do workflow faz. É o único ponto de leitura de arquivo deste módulo.
 */
export function carregarPrompts(pasta = PASTA_PROMPTS) {
  const prompts = {};
  for (const [nome, arquivo] of Object.entries(ARQUIVOS_PROMPTS)) {
    const linhas = readFileSync(path.join(pasta, arquivo), 'utf8').replace(/\r\n?/g, '\n').split('\n');
    if (!/^\s*<!--.*-->\s*$/.test(linhas[0])) {
      throw new Error(`${arquivo}: a linha 1 deveria ser o comentário de cabeçalho (<!-- … -->)`);
    }
    prompts[nome] = linhas.slice(1).join('\n').trim();
  }
  return prompts;
}

/**
 * Troca {{MARCADOR}} pelos valores numa passada só: o que foi inserido nunca é reexpandido
 * (uma mensagem de cliente com "{{SITUACAO}}" fica como texto). Marcador sem valor é erro.
 */
export function preencher(template, valores) {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_, nome) => {
    if (!Object.prototype.hasOwnProperty.call(valores, nome)) throw new Error(`marcador {{${nome}}} sem valor`);
    return String(valores[nome]);
  });
}

/** Prompt completo de um pedido ao LLM (template do pedido + variáveis). */
export function montarPrompt(pedido, prompts) {
  const template = prompts[pedido.template];
  if (typeof template !== 'string') throw new Error(`prompt desconhecido: ${pedido.template}`);
  return preencher(template, pedido.variaveis);
}

// ---------------------------------------------------------------------------------------
// Textos que entram nos prompts (portas das regras do workflow)
// ---------------------------------------------------------------------------------------

// No Basic LLM Chain uma chave vira variável de template do LangChain: o que vem do cliente, do
// CRM ou de um modelo entra nos prompts com as chaves trocadas por parênteses. Porta de
// `noSemChaves` (workflow/nos/_auxiliares.js).
export function semChaves(valor) {
  return String(valor === undefined || valor === null ? '' : valor).replace(/[{]/g, '(').replace(/[}]/g, ')');
}

/**
 * O histórico SEM o lote atual: os itens que o nó 01 manda para o marcador HISTORICO dos prompts. Não
 * é mais uma porta: é a MESMA função do módulo (`separarLoteAtual`, entrada.js), a única regra do corte
 * (que também trata a cauda de respostas da Bia gravadas depois do lote e a reação na fronteira). O nó
 * 01 chama a mesma função, então não há dois lados para divergir.
 * @param {Array<{papel: string, texto: string}>} historico  histórico normalizado (entrada.js)
 * @param {string} mensagem  mensagem atual normalizada (entrada.js)
 */
export function historicoSemLote(historico, mensagem) {
  return separarLoteAtual(historico, mensagem).anteriores;
}

/** Texto de {{HISTORICO}}: "Cliente: …" / "Bia: …", uma linha por item, sem chaves. */
export function formatarHistorico(itens) {
  if (itens.length === 0) return HISTORICO_VAZIO;
  return itens.map((item) => `${item.papel === 'cliente' ? 'Cliente' : 'Bia'}: ${semChaves(item.texto)}`).join('\n');
}

/**
 * Texto de {{DADOS_CONHECIDOS}}: "campo: valor" por linha do que o CRM já sabe, para o extrator
 * devolver as listas completas; "nenhum" se nada. Porta de `noDadosConhecidos`
 * (workflow/nos/04_estado_da_conversa.js).
 */
export function formatarDadosConhecidos(campos) {
  const linhas = Object.entries(campos).map(([campo, valor]) => `${campo}: ${Array.isArray(valor) ? valor.join(', ') : valor}`);
  return linhas.length > 0 ? semChaves(linhas.join('\n')) : 'nenhum';
}

// O bloco de montarSituacao começa com "SITUAÇÃO ATUAL (...)". Se o prompt já traz esse título
// logo antes do marcador, entra a versão sem o título (senão o título saía duas vezes). Espelha
// TITULO_ANTES_DO_MARCADOR do build.mjs e `situacao_prompt_sem_titulo` do nó 10.
export const TITULO_ANTES_DO_MARCADOR = /SITUAÇÃO ATUAL[^\n]*\n?[ \t]*$/u;
export const TITULO_DA_SITUACAO = /^SITUAÇÃO ATUAL\s*/u;

/** Valor de {{SITUACAO}} para um prompt: sem o título repetido, sem chaves. */
export function situacaoParaPrompt(situacao, template) {
  const partes = template.split('{{SITUACAO}}');
  if (partes.length !== 2) throw new Error('o harness trata exatamente um {{SITUACAO}} por prompt');
  const semTitulo = TITULO_ANTES_DO_MARCADOR.test(partes[0]);
  return semChaves(semTitulo ? situacao.replace(TITULO_DA_SITUACAO, '') : situacao);
}
