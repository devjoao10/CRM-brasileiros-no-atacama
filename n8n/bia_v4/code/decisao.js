// BIA-RESILIENCIA-01 — Decisão da Bia V4: o CÓDIGO decide handoff, fila e gravações.
//
// O LLM nunca escolhe um booleano que dispara efeito colateral. A decisão sai de fatos:
// se o cliente já está na fila humana, se pediu atendimento humano (regex em
// entrada.js) e do que ainda falta na triagem (triagem.js).
//
// Este módulo recebe tudo já calculado e não importa os outros: `faltantes` vem de
// camposFaltantes e `campos` são os campos canônicos de normalizarCampos.
//
// Módulo CommonJS puro, feito para virar Code node do n8n: sem require, sem $env, sem
// APIs só do Node. O build concatena os módulos de n8n/bia_v4/code/ e descarta tudo da
// linha de marcador de exports em diante. Nomes de topo são únicos entre os módulos:
// os auxiliares daqui começam com "dec" e as constantes com DECISAO_.

// Mesmas chaves e mesma ordem de CAMPOS em triagem.js (decisao.test.mjs confere).
const DECISAO_CAMPOS = ['nome', 'destinos', 'periodo_viagem', 'data_chegada', 'data_partida', 'total_dias', 'num_viajantes', 'num_criancas', 'idades_criancas', 'email'];

// Nomes das tags no CRM (GET /api/tags). Os de destino seguem a ordem em que o cliente os citou.
const DECISAO_TAGS_DESTINO = ['Atacama', 'Uyuni', 'Santiago'];

const DECISAO_MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

const DECISAO_MOTIVOS_NOTA = {
  pedido_explicito: 'cliente pediu atendimento humano',
  triagem_completa: 'triagem completa, cliente encaminhado para atendimento humano'
};
const DECISAO_MOTIVO_NOTA_PADRAO = 'cliente encaminhado para atendimento humano';

// A nota viaja na query string de PUT /api/leads/{id}/anotacoes?texto=…
const DECISAO_NOTA_MAXIMO = 1000;

function decObjeto(valor) {
  return valor && typeof valor === 'object' && !Array.isArray(valor) ? valor : {};
}

function decEhVerdadeiro(valor) {
  return valor === true || (typeof valor === 'string' && valor.trim().toLowerCase() === 'true');
}

function decTexto(valor) {
  if (typeof valor === 'string') return valor.trim();
  if (typeof valor === 'number' && Number.isFinite(valor)) return String(valor);
  return '';
}

function decTemValor(valor) {
  if (Array.isArray(valor)) return valor.length > 0;
  return decTexto(valor) !== '';
}

function decInteiro(valor) {
  const texto = decTexto(valor);
  if (!/^\d+$/.test(texto)) return null;
  const numero = Number(texto);
  return Number.isSafeInteger(numero) ? numero : null;
}

// Lista a partir de array, de texto separado por vírgula ("Atacama, Uyuni", "5,8") ou de
// um número só (uma idade).
function decLista(valor) {
  let itens = [];
  if (Array.isArray(valor)) itens = valor;
  else if (typeof valor === 'string') itens = valor.split(',');
  else if (typeof valor === 'number') itens = [valor];
  return itens.map((item) => decTexto(item)).filter(Boolean);
}

function decChaveLista(valor) {
  return decLista(valor).map((item) => item.toLowerCase()).sort().join('|');
}

// Valores equivalentes não são alteração: "2" e 2, destinos/idades em outra ordem e
// e-mail em outra caixa. Chamada só quando `depois` tem valor.
function decIguais(campo, antes, depois) {
  if (!decTemValor(antes)) return false;
  switch (campo) {
    case 'destinos':
    case 'idades_criancas':
      return decChaveLista(antes) === decChaveLista(depois);
    case 'total_dias':
    case 'num_viajantes':
    case 'num_criancas':
      return decInteiro(antes) === decInteiro(depois);
    case 'email':
      return decTexto(antes).toLowerCase() === decTexto(depois).toLowerCase();
    default:
      return decTexto(antes) === decTexto(depois);
  }
}

function decDataBrasileira(iso) {
  const partes = /^(\d{4})-(\d{2})-(\d{2})/.exec(decTexto(iso));
  return partes ? `${partes[3]}/${partes[2]}/${partes[1]}` : decTexto(iso);
}

