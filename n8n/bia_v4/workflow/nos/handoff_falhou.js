// BIA-RESILIENCIA-01 — Handoff falhou ("08f" e "13f"): registra por que a conversa NÃO foi
// para a fila. Chega do erro do HTTP ({error}), da conferência com ok=false ({handoff}) ou,
// no 08f, direto da decisão quando não há lead do CRM (aí o handoff nem é chamado).
// auxiliares: noResumoErro
const chegada = $input.first().json || {};
let executado = true;
let motivo;
if (chegada.handoff && typeof chegada.handoff === 'object') {
  motivo = chegada.handoff.motivo || 'resposta do handoff sem sucesso=true';
} else if (chegada.error !== undefined) {
  motivo = `chamada ao handoff falhou: ${noResumoErro(chegada.error)}`;
} else {
  executado = false;
  motivo = 'lead do CRM não identificado: handoff não chamado';
}
return [{ json: { handoff: { executado, ok: false, motivo } } }];
// --- seguro ---
return [{ json: { handoff: { executado: true, ok: false, motivo: `falha ao registrar o handoff que falhou: ${falha.erro}` } } }];
