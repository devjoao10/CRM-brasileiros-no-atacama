// BIA-RESILIENCIA-01 — Task FR (5b): reaproveitar as saídas dos agentes de um lote já finalizado.
//
//   node n8n/bia_v4/simulacao/replay.mjs reaproveitar --de <pasta do backup do lote> --dir <lote>
//
// Por quê: mudar um módulo de code/ (ex.: entrada.js) muda o hash das fontes e invalida os lotes
// finalizados (replay.mjs recusa decidir/guardar/finalizar com fontes diferentes das do `preparar`).
// Mas a saída de um agente vale para o PROMPT que ele leu, e para quase todo caso esse prompt
// continua idêntico. Com o lote preparado de novo (`preparar`, fontes de hoje), este comando copia
// as saídas do backup SÓ para os casos cujo prompt não mudou e roda as etapas determinísticas.
//
// Regra, por etapa de LLM (extrator -> redator -> reescrita): a saída do backup para um id só é
// copiada se (1) o texto inteiro do `### CASO <id>` no .md da etapa é byte a byte igual ao do backup
// e (2) o prompt (template) que o caso usa, no mesmo .md, também é igual ao do backup (o bloco do
// caso só traz os valores; o template mora no cabeçalho do arquivo). O código determinístico
// (decidir, guardar, finalizar) roda sempre com as fontes de hoje.
//
// Fluxo: copia as saídas reaproveitáveis da etapa; se não sobrou pendência, roda a etapa
// determinística seguinte (que gera o .md da etapa de LLM seguinte) e repete. Se sobrou, PARA nessa
// etapa e escreve `<papel>_pendente.md` só com os casos pendentes: o agente-LLM escreve
// `<papel>_pendente_saida.jsonl` (mesmo formato) e o comando é rodado de novo, que junta essas
// saídas ao `<papel>_saida.jsonl` e segue. Nada que já está no lote é sobrescrito, então rodar de
// novo é seguro e idempotente; a pasta do backup nunca é alterada.
//
// Este módulo não importa replay.mjs (que o importa): as etapas do CLI e o ErroReplay chegam por
// parâmetro de `reaproveitarLote`.
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { arquivosAlterados } from './fontes.mjs';
import { pedidoDe } from './pipeline.mjs';

const LIMITE_IDS_NA_MENSAGEM = 40;
const TITULO_DO_CASO = '### CASO ';
const TITULO_DE_PROMPT = '## PROMPT';

/** Etapas em que um agente-LLM escreve a saída, na ordem do lote; `proxima` é a etapa determinística que a consome. */
export const ETAPAS_DE_LLM = Object.freeze(
  [
    { papel: 'extrator', campo: 'saida', proxima: 'decidir' },
    { papel: 'redator', campo: 'texto', proxima: 'guardar' },
    { papel: 'reescrita', campo: 'texto', proxima: 'finalizar' }
  ].map((etapa) => Object.freeze(etapa))
);

/** Arquivos de pendência de um lote: valem só para a preparação em que foram gerados (`preparar` os apaga). */
export const ARQUIVOS_PENDENTES = Object.freeze(ETAPAS_DE_LLM.flatMap(({ papel }) => [`${papel}_pendente.md`, `${papel}_pendente_saida.jsonl`]));

const MOTIVOS = Object.freeze({
  SEM_BLOCO: 'o backup não tem o bloco do caso',
  BLOCO_MUDOU: 'o bloco do caso mudou',
  PROMPT_MUDOU: 'o prompt da etapa mudou',
  SEM_SAIDA: 'o backup não tem saída válida'
});

// Erro esperado (entrada inválida): vira ErroReplay na borda, `reaproveitarLote`.
class Recusa extends Error {}

function listarIds(ids) {
  const mostrados = ids.slice(0, LIMITE_IDS_NA_MENSAGEM).join(', ');
  return ids.length > LIMITE_IDS_NA_MENSAGEM ? `${mostrados}, … e mais ${ids.length - LIMITE_IDS_NA_MENSAGEM}` : mostrados;
}

function semBom(texto) {
  return texto.charCodeAt(0) === 0xfeff ? texto.slice(1) : texto;
}

// ---------------------------------------------------------------------------------------
// Markdown do lote (arquivo que o agente lê)
// ---------------------------------------------------------------------------------------