function decPeriodoPorExtenso(periodo) {
  const partes = /^(\d{4})-(\d{2})$/.exec(decTexto(periodo));
  const mes = partes ? DECISAO_MESES[Number(partes[2]) - 1] : undefined;
  return mes ? `${mes} de ${partes[1]}` : decTexto(periodo);
}

function decViagem(campos) {
  const chegada = decTexto(campos.data_chegada);
  const partida = decTexto(campos.data_partida);
  const periodo = decTexto(campos.periodo_viagem);
  const dias = decInteiro(campos.total_dias);
  const partes = [];
  if (chegada && partida) {
    partes.push(`${decDataBrasileira(chegada)} a ${decDataBrasileira(partida)}`);
  } else {
    if (periodo) partes.push(decPeriodoPorExtenso(periodo));
    if (chegada) partes.push(`chegada em ${decDataBrasileira(chegada)}`);
    if (partida) partes.push(`partida em ${decDataBrasileira(partida)}`);
  }
  if (dias !== null) partes.push(dias === 1 ? '1 dia' : `${dias} dias`);
  return partes.length ? partes.join(', ') : 'não informada';
}

function decCriancas(campos) {
  const quantidade = decInteiro(campos.num_criancas);
  if (quantidade === null) return 'não informado';
  const idades = decLista(campos.idades_criancas);
  return quantidade > 0 && idades.length ? `${quantidade} (idades: ${idades.join(', ')})` : String(quantidade);
}

/**
 * Decide o que fazer neste turno. Prioridade:
 *   1. já na fila humana  -> pos_fila (o handoff reatribui à Julia e NÃO é idempotente);
 *   2. pedido explícito   -> handoff/pedido_explicito (mesmo com triagem incompleta);
 *   3. triagem completa   -> handoff/triagem_completa;
 *   4. senão              -> coletar o primeiro campo que falta.
 * `pedidoHumano` aceita o booleano ou o objeto { explicito } de detectarPedidoHumano; o
 * objeto { explicito: false } NÃO conta (objeto é sempre truthy). `faltantes` precisa ser
 * a lista de camposFaltantes: qualquer outra coisa lança TypeError, porque decidir
 * handoff às cegas é pior que falhar (o try/catch do Code node cai no caminho seguro).
 * `campos` é aceito por contrato mas não influencia: `faltantes` já saiu dele.
 */
function decidirAcao({ faltantes, naFilaHumana, pedidoHumano } = {}) {
  if (!Array.isArray(faltantes)) {
    throw new TypeError('decidirAcao: faltantes deve ser a lista devolvida por camposFaltantes');
  }
  if (decEhVerdadeiro(naFilaHumana)) {
    return { acao: 'pos_fila', motivo: 'na_fila', proximo_campo: null };
  }
  const pediu = decEhVerdadeiro(pedidoHumano) || (pedidoHumano !== null && typeof pedidoHumano === 'object' && pedidoHumano.explicito === true);
  if (pediu) {
    return { acao: 'handoff', motivo: 'pedido_explicito', proximo_campo: null };
  }
  if (faltantes.length === 0) {
    return { acao: 'handoff', motivo: 'triagem_completa', proximo_campo: null };
  }
  return { acao: 'coletar', motivo: 'triagem_incompleta', proximo_campo: faltantes[0] };
}

/**
 * Campos de `depois` que têm valor e diferem de `antes`, na ordem canônica. O que sumiu
 * em `depois` não conta: a Bia nunca apaga dado do CRM.
 * ATENÇÃO: `periodo_viagem` entra na lista quando muda, mas o CRM não tem coluna para ele
 * (corpoAtualizacaoLead o ignora). Quem chama NÃO deve usar `camposAlterados(...).length > 0`
 * sozinho como condição do PUT: confira também que corpoAtualizacaoLead(...) não ficou vazio.
 */
function camposAlterados(antes, depois) {
  const anterior = decObjeto(antes);
  const atual = decObjeto(depois);
  return DECISAO_CAMPOS.filter((campo) => decTemValor(atual[campo]) && !decIguais(campo, anterior[campo], atual[campo]));
}

