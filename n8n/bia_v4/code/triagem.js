// BIA-RESILIENCIA-01 — Triagem da Bia V4: dados da viagem validados por código.
//
// O extrator (LLM) PROPÕE valores; este módulo decide o que vale. Regras portadas do nó
// "Validar triagem antes do handoff" do Gerenciador de produção (3zpc…):
//   - destinos dentro de {Atacama, Santiago, Uyuni};
//   - datas válidas, de hoje em diante, com partida >= chegada dispensam período e dias;
//   - período (AAAA-MM) do mês atual em diante;
//   - adultos >= 1, crianças >= 0, uma idade por criança;
//   - e-mail válido.
// Números chegam do LLM como texto OU como número ("2" e 2): os dois valem em todo campo
// numérico (regressão RC2: 70 das 72 falhas do agente em produção eram esse descasamento).
//
// Composição prevista no workflow (nó "06 Decidir ação"):
//   antes   = normalizarCampos(campos do CRM, hoje).campos      // joga fora data vencida
//   novos   = normalizarCampos(saída do extrator, hoje).campos
//   depois  = normalizarCampos(mesclarCampos(antes, novos), hoje).campos
//   faltantes = camposFaltantes(depois)
// normalizarCampos é idempotente, então reaplicá-lo depois da mescla é seguro.
//
// `periodo_viagem` não tem coluna no CRM: ele só viaja na nota do handoff (decisao.js).
//
// Módulo CommonJS puro, feito para virar Code node do n8n: sem require, sem $env, sem
// APIs só do Node. O build concatena os módulos de n8n/bia_v4/code/ e descarta tudo da
// linha de marcador de exports em diante. Nomes de topo são únicos entre os módulos:
// os auxiliares daqui começam com "tri" e as constantes com TRIAGEM_.

// Chaves da triagem, na ordem canônica. Também é o contrato do extrator (Task 2).
const CAMPOS = Object.freeze([
  'nome',
  'destinos',
  'periodo_viagem',
  'data_chegada',
  'data_partida',
  'total_dias',
  'num_viajantes',
  'num_criancas',
  'idades_criancas',
  'email'
]);

// Pergunta de referência para o redator por campo que pode faltar. É um GUIA para o LLM
// redigir com as próprias palavras, nunca texto enviado ao cliente como está.
const PERGUNTAS_GUIA = Object.freeze({
  nome: 'Qual é o seu nome?',
  destinos: 'Quais destinos você pretende conhecer (Atacama, Uyuni e/ou Santiago)?',
  periodo_viagem: 'Em que mês e ano você pretende viajar?',
  total_dias: 'Quantos dias você pretende ficar?',
  num_viajantes: 'Quantos adultos vão viajar?',
  num_criancas: 'Vai alguma criança na viagem? Quantas?',
  idades_criancas: 'Qual é a idade de cada criança?',
  email: 'Qual é o seu e-mail?'
});

// Limites de sanidade (o CRM não os impõe, mas valores fora disso são erro do extrator).
const TRIAGEM_MAXIMO_INTEIRO = 1000;
const TRIAGEM_IDADE_MAXIMA = 17;
// Tamanho da coluna `nome` do lead no CRM e limite de um endereço de e-mail.
const TRIAGEM_NOME_MAXIMO = 200;
const TRIAGEM_EMAIL_MAXIMO = 254;

const TRIAGEM_MESES = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const TRIAGEM_MESES_REGEX = TRIAGEM_MESES.map((mes) => new RegExp(String.raw`\b${mes}\b`));

// Destino canônico -> como o cliente costuma citar (já sem acento e em minúsculas).
const TRIAGEM_DESTINOS = [
  ['Atacama', /\b(?:atacama|san pedro)\b/],
  ['Uyuni', /\buyuni\b/],
  ['Santiago', /\bsantiago\b/]
];

// Texto que o LLM escreve no lugar de "não sei" quando o schema não aceita null.
const TRIAGEM_VAZIOS = ['null', 'undefined', 'none', 'n/a', 'nao informado', 'nao informada', 'nao informou', 'desconhecido', 'desconhecida', 'unknown', 'indefinido', 'indefinida', 'sem informacao', '-', '--'];

