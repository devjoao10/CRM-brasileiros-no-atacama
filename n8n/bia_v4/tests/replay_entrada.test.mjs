// BIA-RESILIENCIA-01 — Task FR (5b), parte 2: o harness acompanha a entrada.js nova.
//
// A entrada.js passou a silenciar reação e figurinha do WhatsApp (motivos `reacao` e `figurinha`) e o
// laço robô↔robô (motivo `mensagem_automatica_repetida`, com `alerta_laco: true` quando o laço é
// silenciado logo depois de uma resposta da Bia: respondido → silenciado). O workflow abre o incidente
// `possivel_laco_bot` nesse alerta (nó R0i). Aqui se confere que o harness faz o mesmo (paridade), que o
// motivo chega ao resultado e ao relatório e que nada disso chama LLM. As regras da própria entrada.js
// são testadas em entrada.test.mjs.
// Corpus inline e fictício; o LLM é uma função falsa que registra as chamadas.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { INCIDENTES, carregarPrompts, pedidoDe, prepararCaso, simularCaso, verificarInvariantes } from '../simulacao/pipeline.mjs';
import { agregar, renderizarRelatorio } from '../simulacao/relatorio.mjs';
import { criarAmbiente, executar } from '../simulacao/replay.mjs';
import { registrarTesteSemCaracteresInvisiveis } from './_compat_n8n.mjs';

const EM = '2026-11-15T15:00:00Z';
const APRESENTACAO = 'oi! eu sou a Bia, assistente virtual com inteligência artificial da Brasileiros no Atacama 😊';
const RESPOSTA_DA_BIA = `${APRESENTACAO}|||me conta um pouco mais da viagem que você imagina?`;
// Mensagem de robô de operadora: mais de 20 caracteres, repetida sem parar.
const ROBO = 'Infelizmente, não compreendi. Vamos tentar mais uma vez? Para resolver sua solicitação acesse o aplicativo da operadora';
const PERGUNTA_LONGA = 'Vocês fazem o passeio ao Salar de Uyuni saindo de San Pedro de Atacama em janeiro com crianças pequenas?';
// Forma real do laço: o robô manda MENSAGENS de várias linhas e cada lote traz uma estável e uma variável.
const ESTAVEL = 'Para resolver sua solicitação acesse o aplicativo da operadora\nDigite 1 para falar sobre faturas ou 2 para outros assuntos\nDigite 3 para ouvir as opções de novo';
const variavel = (n) => `Protocolo ${n} registrado para a sua solicitação\nAguarde o retorno em até 24 horas úteis\nObrigado por entrar em contato`;
const PEDIDO_DE_HUMANO = 'Quero falar com um atendente, por favor, preciso de ajuda com a minha reserva';

const cliente = (t) => ({ d: 'c', t });
const bia = (t) => ({ d: 'b', t });

