// BIA-RESILIENCIA-01 — Task 1B: testes de estado.js (lead do CRM -> campos + estado da conversa).
// Rodar: node --test "n8n/bia_v4/tests/estado.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import estado from '../code/estado.js';
import { registrarTestesDeCompatibilidade } from './_compat_n8n.mjs';

const { camposDoLead, montarEstado } = estado;

// Campo desconhecido = chave ausente (mesma convenção dos campos da triagem: ausente = não sabemos).
const SEM_CAMPOS = {};

// Formato real devolvido por GET /api/leads/by-whatsapp (LeadResponse).
const LEAD_CRM = {
  id: 42,
  nome: 'Maria Teste',
  email: 'maria@example.com',
  whatsapp: '5511999990000',
  destinos: ['Atacama', 'Uyuni'],
  data_chegada: '2027-03-10',
  data_partida: '2027-03-16',
  total_dias: 6,
  num_viajantes: 2,
  num_criancas: 2,
  idades_criancas: '6, 3',
};

const APRESENTACAO = 'Oi! Eu sou a Bia, assistente virtual com inteligência artificial da Brasileiros no Atacama.';

// ---------------------------------------------------------------------------
// camposDoLead
// ---------------------------------------------------------------------------

test('camposDoLead(null) não conhece campo algum: objeto vazio', () => {
  assert.deepEqual(camposDoLead(null), SEM_CAMPOS);
  assert.deepEqual(camposDoLead(undefined), SEM_CAMPOS);
  assert.deepEqual(camposDoLead([LEAD_CRM]), SEM_CAMPOS); // lista não é lead
});

test('camposDoLead converte destinos "Atacama, Uyuni" em lista e idades "5,8" em [5, 8]', () => {
  const campos = camposDoLead({ destinos: 'Atacama, Uyuni', idades_criancas: '5,8' });
  assert.deepEqual(campos.destinos, ['Atacama', 'Uyuni']);
  assert.deepEqual(campos.idades_criancas, [5, 8]);
});

test('camposDoLead mapeia o contrato real do CRM (destinos em lista, idades "6, 3", datas ISO)', () => {
  const campos = camposDoLead(LEAD_CRM);
  assert.deepEqual(campos, {
    nome: 'Maria Teste',
    destinos: ['Atacama', 'Uyuni'],
    data_chegada: '2027-03-10',
    data_partida: '2027-03-16',
    total_dias: 6,
    num_viajantes: 2,
    num_criancas: 2,
    idades_criancas: [6, 3],
    email: 'maria@example.com',
  });
  // O CRM não tem coluna de período: periodo_viagem nunca vem do lead.
  assert.ok(!('periodo_viagem' in campos));
});

test('camposDoLead só devolve o que o lead realmente tem (lead só com nome)', () => {
  assert.deepEqual(camposDoLead({ id: 7, nome: 'Ana', whatsapp: '5511999990001', destinos: [], idades_criancas: null }), { nome: 'Ana' });
});

test('camposDoLead aceita número como texto ou número (regressão RC2) e apara espaços', () => {
  const comTexto = camposDoLead({ nome: '  Ana  ', total_dias: '6', num_viajantes: '2', num_criancas: '0' });
  const comNumero = camposDoLead({ nome: 'Ana', total_dias: 6, num_viajantes: 2, num_criancas: 0 });
  assert.deepEqual(comTexto, comNumero);
  assert.equal(comTexto.total_dias, 6);
  assert.equal(comTexto.num_criancas, 0); // zero é resposta válida, não "vazio"
});

test('camposDoLead descarta lixo sem lançar: strings vazias, negativos, não numéricos, datas fora do padrão', () => {
  const campos = camposDoLead({
    nome: '   ',
    email: '',
    destinos: ' , ',
    total_dias: -3,
    num_viajantes: 'dois',
    num_criancas: 2.5,
    idades_criancas: '5, oito, 7',
    data_chegada: '10/03/2027',
    data_partida: 20270316,
  });
  assert.deepEqual(campos, { idades_criancas: [5, 7] });
});

// O CRM grava num_criancas = 0 por padrão. Um lead que só tem nome volta com 0 filhos, e a Bia
// nunca mais perguntaria por crianças. Sem o número de adultos, esse 0 não é resposta do cliente.
test('num_criancas 0 sem num_viajantes é desconhecido: a chave some', () => {
  const casos = [
    ['lead só com nome', { id: 7, nome: 'Ana', num_criancas: 0 }],
    ['num_viajantes nulo', { nome: 'Ana', num_viajantes: null, num_criancas: 0 }],
    ['num_viajantes ausente', { nome: 'Ana', num_criancas: 0 }],
    ['num_viajantes vazio', { nome: 'Ana', num_viajantes: '', num_criancas: 0 }],
    ['num_criancas "0" em texto', { nome: 'Ana', num_viajantes: null, num_criancas: '0' }],
  ];
  for (const [rotulo, lead] of casos) {
    const campos = camposDoLead(lead);
    assert.ok(!('num_criancas' in campos), rotulo);
    assert.equal(campos.nome, 'Ana', rotulo);
  }
});

