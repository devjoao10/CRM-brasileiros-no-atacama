// BIA-RESILIENCIA-01 — Task 1B: testes de black_friday.js (campanha datada + relevância).
// Rodar: node --test "n8n/bia_v4/tests/black_friday.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import bf from '../code/black_friday.js';
import guarda from '../code/guarda.js';
import { registrarTestesDeCompatibilidade } from './_compat_n8n.mjs';

const { CAMPANHA_BF_2026, blocoBlackFriday } = bf;
const { avaliarSaida } = guarda;

const MENSAGEM_BF = 'Quero conhecer os pacotes da Black Friday';
const bloco = (agoraISO, mensagem = MENSAGEM_BF, historicoTexto = []) =>
  blocoBlackFriday({ agoraISO, mensagem, historicoTexto });

// ---------------------------------------------------------------------------
// Conteúdo do bloco
// ---------------------------------------------------------------------------

test('em 2026-11-15, com o tema na mensagem: bloco ativo e relevante, com os três pacotes e sem "R$"', () => {
  const r = bloco('2026-11-15');
  assert.equal(r.ativo, true);
  assert.equal(r.relevante, true);
  assert.equal(typeof r.texto, 'string');
  for (const nome of ['Atacama Suave', 'Atacama Altiplânico', 'Atacama Total']) {
    assert.ok(r.texto.includes(nome), `faltou ${nome}`);
  }
  assert.ok(!r.texto.includes('R$'));
  assert.ok(r.texto.length <= 2500, `texto com ${r.texto.length} caracteres (limite 2500)`);
});

test('o bloco traz passeios, durações, vigência, inclusões, upgrade e o que não está incluído', () => {
  const { texto } = bloco('2026-11-15');
  assert.match(texto, /Atacama Suave — 6 passeios, 3–4 dias/);
  assert.match(texto, /Atacama Altiplânico — 7 passeios, 4–5 dias/);
  assert.match(texto, /Atacama Total — 10 passeios, 6–7 dias/);
  for (const passeio of ['Valle del Arcoíris', 'Tebinquinche', 'Termas de Puritama', 'Geiser del Tatio', 'Rota dos Salares', 'Vallecito', 'Tour Astronômico']) {
    assert.ok(texto.includes(passeio), `faltou o passeio ${passeio}`);
  }
  assert.match(texto, /novembro de 2026/);
  assert.match(texto, /agosto de 2027/);
  assert.match(texto, /entradas dos parques/i);
  assert.match(texto, /semi-privad/i);
  for (const ausente of ['hospedagem', 'passagens aéreas', 'transfer', 'seguro']) {
    assert.ok(texto.toLowerCase().includes(ausente), `faltou "${ausente}" entre os itens não incluídos`);
  }
});

test('o bloco manda valores e condições para a equipe e proíbe citar valores', () => {
  const { texto } = bloco('2026-11-15');
  assert.match(texto, /SOMENTE com a equipe/);
  assert.match(texto, /Nunca cite valores/);
});

test('o bloco não tem moeda nem percentual e passa limpo pela própria guarda de saída', () => {
  const { texto } = bloco('2026-11-15');
  assert.doesNotMatch(texto, /R\$|US\$|\bCLP\b|\bUSD\b|\breais\b|\bpesos\b|%/i);
  // Se a redatora copiar o bloco, a guarda não pode reprovar o texto.
  for (const handoff_ok of [true, false]) {
    const avaliacao = avaliarSaida(texto, { handoff_ok, apresentacao_necessaria: false });
    assert.deepEqual(avaliacao.motivos, [], `motivos com handoff_ok=${handoff_ok}`);
  }
});

// ---------------------------------------------------------------------------
// Vigência (compra de 2026-11-01 a 2026-11-30, America/Sao_Paulo)
// ---------------------------------------------------------------------------

test('2026-12-01: campanha encerrada => ativo:false, texto:null', () => {
  const r = bloco('2026-12-01');
  assert.equal(r.ativo, false);
  assert.equal(r.texto, null);
});

