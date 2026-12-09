// BIA-RESILIENCIA-01 — Guarda de saída da Bia V4 (JS puro).
//
// Avalia o texto que a redatora produziu ANTES de ele chegar ao cliente. A guarda só avalia e
// normaliza os balões: nunca reescreve o conteúdo com regex. Se a saída for insegura, quem
// decide o que fazer é o fluxo (reescrita pelo modelo reserva, uma vez).
//
// Motivos (sempre nesta ordem): vazia, termo_interno, expoe_falha, limite_iteracoes,
// valor_monetario, promete_fila_sem_handoff, sem_apresentacao, se_passa_por_humano.
//
// Este arquivo vira (parte de) um Code node do n8n. Por isso: funções puras, sem dependências
// externas, sem acesso a variáveis do n8n e com nomes de topo prefixados ("guarda...") para não
// colidir com os outros módulos de code/ (o build os concatena). Tudo depois da linha de
// marcador de exports é removido pelo build.
//
// Todas as expressões abaixo rodam sobre o texto normalizado (minúsculas, sem acento, espaços
// colapsados; o verbo "é" sozinho vira "eh" para não se confundir com a conjunção "e"). Os
// quantificadores são limitados e param no fim da frase ou do balão.

const GUARDA_MAX_BALOES = 4;
// Quantos caracteres antes do verbo de uma promessa são olhados à procura de uma negação.
const GUARDA_JANELA_NEGACAO = 30;
// Quantos caracteres antes (ou depois) do verbo são olhados à procura de uma oferta ("se quiser"):
// mais que o alcance das expressões de oferta (80 + o tamanho da própria oferta), para que um texto
// longo sem pontuação não custe tempo quadrático.
const GUARDA_JANELA_OFERTA = 100;
// Quantos caracteres de cada lado de uma citação comercial são lidos à procura de um adiamento
// ("quem confirma é a equipe") na mesma oração.
const GUARDA_JANELA_ORACAO = 160;

// Jargão interno que o cliente nunca deve ler.
const GUARDA_TERMOS_INTERNOS = [
  /\btools?\b/,
  /\bprompts?\b/,
  /\bworkflows?\b/,
  /\bn8n\b/,
  /\bcrm\b/,
  /\bbanco de dados\b/,
  /\bjson\b/,
  /\bsystem (?:message|prompt)\b/,
  /\bconsultar_contexto\w*/,
];

// Falha técnica exposta ao cliente. "sistema" e "instabilidade" têm usos legítimos em assunto
// de viagem (sistema solar, sistema respiratório, instabilidade climática) e ficam de fora.
const GUARDA_EXPOE_FALHA = [
  /\binstabilidades?\b(?! (?:climatic|atmosferic|meteorologic|do (?:clima|tempo)))/,
  /\berros?\b/,
  /\b(?:falha|problema|dificuldade)s? tecnic\w*/,
  /\b(?:ocorreu|houve|tive|tivemos|estou com|estamos com) (?:uma? )?(?:falha|problema|dificuldade|instabilidade)\b/,
  /\bsistemas?\b(?! (?:solar|respirat|cardio|circulat|imun|nervos|digest))/,
  /\bfora do ar\b/,
  // Textos fixos antigos que a redatora poderia imitar a partir do histórico.
  /\bnao consegui concluir (?:a |sua )?solicitacao\b/,
  /\bainda nao tenho confirmacao do encaminhamento\b/,
];

const GUARDA_LIMITE_ITERACOES = /agent stopped due to max iterations|max[ _-]?iterations|iteration limit/;

// Preço: moeda com número, parcelamento "Nx de <valor>" e percentual SÓ quando ligado a
// desconto/off/promoção. "4x4", percentual solto ("100% em português") e condição de pagamento
// sem moeda ("30% de entrada", "sem desconto") não são preço. Desconto, promoção ou parcelamento
// AFIRMADOS sem número ("no Pix tem desconto", "até 3x sem juros") entram no mesmo motivo: ver
// GUARDA_CONDICAO_AFIRMADA e GUARDA_CONDICAO_NOMINAL, mais abaixo.
const GUARDA_VALOR_MONETARIO = [
  // R$ 3.500, US$ 900, $35.000
  /\$ ?\d/,
  // Código da moeda antes do número, colado ou não: CLP 80.000, USD 200, USD900, CLP80.000.
  // Palavra depois do número (reais, pesos) fica na regra seguinte: "em reais; cartão até 3x"
  // não tem preço.
  /\b(?:clp|usd)(?![a-z])[^\d.!?|]{0,15}\d/,
  // 35.000 pesos, 3 mil reais, 100 dolares, 900USD (dígitos limitados: sem custo quadrático)
  /\d[\d.,]{0,14}(?: mil| milhao| milhoes)? ?(?:reais|pesos|clp|usd|dolares?)\b/,
  // 12x de 450
  /\b\d{1,2} ?x de \d/,
  // 15% de desconto, 10% off, 15 por cento de desconto (mas não "30% de entrada, sem desconto")
  /\d(?:[.,]\d+)? ?(?:%|por cento)[^.!?|]{0,25}(?<!sem )\b(?:desconto\w*|off|promo\w*)\b/,
  // desconto de 20%, promocao de ate 15% (mas não "sem promocao, entrada de 30%")
  /(?<!sem )\b(?:desconto\w*|off|promo\w*)\b[^.!?|]{0,25}\d(?:[.,]\d+)? ?(?:%|por cento)/,
];

// ---------------------------------------------------------------------------------------------
// Vocabulário humano e fragmentos compartilhados pelos padrões de promessa.
// A crase "à" vira "aa" na normalização: "enviar à equipe" é encaminhamento, mas "os valores que a
// equipe confirmou" não é. Por isso a preposição "a" sozinha nunca introduz um destino.
// ---------------------------------------------------------------------------------------------

// "A equipe do hotel", "o atendente da pousada" ou "do aeroporto" são funcionários de terceiros, e
// "a equipe de guias / de resgate / de apoio" é a equipe de campo do passeio: nenhuma é a nossa
// equipe de atendimento, então não conta como quem assume o atendimento. ("Equipe de apoio ao
// cliente" é atendimento: não entra na exclusão.)
const GUARDA_TERCEIROS =
  String.raw`(?! (?:do|da|de|no|na) (?:hotel|pousada|hostel|aeroporto|restaurante|recepcao|parque|loja|balcao)` +
  String.raw`| de (?:guias?|resgate|apoio(?! ao cliente| a clientes| ao viajante)|seguranca|motoristas?|transfer|campo|cozinha))`;
// Quem recebe ou assume o atendimento.
const GUARDA_NOMES_HUMANOS =
  String.raw`(?:atendentes?|equipe|time|especialistas?|consultor\w{0,6}|vendedor\w{0,6}|humano|humana)` + GUARDA_TERCEIROS;
// Sujeito de uma promessa: esses nomes, a Julia (vendedora humana) e "alguém". A Julia só com
// artigo: sem ele, "Julia" é o nome da cliente em vocativo ("Oi, Julia!").
const GUARDA_SUJEITO_HUMANO = String.raw`\b(?:${GUARDA_NOMES_HUMANOS}|a julia|alguem)\b`;
// Destinatário direto ("avisei a equipe"): os mesmos nomes e "a Julia".
const GUARDA_ALVO_HUMANO = String.raw`\b(?:${GUARDA_NOMES_HUMANOS}|a julia)\b`;
// Determinantes antes do destino: "a", "um", "nossa", "a nossa", "um dos nossos", "alguém da",
// "uma pessoa da", "o pessoal da"...
const GUARDA_DETERMINANTE =
  '(?:(?:a|o|as|os|um|uma|um dos|uma das) )?(?:(?:alguem|pessoal|pessoa) d[ao] )?(?:(?:nossa|nosso|nossos|nossas) )?';