test('num_criancas 0 com num_viajantes preenchido é resposta real: continua 0', () => {
  const casos = [
    ['adultos em número', { nome: 'Ana', num_viajantes: 2, num_criancas: 0 }],
    ['adultos em texto', { nome: 'Ana', num_viajantes: '2', num_criancas: '0' }],
  ];
  for (const [rotulo, lead] of casos) {
    const campos = camposDoLead(lead);
    assert.equal(campos.num_viajantes, 2, rotulo);
    assert.equal(campos.num_criancas, 0, rotulo);
  }
});

test('num_criancas maior que zero é sempre mantido, mesmo sem num_viajantes', () => {
  assert.equal(camposDoLead({ nome: 'Ana', num_viajantes: null, num_criancas: 2 }).num_criancas, 2);
});

test('camposDoLead não muta o lead recebido', () => {
  const lead = { ...LEAD_CRM, destinos: ['Atacama'] };
  const copia = structuredClone(lead);
  camposDoLead(lead);
  assert.deepEqual(lead, copia);
});

// ---------------------------------------------------------------------------
// montarEstado — status da consulta ao CRM
// ---------------------------------------------------------------------------

test('montarEstado: 404 do CRM é cliente novo', () => {
  const e = montarEstado({ respostaCrm: { statusCode: 404, body: { detail: 'Lead não encontrado' } }, historico: [] });
  assert.equal(e.status_consulta, 'novo');
  assert.equal(e.lead_id, null);
  assert.deepEqual(e.campos_crm, SEM_CAMPOS);
});

test('montarEstado: erro de rede é indisponivel (nunca "novo")', () => {
  const e = montarEstado({ respostaCrm: { error: { message: 'ECONNREFUSED' } }, historico: [] });
  assert.equal(e.status_consulta, 'indisponivel');
  assert.equal(e.lead_id, null);
  assert.deepEqual(e.campos_crm, SEM_CAMPOS);
});

test('montarEstado: 200 com lead válido é existente, com lead_id numérico e campos mapeados', () => {
  const e = montarEstado({ respostaCrm: { statusCode: 200, body: LEAD_CRM }, historico: [] });
  assert.equal(e.status_consulta, 'existente');
  assert.equal(e.lead_id, 42);
  assert.deepEqual(e.campos_crm, camposDoLead(LEAD_CRM));
});

test('montarEstado: lead que só tem nome (num_criancas 0 por padrão no CRM) não conta crianças como respondidas', () => {
  const respostaCrm = { statusCode: 200, body: { id: 9, nome: 'Ana', whatsapp: '5511999990002', destinos: [], num_criancas: 0 } };
  const e = montarEstado({ respostaCrm, historico: [] });
  assert.equal(e.status_consulta, 'existente');
  assert.deepEqual(e.campos_crm, { nome: 'Ana' });
});

test('montarEstado: corpo JSON em texto também vale (o n8n nem sempre decodifica)', () => {
  const e = montarEstado({ respostaCrm: { statusCode: 200, body: JSON.stringify(LEAD_CRM) }, historico: [] });
  assert.equal(e.status_consulta, 'existente');
  assert.equal(e.lead_id, 42);
});

const RESPOSTAS_INDISPONIVEIS = [
  ['500 do CRM', { statusCode: 500, body: { detail: 'erro interno' } }],
  ['409 (WhatsApp ambíguo: não dá para decidir entre criar e atualizar)', { statusCode: 409, body: {} }],
  ['401 (credencial)', { statusCode: 401, body: {} }],
  ['200 com lista no lugar do lead', { statusCode: 200, body: [LEAD_CRM] }],
  ['200 sem id', { statusCode: 200, body: { nome: 'Sem id' } }],
  ['200 com id zero', { statusCode: 200, body: { id: 0, nome: 'Zero' } }],
  ['200 com id não numérico', { statusCode: 200, body: { id: 'abc' } }],
  ['200 com corpo em texto inválido', { statusCode: 200, body: 'não é json' }],
  ['erro junto de statusCode 404', { statusCode: 404, error: { message: 'falhou' } }],
  ['resposta vazia {}', {}],
  ['resposta ausente', undefined],
];
for (const [rotulo, respostaCrm] of RESPOSTAS_INDISPONIVEIS) {
  test(`montarEstado: ${rotulo} => indisponivel`, () => {
    const e = montarEstado({ respostaCrm, historico: [] });
    assert.equal(e.status_consulta, 'indisponivel');
    assert.equal(e.lead_id, null);
    assert.deepEqual(e.campos_crm, SEM_CAMPOS);
  });
}

test('montarEstado devolve exatamente as quatro chaves do contrato', () => {
  const e = montarEstado({ respostaCrm: { statusCode: 404 }, historico: [] });
  assert.deepEqual(Object.keys(e).sort(), ['apresentacao_necessaria', 'campos_crm', 'lead_id', 'status_consulta']);
});

test('montarEstado sem argumento não lança e cai em indisponivel', () => {
  const e = montarEstado();
  assert.equal(e.status_consulta, 'indisponivel');
  assert.equal(e.apresentacao_necessaria, true);
});

