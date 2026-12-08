// BIA-RESILIENCIA-01 — Task 5b: impressão digital dos prompts e dos módulos que um lote usou.
//
// Um lote leva horas (os agentes escrevem as saídas) e os prompts e módulos de n8n/bia_v4/
// continuam mudando. `preparar` guarda esta impressão no estado.json; decidir, guardar e
// finalizar recusam rodar se ela mudou, porque misturar etapas de versões diferentes dos
// prompts/módulos invalidaria o teste (a saída do agente respondeu a outro prompt).
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARQUIVOS_PROMPTS } from './pipeline.mjs';

const PASTA_CODIGO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'code');

// Quebra de linha normalizada: o mesmo texto em Windows e Linux dá o mesmo hash.
function hashDe(texto) {
  return createHash('sha256').update(texto.replace(/\r\n?/g, '\n'), 'utf8').digest('hex');
}

/**
 * Impressão digital das fontes de um lote: os 4 prompts (em `pastaPrompts`) e todos os módulos de
 * n8n/bia_v4/code/. `arquivos` guarda o hash de cada um (para dizer o que mudou) e `hash` resume
 * tudo.
 * @returns {{hash: string, arquivos: Record<string, string>}}
 */
export function calcularFontes(pastaPrompts) {
  const arquivos = {};
  for (const nome of Object.values(ARQUIVOS_PROMPTS)) {
    arquivos[`prompts/${nome}`] = hashDe(readFileSync(path.join(pastaPrompts, nome), 'utf8'));
  }
  for (const nome of readdirSync(PASTA_CODIGO).filter((arquivo) => arquivo.endsWith('.js')).sort()) {
    arquivos[`code/${nome}`] = hashDe(readFileSync(path.join(PASTA_CODIGO, nome), 'utf8'));
  }
  const hash = hashDe(Object.entries(arquivos).map(([nome, digest]) => `${nome}|${digest}`).join('\n'));
  return { hash, arquivos };
}

/** Nomes dos arquivos que mudaram, sumiram ou apareceram entre duas impressões. */
export function arquivosAlterados(guardada, atual) {
  const antes = (guardada && guardada.arquivos) || {};
  const depois = atual.arquivos;
  const nomes = new Set([...Object.keys(antes), ...Object.keys(depois)]);
  return [...nomes].filter((nome) => antes[nome] !== depois[nome]).sort();
}