const CONVERSAS = {
  'r-reacao': [cliente('Reação: 👍')],
  'r-reacao-vazia': [cliente('Reação:')],
  'r-reacao-sem-acento': [cliente('Reacao: 🙏')],
  'r-figurinha': [cliente('Sticker')],
  'r-so-reacoes': [cliente('Reação: 👍'), cliente('Sticker'), cliente('Reação: 🙏')],
  'r-rajada': [bia(APRESENTACAO), cliente('quero saber dos passeios'), cliente('Reação: 👍')],
  'r-audio': [cliente('[AUDIO]')],
  'r-texto-de-pessoa': [cliente('Reação: foi ótima a viagem, obrigada')],
  'r-laco-3': [cliente(ROBO), bia(RESPOSTA_DA_BIA), cliente(ROBO), bia(RESPOSTA_DA_BIA), cliente(ROBO)],
  // 3ª ocorrência já silenciada (sem resposta da Bia): a 4ª chega com um item do cliente logo antes do lote.
  'r-laco-4': [cliente(ROBO), bia(RESPOSTA_DA_BIA), cliente(ROBO), bia(RESPOSTA_DA_BIA), cliente(ROBO), cliente(ROBO)],
  'r-curta': [cliente('oi'), bia(RESPOSTA_DA_BIA), cliente('oi'), bia(RESPOSTA_DA_BIA), cliente('oi'), bia(RESPOSTA_DA_BIA), cliente('oi')],
  'r-sem-resposta': [cliente(ROBO), cliente(ROBO), cliente(ROBO)],
  'r-laco-sustentado': [cliente(ROBO), cliente(ROBO), cliente(ROBO), cliente(ROBO)],
  'r-pergunta-repetida': [cliente(PERGUNTA_LONGA), bia(RESPOSTA_DA_BIA), cliente(PERGUNTA_LONGA)],
  // Laço pelo item do lote: a mensagem estável já veio 3 vezes; com resposta da Bia logo antes (alerta) e sem ela.
  'r-laco-item': [
    cliente(ESTAVEL), cliente(variavel(1)), bia(RESPOSTA_DA_BIA),
    cliente(ESTAVEL), cliente(variavel(2)), bia(RESPOSTA_DA_BIA),
    cliente(ESTAVEL), cliente(variavel(3)), bia(RESPOSTA_DA_BIA),
    cliente(ESTAVEL), cliente(variavel(4))
  ],
  'r-laco-item-sem-resposta': [
    cliente(ESTAVEL), cliente(variavel(1)),
    cliente(ESTAVEL), cliente(variavel(2)),
    cliente(ESTAVEL), cliente(variavel(3)),
    cliente(ESTAVEL), cliente(variavel(4))
  ],
  // A resposta da Bia ao lote anterior gravada DEPOIS do lote atual (o Conversas ordena por created_at).
  'r-cauda-humano': [cliente(PERGUNTA_LONGA), bia(RESPOSTA_DA_BIA), cliente('Obrigado pela resposta'), bia(RESPOSTA_DA_BIA), cliente(PERGUNTA_LONGA), bia(RESPOSTA_DA_BIA)],
  'r-cauda-robo': [cliente(ROBO), bia(RESPOSTA_DA_BIA), cliente(ROBO), bia(RESPOSTA_DA_BIA), cliente(ROBO), bia(RESPOSTA_DA_BIA)],
  'r-pedido-humano': [cliente(PEDIDO_DE_HUMANO), bia(RESPOSTA_DA_BIA), cliente(PEDIDO_DE_HUMANO), bia(RESPOSTA_DA_BIA), cliente(PEDIDO_DE_HUMANO)]
};

function caso(id, conv, msg) {
  return { id, wf: 'sint', em: EM, conv, h: [0, CONVERSAS[conv].length], msg, fila: false, lead: { s: 404 } };
}

const CASOS = {
  'x-reacao': caso('x-reacao', 'r-reacao', 'Reação: 👍'),
  'x-reacao-vazia': caso('x-reacao-vazia', 'r-reacao-vazia', 'Reação:'),
  'x-reacao-sem-acento': caso('x-reacao-sem-acento', 'r-reacao-sem-acento', 'Reacao: 🙏'),
  'x-figurinha': caso('x-figurinha', 'r-figurinha', 'Sticker'),
  'x-so-reacoes': caso('x-so-reacoes', 'r-so-reacoes', 'Reação: 👍\nSticker\nReação: 🙏'),
  'x-rajada': caso('x-rajada', 'r-rajada', 'quero saber dos passeios\nReação: 👍'),
  'x-audio': caso('x-audio', 'r-audio', '[AUDIO]'),
  'x-texto-de-pessoa': caso('x-texto-de-pessoa', 'r-texto-de-pessoa', 'Reação: foi ótima a viagem, obrigada'),
  'x-laco-3': caso('x-laco-3', 'r-laco-3', ROBO),
  'x-laco-4': caso('x-laco-4', 'r-laco-4', ROBO),
  'x-curta': caso('x-curta', 'r-curta', 'oi'),
  'x-sem-resposta': caso('x-sem-resposta', 'r-sem-resposta', ROBO),
  'x-laco-sustentado': caso('x-laco-sustentado', 'r-laco-sustentado', ROBO),
  'x-pergunta-repetida': caso('x-pergunta-repetida', 'r-pergunta-repetida', PERGUNTA_LONGA),
  'x-laco-item': caso('x-laco-item', 'r-laco-item', `${ESTAVEL}\n${variavel(4)}`),
  'x-laco-item-sem-resposta': caso('x-laco-item-sem-resposta', 'r-laco-item-sem-resposta', `${ESTAVEL}\n${variavel(4)}`),
  'x-cauda-humano': caso('x-cauda-humano', 'r-cauda-humano', PERGUNTA_LONGA),
  'x-cauda-robo': caso('x-cauda-robo', 'r-cauda-robo', ROBO),
  'x-pedido-humano': caso('x-pedido-humano', 'r-pedido-humano', PEDIDO_DE_HUMANO)
};

const prompts = carregarPrompts();

function kbFalsa() {
  return [{ caminho: 'bna_agent_context/doc/exemplo.md', texto: 'trecho de teste da base de conhecimento' }];
}

