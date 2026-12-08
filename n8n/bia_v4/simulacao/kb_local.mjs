// BIA-RESILIENCIA-01 — Task 5b: KB local do replay (simula a tool `consultar_contexto_bna`).
//
// O redator principal da V4 consulta a base de conhecimento por uma única tool. No replay
// local ela vira uma busca por palavras-chave sobre bna_agent_context/**/*.md: devolve os 3
// trechos mais relevantes (até 700 caracteres cada) com o caminho de origem, que é anexado ao
// caso como se fosse o resultado da tool.
//
// Fica de fora o que não é conteúdo de atendimento: a pasta `_meta/` (documentos de
// manutenção da base) e os README/índices. O frontmatter YAML também não entra nos trechos.
//
// Módulo ESM, determinístico e sem rede: mesma consulta, mesmo resultado.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const KB_TOPO = 3;
export const KB_MAX_CARACTERES = 700;

// Peso dos termos que casam só com o caminho do arquivo (ex.: "altitude" em altitude.md).
const PESO_CAMINHO = 0.5;

// Palavras comuns que não distinguem um trecho do outro (já sem acento).
const PALAVRAS_VAZIAS = new Set([
  'para', 'com', 'uma', 'uns', 'umas', 'que', 'por', 'dos', 'das', 'nos', 'nas', 'aos', 'mais', 'muito',
  'como', 'voce', 'voces', 'tem', 'isso', 'isto', 'esta', 'estao', 'esse', 'essa', 'ser', 'foi', 'sao',
  'meu', 'minha', 'meus', 'minhas', 'seu', 'sua', 'seus', 'suas', 'ele', 'ela', 'eles', 'elas', 'quero',
  'queria', 'queremos', 'gostaria', 'pode', 'posso', 'podem', 'podemos', 'tudo', 'bem', 'ola', 'bom', 'dia',
  'tarde', 'noite', 'obrigado', 'obrigada', 'favor', 'entao', 'sobre', 'qual', 'quais', 'quanto', 'quando',
  'onde', 'tambem', 'ainda', 'mas', 'nao', 'sim', 'tenho', 'temos', 'vai', 'vou', 'vamos', 'fazer',
  'preciso', 'saber', 'pelo', 'pela', 'num', 'numa', 'aqui', 'ali', 'dele', 'dela', 'entre', 'apos', 'ate',
  'sem', 'cada', 'outro', 'outra', 'outros', 'outras', 'ter', 'era', 'ficar', 'fica', 'seria', 'tipo'
]);

