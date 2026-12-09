// BIA-RESILIENCIA-01 — Conferir handoff ("08c" e "13c"): o handoff só vale com resposta 2xx
// (só ela chega pela saída principal do HTTP) E corpo {"sucesso": true}.
const corpo = $input.first().json;
const ok = corpo !== null && typeof corpo === 'object' && corpo.sucesso === true;
return [{ json: { handoff: { executado: true, ok, motivo: ok ? null : 'resposta do handoff sem sucesso=true' } } }];
// --- seguro ---
// Sem conferir, o handoff não vale: a redatora não promete fila e a equipe é alertada.
return [{ json: { handoff: { executado: true, ok: false, motivo: `falha ao conferir a resposta do handoff: ${falha.erro}` } } }];
