# n8n/workflows — exports versionados

> **EXPORT LIVE ATUAL: `live_exports/20261111_bf/`**, guardado FORA do repositório (que é
> público): é uma pasta local do dono e não vem num clone. BIA-RESILIENCIA-01, exportado em
> 2026-11-11 pelo n8n MCP, somente leitura; o `MANIFEST.json` da pasta traz sha256 e
> `versionId` dos 16 workflows. É a **baseline de reversão da virada da Bia V4**: o
> estado em que o `VMQw5dMYAO5CPPn4` atende `POST /webhook/agent-bia`. Passo a passo da
> virada e da reversão: [`docs/runbooks/bia_v4_virada.md`](../../docs/runbooks/bia_v4_virada.md).
>
> Atenção: os arquivos soltos NESTA pasta (2026-05-21) permanecem DESATUALIZADOS e
> são mantidos por valor histórico — em especial o export antigo do WF-01 Agente
> Bia, única fonte do conteúdo removido no rewrite live do prompt (LGPD, pagamento,
> saúde/altitude), usado pelo `bna_agent_context/`.
> Antes de editar ou publicar qualquer workflow live: re-exportar os que serão
> tocados para `live_exports/<timestamp>/` (rollback; as pastas de 2026-11 em diante ficam
> fora do repositório).

## Inventário live (2026-11-11)

Fonte: `live_exports/20261111_bf/MANIFEST.json` (16 workflows; a tabela lista os de produção e
os legados da Bia; o resto fica só no manifest, fora do repositório) + o export do "BIA — Incidentes" em
`live_exports/20261111_bf/v4/` + a Bia V4 (ainda não importada).

| Workflow | ID | Ativo | Nós | Gatilho | Export (em `live_exports/20261111_bf/`) |
|---|---|---|---|---|---|
| BIA — CORREÇÃO — humano direto e Black | `VMQw5dMYAO5CPPn4` | sim | 39 | `POST /webhook/agent-bia` | `VMQw5dMYAO5CPPn4__bia-correcao-humano-direto-e-black.json` |
| BIA — Consultar Knowledge Base | `ZaCLNwNbQ84y4eAW` | sim | 3 | sub-workflow (Execute Workflow Trigger) | `ZaCLNwNbQ84y4eAW__bia-consultar-knowledge-base.json` |
| BIA — Buscar Contexto BNA | `xysFckiB0Q5CMpD8` | sim | 3 | sub-workflow (Execute Workflow Trigger) | `xysFckiB0Q5CMpD8__bia-buscar-contexto-bna.json` |
| Handoff Humano → Julia | `8FDeO5HIaUauVoZB` | sim | 6 | `POST /webhook/handoff-julia-interno` | `8FDeO5HIaUauVoZB__handoff-humano-julia.json` |
| Gerenciador BIA — CORREÇÃO de falha complementar | `3zpcwIGdOMbW32uG` | sim | 30 | `POST /webhook/gerenciador-leads` | `3zpcwIGdOMbW32uG__gerenciador-bia-correcao-de-falha-complementar.json` |
| Formulário do Site → CRM BnA | `b8R0yXpUcIlNhXIH` | sim | 20 | `POST /webhook/formulario-site` | `b8R0yXpUcIlNhXIH__formulario-do-site-crm-bna.json` |
| BIA — CORREÇÃO — humano direto e Black (cópia antiga, mesmo nome) | `RIiXxydgL2Q51YsW` | não | 24 | `POST /webhook/agent-bia` | `RIiXxydgL2Q51YsW__bia-correcao-humano-direto-e-black.json` |
| WF-01 Agente Bia | `sd9gjIKZpGi75qmq` | não | 19 | `POST /webhook/agent-bia` | `sd9gjIKZpGi75qmq__wf-01-agente-bia.json` |
| Gerenciador BIA — FINAL | `03GScvUCzQaVVQ2Q` | não | 29 | `POST /webhook/gerenciador-leads` | `03GScvUCzQaVVQ2Q__gerenciador-bia-final.json` |
| Agente Gerenciador de Leads — BnA | `6o8aUBnewvDU7eTT` | não | 22 | `POST /webhook/gerenciador-leads` | `6o8aUBnewvDU7eTT__agente-gerenciador-de-leads-bna.json` |
| Handoff Humano — Julia e Amanda | `bModJlP53Rnazo1n` | não | 24 | `POST /webhook/handoff-julia-interno` | `bModJlP53Rnazo1n__handoff-humano-julia-e-amanda.json` |
| BIA — Incidentes | `QQW0I9BSKlo2ixF2` | não (criado inativo; publicar é a Fase 0 do runbook) | 9 | Error Trigger + Execute Workflow Trigger (sem webhook) | `v4/QQW0I9BSKlo2ixF2__bia-incidentes.json` (fora do `MANIFEST.json`) |
| BIA V4 — Atendimento (ainda não importada) | sem ID até importar | não | 75 | `POST /webhook/agent-bia-v4` (vira `agent-bia` na virada) | fonte `n8n/bia_v4/`; artefato `n8n/bia_v4/dist/bia_v4.workflow.json` |