/**
 * Divide o .md de uma etapa em prefácio (até o primeiro título `## `), prompts (`## PROMPT …`, com o
 * bloco de código do template) e blocos de caso (`### CASO <id>` até a linha antes do próximo
 * título). Cada texto é o do arquivo, sem mudar um byte. Cercas de crases (as do `cerca()` do
 * replay.mjs, sempre mais longas que qualquer crase do conteúdo) escondem os títulos falsos que o
 * texto do cliente possa ter.
 * @returns {{prefacio: string[], prompts: Map<string, string>, blocos: Map<string, string>}}
 */
export function lerMarkdownDoLote(texto) {
  const secoes = [{ tipo: 'prefacio', chave: '', linhas: [] }];
  let cerca = null;
  for (const linha of texto.split('\n')) {
    const pura = linha.endsWith('\r') ? linha.slice(0, -1) : linha;
    if (cerca !== null) {
      if (pura === cerca) cerca = null;
    } else if (/^`{3,}$/.test(pura)) {
      cerca = pura;
    } else if (pura.startsWith(TITULO_DO_CASO)) {
      secoes.push({ tipo: 'caso', chave: pura.slice(TITULO_DO_CASO.length), linhas: [] });
    } else if (pura.startsWith('## ')) {
      secoes.push({ tipo: pura.startsWith(TITULO_DE_PROMPT) ? 'prompt' : 'outra', chave: pura, linhas: [] });
    }
    secoes[secoes.length - 1].linhas.push(linha);
  }
  const textoDe = (tipo) => new Map(secoes.filter((secao) => secao.tipo === tipo).map((secao) => [secao.chave, secao.linhas.join('\n')]));
  return { prefacio: secoes[0].linhas, prompts: textoDe('prompt'), blocos: textoDe('caso') };
}

function lerMdDoLote(dir, papel) {
  const arquivo = path.join(dir, `${papel}.md`);
  return existsSync(arquivo) ? lerMarkdownDoLote(readFileSync(arquivo, 'utf8')) : null;
}

// Títulos dos prompts que o caso usa: no redator, o da linha `tipo: <tipo>` (2ª linha do bloco); nas
// outras etapas há um só prompt.
function titulosDoPromptDoCaso(bloco, prompts) {
  const titulos = [...prompts.keys()];
  const tipo = /^tipo: (\S+)$/.exec((bloco.split('\n', 2)[1] ?? '').replace(/\r$/, ''));
  return tipo ? titulos.filter((titulo) => titulo.includes(`(tipo: ${tipo[1]})`)) : titulos;
}

// ---------------------------------------------------------------------------------------
// Saídas dos agentes (*_saida.jsonl)
// ---------------------------------------------------------------------------------------

/**
 * Saídas de um arquivo de agente: texto cru da ÚLTIMA linha válida de cada id (como no `decidir`) e
 * os defeitos (linha que não é JSON, sem "id" ou sem o campo). Não exige que todos os ids estejam lá.
 */
function lerLinhasDeSaida(arquivo, campo) {
  const linhas = new Map();
  const defeitos = [];
  if (!existsSync(arquivo)) return { linhas, defeitos };
  semBom(readFileSync(arquivo, 'utf8'))
    .split(/\r?\n/)
    .forEach((texto, indice) => {
      if (texto.trim() === '') return;
      const numero = indice + 1;
      let valor;
      try {
        valor = JSON.parse(texto);
      } catch {
        defeitos.push(`linha ${numero} não é JSON válido`);
        return;
      }
      const objeto = valor !== null && typeof valor === 'object' && !Array.isArray(valor);
      if (!objeto || valor.id === undefined || valor.id === null) defeitos.push(`linha ${numero}: falta "id"`);
      else if (!Object.prototype.hasOwnProperty.call(valor, campo)) defeitos.push(`linha ${numero}: falta "${campo}"`);
      else if (campo === 'texto' && typeof valor.texto !== 'string') defeitos.push(`linha ${numero}: "texto" precisa ser texto`);
      else linhas.set(String(valor.id), texto);
    });
  return { linhas, defeitos };
}

// Acrescenta linhas ao fim do arquivo, sem tocar no que já está lá.
function acrescentarLinhas(arquivo, linhas) {
  if (linhas.length === 0) return;
  const existente = existsSync(arquivo) ? readFileSync(arquivo, 'utf8') : '';
  const separador = existente === '' || existente.endsWith('\n') ? '' : '\n';
  writeFileSync(arquivo, `${existente}${separador}${linhas.join('\n')}\n`);
}

// ---------------------------------------------------------------------------------------
// Backup
// ---------------------------------------------------------------------------------------

function abrirBackup(de, dir, estado) {
  if (!existsSync(de)) throw new Recusa(`reaproveitar: a pasta de backup não existe: ${de}`);
  if (realpathSync(de) === realpathSync(dir)) {
    throw new Recusa('reaproveitar: --de e --dir são a mesma pasta; --de precisa ser a cópia do lote de antes do `preparar`');
  }
  const arquivoEstado = path.join(de, 'estado.json');
  if (!existsSync(arquivoEstado)) throw new Recusa(`reaproveitar: a pasta de backup não tem estado.json: ${de}`);
  let estadoBackup;
  try {
    estadoBackup = JSON.parse(semBom(readFileSync(arquivoEstado, 'utf8')));
  } catch (erro) {
    throw new Recusa(`reaproveitar: o estado.json do backup não é JSON válido (${arquivoEstado}): ${erro.message}`);
  }
  if (estadoBackup.fonte !== estado.fonte || estadoBackup.lote !== estado.lote || !Array.isArray(estadoBackup.casos)) {
    throw new Recusa(`reaproveitar: o backup é de outro lote (${estadoBackup.nome ?? 'sem nome'}); o lote a refazer é ${estado.nome}`);
  }
  const idsDoLote = estado.casos.map((reg) => reg.id);
  const idsDoBackup = estadoBackup.casos.map((reg) => reg.id);
  const faltam = idsDoLote.filter((id) => !idsDoBackup.includes(id));
  const sobram = idsDoBackup.filter((id) => !idsDoLote.includes(id));
  if (faltam.length > 0 || sobram.length > 0) {
    throw new Recusa(
      `reaproveitar: o backup tem outro conjunto de casos que o lote ${estado.nome} ` +
        `(faltam no backup: ${listarIds(faltam) || 'nenhum'}; a mais no backup: ${listarIds(sobram) || 'nenhum'})`
    );
  }
  const mds = new Map();
  const saidas = new Map();
  return {
    estado: estadoBackup,
    md(papel) {
      if (!mds.has(papel)) mds.set(papel, lerMdDoLote(de, papel));
      return mds.get(papel);
    },
    saidas(papel, campo) {
      if (!saidas.has(papel)) saidas.set(papel, lerLinhasDeSaida(path.join(de, `${papel}_saida.jsonl`), campo).linhas);
      return saidas.get(papel);
    }
  };
}

// ---------------------------------------------------------------------------------------
// Uma etapa de LLM
// ---------------------------------------------------------------------------------------

// Por que a saída do backup não vale para o caso (null = vale).
function motivoDeNaoReaproveitar(id, mdLote, mdBackup, saidasDoBackup) {
  const blocoDoLote = mdLote.blocos.get(id);
  if (blocoDoLote === undefined) throw new Recusa(`reaproveitar: o .md do lote não tem o bloco do caso ${id}; rode \`preparar\` de novo`);
  const blocoDoBackup = mdBackup ? mdBackup.blocos.get(id) : undefined;
  if (blocoDoBackup === undefined) return MOTIVOS.SEM_BLOCO;
  if (blocoDoBackup !== blocoDoLote) return MOTIVOS.BLOCO_MUDOU;
  const titulos = titulosDoPromptDoCaso(blocoDoLote, mdLote.prompts);
  const promptsIguais = titulos.length > 0 && titulos.every((titulo) => mdBackup.prompts.get(titulo) === mdLote.prompts.get(titulo));
  if (!promptsIguais) return MOTIVOS.PROMPT_MUDOU;
  return saidasDoBackup.has(id) ? null : MOTIVOS.SEM_SAIDA;
}

const entreAspasSeTiverEspaco = (valor) => (/\s/.test(valor) ? `"${valor}"` : valor);

// .md só com os casos pendentes: o prefácio e os prompts do .md do lote (só os que esses casos
// usam), apontando o agente para o arquivo de pendentes, e os blocos idênticos aos do lote.
function montarMdDosPendentes({ papel, mdLote, ids, de, nome }) {
  const saida = `${papel}_saida.jsonl`;
  const saidaPendente = `${papel}_pendente_saida.jsonl`;
  const [titulo, ...resto] = mdLote.prefacio;
  const usados = new Set(ids.flatMap((id) => titulosDoPromptDoCaso(mdLote.blocos.get(id), mdLote.prompts)));
  const comando = `node n8n/bia_v4/simulacao/replay.mjs reaproveitar --de ${entreAspasSeTiverEspaco(de)} --dir ${nome}`;
  const linhas = [
    `${titulo} — SÓ OS PENDENTES DO REAPROVEITAMENTO (${ids.length} casos)`,
    '',
    `REAPROVEITAMENTO: o restante do lote já tem saída, copiada do backup para ${saida}; não abra nem altere esse arquivo. Este arquivo traz só os ${ids.length} casos que o backup não cobre.`,
    `ESCREVA as saídas destes casos em \`${saidaPendente}\` (mesmo formato, uma linha por caso) e depois rode de novo: ${comando}`,
    '',
    ...resto.map((linha) => linha.split(saida).join(saidaPendente)),
    ...[...mdLote.prompts.entries()].filter(([chave]) => usados.has(chave)).flatMap(([, texto]) => texto.split('\n')),
    `## CASOS (${ids.length})`,
    '',
    ...ids.flatMap((id) => mdLote.blocos.get(id).split('\n'))
  ];
  return linhas.join('\n');
}

function reaproveitarEtapa({ etapa, estado, dir, de, backup, dispensados }) {
  const { papel, campo } = etapa;
  const pedidos = estado.casos.filter((reg) => pedidoDe(reg, papel)).map((reg) => reg.id);
  const arquivoSaida = path.join(dir, `${papel}_saida.jsonl`);
  const arquivoDoAgente = path.join(dir, `${papel}_pendente_saida.jsonl`);
  const arquivoPendente = path.join(dir, `${papel}_pendente.md`);

  const noLote = lerLinhasDeSaida(arquivoSaida, campo).linhas;
  const doAgente = lerLinhasDeSaida(arquivoDoAgente, campo);
  if (doAgente.defeitos.length > 0) {
    throw new Recusa(`reaproveitar: ${path.basename(arquivoDoAgente)}: ${doAgente.defeitos.slice(0, 10).join('; ')}`);
  }
  const doBackup = backup.saidas(papel, campo);
  const mdLote = pedidos.length > 0 ? lerMdDoLote(dir, papel) : null;
  if (pedidos.length > 0 && mdLote === null) throw new Recusa(`reaproveitar: o lote não tem ${papel}.md; rode a etapa anterior (ou \`preparar\`)`);
  const mdBackup = backup.md(papel);

  const feito = { papel, pedidos: pedidos.length, copiados: 0, presentes: 0, doAgente: 0, pendentes: [] };
  const novas = [];
  for (const id of pedidos) {
    if (noLote.has(id)) {
      feito.presentes += 1;
    } else if (doAgente.linhas.has(id)) {
      novas.push(doAgente.linhas.get(id));
      feito.doAgente += 1;
    } else {
      const motivo = motivoDeNaoReaproveitar(id, mdLote, mdBackup, doBackup);
      if (motivo) {
        feito.pendentes.push({ id, motivo });
      } else {
        novas.push(doBackup.get(id));
        feito.copiados += 1;
      }
    }
  }
  acrescentarLinhas(arquivoSaida, novas);

  // O backup tinha saída para o caso, mas ele já não precisa de LLM nesta etapa (ex.: virou silêncio).
  const precisam = new Set(pedidos);
  const jaDispensados = new Set(dispensados);
  dispensados.push(...[...doBackup.keys()].filter((id) => !precisam.has(id) && !jaDispensados.has(id)));

  if (feito.pendentes.length > 0) {
    const ids = feito.pendentes.map((pendente) => pendente.id);
    // Como o .md do lote: termina em uma só quebra de linha (o último bloco já traz a sua linha em branco).
    const texto = montarMdDosPendentes({ papel, mdLote, ids, de, nome: estado.nome });
    writeFileSync(arquivoPendente, texto.endsWith('\n') ? texto : `${texto}\n`);
  } else {
    rmSync(arquivoPendente, { force: true });
  }
  return feito;
}

// ---------------------------------------------------------------------------------------
// Relatório do comando
// ---------------------------------------------------------------------------------------

function descreverFontes(guardada, atuais) {
  if (!guardada) return 'o backup não guardou a impressão das fontes';
  const alteradas = arquivosAlterados(guardada, atuais);
  return alteradas.length > 0 ? alteradas.join(', ') : 'nenhuma';
}

function linhasDePendentes(feito) {
  const ids = (motivo) => feito.pendentes.filter((pendente) => pendente.motivo === motivo).map((pendente) => pendente.id);
  return [
    `  pendentes na etapa ${feito.papel} (${feito.pendentes.length}):`,
    ...Object.values(MOTIVOS)
      .filter((motivo) => ids(motivo).length > 0)
      .map((motivo) => `    ${motivo} (${ids(motivo).length}): ${listarIds(ids(motivo))}`)
  ];
}

function montarRelatorio({ estado, backup, de, fontesAtuais, etapas, dispensados, finalizacao }) {
  const comPendencia = etapas.find((feito) => feito.pendentes.length > 0);
  const semLlmAgora = estado.casos.length - etapas[0].pedidos;
  const semLlmNoBackup = backup.estado.casos.filter((reg) => !pedidoDe(reg, 'extrator')).length;
  const linhas = [
    `reaproveitar ${estado.nome}: saídas do backup ${de} aplicadas ao lote`,
    `  fontes alteradas desde o backup: ${descreverFontes(backup.estado.fontes, fontesAtuais)}`,
    ...ETAPAS_DE_LLM.map(({ papel }) => {
      const rotulo = papel.padEnd(ETAPAS_DE_LLM[2].papel.length);
      const feito = etapas.find((candidato) => candidato.papel === papel);
      if (!feito) return `  ${rotulo}: não alcançada (a etapa ${comPendencia.papel} tem pendências)`;
      return (
        `  ${rotulo}: ${feito.pedidos} pedidos; copiados do backup ${feito.copiados}; já no lote ${feito.presentes}; ` +
        `vindos do agente ${feito.doAgente}; pendentes ${feito.pendentes.length}`
      );
    }),
    `  resolvidos sem LLM: ${semLlmAgora} de ${estado.casos.length} (no backup: ${semLlmNoBackup})`,
    ...(dispensados.length > 0 ? [`  passaram a dispensar o LLM (o backup tinha saída): ${listarIds(dispensados)}`] : []),
    ...(comPendencia ? linhasDePendentes(comPendencia) : []),
    ...(finalizacao ? finalizacao.split('\n') : [])
  ];
  const proximo = comPendencia
    ? `Próximo: o agente lê ${comPendencia.papel}_pendente.md e escreve ${comPendencia.papel}_pendente_saida.jsonl (só os ${comPendencia.pendentes.length} casos pendentes); ` +
      `depois rode de novo: node n8n/bia_v4/simulacao/replay.mjs reaproveitar --de ${entreAspasSeTiverEspaco(de)} --dir ${estado.nome}`
    : 'Próximo: lote concluído (resultado.jsonl); quando todos os lotes estiverem concluídos, rode `relatorio`.';
  return [...linhas, proximo].join('\n');
}

// ---------------------------------------------------------------------------------------
// Comando
// ---------------------------------------------------------------------------------------

/**
 * Reaproveita as saídas de agente de `de` (cópia do lote já finalizado) no lote `dir` (preparado de
 * novo com as fontes de hoje) e avança o lote até onde der. Devolve o relatório (texto).
 * @param {object} p
 * @param {string} p.dir            pasta do lote
 * @param {object} p.estado         estado.json do lote (já lido, com as fontes conferidas)
 * @param {string} p.de             pasta do backup do lote
 * @param {{hash: string, arquivos: object}} p.fontesAtuais  impressão das fontes de hoje (só para o relatório)
 * @param {(etapa: 'decidir'|'guardar'|'finalizar') => {estado: object, resumo: string}} p.executarEtapa
 * @param {typeof Error} p.ErroReplay  erro esperado do CLI
 */
export function reaproveitarLote({ dir, estado, de, fontesAtuais, executarEtapa, ErroReplay }) {
  try {
    const backup = abrirBackup(de, dir, estado);
    const etapas = [];
    const dispensados = [];
    let atual = estado;
    let finalizacao = null;
    for (const etapa of ETAPAS_DE_LLM) {
      const feito = reaproveitarEtapa({ etapa, estado: atual, dir, de, backup, dispensados });
      etapas.push(feito);
      if (feito.pendentes.length > 0) break;
      const { estado: proximo, resumo } = executarEtapa(etapa.proxima);
      atual = proximo;
      if (etapa.proxima === 'finalizar') finalizacao = resumo;
    }
    return montarRelatorio({ estado, backup, de, fontesAtuais, etapas, dispensados, finalizacao });
  } catch (erro) {
    throw erro instanceof Recusa ? new ErroReplay(erro.message) : erro;
  }
}
