// EXP27-01 — Task 4: testes de expedicoes_2027.js (bloco datado das Expedições em grupo 2027 + relevância).
// Substitui o teste do bloco da campanha anterior. Rodar: node --test "n8n/bia_v4/tests/expedicoes_2027.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import entrada from '../code/entrada.js';
import exp from '../code/expedicoes_2027.js';
import guarda from '../code/guarda.js';
import { registrarTestesDeCompatibilidade, registrarTesteSemCaracteresInvisiveis } from './_compat_n8n.mjs';

const { EXPEDICOES_2027, LINK_MATERIAL_EXPEDICOES, expMontarTexto, blocoExpedicoes2027 } = exp;
const { avaliarSaida } = guarda;
const { normalizarEntrada, separarLoteAtual } = entrada;

// Os 5 textos que os botões da LP do Carnaval mandam pelo WhatsApp (EXP27-01).
const TEXTOS_LP_CARNAVAL = [
  'Olá! Tenho interesse na Expedição Atacama: Céus do Carnaval (05 a 10/02/2027).',
  'Olá! Quero reservar minha vaga na Expedição Atacama: Céus do Carnaval (05 a 10/02/2027) na opção: Plano Completo.',
  'Olá! Quero garantir minha vaga na Expedição Atacama: Céus do Carnaval (05 a 10/02/2027). Pode me enviar os próximos passos?',
  'Olá! Gostaria de receber mais detalhes sobre a observação do Eclipse Solar e o roteiro da Expedição Céus do Carnaval 2027.',
  'Olá! Quero fazer minha reserva na Expedição Atacama: Céus do Carnaval (05 a 10/02/2027).',
];

// Uma linha por expedição escolhida no formulário da LP do calendário: "<Mês> (<datas>) - <TÍTULO>".
const OPCOES_FORMULARIO = [
  '- Fevereiro (05 a 10/02) - ATACAMA: CÉUS DO CARNAVAL',
  '- Março (24 a 29/03) - EXPEDIÇÃO DE PÁSCOA',
  '- Abril (18 a 25/04) - ATACAMA & UYUNI: ENTRE DOIS MUNDOS',
  '- Maio (19 a 23/05) - ATACAMA ESSENCIAL',
  '- Junho (02 a 07/06) - ATACAMA SELVAGEM E CAMPING',
  '- Julho (17 a 24/07) - SNOW TRIP CHILE: CORDILHEIRA & VINHOS',
  '- Agosto (18 a 23/08) - DESERTO INTERIOR: RETIRO WELLNESS',
  '- Setembro (04 a 11/09) - ATACAMA & UYUNI PRIVATE LUXURY',
  '- Outubro (28/10 a 02/11) - ATACAMA: NOITES ANDINAS & VIA LÁCTEA',
  '- Novembro (12 a 19/11) - PATAGÔNIA SELVAGEM: CIRCUITO W & PUMAS',
];
const formulario = (opcoes) => [
  'Olá! Fiz meu Pré-Cadastro VIP nas Expedições 2027 da BNA.',
  'Nome: Maria Souza',
  'E-mail: maria@exemplo.com',
  'Expedições de interesse:',
  ...opcoes,
].join('\n');

// Linhas fixas do bloco (texto exato do brief da Task 4).
const LINHA_TITULO = 'EXPEDIÇÕES EM GRUPO 2027 — Brasileiros no Atacama (use só para responder sobre elas)';
const LINHA_REGRAS =
  'Regras: responda só com os fatos deste bloco. Valores, formas de pagamento e condições ficam com a nossa equipe: nunca cite valores nem calcule totais. ' +
  'A vaga só fica garantida com disponibilidade e pagamento confirmados pela equipe. ' +
  'Nunca fale de funil, etiqueta, landing page, formulário ou sistema; fale "nossa equipe".';
const LINHA_CALENDARIO = 'CALENDÁRIO 2027 (saídas em grupo):';
const LINHA_DETALHES_CARNAVAL = 'DETALHES — ATACAMA: CÉUS DO CARNAVAL (05 a 10/02/2027):';

const MENSAGEM_NEUTRA = 'qual a altitude?';
const bloco = (agoraISO, mensagem = TEXTOS_LP_CARNAVAL[0], historicoTexto = []) =>
  blocoExpedicoes2027({ agoraISO, mensagem, historicoTexto });

