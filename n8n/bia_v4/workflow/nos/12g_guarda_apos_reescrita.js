// BIA-RESILIENCIA-01 — 12g Guarda após reescrita: a mesma guarda sobre o texto de "12w
// Reescrever". Insegura de novo: "12v Reescrita segura?" leva a "13 Escalar sem texto".
// modulos: guarda.js
// auxiliares: noContextoDaGuarda
const chegada = $input.first().json || {};
const avaliacao = avaliarSaida(typeof chegada.text === 'string' ? chegada.text : '', noContextoDaGuarda());
return [{ json: { ...avaliacao, papel: 'reescrita', motivos_texto: avaliacao.motivos.join(', ') } }];
// --- seguro ---
// Sem guarda não há como saber se o texto é seguro: nada vai ao cliente ("12v" leva a "13").
return [{ json: { segura: false, motivos: ['falha_guarda'], texto_normalizado: '', papel: 'reescrita', motivos_texto: 'falha_guarda', falha } }];