/**
 * Corpo do PUT /api/leads/{id}: só o que se sabe, com destinos "Atacama, Uyuni", idades
 * "5,8" e números inteiros. `periodo_viagem` fica de fora (não há coluna; vai na nota).
 * No CRM string vazia significa "não mexa" e null significa "limpe" (app/schemas/lead.py,
 * AUDIT-2026-08-F2); por isso campo desconhecido é omitido e "sem crianças" limpa as
 * idades antigas com null.
 */
function corpoAtualizacaoLead(campos) {
  const c = decObjeto(campos);
  const corpo = {};
  const nome = decTexto(c.nome);
  if (nome) corpo.nome = nome;
  const email = decTexto(c.email);
  if (email) corpo.email = email;
  const destinos = decLista(c.destinos);
  if (destinos.length) corpo.destinos = destinos.join(', ');
  const chegada = decTexto(c.data_chegada);
  if (chegada) corpo.data_chegada = chegada;
  const partida = decTexto(c.data_partida);
  if (partida) corpo.data_partida = partida;
  for (const campo of ['total_dias', 'num_viajantes', 'num_criancas']) {
    const numero = decInteiro(c[campo]);
    if (numero !== null) corpo[campo] = numero;
  }
  const idades = decLista(c.idades_criancas);
  if (decInteiro(c.num_criancas) === 0) corpo.idades_criancas = null;
  else if (idades.length) corpo.idades_criancas = idades.join(',');
  return corpo;
}

/**
 * Nomes das tags que o lead deve ter: destinos (na ordem citada), WhatsApp e, no handoff
 * confirmado, Atendimento Humano + Lead quente; senão IA Atendimento. `handoff` só vale
 * se for exatamente true. O PUT /api/tags/lead/{id} SUBSTITUI o conjunto: quem chama
 * precisa unir isto às tags que o lead já tem.
 */
function tagsDesejadas({ destinos, handoff } = {}) {
  const tags = [];
  for (const destino of decLista(destinos)) {
    const canonico = DECISAO_TAGS_DESTINO.find((nome) => nome.toLowerCase() === destino.toLowerCase());
    if (canonico && !tags.includes(canonico)) tags.push(canonico);
  }
  tags.push('WhatsApp');
  if (handoff === true) tags.push('Atendimento Humano', 'Lead quente');
  else tags.push('IA Atendimento');
  return tags;
}

/**
 * Resumo de uma linha para a nota do lead no CRM (vai em query string, no máximo 1000
 * caracteres). Mostra o que se sabe e marca "não informado" no que falta, para o
 * vendedor ver o que ainda precisa perguntar. É aqui que mora o periodo_viagem.
 * ATENÇÃO: o texto traz dado digitado pelo cliente (nome, e-mail) e pode conter `#`, `|` e
 * `&`. Quem monta a query string `?texto=` TEM de codificá-lo (encodeURIComponent ou o campo
 * de query do nó HTTP Request); sem isso `#` e `&` truncam a nota.
 */
function resumoNota({ campos, motivo, conversation_id } = {}) {
  const c = decObjeto(campos);
  const cabecalho = Object.prototype.hasOwnProperty.call(DECISAO_MOTIVOS_NOTA, motivo)
    ? DECISAO_MOTIVOS_NOTA[motivo]
    : DECISAO_MOTIVO_NOTA_PADRAO;
  const conversa = decInteiro(conversation_id);
  const adultos = decInteiro(c.num_viajantes);
  const abertura = [`Bia (IA): ${cabecalho}.`];
  if (conversa !== null && conversa > 0) abertura.push(`Conversa #${conversa}.`);
  const dados = [
    `Nome: ${decTexto(c.nome) || 'não informado'}`,
    `Destinos: ${decLista(c.destinos).join(', ') || 'não informado'}`,
    `Viagem: ${decViagem(c)}`,
    `Adultos: ${adultos === null ? 'não informado' : adultos}`,
    `Crianças: ${decCriancas(c)}`,
    `E-mail: ${decTexto(c.email) || 'não informado'}`
  ];
  return `${abertura.join(' ')} ${dados.join(' | ')}`.slice(0, DECISAO_NOTA_MAXIMO);
}

// --- exports ---
module.exports = { decidirAcao, camposAlterados, corpoAtualizacaoLead, tagsDesejadas, resumoNota };
