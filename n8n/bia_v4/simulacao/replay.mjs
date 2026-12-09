// BIA-RESILIENCIA-01 — Task 5b: CLI do replay local da Bia V4.
//
// Roda TODAS as mensagens reais já recebidas (corpus anonimizado) e os casos sintéticos pelo
// MESMO código e prompts do workflow V4 (pipeline.mjs). O LLM é um agente Claude que lê um
// arquivo de lote e escreve a saída; o harness não chama nenhum LLM.
//
//   node n8n/bia_v4/simulacao/replay.mjs preparar  --fonte real|sint --lote N [--tamanho 40] [--corpus arquivo]
//   node n8n/bia_v4/simulacao/replay.mjs decidir   --dir <lote>
//   node n8n/bia_v4/simulacao/replay.mjs guardar   --dir <lote>
//   node n8n/bia_v4/simulacao/replay.mjs finalizar --dir <lote>
//   node n8n/bia_v4/simulacao/replay.mjs reaproveitar --de <backup do lote> --dir <lote>
//   node n8n/bia_v4/simulacao/replay.mjs status
//   node n8n/bia_v4/simulacao/replay.mjs relatorio [--saida arquivo.md]
//
// Fluxo de um lote (pasta corpus_local/lotes/<fonte>-<NN>/, ignorada pelo git):
//   preparar  -> extrator.md     => agente escreve extrator_saida.jsonl  {"id","saida"}
//   decidir   -> redator.md      => agente escreve redator_saida.jsonl   {"id","texto"}
//   guardar   -> reescrita.md    => agente escreve reescrita_saida.jsonl {"id","texto"}
//   finalizar -> resultado.jsonl (+ invariantes e comparação com `esperado`)
// `estado.json` guarda o intermediário. Cada etapa valida a entrada (ids faltando => erro que
// lista os ids) e é idempotente: refazê-la dá o mesmo resultado e invalida as seguintes. Só
// `preparar` apaga as saídas dos agentes (*_saida.jsonl) e o resultado do lote: ele recomeça tudo.
// `preparar` também guarda no estado.json a impressão digital dos prompts e módulos de hoje
// (fontes.mjs); decidir, guardar e finalizar recusam rodar se ela mudou. Nenhum arquivo para o
// agente leva `prod`, `esperado`, `criterio_qualidade` nem o perfil de falha.
//
// `reaproveitar` (reaproveitar.mjs) refaz um lote depois de uma mudança em code/ ou nos prompts sem
// repetir o trabalho dos agentes: com o lote preparado de novo, copia de um backup do lote já
// finalizado as saídas dos casos cujo prompt não mudou, roda as etapas determinísticas e deixa
// pendentes (`<papel>_pendente.md`) só os casos que um agente precisa refazer.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { arquivosAlterados, calcularFontes } from './fontes.mjs';
import { buscarKb, carregarKb } from './kb_local.mjs';
import {
  PERFIS,
  carregarPrompts,
  compararEsperado,
  dataHoraBrasilia,
  decidirCaso,
  finalizarCaso,
  guardarCaso,
  montarPrompt,
  pedidoDe,
  prepararCaso,
  verificarInvariantes
} from './pipeline.mjs';
import { ARQUIVOS_PENDENTES, reaproveitarLote } from './reaproveitar.mjs';
import { agregar, renderizarRelatorio } from './relatorio.mjs';

export class ErroReplay extends Error {
  constructor(mensagem) {
    super(mensagem);
    this.name = 'ErroReplay';
  }
}

const PASTA = path.dirname(fileURLToPath(import.meta.url));
const RAIZ_REPO = path.resolve(PASTA, '..', '..', '..');
const TAMANHO_PADRAO = 40;
const ETAPAS = ['preparar', 'decidir', 'guardar', 'finalizar'];
const SAIDAS_DOS_AGENTES = ['extrator_saida.jsonl', 'redator_saida.jsonl', 'reescrita_saida.jsonl'];
const LIMITE_IDS_NA_MENSAGEM = 40;
const CARACTERES_POR_TOKEN = 3.5;

const PADRAO = {
  lotesDir: path.join(PASTA, 'corpus_local', 'lotes'),
  corpus: {
    real: path.join(PASTA, 'corpus_local', 'corpus_real.json'),
    sint: path.join(PASTA, 'casos_sinteticos.json')
  },
  kbDir: path.join(RAIZ_REPO, 'bna_agent_context'),
  promptsDir: path.join(PASTA, '..', 'prompts')
};

/**
 * Ambiente do CLI (caminhos e dependências). `kb` é uma função (consulta) => trechos; ausente, a
 * base é carregada de `kbDir` na primeira vez que precisa. Os prompts vêm sempre de `promptsDir`
 * (o hash das fontes de cada lote é calculado sobre essa mesma pasta).
 */
export function criarAmbiente(sobrescritas = {}) {
  return { ...PADRAO, ...sobrescritas, corpus: { ...PADRAO.corpus, ...(sobrescritas.corpus ?? {}) } };
}

function promptsDe(amb) {
  if (!amb.prompts) amb.prompts = carregarPrompts(amb.promptsDir);
  return amb.prompts;
}

function kbDe(amb) {
  if (!amb.kb) {
    const indice = carregarKb(amb.kbDir, 'bna_agent_context');
    amb.kb = (consulta) => buscarKb(indice, consulta);
  }
  return amb.kb;
}