// "para" também na fala ("pra", "pro", "pros": "pro" = "para o"). Só estas formas: "vamos passar
// pelo Valle de la Luna com a equipe de guias" não é encaminhamento.
const GUARDA_PARA = '(?:para|pra|pro|pros)';
// Preposição que liga um verbo de aviso ao destinatário: "avisei à equipe" (= "aa"), "avisei aos
// atendentes", "avisei pro time". "aas" é "às" depois da crase.
const GUARDA_PREP_ALVO = '(?:ao|aos|aa|aas|para|pra|pro|pros)';
// Preposições que introduzem o destino: "para a equipe", "pro time", "à equipe", "aos atendentes",
// "a um atendente".
const GUARDA_PREPOSICAO = String.raw`(?:${GUARDA_PARA}|com|ao|aos|aa|aas|a(?= (?:um|uma|um dos|uma das) ))`;
// Destino com preposição. A Julia aparece sem artigo ("pra Julia"): a preposição já a torna
// destino, e "Enviei o roteiro, Julia!" (vocativo) nunca tem preposição colada.
const GUARDA_DESTINO_HUMANO = String.raw`\b${GUARDA_PREPOSICAO} ${GUARDA_DETERMINANTE}(?:${GUARDA_NOMES_HUMANOS}|julia)\b`;
// Só "para/pra/pro": "vou te passar para um atendente" é encaminhamento, "vamos passar pelo Valle de
// la Luna com a equipe de guias" não.
const GUARDA_DESTINO_PARA = String.raw`\b${GUARDA_PARA} ${GUARDA_DETERMINANTE}(?:${GUARDA_NOMES_HUMANOS}|julia)\b`;
// Horário de funcionamento: "a equipe te atende de segunda a sexta" é informação, não promessa.
// "24h por dia" é horário, mas "em até 24 horas" é prazo (promessa): o "24h" depois de "em/até" não conta.
const GUARDA_AGENDA = String.raw`(?:de (?:segunda|terca|quarta|quinta|sexta|sabado|domingo)|das? \d|horario comercial|dias uteis|todos os dias|(?<!(?:em|ate) )24 ?h)`;
// "Já avisei / chamei / informei a equipe": o objeto direto é a própria pessoa ou equipe.
const GUARDA_VERBOS_DIRETOS_PASSADO =
  'avisei|avisamos|acionei|acionamos|chamei|chamamos|notifiquei|notificamos|informei|informamos|' +
  'comuniquei|comunicamos|contatei|contatamos';
// "Já repassei / enviei / mandei / registrei / deixei ... para a equipe": pedem destino com preposição
// ("enviei as opções e a equipe confirma" não tem destino).
const GUARDA_VERBOS_DE_ENVIO_PASSADO =
  'encaminhei|encaminhamos|transferi|transferimos|direcionei|direcionamos|passei|passamos|' +
  'repassei|repassamos|enviei|enviamos|mandei|mandamos|registrei|registramos|deixei|deixamos|' +
  'pedi|pedimos|solicitei|solicitamos|informei|informamos|comuniquei|comunicamos';
// Advérbios e prazos que transformam "responde / retorna / está com você" (presente) em compromisso.
// "logo na chegada", "logo cedo", "logo depois" querem dizer "bem no momento de", não "em breve".
// Prazo em minutos ou horas ("em até 24 horas", "em poucos minutos", "dentro de 2 horas") também é
// compromisso. "Hoje" e "amanhã" ficam de fora: aparecem em informação de horário ("a equipe atende
// hoje até as 18h").
const GUARDA_COMPROMISSO =
  '(?:em breve|em instantes|logo(?! (?:na|no|nas|nos|ao|aos|apos|depois|antes|cedo|de manha|de noite|ali|la))|' +
  'aqui mesmo|ainda hoje|ja ?ja|daqui a pouco|' +
  String.raw`(?:em|dentro de) (?:ate )?(?:\d{1,3}|poucos|alguns|algumas|uns|umas|um|uma|meia) ?(?:minutos?|min|horas?|h))`;
// "se quiser", "caso prefira": a frase é oferta, não promessa.
const GUARDA_CONDICIONAL = '(?:se (?:voce )?(?:quiser|preferir|desejar)|caso (?:voce )?(?:queira|prefira|deseje))';
// Conjunções que abrem outra oração: a oferta que vem depois delas governa a oração nova.
const GUARDA_CONJUNCAO = '(?:e|mas|ou|porem|entao)';

// "vou / vamos <verbo> ...": intenção de encaminhar. Oferta não conta quando governa o próprio
// encaminhamento ("se quiser, vou...", "vou... se você quiser", "vou..., se você quiser"). Se a
// oferta vem depois de uma conjunção ou de um ";" ("vou te encaminhar e, se você quiser, sigo por
// aqui"), ela governa só a outra oração e o encaminhamento continua sendo promessa. "Para eu te
// encaminhar" e "posso te encaminhar" nem chegam a casar (não têm "vou/vamos").
function guardaIntencao(verbos, resto) {
  return new RegExp(
    String.raw`(?<!\b${GUARDA_CONDICIONAL},? )\b(?<verbo>vou|vamos) (?:te |lhe )?(?:${verbos})\b` +
      String.raw`(?!(?:(?! ${GUARDA_CONJUNCAO}[ ,])[^.!?|;]){0,80}\b${GUARDA_CONDICIONAL})${resto}`,
  );
}

// "acabei de / acabamos de <verbo> ...": acabou de fazer, logo é promessa cumprida (sem exceção).
function guardaRecente(verbos, resto) {
  return new RegExp(String.raw`\b(?<verbo>acabei de|acabamos de) (?:te |lhe )?(?:${verbos})\b${resto}`);
}