function triSemAcento(texto) {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

// Texto limpo de um valor bruto: aceita string e número finito; o resto vira ''.
// Controles viram espaço, espaços se juntam e "não informado" & afins valem como vazio.
function triTexto(valor) {
  let texto = '';
  if (typeof valor === 'string') texto = valor;
  else if (typeof valor === 'number' && Number.isFinite(valor)) texto = String(valor);
  texto = texto.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  return TRIAGEM_VAZIOS.includes(triSemAcento(texto)) ? '' : texto;
}

function triObjeto(valor) {
  return valor && typeof valor === 'object' && !Array.isArray(valor) ? valor : {};
}

// "Tem valor" é o oposto de "vazio" para triTexto: espaços, placeholder do LLM ("N/A",
// "não informado"), booleano e objeto não são valor; zero é. Lista tem valor se algum item
// tiver. Sem isso a mescla trocaria um nome conhecido por "N/A" vindo do extrator.
function triTemValor(valor) {
  if (Array.isArray(valor)) return valor.some((item) => triTemValor(item));
  return triTexto(valor) !== '';
}

function triCopiar(valor) {
  return Array.isArray(valor) ? valor.slice() : valor;
}

function triDataReal(iso) {
  const data = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(data.getTime()) && data.toISOString().slice(0, 10) === iso;
}

function triHoje(hojeISO) {
  if (typeof hojeISO !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(hojeISO) || !triDataReal(hojeISO)) {
    throw new TypeError('hojeISO deve ser a data de hoje em America/Sao_Paulo no formato AAAA-MM-DD');
  }
  return hojeISO;
}

// Cada triParse* devolve: undefined (valor ausente), { motivo } (presente mas inválido)
// ou { valor } (válido, já na forma canônica).

function triParseNome(bruto) {
  const texto = triTexto(bruto);
  if (!texto) return undefined;
  // O Conversas usa o telefone como nome quando não conhece o cliente: exige alguma letra.
  if (texto.length > TRIAGEM_NOME_MAXIMO || !/\p{L}/u.test(texto)) return { motivo: 'nome_invalido' };
  return { valor: texto };
}

function triParseInteiro(bruto, minimo, maximo) {
  const texto = triTexto(bruto);
  if (!texto) return undefined;
  if (!/^\d+$/.test(texto)) return { motivo: 'numero_invalido' };
  const numero = Number(texto);
  if (!Number.isSafeInteger(numero) || numero < minimo || numero > maximo) return { motivo: 'fora_da_faixa' };
  return { valor: numero };
}

function triParseDestinos(bruto) {
  const partes = Array.isArray(bruto) ? bruto : [bruto];
  const texto = partes.map((parte) => triTexto(parte)).filter(Boolean).join(', ');
  if (!texto) return undefined;
  const normalizado = triSemAcento(texto);
  const achados = [];
  for (const [nome, regex] of TRIAGEM_DESTINOS) {
    const achado = regex.exec(normalizado);
    if (achado) achados.push({ nome, posicao: achado.index });
  }
  if (achados.length === 0) return { motivo: 'destino_desconhecido' };
  // Na ordem em que o cliente citou; o que não é destino da operação é ignorado.
  achados.sort((a, b) => a.posicao - b.posicao);
  return { valor: achados.map((achado) => achado.nome) };
}

function triParseData(bruto) {
  const texto = triTexto(bruto);
  if (!texto) return undefined;
  let iso = null;
  const emIso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(texto);
  const emBrasileiro = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(texto);
  if (emIso) iso = `${emIso[1]}-${emIso[2]}-${emIso[3]}`;
  else if (emBrasileiro) iso = `${emBrasileiro[3]}-${emBrasileiro[2].padStart(2, '0')}-${emBrasileiro[1].padStart(2, '0')}`;
  if (iso === null || !triDataReal(iso)) return { motivo: 'data_invalida' };
  return { valor: iso };
}

function triParsePeriodo(bruto) {
  const texto = triSemAcento(triTexto(bruto));
  if (!texto) return undefined;
  let ano = null;
  let mes = null;
  let achado = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(texto);
  if (achado) {
    ano = achado[1];
    mes = Number(achado[2]);
  } else if ((achado = /^(\d{1,2})[\/-](\d{4})$/.exec(texto))) {
    mes = Number(achado[1]);
    ano = achado[2];
  } else {
    const anoNoTexto = /\b(20\d{2})\b/.exec(texto);
    const indiceMes = TRIAGEM_MESES_REGEX.findIndex((regex) => regex.test(texto));
    if (anoNoTexto && indiceMes >= 0) {
      ano = anoNoTexto[1];
      mes = indiceMes + 1;
    }
  }
  if (!ano || !mes || mes < 1 || mes > 12) return { motivo: 'periodo_invalido' };
  return { valor: `${ano}-${String(mes).padStart(2, '0')}` };
}

function triParseIdades(bruto) {
  let itens;
  if (Array.isArray(bruto)) {
    itens = bruto.map((item) => triTexto(item));
  } else {
    itens = triTexto(bruto).split(/[,;]/).map((item) => item.trim());
  }
  if (itens.every((item) => item === '')) return undefined;
  const idades = [];
  for (const item of itens) {
    const idade = /^\d+(?:\.\d+)?$/.test(item) ? Number(item) : NaN;
    // NaN também cai aqui: uma idade ruim invalida a lista inteira.
    if (!(idade <= TRIAGEM_IDADE_MAXIMA)) return { motivo: 'idades_invalidas' };
    idades.push(idade);
  }
  return { valor: idades };
}

function triParseEmail(bruto) {
  const texto = triTexto(bruto);
  if (!texto) return undefined;
  if (texto.length > TRIAGEM_EMAIL_MAXIMO || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(texto)) return { motivo: 'email_invalido' };
  return { valor: texto };
}

const TRIAGEM_PARSERS = {
  nome: triParseNome,
  destinos: triParseDestinos,
  periodo_viagem: triParsePeriodo,
  data_chegada: triParseData,
  data_partida: triParseData,
  total_dias: (bruto) => triParseInteiro(bruto, 1, TRIAGEM_MAXIMO_INTEIRO),
  num_viajantes: (bruto) => triParseInteiro(bruto, 1, TRIAGEM_MAXIMO_INTEIRO),
  num_criancas: (bruto) => triParseInteiro(bruto, 0, TRIAGEM_MAXIMO_INTEIRO),
  idades_criancas: triParseIdades,
  email: triParseEmail
};

function triTem(resultado) {
  return resultado !== undefined && resultado.valor !== undefined;
}

/**
 * Converte o que o extrator (ou o CRM) trouxe para a forma canônica da triagem.
 * `campos` só tem chaves com valor válido (ausente = não se sabe); o que chegou mas não
 * presta vai para `descartados` como { campo, motivo }, sem o valor (pode ser dado
 * pessoal e `descartados` vai para incidente/telemetria). `hojeISO` é a data de hoje em
 * America/Sao_Paulo (AAAA-MM-DD); inválido lança TypeError em vez de aceitar data vencida.
 */
function normalizarCampos(bruto, hojeISO) {
  const hoje = triHoje(hojeISO);
  const origem = triObjeto(bruto);
  const campos = {};
  const descartados = [];

  for (const campo of CAMPOS) {
    const resultado = TRIAGEM_PARSERS[campo](origem[campo]);
    if (resultado === undefined) continue;
    if (resultado.motivo) descartados.push({ campo, motivo: resultado.motivo });
    else campos[campo] = resultado.valor;
  }

  if (campos.periodo_viagem !== undefined && campos.periodo_viagem < hoje.slice(0, 7)) {
    delete campos.periodo_viagem;
    descartados.push({ campo: 'periodo_viagem', motivo: 'periodo_passado' });
  }
  for (const campo of ['data_chegada', 'data_partida']) {
    if (campos[campo] !== undefined && campos[campo] < hoje) {
      delete campos[campo];
      descartados.push({ campo, motivo: 'data_passada' });
    }
  }
  if (campos.data_chegada !== undefined && campos.data_partida !== undefined && campos.data_partida < campos.data_chegada) {
    delete campos.data_chegada;
    delete campos.data_partida;
    descartados.push({ campo: 'data_chegada', motivo: 'datas_inconsistentes' });
    descartados.push({ campo: 'data_partida', motivo: 'datas_inconsistentes' });
  }
  if (campos.num_criancas === 0) campos.idades_criancas = [];

  return { campos, descartados };
}

/**
 * Junta o que já se sabe (`base`, normalmente do CRM) com o que o extrator trouxe
 * (`novos`): valor novo substitui o antigo; nulo, vazio e lista vazia não apagam nada;
 * zero é valor. Sem crianças não há idades, e datas fora de ordem após a mescla caem
 * as duas. Não altera os argumentos.
 */
function mesclarCampos(base, novos) {
  const antigos = triObjeto(base);
  const recentes = triObjeto(novos);
  const resultado = {};
  for (const campo of CAMPOS) {
    const valor = triTemValor(recentes[campo]) ? recentes[campo] : antigos[campo];
    if (triTemValor(valor)) resultado[campo] = triCopiar(valor);
  }
  const criancas = triParseInteiro(resultado.num_criancas, 0, TRIAGEM_MAXIMO_INTEIRO);
  if (triTem(criancas) && criancas.valor === 0) resultado.idades_criancas = [];
  const chegada = triParseData(resultado.data_chegada);
  const partida = triParseData(resultado.data_partida);
  if (triTem(chegada) && triTem(partida) && partida.valor < chegada.valor) {
    delete resultado.data_chegada;
    delete resultado.data_partida;
  }
  return resultado;
}

/**
 * O que ainda falta para fechar a triagem, na ordem em que a Bia deve perguntar:
 * nome, destinos, período, dias, adultos, crianças, idades, e-mail.
 * Espera campos que JÁ passaram por normalizarCampos: NÃO confere datas nem período contra
 * hoje, então uma data vencida contaria como informada. Tolera números crus ("2" e 2 valem
 * igual), mas isso é só rede de segurança e não substitui a normalização.
 */
function camposFaltantes(campos) {
  const c = triObjeto(campos);
  const nome = triParseNome(c.nome);
  const destinos = triParseDestinos(c.destinos);
  const periodo = triParsePeriodo(c.periodo_viagem);
  const chegada = triParseData(c.data_chegada);
  const partida = triParseData(c.data_partida);
  const dias = TRIAGEM_PARSERS.total_dias(c.total_dias);
  const adultos = TRIAGEM_PARSERS.num_viajantes(c.num_viajantes);
  const criancas = TRIAGEM_PARSERS.num_criancas(c.num_criancas);
  const idades = triParseIdades(c.idades_criancas);
  const email = triParseEmail(c.email);

  const faltantes = [];
  if (!triTem(nome)) faltantes.push('nome');
  if (!triTem(destinos)) faltantes.push('destinos');
  const datasCompletas = triTem(chegada) && triTem(partida) && partida.valor >= chegada.valor;
  if (!datasCompletas) {
    // Uma data válida já indica a época da viagem; sem nenhuma, precisa do período.
    if (!triTem(periodo) && !triTem(chegada) && !triTem(partida)) faltantes.push('periodo_viagem');
    if (!triTem(dias)) faltantes.push('total_dias');
  }
  if (!triTem(adultos)) faltantes.push('num_viajantes');
  if (!triTem(criancas)) faltantes.push('num_criancas');
  else if (criancas.valor > 0 && (!triTem(idades) || idades.valor.length !== criancas.valor)) faltantes.push('idades_criancas');
  if (!triTem(email)) faltantes.push('email');
  return faltantes;
}

// --- exports ---
module.exports = { CAMPOS, PERGUNTAS_GUIA, normalizarCampos, mesclarCampos, camposFaltantes };