// ---------------------------------------------------------------------------
// montarEstado — apresentacao_necessaria
// ---------------------------------------------------------------------------

test('apresentacao_necessaria: histórico com "Oi! Eu sou a Bia, assistente virtual…" => false', () => {
  const historico = [
    { papel: 'cliente', texto: 'Oi, quero ir ao Atacama' },
    { papel: 'atendimento', texto: APRESENTACAO },
  ];
  assert.equal(montarEstado({ respostaCrm: { statusCode: 404 }, historico }).apresentacao_necessaria, false);
});

test('apresentacao_necessaria: aceita também o formato cru do Conversas (direction/content)', () => {
  const historico = [
    { direction: 'inbound', content: 'Oi', type: 'text' },
    { direction: 'outbound', content: APRESENTACAO, type: 'text' },
  ];
  assert.equal(montarEstado({ respostaCrm: { statusCode: 404 }, historico }).apresentacao_necessaria, false);
});

test('apresentacao_necessaria: ignora acentos e caixa', () => {
  const historico = [{ papel: 'atendimento', texto: 'EU SOU A BIA, ASSISTENTE VIRTUAL DA BNA' }];
  assert.equal(montarEstado({ respostaCrm: { statusCode: 404 }, historico }).apresentacao_necessaria, false);
});

test('apresentacao_necessaria: sem mensagem de atendimento com Bia + assistente virtual => true', () => {
  const casos = [
    ['histórico vazio', []],
    ['histórico ausente', undefined],
    ['histórico que não é lista', 'oi'],
    ['só mensagens do cliente', [{ papel: 'cliente', texto: 'Você é a Bia, a assistente virtual?' }]],
    ['só inbound no formato cru', [{ direction: 'inbound', content: 'Você é a Bia, assistente virtual?' }]],
    ['atendimento cita só "Bia"', [{ papel: 'atendimento', texto: 'Oi! Aqui é a Bia, como posso ajudar?' }]],
    ['atendimento cita só "assistente virtual"', [{ papel: 'atendimento', texto: 'Sou uma assistente virtual.' }]],
    ['"Bia" só como parte de outra palavra', [{ papel: 'atendimento', texto: 'Assistente virtual do hotel em Biarritz' }]],
    ['entradas malformadas', [null, 7, {}, { papel: 'atendimento' }, { direction: 'outbound' }]],
  ];
  for (const [rotulo, historico] of casos) {
    const e = montarEstado({ respostaCrm: { statusCode: 404 }, historico });
    assert.equal(e.apresentacao_necessaria, true, rotulo);
  }
});

test('apresentacao_necessaria independe do status do CRM', () => {
  const semApresentacao = [{ papel: 'cliente', texto: 'Oi' }];
  const comApresentacao = [{ papel: 'atendimento', texto: APRESENTACAO }];
  const respostas = [
    { statusCode: 200, body: LEAD_CRM },
    { statusCode: 404 },
    { error: { message: 'timeout' } },
  ];
  for (const respostaCrm of respostas) {
    assert.equal(montarEstado({ respostaCrm, historico: semApresentacao }).apresentacao_necessaria, true);
    assert.equal(montarEstado({ respostaCrm, historico: comApresentacao }).apresentacao_necessaria, false);
  }
});

// ---------------------------------------------------------------------------
// Contrato de build (Task 4 concatena os módulos em Code nodes do n8n)
// ---------------------------------------------------------------------------

// Higiene do fonte: uma ferramenta de edição já trocou um escape por caractere de controle (volta
// de espaço no lugar de uma barra-b de regex) e decodificou escapes de acento em marcas combinantes
// invisíveis. Nenhum dos dois pode voltar. Usa códigos numéricos de propósito.
test('higiene do fonte: sem caracteres de controle nem marcas combinantes literais em estado.js', () => {
  const fonte = readFileSync(new URL('../code/estado.js', import.meta.url), 'utf8');
  const suspeitos = [...fonte]
    .map((c) => c.codePointAt(0))
    .filter((codigo) => (codigo < 32 && codigo !== 10) || (codigo >= 0x300 && codigo <= 0x36f));
  assert.deepEqual(suspeitos, []);
});

registrarTestesDeCompatibilidade({
  arquivo: 'estado.js',
  api: ['camposDoLead', 'montarEstado'],
  amostras: [
    (m) => m.camposDoLead(LEAD_CRM),
    (m) => m.camposDoLead(null),
    (m) => m.camposDoLead({ nome: 'Ana', num_criancas: 0 }),
    (m) => m.montarEstado({ respostaCrm: { statusCode: 200, body: LEAD_CRM }, historico: [{ papel: 'atendimento', texto: APRESENTACAO }] }),
    (m) => m.montarEstado({ respostaCrm: { statusCode: 404 }, historico: [{ direction: 'inbound', content: 'Oi' }] }),
    (m) => m.montarEstado({ respostaCrm: { error: { message: 'ECONNREFUSED' } }, historico: [] }),
  ],
});
