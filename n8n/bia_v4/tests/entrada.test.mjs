// BIA-RESILIENCIA-01 — testes de n8n/bia_v4/code/entrada.js
// Rodar: node --test n8n/bia_v4/tests/entrada.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import entrada from '../code/entrada.js';
import { registrarTestesDeCompatibilidade, registrarTesteSemCaracteresInvisiveis } from './_compat_n8n.mjs';

const { normalizarEntrada, detectarPedidoHumano, separarLoteAtual } = entrada;

// Emojis por escape para não depender da codificação do arquivo.
const POLEGAR_PELE = '\u{1F44D}\u{1F3FC}'; // polegar para cima com tom de pele (emoji + modificador)
const FAMILIA_ZWJ = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'; // homem, mulher e menina ligados por ZWJ
const BANDEIRA = '\u{1F1E7}\u{1F1F7}'; // bandeira do Brasil (dois indicadores regionais)
const CORACAO = '\u2764\uFE0F'; // coração vermelho com seletor de variação de emoji

const PAYLOAD = Object.freeze({
  conversation_id: 123,
  lead_id: 77,
  whatsapp: '5511999999999',
  nome: 'Maria Souza',
  mensagem: '  Oi, quero conhecer o Atacama  ',
  historico: [
    { direction: 'inbound', content: 'Oi', type: 'text' },
    { direction: 'outbound', content: 'Olá! Eu sou a Bia, assistente virtual.', type: 'text' }
  ],
  na_fila_humana: false
});

describe('normalizarEntrada: payload válido', () => {
  it('normaliza ids, texto e histórico', () => {
    assert.deepEqual(normalizarEntrada(PAYLOAD), {
      valido: true,
      motivo: null,
      responder: true,
      motivo_silencio: null,
      alerta_laco: false,
      conversa: {
        conversation_id: 123,
        lead_id: 77,
        whatsapp: '5511999999999',
        nome: 'Maria Souza',
        mensagem: 'Oi, quero conhecer o Atacama',
        historico: [
          { papel: 'cliente', texto: 'Oi' },
          { papel: 'atendimento', texto: 'Olá! Eu sou a Bia, assistente virtual.' }
        ],
        na_fila_humana: false
      }
    });
  });

  it('aceita ids numéricos como texto (o Conversas pode serializar de qualquer jeito)', () => {
    const { conversa } = normalizarEntrada({ ...PAYLOAD, conversation_id: '123', lead_id: '77' });
    assert.equal(conversa.conversation_id, 123);
    assert.equal(conversa.lead_id, 77);
  });

  it('lead_id ausente ou inválido vira null sem invalidar a conversa', () => {
    for (const leadId of [undefined, null, '', 'abc', 0, -3, 2.5]) {
      const r = normalizarEntrada({ ...PAYLOAD, lead_id: leadId });
      assert.equal(r.valido, true, `lead_id=${String(leadId)}`);
      assert.equal(r.conversa.lead_id, null, `lead_id=${String(leadId)}`);
    }
  });

  it('whatsapp: remove máscara e mantém só dígitos com + opcional; aceita número JSON', () => {
    assert.equal(normalizarEntrada({ ...PAYLOAD, whatsapp: '+55 (11) 99999-9999' }).conversa.whatsapp, '+5511999999999');
    assert.equal(normalizarEntrada({ ...PAYLOAD, whatsapp: 5511999999999 }).conversa.whatsapp, '5511999999999');
  });

  it('na_fila_humana só é verdadeiro para true ou "true"', () => {
    for (const valor of [true, 'true', 'TRUE', ' true ']) {
      assert.equal(normalizarEntrada({ ...PAYLOAD, na_fila_humana: valor }).conversa.na_fila_humana, true, String(valor));
    }
    for (const valor of [false, 'false', '', undefined, null, 0, 1, 'sim', {}]) {
      assert.equal(normalizarEntrada({ ...PAYLOAD, na_fila_humana: valor }).conversa.na_fila_humana, false, String(valor));
    }
  });

  it('não altera o objeto recebido', () => {
    const copia = JSON.parse(JSON.stringify(PAYLOAD));
    normalizarEntrada(copia);
    assert.deepEqual(copia, JSON.parse(JSON.stringify(PAYLOAD)));
  });
});

describe('normalizarEntrada: payload inválido (F1)', () => {
  const casos = [
    ['sem conversation_id', { ...PAYLOAD, conversation_id: undefined }, 'conversation_id_invalido'],
    ['conversation_id não numérico', { ...PAYLOAD, conversation_id: 'abc' }, 'conversation_id_invalido'],
    ['conversation_id zero', { ...PAYLOAD, conversation_id: 0 }, 'conversation_id_invalido'],
    ['conversation_id negativo', { ...PAYLOAD, conversation_id: -4 }, 'conversation_id_invalido'],
    ['conversation_id decimal', { ...PAYLOAD, conversation_id: 1.5 }, 'conversation_id_invalido'],
    ['conversation_id booleano', { ...PAYLOAD, conversation_id: true }, 'conversation_id_invalido'],
    ['conversation_id gigante', { ...PAYLOAD, conversation_id: '99999999999999999999' }, 'conversation_id_invalido'],
    ['whatsapp ausente', { ...PAYLOAD, whatsapp: undefined }, 'whatsapp_invalido'],
    ['whatsapp curto demais', { ...PAYLOAD, whatsapp: '123' }, 'whatsapp_invalido'],
    ['whatsapp tentando escapar do caminho da URL', { ...PAYLOAD, whatsapp: '../../api/users' }, 'whatsapp_invalido'],
    ['whatsapp com query string', { ...PAYLOAD, whatsapp: '5511999999999?x=1' }, 'whatsapp_invalido']
  ];
  for (const [rotulo, body, motivo] of casos) {
    it(`${rotulo} → valido:false, sem resposta`, () => {
      const r = normalizarEntrada(body);
      assert.equal(r.valido, false);
      assert.equal(r.motivo, motivo);
      assert.equal(r.responder, false);
      assert.equal(r.motivo_silencio, 'entrada_invalida');
    });
  }

  it('corpo que não é objeto → payload_invalido, com conversa segura (sem undefined)', () => {
    for (const body of [null, undefined, 'texto', 42, [], true]) {
      const r = normalizarEntrada(body);
      assert.equal(r.valido, false, String(body));
      assert.equal(r.motivo, 'payload_invalido', String(body));
      assert.equal(r.responder, false);
      assert.deepEqual(r.conversa, {
        conversation_id: null,
        lead_id: null,
        whatsapp: '',
        nome: '',
        mensagem: '',
        historico: [],
        na_fila_humana: false
      });
    }
  });
});

describe('normalizarEntrada: portão de silêncio (F2)', () => {
  it('só emoji (com modificador de pele) → responder:false, so_emoji', () => {
    const r = normalizarEntrada({ ...PAYLOAD, mensagem: POLEGAR_PELE });
    assert.equal(r.valido, true);
    assert.equal(r.responder, false);
    assert.equal(r.motivo_silencio, 'so_emoji');
  });

  it('emojis compostos (ZWJ, bandeira, coração com seletor) e espaços entre eles → so_emoji', () => {
    for (const mensagem of [FAMILIA_ZWJ, BANDEIRA, CORACAO, `${POLEGAR_PELE} ${CORACAO}\n${BANDEIRA}`]) {
      const r = normalizarEntrada({ ...PAYLOAD, mensagem });
      assert.equal(r.motivo_silencio, 'so_emoji', mensagem);
      assert.equal(r.responder, false, mensagem);
    }
  });

  it('emoji junto com texto continua sendo mensagem com conteúdo', () => {
    const r = normalizarEntrada({ ...PAYLOAD, mensagem: `Oi ${POLEGAR_PELE}` });
    assert.equal(r.responder, true);
    assert.equal(r.motivo_silencio, null);
  });

  it('mensagem vazia ou só espaços → mensagem_vazia (payload segue válido)', () => {
    for (const mensagem of ['', '   \n  ', undefined, null]) {
      const r = normalizarEntrada({ ...PAYLOAD, mensagem });
      assert.equal(r.valido, true);
      assert.equal(r.responder, false);
      assert.equal(r.motivo_silencio, 'mensagem_vazia');
    }
  });

  it('números e pontuação não são tratados como emoji', () => {
    for (const mensagem of ['2', '12345', '???', '...']) {
      assert.equal(normalizarEntrada({ ...PAYLOAD, mensagem }).responder, true, mensagem);
    }
  });
});

describe('normalizarEntrada: histórico', () => {
  const trinta = Array.from({ length: 30 }, (_, i) => ({
    direction: i % 2 === 0 ? 'inbound' : 'outbound',
    content: `m${i + 1}`,
    type: 'text'
  }));

  it('30 itens → só os 20 últimos, em ordem cronológica', () => {
    const { conversa } = normalizarEntrada({ ...PAYLOAD, historico: trinta });
    assert.equal(conversa.historico.length, 20);
    assert.equal(conversa.historico[0].texto, 'm11');
    assert.equal(conversa.historico[19].texto, 'm30');
  });

  it('inbound vira cliente; outbound vira atendimento (também em maiúsculas)', () => {
    const { conversa } = normalizarEntrada({
      ...PAYLOAD,
      historico: [
        { direction: 'inbound', content: 'a' },
        { direction: 'OUTBOUND', content: 'b' }
      ]
    });
    assert.deepEqual(conversa.historico, [
      { papel: 'cliente', texto: 'a' },
      { papel: 'atendimento', texto: 'b' }
    ]);
  });

  it('descarta entradas sem texto, sem direção conhecida ou que não são objetos', () => {
    const { conversa } = normalizarEntrada({
      ...PAYLOAD,
      historico: [
        null,
        'texto solto',
        7,
        { direction: 'inbound' },
        { direction: 'inbound', content: null, type: 'image' },
        { direction: 'inbound', content: '   ' },
        { direction: 'sideways', content: 'oi' },
        { content: 'sem direção' },
        { direction: 'outbound', content: 'ok' }
      ]
    });
    assert.deepEqual(conversa.historico, [{ papel: 'atendimento', texto: 'ok' }]);
  });

  it('historico que não é lista vira lista vazia', () => {
    for (const historico of [undefined, null, 'x', {}, 3]) {
      assert.deepEqual(normalizarEntrada({ ...PAYLOAD, historico }).conversa.historico, []);
    }
  });

  it('o histórico recebido do Conversas (que já inclui o lote atual) é mantido como veio', () => {
    const { conversa } = normalizarEntrada({
      ...PAYLOAD,
      mensagem: 'quero ir em março',
      historico: [
        { direction: 'outbound', content: 'Oi!' },
        { direction: 'inbound', content: 'quero ir em março' }
      ]
    });
    assert.equal(conversa.historico.at(-1).texto, 'quero ir em março');
  });
});

