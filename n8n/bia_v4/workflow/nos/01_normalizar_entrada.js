// BIA-RESILIENCIA-01 — 01 Normalizar entrada: valida o payload do Conversas, detecta pedido
// explícito de atendimento humano e prepara o que os prompts usam (data e hora em Brasília,
// histórico sem o lote atual e mensagem).
// modulos: entrada.js
// auxiliares: noSemChaves
const NO_DIAS_DA_SEMANA = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
// Brasil sem horário de verão desde 2019: America/Sao_Paulo é UTC-3 o ano todo.
const NO_DESLOCAMENTO_BRASILIA_MS = -3 * 60 * 60 * 1000;

function noAgoraEmBrasilia(instante) {
  const local = new Date(instante.getTime() + NO_DESLOCAMENTO_BRASILIA_MS);
  const doisDigitos = (numero) => String(numero).padStart(2, '0');
  const ano = String(local.getUTCFullYear());
  const mes = doisDigitos(local.getUTCMonth() + 1);
  const dia = doisDigitos(local.getUTCDate());
  const hora = `${doisDigitos(local.getUTCHours())}:${doisDigitos(local.getUTCMinutes())}`;
  return {
    agoraISO: `${ano}-${mes}-${dia}T${hora}:${doisDigitos(local.getUTCSeconds())}-03:00`,
    hojeISO: `${ano}-${mes}-${dia}`,
    dataHoraTexto: `${NO_DIAS_DA_SEMANA[local.getUTCDay()]}, ${dia}/${mes}/${ano} ${hora}`
  };
}

function noHistoricoParaPrompt(itens) {
  if (itens.length === 0) return '(sem mensagens anteriores)';
  return itens.map((item) => `${item.papel === 'cliente' ? 'Cliente' : 'Bia'}: ${noSemChaves(item.texto)}`).join('\n');
}

const entrada = normalizarEntrada($('00 Entrada').first().json.body);
const conversa = entrada.conversa;
const agora = noAgoraEmBrasilia(new Date());
// Histórico SEM o lote atual: o corte é o de entrada.js (separarLoteAtual), a mesma regra do módulo e
// do harness. Saem só os itens do cliente que compõem a MENSAGEM ATUAL (o lote vai em marcador próprio);
// a mensagem do cliente que ficou sem resposta antes do lote e as respostas da Bia continuam.
const historicoAnterior = separarLoteAtual(conversa.historico, conversa.mensagem).anteriores;
return [{
  json: {
    ...entrada,
    // Laço de robô silenciado logo depois de uma resposta da Bia (respondido → silenciado): "R0i" abre
    // o incidente possivel_laco_bot.
    alerta_laco: entrada.alerta_laco === true,
    falha_interna: false,
    pedido_humano: entrada.responder ? detectarPedidoHumano(conversa.mensagem) : { explicito: false, evidencia: '' },
    agora_iso: agora.agoraISO,
    hoje_iso: agora.hojeISO,
    data_hora_texto: agora.dataHoraTexto,
    // Histórico SEM o lote atual: marcador HISTORICO dos prompts e gatilho do bloco Expedições 2027 no 04.
    historico_anterior: historicoAnterior,
    historico_prompt: noHistoricoParaPrompt(historicoAnterior),
    mensagem_prompt: noSemChaves(conversa.mensagem),
    inicio_ms: Date.now()
  }
}];
// --- seguro ---
// Sem entrada normalizada não há como responder com segurança: "02v Falha interna?" leva a
// "13 Escalar sem texto" (incidente + nenhum texto ao cliente).
return [{
  json: {
    valido: false,
    responder: false,
    falha_interna: true,
    alerta_laco: false,
    motivo: 'falha_interna',
    motivo_silencio: 'falha_interna',
    falha,
    conversa: { conversation_id: null, lead_id: null, whatsapp: '', nome: '', mensagem: '', historico: [], na_fila_humana: false },
    pedido_humano: { explicito: false, evidencia: '' },
    inicio_ms: Date.now()
  }
}];
