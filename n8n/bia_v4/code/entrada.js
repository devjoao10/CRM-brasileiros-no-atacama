// BIA-RESILIENCIA-01 — Entrada da Bia V4.
//
// normalizarEntrada: valida o payload que o Conversas manda ao webhook `agent-bia` e
// decide se a mensagem merece resposta (não merece: só emoji, vazia, reação ou figurinha do
// WhatsApp, e robô repetindo a mesma mensagem). O webhook NÃO tem autenticação, então tudo o
// que chega aqui é entrada não confiável (o whatsapp, por exemplo, vai parar na URL de
// uma consulta autenticada ao CRM).
// detectarPedidoHumano: pedido EXPLÍCITO de atendimento humano, por regex. É o único
// gatilho de handoff que não vem da triagem; o LLM nunca decide isso.
//
// Módulo CommonJS puro, feito para virar Code node do n8n: sem require, sem $env, sem
// APIs só do Node. O build concatena os módulos de n8n/bia_v4/code/ e descarta tudo da
// linha de marcador de exports em diante. Nomes de topo são únicos entre os módulos:
// os auxiliares daqui começam com "ent" e as constantes com ENTRADA_ / PEDIDO_HUMANO_.

const ENTRADA_LIMITE_HISTORICO = 20;
const ENTRADA_LIMITE_MENSAGEM = 4000;
const ENTRADA_LIMITE_TEXTO_HISTORICO = 2000;
// Tamanho da coluna `nome` do lead no CRM.
const ENTRADA_LIMITE_NOME = 200;

// Controles C0 (menos tab, quebra de linha e retorno) e DEL. O NUL, em especial, não é
// aceito pelo PostgreSQL em texto e o CRM o recusa em campos JSON.
const ENTRADA_CONTROLES = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

// Mensagem feita só de emoji: inclui modificador de pele, ZWJ, bandeiras e o seletor
// de variação do coração. Mesmo critério do nó "01 - Normalizar Mensagem" de produção.
const ENTRADA_SO_EMOJI = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\uFE0F|\u200D|\s)+$/u;

// O whatsapp entra na URL da consulta ao CRM: só dígitos, com + opcional.
const ENTRADA_WHATSAPP = /^\+?\d{8,16}$/;

// Reação e figurinha do WhatsApp chegam do Conversas como TEXTO: "Reação: <emoji>" (o emoji pode
// vir vazio) e "Sticker" (webhook.py, _process_incoming_message). Linha que é só isso não é
// mensagem para a Bia. Depois dos dois-pontos só vale emoji (até 12 pontos de código) ou nada:
// "Reação: boa", escrito por uma pessoa, continua sendo texto. Sem a flag g porque usa test. As regex
// NÃO têm espaço opcional nas pontas: a linha é aparada antes (entTipoDeLinhaAutomatica). Dois
// espaços opcionais separados só por um grupo opcional davam backtracking quadrático com milhares
// de espaços depois de "Reação:".
const ENTRADA_REACAO = new RegExp(String.raw`^rea[cç][aã]o\s*:\s*(?:[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\p{Variation_Selector}\p{Cf}]|[0-9#*]\p{Variation_Selector}?\p{Me}){0,12}$`, 'iu');
const ENTRADA_FIGURINHA = /^Sticker$/;

