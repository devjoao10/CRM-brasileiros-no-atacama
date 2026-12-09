// BIA-RESILIENCIA-01 — descrição do workflow "BIA V4 — Atendimento": nós, ligações e settings.
// n8n/bia_v4/build.mjs transforma esta descrição no JSON do n8n (dist/bia_v4.workflow.json),
// o arquivo que o dono importa na UI. Strings que começam com "=" são expressões do n8n.
// Fluxo: docs/bia_v4_arquitetura_resiliente.md, seção 2. Nasce INATIVO no path agent-bia-v4.
// Ordem de execução v1: em ramos paralelos roda primeiro o nó mais ALTO do canvas; por isso o
// caminho até a resposta fica acima dos incidentes.

// Modelos e geração (a sonda real da Task 5e pode trocar os nomes).
const MODELO_REDATOR = 'models/gemini-3.5-flash';
const MODELO_REDATOR_RESERVA = 'models/gemini-3.5-flash-lite';
const MODELO_EXTRATOR = 'models/gemini-3.5-flash-lite';
const MODELO_EXTRATOR_RESERVA = 'models/gemini-3.5-flash';
const MODELO_REESCRITA = 'models/gemini-3.5-flash-lite';
const TEMPERATURA_REDATOR = 0.4;
const TEMPERATURA_EXTRATOR = 0;
const TEMPERATURA_REESCRITA = 0.2;
// Igual à V4 ao vivo, ajustada direto no n8n para 4096 (export de 09/12/2026); 1024 a reverteria.
const MAX_TOKENS_REDACAO = 4096;
const MAX_ITERACOES_REDATOR = 4;

// IDs das credenciais na instância (global-constraints): o JSON importado na UI já vem ligado a elas.
const CREDENCIAIS = {
  'Google Gemini(PaLM) Api account': 'bfExCtzPat75eohQ',
  'CRM Brasileiros API': 'QulESeRfj4JdhZUI',
  'BNA n8n Internal Webhook Auth': 'MBfZqF9htmi18keV',
  'Header Auth account': 'UAICtc5lz3DuKZEw'
};

const ID_INCIDENTES = 'QQW0I9BSKlo2ixF2';
const ID_KB = 'ZaCLNwNbQ84y4eAW';
const ID_TABELA_EXECUCOES = 'v9IfNfgSuPY9Ps17';
const CRM = 'http://crm:8000';
const HANDOFF = 'http://n8n:5678/webhook/handoff-julia-interno';
const TIMEOUT_HTTP_MS = 15000;

// Saídas: If (sim/não) e nó com onError=continueErrorOutput (principal/erro).
const SIM = 0;
const NAO = 1;
const PRINCIPAL = 0;
const ERRO = 1;

// Telemetria: papel de quem redigiu a resposta -> modelos configurados.
const MODELOS_POR_PAPEL = `({ redator: "${MODELO_REDATOR} (reserva ${MODELO_REDATOR_RESERVA})", redator_reserva: "${MODELO_REDATOR_RESERVA}", reescrita: "${MODELO_REESCRITA}" })`;

// Mensagem do erro de um nó que caiu na saída de erro, sem e-mail nem número longo (telefone).
const ERRO_RESUMIDO = 'String($json.error?.message ?? $json.error?.description ?? (typeof $json.error === "string" ? $json.error : "erro sem mensagem")).replace(/[^\\s@]+@[^\\s@]+/g, "<email>").replace(/\\d{6,}/g, "<numero>").slice(0, 300)';

// Contrato do extrator (prompts/extrator.md): listas como ARRAY, números como number, tudo
// opcional e nullable (campo ausente = não se sabe; o código valida e descarta o que não presta).
const ESQUEMA_EXTRACAO = JSON.stringify({
  type: 'object',
  properties: {
    nome: { type: ['string', 'null'], description: 'nome do cliente' },
    destinos: { type: ['array', 'null'], items: { type: 'string' }, description: 'Atacama, Santiago e/ou Uyuni' },
    periodo_viagem: { type: ['string', 'null'], description: 'AAAA-MM' },
    data_chegada: { type: ['string', 'null'], description: 'AAAA-MM-DD' },
    data_partida: { type: ['string', 'null'], description: 'AAAA-MM-DD' },
    total_dias: { type: ['number', 'null'] },
    num_viajantes: { type: ['number', 'null'], description: 'quantidade de adultos' },
    num_criancas: { type: ['number', 'null'] },
    idades_criancas: { type: ['array', 'null'], items: { type: 'number' } },
    email: { type: ['string', 'null'] },
    quer_humano: { type: ['boolean', 'null'] },
    intencao: { type: ['string', 'null'], description: 'humano | preco | duvida | triagem | outro' }
  }
}, null, 2);