describe('normalizarEntrada: reação e figurinha do WhatsApp (F-R1)', () => {
  // O Conversas grava a reação como "Reação: <emoji>" (o emoji pode vir vazio) e a figurinha como
  // "Sticker". Sem esta regra a Bia respondia a um polegar para cima com apresentação e conversa.
  const POLEGAR = String.fromCodePoint(0x1F44D);
  const TECLA_UM = String.fromCodePoint(0x31, 0xFE0F, 0x20E3);
  const corpo = (mensagem, extra = {}) => ({ ...PAYLOAD, mensagem, ...extra });

  const soReacao = [
    ['reação simples', `Reação: ${POLEGAR}`],
    ['coração com seletor de variação', `Reação: ${CORACAO}`],
    ['emoji com tom de pele', `Reação: ${POLEGAR_PELE}`],
    ['bandeira', `Reação: ${BANDEIRA}`],
    ['sequência com ZWJ', `Reação: ${FAMILIA_ZWJ}`],
    ['tecla numérica (keycap)', `Reação: ${TECLA_UM}`],
    ['emoji vazio (reação desfeita)', 'Reação:'],
    ['emoji vazio com espaço no fim (como o Conversas grava)', 'Reação: '],
    ['sem acento', `Reacao: ${POLEGAR}`],
    ['em maiúsculas', `REAÇÃO: ${POLEGAR}`],
    ['sem espaço depois dos dois-pontos', `Reação:${POLEGAR}`],
    ['com espaços e retorno de carro nas pontas', `  Reação:  ${POLEGAR}  \r`]
  ];
  for (const [rotulo, mensagem] of soReacao) {
    it(`${rotulo} → silêncio "reacao", sem texto para o pipeline`, () => {
      const r = normalizarEntrada(corpo(mensagem));
      assert.equal(r.valido, true);
      assert.equal(r.responder, false);
      assert.equal(r.motivo_silencio, 'reacao');
      assert.equal(r.alerta_laco, false);
      assert.equal(r.conversa.mensagem, '');
    });
  }

  it('aceita "Reação" decomposta (letra + acento combinante), como alguns teclados mandam', () => {
    const decomposta = `Reac${String.fromCodePoint(0x327)}a${String.fromCodePoint(0x303)}o: ${POLEGAR}`;
    const r = normalizarEntrada(corpo(decomposta));
    assert.equal(r.responder, false);
    assert.equal(r.motivo_silencio, 'reacao');
  });

  it('rajada de texto + reação: fica só o texto; as linhas de reação e figurinha saem', () => {
    const cenarios = [
      [`Oi, quero conhecer o Atacama\nReação: ${POLEGAR}`, 'Oi, quero conhecer o Atacama'],
      [`Reação: ${POLEGAR}\nQuero saber os preços`, 'Quero saber os preços'],
      [`Oi\nReação: ${POLEGAR}\nQuero saber os preços`, 'Oi\nQuero saber os preços'],
      [`Oi\nReação: ${POLEGAR}\nReação: ${CORACAO}\nTudo bem?`, 'Oi\nTudo bem?'],
      ['Oi\nSticker\nTudo bem?', 'Oi\nTudo bem?']
    ];
    for (const [mensagem, esperado] of cenarios) {
      const r = normalizarEntrada(corpo(mensagem));
      assert.equal(r.responder, true, mensagem);
      assert.equal(r.motivo_silencio, null, mensagem);
      assert.equal(r.conversa.mensagem, esperado, mensagem);
    }
  });

  it('linha de reação ou de figurinha com espaços ou tabulação nas pontas, no meio de uma rajada, também sai', () => {
    const cenarios = [
      [`Oi\n  Reação: ${POLEGAR}  \nQuero saber os preços`, 'Oi\nQuero saber os preços'],
      ['Oi\n\tSticker \t\nTudo bem?', 'Oi\nTudo bem?']
    ];
    for (const [mensagem, esperado] of cenarios) {
      const r = normalizarEntrada(corpo(mensagem));
      assert.equal(r.responder, true, mensagem);
      assert.equal(r.conversa.mensagem, esperado, mensagem);
    }
  });

  it('rajada só de reações → "reacao"; só de figurinhas → "figurinha"; mistura das duas → "reacao"', () => {
    const cenarios = [
      [`Reação: ${POLEGAR}\nReação: ${CORACAO}`, 'reacao'],
      ['Sticker', 'figurinha'],
      ['  Sticker  ', 'figurinha'],
      ['Sticker\nSticker', 'figurinha'],
      [`Sticker\nReação: ${POLEGAR}`, 'reacao']
    ];
    for (const [mensagem, motivo] of cenarios) {
      const r = normalizarEntrada(corpo(mensagem));
      assert.equal(r.responder, false, mensagem);
      assert.equal(r.motivo_silencio, motivo, mensagem);
      assert.equal(r.conversa.mensagem, '', mensagem);
    }
  });

  it('se o que sobra depois de tirar a reação é só emoji, vale o silêncio de só emoji', () => {
    const r = normalizarEntrada(corpo(`${POLEGAR}\nReação: ${CORACAO}`));
    assert.equal(r.responder, false);
    assert.equal(r.motivo_silencio, 'so_emoji');
  });

  for (const mensagem of ['[AUDIO]', '[IMAGE]', '[VIDEO]', '[DOCUMENT]', '[UNSUPPORTED]', 'Localização: -23.55, -46.63', 'Contato compartilhado']) {
    it(`"${mensagem}" continua indo ao redator (a Bia responde com leveza)`, () => {
      const r = normalizarEntrada(corpo(mensagem));
      assert.equal(r.responder, true);
      assert.equal(r.conversa.mensagem, mensagem);
    });
  }

  const naoSaoReacao = [
    'Reação: boa',
    'Reação: ótima viagem',
    `Minha reação: ${POLEGAR}`,
    `Reação do grupo: ${POLEGAR}`,
    'Reação',
    'Sticker novo?',
    'sticker',
    `Reação: ${POLEGAR.repeat(13)}`
  ];
  for (const mensagem of naoSaoReacao) {
    it(`"${mensagem}" não é reação do WhatsApp: continua sendo texto do cliente`, () => {
      const r = normalizarEntrada(corpo(mensagem));
      assert.equal(r.responder, true);
      assert.equal(r.conversa.mensagem, mensagem);
    });
  }

  it('o histórico não muda: reações antigas continuam nele', () => {
    const { conversa } = normalizarEntrada(corpo('Quero ir em março', {
      historico: [
        { direction: 'inbound', content: `Reação: ${POLEGAR}` },
        { direction: 'outbound', content: 'Oi!' },
        { direction: 'inbound', content: 'Quero ir em março' }
      ]
    }));
    assert.deepEqual(conversa.historico.map((item) => item.texto), [`Reação: ${POLEGAR}`, 'Oi!', 'Quero ir em março']);
  });

  it('mensagem sem reação nem figurinha sai idêntica, inclusive com linha em branco no meio', () => {
    assert.equal(normalizarEntrada(corpo('Oi\n\nTudo bem')).conversa.mensagem, 'Oi\n\nTudo bem');
  });

  // A regex da reação tinha dois "\s*" separados só por um grupo opcional: "Reação:" + milhares de
  // espaços + texto custava tempo quadrático. A linha agora é aparada antes do teste e a regex não
  // tem "\s*" nas pontas. 20 voltas: o pior caso antigo estourava os 300 ms; agora leva poucos ms.
  it('"Reação:" com milhares de espaços e texto depois é texto do cliente e não trava (tempo linear)', () => {
    const linha = `Reação:${' '.repeat(3900)}x`;
    const inicio = Date.now();
    for (let i = 0; i < 20; i++) normalizarEntrada(corpo(linha));
    assert.ok(Date.now() - inicio < 300, 'demorou demais');
    assert.equal(normalizarEntrada(corpo(linha)).responder, true);
  });

  it('reação e figurinha com milhares de espaços nas pontas continuam sendo reação e figurinha', () => {
    const espacos = ' '.repeat(3900);
    assert.equal(normalizarEntrada(corpo(`Reação:${espacos}`)).motivo_silencio, 'reacao');
    assert.equal(normalizarEntrada(corpo(`${espacos}Sticker${espacos}`)).motivo_silencio, 'figurinha');
  });
});

// Robô de operadora respondendo a si mesmo (F-R2). O Conversas manda o histórico JÁ com o lote
// atual no fim; as ocorrências "anteriores" são as que vêm antes dele.
const LACO_ROBO = 'Infelizmente, não compreendi. Vamos tentar mais uma vez?';
const lacoCliente = (texto) => ({ direction: 'inbound', content: texto, type: 'text' });
const lacoBia = (texto) => ({ direction: 'outbound', content: texto, type: 'text' });

