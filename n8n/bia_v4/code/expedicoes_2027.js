// EXP27-01 — Expedições em grupo 2027 como bloco de dados datado (JS puro).
//
// Substitui o bloco da campanha anterior, com o mesmo mecanismo: dados + vocabulário de gatilho + janela
// de vigência. O bloco só entra no prompt da redatora quando hoje (em Brasília) está na janela das
// expedições E o cliente toca no tema (na mensagem atual ou no que escreveu antes; falas do atendimento
// não contam); fora disso não ocupa contexto. Valores, preços, parcelas,
// percentuais e condições de pagamento NUNCA estão nos dados: são assunto exclusivo da equipe humana.
//
// Fontes dos dados: calendário da LP "Expedições 2027" (títulos exatos, datas e resumo de cada
// saída) e LP + PDF da expedição Céus do Carnaval (roteiro, hospedagem, o que inclui e regras de
// reserva; o investimento e os percentuais de cancelamento ficaram de fora de propósito).
// O vocabulário de gatilho é o mesmo que o Conversas usa para rotear o lead de expedição à vendedora.
//
// Este arquivo vira (parte de) um Code node do n8n. Por isso: funções puras, sem dependências
// externas, sem acesso a variáveis do n8n e com nomes de topo prefixados ("exp...") para não
// colidir com os outros módulos de code/ (o build os concatena). Tudo depois da linha de
// marcador de exports é removido pelo build.

// Link da pasta do Drive (leitura pública por link) com os PDFs do calendário 2027 e do roteiro do
// Céus do Carnaval. Vazio = a linha do material não entra no bloco.
const LINK_MATERIAL_EXPEDICOES = 'https://drive.google.com/drive/folders/1CFuhFJG8nxI0ERqrwKYcTKb3x7ZMrzZZ';