// Linhas "- <Mês>, <datas>: <TÍTULO> — <resumo>." logo abaixo do título do calendário.
function linhasDoCalendario(texto) {
  const linhas = texto.split('\n');
  const inicio = linhas.indexOf(LINHA_CALENDARIO);
  assert.ok(inicio >= 0, 'faltou a linha do calendário');
  const calendario = [];
  for (let i = inicio + 1; i < linhas.length && linhas[i].startsWith('- '); i += 1) calendario.push(linhas[i]);
  return calendario;
}

// ---------------------------------------------------------------------------
// Conteúdo do bloco
// ---------------------------------------------------------------------------

test('em 2026-12-01, com o tema na mensagem: bloco ativo e relevante, com as linhas fixas exatas', () => {
  const r = bloco('2026-12-01');
  assert.equal(r.ativo, true);
  assert.equal(r.relevante, true);
  assert.equal(typeof r.texto, 'string');
  const linhas = r.texto.split('\n');
  assert.equal(linhas[0], LINHA_TITULO);
  assert.equal(linhas[1], LINHA_REGRAS);
  assert.equal(linhas[2], LINHA_CALENDARIO);
});

test('calendário completo (10 saídas) em ordem, no formato "- Mês, datas: TÍTULO — resumo."', () => {
  const calendario = linhasDoCalendario(bloco('2026-12-01').texto);
  const esperado = [
    ['Fevereiro, 05 a 10/02', 'ATACAMA: CÉUS DO CARNAVAL'],
    ['Março, 24 a 29/03', 'EXPEDIÇÃO DE PÁSCOA'],
    ['Abril, 18 a 25/04', 'ATACAMA & UYUNI: ENTRE DOIS MUNDOS'],
    ['Maio, 19 a 23/05', 'ATACAMA ESSENCIAL'],
    ['Junho, 02 a 07/06', 'ATACAMA SELVAGEM E CAMPING'],
    ['Julho, 17 a 24/07', 'SNOW TRIP CHILE: CORDILHEIRA & VINHOS'],
    ['Agosto, 18 a 23/08', 'DESERTO INTERIOR: RETIRO WELLNESS'],
    ['Setembro, 04 a 11/09', 'ATACAMA & UYUNI PRIVATE LUXURY'],
    ['Outubro, 28/10 a 02/11', 'ATACAMA: NOITES ANDINAS & VIA LÁCTEA'],
    ['Novembro, 12 a 19/11', 'PATAGÔNIA SELVAGEM: CIRCUITO W & PUMAS'],
  ];
  assert.equal(calendario.length, esperado.length);
  calendario.forEach((linha, indice) => {
    const [datas, titulo] = esperado[indice];
    assert.ok(linha.startsWith(`- ${datas}: ${titulo} — `), linha);
    assert.match(linha, /— [^—]+\.$/, `resumo de uma linha terminado em ponto: ${linha}`);
  });
});

test('detalhes do Carnaval: roteiro dia a dia, Casa Amma, inclui, não inclui, como funciona, reserva e cancelamento', () => {
  const { texto } = bloco('2026-12-01');
  assert.ok(texto.split('\n').includes(LINHA_DETALHES_CARNAVAL));
  for (const dia of ['05/02', '06/02', '07/02', '08/02', '09/02', '10/02']) {
    assert.match(texto, new RegExp(`^- ${dia} \\(`, 'm'), `faltou o dia ${dia} no roteiro`);
  }
  for (const fato of [
    'Casa Amma',
    'Valle de la Luna',
    'Tebenquiche',
    'Termas de Puritama',
    'Gêiseres del Tatio',
    'Piedras Rojas',
    '4.320 m',
    '8 a 14 viajantes',
    'mínimo de 8 pagantes',
  ]) {
    assert.ok(texto.includes(fato), `faltou "${fato}"`);
  }
  for (const secao of ['Roteiro', 'Hospedagem:', 'Inclui:', 'Não inclui:', 'Como funciona:', 'Reserva e cancelamento:']) {
    assert.ok(texto.includes(secao), `faltou a seção "${secao}"`);
  }
  assert.match(texto, /seguro viagem internacional/i);
  assert.match(texto, /passagens aéreas/i);
});