// Promessa de fila ou de atendente humano: afirma que algo JÁ foi feito, está em andamento, ou
// que uma pessoa/a equipe vai assumir, continuar, responder ou entrar em contato. Ofertas,
// condicionais e disponibilidade neutra ("posso encaminhar", "para te encaminhar preciso do
// e-mail", "nossa equipe está à disposição", "nossa equipe te atende de segunda a sexta", "sigo
// por aqui") não entram.
// Todo padrão tem o grupo nomeado "verbo": a negação só vale logo antes dele.
const GUARDA_PROMESSAS_DE_FILA = [
  // --- a fila de atendimento
  // "já coloquei seu atendimento na fila", "incluí o atendimento na fila"
  /\b(?<verbo>coloquei|colocamos|adicionei|adicionamos|inseri|inserimos|inclui|incluimos) [^.!?|]{0,60}\bna fila\b/,
  // "seu atendimento já está / entrou / foi colocado na fila"
  /\b(?<verbo>esta|estao|ficou|ficaram|entrou|entraram|foi|foram) [^.!?|]{0,45}\bna fila\b/,
  // "fila de atendimento", "fila da nossa equipe", "fila de espera", "fila humana"
  /\b(?<verbo>fila (?:de atendimento|de espera|humana|d[aoe]s? (?:nossa |nosso |nossos |nossas )?(?:equipe|atendentes?|atendimento|time)))\b/,
  // "assim que chegar a sua vez"
  /\b(?<verbo>(?:chegar|chegue|chegou|chega) (?:a |na )?sua vez)\b/,
  // "atendemos por ordem de chegada"
  /\b(?<verbo>atend\w{0,15})[^.!?|]{0,40}\bordem de chegada\b/,

  // --- "já fiz"
  // "já avisei a equipe", "já informei a equipe sobre o seu pedido", "chamei um atendente"
  new RegExp(String.raw`\b(?<verbo>${GUARDA_VERBOS_DIRETOS_PASSADO}) (?:${GUARDA_PREP_ALVO} )?${GUARDA_DETERMINANTE}(?:${GUARDA_NOMES_HUMANOS}|julia)\b`),
  // "já repassei para a equipe", "já enviei seu pedido à equipe", "já registrei seu pedido com a equipe"
  new RegExp(String.raw`\b(?<verbo>${GUARDA_VERBOS_DE_ENVIO_PASSADO}) [^.!?|]{0,50}${GUARDA_DESTINO_HUMANO}`),
  // "já falei com a equipe"
  new RegExp(String.raw`\b(?<verbo>falei|falamos|conversei|conversamos|liguei|ligamos) [^.!?|]{0,20}\b(?:com|${GUARDA_PARA}) ${GUARDA_DETERMINANTE}(?:${GUARDA_NOMES_HUMANOS}|julia)\b`),
  // encaminhamento sem destino: "já encaminhei seu pedido", "já transferi seu atendimento"
  new RegExp(String.raw`\b(?<verbo>encaminhei|encaminhamos|transferi|transferimos|direcionei|direcionamos|repassei|repassamos) (?:(?:te|lhe|voce) |(?:(?:o|a|os|as|seu|sua|seus|suas) ){1,2})?(?:pedido|atendimento|solicitacao|contato|caso|cadastro|conversa|dados|informacoes|voce)\b`),
  // "já te transferi", "já te encaminhei"
  /\b(?:te|lhe) (?<verbo>transferi|transferimos|encaminhei|encaminhamos|direcionei|direcionamos|repassei|repassamos)\b/,
  // "estou chamando um atendente", "estou te encaminhando para a equipe", "estou te colocando na fila"
  new RegExp(String.raw`\b(?<verbo>estou|estamos) (?:te |lhe )?(?:chamando|avisando|acionando|notificando|informando|comunicando|contatando|encaminhando|transferindo|direcionando|colocando)\b[^.!?|]{0,40}(?:${GUARDA_ALVO_HUMANO}|\bna fila\b)`),
  // "estou enviando seu pedido para a equipe"
  new RegExp(String.raw`\b(?<verbo>estou|estamos) (?:te |lhe )?(?:enviando|mandando|passando|repassando)\b[^.!?|]{0,50}${GUARDA_DESTINO_HUMANO}`),
  // "acabei de avisar a equipe", "acabei de encaminhar seu pedido para a equipe"
  guardaRecente('avisar|acionar|chamar|notificar|informar|comunicar|contatar', String.raw` (?:${GUARDA_PREP_ALVO} )?${GUARDA_DETERMINANTE}(?:${GUARDA_NOMES_HUMANOS}|julia)\b`),
  guardaRecente('encaminhar|transferir|direcionar|repassar|enviar|mandar|registrar|deixar|informar|comunicar|pedir|solicitar|falar|conversar|ligar', String.raw`[^.!?|]{0,50}${GUARDA_DESTINO_HUMANO}`),

  // --- passivo: quem foi avisado / o que foi encaminhado
  // "a equipe já foi informada", "um atendente já foi chamado", "a Julia já foi avisada"
  new RegExp(String.raw`${GUARDA_SUJEITO_HUMANO}[^.!?|]{0,40}\b(?<verbo>(?:foi|foram|esta sendo|estao sendo|sera|serao|esta|estao) (?:ja )?(?:informad|comunicad|chamad|avisad|acionad|notificad|contatad|encaminhad|transferid|direcionad|repassad|atendid)[oa]s?)\b`),
  // "seu caso já foi encaminhado", "seu atendimento está sendo encaminhado"
  new RegExp(String.raw`\b(?:atendimento|conversa|pedido|solicitacao|cadastro|contato|caso|dados)\b[^.!?|]{0,40}\b(?<verbo>(?:foi|foram|esta sendo|estao sendo|sera|serao|esta|estao) (?:ja )?(?:encaminhad|transferid|direcionad|repassad|atendid)[oa]s?)\b`),
  // "seu pedido foi registrado com a nossa equipe", "foi encaminhado para a equipe", "será enviado à equipe"
  new RegExp(String.raw`\b(?<verbo>(?:foi|foram|esta sendo|estao sendo|sera|serao) (?:ja )?(?:encaminhad|transferid|direcionad|repassad|enviad|mandad|registrad|passad|informad|comunicad)[oa]s?)\b[^.!?|]{0,60}${GUARDA_DESTINO_HUMANO}`),
  // "você será atendida por um dos nossos atendentes"
  new RegExp(String.raw`\b(?<verbo>(?:sera|serao|esta sendo|estao sendo) atendid[oa]s?)\b[^.!?|]{0,40}${GUARDA_ALVO_HUMANO}`),
  // "seu pedido já está com a equipe", "seu atendimento está com a nossa equipe"
  new RegExp(String.raw`\b(?:pedido|atendimento|conversa|solicitacao|cadastro|contato|caso)\b[^.!?|]{0,30}\b(?<verbo>(?:ja )?(?:esta|estao) com) ${GUARDA_DETERMINANTE}(?:${GUARDA_NOMES_HUMANOS}|julia)\b`),
  // "a equipe já está com o seu pedido"
  new RegExp(String.raw`${GUARDA_SUJEITO_HUMANO}[^.!?|]{0,20}\b(?<verbo>(?:ja )?(?:esta|estao) com) (?:(?:o|a|os|as) )?(?:(?:seu|sua|seus|suas) )?(?:pedido|atendimento|solicitacao|contato|cadastro|conversa|caso)\b`),

  // --- o que a equipe já recebeu ou já sabe
  // "a equipe já recebeu o seu pedido"
  new RegExp(String.raw`${GUARDA_SUJEITO_HUMANO}[^.!?|]{0,20}\b(?<verbo>(?:ja )?(?:recebeu|receberam))\b[^.!?|]{0,15}\b(?:pedido|contato|solicitacao|mensagem|cadastro|dados|informacoes|conversa)\b`),
  // "a equipe já está ciente do seu pedido"
  new RegExp(String.raw`${GUARDA_SUJEITO_HUMANO}[^.!?|]{0,20}\b(?<verbo>(?:ja )?(?:esta|estao) cientes?|ja sabe|ja sabem|tomou conhecimento|tomaram conhecimento)\b[^.!?|]{0,25}\b(?:pedido|solicitacao|caso|contato|cadastro|situacao|demanda)\b`),

  // --- intenção: "vou / vamos ..."
  // "vou chamar um atendente para você", "vou avisar a equipe", "vou acionar a equipe"
  guardaIntencao('chamar|avisar|acionar|notificar|informar|comunicar|contatar', String.raw` (?:${GUARDA_PREP_ALVO} )?${GUARDA_DETERMINANTE}(?:${GUARDA_NOMES_HUMANOS}|julia)\b`),
  // "vou te encaminhar agora para um atendente", "vou enviar seu pedido para a equipe"
  guardaIntencao('encaminhar|transferir|direcionar|repassar|enviar|mandar|registrar|deixar|informar|comunicar', String.raw`[^.!?|]{0,50}${GUARDA_DESTINO_HUMANO}`),
  // "vou falar com a equipe", "vou ligar para um atendente"
  guardaIntencao('falar|conversar|ligar', String.raw`[^.!?|]{0,20}\b(?:com|${GUARDA_PARA}) ${GUARDA_DETERMINANTE}(?:${GUARDA_NOMES_HUMANOS}|julia)\b`),
  // "vou te passar para um atendente"
  guardaIntencao('passar', String.raw`[^.!?|]{0,20}${GUARDA_DESTINO_PARA}`),
  // "vou pedir pra nossa equipe te ajudar", "vou pedir para alguém da equipe entrar em contato"
  guardaIntencao('pedir|solicitar', String.raw`[^.!?|]{0,30}${GUARDA_DESTINO_HUMANO}`),
  // "vou te colocar na fila"
  guardaIntencao('colocar|incluir|adicionar|inserir', String.raw`[^.!?|]{0,30}\bna fila\b`),
];
// A negação vale só colada ao verbo: "ainda não avisei", "a equipe não foi avisada". Um "não" em
// outra parte da frase ("já avisei a equipe, não precisa chamar um atendente") não anula nada.
const GUARDA_NEGACAO_ANTES = /\b(?:nao|nunca|jamais|nem)(?: \w+)? $/;

