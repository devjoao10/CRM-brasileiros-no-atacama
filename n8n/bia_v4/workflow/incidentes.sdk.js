// BIA-RESILIENCIA-01 — workflow "BIA — Incidentes" (sumidouro de falhas da Bia V4).
// Dois gatilhos: Error Trigger (este workflow como Error Workflow do atendimento) e
// Execute Workflow Trigger (ramos de erro chamam com etapa, severidade, conversation_id,
// detalhe e execucao_id). Grava uma linha em bia_incidentes e, só se ALERTA_EMAIL estiver
// preenchido, envia e-mail pelo Gmail. Criado INATIVO; publicar é decisão do dono.
import { workflow, node, trigger, sticky, newCredential, ifElse, expr } from '@n8n/workflow-sdk';

const erroEmOutroWorkflow = trigger({
  type: 'n8n-nodes-base.errorTrigger',
  version: 1,
  config: { name: 'Erro em outro workflow', position: [240, 160] },
  output: [{
    execution: {
      id: '231',
      error: { message: 'Exemplo: falha ao chamar o modelo de redação' },
      lastNodeExecuted: 'Bia — Redigir',
      mode: 'webhook'
    },
    workflow: { id: '1', name: 'BIA V4 — Atendimento' }
  }]
});

const chamadoPorOutroWorkflow = trigger({
  type: 'n8n-nodes-base.executeWorkflowTrigger',
  version: 1.1,
  config: {
    name: 'Chamado por outro workflow',
    parameters: {
      inputSource: 'workflowInputs',
      workflowInputs: {
        values: [
          { name: 'etapa', type: 'string' },
          { name: 'severidade', type: 'string' },
          { name: 'conversation_id', type: 'any' },
          { name: 'detalhe', type: 'any' },
          { name: 'execucao_id', type: 'string' }
        ]
      }
    },
    position: [240, 400]
  },
  output: [{
    etapa: '05 Extrair dados',
    severidade: 'alta',
    conversation_id: '1234',
    detalhe: 'Exemplo: modelo principal indisponível',
    execucao_id: '98765'
  }]
});

const configuracao = node({
  type: 'n8n-nodes-base.set',
  version: 3.4,
  config: {
    name: 'Configuração',
    parameters: {
      mode: 'manual',
      assignments: {
        assignments: [
          { id: 'cfg-alerta-email', name: 'ALERTA_EMAIL', value: '', type: 'string' }
        ]
      },
      includeOtherFields: true,
      options: {}
    },
    position: [540, 280]
  },
  output: [{
    ALERTA_EMAIL: '',
    etapa: '05 Extrair dados',
    severidade: 'alta',
    conversation_id: '1234',
    detalhe: 'Exemplo: modelo principal indisponível',
    execucao_id: '98765'
  }]
});