// Laço robô↔robô: o robô de uma operadora respondendo a si mesmo fez a Bia responder 222 vezes
// (uma chamada de LLM e uma mensagem paga do WhatsApp por volta). A mensagem atual, com pelo
// menos 20 caracteres (normalizada: minúsculas, sem acento, espaços colapsados), é silenciada se:
//   (a) detecção inicial: já veio IGUAL em 2 ou mais mensagens anteriores do cliente e a Bia
//       respondeu 2 ou mais vezes depois da primeira delas;
//   (b) laço sustentado: já veio IGUAL em 3 ou mais mensagens anteriores da janela, com ou sem
//       resposta da Bia. Calada, a Bia para de responder e as respostas antigas saem da janela de
//       30 itens; sem (b) a regra (a) deixava de valer e ela voltava a responder 2 vezes a cada
//       ~28 mensagens do robô.
// Rajada (várias linhas numa só mensagem): (a) e (b) valem por linha e só contam as linhas com 20
// caracteres ou mais. As curtas (item de menu como "1 - Faturas", "ok") são ignoradas: sozinhas
// não silenciam e também não impedem o silêncio, porque o robô manda a frase repetida junto de
// um item curto e cada rajada respondida manteria o laço vivo. Silencia quando há ao menos uma
// linha longa e TODAS as longas passam; uma linha longa nova reprova a rajada.
// Lote de vários itens (c): o robô manda MENSAGENS de várias linhas, e cada lote traz uma mensagem
// estável e outra que varia; nenhuma linha iguala um item inteiro e o "tudo passa" nunca fecha. Basta
// UM item do lote, com 20 caracteres ou mais, já ter vindo IGUAL em 3 ou mais mensagens anteriores
// do cliente na janela (só a regra (b); a (a) segue pedindo que tudo passe) para silenciar o lote
// inteiro.
// ALERTA (`alerta_laco`): uma regra só, sem estado. O laço silencia e o item logo ANTES do lote é uma
// resposta da Bia: ela respondeu ao lote anterior e agora se cala (respondido → silenciado). Silêncio
// sustentado (o lote anterior também ficou sem resposta) não alerta; um robô que volta a ser respondido
// alerta de novo na próxima transição, então o total é limitado pelas respostas da Bia. A resposta da
// Bia gravada DEPOIS do lote (a cauda, ver separarLoteAtual) não conta: vale o item logo antes do lote.
// Pedido explícito de atendimento humano nunca é silenciado pelo laço: segue para o handoff (inclusive
// o menu de um robô que oferece "falar com um atendente").
// Cliente humano repetindo "oi", "?" ou "ok" não chega a 20 caracteres. TROCA ACEITA: o humano
// que manda a MESMA mensagem longa pela 3ª vez, depois de 2 respostas da Bia, também é silenciado
// (e da 4ª em diante o silêncio se mantém); o alerta da transição é o que deixa a equipe olhar. O mesmo
// vale na rajada: uma linha curta nova junto de linhas longas repetidas não a salva. E por item (c):
// o lote humano que inclui uma mensagem longa já enviada 3 ou mais vezes é silenciado mesmo com
// texto novo ao lado.
const ENTRADA_LACO_MIN_CARACTERES = 20;
const ENTRADA_LACO_MIN_OCORRENCIAS = 2;
const ENTRADA_LACO_MIN_RESPOSTAS = 2;
const ENTRADA_LACO_MIN_OCORRENCIAS_SUSTENTADO = 3;
// O laço olha os até 30 itens que o Conversas manda (AGENT_HISTORY_LIMIT); conversa.historico,
// que vai aos prompts, segue com os 20 últimos.
const ENTRADA_LIMITE_HISTORICO_LACO = 30;

// Alvos de um pedido de atendimento humano. A lista ampla só vale depois de "falar/
// conversar com" (a intenção já é explícita). Depois de "quero…" e de "me passa/chama…"
// vale a lista estreita: "pessoa", "alguém" e "equipe" aparecem em frases comuns como
// "o valor por pessoa", "alguém que fale português" e "a equipe faz o passeio".
// Desvio deliberado do nó "Detectar pedido humano direto" de produção (VMQw…).
const PEDIDO_HUMANO_ALVO_AMPLO = 'atendente|humano|humana|responsavel|gerente|supervisor|diretor|dono|consultor|vendedor|especialista|pessoa|alguem|equipe|julia';
const PEDIDO_HUMANO_ALVO_DIRETO = 'atendente|humano|humana|responsavel|gerente|supervisor|diretor|dono|consultor|vendedor|especialista|julia';