test('limites da vigência são inclusivos e o que está fora do mês fica inativo', () => {
  const casos = [
    ['2026-10-31', false],
    ['2026-11-01', true],
    ['2026-11-30', true],
    ['2026-12-01', false],
    ['2027-11-15', false], // mesmo mês de outro ano não vale
    ['2025-11-15', false],
  ];
  for (const [agoraISO, esperado] of casos) {
    assert.equal(bloco(agoraISO).ativo, esperado, agoraISO);
  }
});

test('data/hora com fuso é convertida para o dia de Brasília (UTC-3) antes de comparar', () => {
  const casos = [
    ['2026-12-01T01:00:00Z', true, '22h de 30/11 em Brasília ainda é campanha'],
    ['2026-11-01T01:00:00Z', false, '22h de 31/10 em Brasília ainda não é campanha'],
    ['2026-11-30T23:59:59-03:00', true, 'último segundo da campanha'],
    ['2026-12-01T00:00:00-03:00', false, 'primeiro segundo depois da campanha'],
    ['2026-11-15T10:00:00', true, 'sem fuso: já é horário local'],
    ['2026-11-15 10:00:00', true, 'separador com espaço'],
    ['2026-11-15T12:00:00.000Z', true, 'milissegundos'],
  ];
  for (const [agoraISO, esperado, porque] of casos) {
    assert.equal(bloco(agoraISO).ativo, esperado, `${agoraISO}: ${porque}`);
  }
});

test('data ausente ou inválida deixa a campanha inativa, sem lançar', () => {
  for (const agoraISO of [undefined, null, '', 'ontem', '2026-11-xx', '2026-13-45', 20261115]) {
    const r = bloco(agoraISO);
    assert.equal(r.ativo, false, String(agoraISO));
    assert.equal(r.texto, null, String(agoraISO));
  }
  assert.equal(blocoBlackFriday().ativo, false);
});

// ---------------------------------------------------------------------------
// Relevância (só entra no prompt quando a conversa toca no tema)
// ---------------------------------------------------------------------------

test('2026-11-15 + "qual a altitude?": ativa mas fora do tema => texto:null', () => {
  const r = bloco('2026-11-15', 'qual a altitude?');
  assert.deepEqual(r, { ativo: true, relevante: false, texto: null });
});

test('palavras-chave da campanha na mensagem tornam o bloco relevante (sem depender de acento ou caixa)', () => {
  const relevantes = [
    'Quero saber da Black Friday',
    'blackfriday',
    'Tem PROMOÇÃO?',
    'tem algum promocional pra novembro',
    'tem algum desconto?',
    'quais pacotes vocês têm?',
    'tem alguma oferta?',
    'me fala do Atacama Suave',
    'e o Altiplanico, como é?',
    'quero o Atacama Total',
    'Quero o Total', // resposta curta à lista de opções
    'Total',
  ];
  for (const mensagem of relevantes) {
    const r = bloco('2026-11-15', mensagem);
    assert.equal(r.relevante, true, mensagem);
    assert.equal(typeof r.texto, 'string', mensagem);
  }
});

test('conversa comum de triagem não ativa o bloco (nem "total de dias")', () => {
  const irrelevantes = [
    'qual a altitude?',
    'quantos dias eu preciso?',
    'qual o total de dias da viagem?',
    'preciso de hospedagem em San Pedro',
    'vocês levam em Uyuni?',
    '',
  ];
  for (const mensagem of irrelevantes) {
    const r = bloco('2026-11-15', mensagem);
    assert.equal(r.relevante, false, mensagem);
    assert.equal(r.texto, null, mensagem);
  }
});

test('histórico: só as 6 últimas mensagens contam', () => {
  const neutras = (n) => Array.from({ length: n }, (_, i) => `mensagem neutra ${i}`);
  const dentro = ['Tem promoção?', ...neutras(5)]; // 6 itens: a promoção é a mais antiga da janela
  const fora = ['Tem promoção?', ...neutras(6)]; // 7 itens: a promoção caiu fora da janela
  assert.equal(bloco('2026-11-15', 'qual a altitude?', dentro).relevante, true);
  assert.equal(bloco('2026-11-15', 'qual a altitude?', fora).relevante, false);
});