test('o bloco não tem valor, moeda, percentual, parcela nem condição de pagamento nos dados', () => {
  const { texto } = bloco('2026-12-01');
  assert.doesNotMatch(texto, /R\$|US\$|\bCLP\b|\bUSD\b|\breais\b|%/i);
  assert.doesNotMatch(texto.replace(LINK_MATERIAL_EXPEDICOES, ''), /\d+ ?x/i, 'parcela ("10x") ou multiplicador (fora o link do material, um ID opaco)');
  const semRegras = texto.split('\n').filter((linha) => linha !== LINHA_REGRAS).join('\n');
  assert.doesNotMatch(semRegras, /\bpix\b|sem juros|parcel|desconto|\bpre[cç]o|\bvalor(?:es)?\b|reembolso/i);
});

test('nada de funil, etiqueta, landing page, formulário ou sistema fora da linha de regras', () => {
  const semRegras = bloco('2026-12-01').texto.split('\n').filter((linha) => linha !== LINHA_REGRAS).join('\n');
  assert.doesNotMatch(semRegras, /funil|etiqueta|\btag\b|landing|formul[aá]rio|sistema/i);
});

test('o bloco, fora a linha de regras, passa limpo pela própria guarda de saída', () => {
  const semRegras = bloco('2026-12-01').texto.split('\n').filter((linha) => linha !== LINHA_REGRAS).join('\n');
  // Se a redatora copiar o bloco, a guarda não pode reprovar o texto.
  for (const handoff_ok of [true, false]) {
    const avaliacao = avaliarSaida(semRegras, { handoff_ok, apresentacao_necessaria: false });
    assert.deepEqual(avaliacao.motivos, [], `motivos com handoff_ok=${handoff_ok}`);
  }
});

test('o bloco cabe no prompt: até 7000 caracteres', () => {
  const { texto } = bloco('2026-12-01');
  assert.ok(texto.length <= 7000, `texto com ${texto.length} caracteres (limite 7000)`);
});

// ---------------------------------------------------------------------------
// Filtro por data: só entra o que ainda não terminou
// ---------------------------------------------------------------------------

test('filtro_por_data: em 2027-02-11 o Carnaval e os detalhes dele saem; a Páscoa continua', () => {
  const { texto } = bloco('2027-02-11');
  assert.ok(!texto.includes('CÉUS DO CARNAVAL'));
  assert.ok(!texto.includes('DETALHES'));
  assert.ok(texto.includes('EXPEDIÇÃO DE PÁSCOA'));
  assert.equal(linhasDoCalendario(texto).length, 9);
});

test('filtro_por_data: no último dia o Carnaval e os detalhes dele ainda entram', () => {
  const { texto } = bloco('2027-02-10');
  assert.ok(texto.includes('CÉUS DO CARNAVAL'));
  assert.ok(texto.split('\n').includes(LINHA_DETALHES_CARNAVAL));
  assert.equal(linhasDoCalendario(texto).length, 10);
});

test('filtro_por_data: cada saída some do calendário no dia seguinte ao fim, em ordem', () => {
  const fins = EXPEDICOES_2027.expedicoes.map((e) => e.fim);
  fins.forEach((fim, indice) => {
    const calendario = linhasDoCalendario(expMontarTexto(EXPEDICOES_2027, fim, ''));
    assert.equal(calendario.length, fins.length - indice, `no último dia (${fim}) ainda lista a própria saída`);
  });
  assert.equal(
    linhasDoCalendario(expMontarTexto(EXPEDICOES_2027, '2027-03-30', '')).length,
    8,
    'em 2027-03-30 a Páscoa (fim 29/03) já saiu',
  );
});

test('em 2027-03-01 o calendário começa na Páscoa e o histórico do Carnaval ainda ativa o bloco', () => {
  const r = bloco('2027-03-01', 'e a próxima saída?', [TEXTOS_LP_CARNAVAL[0]]);
  assert.equal(r.ativo, true);
  assert.equal(r.relevante, true);
  assert.ok(!r.texto.includes('CÉUS DO CARNAVAL'));
  assert.match(linhasDoCalendario(r.texto)[0], /^- Março, 24 a 29\/03: EXPEDIÇÃO DE PÁSCOA — /);
});

// ---------------------------------------------------------------------------
// Material completo (link do PDF)
// ---------------------------------------------------------------------------