// Terceiros: logo depois do alvo, estas marcas o põem FORA da empresa ("a pessoa que me
// indicou", "alguém da família", "a equipe do hotel"). Viram um lookahead negativo nas regras
// que terminam num alvo. Sem possessivo só valem substantivos que nunca são a empresa;
// "empresa", "agência", "equipe", "grupo" só valem com possessivo ("da minha agência"),
// porque "alguém da agência" costuma ser a própria Brasileiros no Atacama. Limite conhecido:
// "da agência Fulano" (nome próprio) não se distingue de "da agência" depois de passar o
// texto para minúsculas, então continua sendo pedido.
const PEDIDO_HUMANO_POSSESSIVO = 'minha|meu|minhas|meus|nossa|nosso|nossas|nossos';
const PEDIDO_HUMANO_FORA_DA_EMPRESA = 'familia|familiar|familiares|marido|esposa|mulher|namorado|namorada|noivo|noiva|pai|mae|filho|filha|filhos|filhas|irmao|irma|irmaos|irmas|primo|prima|tio|tia|avo|avos|sogro|sogra|genro|nora|amigo|amiga|amigos|amigas|colega|colegas|chefe|hotel|pousada|hostel|hospedagem|airbnb|escola|faculdade|igreja|banco|seguradora|aeroporto|consulado|embaixada|locadora|hospital|clinica|trabalho';
const PEDIDO_HUMANO_FORA_SO_COM_POSSE = 'empresa|agencia|grupo|equipe|turma|time|escritorio|loja|negocio|pais';
const PEDIDO_HUMANO_SEM_TERCEIRO = String.raw`(?!\s+(?:que\s+(?:(?:me|nos)\s+(?:indic|recomend|convid|apresent|acompanh)\w*|(?:vai|vem|viaja|viajam)\s+comigo|(?:e|sao)\s+(?:${PEDIDO_HUMANO_POSSESSIVO}))|(?:indicad|recomendad)\w*\s+(?:por|pel[oa]s?)|(?:d[aeo]s?|n[ao]s?)\s+(?:(?:${PEDIDO_HUMANO_POSSESSIVO})\s+)?(?:${PEDIDO_HUMANO_FORA_DA_EMPRESA})|(?:d[aeo]s?|n[ao]s?)\s+(?:${PEDIDO_HUMANO_POSSESSIVO})\s+(?:${PEDIDO_HUMANO_FORA_SO_COM_POSSE}))\b)`;

// As regras, na ordem de produção; as duas últimas são novas. Todas globais porque são usadas
// só com matchAll. As que terminam num alvo levam o lookahead de terceiro.
const PEDIDO_HUMANO_REGRAS = [
  new RegExp(String.raw`\b(?:falar|conversar)\s+(?:diretamente\s+)?com\s+(?:(?:um|uma|o|a|algum|alguma)\s+)?(?:${PEDIDO_HUMANO_ALVO_AMPLO})\b${PEDIDO_HUMANO_SEM_TERCEIRO}`, 'g'),
  new RegExp(String.raw`\b(?:quero|preciso|prefiro|desejo|gostaria)(?:\s+de)?\s+(?:(?:um|uma|o|a)\s+)?(?:${PEDIDO_HUMANO_ALVO_DIRETO})\b${PEDIDO_HUMANO_SEM_TERCEIRO}`, 'g'),
  /\b(?:atendimento humano|atendimento com (?:um |uma )?(?:atendente|pessoa|responsavel))\b/g,
  // Não é "chame alguém": "se chama" (como se chama o passeio, minha esposa se chama Julia) e
  // "chamar de …" (me chama de Julia, pode chamar de Julia), que é o cliente dizendo o nome dele.
  new RegExp(String.raw`\b(?:me passa|me passe|me transfere|me transfira|me encaminha|me encaminhe|pode chamar(?!\s+de\b)|chame(?!\s+de\b)|(?<!\bse\s+)chama(?!\s+de\b))\b[\s\S]{0,60}\b(?:${PEDIDO_HUMANO_ALVO_DIRETO})\b${PEDIDO_HUMANO_SEM_TERCEIRO}`, 'g'),
  // "tem alguém aí?" e "tem alguém para me atender?": "alguém" só entra com "aí"/"para me
  // atender"; "tem alguém disponível" costuma ser sobre o passeio, não sobre atendimento.
  /\b(?:tem|ha)\s+(?:algum |alguma |um |uma )?(?:(?:atendente|humano|humana|responsavel|pessoa)\s+(?:ai|disponivel|(?:para|pra) me atender)|alguem\s+(?:ai|ae|(?:para|pra) me atender))\b/g,
  // Palavra solta ("Atendente", "Humano por favor"). "Julia" sozinha NÃO entra: é o nome
  // que o cliente responde quando a Bia pergunta o dele.
  /^\s*(?:(?:um|uma)\s+)?(?:atendente|humano|humana|responsavel|gerente)(?:\s+por\s*favor)?[!.?\s]*$/g,
  // Novas. "chama alguém pra mim": pedir que chamem uma pessoa, sem dizer qual. Fica colado ao
  // verbo (nada de "chama a atenção de alguém") e "se chama" não vale.
  new RegExp(String.raw`\b(?:pode chamar|chame|(?<!\bse\s+)chama)\s+(?:(?:um|uma|algum|alguma)\s+)?(?:alguem|pessoa)\b${PEDIDO_HUMANO_SEM_TERCEIRO}`, 'g'),
  // Novas. "preciso de ajuda de uma pessoa de verdade": só com verbo de pedido logo antes, para
  // que "você é uma pessoa de verdade?" (pergunta sobre a Bia) não abra a fila.
  new RegExp(String.raw`\b(?:quero|preciso|prefiro|desejo|gostaria)(?:\s+de)?\s+(?:ajuda\s+(?:de|da|do)\s+)?(?:(?:um|uma|o|a)\s+)?(?:pessoa|gente|alguem|atendente|humano|humana)\s+(?:de\s+verdade|de\s+carne\s+e\s+osso|real)\b`, 'g')
];