const normalizarIncidente = node({
  type: 'n8n-nodes-base.set',
  version: 3.4,
  config: {
    name: 'Normalizar incidente',
    parameters: {
      mode: 'manual',
      assignments: {
        assignments: [
          {
            id: 'inc-execucao-id',
            name: 'execucao_id',
            type: 'string',
            value: expr('{{ String($json.execution?.id ?? $json.execucao_id ?? "") }}')
          },
          {
            id: 'inc-workflow',
            name: 'workflow',
            type: 'string',
            value: expr('{{ $json.workflow?.name ?? "BIA V4 — Atendimento" }}')
          },
          {
            id: 'inc-etapa',
            name: 'etapa',
            type: 'string',
            value: expr('{{ String($json.execution?.lastNodeExecuted || $json.etapa || "desconhecida") }}')
          },
          {
            id: 'inc-severidade',
            name: 'severidade',
            type: 'string',
            value: expr('{{ ($json.execution || $json.trigger) ? "alta" : (String($json.severidade ?? "").trim().toLowerCase() || "media") }}')
          },
          {
            id: 'inc-conversation-id',
            name: 'conversation_id',
            type: 'string',
            value: expr('{{ $json.conversation_id == null ? "" : String($json.conversation_id) }}')
          },
          {
            id: 'inc-detalhe',
            name: 'detalhe',
            type: 'string',
            value: expr(
              '{{ (() => {\n' +
              '  const ehErro = $json.execution || $json.trigger;\n' +
              '  const mensagemErro = $json.execution?.error?.message || $json.trigger?.error?.message || "sem mensagem de erro";\n' +
              '  const bruto = ehErro ? mensagemErro : $json.detalhe;\n' +
              '  const texto = bruto !== null && typeof bruto === "object" ? JSON.stringify(bruto) : String(bruto ?? "");\n' +
              '  return texto.slice(0, 2000);\n' +
              '})() }}'
            )
          },
          {
            id: 'inc-criado-em',
            name: 'criado_em',
            type: 'string',
            value: expr('{{ $now.toISO() }}')
          },
          {
            id: 'inc-link-execucao',
            name: 'link_execucao',
            type: 'string',
            value: expr('{{ $json.execution?.url ?? "" }}')
          }
        ]
      },
      includeOtherFields: false,
      options: {}
    },
    position: [820, 280]
  },
  output: [{
    execucao_id: '98765',
    workflow: 'BIA V4 — Atendimento',
    etapa: '05 Extrair dados',
    severidade: 'alta',
    conversation_id: '1234',
    detalhe: 'Exemplo: modelo principal indisponível',
    criado_em: '2026-11-11T17:00:00.000-03:00',
    link_execucao: ''
  }]
});

const gravarIncidente = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Gravar em bia_incidentes',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: {
        __rl: true,
        mode: 'list',
        value: 'tcNRtRCpIahOO8Re',
        cachedResultName: 'bia_incidentes'
      },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          execucao_id: expr('{{ $json.execucao_id }}'),
          workflow: expr('{{ $json.workflow }}'),
          etapa: expr('{{ $json.etapa }}'),
          severidade: expr('{{ $json.severidade }}'),
          conversation_id: expr('{{ $json.conversation_id }}'),
          detalhe: expr('{{ $json.detalhe }}'),
          criado_em: expr('{{ $json.criado_em }}')
        },
        matchingColumns: [],
        schema: [
          { id: 'execucao_id', displayName: 'execucao_id', required: false, defaultMatch: false, display: true, type: 'string', readOnly: false, removed: false },
          { id: 'workflow', displayName: 'workflow', required: false, defaultMatch: false, display: true, type: 'string', readOnly: false, removed: false },
          { id: 'etapa', displayName: 'etapa', required: false, defaultMatch: false, display: true, type: 'string', readOnly: false, removed: false },
          { id: 'severidade', displayName: 'severidade', required: false, defaultMatch: false, display: true, type: 'string', readOnly: false, removed: false },
          { id: 'conversation_id', displayName: 'conversation_id', required: false, defaultMatch: false, display: true, type: 'string', readOnly: false, removed: false },
          { id: 'detalhe', displayName: 'detalhe', required: false, defaultMatch: false, display: true, type: 'string', readOnly: false, removed: false },
          { id: 'criado_em', displayName: 'criado_em', required: false, defaultMatch: false, display: true, type: 'dateTime', readOnly: false, removed: false }
        ]
      },
      options: {}
    },
    onError: 'continueRegularOutput',
    position: [1100, 280]
  },
  output: [{
    id: 1,
    execucao_id: '98765',
    workflow: 'BIA V4 — Atendimento',
    etapa: '05 Extrair dados',
    severidade: 'alta',
    conversation_id: '1234',
    detalhe: 'Exemplo: modelo principal indisponível',
    criado_em: '2026-11-11T20:00:00.000Z',
    createdAt: '2026-11-11T20:00:00.000Z',
    updatedAt: '2026-11-11T20:00:00.000Z'
  }]
});

const haEmailDeAlerta = ifElse({
  version: 2.3,
  config: {
    name: 'Há e-mail de alerta?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [
          {
            id: 'cond-alerta-email',
            leftValue: expr('{{ ($("Configuração").first().json.ALERTA_EMAIL ?? "").trim() }}'),
            rightValue: '',
            operator: { type: 'string', operation: 'notEmpty', singleValue: true }
          }
        ],
        combinator: 'and'
      },
      options: {}
    },
    position: [1380, 280]
  }
});