test('expMontarTexto: a linha do material só entra com link não vazio', () => {
  const sem = expMontarTexto(EXPEDICOES_2027, '2026-12-01', '');
  assert.doesNotMatch(sem, /Material completo/);
  assert.doesNotMatch(expMontarTexto(EXPEDICOES_2027, '2026-12-01', '   '), /Material completo/);
  const linkDeTeste = 'https://drive.google.com/x';
  const com = expMontarTexto(EXPEDICOES_2027, '2026-12-01', linkDeTeste);
  const linhaMaterial = `Material completo das expedições: ${linkDeTeste} (pasta com os PDFs do calendário 2027 e do roteiro do Céus do Carnaval). Envie este link na sua primeira resposta sobre as expedições e de novo quando o cliente pedir o material, o PDF ou o roteiro; fora isso, não repita.`;
  assert.equal(com.split('\n').at(-1), linhaMaterial);
  assert.equal(com.replace(`\n${linhaMaterial}`, ''), sem, 'o link só acrescenta a linha final');
});

test('o bloco real só cita o material quando LINK_MATERIAL_EXPEDICOES tem link (vazio = não citado)', () => {
  assert.equal(typeof LINK_MATERIAL_EXPEDICOES, 'string');
  const { texto } = bloco('2026-12-01');
  assert.equal(texto.includes('Material completo das expedições:'), LINK_MATERIAL_EXPEDICOES.trim() !== '');
});

// ---------------------------------------------------------------------------
// Vigência (2026-12-01 a 2027-11-19, America/Sao_Paulo, e ao menos uma saída por vir)
// ---------------------------------------------------------------------------

test('limites da vigência são inclusivos e o que está fora da janela fica inativo', () => {
  const casos = [
    ['2026-11-30', false],
    ['2026-12-01', true],
    ['2027-02-10', true],
    ['2027-11-19', true],
    ['2027-11-20', false],
    ['2028-01-10', false],
    ['2025-12-15', false],
  ];
  for (const [agoraISO, esperado] of casos) {
    const r = bloco(agoraISO);
    assert.equal(r.ativo, esperado, agoraISO);
    assert.equal(r.texto === null, !esperado, agoraISO);
  }
});

test('data/hora com fuso é convertida para o dia de Brasília (UTC-3) antes de comparar', () => {
  const casos = [
    ['2026-12-01T01:00:00Z', false, '22h de 30/11 em Brasília: ainda fora da janela'],
    ['2026-12-01T03:00:00Z', true, '00h de 01/12 em Brasília: primeiro instante'],
    ['2027-11-20T01:00:00Z', true, '22h de 19/11 em Brasília: último dia'],
    ['2027-11-20T03:00:00Z', false, '00h de 20/11 em Brasília: já passou'],
    ['2026-11-30T23:59:59-03:00', false, 'último segundo antes da janela'],
    ['2026-12-01T00:00:00-03:00', true, 'primeiro segundo da janela'],
    ['2027-11-19T23:59:59-03:00', true, 'último segundo da janela'],
    ['2027-11-20T00:00:00-03:00', false, 'primeiro segundo depois da janela'],
    ['2027-03-01T10:00:00', true, 'sem fuso: já é horário local'],
    ['2027-03-01 10:00:00', true, 'separador com espaço'],
    ['2027-03-01T12:00:00.000Z', true, 'milissegundos'],
  ];
  for (const [agoraISO, esperado, porque] of casos) {
    assert.equal(bloco(agoraISO).ativo, esperado, `${agoraISO}: ${porque}`);
  }
});

test('data ausente ou inválida deixa o bloco inativo, sem lançar', () => {
  for (const agoraISO of [undefined, null, '', 'ontem', '2027-03-xx', '2027-13-45', '2027-02-30', '2027-02-30T10:00:00', 20270301]) {
    const r = bloco(agoraISO);
    assert.equal(r.ativo, false, String(agoraISO));
    assert.equal(r.texto, null, String(agoraISO));
  }
  assert.equal(blocoExpedicoes2027().ativo, false);
  assert.equal(blocoExpedicoes2027(null).ativo, false);
});

// ---------------------------------------------------------------------------
// Relevância (só entra no prompt quando a conversa toca no tema)
// ---------------------------------------------------------------------------

test('os 5 textos dos botões da LP do Carnaval tornam o bloco relevante', () => {
  for (const mensagem of TEXTOS_LP_CARNAVAL) {
    const r = bloco('2026-12-01', mensagem);
    assert.equal(r.relevante, true, mensagem);
    assert.equal(typeof r.texto, 'string', mensagem);
  }
});

