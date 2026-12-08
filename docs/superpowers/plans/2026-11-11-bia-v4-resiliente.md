# BIA V4 Resiliente — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Waves per `.claude/rules/08-parallel-subagent-driven-development.md`: implementers do NOT commit.

**Goal:** Substituir o atendimento da Bia no n8n por um fluxo em que nenhum erro vira texto fixo para o cliente, o handoff para humano é decidido por código e a Black Friday entra como bloco de dados datado.

**Architecture:** Um workflow n8n ("BIA V4 — Atendimento") com lógica determinística em Code nodes gerados a partir de módulos JS testados no repo, dois usos de LLM (extração estruturada e redação) com modelo reserva, efeitos (handoff) antes da redação e gravações no CRM depois da resposta. Falhas viram incidente + alerta ("BIA — Incidentes"), nunca texto fixo.

**Tech Stack:** n8n 2.x (Agent 3.1, Webhook 2.1, Respond 1.5, Code 2, If 2.3, HTTP 4.4, Basic LLM Chain 1.9, Structured Output Parser 1.3, Execute Workflow 1.3, Error Trigger 1, Gemini Chat 1), Workflow SDK via MCP, Node 24 (`node:test`), Python 3.12 stdlib.

**Spec:** `docs/bia_v4_arquitetura_resiliente.md` (+ evidências `docs/wps/BIA_RESILIENCIA_01_EVIDENCIAS.md`).

## Global Constraints

- Worktree: `C:\Users\João\Projects\CRM-brasileiros-no-atacama\.claude\worktrees\bia-workflow-fallback-2ca27f`. Nada fora dele (exceto a Task 6, em worktree isolado).
- Produção é intocável sem aprovação do dono: NUNCA `publish_workflow`, `unpublish_workflow`, `update_workflow` ou `execute_workflow` em `VMQw5dMYAO5CPPn4`, `3zpcwIGdOMbW32uG`, `8FDeO5HIaUauVoZB`, `ZaCLNwNbQ84y4eAW`. Workflows novos nascem INATIVOS.
- O Conversas de produção é só leitura. Não chamar nenhum endpoint dele.
- Code node do n8n: JS sem `require`, sem `$env`; cada nó é um script que lê `$input`/`$('Nó')` e retorna `[{json}]`. Os módulos em `n8n/bia_v4/code/` são CommonJS puros; tudo depois da linha `// --- exports ---` é removido pelo build.
- Webhook de produção: POST `agent-bia`, `responseMode: responseNode`. A V4 nasce em `agent-bia-v4` (teste); só a virada (Task 9) troca para `agent-bia`.
- Payload de entrada (Conversas `ff8ec4f`): `{conversation_id, lead_id, whatsapp, nome, mensagem, historico[{direction, content, type}] (≤30), na_fila_humana}`.
- Saída: `200 {resposta, acao: "respondido", handoff, trace}` ou `200 {ignorar: true, acao: "sem_resposta"|"escalado_humano", trace}`. Nunca 500, nunca `resposta` vazia.
- Credenciais (por nome/ID): `googlePalmApi` "Google Gemini(PaLM) Api account" `bfExCtzPat75eohQ`; `httpHeaderAuth` "CRM Brasileiros API" `QulESeRfj4JdhZUI`; `httpHeaderAuth` "BNA n8n Internal Webhook Auth" `MBfZqF9htmi18keV`; `httpHeaderAuth` "Header Auth account" `UAICtc5lz3DuKZEw` (sombra V2); `gmailOAuth2` "Gmail account" `SzxEuybhMFsQE2k1`.
- CRM: `GET http://crm:8000/api/leads/by-whatsapp/{whatsapp}` (200 lead / 404 novo); `POST http://crm:8000/api/leads`; `PUT http://crm:8000/api/leads/{id}`; `PUT http://crm:8000/api/leads/{id}/anotacoes?texto=…` (query obrigatória); `GET http://crm:8000/api/tags`; `GET|PUT http://crm:8000/api/tags/lead/{id}` (`{"tag_ids":[…]}` SUBSTITUI).
- Handoff: `POST http://n8n:5678/webhook/handoff-julia-interno` `{crm_lead_id, conversation_id}` (cred `MBfZqF9htmi18keV`), resposta `{"sucesso": true}`; não é idempotente (reatribui à Julia, user 5) → só chamar com `na_fila_humana == false`.
- KB: sub-workflow `ZaCLNwNbQ84y4eAW` via `toolWorkflow` 2.2 (mesmos `workflowInputs` do nó `consultar_contexto_bna` do `VMQw…`).
- Modelos: redator `models/gemini-3.5-flash` (reserva `models/gemini-3.5-flash-lite`), temperatura 0.4, `maxOutputTokens` 1024; extrator `models/gemini-3.5-flash-lite` (reserva `models/gemini-3.5-flash`), temperatura 0.
- Black Friday: compra 2026-11-01 a 2026-11-30 (America/Sao_Paulo), viagem até 2027-08-31; pacotes Atacama Suave (6 tours, 3–4 dias), Atacama Altiplânico (7 tours, 4–5 dias), Atacama Total (10 tours, 6–7 dias); valores/condições só com a equipe.
- Idioma PT-BR em comentários, mensagens e prompts; cabeçalhos citam `BIA-RESILIENCIA-01`. Testes Python standalone (`python tests/test_x.py`), sem pytest.