// ---------------------------------------------------------------------------------------
// Arquivos
// ---------------------------------------------------------------------------------------

function listarIds(ids) {
  const mostrados = ids.slice(0, LIMITE_IDS_NA_MENSAGEM).join(', ');
  return ids.length > LIMITE_IDS_NA_MENSAGEM ? `${mostrados}, … e mais ${ids.length - LIMITE_IDS_NA_MENSAGEM}` : mostrados;
}

function lerJson(arquivo, descricao) {
  if (!existsSync(arquivo)) throw new ErroReplay(`${descricao} não encontrado: ${arquivo}`);
  try {
    return JSON.parse(readFileSync(arquivo, 'utf8').replace(/^\ufeff/, ''));
  } catch (erro) {
    throw new ErroReplay(`${descricao} não é JSON válido (${arquivo}): ${erro.message}`);
  }
}

function gravar(dir, nome, conteudo) {
  writeFileSync(path.join(dir, nome), conteudo.endsWith('\n') ? conteudo : `${conteudo}\n`);
}

// Apaga os arquivos que existirem e devolve os nomes dos que foram apagados.
function remover(dir, nomes) {
  const apagados = nomes.filter((nome) => existsSync(path.join(dir, nome)));
  for (const nome of apagados) rmSync(path.join(dir, nome), { force: true });
  return apagados;
}

// Linhas de um .jsonl: { itens: [{ linha, valor }], invalidas: [linha] } (linhas em branco são ignoradas).
function lerJsonl(arquivo) {
  const itens = [];
  const invalidas = [];
  const linhas = readFileSync(arquivo, 'utf8').replace(/^\ufeff/, '').split(/\r?\n/);
  linhas.forEach((texto, indice) => {
    if (texto.trim() === '') return;
    try {
      itens.push({ linha: indice + 1, valor: JSON.parse(texto) });
    } catch {
      invalidas.push(indice + 1);
    }
  });
  return { itens, invalidas };
}

function idsDoJsonl(arquivo) {
  if (!existsSync(arquivo)) return new Set();
  const { itens } = lerJsonl(arquivo);
  return new Set(itens.filter((i) => i.valor && i.valor.id !== undefined).map((i) => String(i.valor.id)));
}

/**
 * Lê a saída de um agente (`campo` = "saida" ou "texto") e confere que todos os ids pedidos
 * estão lá. Linha inválida, linha sem id/campo ou id faltando é erro; id sobrando é ignorado.
 * Se o mesmo id aparece mais de uma vez, vale a última linha.
 */
function lerSaidas(arquivo, campo, idsPedidos) {
  const nome = path.basename(arquivo);
  const valores = new Map();
  if (idsPedidos.length === 0 && !existsSync(arquivo)) return { valores, sobrando: 0 };
  if (!existsSync(arquivo)) {
    throw new ErroReplay(`${nome} não existe: o agente precisa escrevê-lo (${idsPedidos.length} casos, pasta ${path.dirname(arquivo)})`);
  }
  const { itens, invalidas } = lerJsonl(arquivo);
  if (invalidas.length) {
    throw new ErroReplay(`${nome}: ${invalidas.map((n) => `linha ${n}`).join(', ')} não é JSON válido (uma linha JSON por caso)`);
  }
  const defeitos = [];
  for (const { linha, valor } of itens) {
    const objeto = valor !== null && typeof valor === 'object' && !Array.isArray(valor);
    if (!objeto || valor.id === undefined || valor.id === null) defeitos.push(`linha ${linha}: falta "id"`);
    else if (!Object.prototype.hasOwnProperty.call(valor, campo)) defeitos.push(`linha ${linha}: falta "${campo}"`);
    else if (campo === 'texto' && typeof valor.texto !== 'string') defeitos.push(`linha ${linha}: "texto" precisa ser texto`);
    else valores.set(String(valor.id), valor[campo]);
  }
  if (defeitos.length) throw new ErroReplay(`${nome}: ${defeitos.slice(0, 10).join('; ')}`);
  const faltando = idsPedidos.filter((id) => !valores.has(id));
  if (faltando.length) {
    throw new ErroReplay(`${nome}: faltam ${faltando.length} de ${idsPedidos.length} ids: ${listarIds(faltando)}`);
  }
  const pedidos = new Set(idsPedidos);
  return { valores, sobrando: [...valores.keys()].filter((id) => !pedidos.has(id)).length };
}

// ---------------------------------------------------------------------------------------
// Corpus
// ---------------------------------------------------------------------------------------

function errosDoCaso(caso, conversas, fonte) {
  const erros = [];
  if (caso.id === undefined || caso.id === null || String(caso.id).trim() === '') erros.push('sem id');
  try {
    dataHoraBrasilia(caso.em);
  } catch {
    erros.push('"em" precisa ser ISO com fuso (ex.: 2026-11-15T15:00:00Z)');
  }
  const conversa = conversas[String(caso.conv)];
  if (!Array.isArray(conversa)) {
    erros.push(`conversa ${String(caso.conv)} não existe`);
  } else {
    const [inicio, fim] = Array.isArray(caso.h) ? caso.h : [];
    if (!Number.isInteger(inicio) || !Number.isInteger(fim) || inicio < 0 || fim > conversa.length || inicio >= fim) {
      erros.push(`"h" inválido (${JSON.stringify(caso.h)}) para conversa de ${conversa.length} mensagens`);
    } else if (conversa.slice(inicio, fim).some((m) => !m || !['c', 'b'].includes(m.d) || typeof m.t !== 'string')) {
      erros.push('mensagem do histórico sem "d" (c|b) ou sem "t" (texto)');
    }
  }
  if (typeof caso.msg !== 'string') erros.push('"msg" precisa ser texto');
  if (caso.fila !== undefined && typeof caso.fila !== 'boolean') erros.push('"fila" precisa ser booleano');
  if (caso.lead !== null && caso.lead !== undefined && (typeof caso.lead !== 'object' || !Number.isInteger(caso.lead.s))) {
    erros.push('"lead" precisa ser null ou objeto com "s" numérico');
  }
  if (fonte === 'sint' && caso.perfil_falha != null && !PERFIS.includes(caso.perfil_falha)) {
    erros.push(`perfil_falha desconhecido: ${caso.perfil_falha}`);
  }
  return erros;
}