test('histórico aceita lista de textos, de objetos {texto}/{content} ou um texto único', () => {
  const formatos = [
    ['lista de textos', ['Temos 3 pacotes: Suave, Altiplânico e Total']],
    ['objetos {papel, texto}', [{ papel: 'atendimento', texto: 'Temos a Black Friday' }]],
    ['objetos {direction, content}', [{ direction: 'outbound', content: 'Temos a Black Friday' }]],
    ['texto único', 'o cliente perguntou da Black Friday'],
  ];
  for (const [rotulo, historicoTexto] of formatos) {
    assert.equal(bloco('2026-11-15', 'e aí?', historicoTexto).relevante, true, rotulo);
  }
  for (const vazio of [undefined, null, [], '', [null, 7, {}]]) {
    assert.equal(bloco('2026-11-15', 'e aí?', vazio).relevante, false);
  }
});

test('relevante é calculado à parte de ativo: fora do período o texto some, mas o tema continua detectado', () => {
  const r = bloco('2026-12-01');
  assert.deepEqual(r, { ativo: false, relevante: true, texto: null });
});

// ---------------------------------------------------------------------------
// Dados da campanha
// ---------------------------------------------------------------------------

test('CAMPANHA_BF_2026: três pacotes com contagem de passeios coerente e vigência da Black Friday', () => {
  assert.deepEqual(
    CAMPANHA_BF_2026.pacotes.map((p) => [p.nome, p.quantidade_de_tours, p.duracao_sugerida_em_dias]),
    [
      ['Atacama Suave', 6, '3–4'],
      ['Atacama Altiplânico', 7, '4–5'],
      ['Atacama Total', 10, '6–7'],
    ],
  );
  for (const pacote of CAMPANHA_BF_2026.pacotes) {
    assert.equal(pacote.passeios_incluidos.length, pacote.quantidade_de_tours, pacote.nome);
  }
  assert.equal(CAMPANHA_BF_2026.vigencia.compra_de, '2026-11-01');
  assert.equal(CAMPANHA_BF_2026.vigencia.compra_ate, '2026-11-30');
  assert.equal(CAMPANHA_BF_2026.vigencia.viagem_ate, '2027-08-31');
});

test('blocoBlackFriday não altera os dados da campanha', () => {
  const antes = structuredClone(CAMPANHA_BF_2026);
  bloco('2026-11-15');
  bloco('2026-12-01');
  assert.deepEqual(CAMPANHA_BF_2026, antes);
});

// ---------------------------------------------------------------------------
// Contrato de build (Task 4 concatena os módulos em Code nodes do n8n)
// ---------------------------------------------------------------------------

// Higiene do fonte: uma ferramenta de edição já trocou um escape por caractere de controle (volta
// de espaço no lugar de uma barra-b de regex) e decodificou escapes de acento em marcas combinantes
// invisíveis. Nenhum dos dois pode voltar. Usa códigos numéricos de propósito.
test('higiene do fonte: sem caracteres de controle nem marcas combinantes literais em black_friday.js', () => {
  const fonte = readFileSync(new URL('../code/black_friday.js', import.meta.url), 'utf8');
  const suspeitos = [...fonte]
    .map((c) => c.codePointAt(0))
    .filter((codigo) => (codigo < 32 && codigo !== 10) || (codigo >= 0x300 && codigo <= 0x36f));
  assert.deepEqual(suspeitos, []);
});

registrarTestesDeCompatibilidade({
  arquivo: 'black_friday.js',
  api: ['CAMPANHA_BF_2026', 'blocoBlackFriday'],
  amostras: [
    (m) => m.CAMPANHA_BF_2026,
    (m) => m.blocoBlackFriday({ agoraISO: '2026-11-15', mensagem: MENSAGEM_BF, historicoTexto: [] }),
    (m) => m.blocoBlackFriday({ agoraISO: '2026-12-01T01:00:00Z', mensagem: 'tem promoção?', historicoTexto: ['oi'] }),
    (m) => m.blocoBlackFriday({ agoraISO: '2026-12-01', mensagem: MENSAGEM_BF }),
    (m) => m.blocoBlackFriday({ agoraISO: '2026-11-15', mensagem: 'qual a altitude?', historicoTexto: [{ papel: 'atendimento', texto: 'Temos a Black Friday' }] }),
  ],
});