describe('normalizarEntrada: laço robô↔robô (F-R2)', () => {
  const laco = (historico, mensagem = LACO_ROBO) => normalizarEntrada({ ...PAYLOAD, mensagem, historico });
  const silenciado = (r) => r.responder === false && r.motivo_silencio === 'mensagem_automatica_repetida';

  it('3ª ocorrência de mensagem longa repetida: silencia e sinaliza o laço (primeira vez)', () => {
    const r = laco([lacoCliente(LACO_ROBO), lacoBia('Oi! Sou a Bia.'), lacoCliente(LACO_ROBO), lacoBia('Posso ajudar?'), lacoCliente(LACO_ROBO)]);
    assert.equal(r.valido, true);
    assert.equal(r.responder, false);
    assert.equal(r.motivo_silencio, 'mensagem_automatica_repetida');
    assert.equal(r.alerta_laco, true);
    assert.equal(r.conversa.mensagem, LACO_ROBO);
  });

  it('4ª e as seguintes: continua silenciando, sem repetir o alerta', () => {
    const quarta = laco([lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoBia('b'), lacoCliente(LACO_ROBO), lacoCliente(LACO_ROBO)]);
    assert.equal(silenciado(quarta), true);
    assert.equal(quarta.alerta_laco, false);
    const quinta = laco([lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoBia('b'), lacoCliente(LACO_ROBO), lacoCliente(LACO_ROBO), lacoCliente(LACO_ROBO)]);
    assert.equal(silenciado(quinta), true);
    assert.equal(quinta.alerta_laco, false);
  });

  // O Conversas ordena o histórico por created_at: o que o cliente escreve enquanto o lote anterior ainda
  // é processado chega ANTES da resposta da Bia a esse lote. O histórico pode então terminar em respostas
  // da Bia (a cauda), e o lote atual é o último item do cliente que casa com a mensagem.
  it('CAUDA de respostas da Bia depois do lote: o humano que repete a pergunta pela 2ª vez continua sendo respondido', () => {
    const pergunta = 'Qual o horário do passeio ao Salar de Uyuni amanhã cedo?';
    const historico = [lacoCliente(pergunta), lacoBia('a'), lacoCliente('Obrigado pela resposta'), lacoBia('b'), lacoCliente(pergunta), lacoBia('c')];
    const r = laco(historico, pergunta);
    assert.equal(r.responder, true);
    assert.equal(r.alerta_laco, false);
  });

  it('CAUDA de respostas da Bia depois do lote: o laço do robô continua sendo detectado', () => {
    const r = laco([lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoBia('b'), lacoCliente(LACO_ROBO), lacoBia('c')]);
    assert.equal(silenciado(r), true);
    const duasRespostas = laco([lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoCliente(LACO_ROBO), lacoBia('b'), lacoBia('c')]);
    assert.equal(silenciado(duasRespostas), true);
  });

  it('CAUDA: só a mensagem do lote conta como atual; uma cópia anterior igual continua sendo uma ocorrência anterior', () => {
    // 2 cópias anteriores verdadeiras + 2 respostas da Bia depois da 1ª: laço (regra inicial), cauda ou não.
    const semCauda = laco([lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoBia('b'), lacoCliente(LACO_ROBO)]);
    const comCauda = laco([lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoBia('b'), lacoCliente(LACO_ROBO), lacoBia('c')]);
    assert.equal(silenciado(semCauda), silenciado(comCauda));
    // 1 cópia anterior verdadeira: responde, cauda ou não.
    assert.equal(laco([lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO)]).responder, true);
    assert.equal(laco([lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoBia('b')]).responder, true);
  });

  it('mensagem curta repetida NÃO silencia ("oi", "?", "alguém aí?", "ok")', () => {
    for (const curta of ['oi', '?', 'alguém aí?', 'ok']) {
      const r = laco([lacoCliente(curta), lacoBia('a'), lacoCliente(curta), lacoBia('b'), lacoCliente(curta)], curta);
      assert.equal(r.responder, true, curta);
      assert.equal(r.alerta_laco, false, curta);
    }
  });

  it('com 2 ocorrências anteriores e nenhuma resposta da Bia NÃO silencia (ainda não é laço sustentado)', () => {
    assert.equal(laco([lacoCliente(LACO_ROBO), lacoCliente(LACO_ROBO), lacoCliente(LACO_ROBO)]).responder, true);
  });

  it('com uma só resposta da Bia depois da primeira ocorrência também NÃO silencia', () => {
    assert.equal(laco([lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoCliente(LACO_ROBO)]).responder, true);
  });

  it('respostas da Bia ANTES da primeira ocorrência não contam', () => {
    assert.equal(laco([lacoBia('a'), lacoBia('b'), lacoCliente(LACO_ROBO), lacoCliente(LACO_ROBO), lacoCliente(LACO_ROBO)]).responder, true);
  });

  it('cliente que repete uma pergunta longa 2 vezes NÃO silencia', () => {
    const pergunta = 'Qual o horário do passeio ao Salar de Uyuni amanhã cedo?';
    const r = laco([lacoCliente(pergunta), lacoBia('a'), lacoCliente(pergunta)], pergunta);
    assert.equal(r.responder, true);
    assert.equal(r.alerta_laco, false);
  });

  it('só mensagens do cliente contam como ocorrência (a Bia repetindo o texto não vale)', () => {
    const r = laco([lacoBia(LACO_ROBO), lacoCliente(LACO_ROBO), lacoBia(LACO_ROBO), lacoBia(LACO_ROBO), lacoCliente(LACO_ROBO)]);
    assert.equal(r.responder, true);
  });

  it('compara sem caixa, sem acento e com espaços colapsados', () => {
    const r = laco([
      lacoCliente('INFELIZMENTE,  NÃO compreendi.   Vamos tentar mais uma vez?'),
      lacoBia('a'),
      lacoCliente('infelizmente, nao compreendi. vamos tentar mais uma vez?'),
      lacoBia('b'),
      lacoCliente(LACO_ROBO)
    ]);
    assert.equal(silenciado(r), true);
  });

  it('o mínimo é 20 caracteres normalizados: 19 não silencia, 20 silencia', () => {
    for (const [texto, esperado] of [['a'.repeat(19), false], ['a'.repeat(20), true]]) {
      const r = laco([lacoCliente(texto), lacoBia('x'), lacoCliente(texto), lacoBia('y'), lacoCliente(texto)], texto);
      assert.equal(silenciado(r), esperado, `${texto.length} caracteres`);
    }
  });

  const LINHA_UM = 'Para resolver sua solicitação acesse o aplicativo da operadora';
  const LINHA_DOIS = 'Digite 1 para falar sobre faturas ou 2 para outros assuntos';

  it('rajada: silencia quando TODAS as linhas já se repetiram com respostas da Bia no meio', () => {
    const historico = [
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS), lacoBia('a'),
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS), lacoBia('b'),
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS)
    ];
    const r = laco(historico, `${LINHA_UM}\n${LINHA_DOIS}`);
    assert.equal(silenciado(r), true);
    assert.equal(r.alerta_laco, true);
  });

  it('rajada silenciada com uma mensagem do cliente logo antes do lote (o lote anterior ficou sem resposta) NÃO alerta', () => {
    const historico = [
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS), lacoBia('a'),
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS), lacoBia('b'),
      lacoCliente(LINHA_UM),
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS)
    ];
    const r = laco(historico, `${LINHA_UM}\n${LINHA_DOIS}`);
    assert.equal(silenciado(r), true);
    assert.equal(r.alerta_laco, false);
  });

  it('rajada com uma linha que ainda não se repetiu NÃO silencia', () => {
    const nova = 'Qual o horário do passeio ao Salar de Uyuni amanhã cedo?';
    const r = laco([lacoCliente(LINHA_UM), lacoBia('a'), lacoCliente(LINHA_UM), lacoBia('b'), lacoCliente(LINHA_UM), lacoCliente(nova)], `${LINHA_UM}\n${nova}`);
    assert.equal(r.responder, true);
  });

  // Numa rajada só contam as linhas com 20 caracteres ou mais; as curtas (item de menu, "ok") são
  // ignoradas: não bastam para silenciar sozinhas e também não impedem o silêncio. Em produção
  // cada rajada de robô respondida mantém o laço, porque o robô responde à Bia.
  it('rajada de robô: linha longa repetida + linha curta de menu ⇒ silencia (a curta é ignorada)', () => {
    const r = laco([lacoCliente(LINHA_UM), lacoBia('a'), lacoCliente(LINHA_UM), lacoBia('b'), lacoCliente(LINHA_UM), lacoCliente('ok')], `${LINHA_UM}\nok`);
    assert.equal(silenciado(r), true);
    assert.equal(r.alerta_laco, true);
  });

  it('rajada de robô com menu: 2 linhas longas repetidas + 2 linhas curtas ⇒ silencia', () => {
    const ciclo = [lacoCliente(LINHA_UM), lacoCliente('1 - Faturas'), lacoCliente(LINHA_DOIS), lacoCliente('2 - Outros assuntos')];
    const r = laco([...ciclo, lacoBia('a'), ...ciclo, lacoBia('b'), ...ciclo], `${LINHA_UM}\n1 - Faturas\n${LINHA_DOIS}\n2 - Outros assuntos`);
    assert.equal(silenciado(r), true);
    assert.equal(r.alerta_laco, true);
  });

  it('rajada de humano: saudação curta + pergunta longa NOVA ⇒ responde', () => {
    const pergunta = 'Qual o horário do passeio ao Salar de Uyuni amanhã cedo?';
    const historico = [lacoCliente(LINHA_UM), lacoBia('a'), lacoCliente(LINHA_UM), lacoBia('b'), lacoCliente('Oi, tudo bem?'), lacoCliente(pergunta)];
    assert.equal(laco(historico, `Oi, tudo bem?\n${pergunta}`).responder, true);
  });

  it('rajada só de linhas curtas ⇒ responde, mesmo repetida na janela inteira e com respostas da Bia', () => {
    const ciclo = [lacoCliente('oi'), lacoCliente('tudo bem?')];
    const historico = [...ciclo, lacoBia('a'), ...ciclo, lacoBia('b'), ...ciclo, ...ciclo, ...ciclo];
    const r = laco(historico, 'oi\ntudo bem?');
    assert.equal(r.responder, true);
    assert.equal(r.alerta_laco, false);
  });

  it('rajada: linha longa repetida só 2 vezes sem resposta da Bia + linha curta ⇒ responde (ainda não é laço)', () => {
    const r = laco([lacoCliente(LINHA_UM), lacoCliente(LINHA_UM), lacoCliente(LINHA_UM), lacoCliente('ok')], `${LINHA_UM}\nok`);
    assert.equal(r.responder, true);
  });

  it('rajada: o corte da linha é 20 caracteres (uma linha NOVA de 19 é ignorada; uma de 20 reprova a rajada)', () => {
    for (const [nova, esperado] of [['n'.repeat(19), true], ['n'.repeat(20), false]]) {
      const historico = [lacoCliente(LINHA_UM), lacoBia('a'), lacoCliente(LINHA_UM), lacoBia('b'), lacoCliente(LINHA_UM), lacoCliente(nova)];
      assert.equal(silenciado(laco(historico, `${LINHA_UM}\n${nova}`)), esperado, `${nova.length} caracteres`);
    }
  });

  it('rajada: a linha longa NOVA reprova a rajada em qualquer posição, com ou sem linhas curtas ao redor', () => {
    const nova = 'Qual o horário do passeio ao Salar de Uyuni amanhã cedo?';
    const anterior = [lacoCliente(LINHA_UM), lacoBia('a'), lacoCliente(LINHA_UM), lacoBia('b')];
    const rajadas = [
      [nova, LINHA_UM],
      [LINHA_UM, nova],
      [LINHA_UM, 'ok', nova],
      ['ok', nova, LINHA_UM, '1 - Faturas']
    ];
    for (const linhas of rajadas) {
      const historico = [...anterior, ...linhas.map((linha) => lacoCliente(linha))];
      assert.equal(laco(historico, linhas.join('\n')).responder, true, linhas.map((linha) => linha.length).join(','));
    }
  });

  it('mensagem de várias linhas que o robô manda inteira (um item só) e repete também silencia', () => {
    const multilinha = `${LINHA_UM}\n${LINHA_DOIS}`;
    const r = laco([lacoCliente(multilinha), lacoBia('a'), lacoCliente(multilinha), lacoBia('b'), lacoCliente(multilinha)], multilinha);
    assert.equal(silenciado(r), true);
    assert.equal(r.alerta_laco, true);
  });

  it('reação no meio do lote não esconde o laço: tira a reação e compara o resto', () => {
    const reacao = `Reação: ${String.fromCodePoint(0x1F44D)}`;
    const historico = [lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoBia('b'), lacoCliente(LACO_ROBO), lacoCliente(reacao)];
    const r = laco(historico, `${LACO_ROBO}\n${reacao}`);
    assert.equal(silenciado(r), true);
    assert.equal(r.alerta_laco, true);
    assert.equal(r.conversa.mensagem, LACO_ROBO);
  });

  it('usa os até 30 itens do payload, não só os 20 que seguem em conversa.historico', () => {
    const ruido = Array.from({ length: 23 }, (_, i) => lacoCliente(`mensagem de ruído de número ${i}`));
    const historico = [lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoBia('b'), ...ruido, lacoCliente(LACO_ROBO)];
    assert.equal(historico.length, 28);
    const r = laco(historico);
    assert.equal(silenciado(r), true);
    assert.equal(r.conversa.historico.length, 20);
  });

  // Laço SUSTENTADO. Com a Bia calada, as respostas dela saem da janela de 30 itens e a regra
  // inicial (2 respostas da Bia depois da 1ª ocorrência) deixava de valer: a Bia voltava a
  // responder 2 vezes a cada ~28 mensagens do robô. Por isso 3 ocorrências anteriores na janela
  // bastam, com ou sem resposta da Bia, e nunca repetem o alerta.
  it('laço sustentado: 3 ou mais ocorrências anteriores silenciam mesmo sem nenhuma resposta da Bia na janela', () => {
    for (const anteriores of [3, 4, 10, 29]) {
      const r = laco(Array(anteriores + 1).fill(lacoCliente(LACO_ROBO)));
      assert.equal(silenciado(r), true, `${anteriores} anteriores`);
      assert.equal(r.alerta_laco, false, `${anteriores} anteriores`);
    }
  });

  it('com 3 ocorrências anteriores e uma só resposta da Bia na janela também silencia, sem alerta', () => {
    const r = laco([lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoCliente(LACO_ROBO), lacoCliente(LACO_ROBO)]);
    assert.equal(silenciado(r), true);
    assert.equal(r.alerta_laco, false);
  });

  it('o mínimo de 20 caracteres vale também no laço sustentado: mensagem curta repetida na janela inteira segue respondida', () => {
    for (const curta of ['oi', '?', 'alguém aí?', 'a'.repeat(19)]) {
      assert.equal(laco(Array(30).fill(lacoCliente(curta)), curta).responder, true, curta);
    }
    assert.equal(silenciado(laco(Array(30).fill(lacoCliente('a'.repeat(20))), 'a'.repeat(20))), true);
  });

  it('só mensagens do cliente contam no laço sustentado (a Bia repetindo o texto não vale)', () => {
    assert.equal(laco([...Array(5).fill(lacoBia(LACO_ROBO)), lacoCliente(LACO_ROBO)]).responder, true);
  });

  // TROCA ACEITA: o cliente humano que manda a MESMA mensagem longa uma 3ª vez (depois de 2
  // respostas da Bia) já é silenciado, com alerta; da 4ª em diante o silêncio se mantém. O alerta
  // único (`alerta_laco`) é o que deixa a equipe olhar a conversa. Em troca, um robô repetindo a
  // mesma mensagem 200 vezes custa 2 respostas da Bia, e não uma volta sim, outra não.
  it('o cliente humano que repete a mesma mensagem longa pela 3ª e pela 4ª vez (com 2 respostas iguais da Bia) é silenciado: troca aceita', () => {
    const pergunta = 'Qual o horário do passeio ao Salar de Uyuni amanhã cedo?';
    const resposta = 'O passeio sai às 7h da manhã, com saída do hotel.';
    const duasRespostas = [lacoCliente(pergunta), lacoBia(resposta), lacoCliente(pergunta), lacoBia(resposta)];
    const terceira = laco([...duasRespostas, lacoCliente(pergunta)], pergunta);
    assert.equal(silenciado(terceira), true);
    assert.equal(terceira.alerta_laco, true);
    const quarta = laco([...duasRespostas, lacoCliente(pergunta), lacoCliente(pergunta)], pergunta);
    assert.equal(silenciado(quarta), true);
    assert.equal(quarta.alerta_laco, false);
  });

  it('rajada sustentada: todas as linhas com 3 ou mais ocorrências anteriores silenciam, sem resposta da Bia e sem alerta', () => {
    const historico = [
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS),
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS),
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS),
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS)
    ];
    const r = laco(historico, `${LINHA_UM}\n${LINHA_DOIS}`);
    assert.equal(silenciado(r), true);
    assert.equal(r.alerta_laco, false);
  });

  it('rajada: um item sustentado (3 anteriores) junto de outro com só 2, sem resposta da Bia, silencia pelo item sustentado, sem alerta (silêncio sustentado)', () => {
    const historico = [
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS),
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS),
      lacoCliente(LINHA_UM),
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS)
    ];
    const r = laco(historico, `${LINHA_UM}\n${LINHA_DOIS}`);
    assert.equal(silenciado(r), true);
    assert.equal(r.alerta_laco, false);
  });

  it('rajada: os dois itens com só 2 ocorrências anteriores e sem resposta da Bia NÃO silencia (ainda não é laço)', () => {
    const historico = [
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS),
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS),
      lacoCliente(LINHA_UM), lacoCliente(LINHA_DOIS)
    ];
    assert.equal(laco(historico, `${LINHA_UM}\n${LINHA_DOIS}`).responder, true);
  });

  it('rajada sustentada: linha curta junto de linha longa repetida é ignorada ⇒ silencia, sem alerta', () => {
    const historico = [
      lacoCliente(LINHA_UM), lacoCliente('ok'),
      lacoCliente(LINHA_UM), lacoCliente('ok'),
      lacoCliente(LINHA_UM), lacoCliente('ok'),
      lacoCliente(LINHA_UM), lacoCliente('ok')
    ];
    const r = laco(historico, `${LINHA_UM}\nok`);
    assert.equal(silenciado(r), true);
    assert.equal(r.alerta_laco, false);
  });

  // Forma REAL do laço no corpus: o robô manda MENSAGENS de várias linhas (cada uma é um item do
  // histórico) e cada lote traz 2 itens, uma mensagem estável (a mesma de sempre) e outra que varia.
  // Uma linha nunca é igual a um item inteiro, então "tudo passa" nunca fecha. Basta UM item do lote
  // (20+ caracteres) que já veio 3 ou mais vezes: só a regra sustentada. O texto não pode ser um pedido
  // explícito de atendimento humano (esse nunca é silenciado pelo laço).
  const ITEM_ESTAVEL = `${LINHA_UM}\n${LINHA_DOIS}\nDigite 3 para ouvir as opções de novo`;
  const itemVariavel = (n) => `Protocolo ${n} registrado para a sua solicitação\nAguarde o retorno em até 24 horas úteis\nObrigado por entrar em contato`;
  const loteDoRobo = (n) => [lacoCliente(ITEM_ESTAVEL), lacoCliente(itemVariavel(n))];
  const mensagemDoLote = (n) => `${ITEM_ESTAVEL}\n${itemVariavel(n)}`;
  const PERGUNTA_NOVA = 'Qual o horário do passeio ao Salar de Uyuni amanhã cedo?\nSomos em 4 pessoas e vamos de carro';

  it('lote real do robô: mensagem estável com 3 cópias anteriores + mensagem variável nova (todas de várias linhas) ⇒ silencia e sinaliza o laço (a Bia respondeu ao lote anterior)', () => {
    const historico = [...loteDoRobo(1), lacoBia('a'), ...loteDoRobo(2), lacoBia('b'), ...loteDoRobo(3), lacoBia('c'), ...loteDoRobo(4)];
    const r = laco(historico, mensagemDoLote(4));
    assert.equal(silenciado(r), true);
    assert.equal(r.alerta_laco, true);
    assert.equal(r.conversa.mensagem, mensagemDoLote(4));
  });

  it('lote real do robô: com 3, 4 ou 9 cópias anteriores e nenhuma resposta da Bia na janela também silencia, sem alerta (o lote anterior ficou sem resposta)', () => {
    for (const copias of [3, 4, 9]) {
      const historico = [...Array.from({ length: copias }, (_, i) => loteDoRobo(i + 1)).flat(), ...loteDoRobo(copias + 1)];
      const r = laco(historico, mensagemDoLote(copias + 1));
      assert.equal(silenciado(r), true, `${copias} cópias`);
      assert.equal(r.alerta_laco, false, `${copias} cópias`);
    }
  });

  // ALERTA: uma regra só, sem estado. `alerta_laco` é true quando o laço silencia e o item logo ANTES do
  // lote é uma resposta da Bia: ela respondeu ao lote anterior e agora se cala (transição respondido →
  // silenciado). Com o lote anterior também sem resposta (silêncio sustentado) não há alerta; um robô que
  // volta a ser respondido alerta de novo na próxima transição, então o total é limitado pelas respostas da Bia.
  it('ALERTA: respondido → silenciado alerta uma vez; silenciado → silenciado não; robô que volta a ser respondido alerta de novo', () => {
    const conversa = [];
    const passo = (texto) => {
      conversa.push(lacoCliente(texto));
      const r = laco(conversa.slice(-30), texto);
      if (r.responder) conversa.push(lacoBia('Resposta da assistente virtual, com texto longo o bastante.'));
      return [r.responder, r.alerta_laco];
    };
    const nova1 = 'Quero saber o preço do passeio ao Salar de Uyuni para 4 pessoas';
    const nova2 = 'E o passeio às lagunas altiplânicas, qual é o horário de saída?';
    const sequencia = [LACO_ROBO, LACO_ROBO, LACO_ROBO, LACO_ROBO, nova1, LACO_ROBO, LACO_ROBO, nova2, LACO_ROBO].map(passo);
    assert.deepEqual(sequencia, [
      [true, false], [true, false],
      [false, true],
      [false, false],
      [true, false],
      [false, true],
      [false, false],
      [true, false],
      [false, true]
    ]);
  });

  it('ALERTA no caminho do item: só quando o item logo antes do lote é uma resposta da Bia, com qualquer número de cópias', () => {
    for (const copias of [3, 4, 9]) {
      const anteriores = Array.from({ length: copias }, (_, i) => [...loteDoRobo(i + 1), lacoBia(`resposta ${i}`)]).flat();
      const r = laco([...anteriores, ...loteDoRobo(copias + 1)], mensagemDoLote(copias + 1));
      assert.equal(silenciado(r), true, `${copias} cópias`);
      assert.equal(r.alerta_laco, true, `${copias} cópias, resposta da Bia logo antes do lote`);
    }
  });

  it('ALERTA: uma resposta da Bia DEPOIS do lote (cauda) não conta; vale o item logo antes do lote', () => {
    const base = [...loteDoRobo(1), lacoBia('a'), ...loteDoRobo(2), lacoBia('b'), ...loteDoRobo(3)];
    const comRespostaAntes = laco([...base, lacoBia('c'), ...loteDoRobo(4)], mensagemDoLote(4));
    assert.equal(silenciado(comRespostaAntes), true);
    assert.equal(comRespostaAntes.alerta_laco, true);
    const soNaCauda = laco([...base, ...loteDoRobo(4), lacoBia('c')], mensagemDoLote(4));
    assert.equal(silenciado(soNaCauda), true);
    assert.equal(soNaCauda.alerta_laco, false);
  });

  // Pedido explícito de atendimento humano nunca é silenciado pelo laço: um cliente que repete "quero falar
  // com um atendente" tem de chegar ao handoff. LIMITE ACEITO: o menu de um robô que diz "falar com um
  // atendente" também passa (vai ao handoff em vez de ser silenciado).
  it('pedido explícito de atendimento humano repetido NÃO é silenciado pelo laço (regra inicial, sustentada nem item do lote)', () => {
    const pedido = 'Quero falar com um atendente, por favor, preciso de ajuda com a minha reserva';
    assert.equal(detectarPedidoHumano(pedido).explicito, true);
    const inicial = laco([lacoCliente(pedido), lacoBia('a'), lacoCliente(pedido), lacoBia('b'), lacoCliente(pedido)], pedido);
    const sustentado = laco(Array(6).fill(lacoCliente(pedido)), pedido);
    const lote = laco([...Array(4).fill(lacoCliente(pedido)), lacoCliente('Obrigado, aguardo')], `${pedido}\nObrigado, aguardo`);
    for (const r of [inicial, sustentado, lote]) {
      assert.equal(r.responder, true);
      assert.equal(r.motivo_silencio, null);
      assert.equal(r.alerta_laco, false);
    }
  });

  it('menu de robô que oferece "falar com um atendente" também é exceção ao silêncio (limite aceito)', () => {
    const menu = 'Digite 3 para falar com um atendente da operadora';
    assert.equal(laco([lacoCliente(menu), lacoBia('a'), lacoCliente(menu), lacoBia('b'), lacoCliente(menu)], menu).responder, true);
  });

  it('a posição da mensagem estável no lote não importa, nem uma mensagem curta no meio', () => {
    const anteriores = [...loteDoRobo(1), ...loteDoRobo(2), ...loteDoRobo(3)];
    const variavel = itemVariavel(4);
    const lotes = [[ITEM_ESTAVEL, variavel], [variavel, ITEM_ESTAVEL], [ITEM_ESTAVEL, 'ok', variavel], [variavel, 'ok', ITEM_ESTAVEL]];
    for (const itens of lotes) {
      const r = laco([...anteriores, ...itens.map((item) => lacoCliente(item))], itens.join('\n'));
      assert.equal(silenciado(r), true, itens.map((item) => item.length).join(','));
    }
  });

  it('com só 2 cópias anteriores da mensagem estável (mesmo com 2 respostas da Bia) + mensagem variável NÃO silencia: "algum item" vale só para a regra sustentada', () => {
    const historico = [...loteDoRobo(1), lacoBia('a'), ...loteDoRobo(2), lacoBia('b'), ...loteDoRobo(3)];
    const r = laco(historico, mensagemDoLote(3));
    assert.equal(r.responder, true);
    assert.equal(r.alerta_laco, false);
  });

  it('o mínimo de 20 caracteres vale por item do lote: item repetido de 19 não conta, de 20 conta', () => {
    for (const [texto, esperado] of [['a'.repeat(19), false], ['a'.repeat(20), true]]) {
      const historico = [lacoCliente(texto), lacoCliente(texto), lacoCliente(texto), lacoCliente(texto), lacoCliente(itemVariavel(1))];
      assert.equal(silenciado(laco(historico, `${texto}\n${itemVariavel(1)}`)), esperado, `${texto.length} caracteres`);
    }
  });

  it('as cópias dentro do próprio lote não contam como ocorrências anteriores', () => {
    const historico = [lacoCliente(ITEM_ESTAVEL), lacoBia('a'), lacoCliente(ITEM_ESTAVEL), lacoCliente(ITEM_ESTAVEL), lacoCliente(itemVariavel(1))];
    const r = laco(historico, `${ITEM_ESTAVEL}\n${ITEM_ESTAVEL}\n${itemVariavel(1)}`);
    assert.equal(r.responder, true);
  });

  it('o item é comparado inteiro, sem caixa, sem acento e com espaços colapsados', () => {
    const variantes = [ITEM_ESTAVEL.toUpperCase(), ITEM_ESTAVEL.normalize('NFD'), ITEM_ESTAVEL.replace(/\n/g, '\n  ')];
    const anteriores = variantes.flatMap((variante, i) => [lacoCliente(variante), lacoCliente(itemVariavel(i + 1))]);
    const r = laco([...anteriores, ...loteDoRobo(9)], mensagemDoLote(9));
    assert.equal(silenciado(r), true);
  });

  it('lote humano: saudação curta + pergunta longa NOVA de várias linhas, sem nada repetido 3 vezes ⇒ responde', () => {
    const historico = [...loteDoRobo(1), lacoBia('a'), ...loteDoRobo(2), lacoBia('b'), lacoCliente('Oi, tudo bem?'), lacoCliente(PERGUNTA_NOVA)];
    const r = laco(historico, `Oi, tudo bem?\n${PERGUNTA_NOVA}`);
    assert.equal(r.responder, true);
    assert.equal(r.alerta_laco, false);
  });

  it('lote humano: a mensagem do robô repetida 4 vezes só no HISTÓRICO (fora do lote) não silencia quem escreve algo novo', () => {
    const historico = [...loteDoRobo(1), ...loteDoRobo(2), ...loteDoRobo(3), ...loteDoRobo(4), lacoBia('a'), lacoCliente('Oi, tudo bem?'), lacoCliente(PERGUNTA_NOVA)];
    assert.equal(laco(historico, `Oi, tudo bem?\n${PERGUNTA_NOVA}`).responder, true);
  });

  // TROCA ACEITA: um lote humano que inclui uma mensagem longa já enviada 3 ou mais vezes é silenciado
  // mesmo com texto novo ao lado. A equipe é avisada na transição respondido → silenciado (a resposta
  // da Bia logo antes do lote); com o lote anterior também sem resposta não há novo alerta.
  it('lote humano com uma mensagem longa já enviada 3 vezes + texto novo ao lado é silenciado e a equipe é avisada; da 4ª em diante sem novo alerta: troca aceita', () => {
    const novo = 'Pode ser também no sábado?\nObrigado!';
    const tres = [lacoCliente(PERGUNTA_NOVA), lacoBia('a'), lacoCliente(PERGUNTA_NOVA), lacoBia('b'), lacoCliente(PERGUNTA_NOVA), lacoBia('c')];
    const primeira = laco([...tres, lacoCliente(PERGUNTA_NOVA), lacoCliente(novo)], `${PERGUNTA_NOVA}\n${novo}`);
    assert.equal(silenciado(primeira), true);
    assert.equal(primeira.alerta_laco, true);
    const segunda = laco([...tres, lacoCliente(PERGUNTA_NOVA), lacoCliente(novo), lacoCliente(PERGUNTA_NOVA), lacoCliente(novo)], `${PERGUNTA_NOVA}\n${novo}`);
    assert.equal(silenciado(segunda), true);
    assert.equal(segunda.alerta_laco, false);
  });

  function simularLotes(loteDaVolta, voltas) {
    const conversa = [];
    let respostas = 0;
    let alertas = 0;
    for (let i = 1; i <= voltas; i++) {
      const { itens, mensagem } = loteDaVolta(i);
      conversa.push(...itens.map((item) => lacoCliente(item)));
      const r = laco(conversa.slice(-30), mensagem);
      if (r.alerta_laco) alertas += 1;
      if (r.responder) {
        respostas += 1;
        conversa.push(lacoBia(`Resposta ${respostas} da assistente virtual, com texto longo o bastante.`));
      }
    }
    return { respostas, alertas };
  }

  it('simulação com a forma real do laço (lotes de 2 mensagens de várias linhas, 200 voltas) → a Bia responde só 3 vezes e há 1 único alerta, na transição respondido → silenciado', () => {
    const real = (i) => ({ itens: [ITEM_ESTAVEL, itemVariavel(i)], mensagem: mensagemDoLote(i) });
    assert.deepEqual(simularLotes(real, 200), { respostas: 3, alertas: 1 });
  });

  it('simulação de laço que muda de forma (a mensagem estável sozinha 3 vezes, depois junto de uma variável) → 2 respostas e 1 alerta: a Bia já estava calada na mudança', () => {
    const muda = (i) => (i <= 3
      ? { itens: [ITEM_ESTAVEL], mensagem: ITEM_ESTAVEL }
      : { itens: [ITEM_ESTAVEL, itemVariavel(i)], mensagem: mensagemDoLote(i) });
    assert.deepEqual(simularLotes(muda, 200), { respostas: 2, alertas: 1 });
  });

  // Simulação: o Conversas manda os últimos 30 itens, e a Bia só acrescenta uma resposta quando
  // normalizarEntrada manda responder.
  function simularRobo(mensagensDoRobo, voltas) {
    const conversa = [];
    let respostas = 0;
    let alertas = 0;
    for (let i = 0; i < voltas; i++) {
      const texto = mensagensDoRobo[i % mensagensDoRobo.length];
      conversa.push(lacoCliente(texto));
      const r = laco(conversa.slice(-30), texto);
      if (r.alerta_laco) alertas += 1;
      if (r.responder) {
        respostas += 1;
        conversa.push(lacoBia(`Resposta ${respostas} da assistente virtual, com texto longo o bastante.`));
      }
    }
    return { respostas, alertas };
  }

  it('simulação: robô repetindo a mesma mensagem 200 vezes → a Bia responde só as 2 primeiras e há 1 único alerta', () => {
    assert.deepEqual(simularRobo([LACO_ROBO], 200), { respostas: 2, alertas: 1 });
  });

  it('simulação: robô alternando 2 mensagens por 200 voltas → 4 respostas no começo e 1 alerta (a 2ª mensagem já é silenciada com a 1ª sem resposta logo antes)', () => {
    assert.deepEqual(simularRobo([LACO_ROBO, 'Para resolver sua solicitação acesse o aplicativo da operadora.'], 200), { respostas: 4, alertas: 1 });
  });

  it('alerta_laco é sempre boolean e só é true quando o laço silencia logo depois de uma resposta da Bia', () => {
    const resultados = [
      ['resposta normal', normalizarEntrada(PAYLOAD), false],
      ['payload inválido', normalizarEntrada(null), false],
      ['só emoji', normalizarEntrada({ ...PAYLOAD, mensagem: POLEGAR_PELE }), false],
      ['mensagem vazia', normalizarEntrada({ ...PAYLOAD, mensagem: '' }), false],
      ['reação', normalizarEntrada({ ...PAYLOAD, mensagem: `Reação: ${POLEGAR_PELE}` }), false],
      ['laço, 3ª ocorrência (resposta da Bia logo antes)', laco([lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoBia('b'), lacoCliente(LACO_ROBO)]), true],
      ['laço, 4ª ocorrência (lote anterior sem resposta)', laco([lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoBia('b'), lacoCliente(LACO_ROBO), lacoCliente(LACO_ROBO)]), false],
      ['laço por item, resposta da Bia logo antes', laco([...loteDoRobo(1), lacoBia('a'), ...loteDoRobo(2), lacoBia('b'), ...loteDoRobo(3), lacoBia('c'), ...loteDoRobo(4)], mensagemDoLote(4)), true],
      ['laço por item, lote anterior sem resposta', laco([...loteDoRobo(1), ...loteDoRobo(2), ...loteDoRobo(3), ...loteDoRobo(4), ...loteDoRobo(5)], mensagemDoLote(5)), false],
      ['mensagem respondida logo depois de uma resposta da Bia', laco([lacoCliente('oi'), lacoBia('a'), lacoCliente('oi')], 'oi'), false]
    ];
    for (const [rotulo, r, esperado] of resultados) {
      assert.equal(r.alerta_laco, esperado, rotulo);
    }
  });
});