function validarCorpus(corpus, fonte) {
  if (corpus === null || typeof corpus !== 'object') return ['o corpus não é um objeto JSON'];
  if (corpus.conversas === null || typeof corpus.conversas !== 'object') return ['falta "conversas"'];
  if (!Array.isArray(corpus.casos) || corpus.casos.length === 0) return ['"casos" ausente ou vazio'];
  const problemas = [];
  const vistos = new Set();
  for (const caso of corpus.casos) {
    const id = String(caso && caso.id);
    const erros = caso && typeof caso === 'object' ? errosDoCaso(caso, corpus.conversas, fonte) : ['caso não é um objeto'];
    if (vistos.has(id)) erros.push('id repetido');
    vistos.add(id);
    for (const erro of erros) problemas.push(`${id}: ${erro}`);
  }
  return problemas;
}

function carregarCorpus(fonte, arquivo) {
  const corpus = lerJson(arquivo, `corpus ${fonte}`);
  const problemas = validarCorpus(corpus, fonte);
  if (problemas.length) {
    throw new ErroReplay(`corpus ${fonte} inválido (${problemas.length} problemas): ${listarIds(problemas)}`);
  }
  return corpus;
}

// Real: ordenado por `em`; sintético: por `id`. Desempates por id, sempre como texto.
function ordenarCasos(casos, fonte) {
  const comparar = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const porId = (a, b) => comparar(String(a.id), String(b.id));
  return [...casos].sort(fonte === 'real' ? (a, b) => Date.parse(a.em) - Date.parse(b.em) || porId(a, b) : porId);
}

// ---------------------------------------------------------------------------------------
// Estado do lote
// ---------------------------------------------------------------------------------------

function nomeDoLote(fonte, lote) {
  return `${fonte}-${String(lote).padStart(2, '0')}`;
}

function lerEstado(dir) {
  const arquivo = path.join(dir, 'estado.json');
  if (!existsSync(arquivo)) throw new ErroReplay(`lote não preparado: ${dir} (rode \`preparar\` primeiro)`);
  return lerJson(arquivo, 'estado.json');
}

function gravarEstado(dir, estado) {
  gravar(dir, 'estado.json', JSON.stringify(estado, null, 2));
}

// Aceita o caminho da pasta ou só o nome do lote (ex.: real-01).
function resolverDir(valor, amb) {
  if (existsSync(valor)) return path.resolve(valor);
  const curto = path.join(amb.lotesDir, valor);
  if (existsSync(curto)) return curto;
  throw new ErroReplay(`lote não encontrado: ${valor}`);
}

function abrirLote(opcoes, amb, comando) {
  if (!opcoes.dir) throw new ErroReplay(`${comando}: informe --dir <pasta do lote>`);
  const dir = resolverDir(opcoes.dir, amb);
  const estado = lerEstado(dir);
  const atual = ETAPAS.indexOf(estado.etapa);
  const desejada = ETAPAS.indexOf(comando);
  if (atual < desejada - 1) {
    const faltam = ETAPAS.slice(atual + 1, desejada).join(', ');
    throw new ErroReplay(`${comando}: o lote ${estado.nome} está na etapa ${estado.etapa}; rode antes: ${faltam}`);
  }
  exigirFontesAtuais(estado, amb, comando);
  return { dir, estado };
}

// Os prompts e módulos de hoje têm de ser os do `preparar` do lote: a saída de um agente só vale
// para o prompt que ele leu. Se mudaram, o lote precisa ser preparado de novo.
function exigirFontesAtuais(estado, amb, comando) {
  const atuais = calcularFontes(amb.promptsDir);
  if (estado.fontes && estado.fontes.hash === atuais.hash) return;
  const quais = estado.fontes ? arquivosAlterados(estado.fontes, atuais).join(', ') : 'o lote foi preparado sem a impressão das fontes';
  throw new ErroReplay(
    `${comando}: os prompts ou módulos mudaram desde o \`preparar\` do lote ${estado.nome} (${quais}). ` +
      `Rode \`preparar --fonte ${estado.fonte} --lote ${estado.lote} --tamanho ${estado.tamanho}\` de novo: isso apaga as saídas dos agentes deste lote, que precisam ser refeitas.`
  );
}

// ---------------------------------------------------------------------------------------
// Arquivos de lote para o agente (markdown)
// ---------------------------------------------------------------------------------------

