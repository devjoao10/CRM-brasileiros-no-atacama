// BIA-RESILIENCIA-01 — auxiliares dos Code nodes da Bia V4.
// O build (n8n/bia_v4/build.mjs) copia para cada Code node só as funções que o trecho
// declara na linha "// auxiliares:". Cada função é um bloco separado por linha em branco.

// Primeiro item de outro nó nesta execução; null se ele não rodou (ou não tem item).
function noDados(nome) {
  try {
    const item = $(nome).first();
    return item && item.json && typeof item.json === 'object' ? item.json : null;
  } catch (erroDeLeitura) {
    return null;
  }
}

// Mensagem curta de um erro para incidente e telemetria. Nunca o objeto inteiro: o erro do
// HTTP Request pode trazer a URL (com o telefone) e o cabeçalho de autenticação.
function noResumoErro(erro) {
  let texto;
  if (erro !== null && typeof erro === 'object') texto = erro.message || erro.description || erro.name || 'erro sem mensagem';
  else texto = erro === undefined || erro === null ? 'erro sem mensagem' : erro;
  return String(texto).replace(/[^\s@]+@[^\s@]+/g, '<email>').replace(/\d{6,}/g, '<numero>').slice(0, 300);
}

// Opções da guarda de saída: fila só conta com handoff confirmado neste turno ou com cliente que
// já estava na fila; a apresentação vem do estado da conversa.
function noContextoDaGuarda() {
  const entrada = $('01 Normalizar entrada').first().json;
  const estado = $('04 Estado da conversa').first().json.estado;
  const handoff = $('10 Situação para o redator').first().json.handoff;
  return {
    handoff_ok: handoff.ok === true || entrada.conversa.na_fila_humana === true,
    apresentacao_necessaria: estado.apresentacao_necessaria === true
  };
}

// Id do lead quando a consulta ao CRM achou o cliente; null se novo, indisponível ou sem estado.
function noLeadDoCrm(estadoNo) {
  const estado = estadoNo && estadoNo.ok === true ? estadoNo.estado : null;
  const achou = estado && estado.status_consulta === 'existente' && Number.isSafeInteger(estado.lead_id) && estado.lead_id > 0;
  return achou ? estado.lead_id : null;
}

// No Basic LLM Chain uma chave vira variável de template do LangChain: o que vem do cliente,
// do CRM ou de um modelo entra nos prompts com as chaves trocadas por parênteses.
function noSemChaves(valor) {
  return String(valor === undefined || valor === null ? '' : valor).replace(/[{]/g, '(').replace(/[}]/g, ')');
}