test('formulário do calendário com 2 e com 10 expedições é relevante', () => {
  const dois = formulario([OPCOES_FORMULARIO[1], OPCOES_FORMULARIO[9]]);
  const todas = formulario(OPCOES_FORMULARIO);
  for (const mensagem of [dois, todas]) {
    const r = bloco('2026-12-01', mensagem);
    assert.equal(r.relevante, true, mensagem);
    assert.equal(typeof r.texto, 'string', mensagem);
  }
});

test('o título de cada expedição, sozinho, é gatilho (sem depender de acento, caixa ou pontuação)', () => {
  for (const opcao of OPCOES_FORMULARIO) {
    const titulo = opcao.split(' - ').slice(1).join(' - ');
    for (const mensagem of [titulo, titulo.toLowerCase()]) {
      assert.equal(bloco('2026-12-01', mensagem).relevante, true, mensagem);
    }
  }
});

test('apelidos orgânicos e a frase genérica tornam o bloco relevante', () => {
  const relevantes = [
    'vai ter eclipse?',
    'quero ver o eclipse',
    'Céus do Carnaval',
    'ceus do carnaval',
    'a expedição de páscoa tem vaga?',
    'conheço a Entre Dois Mundos',
    'me fala do Atacama Essencial',
    'quero a Atacama Selvagem',
    'a selvagem e camping como é?',
    'tem a Snow Trip?',
    'fala da cordilheira e vinhos',
    'cordilheira & vinhos',
    'retiro wellness',
    'deserto interior',
    'Private Luxury',
    'noites andinas',
    'vocês vão pra Patagônia?',
    'Patagonia',
    'quero o circuito W',
    'vão fazer Torres del Paine?',
    'quero saber da expedição 2027',
    'quero saber das expedições 2027',
    'tem expedição de 2027?',
    'quais as expedições de 2027?',
    'fiz o pré-cadastro VIP',
    'PRÉ CADASTRO VIP',
  ];
  for (const mensagem of relevantes) {
    const r = bloco('2026-12-01', mensagem);
    assert.equal(r.relevante, true, mensagem);
    assert.equal(typeof r.texto, 'string', mensagem);
  }
});

test('"uyuni", "páscoa", "pacote" e "expedição" sozinhos não ativam o bloco', () => {
  const irrelevantes = [
    'uyuni',
    'Uyuni?',
    'vocês levam em Uyuni?',
    'páscoa',
    'vou viajar na páscoa para o atacama',
    'pacote',
    'quero um pacote para o Atacama',
    'quais pacotes vocês têm?',
    'expedição',
    'vocês fazem expedição?',
    'tem expedições?',
  ];
  for (const mensagem of irrelevantes) {
    const r = bloco('2026-12-01', mensagem);
    assert.equal(r.relevante, false, mensagem);
    assert.equal(r.texto, null, mensagem);
  }
});

test('conversa comum de triagem não ativa o bloco', () => {
  for (const mensagem of [MENSAGEM_NEUTRA, 'quantos dias eu preciso?', 'qual o total de dias da viagem?', 'preciso de hospedagem em San Pedro', '']) {
    const r = bloco('2026-12-01', mensagem);
    assert.equal(r.relevante, false, mensagem);
    assert.equal(r.texto, null, mensagem);
  }
});

test('gatilho só vale como palavra inteira ("circuito wireless" não é "circuito W")', () => {
  assert.equal(bloco('2026-12-01', 'o circuito wireless da casa').relevante, false);
  assert.equal(bloco('2026-12-01', 'eclipsado').relevante, false);
  assert.equal(bloco('2026-12-01', 'preciso do circuito w').relevante, true);
});

test('2026-12-01 + "qual a altitude?": ativo mas fora do tema => texto:null', () => {
  assert.deepEqual(bloco('2026-12-01', MENSAGEM_NEUTRA), { ativo: true, relevante: false, texto: null });
});

test('relevante só pelo histórico: mensagem neutra e a LP do Carnaval em qualquer ponto do histórico', () => {
  const r = bloco('2026-12-01', 'qual o valor?', [TEXTOS_LP_CARNAVAL[0], 'Oi, tudo bem?']);
  assert.equal(r.ativo, true);
  assert.equal(r.relevante, true);
  assert.equal(typeof r.texto, 'string');
});