Notas:

- **Bia de produção:** o `VMQw5dMYAO5CPPn4` atende `POST /webhook/agent-bia` hoje e é a baseline de reversão; a V4 o substitui no mesmo path. O Conversas chama esse path FIXO no código (não há variável de ambiente que o mude). No `MANIFEST.json`, `versionId` e `activeVersionId` do `VMQw…` são iguais (`647f44a5-5109-4303-876c-061ecedc031e`): antes de despublicar ou republicar, confira que o workflow ao vivo ainda está nessa versão (runbook, portão 5).
- **Nomes e paths repetidos (confira sempre o ID):** o `RIiXxydgL2Q51YsW` tem o MESMO nome do `VMQw…`; ele e o `sd9gjIKZpGi75qmq` estão inativos mas têm o path `agent-bia`. O n8n não ativa dois workflows com o mesmo método e path, então a troca é despublicar um e publicar o outro. O mesmo vale para `gerenciador-leads` (ativo: `3zpc…`) e `handoff-julia-interno` (ativo: `8FDe…`).
- **Knowledge Base:** o sub-workflow `ZaCLNwNbQ84y4eAW` (tool `consultar_contexto_bna`) lê a tabela `bia_knowledge_base`; essa é a KB de **produção**. A pasta `bna_agent_context/` é a fonte versionada e não é lida em produção. O `xysFckiB0Q5CMpD8` não teve execuções de 28/10 a 11/11.
- **Escopo do export:** cobre a família da Bia (com handoff, gerenciador e formulário). Notificação WhatsApp, Envio de Tarefas, Analista de Métricas e Gerente Autônomo (arquivado) NÃO foram re-exportados: seguem descritos em "Histórico" (2026-07-08), sem reverificação.
- **Nós:** é o tamanho do array `nodes` do JSON (inclui notas adesivas). Na V4: 72 nós + 3 notas.
- **Bia V4:** nasce INATIVA e sem ID, na importação (UI → Import from File). `node n8n/bia_v4/build.mjs` gera o JSON; a pasta `dist/` é ignorada pelo git, então o JSON gerado e o `bia_v4.validated.json` (export tirado do n8n depois de importar) são locais.

### Data tables (projeto n8n `3trKfKFaOe4P2pDh`)

| Data table | ID | Quem usa | Colunas |
|---|---|---|---|
| `bia_incidentes` | `tcNRtRCpIahOO8Re` | escrita pelo "BIA — Incidentes" | `execucao_id`, `workflow`, `etapa`, `severidade`, `conversation_id`, `detalhe`, `criado_em` |
| `bia_execucoes` | `v9IfNfgSuPY9Ps17` | telemetria da V4 (nó `18 Telemetria`) | `execucao_id`, `conversation_id`, `acao`, `handoff`, `modelo`, `guarda_motivos`, `latencia_ms`, `criado_em` |
| `bia_knowledge_base` | `tFOsRhxI3RneMccG` | lida pelo sub-workflow `ZaCLNwNbQ84y4eAW` (KB de produção) | conteúdo de atendimento da Bia; revisão pendente (runbook, seção 10) |

## Avisos de segurança

- **Pendências de segurança do n8n:** checklist privado do dono (fora deste repositório, que é público). Plano geral de guardrails: [`docs/n8n_guardrails_plan.md`](../../docs/n8n_guardrails_plan.md).
- **Antes de publicar qualquer workflow:** `python scripts/n8n_workflow_lint.py <export>` sem ERROR (aceita arquivo ou pasta). Passo a passo: [`docs/runbooks/bia_v4_virada.md`](../../docs/runbooks/bia_v4_virada.md).
- Os exports de `live_exports/20261111_bf/` **não trazem o bloco `credentials` dos
  nós** (o MCP do n8n não o devolve; nenhum nó tem credencial). Ao restaurar um
  export, religue as credenciais pelo NOME em cada nó (nomes e IDs: runbook,
  Apêndice) — **valores existem apenas no n8n**. A V4 construída
  (`n8n/bia_v4/dist/bia_v4.workflow.json`) traz `{id, name}` das 4 credenciais que
  usa. Nunca commitar valores de credencial, `.env` ou dados de clientes nesta pasta.