// Descrições do nó homônimo do VMQw5dMYAO5CPPn4, agora com default em todo $fromAI: sem
// default, um argumento omitido pelo modelo derrubava o agente.
const KB_DESCRICAO_QUERY = 'Formule uma consulta completa usando a mensagem atual do cliente e as informações relevantes do histórico, como destino, modalidade, idades das crianças e etapa do atendimento. Não responda ao cliente neste campo; apenas descreva o que deve ser pesquisado.';
const KB_DESCRICAO_DESTINO = 'Destino relacionado à consulta. Use somente um destes valores: Atacama, Santiago ou Uyuni. Considere a mensagem atual e o histórico da conversa. Se nenhum destino estiver identificado, envie uma string vazia.';
const KB_DESCRICAO_ETAPA = 'Identifique a etapa atual da jornada do cliente considerando a mensagem e o histórico. Use somente um destes valores: discovery, planning, decision, pre_trip, in_destination, post_trip ou unknown.\n\nUse:\n- discovery: primeiro contato ou interesse ainda inicial;\n- planning: pesquisando destinos, passeios, datas ou quantidade de dias;\n- decision: solicitando cotação, preço, modalidade ou demonstrando intenção clara de contratar;\n- pre_trip: já é cliente e ainda está se preparando para viajar;\n- in_destination: já está viajando e precisa de suporte;\n- post_trip: já retornou da viagem;\n- unknown: quando não for possível identificar com segurança.';
const KB_DESCRICAO_STATUS = 'Identifique o status atual do contato considerando a mensagem e o histórico da conversa. Use somente um destes valores: lead, quotation, client, travelling, former_client ou unknown.\n\nUse:\n- lead: ainda está pesquisando ou fornecendo informações iniciais;\n- quotation: já solicitou ou está discutindo uma cotação;\n- client: já contratou ou possui reserva confirmada, mas ainda não está viajando;\n- travelling: está atualmente no destino ou durante a viagem;\n- former_client: já concluiu a viagem;\n- unknown: quando não houver informação suficiente para identificar com segurança.\n\nNão presuma que a pessoa é cliente apenas porque demonstra forte interesse.';

function deIA(chave, descricao, padrao) {
  return `={{ /*n8n-auto-generated-fromAI-override*/ $fromAI('${chave}', \`${descricao}\`, 'string', '${padrao}') }}`;
}

function campoDeEntrada(nome, tipo) {
  return { id: nome, displayName: nome, required: false, defaultMatch: false, display: true, canBeUsedToMatch: true, type: tipo, removed: false };
}

function colunaDaTelemetria(nome, tipo) {
  return { id: nome, displayName: nome, required: false, defaultMatch: false, display: true, type: tipo, readOnly: false, removed: false };
}

/**
 * @param {{credencial: Function, subno: Function, codigo: Function, prompt: Function}} build
 *   credencial(nome) -> credencial {id, name}; subno(nome) -> referência a um sub-nó; codigo(nó) ->
 *   jsCode montado; prompt(nome) -> expressão do prompt montado.
 */