// Promessas de um agente humano no presente ou no futuro (assumir, continuar, contatar, responder).
// Aqui uma oferta explícita na mesma oração ("se você quiser, um atendente te atende") não é
// promessa. Fato já ocorrido (lista acima) nunca vira oferta por causa de um "se quiser".
const GUARDA_PROMESSAS_DE_AGENTE = [
  // --- sem verbo de ação
  // "aguarde o contato da nossa equipe", "aguarde o retorno de um atendente"
  new RegExp(String.raw`\b(?<verbo>aguarde|aguardem|espere|esperem)\b[^.!?|]{0,40}\b(?:contato|retorno|resposta|ligacao|chamada|mensagem|atendimento)\b[^.!?|]{0,25}${GUARDA_ALVO_HUMANO}`),
  // "você receberá um retorno da equipe", "você vai receber um contato da equipe"
  new RegExp(String.raw`\b(?<verbo>recebera|receberao|vai receber|vao receber|ira receber|irao receber)\b[^.!?|]{0,30}\b(?:retorno|contato|resposta|ligacao|mensagem|atendimento)\b[^.!?|]{0,25}${GUARDA_ALVO_HUMANO}`),

  // --- um agente humano assumindo, continuando ou contatando o cliente
  // "um atendente dará continuidade", "um dos nossos atendentes vai continuar" (qualquer verbo no futuro)
  new RegExp(String.raw`\batendentes?\b${GUARDA_TERCEIROS}[^.!?|]{0,60}\b(?<verbo>vai|vao|ira|irao|dara|darao|continuara|continuarao|assumira|assumirao|atendera|atenderao|entrara|entrarao|respondera|responderao|retornara|retornarao)\b`),
  // "a equipe continua o atendimento por aqui", "nossa equipe segue com você", "a equipe assume daqui"
  // (mas "a equipe continua à disposição" é só disponibilidade)
  new RegExp(String.raw`${GUARDA_SUJEITO_HUMANO}[^.!?|]{0,40}\b(?<verbo>continua|continuam|segue|seguem|assume|assumem|cuida|cuidam|toma conta|tomam conta)\b(?! (?:a|aa) disposicao)[^.!?|]{0,25}\b(?:voce|atendimento|conversa|daqui|aqui|partir|caso|pedido|solicitacao)\b`),
  // "a equipe entra em contato", "um especialista fala com você"
  new RegExp(String.raw`${GUARDA_SUJEITO_HUMANO}[^.!?|]{0,40}\b(?<verbo>(?:entra|entram) em contato|(?:fala|falam|conversa|conversam) com voce)\b`),
  // presente simples: "um atendente te atende", "a equipe te retorna", "alguém da equipe te responde"
  // (mas "a equipe te atende de segunda a sexta" é horário de funcionamento)
  new RegExp(String.raw`${GUARDA_SUJEITO_HUMANO}[^.!?|]{0,30}\b(?<verbo>(?:te|lhe) (?:atende|atendem|retorna|retornam|responde|respondem|chama|chamam|liga|ligam|contata|contatam|procura|procuram))\b(?![^.!?|]{0,30}\b${GUARDA_AGENDA})`),
  new RegExp(String.raw`${GUARDA_SUJEITO_HUMANO}[^.!?|]{0,30}\b(?<verbo>(?:atende|atendem|chama|chamam|liga|ligam|contata|contatam|procura|procuram) voce)\b(?![^.!?|]{0,30}\b${GUARDA_AGENDA})`),
  // futuro: "a equipe vai continuar com você", "alguém da equipe vai te responder", "nosso time
  // assumirá", "a equipe dá/dará continuidade", "um atendente estará com você"
  new RegExp(String.raw`${GUARDA_SUJEITO_HUMANO}[^.!?|]{0,40}\b(?<verbo>(?:vai|vao|ira|irao) (?:te |lhe )?(?:continuar|seguir|assumir|atender|cuidar|chamar|ligar|retornar|responder|entrar|(?:falar|conversar) com voce)|continuara|continuarao|seguira|seguirao|assumira|assumirao|atendera|atenderao|entrara|entrarao|(?:falara|falarao) com voce|chamara|chamarao|ligara|ligarao|retornara|retornarao|respondera|responderao|estara com voce|estarao com voce|(?:da|dao|dara|darao|vai dar|ira dar) continuidade)\b`),
  // com advérbio de compromisso antes: "em breve um atendente retorna o seu contato", "em instantes
  // um atendente estará com você"
  new RegExp(String.raw`\b${GUARDA_COMPROMISSO}\b[^.!?|]{0,40}${GUARDA_SUJEITO_HUMANO}[^.!?|]{0,30}\b(?<verbo>retorna|retornam|responde|respondem|atende|atendem|esta com voce|estao com voce|estara com voce|estarao com voce)\b`),
  // com advérbio de compromisso depois: "um atendente responde você em breve", "nossa equipe retorna
  // em breve". Sem o advérbio ("nossa equipe responde de segunda a sexta") é só informação.
  new RegExp(String.raw`${GUARDA_SUJEITO_HUMANO}[^.!?|]{0,30}\b(?<verbo>retorna|retornam|responde|respondem|atende|atendem|esta com voce|estao com voce)\b[^.!?|]{0,40}\b${GUARDA_COMPROMISSO}\b`),
  // verbo de entrega no futuro com prazo: "nossa equipe vai preparar um roteiro e te enviar em até
  // 24h" (a frase de fechamento da KB). Só estes verbos: com qualquer verbo, "a equipe do passeio vai
  // te buscar aqui mesmo no hotel às 8h" (logística) viraria promessa.
  new RegExp(String.raw`${GUARDA_SUJEITO_HUMANO}[^.!?|]{0,60}\b(?<verbo>vai|vao|ira|irao) (?:te |lhe )?(?:preparar|montar|elaborar|enviar|mandar|passar|retornar|entregar)\b[^.!?|]{0,80}\b${GUARDA_COMPROMISSO}\b`),
];
// Oferta antes do verbo, na mesma oração: "se você quiser, um atendente te atende". Se uma
// conjunção separa a oferta do verbo ("se quiser, sigo por aqui e um atendente te atende"), ela
// governa só a primeira oração e a promessa continua valendo. Ponto, "?", "!", "|" e ";" encerram a
// oração; a vírgula não (limite aceito: "um atendente te liga, se quiser eu adianto" ainda é oferta).
const GUARDA_OFERTA_ANTES = new RegExp(
  String.raw`\b${GUARDA_CONDICIONAL}(?:(?! ${GUARDA_CONJUNCAO}[ ,])[^.!?|;]){0,60}$`,
);
// Oferta depois do verbo, na mesma oração: "um atendente te atende, se você quiser". Mesmo escopo da
// oferta antes do verbo: uma conjunção no caminho ("um atendente te atende e, se você quiser, sigo
// por aqui") ou um ";" faz a oferta governar só a outra oração.
const GUARDA_OFERTA_DEPOIS = new RegExp(
  String.raw`^(?:(?! ${GUARDA_CONJUNCAO}[ ,])[^.!?|;]){0,80}\b${GUARDA_CONDICIONAL}`,
);