// Fonte ÚNICA do corte "histórico sem o lote atual": normalizarEntrada, o nó 01 do workflow e o harness
// (prompts_e_corpo.mjs) chamam esta mesma função. O Conversas ordena o histórico por created_at, então a
// resposta da Bia ao lote anterior pode vir DEPOIS do lote atual (a cauda); ela fica em `anteriores`.
describe('separarLoteAtual: o lote atual no histórico', () => {
  const itens = (...pares) => pares.map(([papel, texto]) => ({ papel, texto }));
  const textos = (lista) => lista.map((item) => item.texto);
  const POLEGAR = String.fromCodePoint(0x1F44D);
  const REACAO = `Reação: ${POLEGAR}`;

  it('tira os itens finais do cliente que juntos (com quebra de linha) formam a mensagem', () => {
    const r = separarLoteAtual(itens(['atendimento', 'oi'], ['cliente', 'somos 4'], ['cliente', 'sendo 2 crianças']), 'somos 4\nsendo 2 crianças');
    assert.deepEqual(textos(r.anteriores), ['oi']);
    assert.deepEqual(textos(r.itensDoLote), ['somos 4', 'sendo 2 crianças']);
    assert.equal(r.antesDoLote.texto, 'oi');
  });

  it('mantém a mensagem anterior do cliente que ficou sem resposta', () => {
    const r = separarLoteAtual(itens(['cliente', 'pergunta antiga'], ['cliente', 'mensagem nova']), 'mensagem nova');
    assert.deepEqual(textos(r.anteriores), ['pergunta antiga']);
    assert.deepEqual(textos(r.itensDoLote), ['mensagem nova']);
    assert.equal(r.antesDoLote.texto, 'pergunta antiga');
  });

  it('para no primeiro item que não casa, sem olhar mais atrás', () => {
    const r = separarLoteAtual(itens(['cliente', 'a'], ['atendimento', 'resposta'], ['cliente', 'b']), 'b');
    assert.deepEqual(textos(r.anteriores), ['a', 'resposta']);
    assert.equal(r.antesDoLote.papel, 'atendimento');
  });

  it('ignora espaços no fim da mensagem e aceita histórico vazio, ausente ou mensagem que não é texto', () => {
    assert.deepEqual(separarLoteAtual(itens(['cliente', 'oi']), 'oi   \n').anteriores, []);
    for (const historico of [[], undefined, null]) {
      const r = separarLoteAtual(historico, 'oi');
      assert.deepEqual(r, { anteriores: [], itensDoLote: [], antesDoLote: null });
    }
    const intacto = itens(['cliente', 'oi']);
    assert.deepEqual(separarLoteAtual(intacto, 12).anteriores, intacto);
  });

  it('item de mais de 2000 caracteres chega ao histórico só com o começo: sai quando fecha a mensagem', () => {
    const longa = `Quero saber tudo ${'x'.repeat(2500)}`;
    const cortado = longa.slice(0, 2000).trim();
    assert.deepEqual(separarLoteAtual(itens(['atendimento', 'oi'], ['cliente', cortado]), longa).anteriores, itens(['atendimento', 'oi']));
    assert.deepEqual(separarLoteAtual(itens(['cliente', 'curta'], ['cliente', cortado]), `curta\n${longa}`).anteriores, []);
    const curto = itens(['cliente', 'oi']);
    assert.deepEqual(separarLoteAtual(curto, `oi, tudo bem? ${'x'.repeat(3000)}`).anteriores, curto);
  });

  it('CAUDA: respostas da Bia gravadas depois do lote ficam em `anteriores`, e o lote é achado antes delas', () => {
    const historico = itens(['cliente', 'M'], ['atendimento', 'r1'], ['cliente', 'x'], ['cliente', 'M'], ['atendimento', 'r2'], ['atendimento', 'r3']);
    const r = separarLoteAtual(historico, 'M');
    assert.deepEqual(textos(r.anteriores), ['M', 'r1', 'x', 'r2', 'r3']);
    assert.deepEqual(textos(r.itensDoLote), ['M']);
    assert.deepEqual(r.antesDoLote, { papel: 'cliente', texto: 'x' });
  });

  it('CAUDA com lote de vários itens', () => {
    const r = separarLoteAtual(itens(['atendimento', 'oi'], ['cliente', 'a'], ['cliente', 'b'], ['atendimento', 'r']), 'a\nb');
    assert.deepEqual(textos(r.anteriores), ['oi', 'r']);
    assert.deepEqual(textos(r.itensDoLote), ['a', 'b']);
    assert.equal(r.antesDoLote.texto, 'oi');
  });

  it('sem item do cliente que case com a mensagem, nada sai (histórico intacto, na ordem) e o item antes do lote é o último do histórico', () => {
    const historico = itens(['cliente', 'x'], ['atendimento', 'y']);
    const r = separarLoteAtual(historico, 'z');
    assert.deepEqual(r.anteriores, historico);
    assert.deepEqual(r.itensDoLote, []);
    assert.deepEqual(r.antesDoLote, { papel: 'atendimento', texto: 'y' });
    const soBia = itens(['atendimento', 'a'], ['atendimento', 'b']);
    assert.deepEqual(separarLoteAtual(soBia, 'olá').anteriores, soBia);
  });

  it('reação e figurinha NA FRONTEIRA do lote saem junto com ele (o texto do lote vem antes delas)', () => {
    const historico = itens(['atendimento', 'intro'], ['cliente', 'quero saber dos passeios'], ['cliente', REACAO]);
    const r = separarLoteAtual(historico, 'quero saber dos passeios');
    assert.deepEqual(textos(r.anteriores), ['intro']);
    assert.deepEqual(textos(r.itensDoLote), ['quero saber dos passeios']);
    assert.equal(r.antesDoLote.texto, 'intro');
    assert.deepEqual(separarLoteAtual(itens(['cliente', 'texto'], ['cliente', 'Sticker']), 'texto').anteriores, []);
    assert.deepEqual(separarLoteAtual(itens(['cliente', 'a'], ['cliente', REACAO], ['cliente', 'b']), 'a\nb').anteriores, []);
  });

  it('o corte é o mesmo com a mensagem COM ou SEM as linhas de reação', () => {
    const historico = itens(['atendimento', 'intro'], ['cliente', 'a'], ['cliente', REACAO], ['cliente', 'b'], ['cliente', 'Sticker']);
    const sem = separarLoteAtual(historico, 'a\nb');
    const com = separarLoteAtual(historico, `a\n${REACAO}\nb\nSticker`);
    assert.deepEqual(com, sem);
    assert.deepEqual(textos(sem.anteriores), ['intro']);
  });

  it('reação ANTES do lote (já processada) continua no histórico, como sempre', () => {
    const r = separarLoteAtual(itens(['atendimento', 'x'], ['cliente', REACAO], ['cliente', 'texto']), 'texto');
    assert.deepEqual(textos(r.anteriores), ['x', REACAO]);
    assert.equal(r.antesDoLote.texto, REACAO);
  });

  it('reação sem nenhum texto do lote antes dela não sai: volta ao histórico', () => {
    const historico = itens(['cliente', 'textoA'], ['cliente', REACAO]);
    const r = separarLoteAtual(historico, 'zzz');
    assert.deepEqual(r.anteriores, historico);
    assert.deepEqual(r.itensDoLote, []);
  });

  it('não altera o histórico recebido', () => {
    const historico = itens(['cliente', 'M'], ['atendimento', 'r'], ['cliente', 'M'], ['atendimento', 'r2']);
    const copia = JSON.parse(JSON.stringify(historico));
    separarLoteAtual(historico, 'M');
    assert.deepEqual(historico, copia);
  });
});