module.exports = function descreverWorkflow({ credencial, subno, codigo, prompt }) {
  const gemini = (nome, modelo, temperatura, maxTokens, posicao) => ({
    construtor: 'languageModel',
    type: '@n8n/n8n-nodes-langchain.lmChatGoogleGemini',
    version: 1,
    config: {
      name: nome,
      parameters: { modelName: modelo, options: maxTokens === null ? { temperature: temperatura } : { temperature: temperatura, maxOutputTokens: maxTokens } },
      credentials: { googlePalmApi: credencial('Google Gemini(PaLM) Api account') },
      position: posicao
    }
  });

  const formatoDaExtracao = (nome, posicao) => ({
    construtor: 'outputParser',
    type: '@n8n/n8n-nodes-langchain.outputParserStructured',
    version: 1.3,
    config: { name: nome, parameters: { schemaType: 'manual', inputSchema: ESQUEMA_EXTRACAO }, position: posicao }
  });

  // If 2.3 com uma condição booleana e validação de tipo frouxa.
  const condicao = (nome, expressao, posicao) => ({
    construtor: 'ifElse',
    version: 2.3,
    config: {
      name: nome,
      parameters: {
        conditions: {
          options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' },
          conditions: [{
            id: 'cond-' + nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
            leftValue: `={{ ${expressao} }}`,
            rightValue: '',
            operator: { type: 'boolean', operation: 'true', singleValue: true }
          }],
          combinator: 'and'
        },
        looseTypeValidation: true,
        options: {}
      },
      position: posicao
    }
  });

  const noDeCodigo = (nome, posicao) => ({
    construtor: 'node',
    type: 'n8n-nodes-base.code',
    version: 2,
    config: { name: nome, parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: codigo(nome) }, position: posicao }
  });

  // Chama "BIA — Incidentes" sem esperar; continueRegularOutput: o incidente nunca derruba a Bia.
  const incidente = (nome, etapa, severidade, detalhe, posicao) => ({
    construtor: 'node',
    type: 'n8n-nodes-base.executeWorkflow',
    version: 1.3,
    config: {
      name: nome,
      parameters: {
        source: 'database',
        workflowId: { __rl: true, mode: 'list', value: ID_INCIDENTES, cachedResultName: 'BIA — Incidentes' },
        workflowInputs: {
          mappingMode: 'defineBelow',
          value: {
            etapa,
            severidade,
            conversation_id: "={{ $('01 Normalizar entrada').first().json.conversa.conversation_id ?? '' }}",
            detalhe: `={{ ${detalhe} }}`,
            execucao_id: '={{ $execution.id }}'
          },
          matchingColumns: [],
          schema: [
            campoDeEntrada('etapa', 'string'),
            campoDeEntrada('severidade', 'string'),
            campoDeEntrada('conversation_id', 'any'),
            campoDeEntrada('detalhe', 'any'),
            campoDeEntrada('execucao_id', 'string')
          ],
          attemptToConvertTypes: false,
          convertFieldsToString: true
        },
        mode: 'once',
        options: { waitForSubWorkflow: false }
      },
      onError: 'continueRegularOutput',
      position: posicao
    }
  });

  // HTTP autenticado. `extras` traz método, corpo, query, retry e onError de cada chamada.
  const http = (nome, url, credencialNome, extras, posicao) => ({
    construtor: 'node',
    type: 'n8n-nodes-base.httpRequest',
    version: 4.4,
    config: {
      name: nome,
      parameters: {
        method: extras.metodo,
        url,
        authentication: 'genericCredentialType',
        genericAuthType: 'httpHeaderAuth',
        ...extras.parametros,
        options: { ...extras.opcoes, timeout: TIMEOUT_HTTP_MS }
      },
      credentials: { httpHeaderAuth: credencial(credencialNome) },
      ...extras.no,
      position: posicao
    }
  });
  const corpoJson = (expressao) => ({ sendBody: true, specifyBody: 'json', jsonBody: expressao });
  const comRetry = (tentativas, esperaMs) => ({ retryOnFail: true, maxTries: tentativas, waitBetweenTries: esperaMs, onError: 'continueErrorOutput' });

  const responder = (nome, corpo, posicao) => ({
    construtor: 'node',
    type: 'n8n-nodes-base.respondToWebhook',
    version: 1.5,
    config: { name: nome, parameters: { respondWith: 'json', responseBody: corpo, options: { responseCode: 200 } }, position: posicao }
  });

  const cadeia = (nome, texto, subnos, extras, posicao) => ({
    construtor: 'node',
    type: '@n8n/n8n-nodes-langchain.chainLlm',
    version: 1.9,
    config: {
      name: nome,
      parameters: { promptType: 'define', text: texto, ...extras.parametros },
      subnodes: subnos,
      retryOnFail: true,
      maxTries: 2,
      waitBetweenTries: 1000,
      onError: 'continueErrorOutput',
      position: posicao
    }
  });

  const nota = (nome, texto, posicao, largura, altura, cor) => ({
    construtor: 'sticky',
    conteudo: texto,
    config: { name: nome, position: posicao, width: largura, height: altura, color: cor }
  });

  const PLANO = "$('15p Planejar pós-resposta').first().json.plano";

  const nos = [
    // ------------------------------------------------------------ entrada
    {
      construtor: 'trigger',
      type: 'n8n-nodes-base.webhook',
      version: 2.1,
      config: {
        name: '00 Entrada',
        parameters: { httpMethod: 'POST', path: 'agent-bia-v4', authentication: 'none', responseMode: 'responseNode', options: {} },
        position: [0, 0]
      }
    },
    noDeCodigo('01 Normalizar entrada', [240, 0]),
    condicao('02 Precisa responder?', '$json.responder === true', [480, 0]),
    condicao('02v Falha interna?', '$json.falha_interna === true', [720, 1100]),
    responder('R0 Responder sem texto', "={{ { ignorar: true, acao: 'sem_resposta', trace: $execution.id } }}", [960, 1100]),
    // Incidente da entrada: payload inválido OU laço de robô silenciado pela primeira vez (Task FR).
    // Nomes mantidos por paridade com simulacao/pipeline.mjs; silêncio comum (emoji, reação) não alerta.
    condicao('R0i Entrada inválida?', "$('01 Normalizar entrada').first().json.valido === false || $('01 Normalizar entrada').first().json.alerta_laco === true", [1200, 1100]),
    incidente('R0n Incidente: entrada inválida', '01 Normalizar entrada', 'media', `$('01 Normalizar entrada').first().json.alerta_laco === true ? "possivel_laco_bot" : "payload do Conversas inválido; sem resposta ao cliente: " + $('01 Normalizar entrada').first().json.motivo`, [1440, 1100]),

    // ------------------------------------------------------------ CRM e estado
    http('03 Consultar lead CRM', `=${CRM}/api/leads/by-whatsapp/{{ encodeURIComponent($('01 Normalizar entrada').first().json.conversa.whatsapp) }}`, 'CRM Brasileiros API', {
      metodo: 'GET',
      opcoes: { response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } } },
      // 404 é item normal (lead novo); só erro de rede repete. Falha vira "indisponível" no 04.
      no: { retryOnFail: true, maxTries: 2, waitBetweenTries: 1000, onError: 'continueRegularOutput' }
    }, [720, 0]),
    noDeCodigo('04 Estado da conversa', [960, 0]),
    condicao('04v Estado montado?', '$json.ok === true', [1200, 0]),
    condicao('04c CRM indisponível?', '$json.ok === true && $json.estado.status_consulta === "indisponivel"', [1200, 440]),
    incidente('04i Incidente: CRM indisponível', '03 Consultar lead CRM', 'media', `"consulta do lead no CRM indisponível; a Bia seguiu sem os dados do lead. HTTP " + ($('04 Estado da conversa').first().json.crm_http ?? "sem resposta") + ($('04 Estado da conversa').first().json.crm_erro ? ": " + $('04 Estado da conversa').first().json.crm_erro : "")`, [1440, 440]),

    // ------------------------------------------------------------ extração (o LLM propõe)
    gemini('Gemini 05 extrator', MODELO_EXTRATOR, TEMPERATURA_EXTRATOR, null, [1380, 220]),
    formatoDaExtracao('Formato 05 extração', [1540, 220]),
    cadeia('05 Extrair dados', prompt('extrator'), { model: subno('Gemini 05 extrator'), outputParser: subno('Formato 05 extração') }, { parametros: { hasOutputParser: true } }, [1440, 0]),
    gemini('Gemini 05r extrator reserva', MODELO_EXTRATOR_RESERVA, TEMPERATURA_EXTRATOR, null, [1620, 880]),
    formatoDaExtracao('Formato 05r extração', [1780, 880]),
    cadeia('05r Extrair dados (reserva)', prompt('extrator'), { model: subno('Gemini 05r extrator reserva'), outputParser: subno('Formato 05r extração') }, { parametros: { hasOutputParser: true } }, [1680, 660]),
    {
      construtor: 'node',
      type: 'n8n-nodes-base.set',
      version: 3.4,
      config: { name: '05e Extração vazia', parameters: { mode: 'manual', assignments: { assignments: [] }, includeOtherFields: false, options: {} }, position: [1920, 660] }
    },
    incidente('05i Incidente: extração vazia', '05 Extrair dados', 'media', `"extração falhou no modelo principal e no reserva; a decisão seguiu só com os dados do CRM: " + ${ERRO_RESUMIDO}`, [1920, 880]),

    // ------------------------------------------------------------ decisão e handoff (o código decide)
    noDeCodigo('06 Decidir ação', [1920, 0]),
    condicao('06v Decisão tomada?', '$json.ok === true', [2160, 0]),
    condicao('07 Precisa handoff?', '$json.decisao.acao === "handoff"', [2400, 0]),
    condicao('07l Lead para handoff?', "Number.isSafeInteger($('04 Estado da conversa').first().json.estado.lead_id) && $('04 Estado da conversa').first().json.estado.lead_id > 0", [2640, -480]),
    http('08 Executar handoff', HANDOFF, 'BNA n8n Internal Webhook Auth', {
      metodo: 'POST',
      parametros: corpoJson("={{ { crm_lead_id: $('04 Estado da conversa').first().json.estado.lead_id, conversation_id: $('01 Normalizar entrada').first().json.conversa.conversation_id } }}"),
      no: comRetry(3, 2000)
    }, [2880, -480]),
    noDeCodigo('08c Conferir handoff', [3120, -480]),
    condicao('08k Handoff confirmado?', '$json.handoff.ok === true', [3360, -480]),
    noDeCodigo('08f Handoff falhou', [3600, -240]),
    incidente('08i Incidente: handoff', '08 Executar handoff', 'alta', '"handoff para a fila humana não confirmado; a Bia respondeu sem prometer fila: " + $json.handoff.motivo', [3840, 440]),

    // ------------------------------------------------------------ redação (o LLM escreve, a guarda avalia)
    noDeCodigo('10 Situação para o redator', [3840, 0]),
    condicao('10v Situação montada?', '$json.ok === true', [4080, 0]),
    gemini('Gemini 11 redator', MODELO_REDATOR, TEMPERATURA_REDATOR, MAX_TOKENS_REDACAO, [4200, 220]),
    gemini('Gemini 11 redator reserva', MODELO_REDATOR_RESERVA, TEMPERATURA_REDATOR, MAX_TOKENS_REDACAO, [4350, 220]),
    {
      construtor: 'tool',
      type: '@n8n/n8n-nodes-langchain.toolWorkflow',
      version: 2.2,
      config: {
        name: 'consultar_contexto_bna',
        parameters: {
          description: 'Consulte a base de conhecimento oficial da Brasileiros no Atacama antes de responder dúvidas sobre passeios, roteiros, saúde, documentos, políticas, pagamento ou a empresa. Envie uma busca completa considerando a mensagem atual e o contexto relevante da conversa. Use o retorno como fonte de verdade e nunca invente informações ausentes.',
          source: 'database',
          workflowId: { __rl: true, value: ID_KB, mode: 'list', cachedResultUrl: `/workflow/${ID_KB}`, cachedResultName: 'BIA — Consultar Knowledge Base' },
          workflowInputs: {
            mappingMode: 'defineBelow',
            value: {
              is_first_message: "={{ !Array.isArray($('00 Entrada').first().json.body?.historico) || $('00 Entrada').first().json.body.historico.length === 0 }}",
              query: deIA('query', KB_DESCRICAO_QUERY, ''),
              destination: deIA('destination', KB_DESCRICAO_DESTINO, ''),
              journey_stage: deIA('journey_stage', KB_DESCRICAO_ETAPA, 'unknown'),
              customer_status: deIA('customer_status', KB_DESCRICAO_STATUS, 'unknown')
            },
            matchingColumns: [],
            schema: [
              campoDeEntrada('query', 'string'),
              campoDeEntrada('destination', 'string'),
              campoDeEntrada('journey_stage', 'string'),
              campoDeEntrada('customer_status', 'string'),
              campoDeEntrada('is_first_message', 'boolean')
            ],
            attemptToConvertTypes: false,
            convertFieldsToString: false
          }
        },
        position: [4500, 220]
      }
    },
    {
      construtor: 'node',
      type: '@n8n/n8n-nodes-langchain.agent',
      version: 3.1,
      config: {
        name: '11 Bia — Redigir',
        parameters: {
          promptType: 'define',
          text: "={{ $('01 Normalizar entrada').first().json.mensagem_prompt }}",
          needsFallback: true,
          options: { systemMessage: prompt('redator_sistema'), maxIterations: MAX_ITERACOES_REDATOR, enableStreaming: false }
        },
        subnodes: { model: [subno('Gemini 11 redator'), subno('Gemini 11 redator reserva')], tools: [subno('consultar_contexto_bna')] },
        onError: 'continueErrorOutput',
        position: [4320, 0]
      }
    },
    gemini('Gemini 11r redator reserva', MODELO_REDATOR_RESERVA, TEMPERATURA_REDATOR, MAX_TOKENS_REDACAO, [4560, 880]),
    cadeia('11r Redigir (reserva)', prompt('redator_reserva'), { model: subno('Gemini 11r redator reserva') }, {}, [4560, 660]),
    noDeCodigo('12 Guarda de saída', [4800, 0]),
    condicao('12e Guarda avaliou?', '$json.ok === true', [5000, 0]),
    condicao('12s Saída segura?', '$json.segura === true', [5200, 0]),
    gemini('Gemini 12w reescrita', MODELO_REESCRITA, TEMPERATURA_REESCRITA, MAX_TOKENS_REDACAO, [5280, 880]),
    cadeia('12w Reescrever', prompt('reescrita'), { model: subno('Gemini 12w reescrita') }, {}, [5280, 660]),
    noDeCodigo('12g Guarda após reescrita', [5520, 660]),
    condicao('12v Reescrita segura?', '$json.segura === true', [5760, 660]),
    responder('14 Responder ao Conversas', "={{ { resposta: $json.texto_normalizado, acao: 'respondido', handoff: $('10 Situação para o redator').first().json.handoff.executado === true && $('10 Situação para o redator').first().json.handoff.ok === true, trace: $execution.id } }}", [5520, 0]),

    // ------------------------------------------------------------ escalada (nenhum texto ao cliente)
    noDeCodigo('13 Escalar sem texto', [6000, 1500]),
    responder('R2 Responder escalado', "={{ { ignorar: true, acao: 'escalado_humano', trace: $execution.id } }}", [6240, 1500]),
    incidente('13i Incidente: escalada', '13 Escalar sem texto', 'alta', `"cliente ficou sem resposta da Bia (conversa escalada para humano): " + $('13 Escalar sem texto').first().json.motivo`, [6480, 1380]),
    condicao('13s Handoff na escalada?', "$('13 Escalar sem texto').first().json.handoff_necessario === true", [6480, 1620]),
    http('13a Executar handoff (escalada)', HANDOFF, 'BNA n8n Internal Webhook Auth', {
      metodo: 'POST',
      parametros: corpoJson("={{ { crm_lead_id: $('13 Escalar sem texto').first().json.crm_lead_id, conversation_id: $('13 Escalar sem texto').first().json.conversation_id } }}"),
      no: comRetry(3, 2000)
    }, [6720, 1620]),
    noDeCodigo('13c Conferir handoff (escalada)', [6960, 1620]),
    condicao('13k Handoff da escalada confirmado?', '$json.handoff.ok === true', [7200, 1620]),
    noDeCodigo('13f Handoff da escalada falhou', [7200, 1840]),
    incidente('13j Incidente: handoff da escalada', '13a Executar handoff (escalada)', 'critica', '"cliente sem resposta da Bia E fora da fila humana (o handoff da escalada falhou): " + $json.handoff.motivo', [7440, 1940]),

    // ------------------------------------------------------------ pós-resposta (não muda o que o cliente lê)
    noDeCodigo('15p Planejar pós-resposta', [5760, 0]),
    {
      construtor: 'node',
      type: 'n8n-nodes-base.dataTable',
      version: 1.1,
      config: {
        name: '18 Telemetria',
        parameters: {
          resource: 'row',
          operation: 'insert',
          dataTableId: { __rl: true, mode: 'list', value: ID_TABELA_EXECUCOES, cachedResultName: 'bia_execucoes' },
          columns: {
            mappingMode: 'defineBelow',
            value: {
              execucao_id: '={{ $json.telemetria.execucao_id }}',
              conversation_id: '={{ $json.telemetria.conversation_id }}',
              acao: '={{ $json.telemetria.acao }}',
              handoff: '={{ $json.telemetria.handoff }}',
              modelo: `={{ ${MODELOS_POR_PAPEL}[$json.telemetria.papel] ?? "" }}`,
              guarda_motivos: '={{ $json.telemetria.guarda_motivos }}',
              latencia_ms: '={{ $json.telemetria.latencia_ms }}',
              criado_em: '={{ $json.telemetria.criado_em }}'
            },
            matchingColumns: [],
            schema: [
              colunaDaTelemetria('execucao_id', 'string'),
              colunaDaTelemetria('conversation_id', 'string'),
              colunaDaTelemetria('acao', 'string'),
              colunaDaTelemetria('handoff', 'boolean'),
              colunaDaTelemetria('modelo', 'string'),
              colunaDaTelemetria('guarda_motivos', 'string'),
              colunaDaTelemetria('latencia_ms', 'number'),
              colunaDaTelemetria('criado_em', 'dateTime')
            ]
          },
          options: {}
        },
        onError: 'continueRegularOutput',
        position: [6000, -360]
      }
    },
    condicao('15s Atualizar lead?', '$json.plano.lead.acao === "atualizar"', [6000, -120]),
    http('15 Atualizar lead CRM', `=${CRM}/api/leads/{{ ${PLANO}.lead_id }}`, 'CRM Brasileiros API', {
      metodo: 'PUT',
      parametros: corpoJson(`={{ ${PLANO}.lead.corpo }}`),
      no: comRetry(3, 1000)
    }, [6240, -120]),
    condicao('15c Criar lead?', '$json.plano.lead.acao === "criar"', [6000, 120]),
    // POST não é idempotente: sem retry (um timeout com sucesso no CRM duplicaria o lead).
    http('15n Criar lead CRM', `${CRM}/api/leads`, 'CRM Brasileiros API', {
      metodo: 'POST',
      parametros: corpoJson(`={{ ${PLANO}.lead.corpo }}`),
      no: { retryOnFail: false, onError: 'continueErrorOutput' }
    }, [6240, 120]),
    incidente('15i Incidente: lead CRM', '15 Atualizar lead CRM', 'media', `"gravação do lead no CRM falhou (" + ${PLANO}.lead.acao + "): " + ${ERRO_RESUMIDO}`, [6480, 0]),
    condicao('17s Gravar nota?', '$json.plano.nota.gravar === true', [6000, 360]),
    // A nota vai na query string (?texto=): o HTTP node codifica # | & do texto do cliente.
    http('17 Nota', `=${CRM}/api/leads/{{ ${PLANO}.lead_id }}/anotacoes`, 'CRM Brasileiros API', {
      metodo: 'PUT',
      parametros: { sendQuery: true, specifyQuery: 'keypair', queryParameters: { parameters: [{ name: 'texto', value: `={{ ${PLANO}.nota.texto }}` }] } },
      no: comRetry(2, 1000)
    }, [6240, 360]),
    incidente('17i Incidente: nota', '17 Nota', 'media', `"nota do handoff não gravada no CRM (a equipe fica sem o resumo): " + ${ERRO_RESUMIDO}`, [6480, 360]),
    condicao('16s Gravar tags?', '$json.plano.tags.gravar === true', [6000, 600]),
    http('16a Listar tags CRM', `${CRM}/api/tags`, 'CRM Brasileiros API', {
      metodo: 'GET',
      parametros: { sendQuery: true, specifyQuery: 'keypair', queryParameters: { parameters: [{ name: 'limit', value: '500' }] } },
      no: comRetry(3, 1000)
    }, [6240, 600]),
    http('16b Tags atuais do lead', `=${CRM}/api/tags/lead/{{ ${PLANO}.lead_id }}`, 'CRM Brasileiros API', {
      metodo: 'GET',
      no: comRetry(3, 1000)
    }, [6480, 600]),
    noDeCodigo('16c Unir tags', [6720, 600]),
    condicao('16d Tags mudaram?', '$json.mudou === true', [6960, 600]),
    // PUT /api/tags/lead/{id} com tag_ids SUBSTITUI o conjunto: vai a união de "16c".
    http('16 Tags', `=${CRM}/api/tags/lead/{{ ${PLANO}.lead_id }}`, 'CRM Brasileiros API', {
      metodo: 'PUT',
      parametros: corpoJson("={{ { tag_ids: $('16c Unir tags').first().json.tag_ids } }}"),
      no: comRetry(3, 1000)
    }, [7200, 600]),
    incidente('16i Incidente: tags', '16 Tags', 'baixa', `"tags do lead não gravadas no CRM: " + ${ERRO_RESUMIDO}`, [6960, 820]),
    // Cópia do nó homônimo do VMQw5dMYAO5CPPn4; o corpo lê "00 Entrada" porque aqui $json não é o webhook.
    http('[SHADOW] Chamar pipeline V2', 'http://conversas:8001/webhook/agent-bia-v2-shadow', 'Header Auth account', {
      metodo: 'POST',
      parametros: {
        sendHeaders: true,
        headerParameters: { parameters: [{ name: 'Content-Type', value: 'application/json' }] },
        ...corpoJson("={{ { conversation_id:Number($('00 Entrada').first().json.body.conversation_id), lote:[{msg_type:'text',content:String($('00 Entrada').first().json.body.mensagem ?? '')}], mensagem_interpretacao:String($('00 Entrada').first().json.body.mensagem ?? '') } }}")
      },
      no: { retryOnFail: false, onError: 'continueRegularOutput' }
    }, [6000, 1000]),

    // ------------------------------------------------------------ notas
    nota('Nota geral',
      '## BIA V4 — Atendimento (BIA-RESILIENCIA-01)\n' +
      'Nenhum texto fixo chega ao cliente. O **código** decide triagem, fila e handoff; o LLM só extrai (05) e redige (11), os dois com modelo reserva. Toda falha vira incidente em **BIA — Incidentes** (também o Error Workflow).\n\n' +
      '**Entrada**: POST `agent-bia-v4` (a virada troca para `agent-bia`). **Saída**: `200 {resposta, acao: "respondido", handoff, trace}` ou `200 {ignorar: true, acao: "sem_resposta" | "escalado_humano", trace}`.\n\n' +
      '**Fonte**: `n8n/bia_v4/` no repositório (módulos `code/`, trechos `workflow/nos/`, prompts `prompts/`). Os Code nodes são GERADOS por `node n8n/bia_v4/build.mjs`: não edite aqui.\n\n' +
      'Ordem v1: em ramos paralelos roda primeiro o nó mais alto, por isso o caminho até a resposta fica acima dos incidentes. Depois do Respond a execução continua (CRM, nota, tags, telemetria, sombra V2).',
      [-40, -1000], 1100, 420, 4),
    nota('Nota escalada',
      '## Escalada sem texto\n' +
      'Chega aqui quando nenhum modelo redige uma resposta segura ou quando um Code node antes da resposta quebra. O cliente NÃO recebe texto (`R2`), a equipe recebe o incidente e, se a conversa está fora da fila, tem lead e ainda não houve handoff, ela vai para a fila (`13a`). Handoff da escalada que falha = incidente **critica**.',
      [5960, 1180], 760, 180, 3),
    nota('Nota pós-resposta',
      '## Pós-resposta\n' +
      'A resposta já saiu: nada daqui muda o que o cliente lê. `15p` decide o que gravar: PUT do lead só com campo gravável alterado (sem `periodo_viagem`), POST só para lead novo (404) com nome, nota só com handoff confirmado, tags = UNIÃO das atuais com as desejadas. Falha de HTTP = incidente; falha da telemetria é ignorada.',
      [5960, -760], 900, 200, 5)
  ];

  // [origem, saída, destino]. Em ramos paralelos (mesma origem e saída) a ordem de execução é a
  // altura no canvas, não a ordem desta lista.
  const ligacoes = [
    ['00 Entrada', PRINCIPAL, '01 Normalizar entrada'],
    ['01 Normalizar entrada', PRINCIPAL, '02 Precisa responder?'],
    ['02 Precisa responder?', SIM, '03 Consultar lead CRM'],
    ['02 Precisa responder?', NAO, '02v Falha interna?'],
    ['02v Falha interna?', SIM, '13 Escalar sem texto'],
    ['02v Falha interna?', NAO, 'R0 Responder sem texto'],
    ['R0 Responder sem texto', PRINCIPAL, 'R0i Entrada inválida?'],
    ['R0i Entrada inválida?', SIM, 'R0n Incidente: entrada inválida'],
    ['03 Consultar lead CRM', PRINCIPAL, '04 Estado da conversa'],
    ['04 Estado da conversa', PRINCIPAL, '04v Estado montado?'],
    ['04 Estado da conversa', PRINCIPAL, '04c CRM indisponível?'],
    ['04c CRM indisponível?', SIM, '04i Incidente: CRM indisponível'],
    ['04v Estado montado?', SIM, '05 Extrair dados'],
    ['04v Estado montado?', NAO, '13 Escalar sem texto'],
    ['05 Extrair dados', PRINCIPAL, '06 Decidir ação'],
    ['05 Extrair dados', ERRO, '05r Extrair dados (reserva)'],
    ['05r Extrair dados (reserva)', PRINCIPAL, '06 Decidir ação'],
    ['05r Extrair dados (reserva)', ERRO, '05e Extração vazia'],
    ['05r Extrair dados (reserva)', ERRO, '05i Incidente: extração vazia'],
    ['05e Extração vazia', PRINCIPAL, '06 Decidir ação'],
    ['06 Decidir ação', PRINCIPAL, '06v Decisão tomada?'],
    ['06v Decisão tomada?', SIM, '07 Precisa handoff?'],
    ['06v Decisão tomada?', NAO, '13 Escalar sem texto'],
    ['07 Precisa handoff?', SIM, '07l Lead para handoff?'],
    ['07 Precisa handoff?', NAO, '10 Situação para o redator'],
    ['07l Lead para handoff?', SIM, '08 Executar handoff'],
    ['07l Lead para handoff?', NAO, '08f Handoff falhou'],
    ['08 Executar handoff', PRINCIPAL, '08c Conferir handoff'],
    ['08 Executar handoff', ERRO, '08f Handoff falhou'],
    ['08c Conferir handoff', PRINCIPAL, '08k Handoff confirmado?'],
    ['08k Handoff confirmado?', SIM, '10 Situação para o redator'],
    ['08k Handoff confirmado?', NAO, '08f Handoff falhou'],
    ['08f Handoff falhou', PRINCIPAL, '10 Situação para o redator'],
    ['08f Handoff falhou', PRINCIPAL, '08i Incidente: handoff'],
    ['10 Situação para o redator', PRINCIPAL, '10v Situação montada?'],
    ['10v Situação montada?', SIM, '11 Bia — Redigir'],
    ['10v Situação montada?', NAO, '13 Escalar sem texto'],
    ['11 Bia — Redigir', PRINCIPAL, '12 Guarda de saída'],
    ['11 Bia — Redigir', ERRO, '11r Redigir (reserva)'],
    ['11r Redigir (reserva)', PRINCIPAL, '12 Guarda de saída'],
    ['11r Redigir (reserva)', ERRO, '13 Escalar sem texto'],
    ['12 Guarda de saída', PRINCIPAL, '12e Guarda avaliou?'],
    // Guarda que quebrou: escala (mesma regra do harness), em vez de reescrever às cegas.
    ['12e Guarda avaliou?', SIM, '12s Saída segura?'],
    ['12e Guarda avaliou?', NAO, '13 Escalar sem texto'],
    ['12s Saída segura?', SIM, '14 Responder ao Conversas'],
    ['12s Saída segura?', NAO, '12w Reescrever'],
    ['12w Reescrever', PRINCIPAL, '12g Guarda após reescrita'],
    ['12w Reescrever', ERRO, '13 Escalar sem texto'],
    ['12g Guarda após reescrita', PRINCIPAL, '12v Reescrita segura?'],
    ['12v Reescrita segura?', SIM, '14 Responder ao Conversas'],
    ['12v Reescrita segura?', NAO, '13 Escalar sem texto'],
    ['14 Responder ao Conversas', PRINCIPAL, '15p Planejar pós-resposta'],
    ['13 Escalar sem texto', PRINCIPAL, 'R2 Responder escalado'],
    ['R2 Responder escalado', PRINCIPAL, '13i Incidente: escalada'],
    ['R2 Responder escalado', PRINCIPAL, '13s Handoff na escalada?'],
    ['13s Handoff na escalada?', SIM, '13a Executar handoff (escalada)'],
    ['13s Handoff na escalada?', NAO, '15p Planejar pós-resposta'],
    ['13a Executar handoff (escalada)', PRINCIPAL, '13c Conferir handoff (escalada)'],
    ['13a Executar handoff (escalada)', ERRO, '13f Handoff da escalada falhou'],
    ['13c Conferir handoff (escalada)', PRINCIPAL, '13k Handoff da escalada confirmado?'],
    ['13k Handoff da escalada confirmado?', SIM, '15p Planejar pós-resposta'],
    ['13k Handoff da escalada confirmado?', NAO, '13f Handoff da escalada falhou'],
    ['13f Handoff da escalada falhou', PRINCIPAL, '15p Planejar pós-resposta'],
    ['13f Handoff da escalada falhou', PRINCIPAL, '13j Incidente: handoff da escalada'],
    ['15p Planejar pós-resposta', PRINCIPAL, '18 Telemetria'],
    ['15p Planejar pós-resposta', PRINCIPAL, '15s Atualizar lead?'],
    ['15p Planejar pós-resposta', PRINCIPAL, '15c Criar lead?'],
    ['15p Planejar pós-resposta', PRINCIPAL, '17s Gravar nota?'],
    ['15p Planejar pós-resposta', PRINCIPAL, '16s Gravar tags?'],
    ['15p Planejar pós-resposta', PRINCIPAL, '[SHADOW] Chamar pipeline V2'],
    ['15s Atualizar lead?', SIM, '15 Atualizar lead CRM'],
    ['15 Atualizar lead CRM', ERRO, '15i Incidente: lead CRM'],
    ['15c Criar lead?', SIM, '15n Criar lead CRM'],
    ['15n Criar lead CRM', ERRO, '15i Incidente: lead CRM'],
    ['17s Gravar nota?', SIM, '17 Nota'],
    ['17 Nota', ERRO, '17i Incidente: nota'],
    ['16s Gravar tags?', SIM, '16a Listar tags CRM'],
    ['16a Listar tags CRM', PRINCIPAL, '16b Tags atuais do lead'],
    ['16a Listar tags CRM', ERRO, '16i Incidente: tags'],
    ['16b Tags atuais do lead', PRINCIPAL, '16c Unir tags'],
    ['16b Tags atuais do lead', ERRO, '16i Incidente: tags'],
    ['16c Unir tags', PRINCIPAL, '16d Tags mudaram?'],
    ['16d Tags mudaram?', SIM, '16 Tags'],
    ['16 Tags', ERRO, '16i Incidente: tags']
  ];

  return {
    nome: 'BIA V4 — Atendimento',
    settings: { executionOrder: 'v1', errorWorkflow: ID_INCIDENTES, executionTimeout: 150, saveDataErrorExecution: 'all' },
    credenciais: CREDENCIAIS,
    nos,
    ligacoes
  };
};