// Gatilhos já normalizados (minúsculas, sem acento, só letras e dígitos): ver expNormalizar.
// "uyuni", "expedicao", "pascoa" e "pacote" sozinhos NÃO são gatilho: aparecem em conversa comum.
const EXPEDICOES_2027 = {
  // Janela do bloco: dia em Brasília, do início do pré-cadastro VIP ao fim da última saída.
  vigencia: { de: '2026-12-01', ate: '2027-11-19' },
  frases_genericas: ['expedicao 2027', 'expedicoes 2027', 'expedicao de 2027', 'expedicoes de 2027', 'pre cadastro vip'],
  // Em ordem de calendário. `resumo` é uma linha, sem ponto final (o modelo do texto acrescenta).
  expedicoes: [
    {
      codigo: 'carnaval',
      mes: 'Fevereiro',
      inicio: '2027-02-05',
      fim: '2027-02-10',
      titulo: 'ATACAMA: CÉUS DO CARNAVAL',
      resumo: 'Observação especial do eclipse solar, Lua Nova e os espelhos d\'água do verão altiplânico',
      apelidos: ['ceus do carnaval', 'eclipse'],
      // Só o Carnaval tem material detalhado. Entra no bloco enquanto a saída está no calendário.
      detalhes: {
        formato:
          '6 dias e 5 noites, em grupo fechado de 8 a 14 viajantes, com veículo e guia privativos em todas as saídas. ' +
          'Para quem quer trocar o barulho por natureza e silêncio, viaja só, em casal ou com amigos e prefere um grupo ' +
          'pequeno, longe do turismo de massa. Destaque: eclipse solar no sábado de Carnaval (06/02), com base privativa ao ' +
          'ar livre, brunch especial, brinde diante das montanhas e observação segura com óculos certificados ISO 12312-2 ' +
          '(providenciados pela operadora, fora do pacote); à noite, céu de Lua Nova para observar a Via Láctea',
        roteiro: [
          {
            dia: '05/02 (sexta)',
            titulo: 'Chegada e jantar de boas-vindas',
            texto:
              'Traslado do aeroporto de Calama à Casa Amma, em San Pedro de Atacama (2.400 m). Tempo livre para descansar. ' +
              'À noite, jantar de boas-vindas na hospedagem.',
          },
          {
            dia: '06/02 (sábado)',
            titulo: 'Eclipse parcial e Valle de la Luna',
            texto:
              '9h30 às 14h30: Cejar, Ojos del Salar e Tebenquiche, com brunch e observação do eclipse em ponto indicado pela ' +
              'equipe local (o banho depende das condições e regras locais). 16h às 20h30: Valle de la Luna ao entardecer, com coquetel.',
          },
          {
            dia: '07/02 (domingo)',
            titulo: 'Termas de Puritama e tour astronômico',
            texto:
              '8h30 às 13h30: Termas de Puritama, com coquetel; tarde livre. 21h à meia-noite: telescópio, fotos do grupo e ' +
              'degustação (se houver nuvens, o passeio pode passar para 08 ou 09/02).',
          },
          {
            dia: '08/02 (segunda)',
            titulo: 'Gêiseres del Tatio',
            texto:
              '5h30 às 12h30: amanhecer no campo geotérmico, a cerca de 4.320 m, com caminhada e café da manhã na natureza. ' +
              'Tarde livre em San Pedro.',
          },
          {
            dia: '09/02 (terça)',
            titulo: 'Piedras Rojas e Lagunas Altiplânicas',
            texto:
              '7h30 às 16h30: Piedras Rojas e lagunas Miscanti e Miñiques, com passagem por Socaire e Toconao. O passeio chega ' +
              'a cerca de 4.200 m. Lanche em rota e almoço incluídos.',
          },
          {
            dia: '10/02 (quarta)',
            titulo: 'Despedida de San Pedro',
            texto:
              'Café da manhã na Casa Amma, check-out e traslado ao aeroporto de Calama, conforme o voo validado com a nossa equipe.',
          },
        ],
        hospedagem:
          'Casa Amma, em San Pedro de Atacama (a 2,5 km da Rua Caracoles): cinco noites em quarto duplo com banheiro privativo ' +
          '(casal ou duas camas, conforme disponibilidade), piscina, jardim e café da manhã diário alinhado aos horários das saídas',
        inclui: [
          'hospedagem de cinco noites na Casa Amma, em quarto duplo com banheiro privativo e café da manhã',
          'traslados Calama ida e volta (privativos quando o grupo viaja no mesmo voo; em voos diferentes, podem ser compartilhados)',
          'passeios do roteiro com guias, transporte e entradas',
          'refeições do roteiro: jantar de boas-vindas, brunch do eclipse, coquetéis no Valle de la Luna e em Puritama, ' +
            'degustação no astronômico, café da manhã no Tatio, lanche e almoço no altiplano',
          'assistência da nossa equipe e seguro viagem internacional (a nossa equipe informa o plano e as coberturas antes da contratação)',
        ],
        nao_inclui: [
          'passagens aéreas e adicionais de bagagem (a nossa equipe pode cotar e emitir o aéreo nos horários do grupo; ' +
            'consulte a equipe antes de emitir)',
          'refeições e bebidas fora do roteiro',
          'deslocamentos livres até o centro',
          'despesas pessoais e opcionais',
          'quarto individual (sob consulta com a nossa equipe)',
          'óculos do eclipse certificados ISO 12312-2 (a operadora providencia; a nossa equipe informa os detalhes antes da reserva)',
        ],
        como_funciona: [
          'A nossa equipe coordena as saídas do grupo com a Casa Amma e o formato da sessão astronômica depende do número de viajantes',
          'A subida é gradual, de 2.400 m em San Pedro até 4.320 m; Gêiseres del Tatio (4.320 m) e Piedras Rojas (4.200 m) passam de ' +
            '4.000 m, então o cliente deve informar à nossa equipe necessidades de saúde, mobilidade ou alimentação',
          'A visibilidade do eclipse varia conforme as condições naturais e a equipe local confirma o ponto de observação',
          'O roteiro pode mudar por clima, acesso ou decisão dos parques, e a nossa equipe comunica alternativas se uma atividade ficar inviável',
          'O tour astronômico pode ser remarcado para 08 ou 09/02, conforme disponibilidade',
          'É preciso levar a documentação exigida para embarcar e entrar no Chile',
        ],
        reserva: [
          'A vaga depende de disponibilidade, aceite das condições e pagamento, confirmados pela nossa equipe',
          'A saída precisa do mínimo de 8 pagantes; se for cancelada por falta do mínimo, o que foi pago pelo pacote é devolvido integralmente',
          'Cancelamento pelo viajante: solicitar por escrito à nossa equipe; a antecedência é contada a partir do início da expedição ' +
            'e a nossa equipe informa as condições de devolução',
          'Ficam respeitados o direito de arrependimento nas compras a distância e os demais direitos previstos em lei',
        ],
      },
    },
    {
      codigo: 'pascoa',
      mes: 'Março',
      inicio: '2027-03-24',
      fim: '2027-03-29',
      titulo: 'EXPEDIÇÃO DE PÁSCOA',
      resumo: 'Tempo para escutar o deserto e viver a cultura atacamenha',
      apelidos: ['expedicao de pascoa'],
    },
    {
      codigo: 'uyuni_abril',
      mes: 'Abril',
      inicio: '2027-04-18',
      fim: '2027-04-25',
      titulo: 'ATACAMA & UYUNI: ENTRE DOIS MUNDOS',
      resumo: 'Do vermelho dos cânions andinos ao branco infinito do maior salar da Terra',
      apelidos: ['entre dois mundos'],
    },
    {
      codigo: 'essencial',
      mes: 'Maio',
      inicio: '2027-05-19',
      fim: '2027-05-23',
      titulo: 'ATACAMA ESSENCIAL',
      resumo: 'O melhor do deserto em grupo fechado com custo otimizado',
      apelidos: ['atacama essencial'],
    },
    {
      codigo: 'selvagem',
      mes: 'Junho',
      inicio: '2027-06-02',
      fim: '2027-06-07',
      titulo: 'ATACAMA SELVAGEM E CAMPING',
      // A LP escreve "4x4" com o sinal de vezes; por extenso para o bloco nunca parecer parcela ("10x").
      resumo: 'Vulcões, bike na Garganta do Diabo, quatro por quatro e noite acampando sob as estrelas',
      apelidos: ['atacama selvagem', 'selvagem e camping'],
    },
    {
      codigo: 'snow_trip',
      mes: 'Julho',
      inicio: '2027-07-17',
      fim: '2027-07-24',
      titulo: 'SNOW TRIP CHILE: CORDILHEIRA & VINHOS',
      resumo: 'Dias de pista em Valle Nevado e El Colorado combinados com enoturismo nos Andes',
      apelidos: ['snow trip', 'cordilheira e vinhos', 'cordilheira vinhos'],
    },
    {
      codigo: 'wellness',
      mes: 'Agosto',
      inicio: '2027-08-18',
      fim: '2027-08-23',
      titulo: 'DESERTO INTERIOR: RETIRO WELLNESS',
      resumo: 'Silêncio, águas termais, respiração e reconexão profunda diante dos vulcões',
      apelidos: ['retiro wellness', 'deserto interior'],
    },
    {
      codigo: 'private_luxury',
      mes: 'Setembro',
      inicio: '2027-09-04',
      fim: '2027-09-11',
      titulo: 'ATACAMA & UYUNI PRIVATE LUXURY',
      resumo: 'Voo de balão ao amanhecer, hotéis boutique e travessia privativa de alto padrão',
      apelidos: ['private luxury'],
    },
    {
      codigo: 'noites_andinas',
      mes: 'Outubro',
      inicio: '2027-10-28',
      fim: '2027-11-02',
      titulo: 'ATACAMA: NOITES ANDINAS & VIA LÁCTEA',
      resumo: 'Imersão fotográfica noturna e paisagens sob o céu cristalino da primavera',
      apelidos: ['noites andinas'],
    },
    {
      codigo: 'patagonia',
      mes: 'Novembro',
      inicio: '2027-11-12',
      fim: '2027-11-19',
      titulo: 'PATAGÔNIA SELVAGEM: CIRCUITO W & PUMAS',
      resumo: 'Trekking clássico nas Torres del Paine e rastreamento de pumas na primavera',
      apelidos: ['patagonia', 'circuito w', 'torres del paine'],
    },
  ],
};