describe('normalizarEntrada: texto de fronteira não confiável', () => {
  it('remove caracteres de controle (NUL quebra o PostgreSQL e o CRM)', () => {
    const r = normalizarEntrada({ ...PAYLOAD, nome: 'Ma\u0000ria', mensagem: 'Oi\u0000 tudo\u0007 bem' });
    assert.equal(r.conversa.nome, 'Maria');
    assert.equal(r.conversa.mensagem, 'Oi tudo bem');
  });

  it('preserva quebras de linha da mensagem (lote de várias mensagens do cliente)', () => {
    assert.equal(normalizarEntrada({ ...PAYLOAD, mensagem: 'linha 1\nlinha 2' }).conversa.mensagem, 'linha 1\nlinha 2');
  });

  it('limita a mensagem a 4000 caracteres mantendo o final (o mais recente)', () => {
    const { conversa } = normalizarEntrada({ ...PAYLOAD, mensagem: `${'a'.repeat(4500)}FIM` });
    assert.equal(conversa.mensagem.length, 4000);
    assert.ok(conversa.mensagem.endsWith('FIM'));
  });

  it('limita cada texto do histórico a 2000 e o nome a 200 caracteres', () => {
    const { conversa } = normalizarEntrada({
      ...PAYLOAD,
      nome: 'N'.repeat(500),
      historico: [{ direction: 'inbound', content: 'h'.repeat(5000) }]
    });
    assert.equal(conversa.nome.length, 200);
    assert.equal(conversa.historico[0].texto.length, 2000);
  });

  it('não converte objetos em "[object Object]"', () => {
    const r = normalizarEntrada({ ...PAYLOAD, nome: { x: 1 }, mensagem: { y: 2 } });
    assert.equal(r.conversa.nome, '');
    assert.equal(r.conversa.mensagem, '');
  });
});