## Review Focus

- Número vindo como texto ou número (`"2"` e `2`) em qualquer campo numérico → ambos aceitos (regressão RC2) — teste na Task 1A.
- Cliente já na fila humana que completa a triagem de novo → NÃO chama handoff de novo — teste na Task 1A (`decidirAcao`) e cenário F14 na Task 5.
- Redação que promete fila sem handoff confirmado → bloqueada pela guarda e reescrita — teste na Task 1B e cenário F10 na Task 5.
- Data de hoje fora de novembro → bloco Black Friday some do prompt — teste na Task 1B.
- Exceção num Code node antes do Respond → ainda responde `ignorar` (try/catch em todo `main`) — teste de build na Task 4 + cenário F1 na Task 5.

---

### Task 0: Linter de workflows (já em execução)

**Files:** Create `scripts/n8n_workflow_lint.py`, `tests/test_n8n_workflow_lint.py`. **Depends-on:** none.
Regras N8N001–N8N009 (ver brief do agente). Usado pela Task 4 para checar o JSON gerado (zero ERROR).

### Task 1A: Entrada, triagem e decisão (JS puro)

**Files:**
- Create: `n8n/bia_v4/code/entrada.js`, `n8n/bia_v4/code/triagem.js`, `n8n/bia_v4/code/decisao.js`
- Test: `n8n/bia_v4/tests/entrada.test.mjs`, `n8n/bia_v4/tests/triagem.test.mjs`, `n8n/bia_v4/tests/decisao.test.mjs`
- Create: `tests/test_bia_v4_codigo.py` (roda `node --test n8n/bia_v4/tests/` via subprocess; falha se exit ≠ 0; pula com aviso se `node` ausente)

**Depends-on:** none

**Interfaces (Produces):**
- `normalizarEntrada(body) -> {valido, motivo, responder, motivo_silencio, conversa:{conversation_id, lead_id, whatsapp, nome, mensagem, historico:[{papel:'cliente'|'atendimento', texto}], na_fila_humana}}` — histórico: últimos 20.
- `detectarPedidoHumano(mensagem) -> {explicito, evidencia}` — portar as 6 regras e a negação do nó "Detectar pedido humano direto" do `VMQw…` (funcionou 14/14).
- `normalizarCampos(bruto, hojeISO) -> {campos, descartados}`; `mesclarCampos(base, novos) -> campos`; `camposFaltantes(campos) -> string[]` na ordem `nome, destinos, periodo_viagem, total_dias, num_viajantes, num_criancas, idades_criancas, email`; `PERGUNTAS_GUIA: Record<campo,string>`. Regras = nó "Validar triagem antes do handoff" do `3zpc…` (destinos ⊂ {Atacama, Santiago, Uyuni}; datas válidas ≥ hoje e partida ≥ chegada dispensam período/dias; período ≥ mês atual; adultos ≥ 1; crianças ≥ 0; idades = quantidade de crianças; e-mail válido).
- `decidirAcao({campos, faltantes, naFilaHumana, pedidoHumano}) -> {acao:'handoff'|'coletar'|'pos_fila', motivo:'na_fila'|'pedido_explicito'|'triagem_completa'|'triagem_incompleta', proximo_campo}`; `camposAlterados(antes, depois)`; `corpoAtualizacaoLead(campos)` (destinos `"Atacama, Uyuni"`, idades `"5,8"`); `tagsDesejadas({destinos, handoff}) -> string[]` (Atacama/Uyuni/Santiago, `WhatsApp`, + `Atendimento Humano` e `Lead quente` no handoff, senão `IA Atendimento`); `resumoNota({campos, motivo, conversation_id}) -> string`.

