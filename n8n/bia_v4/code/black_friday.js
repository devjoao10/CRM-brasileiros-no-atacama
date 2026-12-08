// BIA-RESILIENCIA-01 — Campanha Black Friday 2026 como bloco de dados datado (JS puro).
//
// Os dados abaixo são a versão compacta do nó "Contexto temporário Black Friday" do workflow de
// produção (VMQw5dMYAO5CPPn4). O bloco só entra no prompt da redatora quando a data de hoje está
// na vigência da compra E a conversa toca no tema; fora disso não ocupa contexto. Valores,
// descontos, parcelas e condições NUNCA estão nos dados: são assunto exclusivo da equipe humana.
//
// Este arquivo vira (parte de) um Code node do n8n. Por isso: funções puras, sem dependências
// externas, sem acesso a variáveis do n8n e com nomes de topo prefixados ("bf...") para não
// colidir com os outros módulos de code/ (o build os concatena). Tudo depois da linha de
// marcador de exports é removido pelo build.

const CAMPANHA_BF_2026 = {
  nome: 'Black Friday 2026 — Brasileiros no Atacama',
  // Compra de 01/11 a 30/11 de 2026 (America/Sao_Paulo); viagem até 31/08/2027.
  vigencia: {
    compra_de: '2026-11-01',
    compra_ate: '2026-11-30',
    viagem_ate: '2027-08-31',
  },
  pacotes: [
    {
      nome: 'Atacama Suave',
      quantidade_de_tours: 6,
      duracao_sugerida_em_dias: '3–4',
      perfil: 'baixa altitude, ritmo leve e adaptação gradual; ideal para a primeira viagem ao Atacama',
      passeios_incluidos: [
        'Valle del Arcoíris',
        'Laguna Cejar e Tebinquinche',
        'Termas de Puritama',
        'Valle de la Luna',
        'Caravana Ancestral',
        'Tour Astronômico',
      ],
    },
    {
      nome: 'Atacama Altiplânico',
      quantidade_de_tours: 7,
      duracao_sugerida_em_dias: '4–5',
      perfil: 'paisagens de altitude (geisers, lagunas e travessias andinas), para aventureiros já adaptados à altitude',
      passeios_incluidos: [
        'Geiser del Tatio',
        'Laguna Cejar e Tebinquinche',
        'Termas de Puritama',
        'Valle de la Luna',
        'Lagunas Altiplânicas e Piedras Rojas',
        'Rota dos Salares',
        'Tour Astronômico',
      ],
    },
    {
      nome: 'Atacama Total',
      quantidade_de_tours: 10,
      duracao_sugerida_em_dias: '6–7',
      perfil: 'a experiência completa do deserto, em roteiro progressivo pensado para a adaptação; para quem tem mais dias',
      passeios_incluidos: [
        'Valle del Arcoíris',
        'Laguna Cejar e Tebinquinche',
        'Termas de Puritama',
        'Vallecito',
        'Geiser del Tatio',
        'Valle de la Luna',
        'Caravana Ancestral',
        'Lagunas Altiplânicas e Piedras Rojas',
        'Rota dos Salares',
        'Tour Astronômico',
      ],
    },
  ],
  modalidade: 'tours regulares, experiência compartilhada',
  inclusoes_comuns: [
    'passeios do pacote',
    'entradas dos parques',
    'alimentação durante os passeios',
    'transporte desde a hospedagem',
    'suporte antes e durante a viagem',
  ],
  // As artes da campanha não listam estes itens como incluídos: confirmar com a equipe.
  nao_listados_como_incluidos: ['hospedagem', 'passagens aéreas', 'transfer aeroportuário', 'seguro'],
  upgrade: 'passeios regulares podem passar para semi-privados ou privados, sob consulta de disponibilidade e valores',
  adicionais: 'dá para incluir passeios extras, com condições confirmadas pela equipe. O adicional com desconto e o upgrade são alternativas: não diga que acumulam. A condição promocional do adicional não se estende a pacote inteiro, upgrade, transfers, seguro nem Uyuni',
  valores_e_condicoes: 'SOMENTE com a equipe de atendimento humano',
  cuidados: [
    'as durações são sugestões, sem garantia de encaixe em horários de voo',
    'baixa altitude não é liberação médica (valem as regras de saúde)',
    'Altiplânico e Total mantêm Rota dos Salares e Lagunas Altiplânicas',
    'idioma dos guias não garantido (a equipe confirma)',
  ],
};

// Brasil não tem horário de verão desde 2019: America/Sao_Paulo é UTC-3 o ano todo.
const BF_DESLOCAMENTO_BRASILIA_MS = -3 * 60 * 60 * 1000;
// Quantas mensagens recentes do histórico entram na detecção do tema.
const BF_JANELA_HISTORICO = 6;
const BF_MESES = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];

// Palavras que indicam que a conversa trata da campanha (texto já normalizado). "Total" sozinho é
// comum em triagem ("total de dias"): só vale como nome do pacote ou como resposta curta.
const BF_GATILHOS = [
  /\bblack/,
  /\bpromo(?:cao|coes|cional|cionais)?\b/,
  /\bdescontos?\b/,
  /\bpacotes?\b/,
  /\bofertas?\b/,
  /\bsuave\b/,
  /\baltiplanico\b/,
  /\batacama total\b/,
  /^\W*(?:quero )?(?:o )?total\W*$/,
];