test('histórico inteiro conta: o gatilho mais antigo de 30 mensagens ainda ativa o bloco', () => {
  const neutras = Array.from({ length: 29 }, (_, i) => `mensagem neutra ${i}`);
  assert.equal(bloco('2026-12-01', MENSAGEM_NEUTRA, [TEXTOS_LP_CARNAVAL[0], ...neutras]).relevante, true);
});

test('histórico aceita lista de textos, de objetos {texto}/{content} ou um texto único', () => {
  const formatos = [
    ['lista de textos', ['Temos a expedição de páscoa']],
    ['objetos {papel, texto}', [{ papel: 'cliente', texto: TEXTOS_LP_CARNAVAL[0] }]],
    ['objetos {direction, content}', [{ direction: 'inbound', content: TEXTOS_LP_CARNAVAL[3] }]],
    ['texto único', 'o cliente perguntou das Expedições 2027'],
  ];
  for (const [rotulo, historicoTexto] of formatos) {
    assert.equal(bloco('2026-12-01', 'e aí?', historicoTexto).relevante, true, rotulo);
  }
  for (const vazio of [undefined, null, [], '', [null, 7, {}]]) {
    assert.equal(bloco('2026-12-01', 'e aí?', vazio).relevante, false);
  }
});

// O Conversas só roteia o lead à vendedora pelo que o CLIENTE escreveu. O histórico traz também as falas do
// atendimento (equipe, resposta automática, a própria Bia): se elas ligassem o bloco, a Bia ofereceria
// expedição a um lead que o Conversas nunca roteou e ele cairia no rodízio normal.
const AGORA_NA_JANELA = '2026-12-10T10:00:00-03:00';
const FALA_QUE_CITA_A_EXPEDICAO = 'Conheça as Expedições 2027 da BNA!';
const neutra = (historicoTexto) => blocoExpedicoes2027({ agoraISO: AGORA_NA_JANELA, mensagem: 'quero saber mais', historicoTexto });

test('expedição citada só numa fala do atendimento não liga o bloco (o lead não foi roteado pelo código)', () => {
  assert.deepEqual(neutra([{ papel: 'atendimento', texto: FALA_QUE_CITA_A_EXPEDICAO }]), { ativo: true, relevante: false, texto: null });
});

test('a mesma fala escrita pelo cliente liga o bloco: {papel:"cliente"}, objeto sem papel e texto puro', () => {
  for (const item of [{ papel: 'cliente', texto: FALA_QUE_CITA_A_EXPEDICAO }, { texto: FALA_QUE_CITA_A_EXPEDICAO }, FALA_QUE_CITA_A_EXPEDICAO]) {
    const r = neutra([item]);
    assert.equal(r.relevante, true, JSON.stringify(item));
    assert.equal(typeof r.texto, 'string', JSON.stringify(item));
  }
});

test('só o cliente liga o bloco no histórico misto; a mensagem atual sempre conta', () => {
  const atendimento = { papel: 'atendimento', texto: FALA_QUE_CITA_A_EXPEDICAO };
  const cliente = { papel: 'cliente', texto: FALA_QUE_CITA_A_EXPEDICAO };
  const oi = { papel: 'cliente', texto: 'oi' };
  assert.equal(neutra([atendimento, oi]).relevante, false);
  assert.equal(neutra([oi, atendimento, { papel: 'atendimento', texto: 'Tem a expedição de páscoa' }]).relevante, false);
  assert.equal(neutra([atendimento, cliente]).relevante, true);
  const comTemaNaMensagem = blocoExpedicoes2027({ agoraISO: AGORA_NA_JANELA, mensagem: TEXTOS_LP_CARNAVAL[0], historicoTexto: [atendimento] });
  assert.equal(comTemaNaMensagem.relevante, true);
});

test('histórico cru do Conversas ({direction, content}): outbound não liga o bloco, inbound liga', () => {
  assert.equal(neutra([{ direction: 'outbound', content: FALA_QUE_CITA_A_EXPEDICAO, type: 'text' }]).relevante, false);
  assert.equal(neutra([{ direction: 'inbound', content: FALA_QUE_CITA_A_EXPEDICAO, type: 'text' }]).relevante, true);
});

test('papel desconhecido não é cliente: na dúvida o bloco não liga', () => {
  for (const papel of ['bia', 'assistente', 'sistema', 'Cliente', null, '']) {
    assert.equal(neutra([{ papel, texto: FALA_QUE_CITA_A_EXPEDICAO }]).relevante, false, String(papel));
  }
});