function entLimparTexto(valor, limite, manterFim) {
  let texto = '';
  if (typeof valor === 'string') texto = valor;
  else if (typeof valor === 'number' && Number.isFinite(valor)) texto = String(valor);
  texto = texto.replace(ENTRADA_CONTROLES, '').trim();
  if (texto.length <= limite) return texto;
  // Mensagens em lote têm o mais recente no fim: ao cortar, é o começo que se perde.
  return (manterFim ? texto.slice(-limite) : texto.slice(0, limite)).trim();
}

function entInteiroPositivo(valor) {
  let texto = '';
  if (typeof valor === 'number') texto = String(valor);
  else if (typeof valor === 'string') texto = valor.trim();
  if (!/^\d+$/.test(texto)) return null;
  const numero = Number(texto);
  return Number.isSafeInteger(numero) && numero > 0 ? numero : null;
}

function entEhVerdadeiro(valor) {
  return valor === true || (typeof valor === 'string' && valor.trim().toLowerCase() === 'true');
}

function entWhatsapp(valor) {
  let texto = '';
  if (typeof valor === 'number' && Number.isFinite(valor)) texto = String(valor);
  else if (typeof valor === 'string') texto = valor;
  const compacto = texto.replace(/[\s().-]/g, '');
  return ENTRADA_WHATSAPP.test(compacto) ? compacto : null;
}

function entHistorico(lista, limite) {
  if (!Array.isArray(lista)) return [];
  const itens = [];
  for (const item of lista) {
    if (!item || typeof item !== 'object') continue;
    const direcao = typeof item.direction === 'string' ? item.direction.trim().toLowerCase() : '';
    const papel = direcao === 'inbound' ? 'cliente' : direcao === 'outbound' ? 'atendimento' : null;
    const texto = entLimparTexto(item.content, ENTRADA_LIMITE_TEXTO_HISTORICO);
    if (papel && texto) itens.push({ papel, texto });
  }
  return itens.slice(-limite);
}

// 'reacao' | 'figurinha' | null para UMA linha (ou um item do histórico), já aparada.
function entTipoDeLinhaAutomatica(linha) {
  const forma = linha.trim().normalize('NFC');
  if (ENTRADA_REACAO.test(forma)) return 'reacao';
  if (ENTRADA_FIGURINHA.test(forma)) return 'figurinha';
  return null;
}

// Tira da mensagem as LINHAS que são só reação ou só figurinha. Sem nenhuma, devolve a
// mensagem exatamente como veio; com alguma, o que sobrou, aparado.
function entSemReacaoNemFigurinha(mensagem) {
  let reacoes = 0;
  let figurinhas = 0;
  const restantes = [];
  for (const linha of mensagem.split('\n')) {
    const tipo = entTipoDeLinhaAutomatica(linha);
    if (tipo === 'reacao') reacoes++;
    else if (tipo === 'figurinha') figurinhas++;
    else restantes.push(linha);
  }
  if (reacoes + figurinhas === 0) return { texto: mensagem, reacoes, figurinhas };
  return { texto: restantes.join('\n').trim(), reacoes, figurinhas };
}