// Brasil não tem horário de verão desde 2019: America/Sao_Paulo é UTC-3 o ano todo.
const EXP_DESLOCAMENTO_BRASILIA_MS = -3 * 60 * 60 * 1000;

// Minúsculas, sem acento, tudo que não é letra ou dígito vira um espaço, espaços colapsados.
function expNormalizar(valor) {
  return String(valor === null || valor === undefined ? '' : valor)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// "2027-02-30" tem forma de data mas não existe: o relógio normaliza para 02/03 e a volta diverge.
function expDiaExiste(dia) {
  const instante = Date.parse(`${dia}T00:00:00Z`);
  return Number.isFinite(instante) && new Date(instante).toISOString().slice(0, 10) === dia;
}

// Dia "AAAA-MM-DD" em Brasília. Aceita só a data, data e hora sem fuso (já é horário local) e
// data e hora com fuso (Z ou ±hh:mm), que é convertida: 01h UTC de 01/12 ainda é 30/11 em Brasília.
// Ausente, ilegível ou fora do calendário: null.
function expDiaEmBrasilia(agoraISO) {
  const texto = typeof agoraISO === 'string' ? agoraISO.trim() : '';
  let dia = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
    dia = texto;
  } else if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(texto)) {
    if (!/(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(texto)) {
      dia = texto.slice(0, 10);
    } else {
      const instante = Date.parse(texto.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
      if (Number.isFinite(instante)) dia = new Date(instante + EXP_DESLOCAMENTO_BRASILIA_MS).toISOString().slice(0, 10);
    }
  }
  return dia !== null && expDiaExiste(dia) ? dia : null;
}

// Item do histórico: texto puro ou mensagem ({texto} do histórico normalizado, {content} do cru).
function expTextoDoItem(item) {
  if (typeof item === 'string') return item;
  if (item !== null && typeof item === 'object') {
    if (typeof item.texto === 'string') return item.texto;
    if (typeof item.content === 'string') return item.content;
  }
  return '';
}

// Só o que o CLIENTE escreveu liga o bloco: o Conversas roteia o lead à vendedora pelas mensagens dele (inbound),
// e o histórico traz também as saídas (equipe, resposta automática, a própria Bia). Cliente = texto puro, objeto
// sem `papel` nem `direction`, `papel` 'cliente' (o valor que entrada.js grava) ou `direction` 'inbound' (histórico
// cru). Qualquer outro papel ou direção não é do cliente: na dúvida o bloco não liga.
function expEhDoCliente(item) {
  if (item === null || typeof item !== 'object') return true;
  const papelOk = item.papel === undefined || item.papel === 'cliente';
  const direcaoOk = item.direction === undefined || String(item.direction).trim().toLowerCase() === 'inbound';
  return papelOk && direcaoOk;
}

// Frase inteira entre espaços: "circuito w" não casa com "circuito wireless".
function expTemGatilho(texto, frases) {
  const alvo = ` ${expNormalizar(texto)} `;
  return frases.some((frase) => alvo.includes(` ${frase} `));
}

// "2027-02-05" + "2027-02-10" -> "05 a 10/02"; "2027-10-28" + "2027-11-02" -> "28/10 a 02/11"
function expPeriodo(expedicao) {
  const [, mesInicio, diaInicio] = expedicao.inicio.split('-');
  const [, mesFim, diaFim] = expedicao.fim.split('-');
  return mesInicio === mesFim ? `${diaInicio} a ${diaFim}/${mesFim}` : `${diaInicio}/${mesInicio} a ${diaFim}/${mesFim}`;
}

function expLinhasDetalhes(expedicao) {
  const d = expedicao.detalhes;
  return [
    `DETALHES — ${expedicao.titulo} (${expPeriodo(expedicao)}/${expedicao.fim.slice(0, 4)}):`,
    `Formato: ${d.formato}.`,
    'Roteiro (horários locais previstos, sujeitos a ajustes):',
    ...d.roteiro.map((etapa) => `- ${etapa.dia}: ${etapa.titulo}. ${etapa.texto}`),
    `Hospedagem: ${d.hospedagem}.`,
    `Inclui: ${d.inclui.join('; ')}.`,
    `Não inclui: ${d.nao_inclui.join('; ')}.`,
    `Como funciona: ${d.como_funciona.join('. ')}.`,
    `Reserva e cancelamento: ${d.reserva.join('. ')}.`,
  ];
}

// Texto único para o prompt, gerado dos dados acima (assim texto e dados não divergem). `dia` é
// "AAAA-MM-DD" em Brasília: só entram no calendário (e nos detalhes) as saídas que ainda não terminaram.
function expMontarTexto(dados, dia, link) {
  const saidas = dados.expedicoes.filter((expedicao) => expedicao.fim >= dia);
  const linhas = [
    'EXPEDIÇÕES EM GRUPO 2027 — Brasileiros no Atacama (use só para responder sobre elas)',
    'Regras: responda só com os fatos deste bloco. Valores, formas de pagamento e condições ficam com a nossa equipe: ' +
      'nunca cite valores nem calcule totais. A vaga só fica garantida com disponibilidade e pagamento confirmados pela equipe. ' +
      'Nunca fale de funil, etiqueta, landing page, formulário ou sistema; fale "nossa equipe".',
    'CALENDÁRIO 2027 (saídas em grupo):',
    ...saidas.map((expedicao) => `- ${expedicao.mes}, ${expPeriodo(expedicao)}: ${expedicao.titulo} — ${expedicao.resumo}.`),
  ];
  saidas.filter((expedicao) => expedicao.detalhes).forEach((expedicao) => linhas.push(...expLinhasDetalhes(expedicao)));
  if (typeof link === 'string' && link.trim() !== '') {
    linhas.push(`Material completo das expedições: ${link.trim()} (pasta com os PDFs do calendário 2027 e do roteiro do Céus do Carnaval). Envie este link na sua primeira resposta sobre as expedições e de novo quando o cliente pedir o material, o PDF ou o roteiro; fora isso, não repita.`);
  }
  return linhas.join('\n');
}

/**
 * Bloco das Expedições em grupo 2027 para o prompt da redatora.
 * `ativo` = hoje (em Brasília) está na janela e ainda há saída por vir; `relevante` = a mensagem atual
 * ou qualquer item do histórico ESCRITO PELO CLIENTE toca no tema (falas do atendimento não contam;
 * calculado à parte de `ativo`); `texto` só existe quando os dois são verdadeiros.
 * @param {{agoraISO: string, mensagem: string, historicoTexto: Array<string|object>|string}} entrada
 * @returns {{ativo: boolean, relevante: boolean, texto: string|null}}
 */
function blocoExpedicoes2027(entrada) {
  const dados = entrada !== null && typeof entrada === 'object' ? entrada : {};
  const dia = expDiaEmBrasilia(dados.agoraISO);
  const { de, ate } = EXPEDICOES_2027.vigencia;
  const ativo = dia !== null && dia >= de && dia <= ate && EXPEDICOES_2027.expedicoes.some((expedicao) => expedicao.fim >= dia);
  const historico = Array.isArray(dados.historicoTexto) ? dados.historicoTexto : [dados.historicoTexto];
  const frases = EXPEDICOES_2027.frases_genericas.concat(...EXPEDICOES_2027.expedicoes.map((expedicao) => expedicao.apelidos));
  const relevante = [dados.mensagem, ...historico.filter(expEhDoCliente)].some((item) => expTemGatilho(expTextoDoItem(item), frases));
  return { ativo, relevante, texto: ativo && relevante ? expMontarTexto(EXPEDICOES_2027, dia, LINK_MATERIAL_EXPEDICOES) : null };
}

// --- exports ---
module.exports = { EXPEDICOES_2027, LINK_MATERIAL_EXPEDICOES, expMontarTexto, blocoExpedicoes2027 };