// Minúsculas, sem acento, espaços colapsados.
function bfNormalizar(valor) {
  return String(valor === null || valor === undefined ? '' : valor)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// Dia "AAAA-MM-DD" em Brasília. Aceita só a data, data e hora sem fuso (já é horário local) e
// data e hora com fuso (Z ou ±hh:mm), que é convertida: 01h UTC de 01/12 ainda é 30/11 em Brasília.
function bfDiaEmBrasilia(agoraISO) {
  const texto = typeof agoraISO === 'string' ? agoraISO.trim() : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return texto;
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(texto)) return null;
  if (!/(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(texto)) return texto.slice(0, 10);
  const instante = Date.parse(texto.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (!Number.isFinite(instante)) return null;
  return new Date(instante + BF_DESLOCAMENTO_BRASILIA_MS).toISOString().slice(0, 10);
}

// Datas ISO comparam como texto. Dia inválido ("2026-13-45") cai fora da vigência.
function bfEstaVigente(agoraISO) {
  const dia = bfDiaEmBrasilia(agoraISO);
  const { compra_de: de, compra_ate: ate } = CAMPANHA_BF_2026.vigencia;
  return dia !== null && dia >= de && dia <= ate;
}

// Item do histórico: texto puro ou mensagem ({texto} do histórico normalizado, {content} do cru).
function bfTextoDoItem(item) {
  if (typeof item === 'string') return item;
  if (item !== null && typeof item === 'object') {
    if (typeof item.texto === 'string') return item.texto;
    if (typeof item.content === 'string') return item.content;
  }
  return '';
}

function bfTemGatilho(texto) {
  const normalizado = bfNormalizar(texto);
  return BF_GATILHOS.some((gatilho) => gatilho.test(normalizado));
}

// "a, b e c"
function bfLista(itens) {
  if (itens.length <= 1) return itens.join('');
  return `${itens.slice(0, -1).join(', ')} e ${itens[itens.length - 1]}`;
}

// "2026-11-30" -> "30/11/2026"
function bfDataBR(iso) {
  const [ano, mes, dia] = iso.split('-');
  return `${dia}/${mes}/${ano}`;
}

// "2026-11-01" -> "novembro de 2026"
function bfMesAno(iso) {
  const [ano, mes] = iso.split('-');
  return `${BF_MESES[Number(mes) - 1]} de ${ano}`;
}

// Texto único para o prompt, gerado dos dados acima (assim texto e dados não divergem).
function bfMontarTexto(campanha) {
  const { compra_de: de, compra_ate: ate, viagem_ate: viagemAte } = campanha.vigencia;
  const pacotes = campanha.pacotes.map(
    (pacote, indice) =>
      `${indice + 1}) ${pacote.nome} — ${pacote.quantidade_de_tours} passeios, ${pacote.duracao_sugerida_em_dias} dias sugeridos. ` +
      `${pacote.perfil.charAt(0).toUpperCase()}${pacote.perfil.slice(1)}. Passeios: ${bfLista(pacote.passeios_incluidos)}.`,
  );
  return [
    `CAMPANHA ${campanha.nome} (vigente agora; use só para responder sobre ela)`,
    `Compra: durante ${bfMesAno(de)} (até ${bfDataBR(ate)}). Viagem: até ${bfMesAno(viagemAte)}. ` +
      'O calendário de bloqueios não foi informado: não garanta elegibilidade nem disponibilidade, a equipe confirma.',
    `Valores, descontos, entrada, parcelas e condições de pagamento: ${campanha.valores_e_condicoes}. ` +
      'Nunca cite valores nem percentuais e não calcule totais.',
    `PACOTES (${campanha.modalidade}):`,
    ...pacotes,
    `Incluído em todos: ${bfLista(campanha.inclusoes_comuns)}.`,
    `NÃO listados como incluídos (confirmar com a equipe): ${bfLista(campanha.nao_listados_como_incluidos)}.`,
    `Upgrade: ${campanha.upgrade}.`,
    `Adicionais: ${campanha.adicionais}.`,
    `Cuidados: ${campanha.cuidados.join('; ')}.`,
  ].join('\n');
}

/**
 * Bloco da campanha Black Friday para o prompt da redatora.
 * `ativo` = hoje (em Brasília) está na vigência da compra; `relevante` = a mensagem ou as 6
 * últimas do histórico tocam no tema (calculado à parte de `ativo`); `texto` só existe quando
 * os dois são verdadeiros.
 * @param {{agoraISO: string, mensagem: string, historicoTexto: Array<string|object>|string}} entrada
 * @returns {{ativo: boolean, relevante: boolean, texto: string|null}}
 */
function blocoBlackFriday(entrada) {
  const dados = entrada !== null && typeof entrada === 'object' ? entrada : {};
  const historico = Array.isArray(dados.historicoTexto)
    ? dados.historicoTexto.slice(-BF_JANELA_HISTORICO)
    : [dados.historicoTexto];
  const ativo = bfEstaVigente(dados.agoraISO);
  const relevante = [dados.mensagem, ...historico].some((item) => bfTemGatilho(bfTextoDoItem(item)));
  return { ativo, relevante, texto: ativo && relevante ? bfMontarTexto(CAMPANHA_BF_2026) : null };
}

// --- exports ---
module.exports = { CAMPANHA_BF_2026, blocoBlackFriday };