test('pelo caminho real do nó 01 (entrada.js): a citação numa saída do Conversas não liga o bloco; numa entrada, liga', () => {
  const anterioresDe = (direction) => {
    const { conversa } = normalizarEntrada({
      conversation_id: 7,
      lead_id: 7,
      whatsapp: '5511900000001',
      nome: 'Cliente Teste',
      mensagem: 'quero saber mais',
      historico: [
        { direction, content: FALA_QUE_CITA_A_EXPEDICAO, type: 'text' },
        { direction: 'inbound', content: 'quero saber mais', type: 'text' },
      ],
      na_fila_humana: false,
    });
    return separarLoteAtual(conversa.historico, conversa.mensagem).anteriores;
  };
  assert.deepEqual(anterioresDe('outbound').map((item) => item.papel), ['atendimento']);
  assert.equal(neutra(anterioresDe('outbound')).relevante, false);
  assert.deepEqual(anterioresDe('inbound').map((item) => item.papel), ['cliente']);
  assert.equal(neutra(anterioresDe('inbound')).relevante, true);
});

test('relevante é calculado à parte de ativo: fora da janela o texto some, mas o tema continua detectado', () => {
  assert.deepEqual(bloco('2026-11-30'), { ativo: false, relevante: true, texto: null });
  assert.deepEqual(bloco('2027-11-20'), { ativo: false, relevante: true, texto: null });
});

// ---------------------------------------------------------------------------
// Dados
// ---------------------------------------------------------------------------

test('EXPEDICOES_2027: 10 expedições em ordem de calendário, datas ISO de 2027 e título exato da LP', () => {
  assert.deepEqual(
    EXPEDICOES_2027.expedicoes.map((e) => [e.codigo, e.mes, e.inicio, e.fim, e.titulo]),
    [
      ['carnaval', 'Fevereiro', '2027-02-05', '2027-02-10', 'ATACAMA: CÉUS DO CARNAVAL'],
      ['pascoa', 'Março', '2027-03-24', '2027-03-29', 'EXPEDIÇÃO DE PÁSCOA'],
      ['uyuni_abril', 'Abril', '2027-04-18', '2027-04-25', 'ATACAMA & UYUNI: ENTRE DOIS MUNDOS'],
      ['essencial', 'Maio', '2027-05-19', '2027-05-23', 'ATACAMA ESSENCIAL'],
      ['selvagem', 'Junho', '2027-06-02', '2027-06-07', 'ATACAMA SELVAGEM E CAMPING'],
      ['snow_trip', 'Julho', '2027-07-17', '2027-07-24', 'SNOW TRIP CHILE: CORDILHEIRA & VINHOS'],
      ['wellness', 'Agosto', '2027-08-18', '2027-08-23', 'DESERTO INTERIOR: RETIRO WELLNESS'],
      ['private_luxury', 'Setembro', '2027-09-04', '2027-09-11', 'ATACAMA & UYUNI PRIVATE LUXURY'],
      ['noites_andinas', 'Outubro', '2027-10-28', '2027-11-02', 'ATACAMA: NOITES ANDINAS & VIA LÁCTEA'],
      ['patagonia', 'Novembro', '2027-11-12', '2027-11-19', 'PATAGÔNIA SELVAGEM: CIRCUITO W & PUMAS'],
    ],
  );
  assert.deepEqual(EXPEDICOES_2027.vigencia, { de: '2026-12-01', ate: '2027-11-19' });
  for (const e of EXPEDICOES_2027.expedicoes) {
    assert.ok(e.inicio <= e.fim, e.codigo);
    assert.equal(typeof e.resumo, 'string', e.codigo);
    assert.ok(e.resumo.trim() !== '' && !e.resumo.endsWith('.'), `${e.codigo}: resumo sem ponto final (o ponto vem do modelo do texto)`);
  }
  // O fim da última saída é o fim da janela: depois dele não há o que oferecer.
  assert.equal(EXPEDICOES_2027.expedicoes.at(-1).fim, EXPEDICOES_2027.vigencia.ate);
});