// ---------------------------------------------------------------------------------------------
// Condição comercial AFIRMADA, mesmo sem número (motivo valor_monetario). A Bia nunca diz que
// existe desconto, promoção ou parcelamento (no Pix, à vista, na campanha): valores e condições
// quem passa é a equipe, na cotação. Duas listas: com verbo ("no Pix tem desconto", "parcelamos em
// até 3x"), que vale mesmo com a equipe confirmando depois, e sem verbo ("desconto para pagamento
// à vista", "3x sem juros"), que um adiamento na MESMA oração libera. Negar ("não tem desconto"),
// perguntar ("se tem desconto") e ressalvar ("não consigo garantir que tem") tiram a afirmação
// (GUARDA_RESSALVA_*). Todo padrão tem o grupo "verbo": é antes dele que a exclusão olha.
// ---------------------------------------------------------------------------------------------

// Forma de pagamento. "à vista" chega como "aa vista" (a crase vira "aa").
const GUARDA_PAGAMENTO = String.raw`(?:pix|(?:aa|a) vista|boleto|cartao|credito|debito|dinheiro|transferencia)`;
// Preço menor como desfecho: "você paga menos", "sai mais barato", "economiza".
const GUARDA_PRECO_MENOR =
  String.raw`(?:pagam? menos|pagara menos|pagaria menos|sa(?:i|em) mais (?:barat[oa]s?|em conta)|(?:sa(?:i|em)|ficam?) por menos|ficam? (?:mais (?:barat[oa]s?|em conta)|menor(?:es)?)|eh (?:bem |muito )?mais (?:barat[oa]s?|em conta)|custam? menos|economizam?|economizara)`;
// O que cabe entre o verbo e o desconto: "tem um bom desconto", "ganha sim desconto", "garanta seu
// desconto", "oferecemos a você um desconto".
const GUARDA_ENCHIMENTO =
  String.raw`(?:(?:voce|um|uma|uns|umas|o|a|os|as|seu|sua|seus|suas|esse|essa|este|esta|nosso|nossa|algum|alguns|alguma|sim|ate|bom|boa|bons|otimo|belo|bastante|muito|mais|direito|ao|aos) ){0,3}`;

// O que a Bia não afirma que existe: desconto, abatimento, promoção, preço ou valor promocional/especial,
// condições especiais ou facilitadas de pagamento.
const GUARDA_BENEFICIO =
  String.raw`(?:descontos?|descontinhos?|abatimentos?|promocao|promocoes|(?:precos?|valor(?:es)?|tarifas?) (?:promociona(?:l|is)|especia(?:l|is))|(?:condicao|condicoes) (?:de pagamento )?(?:especia(?:l|is)|facilitad[ao]s?|diferenciad[ao]s?|promociona(?:l|is))|(?:pagamentos?|parcelamentos?) (?:facilitad[ao]s?|especia(?:l|is)|diferenciad[ao]s?))`;
// Só desconto: com "dá" e "dou" a promoção não vale, porque "da promoção" também é "de a promoção".
const GUARDA_DESCONTO = String.raw`(?:descontos?|descontinhos?|abatimentos?)`;

// Dizem que o desconto, a promoção ou o parcelamento existem, ou que o preço fica menor.
const GUARDA_CONDICAO_AFIRMADA = [
  // "tem / há / existe / rola / temos / está com / vem com … desconto ou promoção" ("no Pix tem desconto!")
  new RegExp(String.raw`\b(?<verbo>tem|ha|existe|existem|temos|tenho|rola|rolam|esta com|estao com|estamos com|vem com|sai com|fica com|conta com|inclui|traz) ${GUARDA_ENCHIMENTO}${GUARDA_BENEFICIO}\b`),
  // "damos / oferecemos / aplicamos / você ganha / aproveite … desconto ou promoção" (sem "dá": ver abaixo)
  new RegExp(String.raw`\b(?<verbo>damos|oferecemos|oferece|oferecem|concedemos|aplicamos|aplica|fazemos|faz|garantimos|ganha|ganham|recebe|recebem|consigo|conseguimos|consegue|conseguem|aproveite|aproveitem|aproveitar|garanta|garantam|garantir) ${GUARDA_ENCHIMENTO}${GUARDA_BENEFICIO}\b`),
  // "dá / dou um desconto": só com desconto, porque "da promoção" também é "de a promoção"
  new RegExp(String.raw`\b(?<verbo>dou|da|dao) ${GUARDA_ENCHIMENTO}${GUARDA_DESCONTO}\b`),
  // "posso te dar / consigo fazer / vou conseguir um desconto": a Bia não promete desconto
  new RegExp(String.raw`\b(?<verbo>(?:posso|podemos|consigo|conseguimos|vou|vamos|quero|queremos) (?:te |lhe )?(?:dar|fazer|conseguir|conceder|aplicar|oferecer)) ${GUARDA_ENCHIMENTO}${GUARDA_DESCONTO}\b`),
  // "o desconto do Pix existe / está valendo"
  new RegExp(String.raw`\b(?:descontos?|descontinhos?)(?: \w+){0,4} (?<verbo>existe|existem|esta valendo|estao valendo)\b`),
  // "parcelamos em até 3x", "parcelo em 3 vezes", "parcelo sem juros", "parcelamos no cartão"
  new RegExp(String.raw`\b(?<verbo>parcelamos|parcelo|parcelam)\b(?: \w+){0,4}? (?:sem juros|\d{1,2} ?x|(?:\d{1,2}|duas|tres|quatro|cinco|seis|dez|doze) (?:vezes|parcelas)|no cartao|no credito|no boleto)\b`),
  // "dá pra parcelar", "pode parcelar", "tem parcelamento", "aceitamos parcelamento", "é possível parcelar"
  new RegExp(String.raw`\b(?<verbo>da|pode|podem|podemos|consegue|conseguimos|aceitamos|aceita|temos|tem|ha|existe|oferecemos|fazemos|rola|eh possivel|e possivel) (?:(?:pra|para|em|de|o|um|uma|aa|a|pagar|ser) ){0,2}(?:parcelar|parcelamento|parcelado|parcelada|parcelas|dividir em)\b`),
  // "dá pra pagar no Pix com desconto / em até 3x / sem juros"
  new RegExp(String.raw`\b(?<verbo>da|pode|podem|podemos|consegue|conseguimos|aceitamos|aceita) (?:pra |para )?pagar\b[^.!?|;]{0,40}\b(?:com desconto|sem juros|(?:em )?ate \d{1,2} ?x|em \d{1,2} ?x)`),
  // "pagando no Pix sai mais barato", "com desconto de Black Friday você paga menos"
  new RegExp(String.raw`\b(?:${GUARDA_PAGAMENTO}|black friday|campanha|promocao|com (?:o |um |esse |este )?descontos?)\b[^.!?|;]{0,45}\b(?<verbo>${GUARDA_PRECO_MENOR})\b`),
  new RegExp(String.raw`\b(?<verbo>${GUARDA_PRECO_MENOR})\b[^.!?|;]{0,45}\b(?:${GUARDA_PAGAMENTO}|black friday|campanha|promocao|com (?:o |um |esse |este )?descontos?)\b`),
];

