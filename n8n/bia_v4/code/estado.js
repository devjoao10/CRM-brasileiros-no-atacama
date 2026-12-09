// BIA-RESILIENCIA-01 — Estado da conversa da Bia V4 (JS puro).
//
// Converte a resposta da consulta do lead no CRM e o histórico num estado simples e
// determinístico: o cliente é existente, novo ou a consulta ficou indisponível, quais campos
// da triagem o CRM já tem (só os conhecidos) e se a Bia ainda precisa se apresentar.
//
// Este arquivo vira (parte de) um Code node do n8n. Por isso: funções puras, sem dependências
// externas, sem acesso a variáveis do n8n e com nomes de topo prefixados ("estado...") para não
// colidir com os outros módulos de code/ (o build os concatena). Tudo depois da linha de
// marcador de exports é removido pelo build.

// Texto em minúsculas, sem acento e com espaços colapsados (comparações de conteúdo).
function estadoNormalizar(valor) {
  return String(valor === null || valor === undefined ? '' : valor)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function estadoTexto(valor) {
  if (typeof valor !== 'string') return null;
  const aparado = valor.trim();
  return aparado === '' ? null : aparado;
}

// Inteiro >= 0 vindo como número ou como texto numérico ("2" e 2 valem igual — regressão RC2).
function estadoInteiro(valor) {
  let numero = null;
  if (typeof valor === 'number') numero = valor;
  else if (typeof valor === 'string' && /^\s*\d+\s*$/.test(valor)) numero = Number(valor);
  return Number.isSafeInteger(numero) && numero >= 0 ? numero : null;
}

// Lista de textos: o CRM devolve lista, mas aceita-se também "Atacama, Uyuni".
function estadoLista(valor) {
  const itens = Array.isArray(valor) ? valor : typeof valor === 'string' ? valor.split(',') : [];
  return itens
    .map((item) => String(item === null || item === undefined ? '' : item).trim())
    .filter((item) => item !== '');
}

// "5,8" ou "6, 6, 3" -> [5, 8]. Item que não é idade é descartado: a contagem passa a divergir
// do número de crianças e a triagem volta a perguntar.
function estadoIdades(valor) {
  const itens = Array.isArray(valor) ? valor : typeof valor === 'string' ? valor.split(',') : [];
  const idades = [];
  for (const item of itens) {
    const texto = String(item === null || item === undefined ? '' : item).trim();
    if (/^\d+(?:\.\d+)?$/.test(texto)) idades.push(Number(texto));
  }
  return idades;
}

// Data ISO "AAAA-MM-DD" (ignora hora, se vier).
function estadoData(valor) {
  if (typeof valor !== 'string') return null;
  const achado = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(valor.trim());
  return achado ? achado[1] : null;
}

// Mesma convenção dos campos da triagem: campo desconhecido não aparece (chave ausente).
function estadoSoConhecidos(campos) {
  const conhecidos = {};
  for (const [campo, valor] of Object.entries(campos)) {
    const desconhecido = valor === null || (Array.isArray(valor) && valor.length === 0);
    if (!desconhecido) conhecidos[campo] = valor;
  }
  return conhecidos;
}

/**
 * Converte o lead do CRM (GET /api/leads/by-whatsapp) nos campos da triagem. Só devolve o que
 * o lead realmente sabe: campo vazio ou inválido fica de fora.
 * - `periodo_viagem` não tem coluna no CRM: nunca vem do lead; é recuperado a cada turno pela
 *   extração sobre o histórico.
 * - O CRM grava `num_criancas = 0` por padrão. Sem o número de adultos, esse 0 não é resposta do
 *   cliente (senão a Bia nunca perguntaria por crianças): o campo fica de fora. Com adultos
 *   preenchidos, 0 é uma resposta real e é mantido.
 * @param {object|null} lead
 * @returns {{nome?: string, destinos?: string[], data_chegada?: string, data_partida?: string,
 *   total_dias?: number, num_viajantes?: number, num_criancas?: number,
 *   idades_criancas?: number[], email?: string}}
 */
function camposDoLead(lead) {
  const dados = lead !== null && typeof lead === 'object' && !Array.isArray(lead) ? lead : {};
  const adultos = estadoInteiro(dados.num_viajantes);
  const criancas = estadoInteiro(dados.num_criancas);
  return estadoSoConhecidos({
    nome: estadoTexto(dados.nome),
    destinos: estadoLista(dados.destinos),
    data_chegada: estadoData(dados.data_chegada),
    data_partida: estadoData(dados.data_partida),
    total_dias: estadoInteiro(dados.total_dias),
    num_viajantes: adultos,
    num_criancas: criancas === 0 && adultos === null ? null : criancas,
    idades_criancas: estadoIdades(dados.idades_criancas),
    email: estadoTexto(dados.email),
  });
}

// O n8n nem sempre decodifica o corpo da resposta: aceita objeto ou JSON em texto.
function estadoCorpo(corpo) {
  if (typeof corpo !== 'string') return corpo;
  try {
    return JSON.parse(corpo);
  } catch {
    return null;
  }
}

// 200 com lead de id válido = existente; 404 = novo; qualquer outra coisa (erro de rede, 5xx,
// 409 de WhatsApp ambíguo, corpo estranho) = indisponivel. Nunca se trata falha como "novo":
// isso criaria um lead duplicado.
function estadoClassificarCrm(respostaCrm) {
  const resposta = respostaCrm !== null && typeof respostaCrm === 'object' ? respostaCrm : {};
  const indisponivel = { status_consulta: 'indisponivel', lead: null, lead_id: null };
  if (resposta.error) return indisponivel;
  const codigo = Number(resposta.statusCode);
  if (codigo === 404) return { status_consulta: 'novo', lead: null, lead_id: null };
  if (codigo !== 200) return indisponivel;
  const corpo = estadoCorpo(resposta.body);
  const ehLead = corpo !== null && typeof corpo === 'object' && !Array.isArray(corpo);
  const id = ehLead ? estadoInteiro(corpo.id) : null;
  if (id === null || id < 1) return indisponivel;
  return { status_consulta: 'existente', lead: corpo, lead_id: id };
}

// Aceita o histórico normalizado ({papel, texto}) e o cru do Conversas ({direction, content}).
function estadoEhAtendimento(mensagem) {
  if (mensagem.papel !== undefined) return mensagem.papel === 'atendimento';
  return mensagem.direction !== undefined && mensagem.direction !== 'inbound';
}

// A Bia já se apresentou se alguma mensagem do atendimento tem "Bia" e "assistente virtual".
function estadoJaSeApresentou(historico) {
  if (!Array.isArray(historico)) return false;
  return historico.some((mensagem) => {
    if (mensagem === null || typeof mensagem !== 'object' || !estadoEhAtendimento(mensagem)) return false;
    const texto = estadoNormalizar(mensagem.texto !== undefined ? mensagem.texto : mensagem.content);
    return /\bbia\b/.test(texto) && /\bassistente virtual\b/.test(texto);
  });
}

/**
 * Estado da conversa para o restante do fluxo.
 * `apresentacao_necessaria` depende só do histórico, nunca do status do CRM.
 * @param {{respostaCrm: {statusCode?: number, body?: *, error?: *}, historico: Array}} entrada
 * @returns {{status_consulta: 'existente'|'novo'|'indisponivel', lead_id: number|null,
 *   campos_crm: object, apresentacao_necessaria: boolean}}
 */
function montarEstado(entrada) {
  const dados = entrada !== null && typeof entrada === 'object' ? entrada : {};
  const crm = estadoClassificarCrm(dados.respostaCrm);
  return {
    status_consulta: crm.status_consulta,
    lead_id: crm.lead_id,
    campos_crm: camposDoLead(crm.lead),
    apresentacao_necessaria: !estadoJaSeApresentou(dados.historico),
  };
}

// --- exports ---
module.exports = { camposDoLead, montarEstado };
