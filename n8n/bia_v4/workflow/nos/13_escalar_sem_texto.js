// BIA-RESILIENCIA-01 — 13 Escalar sem texto: nenhum modelo produziu resposta segura (ou o
// código antes da resposta quebrou). O cliente não recebe texto; a equipe é alertada e, se a
// conversa está fora da fila, tem lead e ainda não houve handoff, ela vai para a fila.
// auxiliares: noDados, noResumoErro, noLeadDoCrm
const chegada = $input.first().json || {};
const entrada = noDados('01 Normalizar entrada') || {};
const conversa = entrada.conversa && typeof entrada.conversa === 'object' ? entrada.conversa : {};
const leadId = noLeadDoCrm(noDados('04 Estado da conversa'));
// O handoff reatribui à Julia e não é idempotente: se "08" já confirmou, não repete.
const conferido = noDados('08c Conferir handoff');
const handoffJaFeito = !!(conferido && conferido.handoff && conferido.handoff.ok === true);
let motivo;
if (chegada.falha && typeof chegada.falha === 'object') {
  motivo = `falha interna em ${chegada.falha.etapa}: ${noResumoErro(chegada.falha.erro)}`;
} else if (chegada.error !== undefined) {
  const ultimo = noDados('12 Guarda de saída') ? '12w Reescrever' : '11r Redigir (reserva)';
  motivo = `os modelos de redação falharam (último: ${ultimo}): ${noResumoErro(chegada.error)}`;
} else if (Array.isArray(chegada.motivos)) {
  motivo = `saída insegura mesmo após a reescrita: ${chegada.motivos.join(', ')}`;
} else {
  motivo = 'escalada sem motivo identificado';
}
return [{
  json: {
    escalada: true,
    motivo,
    conversation_id: Number.isSafeInteger(conversa.conversation_id) ? conversa.conversation_id : null,
    crm_lead_id: leadId,
    handoff_necessario: conversa.na_fila_humana !== true && !handoffJaFeito && leadId !== null
  }
}];
// --- seguro ---
// Sem plano de escalada: responde sem texto e alerta; o handoff fica para a equipe.
return [{
  json: {
    escalada: true,
    motivo: `falha ao montar a escalada: ${falha.erro}`,
    conversation_id: null,
    crm_lead_id: null,
    handoff_necessario: false
  }
}];
