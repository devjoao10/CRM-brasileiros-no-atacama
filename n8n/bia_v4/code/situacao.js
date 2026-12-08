// BIA-RESILIENCIA-01 — Bloco "SITUAÇÃO ATUAL" para o prompt da redatora (JS puro).
//
// Resume em texto, para a redatora, os FATOS já decididos pelo código antes da redação: se o
// cliente já foi apresentado, o que aconteceu com a fila de atendimento humano (handoff
// confirmado, falhou, cliente já na fila, triagem ainda em coleta), qual é a próxima informação a
// pedir e, quando houver, o bloco das Expedições 2027 (EXP27-01), anexado em qualquer ação, inclusive
// quando o cliente já está na fila. A redatora só pode anunciar fila quando este bloco disser que
// ela existe.
//
// Este arquivo vira (parte de) um Code node do n8n. Por isso: funções puras, sem dependências
// externas, sem acesso a variáveis do n8n e com nomes de topo prefixados ("situacao...") para não
// colidir com os outros módulos de code/ (o build os concatena). Tudo depois da linha de
// marcador de exports é removido pelo build.

const SITUACAO_APRESENTACAO =
  'Oi! Eu sou a Bia, assistente virtual com inteligência artificial da Brasileiros no Atacama.';

// Brasil não tem horário de verão desde 2019: America/Sao_Paulo é UTC-3 o ano todo.
const SITUACAO_DESLOCAMENTO_BRASILIA_MS = -3 * 60 * 60 * 1000;
// Tamanho máximo do nome do cliente que entra no prompt.
const SITUACAO_MAX_NOME = 60;

// Como a redatora deve entender cada campo da triagem que ainda falta.
const SITUACAO_CAMPOS = {
  nome: 'o nome do cliente',
  destinos: 'o destino que o cliente quer conhecer (Atacama, Santiago e/ou Uyuni)',
  periodo_viagem: 'o mês e o ano em que o cliente pretende viajar',
  total_dias: 'quantos dias o cliente pretende ficar',
  num_viajantes: 'quantos adultos vão viajar',
  num_criancas: 'se haverá crianças na viagem e quantas',
  idades_criancas: 'a idade de cada criança',
  email: 'o e-mail do cliente',
};
const SITUACAO_CAMPO_DESCONHECIDO = 'a próxima informação que falta sobre a viagem';

const SITUACAO_MOTIVOS_DO_HANDOFF = {
  pedido_explicito: 'Motivo: o cliente pediu para falar com uma pessoa.',
  triagem_completa: 'Motivo: já temos os dados necessários da viagem.',
};

const SITUACAO_NAO_ESTA_NA_FILA =
  '- Fila de atendimento humano: a conversa AINDA NÃO está na fila. NÃO fale em fila, em atendente nem em encaminhamento, e NÃO diga que a equipe vai assumir ou continuar o atendimento.';

function situacaoObjeto(valor) {
  return valor !== null && typeof valor === 'object' ? valor : {};
}

function situacaoDiaValido(dia) {
  const data = new Date(`${dia}T00:00:00Z`);
  return Number.isFinite(data.getTime()) && data.toISOString().slice(0, 10) === dia;
}