function extracaoVazia() {
  return {
    nome: null,
    destinos: null,
    periodo_viagem: null,
    data_chegada: null,
    data_partida: null,
    total_dias: null,
    num_viajantes: null,
    num_criancas: null,
    idades_criancas: null,
    email: null,
    quer_humano: false,
    intencao: 'outro'
  };
}

// LLM falso: registra as chamadas; qualquer chamada em caso silenciado é defeito do pipeline.
function rodar(id) {
  const chamadas = [];
  const llm = {
    extrator: (pedido) => (chamadas.push(['extrator', pedido.id]), JSON.stringify(extracaoVazia())),
    redator: (pedido) => (chamadas.push(['redator', pedido.id]), RESPOSTA_DA_BIA),
    reescrita: (pedido) => (chamadas.push(['reescrita', pedido.id]), RESPOSTA_DA_BIA)
  };
  const reg = simularCaso(CASOS[id], { fonte: 'sint', conversas: CONVERSAS, prompts, kb: kbFalsa }, llm);
  return { reg, r: reg.final, chamadas };
}

const tipos = (r) => r.incidentes.map((incidente) => incidente.tipo);

function esperaSilencio(id, motivo) {
  const { reg, r, chamadas } = rodar(id);
  assert.equal(reg.entrada.responder, false, `${id}: não deve responder`);
  assert.equal(r.acao, 'sem_resposta');
  assert.equal(r.ignorar, true);
  assert.equal(r.motivo_silencio, motivo);
  assert.deepEqual(chamadas, [], `${id}: silêncio não chama LLM`);
  assert.equal(pedidoDe(reg, 'extrator'), null);
  assert.deepEqual(verificarInvariantes(r), []);
  return r;
}

describe('reação e figurinha viram silêncio, sem LLM e sem incidente', () => {
  it('reação simples, com emoji vazio e sem acento: motivo `reacao`', () => {
    for (const id of ['x-reacao', 'x-reacao-vazia', 'x-reacao-sem-acento']) {
      const r = esperaSilencio(id, 'reacao');
      assert.deepEqual(r.incidentes, [], id);
    }
  });

  it('figurinha: motivo `figurinha`', () => {
    assert.deepEqual(esperaSilencio('x-figurinha', 'figurinha').incidentes, []);
  });

  it('rajada só de reações e figurinha: silêncio', () => {
    esperaSilencio('x-so-reacoes', 'reacao');
  });

  it('rajada de texto e reação: responde, e a reação não chega ao extrator nem ao redator', () => {
    const { reg, r, chamadas } = rodar('x-rajada');
    assert.equal(r.acao, 'respondido');
    assert.equal(reg.entrada.mensagem, 'quero saber dos passeios');
    assert.equal(pedidoDe(reg, 'extrator').variaveis.MENSAGEM, 'quero saber dos passeios');
    assert.equal(pedidoDe(reg, 'redator').variaveis.MENSAGEM, 'quero saber dos passeios');
    assert.deepEqual(chamadas.map(([papel]) => papel), ['extrator', 'redator']);
  });

  it('rajada de texto e reação: o texto atual não se repete no histórico do prompt (a reação na fronteira sai junto com o lote)', () => {
    const { reg } = rodar('x-rajada');
    const historico = pedidoDe(reg, 'extrator').variaveis.HISTORICO;
    assert.ok(!historico.includes('quero saber dos passeios'), historico);
    assert.ok(!historico.includes('Reação'), historico);
    assert.match(historico, /^Bia: oi! eu sou a Bia/);
  });

  it('mídia sem legenda continua indo para a Bia; "Reação: …" escrito por uma pessoa também é texto', () => {
    assert.equal(rodar('x-audio').r.acao, 'respondido');
    assert.equal(pedidoDe(rodar('x-audio').reg, 'extrator').variaveis.MENSAGEM, '[AUDIO]');
    assert.equal(rodar('x-texto-de-pessoa').r.acao, 'respondido');
  });

  it('`prepararCaso` já resolve o silêncio, sem pedido de extração', () => {
    const reg = prepararCaso(CASOS['x-reacao'], { fonte: 'sint', conversas: CONVERSAS });
    assert.equal(reg.entrada.motivo_silencio, 'reacao');
    assert.equal(pedidoDe(reg, 'extrator'), null);
  });
});