- Herdados de 2026-07-08 (workflows que não estão no export de 2026-11-11; não reverificados):
  - **[MÉDIO] Gerente Autônomo de Tarefas IA: ARQUIVADO em 2026-07-08** (safelock do
    subpacote D, aprovado). Continha tool onde o LLM monta método+URL livres
    contra a API autenticada do CRM (inclusive DELETE). **NUNCA desarquivar/
    ativar como está** — se voltar, reescrever com tools allowlist GET-only
    (ver subpacote D do plano de guardrails).
  - **[MÉDIO] Notificação WhatsApp responde sucesso mesmo quando o envio falha**
    (`onError: continueRegularOutput` + resposta fixa). Ver subpacote B.
  - **[MÉDIO] Envio de Tarefas**: e-mail da Júlia é placeholder e os campos
    `sendTo`/`subject` do Gmail estão sem o prefixo `=` de expressão. Ver
    subpacote C.

## Histórico

### Export de 2026-07-08 — `live_exports/20260708_1443/`

N8N-BIA-GUARDRAILS-02, 6/6 workflows, sanitizado, com README de rollback
(`live_exports/20260708_1443/README.md`). Foi a baseline de rollback para qualquer
edição de guardrails até 2026-11-11.

#### Inventário live (2026-07-08)

| Workflow | Ativo | Trigger | Export (2026-07-08) |
|---|---|---|---|
| WF-01 Agente Bia | sim | webhook `agent-bia` POST — **sem auth** | `live_exports/20260708_1443/WF-01_Agente_Bia.json` |
| Agente Gerenciador de Leads — BnA | sim | webhook `gerenciador-leads` POST — **sem auth** | `live_exports/20260708_1443/Agente_Gerenciador_de_Leads_BnA.json` |
| Notificação WhatsApp | sim | webhook `notificacao` POST — **sem auth** | `live_exports/20260708_1443/Notificacao_WhatsApp.json` |
| Envio de Tarefas por Responsável | sim | cron `0 8 * * *` | `live_exports/20260708_1443/Envio_de_Tarefas_por_Responsavel.json` |
| Analista de Métricas | sim | cron `0 7 * * *` | `live_exports/20260708_1443/Analista_de_Metricas.json` |
| Gerente Autônomo de Tarefas IA | **ARQUIVADO** (2026-07-08, safelock aprovado; nunca publicado) | schedule (minutos) | `live_exports/20260708_1443/Gerente_Autonomo_de_Tarefas_IA.json` |

### Outros snapshots em `live_exports/`

- `20260825_fase2/` (3 workflows: `formulario_site`, `gerenciador_leads`, `wf01_agente_bia`): substituído por `20260826_wa/`.
- `20260826_wa/` (4 workflows: os três acima e `bia_consultar_knowledge_base`): reconciliação de 2026-08-26, depois das mudanças manuais M1–M5, D1, D3 e D7. Ver [`docs/audit/N8N_RECONCILIACAO_20260826.md`](../../docs/audit/N8N_RECONCILIACAO_20260826.md).

## Documentação relacionada

- Runbook da virada da Bia V4: `docs/runbooks/bia_v4_virada.md`
- Arquitetura da Bia V4: `docs/bia_v4_arquitetura_resiliente.md`; evidências do incidente: `docs/wps/BIA_RESILIENCIA_01_EVIDENCIAS.md`
- Código-fonte da V4 (módulos, prompts, build, simulação): `n8n/bia_v4/`; linter de exports: `scripts/n8n_workflow_lint.py`
- Plano de guardrails: `docs/n8n_guardrails_plan.md`
- Preparação de implementação (diffs por nó + safelock): `docs/n8n_guardrails_02_implementation_prep.md`
- Arquitetura dos workflows: `docs/arquitetura_workflows_n8n.md`
- Contexto versionado da BIA: `bna_agent_context/`
- Vault (untracked): `TECNOLOGIA_E_SISTEMAS/04_MODULOS_DO_SISTEMA/N8N/`