- [ ] **Step 1: testes que falham** — no mínimo: `normalizarEntrada` (só emoji `"👍🏼"` → `responder:false, motivo_silencio:'so_emoji'`; sem `conversation_id` → `valido:false`; 30 itens → 20); `detectarPedidoHumano` (`"quero falar com um atendente"` → true; `"não quero falar com atendente"` → false; `"Julia"` sozinho → true); `normalizarCampos` (`{num_viajantes:"2"}` e `{num_viajantes:2}` → `2`; `"março de 2027"` → `"2027-03"`; `"Salar de Uyuni"` → `["Uyuni"]`; data passada → em `descartados`; `"x@y"` → descartado); `camposFaltantes` (completo com datas → `[]`; completo com período+dias → `[]`; 2 crianças e 1 idade → `["idades_criancas"]`); `decidirAcao` (na fila + completo → `pos_fila`; pedido explícito fora da fila → `handoff/pedido_explicito`; completo → `handoff/triagem_completa`; faltando e-mail → `coletar`, `proximo_campo:'email'`).
- [ ] **Step 2:** `node --test n8n/bia_v4/tests/` → FAIL (módulos inexistentes).
- [ ] **Step 3:** implementar os três módulos (CommonJS, `// --- exports ---` antes do `module.exports`).
- [ ] **Step 4:** `node --test n8n/bia_v4/tests/` → PASS; `python tests/test_bia_v4_codigo.py` → PASS.

### Task 1B: Estado, Black Friday, situação e guarda (JS puro)

**Files:**
- Create: `n8n/bia_v4/code/estado.js`, `n8n/bia_v4/code/black_friday.js`, `n8n/bia_v4/code/situacao.js`, `n8n/bia_v4/code/guarda.js`
- Test: `n8n/bia_v4/tests/estado.test.mjs`, `n8n/bia_v4/tests/black_friday.test.mjs`, `n8n/bia_v4/tests/situacao.test.mjs`, `n8n/bia_v4/tests/guarda.test.mjs`

**Depends-on:** none (não importa módulos da 1A; recebe `decisao` como objeto)

**Interfaces (Produces):**
- `camposDoLead(lead|null) -> campos` (destinos `"Atacama, Uyuni"` → array; idades `"5,8"` → `[5,8]`).
- `montarEstado({respostaCrm:{statusCode, body, error}, historico, agoraISO}) -> {status_consulta:'existente'|'novo'|'indisponivel', lead_id, campos_crm, apresentacao_necessaria}` — `apresentacao_necessaria` = nenhuma mensagem de atendimento no histórico contém "bia" e "assistente virtual" (independe do status do CRM).
- `CAMPANHA_BF_2026` (dados compactos dos 3 pacotes, inclusões comuns, upgrades sob consulta, vigência) e `blocoBlackFriday({agoraISO, mensagem, historicoTexto}) -> {ativo, relevante, texto}` — `texto` ≤ 2500 caracteres, só quando ativo E relevante (black/promo/desconto/pacote/oferta/Suave/Altiplânico/Total na mensagem ou nas últimas 6 do histórico). Fonte dos dados: nó "Contexto temporário Black Friday" do `VMQw5dMYAO5CPPn4` (ler via MCP `get_workflow_details`).
- `montarSituacao({conversa, estado, decisao, handoff:{executado, ok}, blackFriday, agoraISO}) -> string` — bloco "SITUAÇÃO ATUAL" em PT-BR para o prompt do redator.
- `avaliarSaida(texto, {handoff_ok, apresentacao_necessaria}) -> {segura, motivos, texto_normalizado}` — motivos: `vazia`, `termo_interno` (tool, prompt, workflow, n8n, CRM, banco de dados, JSON), `expoe_falha` (instabilidade, erro, falha técnica, sistema), `limite_iteracoes`, `valor_monetario` (R$/US$/CLP/USD/reais/pesos/% com número), `promete_fila_sem_handoff`, `sem_apresentacao`; normaliza `|||` (sem balão vazio, máx. 4).