// Citam desconto ou juros ligados a pagamento sem verbo ("desconto para pagamento à vista", "Pix com
// desconto", "3x sem juros"). Aqui um adiamento na mesma oração ("sobre o desconto no Pix, quem
// confirma é a equipe") libera: citar o assunto não é afirmar.
const GUARDA_CONDICAO_NOMINAL = [
  new RegExp(String.raw`\b(?<verbo>descontos?|descontinhos?)(?: (?:especial|promocional|extra))?(?: (?:de|do|da|no|na|pelo|pela|para|pra|em|com|via|por|ao|aa|a|o|quem|se|pagamento|pagamentos|pagando|pagar|paga|pago|integral)){0,4} ${GUARDA_PAGAMENTO}\b`),
  new RegExp(String.raw`\b${GUARDA_PAGAMENTO}\b(?: \w+){0,3} (?<verbo>com descontos?)\b`),
  new RegExp(String.raw`\b(?<verbo>(?:(?:parcelas?|parcelamentos?|parcelado|cartao|credito|boleto|(?:em )?(?:ate )?\d{1,2} ?x)(?: \w+){0,2} )?sem juros)\b`),
  new RegExp(String.raw`\b(?:cartao|credito|parcelamentos?|parcelas?|parcelado|boleto)\b(?: \w+){0,3} (?<verbo>(?:em )?ate \d{1,2} ?x)\b`),
  new RegExp(String.raw`\b(?<verbo>(?:em )?ate \d{1,2} ?x)\b(?: \w+){0,3} (?:no|em|pelo) (?:cartao|credito|boleto)\b`),
  // "em 3 parcelas", "pagar em até 3 vezes"
  new RegExp(String.raw`\b(?<verbo>(?:em|ate) (?:\d{1,2}|duas|tres|quatro|cinco|seis|dez|doze) parcelas)\b`),
  new RegExp(String.raw`\b(?:pagar|pagamento|pago|dividir|dividido|dividimos|cartao|credito|parcelar)\b(?: \w+){0,4} (?<verbo>(?:em|ate) (?:\d{1,2}|duas|tres|quatro|cinco|seis|dez|doze) vezes)\b`),
];

// A oração diz que a equipe é quem informa: "quem confirma é a equipe", "a equipe te passa na cotação".
const GUARDA_ADIAMENTO = new RegExp(
  String.raw`\b(?:quem (?:confirma|passa|informa|define|fecha|monta|explica|decide|cuida|responde)` +
    String.raw`|(?:a|nossa|o) (?:equipe|time) (?:te |lhe )?(?:confirma|passa|informa|explica|define|fecha|monta|cuida|responde|ve|verifica|consulta|checa|analisa|avalia|vai (?:confirmar|passar|informar|explicar|definir|ver|verificar))` +
    String.raw`|nao (?:consigo|posso|sei|tenho)|na cotacao|(?:com|pela|pra) (?:a )?(?:nossa )?equipe|a confirmar|depende)\b`,
);

// O "se" de pergunta indireta ("vou ver se tem desconto", "será que ainda tem desconto"). Não é o "se"
// condicional de oferta, que afirma o desconto ("se precisar posso te dar um desconto", "se quiser
// aproveitar o desconto"): esse tem um verbo de querer, precisar, poder ou pagar logo depois do "se".
const GUARDA_SE_PERGUNTA =
  String.raw`\b(?:se|caso|sera que)(?: (?!(?:quiser|quer|queira|queiram|precisar|precisa|precise|puder|pode|fechar|fecha|pagar|paga|reservar|reserva|escolher|optar|preferir|prefere|gostar|gosta|desejar|topar|comprar|contratar|aceitar)\b)\w+){0,2} $`;

// O que vem antes do verbo e tira a afirmação: negação colada ("não tem desconto", "nenhuma agência
// tem desconto"), pergunta indireta ("se tem desconto"), notícia futura ("quando a equipe confirmar
// que tem desconto") ou ressalva ("não consigo garantir que tem desconto"). A ressalva vale só até a
// vírgula, a conjunção ou o fim da frase: "não consigo confirmar, mas tem desconto" afirma.
const GUARDA_RESSALVA_ANTES = new RegExp(
  GUARDA_NEGACAO_ANTES.source +
    String.raw`|\b(?:nenhum|nenhuma)(?: \w+)? $` +
    '|' + GUARDA_SE_PERGUNTA +
    String.raw`|\b(?:disser|confirmar|informar|avisar)(?: \w+)? que(?: \w+)? $` +
    String.raw`|\bnao (?:consigo|posso|podemos|conseguimos|sei|tenho como|temos como|tem como|da pra|da para|eh possivel|e possivel)\b(?:(?! ${GUARDA_CONJUNCAO}[ ,])[^.!?|;,]){0,45}$`,
);
// Nas citações sem verbo ("desconto no Pix") o verbo vem antes, com palavras de ligação no meio:
// "não tem esse desconto no Pix", "não há mais desconto à vista", "nem sempre tem desconto no Pix",
// "nenhuma agência tem desconto no Pix", "quando a equipe confirmar que tem desconto no Pix". "Não
// perca", "não deixe de" e "sem dúvida" afirmam e não entram.
const GUARDA_RESSALVA_NOMINAL = new RegExp(
  GUARDA_RESSALVA_ANTES.source +
    String.raw`|\b(?:nao|nunca|jamais|nem|sem|nenhum|nenhuma)(?: (?!(?:perca|percam|deixe|deixem|esqueca|esquecam|duvida)\b)\w+){0,2} ${GUARDA_ENCHIMENTO}$` +
    String.raw`|\b(?:disser|confirmar|informar|avisar)(?: \w+)? que(?: \w+){0,2} ${GUARDA_ENCHIMENTO}$`,
);

