// BIA-RESILIENCIA-01 — utilitário dos testes (NÃO é um teste: o nome não casa com *.test.mjs).
//
// Os módulos de n8n/bia_v4/code/ viram Code nodes do n8n: o build concatena os
// arquivos e remove tudo a partir da linha de marcador de exports. Este arquivo
// registra, para cada módulo, os testes que provam que ele sobrevive a isso:
//   - um único marcador, seguido de module.exports com só a API pública;
//   - nada de require/import/$env/process/Buffer antes do marcador;
//   - roda num contexto VAZIO (sem globais do Node) e devolve o mesmo resultado;
//   - nenhum nome de topo repetido entre os módulos da pasta (a concatenação
//     redeclararia a variável e quebraria o nó).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const requireCjs = createRequire(import.meta.url);
const PASTA_CODIGO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'code');

export const MARCADOR_EXPORTS = '// --- exports ---';

// Termos que não existem (ou não devem ser usados) dentro de um Code node do n8n.
const PROIBIDOS = [
  [/\brequire\s*\(/, 'require()'],
  [/\bimport\b/, 'import'],
  [/\$env\b/, '$env'],
  [/\bprocess\b/, 'process'],
  [/\bBuffer\b/, 'Buffer'],
  [/\b__dirname\b|\b__filename\b/, '__dirname/__filename'],
  [/\bmodule\b/, 'module'],
  [/\bexports\b/, 'exports']
];

export function lerModulo(arquivo) {
  const texto = readFileSync(path.join(PASTA_CODIGO, arquivo), 'utf8');
  const linhas = texto.split(/\r?\n/);
  const marcadores = [];
  linhas.forEach((linha, indice) => {
    if (linha.trim() === MARCADOR_EXPORTS) marcadores.push(indice);
  });
  const codigo = marcadores.length ? linhas.slice(0, marcadores[0]).join('\n') : texto;
  const depois = marcadores.length ? linhas.slice(marcadores[0] + 1).join('\n') : '';
  return { texto, codigo, depois, marcadores };
}

function semComentarios(codigo) {
  return codigo
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((linha) => !/^\s*\/\//.test(linha))
    .join('\n');
}

// Declarações na coluna 0 = nomes de topo (o código do repo é indentado dentro de funções).
export function nomesDeTopo(codigo) {
  const nomes = [];
  for (const linha of codigo.split('\n')) {
    const achado = /^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)|^(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)/.exec(linha);
    if (achado) nomes.push(achado[1] ?? achado[2]);
  }
  return nomes;
}

function viaJson(valor) {
  return JSON.parse(JSON.stringify(valor));
}

/**
 * Registra os testes de compatibilidade de um módulo com o Code node do n8n.
 * @param {string} arquivo  ex.: 'entrada.js'
 * @param {string[]} api    nomes exportados (a API pública do módulo)
 * @param {Array<(api: object) => unknown>} amostras  chamadas puras, rodadas no módulo
 *        real (CommonJS) e na cópia avaliada num contexto vazio; os resultados devem coincidir.
 */
export function registrarTestesDeCompatibilidade({ arquivo, api, amostras }) {
  describe(`${arquivo}: compatível com o Code node do n8n`, () => {
    const modulo = lerModulo(arquivo);

    it('tem exatamente um marcador de exports, seguido só de module.exports', () => {
      assert.equal(modulo.marcadores.length, 1, `esperava 1 linha "${MARCADOR_EXPORTS}"`);
      assert.match(modulo.depois.trim(), /^module\.exports\s*=\s*\{[\s\S]*\};?$/);
    });

    it('não usa require/import/$env/process/Buffer antes do marcador', () => {
      const codigo = semComentarios(modulo.codigo);
      for (const [regex, rotulo] of PROIBIDOS) {
        assert.doesNotMatch(codigo, regex, `${arquivo} usa ${rotulo}, indisponível no Code node`);
      }
    });

    it('exporta somente a API pública', () => {
      const exportado = requireCjs(path.join(PASTA_CODIGO, arquivo));
      assert.deepEqual(Object.keys(exportado).sort(), [...api].sort());
    });

    it('roda sem globais do Node e devolve o mesmo resultado do módulo real', () => {
      const real = requireCjs(path.join(PASTA_CODIGO, arquivo));
      const isolado = vm.runInNewContext(`${modulo.codigo}\n;({ ${api.join(', ')} })`, {}, { filename: arquivo });
      for (const nome of api) {
        assert.equal(typeof isolado[nome], typeof real[nome], `${nome} divergiu entre o módulo real e o isolado`);
      }
      amostras.forEach((amostra, indice) => {
        assert.deepEqual(viaJson(amostra(isolado)), viaJson(amostra(real)), `amostra ${indice} diverge`);
      });
    });

    it('nomes de topo não colidem com os dos outros módulos de code/', () => {
      const meus = new Set(nomesDeTopo(modulo.codigo));
      assert.ok(meus.size > 0, 'nenhum nome de topo encontrado: o detector está errado?');
      for (const outro of readdirSync(PASTA_CODIGO).filter((f) => f.endsWith('.js') && f !== arquivo)) {
        const repetidos = nomesDeTopo(lerModulo(outro).codigo).filter((nome) => meus.has(nome));
        assert.deepEqual(repetidos, [], `${arquivo} e ${outro} declaram os mesmos nomes de topo`);
      }
    });
  });
}

// Caractere invisível LITERAL no código (ZWJ, seletor de variação de emoji, marca combinante,
// controle…) some na revisão e se perde quando o arquivo passa por ferramenta que "normaliza"
// texto. Em regex e string use o escape: barra invertida, a letra u e quatro dígitos
// hexadecimais. Tab, quebra de linha e retorno são aceitos. Função à parte (e não dentro de
// registrarTestesDeCompatibilidade) para cada módulo aderir quando estiver limpo.
const INVISIVEL = /(?![\t\n\r])[\p{Cc}\p{Cf}\p{Mn}\p{Zl}\p{Zp}]/u;

export function registrarTesteSemCaracteresInvisiveis(arquivo) {
  describe(`${arquivo}: sem caracteres invisíveis literais`, () => {
    it('usa escape no lugar de ZWJ, seletor de variação, marcas combinantes e controles', () => {
      const achados = [];
      lerModulo(arquivo).texto.split('\n').forEach((linha, indice) => {
        for (const caractere of linha) {
          if (INVISIVEL.test(caractere)) {
            const codigo = caractere.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
            achados.push(`linha ${indice + 1}: U+${codigo}`);
          }
        }
      });
      assert.deepEqual(achados, []);
    });
  });
}