// Forma de comparar mensagens de robô: minúsculas, sem acento, espaços e quebras colapsados.
function entComparavel(texto) {
  return texto.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// Onde começa, em `resto`, o item do lote cujo texto cortado pela regra do histórico é `texto`
// (item com mais de N caracteres chega ao histórico só com o começo); -1 se não está lá. Parte do
// corte do lote atual (separarLoteAtual), a mesma regra para o módulo, o nó 01 e o harness.
function entInicioDoItemNoLote(resto, texto) {
  let posicao = resto.lastIndexOf(texto);
  while (posicao >= 0) {
    const noComecoDeLinha = /(^|\n)\s*$/.test(resto.slice(0, posicao));
    if (noComecoDeLinha && resto.slice(posicao).slice(0, ENTRADA_LIMITE_TEXTO_HISTORICO).trim() === texto) return posicao;
    posicao = posicao > 0 ? resto.lastIndexOf(texto, posicao - 1) : -1;
  }
  return -1;
}

// Separa o LOTE ATUAL do histórico. O Conversas ordena o histórico por created_at e o manda com o lote
// no fim, MAS a resposta da Bia ao lote anterior (gravada depois de o cliente escrever o lote atual)
// vem depois dele: essa cauda de respostas não é do lote e continua em `anteriores`, no fim. Do último
// item do cliente para trás saem os que compõem a mensagem (a junção deles com "\n"); reação e
// figurinha na fronteira (que já saíram da mensagem) saem junto, se um item de texto do lote vier
// antes delas. Mensagem do cliente que ficou sem resposta antes do lote continua. Devolve:
//   anteriores   o histórico SEM o lote (a cauda de respostas fica nele);
//   itensDoLote  os itens de texto do lote, em ordem (sem reação nem figurinha);
//   antesDoLote  o item logo ANTES do lote, ou null: se é resposta da Bia, o lote anterior foi respondido.
// Sem nenhum item do cliente que case com a mensagem, nada sai e `antesDoLote` é o último item.
// É a ÚNICA regra deste corte: o nó 01 e o harness (prompts_e_corpo.mjs) chamam esta função.
function separarLoteAtual(historico, mensagem) {
  const itens = Array.isArray(historico) ? historico.slice() : [];
  const cauda = [];
  while (itens.length > 0 && itens[itens.length - 1].papel !== 'cliente') cauda.unshift(itens.pop());
  let resto = typeof mensagem === 'string' ? entSemReacaoNemFigurinha(mensagem).texto.trimEnd() : '';
  const lote = [];
  let pendentes = [];
  while (itens.length > 0) {
    const ultimo = itens[itens.length - 1];
    if (ultimo.papel !== 'cliente' || !ultimo.texto) break;
    if (entTipoDeLinhaAutomatica(ultimo.texto) !== null) {
      pendentes.push(itens.pop());
      continue;
    }
    const inicio = entInicioDoItemNoLote(resto, ultimo.texto);
    if (inicio < 0) break;
    resto = resto.slice(0, inicio).trimEnd();
    lote.unshift(itens.pop());
    pendentes = [];
  }
  itens.push(...pendentes.reverse());
  const anteriores = [...itens, ...cauda];
  const referencia = lote.length > 0 ? itens : anteriores;
  return { anteriores, itensDoLote: lote, antesDoLote: referencia.length > 0 ? referencia[referencia.length - 1] : null };
}

// Quantas mensagens do cliente ANTERIORES ao lote são iguais a `comparavel`, se isso é laço de
// robô; senão 0. É laço (b) com ao menos ENTRADA_LACO_MIN_OCORRENCIAS_SUSTENTADO ocorrências, haja
// ou não resposta da Bia na janela; ou (a) com ao menos ENTRADA_LACO_MIN_OCORRENCIAS delas e a Bia
// tendo respondido ao menos ENTRADA_LACO_MIN_RESPOSTAS vezes depois da primeira.
function entOcorrenciasAnteriores(comparavel, anteriores) {
  const indices = [];
  anteriores.forEach((item, indice) => {
    if (item.papel === 'cliente' && entComparavel(item.texto) === comparavel) indices.push(indice);
  });
  if (indices.length < ENTRADA_LACO_MIN_OCORRENCIAS) return 0;
  if (indices.length >= ENTRADA_LACO_MIN_OCORRENCIAS_SUSTENTADO) return indices.length;
  const respostas = anteriores.slice(indices[0] + 1).filter((item) => item.papel === 'atendimento').length;
  return respostas >= ENTRADA_LACO_MIN_RESPOSTAS ? indices.length : 0;
}

// A mensagem atual é laço de robô? A mensagem inteira repetida basta. Numa rajada (várias linhas) só
// contam as linhas com pelo menos ENTRADA_LACO_MIN_CARACTERES caracteres; as curtas (item de menu,
// "ok") são ignoradas: não bastam para silenciar e também não impedem o silêncio. É laço quando há
// ao menos uma linha longa e TODAS as longas passam por (a) ou (b); uma linha longa nova (a pergunta
// do cliente humano depois do "oi") reprova a rajada.
function entLaco(mensagem, anteriores) {
  const inteira = entComparavel(mensagem);
  if (inteira.length >= ENTRADA_LACO_MIN_CARACTERES && entOcorrenciasAnteriores(inteira, anteriores) > 0) return true;
  const linhasLongas = mensagem
    .split('\n')
    .map((linha) => entComparavel(linha))
    .filter((linha) => linha.length >= ENTRADA_LACO_MIN_CARACTERES);
  return linhasLongas.length > 0 && linhasLongas.every((linha) => entOcorrenciasAnteriores(linha, anteriores) > 0);
}

// Laço sustentado visto por ITEM do lote. O robô manda mensagens de várias linhas e cada lote traz
// uma mensagem estável (a mesma de sempre) e outra que varia: nenhuma linha é igual a um item
// inteiro, e o item variável impede o "tudo passa" de entLaco. Basta UM item do lote com
// ENTRADA_LACO_MIN_CARACTERES caracteres ou mais que já veio IGUAL em
// ENTRADA_LACO_MIN_OCORRENCIAS_SUSTENTADO ou mais mensagens anteriores do cliente (só a regra
// sustentada (b); a inicial (a) segue pedindo que tudo passe). `itensDoLote` são os itens do
// histórico que formam a mensagem atual: as cópias dentro do próprio lote não contam como anteriores.
function entLacoSustentadoPorItem(itensDoLote, anteriores) {
  return itensDoLote.some((item) => {
    const comparavel = entComparavel(item.texto);
    return comparavel.length >= ENTRADA_LACO_MIN_CARACTERES
      && entOcorrenciasAnteriores(comparavel, anteriores) >= ENTRADA_LACO_MIN_OCORRENCIAS_SUSTENTADO;
  });
}

function entConversaVazia() {
  return {
    conversation_id: null,
    lead_id: null,
    whatsapp: '',
    nome: '',
    mensagem: '',
    historico: [],
    na_fila_humana: false
  };
}

function entRejeitar(motivo, conversa) {
  return { valido: false, motivo, responder: false, motivo_silencio: 'entrada_invalida', alerta_laco: false, conversa };
}

function entSilenciar(motivoSilencio, conversa, alertaLaco) {
  return { valido: true, motivo: null, responder: false, motivo_silencio: motivoSilencio, alerta_laco: alertaLaco === true, conversa };
}

/**
 * Valida o corpo do webhook e devolve a conversa normalizada.
 *
 * `valido:false` = payload que o Conversas não produziria (vira incidente, sem resposta).
 * `valido:true` com `responder:false` = silêncio de propósito; `motivo_silencio` diz qual:
 *   so_emoji | mensagem_vazia | reacao | figurinha | mensagem_automatica_repetida.
 * Linhas de reação ("Reação: 👍") e de figurinha ("Sticker") saem de `conversa.mensagem`; se
 * nada sobra é silêncio. Mídia sem legenda ("[AUDIO]"), localização e contato seguem para a Bia.
 * `alerta_laco` é true só quando um laço de robô é silenciado logo depois de uma resposta da Bia (o item
 * antes do lote atual é dela: respondida → silenciada), para o workflow abrir o incidente. Silêncio
 * sustentado (o lote anterior também ficou sem resposta) não alerta; um robô que volta a ser respondido
 * alerta de novo na próxima transição, então o total é limitado pelas respostas da Bia. Em todo outro
 * retorno é false. Pedido explícito de atendimento humano nunca é silenciado pelo laço.
 * O histórico mantém o que veio: o Conversas manda o lote atual no fim, ou antes de respostas da Bia
 * gravadas depois dele (separarLoteAtual).
 */
function normalizarEntrada(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return entRejeitar('payload_invalido', entConversaVazia());
  }
  const whatsapp = entWhatsapp(body.whatsapp);
  // `original` ainda tem as linhas de reação: serve para saber se a mensagem veio vazia ou só de reação.
  const original = entLimparTexto(body.mensagem, ENTRADA_LIMITE_MENSAGEM, true);
  const semReacao = entSemReacaoNemFigurinha(original);
  const historicoLongo = entHistorico(body.historico, ENTRADA_LIMITE_HISTORICO_LACO);
  const conversa = {
    conversation_id: entInteiroPositivo(body.conversation_id),
    lead_id: entInteiroPositivo(body.lead_id),
    whatsapp: whatsapp === null ? '' : whatsapp,
    nome: entLimparTexto(body.nome, ENTRADA_LIMITE_NOME),
    mensagem: semReacao.texto,
    historico: historicoLongo.slice(-ENTRADA_LIMITE_HISTORICO),
    na_fila_humana: entEhVerdadeiro(body.na_fila_humana)
  };
  if (conversa.conversation_id === null) return entRejeitar('conversation_id_invalido', conversa);
  if (whatsapp === null) return entRejeitar('whatsapp_invalido', conversa);
  if (original === '') return entSilenciar('mensagem_vazia', conversa);
  if (conversa.mensagem === '') return entSilenciar(semReacao.reacoes > 0 ? 'reacao' : 'figurinha', conversa);
  if (ENTRADA_SO_EMOJI.test(conversa.mensagem)) return entSilenciar('so_emoji', conversa);
  const { anteriores, itensDoLote, antesDoLote } = separarLoteAtual(historicoLongo, conversa.mensagem);
  const laco = entLaco(conversa.mensagem, anteriores) || entLacoSustentadoPorItem(itensDoLote, anteriores);
  // Pedido explícito de atendimento humano nunca é silenciado pelo laço: tem de chegar ao handoff.
  if (laco && !detectarPedidoHumano(conversa.mensagem).explicito) {
    // Alerta: a Bia respondeu ao lote anterior (o item logo antes do lote é dela) e agora se cala.
    return entSilenciar('mensagem_automatica_repetida', conversa, antesDoLote !== null && antesDoLote.papel === 'atendimento');
  }
  return { valido: true, motivo: null, responder: true, motivo_silencio: null, alerta_laco: false, conversa };
}