function semAcento(texto) {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Tira o "s" do plural para "passeio" casar com "passeios".
function radical(palavra) {
  return palavra.length > 3 && palavra.endsWith('s') ? palavra.slice(0, -1) : palavra;
}

function tokens(texto) {
  const achados = new Set();
  for (const palavra of semAcento(String(texto)).toLowerCase().split(/[^a-z0-9]+/)) {
    if (palavra.length >= 3 && !PALAVRAS_VAZIAS.has(palavra)) achados.add(radical(palavra));
  }
  return achados;
}

function removerFrontmatter(markdown) {
  const achado = /^---\n[\s\S]*?\n---[ \t]*(?:\n|$)/.exec(markdown);
  return achado ? markdown.slice(achado[0].length) : markdown;
}

// Parte um texto longo em pedaços de até `limite` caracteres, preferindo quebra de linha,
// depois fim de frase, depois espaço.
function partirTexto(texto, limite) {
  const pedacos = [];
  let resto = texto.trim();
  while (resto.length > limite) {
    let corte = resto.lastIndexOf('\n', limite);
    if (corte < limite / 2) corte = resto.lastIndexOf('. ', limite - 1) + 1;
    if (corte < limite / 2) corte = resto.lastIndexOf(' ', limite);
    if (corte <= 0) corte = limite;
    pedacos.push(resto.slice(0, corte).trim());
    resto = resto.slice(corte).trim();
  }
  if (resto) pedacos.push(resto);
  return pedacos;
}

// Parágrafos com o título (heading) em que aparecem.
function paragrafosComTitulo(markdown) {
  const paragrafos = [];
  let titulo = '';
  let linhas = [];
  const fechar = () => {
    if (linhas.length) paragrafos.push({ titulo, texto: linhas.join('\n') });
    linhas = [];
  };
  for (const linha of markdown.split('\n')) {
    if (/^#{1,6}\s/.test(linha)) {
      fechar();
      titulo = linha.replace(/^#+\s*/, '').trim();
    } else if (linha.trim() === '') {
      fechar();
    } else {
      linhas.push(linha.trimEnd());
    }
  }
  fechar();
  return paragrafos;
}

function juntar(titulo, partes) {
  return [titulo, ...partes].filter(Boolean).join('\n');
}

/**
 * Divide um markdown em trechos de até `maxCaracteres`, cada um começando pelo título da
 * seção a que pertence (assim o trecho se explica sozinho). Remove o frontmatter YAML.
 * @returns {Array<{caminho: string, texto: string}>}
 */
export function dividirEmTrechos(caminho, markdown, maxCaracteres = KB_MAX_CARACTERES) {
  const corpo = removerFrontmatter(String(markdown).replace(/\r\n?/g, '\n'));
  const trechos = [];
  let atual = null;
  const fechar = () => {
    if (atual && atual.partes.length) trechos.push({ caminho, texto: juntar(atual.titulo, atual.partes) });
    atual = null;
  };
  for (const paragrafo of paragrafosComTitulo(corpo)) {
    const espaco = Math.max(40, maxCaracteres - paragrafo.titulo.length - 1);
    for (const pedaco of partirTexto(paragrafo.texto, espaco)) {
      if (atual && (atual.titulo !== paragrafo.titulo || juntar(atual.titulo, [...atual.partes, pedaco]).length > maxCaracteres)) {
        fechar();
      }
      if (!atual) atual = { titulo: paragrafo.titulo, partes: [] };
      atual.partes.push(pedaco);
    }
  }
  fechar();
  return trechos;
}

/**
 * Monta o índice de busca a partir de arquivos já lidos.
 * @param {Array<{caminho: string, conteudo: string}>} arquivos
 */
export function indexarKb(arquivos) {
  const trechos = [];
  for (const arquivo of arquivos) {
    const tokensCaminho = tokens(arquivo.caminho);
    for (const trecho of dividirEmTrechos(arquivo.caminho, arquivo.conteudo)) {
      trechos.push({ ...trecho, ordem: trechos.length, tokens: tokens(trecho.texto), tokensCaminho });
    }
  }
  const frequencia = new Map();
  for (const trecho of trechos) {
    for (const palavra of trecho.tokens) frequencia.set(palavra, (frequencia.get(palavra) ?? 0) + 1);
  }
  return { trechos, frequencia, total: trechos.length };
}

function peso(indice, palavra) {
  return Math.log(1 + indice.total / (1 + (indice.frequencia.get(palavra) ?? 0)));
}

/**
 * Os `topo` trechos mais relevantes para a consulta (vazio se nenhum termo casar).
 * Desempate por caminho e ordem no arquivo, para o resultado ser sempre o mesmo.
 * @returns {Array<{caminho: string, texto: string, pontos: number}>}
 */
export function buscarKb(indice, consulta, { topo = KB_TOPO } = {}) {
  const termos = tokens(consulta);
  if (termos.size === 0) return [];
  const pontuados = [];
  for (const trecho of indice.trechos) {
    let pontos = 0;
    for (const termo of termos) {
      if (trecho.tokens.has(termo)) pontos += peso(indice, termo);
      if (trecho.tokensCaminho.has(termo)) pontos += PESO_CAMINHO * peso(indice, termo);
    }
    if (pontos > 0) pontuados.push({ caminho: trecho.caminho, texto: trecho.texto, pontos, ordem: trecho.ordem });
  }
  pontuados.sort((a, b) => b.pontos - a.pontos || (a.caminho < b.caminho ? -1 : a.caminho > b.caminho ? 1 : 0) || a.ordem - b.ordem);
  return pontuados.slice(0, topo).map(({ caminho, texto, pontos }) => ({ caminho, texto, pontos }));
}

/**
 * Lê a pasta da base de conhecimento (recursivamente, em ordem alfabética) e indexa.
 * `prefixo` é o início do caminho de origem exibido (ex.: "bna_agent_context").
 */
export function carregarKb(pasta, prefixo = 'bna_agent_context') {
  const arquivos = [];
  const percorrer = (dir, relativo) => {
    const entradas = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entrada of entradas) {
      const rel = relativo ? `${relativo}/${entrada.name}` : entrada.name;
      if (entrada.isDirectory()) {
        if (!entrada.name.startsWith('_')) percorrer(path.join(dir, entrada.name), rel);
      } else if (entrada.isFile() && /\.md$/i.test(entrada.name) && !/readme/i.test(entrada.name)) {
        arquivos.push({ caminho: `${prefixo}/${rel}`, conteudo: readFileSync(path.join(dir, entrada.name), 'utf8') });
      }
    }
  };
  percorrer(pasta, '');
  return indexarKb(arquivos);
}

/** Texto do resultado da tool, como o redator o leria. */
export function formatarKb(trechos) {
  if (trechos.length === 0) return 'A ferramenta não encontrou trechos relevantes para esta consulta.';
  return trechos.map((trecho, i) => `[${i + 1}] ${trecho.caminho}\n${trecho.texto}`).join('\n\n');
}
