// BIA-RESILIENCIA-01 — monta o workflow "BIA V4 — Atendimento" no JSON do n8n.
//
// Lê na hora (os módulos e prompts podem mudar; rode o build de novo):
//   - workflow/bia_v4.workflow.template.js  descrição do workflow (nós, ligações, settings, credenciais);
//   - code/*.js            módulos testados; tudo a partir de "// --- exports ---" sai;
//   - workflow/nos/*.js    trecho de cada Code node: linhas "// modulos:" e "// auxiliares:", o
//                          corpo e, depois de "// --- seguro ---", o item seguro que o catch devolve;
//   - prompts/*.md         a linha 1 (comentário) sai e os marcadores viram expressões.
// Escreve dist/bia_v4.workflow.json: o arquivo que o dono importa na UI do n8n (workflow novo,
// INATIVO, credenciais já com id).
//
// Todo Code node sai como UM try/catch (auxiliares, módulos e corpo dentro do try): nenhuma
// exceção derruba a execução antes de o Conversas receber a resposta.
//
// Uso: node n8n/bia_v4/build.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.dirname(fileURLToPath(import.meta.url));
const PASTA_CODIGO = path.join(RAIZ, 'code');
const PASTA_NOS = path.join(RAIZ, 'workflow', 'nos');
const PASTA_PROMPTS = path.join(RAIZ, 'prompts');
const DESCRICAO = path.join(RAIZ, 'workflow', 'bia_v4.workflow.template.js');
const SAIDA = path.join(RAIZ, 'dist', 'bia_v4.workflow.json');

const MARCADOR_EXPORTS = '// --- exports ---';
const MARCADOR_SEGURO = '// --- seguro ---';
const RE_MARCADOR = /\{\{([A-Z_]+)\}\}/g;

// Code node -> trecho em workflow/nos/ (08c/13c e 08f/13f fazem o mesmo trabalho).
const CODE_NODES = new Map([
  ['01 Normalizar entrada', '01_normalizar_entrada.js'],
  ['04 Estado da conversa', '04_estado_da_conversa.js'],
  ['06 Decidir ação', '06_decidir_acao.js'],
  ['08c Conferir handoff', 'conferir_handoff.js'],
  ['08f Handoff falhou', 'handoff_falhou.js'],
  ['10 Situação para o redator', '10_situacao_para_o_redator.js'],
  ['12 Guarda de saída', '12_guarda_de_saida.js'],
  ['12g Guarda após reescrita', '12g_guarda_apos_reescrita.js'],
  ['13 Escalar sem texto', '13_escalar_sem_texto.js'],
  ['13c Conferir handoff (escalada)', 'conferir_handoff.js'],
  ['13f Handoff da escalada falhou', 'handoff_falhou.js'],
  ['15p Planejar pós-resposta', '15p_planejar_pos_resposta.js'],
  ['16c Unir tags', '16c_unir_tags.js']
]);

// Marcador -> expressão do n8n. Tudo o que vem do cliente ou de um modelo já chega sem chaves.
const DADOS_DA_ENTRADA = "$('01 Normalizar entrada').first().json";
const DADOS_DA_SITUACAO = "$('10 Situação para o redator').first().json";
const DADOS_DA_GUARDA = "$('12 Guarda de saída').first().json";
const EXPRESSOES = {
  DATA_HORA: `{{ ${DADOS_DA_ENTRADA}.data_hora_texto }}`,
  HISTORICO: `{{ ${DADOS_DA_ENTRADA}.historico_prompt }}`,
  MENSAGEM: `{{ ${DADOS_DA_ENTRADA}.mensagem_prompt }}`,
  DADOS_CONHECIDOS: "{{ $('04 Estado da conversa').first().json.dados_conhecidos_prompt }}",
  MOTIVOS: `{{ ${DADOS_DA_GUARDA}.motivos_texto }}`,
  TEXTO_ORIGINAL: `{{ ${DADOS_DA_GUARDA}.texto_original_prompt }}`
};
// O bloco de 10 começa com "SITUAÇÃO ATUAL (...)": se o prompt já traz esse título logo antes
// do marcador, entra a versão sem o título.
const SITUACAO_COMPLETA = `{{ ${DADOS_DA_SITUACAO}.situacao_prompt }}`;
const SITUACAO_SEM_TITULO = `{{ ${DADOS_DA_SITUACAO}.situacao_prompt_sem_titulo }}`;
const TITULO_ANTES_DO_MARCADOR = /SITUAÇÃO ATUAL[^\n]*\n?[ \t]*$/u;