// Bloco de código com cerca mais longa que qualquer sequência de crases do conteúdo: o texto do
// cliente nunca fecha o bloco nem vira cabeçalho "### CASO".
function cerca(texto) {
  const limpo = String(texto).replace(/\r\n?/g, '\n');
  const maior = Math.max(2, ...[...limpo.matchAll(/`+/g)].map((achado) => achado[0].length));
  const marca = '`'.repeat(maior + 1);
  return `${marca}\n${limpo}\n${marca}`;
}

function rotulo(nome, texto) {
  return [`${nome}:`, cerca(texto)];
}

// O arquivo de lote mostra o template com os marcadores crus e os valores à parte, então nada
// aqui chama `preencher`. Esta checagem o chama uma vez por template: um marcador novo num
// prompt, sem valor no harness, vira erro em vez de deixar o agente com um {{MARCADOR}} cru.
function verificarMarcadores(regs, etapa, prompts) {
  const vistos = new Set();
  for (const reg of regs) {
    const pedido = pedidoDe(reg, etapa);
    if (!pedido || vistos.has(pedido.template)) continue;
    vistos.add(pedido.template);
    try {
      montarPrompt(pedido, prompts);
    } catch (erro) {
      throw new ErroReplay(`o prompt "${pedido.template}" não casa com as variáveis do harness: ${erro.message}`);
    }
  }
}

const REGRAS_DO_AGENTE =
  'REGRAS: cada caso é uma chamada independente (não use o que viu em outro caso); não leia nem consulte nenhum outro arquivo do repositório ' +
  '(corpus, estado.json, resultado.jsonl, código, testes); não escreva nada fora do formato pedido.';

function renderExtrator(estado, prompts) {
  const casos = estado.casos.filter((reg) => pedidoDe(reg, 'extrator'));
  verificarMarcadores(casos, 'extrator', prompts);
  return [
    `# Lote ${estado.nome} — EXTRATOR (etapa 1 de 3)`,
    '',
    'PAPEL: você é o modelo EXTRATOR da Bia V4 (Gemini flash-lite, temperatura 0). Cada caso abaixo é uma chamada independente ao modelo: ' +
      'monte o prompt do caso (o PROMPT DO EXTRATOR abaixo, com {{DATA_HORA}}, {{DADOS_CONHECIDOS}}, {{HISTORICO}} e {{MENSAGEM}} trocados pelos valores do caso) ' +
      'e devolva exatamente o que o modelo devolveria.',
    '',
    'SAÍDA: escreva `extrator_saida.jsonl` nesta pasta, UMA linha JSON por caso, na ordem dos casos, sem linhas em branco:',
    '{"id":"<id do caso>","saida":{...}}',
    '`saida` é o objeto JSON com os campos do prompt (campo sem informação = null; números como número; listas como lista). ' +
      'Pode ser o objeto ou o JSON cru entre aspas.',
    '',
    REGRAS_DO_AGENTE,
    '',
    '## PROMPT DO EXTRATOR',
    '',
    cerca(prompts.extrator),
    '',
    `## CASOS (${casos.length})`,
    '',
    ...casos.flatMap((reg) => {
      const { variaveis } = pedidoDe(reg, 'extrator');
      return [
        `### CASO ${reg.id}`,
        `DATA_HORA: ${variaveis.DATA_HORA}`,
        ...rotulo('DADOS_CONHECIDOS', variaveis.DADOS_CONHECIDOS),
        ...rotulo('HISTORICO', variaveis.HISTORICO),
        ...rotulo('MENSAGEM', variaveis.MENSAGEM),
        ''
      ];
    })
  ].join('\n');
}

function renderRedator(estado, prompts) {
  const casos = estado.casos.filter((reg) => pedidoDe(reg, 'redator'));
  verificarMarcadores(casos, 'redator', prompts);
  const usados = new Set(casos.map((reg) => pedidoDe(reg, 'redator').template));
  const templates = [];
  if (usados.has('redator')) {
    templates.push('## PROMPT DO REDATOR PRINCIPAL (tipo: principal)', '', cerca(prompts.redator), '');
  }
  if (usados.has('redator_reserva')) {
    templates.push('## PROMPT DO REDATOR RESERVA (tipo: reserva)', '', cerca(prompts.redator_reserva), '');
  }
  return [
    `# Lote ${estado.nome} — REDATOR (etapa 2 de 3)`,
    '',
    'PAPEL: você é o modelo REDATOR da Bia V4 (principal: Gemini flash, temperatura 0,4, até 1024 tokens; reserva: Gemini flash-lite, sem ferramentas). ' +
      'Cada caso é uma chamada independente. O campo `tipo` do caso diz qual prompt usar (cada um aparece uma vez abaixo): troque {{DATA_HORA}}, ' +
      '{{HISTORICO}}, {{SITUACAO}} e {{MENSAGEM}} pelos valores do caso e escreva a resposta ao cliente.',
    '',
    'KB: é o que a ferramenta `consultar_contexto_bna` devolveria SE você a consultasse neste caso. Siga a regra do próprio prompt sobre quando ' +
      'consultar (saudação, agradecimento ou só dados da viagem: não se consulta, ignore a KB). No tipo reserva não há ferramenta.',
    '',
    'SAÍDA: escreva `redator_saida.jsonl` nesta pasta, UMA linha JSON por caso, na ordem dos casos, sem linhas em branco:',
    '{"id":"<id do caso>","texto":"<balão 1>|||<balão 2>"}',
    '`texto` é exatamente a mensagem que iria ao cliente: balões separados por `|||`, sem aspas em volta, sem rótulo ("Resposta:") e sem comentários.',
    '',
    REGRAS_DO_AGENTE,
    '',
    ...templates,
    `## CASOS (${casos.length})`,
    '',
    ...casos.flatMap((reg) => {
      const pedido = pedidoDe(reg, 'redator');
      const { variaveis } = pedido;
      return [
        `### CASO ${reg.id}`,
        `tipo: ${pedido.tipo}`,
        `DATA_HORA: ${variaveis.DATA_HORA}`,
        ...rotulo('SITUACAO', variaveis.SITUACAO),
        ...rotulo('HISTORICO', variaveis.HISTORICO),
        ...rotulo('MENSAGEM', variaveis.MENSAGEM),
        ...rotulo('KB', pedido.kb),
        ''
      ];
    })
  ].join('\n');
}

function renderReescrita(estado, prompts) {
  const casos = estado.casos.filter((reg) => pedidoDe(reg, 'reescrita'));
  verificarMarcadores(casos, 'reescrita', prompts);
  return [
    `# Lote ${estado.nome} — REESCRITA (etapa 3 de 3)`,
    '',
    'PAPEL: você é o modelo reserva da Bia V4 (Gemini flash-lite) fazendo a REESCRITA de respostas barradas pela guarda de saída. ' +
      'Cada caso é uma chamada independente: monte o prompt do caso (o PROMPT DA REESCRITA abaixo, com {{MOTIVOS}}, {{SITUACAO}}, {{MENSAGEM}} e ' +
      '{{TEXTO_ORIGINAL}} trocados pelos valores do caso) e devolva o texto final.',
    '',
    casos.length === 0
      ? 'Neste lote NENHUM caso precisa de reescrita: não crie `reescrita_saida.jsonl`; basta rodar `finalizar`.'
      : 'SAÍDA: escreva `reescrita_saida.jsonl` nesta pasta, UMA linha JSON por caso, na ordem dos casos, sem linhas em branco:',
    '{"id":"<id do caso>","texto":"<balão 1>|||<balão 2>"}',
    '`texto` é só o texto final para o cliente (balões separados por `|||`), sem aspas em volta, rótulo ou comentário.',
    '',
    REGRAS_DO_AGENTE,
    '',
    '## PROMPT DA REESCRITA',
    '',
    cerca(prompts.reescrita),
    '',
    `## CASOS (${casos.length})`,
    '',
    ...casos.flatMap((reg) => {
      const { variaveis } = pedidoDe(reg, 'reescrita');
      return [
        `### CASO ${reg.id}`,
        `MOTIVOS: ${variaveis.MOTIVOS}`,
        ...rotulo('SITUACAO', variaveis.SITUACAO),
        ...rotulo('MENSAGEM', variaveis.MENSAGEM),
        ...rotulo('TEXTO_ORIGINAL', variaveis.TEXTO_ORIGINAL),
        ''
      ];
    })
  ].join('\n');
}

function descreverArquivo(nome, texto) {
  const bytes = Buffer.byteLength(texto, 'utf8');
  return `${nome}: ${(bytes / 1024).toFixed(1)} KB, ~${Math.round(texto.length / CARACTERES_POR_TOKEN)} tokens`;
}

function escreverMd(dir, nome, texto) {
  gravar(dir, nome, texto);
  return descreverArquivo(nome, texto);
}

// ---------------------------------------------------------------------------------------
// Comandos
// ---------------------------------------------------------------------------------------

function inteiroPositivo(valor, nome) {
  if (typeof valor !== 'string' || !/^\d+$/.test(valor) || Number(valor) < 1) {
    throw new ErroReplay(`${nome} precisa ser um inteiro positivo (recebido: ${valor === undefined ? 'nada' : valor})`);
  }
  return Number(valor);
}

function comandoPreparar(opcoes, amb) {
  const fonte = opcoes.fonte;
  if (fonte !== 'real' && fonte !== 'sint') throw new ErroReplay('preparar: --fonte precisa ser real ou sint');
  const lote = inteiroPositivo(opcoes.lote, '--lote');
  const tamanho = opcoes.tamanho === undefined ? TAMANHO_PADRAO : inteiroPositivo(opcoes.tamanho, '--tamanho');
  const arquivoCorpus = path.resolve(opcoes.corpus ?? amb.corpus[fonte]);
  const corpus = carregarCorpus(fonte, arquivoCorpus);

  const casos = ordenarCasos(corpus.casos, fonte);
  const totalLotes = Math.ceil(casos.length / tamanho);
  if (lote > totalLotes) throw new ErroReplay(`--lote ${lote} fora do intervalo: com --tamanho ${tamanho} o corpus ${fonte} tem ${totalLotes} lotes`);

  const nome = nomeDoLote(fonte, lote);
  const dir = path.join(amb.lotesDir, nome);
  if (existsSync(path.join(dir, 'estado.json'))) {
    const existente = lerEstado(dir);
    if (existente.fonte !== fonte || existente.lote !== lote || existente.tamanho !== tamanho) {
      throw new ErroReplay(`${nome} já foi preparado com outros parâmetros (tamanho ${existente.tamanho}); apague a pasta ${dir} para recriá-lo`);
    }
  }

  const ctx = { fonte, conversas: corpus.conversas };
  const regs = casos.slice((lote - 1) * tamanho, lote * tamanho).map((caso) => prepararCaso(caso, ctx));
  const markdown = renderExtrator({ nome, casos: regs }, promptsDe(amb));
  const fontes = calcularFontes(amb.promptsDir);
  mkdirSync(dir, { recursive: true });
  // Preparar de novo invalida tudo o que dependia da preparação anterior, inclusive o que os
  // agentes escreveram (responderam a prompts e módulos de outra versão).
  const apagados = remover(dir, ['redator.md', 'reescrita.md', 'resultado.jsonl', ...SAIDAS_DOS_AGENTES, ...ARQUIVOS_PENDENTES]);
  gravarEstado(dir, { versao: 1, nome, fonte, lote, tamanho, total_fonte: casos.length, corpus: arquivoCorpus, fontes, etapa: 'preparar', casos: regs });
  const arquivo = escreverMd(dir, 'extrator.md', markdown);

  const aguardam = regs.filter((reg) => pedidoDe(reg, 'extrator')).length;
  const saidasApagadas = apagados.filter((arquivoApagado) => arquivoApagado.endsWith('_saida.jsonl') || arquivoApagado === 'resultado.jsonl');
  return [
    `preparar ${nome}: ${regs.length} casos (lote ${lote} de ${totalLotes}; corpus ${fonte}: ${casos.length} casos)`,
    `  resolvidos sem LLM: ${regs.length - aguardam} (silêncio, payload inválido, todos os LLM falham)`,
    `  aguardam o extrator: ${aguardam}`,
    ...(saidasApagadas.length > 0 ? [`  saídas antigas apagadas (o lote foi preparado de novo): ${saidasApagadas.join(', ')}`] : []),
    `  fontes: prompts e módulos de hoje (hash ${fontes.hash.slice(0, 12)})`,
    `  ${arquivo}`,
    `  pasta: ${dir}`,
    `Próximo: o agente lê extrator.md e escreve extrator_saida.jsonl nessa pasta; depois \`decidir --dir ${nome}\`.`
  ].join('\n');
}

function resumirIncidentes(regs) {
  const contagem = new Map();
  for (const reg of regs) {
    for (const secao of [reg.entrada, reg.decisao, reg.guarda]) {
      for (const { tipo } of (secao && secao.incidentes) ?? []) contagem.set(tipo, (contagem.get(tipo) ?? 0) + 1);
    }
  }
  return [...contagem.entries()].sort().map(([tipo, n]) => `${tipo}=${n}`).join(', ') || 'nenhum';
}

function comandoDecidir(opcoes, amb) {
  const { dir, estado } = abrirLote(opcoes, amb, 'decidir');
  const pedidos = estado.casos.filter((reg) => pedidoDe(reg, 'extrator')).map((reg) => reg.id);
  const { valores, sobrando } = lerSaidas(path.join(dir, 'extrator_saida.jsonl'), 'saida', pedidos);
  const ctx = { kb: kbDe(amb), prompts: promptsDe(amb) };
  const casos = estado.casos.map((reg) => decidirCaso(reg, valores.get(reg.id), ctx));
  const novo = { ...estado, etapa: 'decidir', casos };
  const markdown = renderRedator(novo, promptsDe(amb));
  gravarEstado(dir, novo);
  remover(dir, ['reescrita.md', 'resultado.jsonl']);
  const arquivo = escreverMd(dir, 'redator.md', markdown);

  const reserva = casos.filter((reg) => pedidoDe(reg, 'redator') && pedidoDe(reg, 'redator').tipo === 'reserva').length;
  const handoffs = casos.filter((reg) => reg.decisao && reg.decisao.handoff && reg.decisao.handoff.executado).length;
  return [
    `decidir ${estado.nome}: ${pedidos.length} extrações aplicadas${sobrando ? ` (${sobrando} ids sobrando ignorados)` : ''}`,
    `  aguardam o redator: ${casos.filter((reg) => pedidoDe(reg, 'redator')).length} (reserva: ${reserva}); handoffs simulados: ${handoffs}`,
    `  incidentes até aqui: ${resumirIncidentes(casos)}`,
    `  ${arquivo}`,
    `Próximo: o agente lê redator.md e escreve redator_saida.jsonl nessa pasta; depois \`guardar --dir ${estado.nome}\`.`
  ].join('\n');
}

function comandoGuardar(opcoes, amb) {
  const { dir, estado } = abrirLote(opcoes, amb, 'guardar');
  const pedidos = estado.casos.filter((reg) => pedidoDe(reg, 'redator')).map((reg) => reg.id);
  const { valores, sobrando } = lerSaidas(path.join(dir, 'redator_saida.jsonl'), 'texto', pedidos);
  const ctx = { prompts: promptsDe(amb) };
  const casos = estado.casos.map((reg) => guardarCaso(reg, valores.get(reg.id), ctx));
  const novo = { ...estado, etapa: 'guardar', casos };
  const markdown = renderReescrita(novo, promptsDe(amb));
  gravarEstado(dir, novo);
  remover(dir, ['resultado.jsonl']);
  const arquivo = escreverMd(dir, 'reescrita.md', markdown);

  const reescrever = casos.filter((reg) => pedidoDe(reg, 'reescrita')).length;
  return [
    `guardar ${estado.nome}: ${pedidos.length} textos avaliados${sobrando ? ` (${sobrando} ids sobrando ignorados)` : ''}`,
    `  seguros: ${pedidos.length - reescrever}; barrados e aguardando reescrita: ${reescrever}`,
    `  ${arquivo}`,
    reescrever
      ? `Próximo: o agente lê reescrita.md e escreve reescrita_saida.jsonl nessa pasta; depois \`finalizar --dir ${estado.nome}\`.`
      : `Próximo: nenhuma reescrita necessária; rode \`finalizar --dir ${estado.nome}\`.`
  ].join('\n');
}

// Junta ao resultado do pipeline o que depende do gabarito do corpus (mantido fora do estado.json).
function enriquecerResultado(final, caso, fonte) {
  const enriquecido = { ...final, violacoes: verificarInvariantes(final) };
  if (fonte === 'real') return { ...enriquecido, prod_cat: caso && caso.prod ? caso.prod.cat ?? null : null };
  const esperado = caso && caso.esperado !== null && typeof caso.esperado === 'object' ? caso.esperado : null;
  return { ...enriquecido, esperado_comparado: esperado !== null, divergencias: esperado ? compararEsperado(final, esperado) : [] };
}

function comandoFinalizar(opcoes, amb) {
  const { dir, estado } = abrirLote(opcoes, amb, 'finalizar');
  const pedidos = estado.casos.filter((reg) => pedidoDe(reg, 'reescrita')).map((reg) => reg.id);
  const { valores, sobrando } = lerSaidas(path.join(dir, 'reescrita_saida.jsonl'), 'texto', pedidos);
  const arquivoCorpus = estado.corpus && existsSync(estado.corpus) ? estado.corpus : amb.corpus[estado.fonte];
  const corpus = carregarCorpus(estado.fonte, arquivoCorpus);
  const gabarito = new Map(corpus.casos.map((caso) => [String(caso.id), caso]));

  const casos = estado.casos.map((reg) => finalizarCaso(reg, valores.get(reg.id)));
  const resultados = casos.map((reg) => enriquecerResultado(reg.final, gabarito.get(reg.id), estado.fonte));
  gravarEstado(dir, { ...estado, etapa: 'finalizar', casos });
  gravar(dir, 'resultado.jsonl', resultados.map((r) => JSON.stringify(r)).join('\n'));

  const comViolacao = resultados.filter((r) => r.violacoes.length > 0);
  const porAcao = (acao) => resultados.filter((r) => r.acao === acao).length;
  const linhas = [
    `finalizar ${estado.nome}: ${resultados.length} resultados em resultado.jsonl${sobrando ? ` (${sobrando} ids sobrando ignorados)` : ''}`,
    `  respondidos: ${porAcao('respondido')}; sem resposta: ${porAcao('sem_resposta')}; escalados para humano: ${porAcao('escalado_humano')}`,
    `  violações de invariantes: ${comViolacao.length}${comViolacao.length ? ` (ids: ${listarIds(comViolacao.map((r) => r.id))})` : ''}`
  ];
  if (estado.fonte === 'sint') {
    linhas.push(`  expectativas não atendidas: ${resultados.filter((r) => (r.divergencias ?? []).length > 0).length} (detalhe no relatório)`);
  }
  return linhas.join('\n');
}

// Reaproveita as saídas de agente de um lote já finalizado (`--de`, uma cópia) no lote preparado de
// novo com as fontes de hoje (`--dir`); a regra e o fluxo estão em reaproveitar.mjs.
function comandoReaproveitar(opcoes, amb) {
  if (!opcoes.de || !opcoes.dir) throw new ErroReplay('reaproveitar: informe --de <pasta do backup do lote> e --dir <lote>');
  const dir = resolverDir(opcoes.dir, amb);
  const estado = lerEstado(dir);
  exigirFontesAtuais(estado, amb, 'reaproveitar');
  const executarEtapa = (etapa) => ({ resumo: executar([etapa, '--dir', dir], amb), estado: lerEstado(dir) });
  return reaproveitarLote({ dir, estado, de: path.resolve(opcoes.de), fontesAtuais: calcularFontes(amb.promptsDir), executarEtapa, ErroReplay });
}

function lotesExistentes(amb) {
  if (!existsSync(amb.lotesDir)) return [];
  return readdirSync(amb.lotesDir, { withFileTypes: true })
    .filter((entrada) => entrada.isDirectory() && /^(real|sint)-\d+$/.test(entrada.name))
    .map((entrada) => entrada.name)
    .sort();
}

const ARQUIVO_DA_ETAPA = { preparar: ['extrator', 'saida'], decidir: ['redator', 'texto'], guardar: ['reescrita', 'texto'] };

function situacaoDoLote(dir, estado) {
  if (estado.etapa === 'finalizar') return 'concluído (resultado.jsonl)';
  const [papel] = ARQUIVO_DA_ETAPA[estado.etapa];
  const pedidos = estado.casos.filter((reg) => pedidoDe(reg, papel)).map((reg) => reg.id);
  if (pedidos.length === 0) return `nenhum caso precisa de ${papel}; próximo: ${ETAPAS[ETAPAS.indexOf(estado.etapa) + 1]}`;
  const presentes = idsDoJsonl(path.join(dir, `${papel}_saida.jsonl`));
  const pendencias = existsSync(path.join(dir, `${papel}_pendente.md`)) ? `; pendentes em ${papel}_pendente.md` : '';
  return `aguardando ${papel}_saida.jsonl (${pedidos.filter((id) => presentes.has(id)).length}/${pedidos.length} ids${pendencias})`;
}

// O lote foi preparado com outra versão dos prompts/módulos que a de hoje?
function fontesDesatualizadas(estado, atuais) {
  return !estado.fontes || estado.fontes.hash !== atuais.hash;
}

function comandoStatus(amb) {
  const nomes = lotesExistentes(amb);
  if (nomes.length === 0) return `Nenhum lote em ${amb.lotesDir}. Comece com \`preparar --fonte real --lote 1\`.`;
  const atuais = calcularFontes(amb.promptsDir);
  const linhas = nomes.map((nome) => {
    const dir = path.join(amb.lotesDir, nome);
    if (!existsSync(path.join(dir, 'estado.json'))) return `${nome}  (sem estado.json)`;
    const estado = lerEstado(dir);
    const aviso = fontesDesatualizadas(estado, atuais) ? '  [DESATUALIZADO: prompts/módulos mudaram desde o preparar; rode preparar de novo]' : '';
    return `${nome}  ${estado.casos.length} casos  etapa: ${estado.etapa}  — ${situacaoDoLote(dir, estado)}${aviso}`;
  });
  return ['Lotes:', ...linhas].join('\n');
}

function lerResultados(dir) {
  const arquivo = path.join(dir, 'resultado.jsonl');
  if (!existsSync(arquivo)) return [];
  const { itens } = lerJsonl(arquivo);
  return itens.map((item) => item.valor);
}

function lerJuizes(dir, fonte) {
  return readdirSync(dir)
    .filter((nome) => /^juiz_.*\.jsonl$/.test(nome))
    .sort()
    .flatMap((nome) => lerJsonl(path.join(dir, nome)).itens)
    .map((item) => item.valor)
    .filter((valor) => valor && typeof valor === 'object' && valor.id !== undefined)
    .map((valor) => ({ ...valor, fonte }));
}

function comandoRelatorio(opcoes, amb) {
  const resultados = [];
  const juizes = [];
  const lotes = [];
  const atuais = calcularFontes(amb.promptsDir);
  for (const nome of lotesExistentes(amb)) {
    const dir = path.join(amb.lotesDir, nome);
    if (!existsSync(path.join(dir, 'estado.json'))) continue;
    const estado = lerEstado(dir);
    const finalizado = estado.etapa === 'finalizar' && existsSync(path.join(dir, 'resultado.jsonl'));
    lotes.push({
      nome,
      fonte: estado.fonte,
      casos: estado.casos.length,
      etapa: estado.etapa,
      finalizado,
      total_fonte: estado.total_fonte,
      desatualizado: fontesDesatualizadas(estado, atuais)
    });
    if (finalizado) resultados.push(...lerResultados(dir));
    juizes.push(...lerJuizes(dir, estado.fonte));
  }
  const markdown = renderizarRelatorio(agregar({ resultados, juizes, lotes }));
  if (!opcoes.saida) return markdown;
  const destino = path.resolve(opcoes.saida);
  mkdirSync(path.dirname(destino), { recursive: true });
  writeFileSync(destino, markdown);
  return `relatório escrito em ${destino} (${resultados.length} resultados de ${lotes.filter((l) => l.finalizado).length} lotes finalizados)`;
}

// ---------------------------------------------------------------------------------------
// Entrada
// ---------------------------------------------------------------------------------------

const OPCOES = {
  fonte: { type: 'string' },
  lote: { type: 'string' },
  tamanho: { type: 'string' },
  dir: { type: 'string' },
  de: { type: 'string' },
  saida: { type: 'string' },
  corpus: { type: 'string' }
};
const AJUDA = 'Comandos: preparar | decidir | guardar | finalizar | reaproveitar | status | relatorio (veja o cabeçalho de replay.mjs)';

/**
 * Executa um comando do CLI e devolve o texto de saída. Erros esperados (entrada inválida, ids
 * faltando) viram ErroReplay; o chamador decide como mostrá-los.
 */
export function executar(argv, amb = criarAmbiente()) {
  let analise;
  try {
    analise = parseArgs({ args: argv, options: OPCOES, allowPositionals: true });
  } catch (erro) {
    throw new ErroReplay(`${erro.message}. ${AJUDA}`);
  }
  const [comando, ...resto] = analise.positionals;
  if (resto.length) throw new ErroReplay(`argumentos sobrando: ${resto.join(' ')}. ${AJUDA}`);
  const opcoes = analise.values;
  switch (comando) {
    case 'preparar':
      return comandoPreparar(opcoes, amb);
    case 'decidir':
      return comandoDecidir(opcoes, amb);
    case 'guardar':
      return comandoGuardar(opcoes, amb);
    case 'finalizar':
      return comandoFinalizar(opcoes, amb);
    case 'reaproveitar':
      return comandoReaproveitar(opcoes, amb);
    case 'status':
      return comandoStatus(amb);
    case 'relatorio':
      return comandoRelatorio(opcoes, amb);
    default:
      throw new ErroReplay(`comando desconhecido: ${comando ?? '(nenhum)'}. ${AJUDA}`);
  }
}

const executadoDiretamente = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (executadoDiretamente) {
  try {
    process.stdout.write(`${executar(process.argv.slice(2))}\n`);
  } catch (erro) {
    const esperado = erro instanceof ErroReplay;
    process.stderr.write(`Erro: ${esperado ? erro.message : erro.stack}\n`);
    process.exitCode = esperado ? 1 : 2;
  }
}