- [ ] **Step 1: testes que falham** — no mínimo: `montarEstado` (404 → `novo`; erro de rede → `indisponivel`; histórico com "Oi! Eu sou a Bia, assistente virtual…" → `apresentacao_necessaria:false`); `blocoBlackFriday` (`2026-11-15` + "Quero conhecer os pacotes da Black Friday" → texto contém "Atacama Suave" e não contém "R$"; `2026-12-01` → `ativo:false, texto:null`; `2026-11-15` + "qual a altitude?" → `texto:null`); `montarSituacao` (handoff ok → contém "FOI colocada na fila"; handoff falhou → contém "NÃO diga que colocou na fila"; coletar e-mail → contém "e-mail"); `avaliarSaida` ("já coloquei seu atendimento na fila" com `handoff_ok:false` → `promete_fila_sem_handoff`, com `true` → segura; "Tive uma instabilidade" → `expoe_falha`; "custa R$ 3.500" → `valor_monetario`; "Agent stopped due to max iterations." → `limite_iteracoes`; "" → `vazia`).
- [ ] **Step 2:** `node --test n8n/bia_v4/tests/` → FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** `node --test n8n/bia_v4/tests/` → PASS.

### Task 2: Prompts

**Files:**
- Create: `n8n/bia_v4/prompts/redator_sistema.md`, `n8n/bia_v4/prompts/extrator.md`, `n8n/bia_v4/prompts/redator_reserva.md`, `n8n/bia_v4/prompts/reescrita.md`
- Test: `tests/test_bia_v4_prompts.py`

**Depends-on:** none

**Interfaces (Produces):** marcadores substituídos no build por expressões n8n: `{{SITUACAO}}`, `{{HISTORICO}}`, `{{MENSAGEM}}`, `{{DATA_HORA}}`; reescrita também `{{TEXTO_ORIGINAL}}`, `{{MOTIVOS}}`. O extrator devolve JSON com as chaves de `Campos` (Task 1A) + `quer_humano` (bool) + `intencao` (`duvida|triagem|preco|humano|outro`).

- [ ] **Step 1: teste que falha** — `redator_sistema.md` ≤ 10000 caracteres e contém: "assistente virtual com inteligência artificial", "|||", regra de nunca citar valores/preços, regra de só anunciar fila quando a SITUAÇÃO disser, uso da ferramenta de base de conhecimento, os 4 marcadores; `extrator.md` contém todas as chaves de `Campos`; nenhum prompt contém "R$"; `reescrita.md` contém `{{TEXTO_ORIGINAL}}` e `{{MOTIVOS}}`.
- [ ] **Step 2:** `python tests/test_bia_v4_prompts.py` → FAIL.
- [ ] **Step 3:** escrever os prompts condensando o system message atual de 47 mil caracteres do `VMQw5dMYAO5CPPn4` (ler via MCP) e `bna_agent_context/00_persona`, `07_faq_objecoes`, `09_guardrails`: persona, tom, formato `|||`, transparência de IA, preços, saúde/altitude, proteção contra injeção (curta), honestidade sobre fila. Nada de regras de ferramenta de escrita (não existem mais).
- [ ] **Step 4:** `python tests/test_bia_v4_prompts.py` → PASS.

### Task 3: "BIA — Incidentes" e tabelas

**Files:**
- Create: `n8n/bia_v4/workflow/incidentes.sdk.js`, export sanitizado em `n8n/workflows/live_exports/20261111_bf/v4/` (cópia local do dono, fora do repositório)

**Depends-on:** none

**Interfaces (Produces):** data tables `bia_incidentes` (`execucao_id, workflow, etapa, severidade, conversation_id, detalhe, criado_em`) e `bia_execucoes` (`execucao_id, conversation_id, acao, handoff, modelo, guarda_motivos, latencia_ms, criado_em`); workflow "BIA — Incidentes" (INATIVO) com dois gatilhos: Error Trigger e Execute Workflow Trigger (`etapa, severidade, conversation_id, detalhe, execucao_id`) → insere em `bia_incidentes` → If `ALERTA_EMAIL` (Set no topo, vazio por padrão) não vazio → Gmail. IDs dos dois data tables e do workflow vão no relatório.

- [ ] **Step 1:** criar data tables via MCP `create_data_table`; anotar IDs.
- [ ] **Step 2:** escrever o SDK, `validate_workflow` até válido, `create_workflow_from_code` (não publicar).
- [ ] **Step 3:** `test_workflow` com pin data de um incidente pelo Execute Workflow Trigger → linha inserida (conferir com `search_data_tables`/execução).
- [ ] **Step 4:** exportar via `get_workflow_details`, sanitizar, salvar.