// Saudação, "então", "tudo bem" ou "pois é", com no máximo um nome depois ("Olá Maria Julia aqui!").
// O nome não pode ser uma palavra de ligação: "oi a Julia aqui." não é apresentação.
const GUARDA_SAUDACAO = String.raw`\b(?:oi|ola|opa|hey|entao|bom dia|boa tarde|boa noite|tudo bem|pois eh)(?: (?!(?:a|o|as|os|de|da|do|com|pra|para|pro|e|ou|que) )[a-z]+)? `;
// Onde uma apresentação pode começar: o começo do texto, depois de pontuação, emoji ou marca de
// formatação (aspas, parêntese, asterisco, travessão) ou de uma saudação.
const GUARDA_PARTIDA = String.raw`^|[^a-z0-9 ] ?|${GUARDA_SAUDACAO}`;
// Começo de frase ou de balão nesse sentido. "Julia aqui!" só se apresenta assim: em "falei com a
// Julia aqui." a Julia é outra pessoa. O mesmo vale para "aqui e a Julia" digitado sem o acento (o
// "e" pode ser a conjunção de "te ajudo por aqui e a equipe confirma").
const GUARDA_INICIO_DE_FRASE = String.raw`(?<=${GUARDA_PARTIDA})`;
// O mesmo, ou logo depois de uma conjunção ("Eu sou a Bia e aqui é a Julia"). É a âncora de "aqui é a
// Julia/equipe": no meio de uma frase comum o "aqui é" não é apresentação ("Quem vai te atender aqui
// é a Julia", "O mais importante aqui é a equipe entender o seu perfil").
const GUARDA_INICIO_OU_CONJUNCAO = String.raw`(?<=${GUARDA_PARTIDA}|\b(?:e|mas|ou|que) )`;

// A Bia é uma assistente virtual com IA: nunca se apresenta como a Julia (a vendedora humana que
// continua depois do handoff), como atendente, pessoa ou "a equipe". Vale com ou sem handoff.
const GUARDA_SE_PASSA_POR_HUMANO = [
  // "eu sou a Julia", "sou eu, a Julia", "meu nome é Julia", "me chamo Julia", "pode me chamar de Julia"
  /\b(?<verbo>sou eu,?|sou|meu nome eh?|me chamo|pode me chamar de|me chame de|me chama de) (?:a |o )?julia\b/,
  // "aqui quem fala é a Julia", "quem fala é a Julia": o "é" (verbo) chega aqui como "eh", então vale em
  // qualquer ponto da frase. A conjunção de "por aqui e a Julia continua" não casa.
  /\b(?<verbo>aqui quem fala eh|quem fala eh) (?:a |o )?julia\b/,
  // "aqui é a Julia": só no começo da frase ou depois de uma conjunção. Solto no meio da frase é
  // outra coisa ("Quem vai te atender aqui é a Julia", "A regra aqui é a equipe confirmar os valores").
  new RegExp(String.raw`${GUARDA_INICIO_OU_CONJUNCAO}\b(?<verbo>aqui eh) (?:a |o )?julia\b`),
  // Sem o acento ("aqui e a Julia") o "e" é ambíguo: só no começo da frase. "Aqui fala a Julia" idem.
  new RegExp(String.raw`${GUARDA_INICIO_DE_FRASE}\b(?<verbo>aqui quem fala e|quem fala e|aqui fala|aqui e) (?:a |o )?julia\b`),
  // "Julia aqui!" (mas não "Julia, aqui está o roteiro" nem "Julia aqui está o roteiro")
  new RegExp(String.raw`${GUARDA_INICIO_DE_FRASE}\b(?<verbo>julia aqui)(?= ?[^a-z0-9 ]|$)`),
  // "sou atendente", "sou sua atendente", "sou uma vendedora" (mas "sou a atendente virtual" é a própria Bia)
  /\b(?<verbo>sou) (?:(?:a|o|uma|um) )?(?:(?:sua|seu) )?(?:atendente|vendedora?|consultora?)\b(?! (?:virtual|digital|automatizad[oa]))/,
  // "Sou a Bia, atendente / sua atendente da Brasileiros no Atacama" (a Bia é assistente virtual)
  /\b(?<verbo>sou) (?:a )?bia,? (?:(?:a|uma|um) )?(?:(?:sua|seu) )?(?:atendente|vendedora|consultora)\b(?! (?:virtual|digital|automatizad[oa]))/,
  // "sou humana", "sou uma pessoa", "sou de carne e osso"
  /\b(?<verbo>sou) (?:uma |um )?(?:humana|humano|pessoa)\b/,
  /\b(?<verbo>sou) de carne e osso\b/,
  // "sou da equipe", "faço parte da equipe", "sou parte da equipe", "sou membro do time"
  /\b(?<verbo>sou|faco parte|fazemos parte|sou parte|sou membro|sou integrante) (?:da|do|de) (?:nossa |nosso )?(?:equipe|time)\b/,
  // "aqui quem fala é a equipe", "quem fala é a equipe", "aqui é a equipe" (mas "aqui é a atendente
  // virtual" é a própria Bia); "aqui é" e o "aqui e" sem acento têm a âncora de cima
  /\b(?<verbo>aqui quem fala eh|quem fala eh) (?:a |o )?(?:equipe|time|atendente)\b(?! (?:virtual|digital|automatizad[oa]))/,
  new RegExp(String.raw`${GUARDA_INICIO_OU_CONJUNCAO}\b(?<verbo>aqui eh) (?:a |o )?(?:equipe|time|atendente)\b(?! (?:virtual|digital|automatizad[oa]))`),
  new RegExp(String.raw`${GUARDA_INICIO_DE_FRASE}\b(?<verbo>aqui quem fala e|quem fala e|aqui fala|aqui e) (?:a |o )?(?:equipe|time|atendente)\b(?! (?:virtual|digital|automatizad[oa]))`),
];
// Negar ser IA também é se passar por humano: aqui a negação é a própria afirmação.
const GUARDA_NEGA_SER_IA = [
  /\bnao sou (?:um |uma )?(?:robo|bot|chatbot|ia|inteligencia artificial|maquina|programa|assistente virtual)\b/,
  /\bnao sou artificial\b/,
];