/**
 * Pedido explícito de atendimento humano na mensagem do cliente.
 * Devolve { explicito, evidencia }; `evidencia` é o trecho (sem acento, minúsculo) que casou.
 * Falar com alguém de FORA da empresa ("a equipe do hotel", "alguém da família", "a pessoa
 * que me indicou") não conta; nem perguntar "você é uma pessoa de verdade?".
 */
function detectarPedidoHumano(mensagem) {
  const texto = typeof mensagem === 'string' ? mensagem : '';
  const normalizada = texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]/gu, '');
  for (const regra of PEDIDO_HUMANO_REGRAS) {
    for (const achado of normalizada.matchAll(regra)) {
      const antes = normalizada.slice(Math.max(0, achado.index - 45), achado.index);
      // Recusa explícita ("não quero falar com atendente") não é pedido.
      const negado = /\b(?:nao|nem)\s+(?:(?:quero|preciso|prefiro|desejo|gostaria)\s+(?:de\s+)?)?$/.test(antes);
      const dentro = /\bnao\s+(?:quero|preciso|prefiro|desejo)\b/.test(achado[0]);
      if (!negado && !dentro) return { explicito: true, evidencia: achado[0].trim() };
    }
  }
  return { explicito: false, evidencia: '' };
}

// --- exports ---
module.exports = { normalizarEntrada, detectarPedidoHumano, separarLoteAtual };
