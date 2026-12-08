// BIA-RESILIENCIA-01 — 04 Estado da conversa: lead do CRM (existente, novo ou indisponível),
// necessidade de apresentação e bloco Expedições 2027 (só quando vigente e relevante; EXP27-01).
// modulos: estado.js, expedicoes_2027.js
// auxiliares: noResumoErro, noSemChaves
// "campo: valor" por linha do que o CRM já sabe, para o extrator ("nenhum" se nada).
function noDadosConhecidos(campos) {
  const linhas = Object.entries(campos).map(([campo, valor]) => `${campo}: ${Array.isArray(valor) ? valor.join(', ') : valor}`);
  return linhas.length > 0 ? noSemChaves(linhas.join('\n')) : 'nenhum';
}

const entrada = $('01 Normalizar entrada').first().json;
const respostaCrm = $('03 Consultar lead CRM').first().json;
const estado = montarEstado({ respostaCrm, historico: entrada.conversa.historico, agoraISO: entrada.agora_iso });
const codigoHttp = Number(respostaCrm.statusCode);
return [{
  json: {
    ok: true,
    estado,
    // Gatilho do bloco: mensagem atual + histórico SEM o lote atual (o mesmo do marcador HISTORICO).
    expedicoes_2027: blocoExpedicoes2027({ agoraISO: entrada.agora_iso, mensagem: entrada.conversa.mensagem, historicoTexto: entrada.historico_anterior }),
    dados_conhecidos_prompt: noDadosConhecidos(estado.campos_crm),
    // Só para o incidente de CRM indisponível: código HTTP e erro resumido, nunca a URL (tem o telefone).
    crm_http: Number.isFinite(codigoHttp) ? codigoHttp : null,
    crm_erro: respostaCrm.error ? noResumoErro(respostaCrm.error) : null
  }
}];
// --- seguro ---
// Estado desconhecido: não dá para redigir com segurança; "04v Estado montado?" leva a
// "13 Escalar sem texto".
return [{ json: { ok: false, falha } }];