describe('detectarPedidoHumano: pedidos explícitos que têm de continuar valendo', () => {
  const verdadeiros = [
    // exemplos do plano
    ['quero falar com um atendente', 'falar com um atendente'],
    // mensagens reais de produção
    ['Me encaminhe para o humano', 'me encaminhe para o humano'],
    ['Atendimento humano', 'atendimento humano'],
    ['Aguardo atendimento humano', 'atendimento humano'],
    ['Quero atendimento humano por favor', 'atendimento humano'],
    ['Se possível, gostaria de falar com um humano.', 'falar com um humano'],
    ['Falar com humano', 'falar com humano'],
    ['Posso falar com um atendente humano', 'falar com um atendente'],
    ['Sim\nEu quero ver os roteiros\nOu falar com um humano', 'falar com um humano'],
    ['quero falar com a Julia', 'falar com a julia'],
    ['me transfere pra um atendente', 'me transfere pra um atendente'],
    // outras formas de pedir (cada uma exercita uma das 6 regras)
    ['preciso de um atendente', 'preciso de um atendente'],
    ['Prefiro um humano', 'prefiro um humano'],
    ['gostaria de falar com alguém', 'falar com alguem'],
    ['quero falar com uma pessoa', 'falar com uma pessoa'],
    ['tem algum atendente disponível?', 'tem algum atendente disponivel'],
    ['pode chamar a Julia?', 'pode chamar a julia'],
    ['chama o gerente', 'chama o gerente'],
    ['chame a Julia por favor', 'chame a julia'],
    ['pode chamar um atendente', 'pode chamar um atendente'],
    ['Atendente', 'atendente'],
    ['humano por favor', 'humano por favor'],
    ['  Um atendente por favor!  ', 'um atendente por favor!'],
    ['PRECISO DE UM RESPONSÁVEL', 'preciso de um responsavel']
  ];
  for (const [mensagem, evidencia] of verdadeiros) {
    it(`"${mensagem.replace(/\n/g, '\\n')}" → explícito`, () => {
      const r = detectarPedidoHumano(mensagem);
      assert.equal(r.explicito, true);
      assert.equal(r.evidencia, evidencia);
    });
  }

  it('ignora emojis e acentos ao procurar o pedido', () => {
    assert.equal(detectarPedidoHumano(`quero falar com um atendente ${POLEGAR_PELE}`).explicito, true);
    // "Não," com vírgula não é a negação "não quero …": a pessoa respondeu "não" e pediu atendente.
    const r = detectarPedidoHumano('Não, quero falar com a atendente');
    assert.equal(r.explicito, true);
    assert.equal(r.evidencia, 'falar com a atendente');
  });
});