test('vocabulário de gatilhos fixado (o mesmo que o Conversas usa para rotear o lead)', () => {
  assert.deepEqual(
    Object.fromEntries(EXPEDICOES_2027.expedicoes.map((e) => [e.codigo, e.apelidos])),
    {
      carnaval: ['ceus do carnaval', 'eclipse'],
      pascoa: ['expedicao de pascoa'],
      uyuni_abril: ['entre dois mundos'],
      essencial: ['atacama essencial'],
      selvagem: ['atacama selvagem', 'selvagem e camping'],
      snow_trip: ['snow trip', 'cordilheira e vinhos', 'cordilheira vinhos'],
      wellness: ['retiro wellness', 'deserto interior'],
      private_luxury: ['private luxury'],
      noites_andinas: ['noites andinas'],
      patagonia: ['patagonia', 'circuito w', 'torres del paine'],
    },
  );
  assert.deepEqual(EXPEDICOES_2027.frases_genericas, [
    'expedicao 2027',
    'expedicoes 2027',
    'expedicao de 2027',
    'expedicoes de 2027',
    'pre cadastro vip',
  ]);
});

test('só o Carnaval tem detalhes e os detalhes dele não trazem valor, percentual nem parcela', () => {
  const comDetalhes = EXPEDICOES_2027.expedicoes.filter((e) => e.detalhes);
  assert.deepEqual(comDetalhes.map((e) => e.codigo), ['carnaval']);
  const serializado = JSON.stringify(EXPEDICOES_2027);
  assert.doesNotMatch(serializado, /R\$|%|\d+ ?x/i);
});

test('blocoExpedicoes2027 e expMontarTexto não alteram os dados', () => {
  const antes = structuredClone(EXPEDICOES_2027);
  bloco('2026-12-01');
  bloco('2027-02-11');
  bloco('2027-11-20');
  expMontarTexto(EXPEDICOES_2027, '2027-03-01', 'https://drive.google.com/x');
  assert.deepEqual(EXPEDICOES_2027, antes);
});

// ---------------------------------------------------------------------------
// Contrato de build (o build concatena os módulos em Code nodes do n8n)
// ---------------------------------------------------------------------------

// Higiene do fonte: uma ferramenta de edição já trocou um escape por caractere de controle e
// decodificou escapes de acento em marcas combinantes invisíveis. Nenhum dos dois pode voltar.
// Usa códigos numéricos de propósito.
test('higiene do fonte: sem caracteres de controle nem marcas combinantes literais em expedicoes_2027.js', () => {
  const fonte = readFileSync(new URL('../code/expedicoes_2027.js', import.meta.url), 'utf8');
  const suspeitos = [...fonte]
    .map((c) => c.codePointAt(0))
    .filter((codigo) => (codigo < 32 && codigo !== 10) || (codigo >= 0x300 && codigo <= 0x36f));
  assert.deepEqual(suspeitos, []);
});

registrarTestesDeCompatibilidade({
  arquivo: 'expedicoes_2027.js',
  api: ['EXPEDICOES_2027', 'LINK_MATERIAL_EXPEDICOES', 'expMontarTexto', 'blocoExpedicoes2027'],
  amostras: [
    (m) => m.EXPEDICOES_2027,
    (m) => m.LINK_MATERIAL_EXPEDICOES,
    (m) => m.expMontarTexto(m.EXPEDICOES_2027, '2027-03-01', 'https://drive.google.com/x'),
    (m) => m.blocoExpedicoes2027({ agoraISO: '2026-12-01', mensagem: TEXTOS_LP_CARNAVAL[0], historicoTexto: [] }),
    (m) => m.blocoExpedicoes2027({ agoraISO: '2027-11-20T01:00:00Z', mensagem: 'e a Patagônia?', historicoTexto: ['oi'] }),
    (m) => m.blocoExpedicoes2027({ agoraISO: '2026-11-30', mensagem: TEXTOS_LP_CARNAVAL[0] }),
    (m) => m.blocoExpedicoes2027({ agoraISO: '2027-03-01', mensagem: 'e a próxima saída?', historicoTexto: [{ papel: 'cliente', texto: TEXTOS_LP_CARNAVAL[3] }] }),
    (m) => m.blocoExpedicoes2027({ agoraISO: '2026-12-01', mensagem: MENSAGEM_NEUTRA, historicoTexto: [] }),
    (m) => m.blocoExpedicoes2027({ agoraISO: AGORA_NA_JANELA, mensagem: 'quero saber mais', historicoTexto: [{ papel: 'atendimento', texto: FALA_QUE_CITA_A_EXPEDICAO }, { direction: 'outbound', content: FALA_QUE_CITA_A_EXPEDICAO }] }),
  ],
});
registrarTesteSemCaracteresInvisiveis('expedicoes_2027.js');