// Marcadores que cada prompt pode usar (o nó que o recebe precisa ter os dados prontos).
const MARCADORES_POR_PROMPT = {
  extrator: ['DATA_HORA', 'HISTORICO', 'MENSAGEM', 'DADOS_CONHECIDOS'],
  redator_sistema: ['DATA_HORA', 'HISTORICO', 'SITUACAO', 'MENSAGEM'],
  redator_reserva: ['DATA_HORA', 'HISTORICO', 'SITUACAO', 'MENSAGEM'],
  reescrita: ['MOTIVOS', 'SITUACAO', 'MENSAGEM', 'TEXTO_ORIGINAL']
};

const TIPO_POR_CONSTRUTOR = { ifElse: 'n8n-nodes-base.if', sticky: 'n8n-nodes-base.stickyNote' };
const CONSTRUTORES_DE_SUBNO = new Set(['languageModel', 'tool', 'outputParser']);
const ENTRADA_DO_SUBNO = { model: 'ai_languageModel', tools: 'ai_tool', outputParser: 'ai_outputParser' };
const MARCA = Symbol('bia-v4');
const marcar = (tipo) => (nome) => ({ [MARCA]: tipo, nome });

function falhar(mensagem) {
  throw new Error(`build da Bia V4: ${mensagem}`);
}

function ler(arquivo) {
  return readFileSync(arquivo, 'utf8').replace(/\r\n/g, '\n');
}

// ---------------------------------------------------------------- Code nodes
function codigoDoModulo(arquivo) {
  const linhas = ler(path.join(PASTA_CODIGO, arquivo)).split('\n');
  const fim = linhas.findIndex((linha) => linha.trim() === MARCADOR_EXPORTS);
  if (fim < 0) falhar(`code/${arquivo} sem a linha "${MARCADOR_EXPORTS}"`);
  return linhas.slice(0, fim).join('\n').trimEnd();
}