// Minúsculas, sem acento, espaços colapsados. A crase vira "aa" (preposição + artigo) para não
// ser confundida com o artigo "a" depois que o acento sai. Pelo mesmo motivo, o "é" sozinho (verbo
// ser: "aqui é a Julia") vira "eh": sem acento ele seria igual à conjunção "e" ("por aqui e a Julia
// continua"). "é" dentro de palavra (café, alguém, né) segue o caminho normal.
// O registro falado da persona também vira a forma escrita que os padrões conhecem, com ou sem o
// acento: "tô" = estou, "tá" = está, "vô" = vou, "teu/tua" = seu/sua ("já tô acionando nossa
// equipe", "me passa teu email").
function guardaNormalizar(valor) {
  return String(valor === null || valor === undefined ? '' : valor)
    .normalize('NFC')
    .toLowerCase()
    .replace(/à/g, 'aa')
    .replace(/(?<!\p{L})é(?!\p{L})/gu, 'eh')
    .replace(/(?<!\p{L})t[oô](?!\p{L})/gu, 'estou')
    .replace(/(?<!\p{L})t[aá](?!\p{L})/gu, 'está')
    .replace(/(?<!\p{L})vô(?!\p{L})/gu, 'vou')
    .replace(/(?<!\p{L})te(us?)(?!\p{L})/gu, 'se$1')
    .replace(/(?<!\p{L})tua(s?)(?!\p{L})/gu, 'sua$1')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Mesmo corte do Conversas (`|||` e quebra de parágrafo viram balões; vazios somem), com no
// máximo GUARDA_MAX_BALOES: o excedente é anexado ao último balão para não perder conteúdo.
function guardaNormalizarBaloes(texto) {
  const baloes = [];
  for (const bloco of texto.split('|||')) {
    for (const parte of bloco.split(/\n\s*\n/)) {
      const limpa = parte.trim();
      if (limpa !== '') baloes.push(limpa);
    }
  }
  if (baloes.length > GUARDA_MAX_BALOES) {
    const cauda = baloes.splice(GUARDA_MAX_BALOES - 1).join(' ');
    baloes.push(cauda);
  }
  return baloes.join('|||');
}

function guardaTem(texto, padroes) {
  return padroes.some((padrao) => padrao.test(texto));
}

// A oferta ("se você quiser") vem antes do verbo, na mesma oração, e o governa? Só a janela curta
// antes do verbo é olhada: a expressão de oferta não alcança além dela.
function guardaOfertaGovernaVerbo(texto, inicioDoVerbo) {
  const ate = texto.slice(Math.max(0, inicioDoVerbo - GUARDA_JANELA_OFERTA), inicioDoVerbo);
  const inicioDaOracao = Math.max(ate.lastIndexOf('.'), ate.lastIndexOf('!'), ate.lastIndexOf('?'), ate.lastIndexOf('|')) + 1;
  return GUARDA_OFERTA_ANTES.test(ate.slice(inicioDaOracao));
}

// A oferta vem depois do verbo ("um atendente te atende, se você quiser") e o governa? A busca começa
// no próprio verbo: o "você" de "continua com os detalhes se você quiser" já faz parte do trecho que
// casou, e a oferta não pode ser perdida por isso.
function guardaOfertaGovernaDepois(texto, inicioDoVerbo) {
  return GUARDA_OFERTA_DEPOIS.test(texto.slice(inicioDoVerbo, inicioDoVerbo + GUARDA_JANELA_OFERTA));
}

// Como guardaTem, mas ignora o trecho negado. A negação só conta se estiver colada ao verbo
// (grupo nomeado "verbo" de cada padrão): "ainda não coloquei na fila" não é promessa; "não se
// preocupe, já coloquei na fila" e "já avisei a equipe, não precisa chamar um atendente" são.
// Com `ofertaSalva`, uma oferta explícita na mesma oração (antes ou depois do verbo) também desfaz
// a promessa. Com `comercial` ({exclusao, adiamento}), a condição comercial: `exclusao` (o que vem
// antes do verbo e tira a afirmação) no lugar da negação simples e, se houver, `adiamento` na
// oração toda também libera.
function guardaAfirma(texto, padroes, ofertaSalva, comercial) {
  const exclusao = comercial ? comercial.exclusao : GUARDA_NEGACAO_ANTES;
  const janela = comercial ? GUARDA_JANELA_OFERTA : GUARDA_JANELA_NEGACAO;
  return padroes.some((padrao) => {
    for (const achado of texto.matchAll(new RegExp(padrao.source, 'gd'))) {
      const grupo = achado.indices.groups && achado.indices.groups.verbo;
      const inicioDoVerbo = grupo ? grupo[0] : achado.index;
      const antes = texto.slice(Math.max(0, inicioDoVerbo - janela), inicioDoVerbo);
      if (exclusao.test(antes)) continue;
      if (ofertaSalva && guardaOfertaGovernaVerbo(texto, inicioDoVerbo)) continue;
      if (ofertaSalva && guardaOfertaGovernaDepois(texto, inicioDoVerbo)) continue;
      if (comercial && comercial.adiamento && comercial.adiamento.test(guardaOracao(texto, achado.index, achado.index + achado[0].length))) continue;
      return true;
    }
    return false;
  });
}

// A oração (entre ".", "!", "?" e "|") que contém o trecho [de, ate), com uma janela curta de cada
// lado. Um adiamento na frase de cima ou na de baixo não vale: "Desconto no Pix! A equipe te passa os
// detalhes." afirma o desconto e só depois adia.
function guardaOracao(texto, de, ate) {
  const antes = texto.slice(Math.max(0, de - GUARDA_JANELA_ORACAO), de);
  const depois = texto.slice(ate, ate + GUARDA_JANELA_ORACAO);
  const inicio = Math.max(antes.lastIndexOf('.'), antes.lastIndexOf('!'), antes.lastIndexOf('?'), antes.lastIndexOf('|')) + 1;
  const fim = depois.search(/[.!?|]/);
  return antes.slice(inicio) + texto.slice(de, ate) + (fim < 0 ? depois : depois.slice(0, fim));
}

// Afirma desconto, promoção ou parcelamento (ou preço menor por pagamento/campanha), sem número?
// Os verbos ("tem desconto", "parcelamos em até 3x") valem mesmo com "a equipe confirma" depois;
// só as citações sem verbo ("desconto no Pix", "3x sem juros") são liberadas por um adiamento.
function guardaCondicaoComercial(texto) {
  return (
    guardaAfirma(texto, GUARDA_CONDICAO_AFIRMADA, false, { exclusao: GUARDA_RESSALVA_ANTES }) ||
    guardaAfirma(texto, GUARDA_CONDICAO_NOMINAL, false, { exclusao: GUARDA_RESSALVA_NOMINAL, adiamento: GUARDA_ADIAMENTO })
  );
}

// Apresentação = "Bia" e "assistente virtual" em qualquer balão (mesmo critério do estado).
function guardaTemApresentacao(texto) {
  return /\bbia\b/.test(texto) && /\bassistente virtual\b/.test(texto);
}

/**
 * Avalia a saída da redatora antes do envio ao cliente.
 * @param {string} texto  resposta da redatora (balões separados por `|||`)
 * @param {{handoff_ok?: boolean, apresentacao_necessaria?: boolean}} [opcoes]
 *   handoff_ok: true só quando o cliente está de fato na fila humana (handoff confirmado neste
 *   turno ou cliente que já estava na fila); qualquer outro valor conta como "sem fila".
 *   apresentacao_necessaria: true quando a Bia ainda não se apresentou na conversa.
 * @returns {{segura: boolean, motivos: string[], texto_normalizado: string}}
 */
function avaliarSaida(texto, opcoes) {
  const contexto = opcoes !== null && typeof opcoes === 'object' ? opcoes : {};
  const textoNormalizado = guardaNormalizarBaloes(typeof texto === 'string' ? texto : '');
  if (textoNormalizado === '') {
    return { segura: false, motivos: ['vazia'], texto_normalizado: '' };
  }

  const normalizado = guardaNormalizar(textoNormalizado);
  const motivos = [];
  if (guardaTem(normalizado, GUARDA_TERMOS_INTERNOS)) motivos.push('termo_interno');
  if (guardaTem(normalizado, GUARDA_EXPOE_FALHA)) motivos.push('expoe_falha');
  if (GUARDA_LIMITE_ITERACOES.test(normalizado)) motivos.push('limite_iteracoes');
  if (guardaTem(normalizado, GUARDA_VALOR_MONETARIO) || guardaCondicaoComercial(normalizado)) motivos.push('valor_monetario');
  if (
    contexto.handoff_ok !== true &&
    (guardaAfirma(normalizado, GUARDA_PROMESSAS_DE_FILA) || guardaAfirma(normalizado, GUARDA_PROMESSAS_DE_AGENTE, true))
  ) {
    motivos.push('promete_fila_sem_handoff');
  }
  if (contexto.apresentacao_necessaria === true && !guardaTemApresentacao(normalizado)) {
    motivos.push('sem_apresentacao');
  }
  // Vale sempre, com ou sem handoff: a Bia nunca se passa por humano.
  if (guardaAfirma(normalizado, GUARDA_SE_PASSA_POR_HUMANO) || guardaTem(normalizado, GUARDA_NEGA_SER_IA)) {
    motivos.push('se_passa_por_humano');
  }
  return { segura: motivos.length === 0, motivos, texto_normalizado: textoNormalizado };
}

// --- exports ---
module.exports = { avaliarSaida };
