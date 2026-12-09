// BIA-RESILIENCIA-01 — 12 Guarda de saída: avalia o texto da redatora antes de ele chegar ao
// cliente. Só avalia; quem conserta é "12w Reescrever" (uma vez).
// modulos: guarda.js
// auxiliares: noSemChaves, noContextoDaGuarda
// "11 Bia — Redigir" (agente) devolve {output}; "11r Redigir (reserva)" (chain) devolve {text}.
const chegada = $input.first().json || {};
const doAgente = typeof chegada.output === 'string';
const texto = doAgente ? chegada.output : typeof chegada.text === 'string' ? chegada.text : '';
const avaliacao = avaliarSaida(texto, noContextoDaGuarda());
return [{
  json: {
    ok: true,
    ...avaliacao,
    papel: doAgente ? 'redator' : 'redator_reserva',
    motivos_texto: avaliacao.motivos.join(', '),
    texto_original_prompt: noSemChaves(texto)
  }
}];
// --- seguro ---
// Guarda que quebra não decide nada: "12e Guarda avaliou?" leva a "13 Escalar sem texto" (mesma
// regra do harness de replay), em vez de reescrever um texto que ninguém avaliou.
return [{ json: { ok: false, segura: false, motivos: [], texto_normalizado: '', papel: 'redator', motivos_texto: '', falha } }];