// "DD/MM/AAAA" do dia em Brasília, ou null se agoraISO não for uma data reconhecível. Aceita só a
// data, data e hora sem fuso (já é horário local) e data e hora com fuso (Z ou ±hh:mm).
function situacaoDataBR(agoraISO) {
  const texto = typeof agoraISO === 'string' ? agoraISO.trim() : '';
  let dia = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
    dia = texto;
  } else if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(texto)) {
    if (/(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(texto)) {
      const instante = Date.parse(texto.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
      if (Number.isFinite(instante)) {
        dia = new Date(instante + SITUACAO_DESLOCAMENTO_BRASILIA_MS).toISOString().slice(0, 10);
      }
    } else {
      dia = texto.slice(0, 10);
    }
  }
  if (dia === null || !situacaoDiaValido(dia)) return null;
  const [ano, mes, numero] = dia.split('-');
  return `${numero}/${mes}/${ano}`;
}

// O nome vem do CRM, que guarda o que o cliente digitou: vira uma linha só (sem quebras que
// abririam linhas novas no prompt) e tem tamanho limitado.
function situacaoNomeSeguro(nome) {
  if (typeof nome !== 'string') return '';
  return nome.replace(/\s+/g, ' ').trim().slice(0, SITUACAO_MAX_NOME).trim();
}

function situacaoLinhasCliente(estado) {
  const dados = situacaoObjeto(estado);
  if (dados.status_consulta === 'existente') {
    const nome = situacaoNomeSeguro(situacaoObjeto(dados.campos_crm).nome);
    return [`- Cliente: já cadastrado${nome !== '' ? ` (nome: ${nome})` : ''}.`];
  }
  if (dados.status_consulta === 'novo') return ['- Cliente: primeiro contato, ainda sem cadastro.'];
  // Consulta indisponível: nada a dizer. A redatora trata como atendimento normal e o cliente
  // nunca fica sabendo da falha.
  return [];
}

// Na dúvida (estado ausente), pede a apresentação: a transparência de IA vem antes.
function situacaoLinhaApresentacao(estado) {
  if (situacaoObjeto(estado).apresentacao_necessaria === false) {
    return '- Apresentação: a Bia já se apresentou nesta conversa. NÃO se apresente de novo.';
  }
  return (
    '- Apresentação: esta é a primeira resposta da Bia. Abra com "' +
    SITUACAO_APRESENTACAO +
    '" e siga em outro balão (separe os balões com |||).'
  );
}

// A fila só é anunciada com base em fato: handoff executado e ok neste turno, ou cliente que já
// estava na fila. Tudo o mais é "não está na fila" e a redatora é proibida de sugerir o contrário.
function situacaoLinhasFila(dados) {
  const decisao = situacaoObjeto(dados.decisao);
  const handoff = situacaoObjeto(dados.handoff);
  const conversa = situacaoObjeto(dados.conversa);

  if (handoff.executado === true && handoff.ok === true) {
    const motivo = SITUACAO_MOTIVOS_DO_HANDOFF[decisao.motivo];
    return [
      `- Fila de atendimento humano: a conversa FOI colocada na fila da equipe agora (confirmado).${motivo ? ` ${motivo}` : ''}`,
      '- O que fazer agora: avise com naturalidade que a equipe dará continuidade ao atendimento por aqui, pelo WhatsApp, por ordem de chegada. NÃO peça mais dados da viagem e NÃO prometa prazo.',
    ];
  }
  if (decisao.acao === 'pos_fila' || (!decisao.acao && conversa.na_fila_humana === true)) {
    return [
      '- Fila de atendimento humano: o cliente JÁ está na fila da equipe, desde antes desta mensagem. Não há novo encaminhamento a fazer.',
      '- O que fazer agora: continue tirando as dúvidas dele sobre a viagem. NÃO peça dados da viagem e NÃO repita o aviso de fila sem necessidade; se ele perguntar (ou pedir para falar com uma pessoa), confirme que ele já está na fila e que a equipe dará continuidade por ordem de chegada, sem prometer prazo.',
    ];
  }
  if (decisao.acao === 'handoff') {
    return [
      '- Fila de atendimento humano: o encaminhamento para a equipe NÃO foi concluído agora. NÃO diga que colocou na fila, NÃO diga que a equipe ou um atendente vai assumir, continuar ou entrar em contato e NÃO informe prazo. NÃO mencione erro, falha, instabilidade nem sistema.',
      '- O que fazer agora: diga apenas que segue ajudando por aqui; responda às dúvidas dele normalmente.',
    ];
  }
  if (decisao.acao === 'coletar') {
    const rotulo = Object.prototype.hasOwnProperty.call(SITUACAO_CAMPOS, decisao.proximo_campo)
      ? SITUACAO_CAMPOS[decisao.proximo_campo]
      : SITUACAO_CAMPO_DESCONHECIDO;
    return [
      SITUACAO_NAO_ESTA_NA_FILA,
      `- O que fazer agora: responda a dúvida do cliente (se houver) e peça UMA informação, só esta: ${rotulo}. Não faça mais de uma pergunta.`,
    ];
  }
  return [SITUACAO_NAO_ESTA_NA_FILA, '- O que fazer agora: responda à mensagem do cliente com naturalidade.'];
}

/**
 * Monta o bloco "SITUAÇÃO ATUAL" que entra no prompt da redatora.
 * `agoraISO` só alimenta a linha "Data de hoje" (a data e hora completas do prompt vêm do
 * marcador de data/hora do próprio prompt).
 * @param {{conversa: object, estado: object, decisao: {acao: string, motivo: string,
 *   proximo_campo: string|null}, handoff: {executado: boolean, ok: boolean},
 *   expedicoes: {texto: string|null}, agoraISO: string}} entrada
 * @returns {string}
 */
function montarSituacao(entrada) {
  const dados = situacaoObjeto(entrada);
  const linhas = ['SITUAÇÃO ATUAL (fatos confirmados desta conversa; não contradiga nem invente nada além disto)'];
  const hoje = situacaoDataBR(dados.agoraISO);
  if (hoje !== null) linhas.push(`- Data de hoje: ${hoje}.`);
  linhas.push(...situacaoLinhasCliente(dados.estado));
  linhas.push(situacaoLinhaApresentacao(dados.estado));
  linhas.push(...situacaoLinhasFila(dados));

  const expedicoes = situacaoObjeto(dados.expedicoes).texto;
  const bloco = linhas.join('\n');
  return typeof expedicoes === 'string' && expedicoes.trim() !== '' ? `${bloco}\n\n${expedicoes.trim()}` : bloco;
}

// --- exports ---
module.exports = { montarSituacao };