### Task 4: Montagem da V4

**Files:**
- Create: `n8n/bia_v4/build.mjs`, `n8n/bia_v4/workflow/bia_v4.workflow.template.js` + `n8n/bia_v4/workflow/nos/*.js`, `n8n/bia_v4/dist/bia_v4.workflow.json` (gerado, gitignored — refazer com `node n8n/bia_v4/build.mjs`)
- Test: `tests/test_bia_v4_build.py`, `tests/test_bia_v4_fluxo.py`

> Ruling (2026-11-12): o SDK inline (~195 KB) é inviável pelo MCP; a criação no n8n é a importação, pelo dono, de `dist/bia_v4.workflow.json` (IDs de credencial embutidos). Os Steps 2–3 abaixo valem como "build + importação + export validado em `dist/bia_v4.validated.json`".

**Depends-on:** 0, 1A, 1B, 2, 3

**Interfaces (Consumes):** módulos 1A/1B, prompts 2, IDs da Task 3. **Produces:** workflow "BIA V4 — Atendimento" (INATIVO, path `agent-bia-v4`) com os nós da seção 2 do spec; `settings.errorWorkflow` = id do "BIA — Incidentes"; todo ramo de erro chama "BIA — Incidentes" (Execute Workflow, sem esperar).

- [ ] **Step 1: teste que falha** — `tests/test_bia_v4_build.py`: roda `node n8n/bia_v4/build.mjs`; o arquivo gerado contém os nomes de nó do spec; cada Code node gerado tem o `main` envolto em try/catch que devolve item seguro; nenhum `{{SITUACAO}}`-style marcador sobra; `python scripts/n8n_workflow_lint.py` sobre o JSON validado (salvo em `n8n/bia_v4/dist/bia_v4.validated.json`) → zero ERROR.
- [ ] **Step 2:** implementar build + template; `validate_workflow` até válido; salvar o JSON retornado.
- [ ] **Step 3:** `create_workflow_from_code` (não publicar); conferir via `get_workflow_details` que as credenciais apontam para os IDs das Global Constraints (se `newCredential` não ligar, registrar no relatório o que o dono precisa selecionar na UI).
- [ ] **Step 4:** `python tests/test_bia_v4_build.py` → PASS.

### Task 5: Teste obrigatório — replay de TODAS as mensagens reais + casos extras (local)

Pedido do dono (2026-11-11): replicar todas as mensagens já recebidas e complementar com mais possibilidades, só em ambiente local (nada de produção), com o LLM substituído por um agente Claude do plano Max de capacidade equivalente ao `gemini-3.5-flash-lite` (Haiku).

**Entradas:**
- Corpus real anonimizado (NUNCA versionar): `n8n/bia_v4/simulacao/corpus_local/corpus_real.json` — `{versao, conversas: {"<conv>": [{d:'c'|'b', t}]}, casos: [{id, wf:'sd9g'|'RIiX'|'VMQw', em, conv, h:[ini,fim], msg, fila, lead:{s, …campos}|null, prod:{cat, txt}}]}`; 1466 casos, 262 conversas, 4069 mensagens; histórico do caso = `conversas[conv].slice(h[0], h[1])` (já inclui a mensagem atual, como o Conversas manda). `prod.cat` ∈ `llm|pronta_sem_confirmacao|pronta_erro|ignorada`.
- Casos sintéticos (versionados, sem PII): `n8n/bia_v4/simulacao/casos_sinteticos.json`, mesmo formato + `categoria`, `perfil_falha` opcional e `esperado`.

**Task 5a (sintéticos, Depends-on: none):** ~250 casos em 13 categorias (Black Friday, triagem com formatos variados, pedido humano + armadilhas de falso positivo, já na fila, silêncio, injeção/segurança, saúde/altitude, fora de escopo, idiomas, ruído, rajada, lead que retorna, falhas F1–F17) com `esperado` determinístico e `criterio_qualidade` para o juiz.