// Cada auxiliar é um bloco de workflow/nos/_auxiliares.js separado por linha em branco.
function lerAuxiliares() {
  const porNome = new Map();
  for (const bloco of ler(path.join(PASTA_NOS, '_auxiliares.js')).split(/\n\s*\n/)) {
    const achado = /^function (\w+)\(/m.exec(bloco);
    if (achado) porNome.set(achado[1], bloco.trim());
  }
  return porNome;
}

function listaDoCabecalho(trecho, chave) {
  const achado = new RegExp(`^// ${chave}: (.+)$`, 'm').exec(trecho);
  return achado ? achado[1].split(',').map((item) => item.trim()).filter(Boolean) : [];
}

function montarCodigo(nome, auxiliares) {
  const arquivo = CODE_NODES.get(nome);
  if (!arquivo) falhar(`Code node "${nome}" sem trecho em workflow/nos/`);
  const partes = ler(path.join(PASTA_NOS, arquivo)).split(`\n${MARCADOR_SEGURO}\n`);
  if (partes.length !== 2) falhar(`workflow/nos/${arquivo} precisa de exatamente uma linha "${MARCADOR_SEGURO}"`);
  const [corpo, seguro] = partes.map((parte) => parte.trim());
  if (!/\breturn \[\{\s*json:/.test(seguro)) falhar(`workflow/nos/${arquivo}: o trecho seguro tem de devolver [{ json: ... }]`);
  const modulos = listaDoCabecalho(corpo, 'modulos');
  const blocosAuxiliares = listaDoCabecalho(corpo, 'auxiliares').map((auxiliar) => {
    if (!auxiliares.has(auxiliar)) falhar(`workflow/nos/${arquivo}: auxiliar desconhecido "${auxiliar}"`);
    return auxiliares.get(auxiliar);
  });
  const origem = [`n8n/bia_v4/workflow/nos/${arquivo}`, ...modulos.map((modulo) => `n8n/bia_v4/code/${modulo}`)];
  return [
    `// BIA-RESILIENCIA-01 — Code node "${nome}". GERADO por n8n/bia_v4/build.mjs a partir de`,
    `// ${origem.join(', ')}. Edite lá e rode o build; não edite no n8n.`,
    '// Tudo roda dentro do try: qualquer exceção cai no catch, que devolve um item seguro.',
    'try {',
    ...blocosAuxiliares.map((bloco) => `${bloco}\n`),
    ...modulos.map((modulo) => `// ===== módulo code/${modulo} =====\n${codigoDoModulo(modulo)}\n`),
    `// ===== nó (workflow/nos/${arquivo}) =====`,
    corpo,
    '} catch (erro) {',
    // Mesma máscara de noResumoErro: a mensagem vai para incidente e telemetria.
    `const falha = { etapa: ${JSON.stringify(nome)}, erro: (erro && erro.message ? String(erro.message) : erro === null || erro === undefined ? 'erro sem mensagem' : String(erro)).replace(/[^\\s@]+@[^\\s@]+/g, '<email>').replace(/\\d{6,}/g, '<numero>').slice(0, 300) };`,
    seguro,
    '}'
  ].join('\n');
}

// ---------------------------------------------------------------- prompts
function montarPrompt(nome) {
  const permitidos = MARCADORES_POR_PROMPT[nome];
  if (!permitidos) falhar(`prompt desconhecido "${nome}"`);
  const linhas = ler(path.join(PASTA_PROMPTS, `${nome}.md`)).split('\n');
  if (!linhas[0].startsWith('<!--')) falhar(`prompts/${nome}.md: a linha 1 deveria ser o comentário <!-- ... -->`);
  const texto = linhas.slice(1).join('\n').trim();
  if (/[{}]/.test(texto.replace(RE_MARCADOR, ''))) {
    falhar(`prompts/${nome}.md tem chave fora de marcador (vira expressão do n8n ou variável do LangChain)`);
  }
  if (!texto.includes('{{MENSAGEM}}')) falhar(`prompts/${nome}.md sem {{MENSAGEM}}`);
  return texto.replace(RE_MARCADOR, (marcador, chave, posicao) => {
    if (!permitidos.includes(chave)) falhar(`prompts/${nome}.md usa ${marcador}, que este nó não preenche`);
    if (chave !== 'SITUACAO') return EXPRESSOES[chave];
    return TITULO_ANTES_DO_MARCADOR.test(texto.slice(0, posicao)) ? SITUACAO_SEM_TITULO : SITUACAO_COMPLETA;
  });
}

// ---------------------------------------------------------------- descrição -> JSON do n8n
function resolverValor(valor, contexto) {
  if (valor === null || typeof valor !== 'object') return valor;
  switch (valor[MARCA]) {
    case 'codigo': return montarCodigo(valor.nome, contexto.auxiliares);
    case 'prompt': return `=${montarPrompt(valor.nome)}`;
    case undefined: break;
    default: falhar(`marca "${valor[MARCA]}" fora de lugar`);
  }
  if (Array.isArray(valor)) return valor.map((item) => resolverValor(item, contexto));
  return Object.fromEntries(Object.entries(valor).map(([nome, item]) => [nome, resolverValor(item, contexto)]));
}

function noDoN8n(no, contexto) {
  const { name, position, parameters, credentials, subnodes, width, height, color, ...propriedades } = no.config;
  const tipo = TIPO_POR_CONSTRUTOR[no.construtor] ?? no.type;
  if (no.construtor === 'sticky') {
    return { parameters: { content: no.conteudo, width, height, color }, type: tipo, typeVersion: 1, position, name };
  }
  const json = { parameters: resolverValor(parameters ?? {}, contexto), type: tipo, typeVersion: no.version, position, name };
  if (credentials) {
    json.credentials = Object.fromEntries(Object.entries(credentials).map(([tipoCredencial, marca]) => {
      const id = contexto.credenciais[marca.nome];
      if (!id) falhar(`credencial "${marca.nome}" sem id na descrição (a importação na UI não a ligaria)`);
      return [tipoCredencial, { id, name: marca.nome }];
    }));
  }
  return Object.assign(json, propriedades);
}

function conexoesDoN8n(descricao) {
  const conexoes = {};
  const ligar = (origem, tipo, saida, destino, entrada) => {
    conexoes[origem] ??= {};
    conexoes[origem][tipo] ??= [];
    while (conexoes[origem][tipo].length <= saida) conexoes[origem][tipo].push([]);
    conexoes[origem][tipo][saida].push({ node: destino, type: tipo, index: entrada });
  };
  for (const [origem, saida, destino] of descricao.ligacoes) ligar(origem, 'main', saida, destino, 0);
  for (const no of descricao.nos) {
    for (const [campo, tipo] of Object.entries(ENTRADA_DO_SUBNO)) {
      const valor = no.config.subnodes?.[campo];
      if (!valor) continue;
      // Modelos entram na ordem: índice 0 = principal, 1 = reserva (needsFallback).
      (Array.isArray(valor) ? valor : [valor]).forEach((marca, indice) => ligar(marca.nome, tipo, 0, no.config.name, campo === 'model' ? indice : 0));
    }
  }
  return conexoes;
}

function validarDescricao(descricao) {
  const nomes = new Set();
  for (const no of descricao.nos) {
    if (nomes.has(no.config.name)) falhar(`nó repetido "${no.config.name}"`);
    nomes.add(no.config.name);
  }
  const codigosUsados = new Set(descricao.nos.filter((no) => no.type === 'n8n-nodes-base.code').map((no) => no.config.name));
  for (const nome of CODE_NODES.keys()) if (!codigosUsados.has(nome)) falhar(`Code node sem lugar na descrição: ${nome}`);
  const alcancados = new Set();
  for (const [origem, , destino] of descricao.ligacoes) {
    for (const nome of [origem, destino]) if (!nomes.has(nome)) falhar(`ligação com nó desconhecido "${nome}"`);
    alcancados.add(destino);
  }
  for (const no of descricao.nos) {
    const semEntradaPorNatureza = ['trigger', 'sticky'].includes(no.construtor) || CONSTRUTORES_DE_SUBNO.has(no.construtor);
    if (!semEntradaPorNatureza && !alcancados.has(no.config.name)) falhar(`nó sem entrada: ${no.config.name}`);
    for (const valor of Object.values(no.config.subnodes ?? {}).flat()) {
      if (!nomes.has(valor.nome)) falhar(`sub-nó desconhecido "${valor.nome}"`);
    }
  }
}

function montar() {
  const require = createRequire(import.meta.url);
  const descricao = require(DESCRICAO)({ credencial: marcar('credencial'), subno: marcar('subno'), codigo: marcar('codigo'), prompt: marcar('prompt') });
  validarDescricao(descricao);
  const contexto = { auxiliares: lerAuxiliares(), credenciais: descricao.credenciais ?? {} };
  const nodes = descricao.nos.map((no) => noDoN8n(no, contexto));
  const textos = JSON.stringify(nodes);
  if (/\{\{[A-Z_]+\}\}/.test(textos)) falhar('sobrou marcador {{...}} de prompt no workflow');
  return { name: descricao.nome, nodes, connections: conexoesDoN8n(descricao), settings: descricao.settings, active: false };
}

const workflow = montar();
mkdirSync(path.dirname(SAIDA), { recursive: true });
writeFileSync(SAIDA, `${JSON.stringify(workflow, null, 2)}\n`, 'utf8');
const codeNodes = workflow.nodes.filter((no) => no.type === 'n8n-nodes-base.code').length;
console.log(`OK ${path.relative(process.cwd(), SAIDA)}: ${workflow.nodes.length} nós (${codeNodes} Code nodes), ${Object.keys(MARCADORES_POR_PROMPT).length} prompts.`);