describe('detectarPedidoHumano: falsos positivos da produção que NÃO podem virar handoff', () => {
  // Desvio deliberado da referência (nó "Detectar pedido humano direto" do VMQw…): nomes e
  // substantivos comuns que apareciam como "alvo" disparavam a fila humana sem o cliente pedir.
  const falsos = [
    'Julia', // resposta a "qual é o seu nome?"
    'julia!',
    'Minha esposa se chama Julia',
    'Como se chama o passeio que a equipe faz?',
    'me passa o valor por pessoa',
    'Preciso de alguém que fale português no passeio?',
    'como se chama o gerente do hotel?',
    // "chamar de …" é o cliente dizendo como quer ser chamado, não pedindo que chamem alguém
    'Me chama de Julia',
    'Me chame de Julia',
    'Chama de Julia mesmo',
    'Pode chamar de Julia',
    'pode me chamar de Julia'
  ];
  for (const mensagem of falsos) {
    it(`"${mensagem}" → não é pedido`, () => {
      assert.deepEqual(detectarPedidoHumano(mensagem), { explicito: false, evidencia: '' });
    });
  }

  it('mensagens comuns da triagem não disparam', () => {
    for (const mensagem of ['Oi, tudo bem?', 'Quanto custa o passeio?', 'Quero ver os roteiros', 'quero ir ao Atacama em março', '2 adultos e 1 criança']) {
      assert.equal(detectarPedidoHumano(mensagem).explicito, false, mensagem);
    }
  });
});