describe('laço robô↔robô: silêncio com um incidente na transição respondido → silenciado', () => {
  it('3ª ocorrência (2 anteriores, resposta da Bia logo antes): silencia e abre `possivel_laco_bot`, sem texto do cliente', () => {
    const r = esperaSilencio('x-laco-3', 'mensagem_automatica_repetida');
    assert.deepEqual(tipos(r), [INCIDENTES.POSSIVEL_LACO_BOT]);
    assert.equal(INCIDENTES.POSSIVEL_LACO_BOT, 'possivel_laco_bot');
    assert.ok(!JSON.stringify(r.incidentes).includes('Infelizmente'), 'o incidente não leva texto do cliente');
  });

  it('4ª ocorrência (a 3ª ficou sem resposta): silencia sem abrir outro incidente', () => {
    const r = esperaSilencio('x-laco-4', 'mensagem_automatica_repetida');
    assert.deepEqual(r.incidentes, []);
  });

  it('3 ocorrências anteriores, mesmo sem nenhuma resposta da Bia (laço sustentado): silencia, sem abrir incidente', () => {
    assert.deepEqual(esperaSilencio('x-laco-sustentado', 'mensagem_automatica_repetida').incidentes, []);
  });

  it('PELO ITEM do lote (mensagens de várias linhas, uma estável e uma variável): silencia e abre `possivel_laco_bot` na transição', () => {
    const r = esperaSilencio('x-laco-item', 'mensagem_automatica_repetida');
    assert.deepEqual(tipos(r), [INCIDENTES.POSSIVEL_LACO_BOT]);
    assert.ok(!JSON.stringify(r.incidentes).includes('Protocolo'), 'o incidente não leva texto do cliente');
  });

  it('PELO ITEM do lote, com o lote anterior também sem resposta (silêncio sustentado): silencia sem abrir incidente', () => {
    assert.deepEqual(esperaSilencio('x-laco-item-sem-resposta', 'mensagem_automatica_repetida').incidentes, []);
  });

  it('CAUDA (resposta da Bia gravada depois do lote): o humano que repete a pergunta pela 2ª vez é respondido; o robô continua silenciado, com incidente', () => {
    const humano = rodar('x-cauda-humano');
    assert.equal(humano.r.acao, 'respondido');
    assert.deepEqual(tipos(humano.r), []);
    assert.deepEqual(humano.chamadas.map(([papel]) => papel), ['extrator', 'redator']);
    const robo = esperaSilencio('x-cauda-robo', 'mensagem_automatica_repetida');
    assert.deepEqual(tipos(robo), [INCIDENTES.POSSIVEL_LACO_BOT]);
  });

  it('CAUDA: o histórico do prompt mantém a resposta da Bia gravada depois do lote e não repete a pergunta atual', () => {
    const { reg } = rodar('x-cauda-humano');
    const historico = pedidoDe(reg, 'extrator').variaveis.HISTORICO;
    assert.equal(historico.split('\n').filter((linha) => linha.startsWith('Cliente: Vocês fazem o passeio')).length, 1, historico);
    assert.ok(historico.split('\n').at(-1).startsWith('Bia: '), `a resposta da Bia gravada depois do lote continua no histórico: ${historico}`);
  });

  it('pedido explícito de atendimento humano repetido NÃO é silenciado pelo laço: segue para o handoff', () => {
    const { reg, r } = rodar('x-pedido-humano');
    assert.notEqual(r.acao, 'sem_resposta');
    assert.equal(r.motivo_silencio, null);
    assert.equal(reg.entrada.pedido_humano.explicito, true);
    assert.deepEqual(tipos(r).filter((tipo) => tipo === INCIDENTES.POSSIVEL_LACO_BOT), []);
  });

  it('mensagem curta repetida, mensagem longa só 2 vezes antes e sem resposta da Bia, e pergunta longa repetida uma vez continuam respondendo', () => {
    for (const id of ['x-curta', 'x-sem-resposta', 'x-pergunta-repetida']) {
      const { r, chamadas } = rodar(id);
      assert.equal(r.acao, 'respondido', id);
      assert.equal(r.motivo_silencio, null, id);
      assert.ok(!tipos(r).includes(INCIDENTES.POSSIVEL_LACO_BOT), id);
      assert.deepEqual(chamadas.map(([papel]) => papel), ['extrator', 'redator'], id);
    }
  });
});