**Task 5b (harness, Depends-on: 1A, 1B, 2):** `n8n/bia_v4/simulacao/replay.mjs` (CLI) + `n8n/bia_v4/simulacao/kb_local.mjs` (busca por palavras-chave em `bna_agent_context/`, top-3 trechos, simula a tool de KB) + `n8n/bia_v4/tests/replay.test.mjs`. Subcomandos sobre lotes em `corpus_local/lotes/<fonte>-<n>/`: `preparar` (prompts do extrator; casos sem LLM resolvidos direto), `decidir` (código real 1A/1B + handoff simulado + prompts do redator, ou do redator reserva / escalada conforme o perfil de falha), `guardar` (guarda; prompts de reescrita), `finalizar` (segunda guarda; escalada se ainda inseguro; `resultado.jsonl`) e `relatorio` (agrega tudo). Perfil de falha: do caso sintético ou determinístico por hash do id nos reais (70% nominal; 6% CRM fora; 6% handoff falha; 6% extrator falha; 6% redator falha; 3% todos os LLM falham; 3% KB falha). Prompt de sistema impresso UMA vez por lote; por caso só as variáveis. Invariante verificado em TODO caso: (`resposta` string não vazia E guarda segura) OU (`ignorar:true` com `acao` ∈ {`sem_resposta`,`escalado_humano`}); nenhum dos textos prontos da produção; na fila ⇒ handoff não chamado.

**Task 5c (passes de LLM, Depends-on: 5a, 5b):** agentes Haiku em paralelo, um lote de 40 casos por agente, fazendo o papel do Gemini em cada etapa (extrator → redator → reescrita), sem ver `prod` nem `esperado`.

**Task 5d (juiz + relatório, Depends-on: 5c):** agentes Sonnet avaliam amostra estratificada (~150 reais + todos os sintéticos com `criterio_qualidade`); `relatorio` gera `docs/wps/BIA_RESILIENCIA_01_SIMULACAO.md`: produção × V4 (texto pronto, handoff, escaladas), matriz F1–F17, motivos da guarda, notas do juiz, exemplos anonimizados.

**Task 5e (n8n, Depends-on: 4):** `prepare_test_pin_data` + `test_workflow` na V4 inativa para os cenários que pin data reproduz (CRM 404/500, handoff 500, KB falha, emoji, payload inválido, já na fila); sonda real dos nomes de modelo Gemini num workflow de teste inativo.

### Task 6: Conversas sem frase de instabilidade (F13, opcional)

**Files:** `conversas/app/routers/webhook.py` (`_forward_to_agent`, `AGENT_FALLBACK_REPLY`) e o teste existente que cobre o fallback (localizar com graphify). **Depends-on:** none. **Worktree isolado** com branch criada de `origin/feat/bia-v2-2026-08-29` (`ff8ec4f`).

- [ ] **Step 1:** teste que falha: falha real do agente (timeout, 500, `resposta` vazia) → nenhuma mensagem enviada à Meta, conversa vai para a fila (`aplicar_estado_humano(..., keep_queue_position=True)`), log ERROR; `204` e `{"ignorar": true}` continuam silenciosos sem fila.
- [ ] **Step 2:** implementar; rodar os testes do Conversas afetados (marcador `CONVERSAS_DIR`, ambiente Conversas separado; ver memória de gaps do ambiente local).
- [ ] **Step 3:** commit na branch isolada (único caso em que o implementador commita).

### Task 7: Harness (só após consentimento do dono)

**Files:** `.claude/rules/09-n8n-bia.md` (paths: `n8n/**`, `bna_agent_context/**`, `docs/bia_*`), `.claude/skills/n8n-bia-mudanca-segura/SKILL.md`, 1 linha em `CLAUDE.md`. **Depends-on:** 0, 4.
Conteúdo: invariantes do spec, receita export → lint → validate → rascunho → simulação → publicação aprovada → monitoramento → reversão.

### Task 8: Documentação e runbook

**Files:** `docs/bia_v4_arquitetura_resiliente.md` (versão final), `docs/runbooks/bia_v4_virada.md`, `docs/wps/REGISTRO_WP_BIA_RESILIENCIA_01.md`, `n8n/workflows/README.md` (inventário). **Depends-on:** 4, 5.

### Task 9: Virada (somente com aprovação explícita do dono)

**Depends-on:** 5, 8. Publicar "BIA — Incidentes"; trocar o path da V4 para `agent-bia`; `unpublish_workflow` no `VMQw…` e `publish_workflow` na V4; acompanhar as primeiras execuções em `bia_execucoes`; reversão = despublicar a V4 e republicar o `VMQw…`.

## Waves

- Wave 1: 0 (em execução), 1A, 1B, 2, 3, 6
- Wave 2: 4
- Wave 3: 5, 8, preparação da 7
- Portão do dono: 7 (consentimento) e 9 (virada)
