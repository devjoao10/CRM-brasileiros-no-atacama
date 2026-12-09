// BIA-RESILIENCIA-01 — 10 Situação para o redator: os fatos que o código já decidiu (cliente,
// apresentação, fila e handoff, próximo dado, Expedições 2027) no bloco SITUAÇÃO ATUAL.
// modulos: situacao.js
// auxiliares: noSemChaves
const entrada = $('01 Normalizar entrada').first().json;
const estadoNo = $('04 Estado da conversa').first().json;
const decisao = $('06 Decidir ação').first().json.decisao;
// Chega de "07 Precisa handoff?" (sem handoff), de "08k Handoff confirmado?" ou de "08f Handoff falhou".
const chegada = $input.first().json;
const recebido = chegada && chegada.handoff && typeof chegada.handoff === 'object' ? chegada.handoff : null;
const handoff = recebido
  ? { executado: recebido.executado === true, ok: recebido.ok === true, motivo: recebido.motivo || null }
  : { executado: false, ok: null, motivo: null };
const situacao = montarSituacao({
  conversa: entrada.conversa,
  estado: estadoNo.estado,
  decisao,
  handoff,
  expedicoes: estadoNo.expedicoes_2027,
  agoraISO: entrada.agora_iso
});
return [{
  json: {
    ok: true,
    handoff,
    situacao,
    situacao_prompt: noSemChaves(situacao),
    // Para prompt que já traz o título "SITUAÇÃO ATUAL" logo antes do marcador.
    situacao_prompt_sem_titulo: noSemChaves(situacao.replace(/^SITUAÇÃO ATUAL\s*/u, ''))
  }
}];
// --- seguro ---
// Sem a situação a redatora poderia prometer fila sem handoff: "10v Situação montada?" leva a
// "13 Escalar sem texto".
return [{ json: { ok: false, falha } }];