describe('relatório: silêncios por motivo', () => {
  const resultados = ['x-reacao', 'x-reacao-vazia', 'x-figurinha', 'x-laco-3', 'x-laco-4', 'x-curta'].map((id) => ({
    ...rodar(id).r,
    fonte: 'sint',
    violacoes: [],
    divergencias: []
  }));
  const agregado = agregar({ resultados, juizes: [], lotes: [] });
  const md = renderizarRelatorio(agregado);

  it('conta cada motivo, inclusive os novos, e os alertas de laço', () => {
    assert.equal(agregado.silencios.total, 5);
    assert.equal(agregado.silencios.alertasDeLaco, 1);
    const porMotivo = Object.fromEntries(agregado.silencios.linhas.map((l) => [l.motivo, l.total]));
    assert.deepEqual(porMotivo, {
      so_emoji: 0,
      mensagem_vazia: 0,
      reacao: 2,
      figurinha: 1,
      mensagem_automatica_repetida: 2,
      entrada_invalida: 0
    });
  });

  it('o markdown traz a tabela, com zero nos motivos que não apareceram', () => {
    assert.match(md, /## Silêncios por motivo/);
    assert.match(md, /\| reacao \| 2 \| 0 \| 2 \|/);
    assert.match(md, /\| figurinha \| 1 \| 0 \| 1 \|/);
    assert.match(md, /\| mensagem_automatica_repetida \| 2 \| 0 \| 2 \|/);
    assert.match(md, /\| so_emoji \| 0 \| 0 \| 0 \|/);
    assert.match(md, /\*\*1\*\* alerta\(s\)/);
  });

  it('reação e figurinha contam na linha F2 (só emoji/reação) e o incidente do laço aparece na tabela de incidentes', () => {
    assert.match(md, /\| F2 \| Só emoji \/ reação \/ figurinha \/ mensagem vazia \| 3 \| 0 \| 3 \| 0 \| 0 \| 0 \|/);
    assert.match(md, /\| possivel_laco_bot \| 1 \| 1 \|/);
  });

  it('um motivo que o relatório não conhece também entra na tabela', () => {
    const outro = agregar({ resultados: [{ ...resultados[0], motivo_silencio: 'motivo_novo' }, { ...resultados[1], motivo_silencio: null }], juizes: [], lotes: [] });
    const porMotivo = Object.fromEntries(outro.silencios.linhas.map((l) => [l.motivo, l.total]));
    assert.equal(porMotivo.motivo_novo, 1);
    assert.equal(porMotivo.sem_motivo, 1);
  });
});

describe('CLI: o motivo e o incidente chegam ao resultado.jsonl e ao relatório', () => {
  it('preparar -> decidir -> guardar -> finalizar -> relatorio com reação, figurinha, laço e uma mensagem normal', () => {
    const pasta = mkdtempSync(path.join(tmpdir(), 'replay-entrada-'));
    try {
      const ids = ['x-reacao', 'x-figurinha', 'x-laco-3', 'x-laco-4', 'x-curta'];
      const arquivoCorpus = path.join(pasta, 'casos_sinteticos.json');
      writeFileSync(arquivoCorpus, JSON.stringify({ versao: 1, conversas: CONVERSAS, casos: ids.map((id) => CASOS[id]) }));
      const amb = criarAmbiente({ lotesDir: path.join(pasta, 'lotes'), corpus: { sint: arquivoCorpus }, kb: kbFalsa });
      const dir = path.join(pasta, 'lotes', 'sint-01');
      executar(['preparar', '--fonte', 'sint', '--lote', '1', '--tamanho', '10'], amb);
      // só x-curta precisa de LLM
      writeFileSync(path.join(dir, 'extrator_saida.jsonl'), `${JSON.stringify({ id: 'x-curta', saida: extracaoVazia() })}\n`);
      executar(['decidir', '--dir', dir], amb);
      writeFileSync(path.join(dir, 'redator_saida.jsonl'), `${JSON.stringify({ id: 'x-curta', texto: RESPOSTA_DA_BIA })}\n`);
      executar(['guardar', '--dir', dir], amb);
      const saida = executar(['finalizar', '--dir', dir], amb);
      assert.match(saida, /violações de invariantes: 0/);

      const resultados = Object.fromEntries(
        readFileSync(path.join(dir, 'resultado.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map((linha) => JSON.parse(linha))
          .map((r) => [r.id, r])
      );
      assert.equal(resultados['x-reacao'].motivo_silencio, 'reacao');
      assert.equal(resultados['x-figurinha'].motivo_silencio, 'figurinha');
      assert.equal(resultados['x-laco-3'].motivo_silencio, 'mensagem_automatica_repetida');
      assert.deepEqual(tipos(resultados['x-laco-3']), ['possivel_laco_bot']);
      assert.deepEqual(resultados['x-laco-4'].incidentes, []);
      assert.equal(resultados['x-curta'].motivo_silencio, null);

      const relatorio = executar(['relatorio'], amb);
      assert.match(relatorio, /\| reacao \| 1 \| 0 \| 1 \|/);
      assert.match(relatorio, /\| mensagem_automatica_repetida \| 2 \| 0 \| 2 \|/);
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });
});

registrarTesteSemCaracteresInvisiveis('../tests/replay_entrada.test.mjs');