const alertarEquipe = node({
  type: 'n8n-nodes-base.gmail',
  version: 2.2,
  config: {
    name: 'Alertar equipe por e-mail',
    parameters: {
      resource: 'message',
      operation: 'send',
      authentication: 'oAuth2',
      sendTo: expr('{{ ($("Configuração").first().json.ALERTA_EMAIL ?? "").trim() }}'),
      subject: expr('[BIA] Incidente {{ $("Normalizar incidente").first().json.severidade }}: {{ $("Normalizar incidente").first().json.etapa }}'),
      emailType: 'text',
      message: expr(
        'Incidente registrado pela Bia (BIA-RESILIENCIA-01).\n\n' +
        'Severidade: {{ $("Normalizar incidente").first().json.severidade }}\n' +
        'Etapa: {{ $("Normalizar incidente").first().json.etapa }}\n' +
        'Workflow: {{ $("Normalizar incidente").first().json.workflow }}\n' +
        'Execução: {{ $("Normalizar incidente").first().json.execucao_id }}\n' +
        'Conversa: {{ $("Normalizar incidente").first().json.conversation_id || "não informada" }}\n' +
        'Quando: {{ $now.setZone("America/Sao_Paulo").toFormat("dd/MM/yyyy HH:mm:ss") }} (America/Sao_Paulo)\n\n' +
        'Detalhe:\n{{ $("Normalizar incidente").first().json.detalhe }}\n\n' +
        '{{ $("Normalizar incidente").first().json.link_execucao ? "Link da execução: " + $("Normalizar incidente").first().json.link_execucao : "" }}'
      ),
      options: { appendAttribution: false }
    },
    credentials: { gmailOAuth2: newCredential('Gmail account') },
    position: [1660, 160]
  },
  output: [{ id: 'mensagem-enviada', threadId: 'conversa-enviada', labelIds: ['SENT'] }]
});

const notaGeral = sticky(
  '## BIA — Incidentes (BIA-RESILIENCIA-01)\n' +
  'Sumidouro de falhas da Bia V4: nenhuma falha vira texto fixo para o cliente; vira incidente + alerta à equipe.\n\n' +
  '**Entradas**\n' +
  '- Error Trigger: este workflow é o "Error Workflow" do atendimento (execuções que quebram sem tratamento).\n' +
  '- Execute Workflow Trigger: ramos de erro do atendimento chamam (sem esperar) com `etapa`, `severidade`, `conversation_id`, `detalhe`, `execucao_id`.\n\n' +
  '**Saída**: 1 linha em `bia_incidentes` por incidente; se `ALERTA_EMAIL` estiver preenchido, 1 e-mail pelo Gmail.\n\n' +
  '`severidade`: baixa | media | alta | critica (erro não tratado = alta). `detalhe`: sem texto do cliente e sem telefone.\n' +
  'Falha ao gravar na tabela não impede o alerta. Workflow INATIVO por padrão; publicar é decisão do dono.',
  [],
  { name: 'Nota geral', position: [200, -300], width: 760, height: 360, color: 4 }
);

const notaConfiguracao = sticky(
  '## Configuração\n' +
  'Preencha **ALERTA_EMAIL** com o destinatário do alerta (vários: separe por vírgula).\n\n' +
  'Vazio = não envia e-mail; o incidente continua sendo gravado em `bia_incidentes`.',
  [],
  { name: 'Nota configuração', position: [500, 80], width: 240, height: 340, color: 3 }
);

export default workflow('bia-incidentes', 'BIA — Incidentes')
  .add(erroEmOutroWorkflow)
  .to(configuracao)
  .to(normalizarIncidente)
  .to(gravarIncidente)
  .to(haEmailDeAlerta.onTrue(alertarEquipe))
  .add(chamadoPorOutroWorkflow)
  .to(configuracao)
  .add(notaGeral)
  .add(notaConfiguracao);