describe('detectarPedidoHumano: terceiros (falar com alguém de FORA da empresa não é pedido)', () => {
  // A regra "falar/conversar com …" usa a lista ampla de alvos (pessoa, alguém, equipe…). Sem
  // olhar o que vem depois, "falar com a equipe do hotel" abria a fila humana sem o cliente pedir
  // atendimento. O alvo seguido de quem indicou, família, hotel, pousada ou "da minha empresa"
  // aponta para fora da empresa.
  const terceiros = [
    // os quatro casos da revisão
    'quero falar com a pessoa que me indicou',
    'vou conversar com alguém da família antes',
    'preciso falar com a equipe do hotel',
    'vou falar com o responsável do hotel',
    // quem indicou, recomendou, convidou ou acompanha
    'quero falar com a pessoa que me recomendou',
    'vou falar com o gerente que nos indicou',
    'preciso falar com alguém que vai comigo na viagem',
    'vou conversar com a pessoa indicada pelo meu amigo',
    // família e amigos
    'preciso falar com alguém da minha família',
    'vou conversar com o responsável do meu marido',
    // hospedagem
    'vou falar com o dono da pousada',
    'quero falar com alguém do hostel',
    'preciso falar com o gerente do hotel onde vou ficar',
    // "da minha empresa/agência": o cliente é de outra empresa
    'vou falar com o responsável da minha empresa',
    'vou falar com o gerente da minha agência',
    // as outras regras que terminam num alvo recebem a mesma proteção
    'preciso de um responsável do hotel',
    'me passa o contato do gerente do hotel',
    'chama alguém da família'
  ];
  for (const mensagem of terceiros) {
    it(`"${mensagem}" → não é pedido`, () => {
      assert.deepEqual(detectarPedidoHumano(mensagem), { explicito: false, evidencia: '' });
    });
  }

  // Mesma estrutura, mas a pessoa é da empresa (ou o qualificador não a tira dela): continua pedido.
  const daEmpresa = [
    ['preciso falar com alguém da equipe', 'falar com alguem'],
    ['quero falar com um responsável da agência', 'falar com um responsavel'],
    ['quero falar com o responsável do meu pacote', 'falar com o responsavel'],
    ['falar com alguém do atendimento', 'falar com alguem'],
    ['quero falar com um atendente sobre o hotel', 'falar com um atendente'],
    ['preciso falar com alguém sobre a minha reserva no hotel', 'falar com alguem'],
    ['quero falar com um atendente que me atendeu ontem', 'falar com um atendente'],
    ['Sou da empresa Rota Sul Viagens e quero falar com o responsável comercial sobre uma parceria', 'falar com o responsavel']
  ];
  for (const [mensagem, evidencia] of daEmpresa) {
    it(`"${mensagem}" → continua sendo pedido`, () => {
      assert.deepEqual(detectarPedidoHumano(mensagem), { explicito: true, evidencia });
    });
  }
});

describe('detectarPedidoHumano: pedidos que a regra antiga deixava passar', () => {
  const novos = [
    ['chama alguém pra mim', 'chama alguem'],
    ['tem alguém aí?', 'tem alguem ai'],
    ['preciso de ajuda de uma pessoa de verdade', 'preciso de ajuda de uma pessoa de verdade'],
    ['Chame alguém, por favor', 'chame alguem'],
    ['pode chamar uma pessoa?', 'pode chamar uma pessoa'],
    ['há alguém aí?', 'ha alguem ai'],
    ['tem alguém aí que possa me ajudar', 'tem alguem ai'],
    ['tem alguém para me atender?', 'tem alguem para me atender'],
    ['tem alguém pra me atender?', 'tem alguem pra me atender'],
    ['quero uma pessoa de verdade', 'quero uma pessoa de verdade'],
    ['preciso de uma pessoa real', 'preciso de uma pessoa real'],
    ['gostaria de ajuda de uma pessoa de verdade', 'gostaria de ajuda de uma pessoa de verdade'],
    ['não quero robô, quero gente de verdade', 'quero gente de verdade']
  ];
  for (const [mensagem, evidencia] of novos) {
    it(`"${mensagem}" → pedido`, () => {
      assert.deepEqual(detectarPedidoHumano(mensagem), { explicito: true, evidencia });
    });
  }

  // As frases vizinhas que NÃO são pedido: perguntar se é uma pessoa não é pedir uma pessoa, e
  // "alguém disponível" costuma ser sobre o passeio.
  const continuamFalsos = [
    'você é uma pessoa de verdade?',
    'preciso saber se é uma pessoa de verdade',
    'isso chama a atenção de alguém?',
    'como se chama alguém que faz esse passeio?',
    'tem alguém disponível para o passeio de sábado?',
    'vai alguém da equipe junto no passeio ou só o guia?',
    'alguém vai me responder?',
    'não preciso de uma pessoa de verdade',
    'não chama alguém'
  ];
  for (const mensagem of continuamFalsos) {
    it(`"${mensagem}" → não é pedido`, () => {
      assert.deepEqual(detectarPedidoHumano(mensagem), { explicito: false, evidencia: '' });
    });
  }
});

describe('detectarPedidoHumano: negação', () => {
  it('"não quero falar com atendente" → não é pedido', () => {
    assert.equal(detectarPedidoHumano('não quero falar com atendente').explicito, false);
  });

  it('negações com preciso/prefiro/nem também recusam', () => {
    for (const mensagem of ['nao preciso de atendente', 'nem quero falar com humano', 'não prefiro um humano', 'não quero um atendente']) {
      assert.equal(detectarPedidoHumano(mensagem).explicito, false, mensagem);
    }
  });

  it('recusa seguida de um pedido de verdade no mesmo texto vale como pedido', () => {
    const r = detectarPedidoHumano('não quero falar com atendente, quero falar com um humano');
    assert.equal(r.explicito, true);
    assert.equal(r.evidencia, 'falar com um humano');
  });
});

describe('detectarPedidoHumano: entradas estranhas', () => {
  it('entrada que não é texto → sem pedido, sem exceção', () => {
    for (const valor of [undefined, null, 42, {}, [], true]) {
      assert.deepEqual(detectarPedidoHumano(valor), { explicito: false, evidencia: '' });
    }
  });

  it('texto vazio ou só emoji → sem pedido', () => {
    assert.equal(detectarPedidoHumano('').explicito, false);
    assert.equal(detectarPedidoHumano(POLEGAR_PELE).explicito, false);
  });

  it('mensagem enorme não trava (regras sem backtracking explosivo)', () => {
    const inicio = Date.now();
    detectarPedidoHumano(`${'me passa '.repeat(2000)}x`);
    detectarPedidoHumano(`${'quero '.repeat(3000)}x`);
    assert.ok(Date.now() - inicio < 1500, 'demorou demais');
  });
});

registrarTestesDeCompatibilidade({
  arquivo: 'entrada.js',
  api: ['normalizarEntrada', 'detectarPedidoHumano', 'separarLoteAtual'],
  amostras: [
    (api) => api.normalizarEntrada(PAYLOAD),
    (api) => api.separarLoteAtual([{ papel: 'cliente', texto: 'M' }, { papel: 'atendimento', texto: 'r' }, { papel: 'cliente', texto: 'M' }, { papel: 'atendimento', texto: 'r2' }], 'M'),
    (api) => api.separarLoteAtual([{ papel: 'cliente', texto: 'oi' }, { papel: 'cliente', texto: 'Sticker' }], 'oi'),
    (api) => api.normalizarEntrada({ ...PAYLOAD, mensagem: POLEGAR_PELE }),
    (api) => api.detectarPedidoHumano('Se possível, gostaria de falar com um humano.'),
    (api) => api.detectarPedidoHumano('Minha esposa se chama Julia'),
    (api) => api.detectarPedidoHumano('Me chama de Julia'),
    (api) => api.detectarPedidoHumano('vou falar com o responsável do hotel'),
    (api) => api.detectarPedidoHumano('chama alguém pra mim'),
    (api) => api.detectarPedidoHumano('preciso de ajuda de uma pessoa de verdade'),
    (api) => api.normalizarEntrada({ ...PAYLOAD, mensagem: `Oi\nReação: ${String.fromCodePoint(0x1F44D)}\nSticker` }),
    (api) => api.normalizarEntrada({
      ...PAYLOAD,
      mensagem: LACO_ROBO,
      historico: [lacoCliente(LACO_ROBO), lacoBia('a'), lacoCliente(LACO_ROBO), lacoBia('b'), lacoCliente(LACO_ROBO)]
    }),
    (api) => api.normalizarEntrada({
      ...PAYLOAD,
      mensagem: LACO_ROBO,
      historico: Array(6).fill(lacoCliente(LACO_ROBO))
    })
  ]
});

registrarTesteSemCaracteresInvisiveis('entrada.js');
