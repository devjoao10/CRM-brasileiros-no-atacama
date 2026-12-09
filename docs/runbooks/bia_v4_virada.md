# Runbook — Virada da Bia V4 (BIA-RESILIENCIA-01)

> **Pacote:** BIA-RESILIENCIA-01. **Escopo:** trocar o workflow que responde `POST /webhook/agent-bia` (hoje `VMQw5dMYAO5CPPn4`) pela **BIA V4 — Atendimento**, com reversão em menos de 1 minuto.
>
> **Quem executa:** o dono. **[DONO]** = ação na UI do n8n ou na VPS; **[LOCAL]** = comando no repositório (Git Bash, na raiz do worktree). O Claude só publica ou despublica workflows pelo MCP do n8n com ordem explícita do dono na sessão.
>
> **Leia junto:** [arquitetura](../bia_v4_arquitetura_resiliente.md) · [evidências do incidente](../wps/BIA_RESILIENCIA_01_EVIDENCIAS.md) · relatório da simulação `docs/wps/BIA_RESILIENCIA_01_SIMULACAO.md` (gerado pelo replay) · [inventário dos workflows](../../n8n/workflows/README.md)
>
> **Estado ao escrever (2026-11-12):** nada foi importado nem publicado no n8n; o "BIA — Incidentes" existe, inativo; o patch do Conversas existe só em branch local, sem push.
>
> **Exports da baseline:** `n8n/workflows/live_exports/20261111_bf/` (os 16 workflows, o `MANIFEST.json` e o `v4/`) é uma pasta LOCAL do dono: fica fora do repositório, que é público, e não vem num clone. Os caminhos abaixo são os dessa cópia local.

| Fase | O que acontece | Risco para o cliente | Como desfazer |
|---|---|---|---|
| 0 | Preparar e publicar o "BIA — Incidentes" | nenhum (ninguém o chama ainda) | Unpublish |
| 1 | Importar a V4 (inativa) e conferir | nenhum | arquivar a V4 |
| 2 | Testar a V4 inativa pela URL de teste, com os efeitos externos fixados (pin) | nenhum | n/a |
| Patch (antes da 3) | Patch do Conversas (F13, seção 9): vai no deploy do Conversas do EXP27-01, sem deploy próprio; recomendado no ar pelo menos 24 h antes da Fase 3, para que uma regressão dele não se confunda com uma da V4 | baixo (muda só o caminho de falha) | seção 9, passo 6 |
| 3 | Virada: `agent-bia-v4` passa a `agent-bia` | baixo (janela de segundos) | seção 8 |
| 4 | Monitorar 2 h, 24 h e 72 h | n/a | seção 8 |

A numeração das fases é deste runbook; não coincide com a tabela de implantação da arquitetura.

---

## 1. Contexto e o que muda

Entre 03 e 11/11 a Bia mandou texto fixo de erro a cerca de 21% dos clientes (194 de 908 execuções: "Ainda não tenho confirmação do encaminhamento…" e "Não consegui concluir sua solicitação agora…") e o handoff para a Julia ficou morto (0 chamadas desde 03/11). Causas e números: [evidências](../wps/BIA_RESILIENCIA_01_EVIDENCIAS.md). A V4 muda o desenho: o LLM só propõe (extração) e redige; o **código decide** triagem, fila, handoff e gravações; **nenhum texto fixo de erro chega ao cliente**. Se nenhum modelo redigir uma resposta segura, o cliente não recebe mensagem, a conversa vai para um humano e a equipe é alertada. A virada troca o workflow que atende `/webhook/agent-bia`; o Conversas não muda (exceto o patch F13 da seção 9, que vai no deploy do Conversas do EXP27-01).

**Contrato Conversas ⇄ n8n.** Entrada (inalterada): `{conversation_id, lead_id, whatsapp, nome, mensagem, historico[], na_fila_humana}`. Saída da V4 e o que o Conversas faz com cada uma:

| Resposta da V4 | O Conversas |
|---|---|
| `200 {"resposta":"a\|\|\|b","acao":"respondido","handoff":true,"trace":"<id da execução>"}` (`handoff` é `true` ou `false`) | divide `resposta` por `\|\|\|` e envia cada parte como um balão |
| `200 {"ignorar":true,"acao":"sem_resposta","trace":"<id>"}` ou `200 {"ignorar":true,"acao":"escalado_humano","trace":"<id>"}` (204/205 também valem) | silêncio: não envia nada, não põe na fila, não loga erro |
| qualquer outra coisa: HTTP diferente de 200, timeout (mais de 240 s), corpo que não é JSON, `resposta` vazia, erro de rede | caminho degradado. HOJE: envia "Tive uma instabilidade…" e põe a conversa na fila humana. A partir do deploy do Conversas do EXP27-01 (que já traz o F13, seção 9) esse texto deixa de ser enviado: não envia nada, põe na fila e grava 1 linha ERROR. A consulta SQL do G2 fica cega a partir desse deploy; o sinal de falha passa a ser o G1 |

A V4 nunca deve cair na terceira linha: todo caminho dela termina em exatamente um nó de resposta (`R0`, `R2` ou `14`).

**Por que a virada é feita no n8n.** O Conversas chama `f"{N8N_BASE_URL}/webhook/agent-bia"`, caminho FIXO no código (`conversas/app/routers/webhook.py`, `agent_url`: linha 1263 no commit de produção `ff8ec4f`; 1110 no worktree V2 local), com `AGENT_TIMEOUT = httpx.Timeout(240.0, connect=10.0)` (linha 50 em `ff8ec4f`; 49 no local) e `N8N_BASE_URL=http://n8n:5678` no `docker-compose.yml`. Não há variável de ambiente que mude o path: a troca é feita no n8n.

**Janela da troca.** O n8n não ativa dois workflows com o mesmo método e path. A ordem é despublicar o `VMQw5dMYAO5CPPn4` e publicar a V4 em seguida; entre as duas ações `/webhook/agent-bia` responde 404 por alguns segundos (o Conversas trata como falha). Com o debounce de 15 s do Conversas (`AGENT_DEBOUNCE_SECONDS`), isso afeta 0 ou 1 mensagem.

---

## 2. Portões antes de começar

Marque tudo antes da Fase 3. Os itens 2 e 3 podem ser repetidos a qualquer momento.

- [ ] **1. Simulação aprovada.** Existe `docs/wps/BIA_RESILIENCIA_01_SIMULACAO.md` (gerado por `node n8n/bia_v4/simulacao/replay.mjs relatorio`); a seção "Violações de invariantes" diz *Nenhuma violação (I0–I5) em todos os casos finalizados*; a coluna "Violações / observação" da matriz F1–F17 é 0 nas linhas simuladas (as marcadas "não simulado", como a F13, são esperadas) e as "Expectativas não atendidas" dos sintéticos estão explicadas; você leu "Produção × V4", "Motivos da guarda" e "Notas do juiz". Os prompts e módulos simulados são os que serão importados: nada em `n8n/bia_v4/code/`, `prompts/` ou `workflow/` mudou depois do replay (se mudou, simule de novo; o `replay.mjs` recusa continuar um lote cujas fontes mudaram). Limite conhecido: a KB do replay é uma busca de palavras-chave sobre a pasta `bna_agent_context/` (`n8n/bia_v4/simulacao/kb_local.mjs`), só um substituto; a KB de **produção** é a tabela `bia_knowledge_base`, lida pelo sub-workflow `ZaCLNwNbQ84y4eAW`, cujo conteúdo a simulação não viu (seção 10, item 2).
- [ ] **2. Suítes locais verdes** (cada arquivo Python é um processo; esperado: saída 0 em todas e `fail 0` no `node --test`):

  ```bash
  node --test "n8n/bia_v4/tests/**/*.test.mjs"
  python tests/test_bia_v4_codigo.py
  python tests/test_bia_v4_prompts.py
  python tests/test_bia_v4_fluxo.py
  python tests/test_bia_v4_casos_sinteticos.py
  python tests/test_bia_v4_casos_sinteticos_modulos.py
  python tests/test_n8n_workflow_lint.py
  ```

- [ ] **3. Build refeito e lint limpo.** Refaça o build imediatamente antes de importar; qualquer mudança em `code/`, `prompts/` ou `workflow/` depois disso exige novo build, nova importação e novo export:

  ```bash
  node n8n/bia_v4/build.mjs
  python scripts/n8n_workflow_lint.py n8n/bia_v4/dist/bia_v4.workflow.json
  python tests/test_bia_v4_build.py
  git rev-parse --short HEAD && git status --short n8n/bia_v4
  ```

  Esperado: o linter termina com `0 ERROR, 0 WARN` (saída 0); `test_bia_v4_build.py` termina com "Todas as verificacoes passaram." e uma linha SKIP do JSON validado (ele só existe depois da Fase 1; este teste roda o build de novo por conta própria). Anote o commit e o estado de `n8n/bia_v4`: é a versão exata que vai ao ar. A pasta `dist/` é ignorada pelo git: o JSON gerado e o validado não são versionados.
- [ ] **4. Aprovação explícita do dono, registrada por escrito** (data, hora, quem aprovou), na conversa com o Claude e no registro do WP (`docs/wps/REGISTRO_WP_BIA_RESILIENCIA_01.md`, criado na etapa final da documentação).
- [ ] **5. Reversão pronta.** O `VMQw5dMYAO5CPPn4` (a Bia de produção, hoje atendendo `agent-bia`) está publicado e intacto e a baseline `n8n/workflows/live_exports/20261111_bf/VMQw5dMYAO5CPPn4__bia-correcao-humano-direto-e-black.json` existe (cópia local do dono, fora do repositório), com sha256 e `versionId` no `MANIFEST.json` da pasta (16 workflows). "Intacto" tem teste objetivo: o `versionId` do `VMQw…` é IGUAL ao `activeVersionId` e ao do manifest (`647f44a5-5109-4303-876c-061ecedc031e`), e o editor não mostra alterações não publicadas. Sem isso, republicar numa reversão publicaria um rascunho alterado, não a versão que atendeu os clientes. O Claude confere por leitura (MCP, sem alterar nada); repita a conferência imediatamente antes do Unpublish (Fase 3) e antes de qualquer republicação (seção 8). Abra o editor do `VMQw…` só para clicar Unpublish/Publish: qualquer edição ali muda o rascunho.
- [ ] **6. Equipe avisada.** A Julia sabe que o handoff volta a funcionar: a fila humana passa a receber conversas e, como a V4 manda para a fila quem já completou a triagem e escreve de novo (inclusive um "oi"), conversas antigas travadas podem reaparecer (seção 11).
- [ ] **7. Patch do Conversas (F13) decidido.** Ele vai no deploy do Conversas do EXP27-01 (seção 9): esse deploy no ar há pelo menos 24 h, ou a decisão de fazer a virada antes dele registrada; sem o patch, a frase "Tive uma instabilidade…" continua existindo no caminho degradado.

---

## 3. Fase 0 — "BIA — Incidentes"

Workflow `QQW0I9BSKlo2ixF2` (inativo). Tem dois gatilhos (Error Trigger e Execute Workflow Trigger), grava em `bia_incidentes` e, se `ALERTA_EMAIL` estiver preenchido, manda 1 e-mail. Todos os passos são **[DONO]**, na UI do n8n.

1. **Credencial do Gmail.** Abra o nó **Alertar equipe por e-mail** e selecione, em "Credential to connect with", a credencial "Gmail account" (`SzxEuybhMFsQE2k1`); salve. O vínculo foi criado por API e não é verificável por lá (a criação reportou a credencial; a atualização seguinte, nenhuma).
2. **Severidade mínima para e-mail.** Hoje o Incidentes manda **1 e-mail por incidente, sem limite**. Decida o mínimo antes de preencher o destinatário. As severidades que a V4 usa:

   | Severidade | Etapa (incidente) | Quando |
   |---|---|---|
   | `critica` | `13a Executar handoff (escalada)` | cliente sem resposta da Bia E fora da fila humana |
   | `alta` | `08 Executar handoff`; `13 Escalar sem texto`; erro não tratado (Error Trigger) | handoff não confirmado; cliente sem resposta (escalada); execução quebrou |
   | `media` | `01 Normalizar entrada`; `03 Consultar lead CRM`; `05 Extrair dados`; `15 Atualizar lead CRM`; `17 Nota` | payload inválido; CRM fora; extração falhou; lead ou nota não gravados |
   | `baixa` | `16 Tags` | tags não gravadas |

   Recomendação: e-mail só para `alta` e `critica`; as demais ficam só na tabela. Para aplicar, no nó **Há e-mail de alerta?** use "Add condition" (combinador AND, mantendo a condição existente): valor 1 = expressão `{{ ["alta","critica"].includes($("Normalizar incidente").first().json.severidade) }}`, operador Boolean → "is true". Salve.
3. **Destinatário.** No nó Set **Configuração**, preencha o campo `ALERTA_EMAIL` (vários endereços separados por vírgula). Vazio = só grava na tabela, não manda e-mail. **Não versione o export do Incidentes depois de preencher**: o e-mail iria para o git (o export de referência, em `n8n/workflows/live_exports/20261111_bf/v4/`, cópia local fora do repositório, tem o campo vazio).
4. **1 envio real de teste.** O único pin desta etapa é o item de teste abaixo, no nó **Chamado por outro workflow**; nenhum outro nó pode estar fixado (principalmente o Gmail, que precisa rodar de verdade). Abra esse nó, fixe o item na saída e rode **Execute workflow**. **[VERIFICAR na UI]** O workflow tem dois gatilhos (Error Trigger e Execute Workflow Trigger): o editor pode perguntar qual deles executar, e a escolha é "Chamado por outro workflow". Confira que o e-mail chegou (isso prova também que o token OAuth do Google está vivo). Depois remova o pin (Unpin) e salve.

   ```json
   [{"etapa": "TESTE e-mail de alerta", "severidade": "alta", "conversation_id": 0, "detalhe": "TESTE do runbook: confirmar a entrega do e-mail de alerta", "execucao_id": "TESTE-VIRADA-1"}]
   ```

5. **Limpar a tabela.** Em Data tables → `bia_incidentes` (`tcNRtRCpIahOO8Re`), apague as 7 linhas de TESTE (ids 1 a 7; todas com `detalhe` começando em `TESTE`; a linha 3 tem `execucao_id` vazio, então filtre pelo `detalhe`) **e a linha criada no passo 4**. Confira que a tabela ficou vazia.
6. **Publicar** o "BIA — Incidentes" (Publish). É **obrigatório antes da virada**: os 9 nós de incidente da V4 são Execute Workflow com `waitForSubWorkflow: false` e `continueRegularOutput` e, segundo a documentação do n8n, um sub-workflow chamado em execução de produção precisa estar **publicado**. Sem isso a chamada falha em silêncio: a Bia responde normalmente, mas nenhum incidente é gravado nem avisado. (Um workflow usado só como Error Workflow, com Error Trigger, não precisa estar publicado; este também é chamado como sub-workflow, então publique.) Publicar não tem efeito colateral hoje: nenhum workflow publicado aponta para ele. Depois, qualquer edição no Incidentes ou na V4 só vale em produção após um novo Publish. A prova em produção é o passo (e).1b da Fase 3.

**Pronto quando:** Incidentes publicado; 1 e-mail recebido; `bia_incidentes` vazia.

---

## 4. Fase 1 — Importar a V4

1. **[LOCAL]** Refaça o build (portão 3) logo antes de importar.
2. **[DONO]** No n8n: Workflows → criar workflow → menu ⋯ → **Import from File…** → `n8n/bia_v4/dist/bia_v4.workflow.json`. Salve. Se a importação criar um segundo "BIA V4 — Atendimento", arquive o antigo: não podem sobrar dois.
3. **[DONO]** Conferências:

   | Item | Esperado |
   |---|---|
   | Nome e estado | "BIA V4 — Atendimento"; não publicado (inativo) |
   | Tamanho | 75 itens no JSON: 72 nós + 3 notas adesivas (o build de hoje; confira o arquivo com o comando abaixo) |
   | Webhook `00 Entrada` | POST, path `agent-bia-v4`, Authentication como no JSON gerado (não altere), resposta pelo nó "Respond to Webhook" |
   | Credenciais (4; a do Gmail é só do Incidentes) | Google Gemini(PaLM) Api account `bfExCtzPat75eohQ` nos 6 nós Gemini; CRM Brasileiros API `QulESeRfj4JdhZUI` nos nós `03`, `15`, `15n`, `16`, `16a`, `16b`, `17`; BNA n8n Internal Webhook Auth `MBfZqF9htmi18keV` nos nós `08` e `13a`; Header Auth account `UAICtc5lz3DuKZEw` no nó `[SHADOW] Chamar pipeline V2`. Nenhum nó com aviso de credencial |
   | Settings do workflow | Error Workflow = "BIA — Incidentes" (`errorWorkflow: QQW0I9BSKlo2ixF2`); tempo máximo de execução 150 s (`executionTimeout: 150`); salvar execuções com erro = todas (`saveDataErrorExecution: all`) |
   | Nós de incidente (9, Execute Workflow) | todos apontam para "BIA — Incidentes" `QQW0I9BSKlo2ixF2` |
   | Tool `consultar_contexto_bna` | sub-workflow "BIA — Consultar Knowledge Base" `ZaCLNwNbQ84y4eAW` |
   | `18 Telemetria` | Data table `bia_execucoes` (`v9IfNfgSuPY9Ps17`) |

   ```bash
   node -e "const w=require('./n8n/bia_v4/dist/bia_v4.workflow.json');console.log(w.name,'| active:',w.active,'| itens:',w.nodes.length,'| settings:',JSON.stringify(w.settings))"
   ```

4. **[DONO]** Exporte a V4 importada (menu ⋯ → **Download**) e salve em `n8n/bia_v4/dist/bia_v4.validated.json`. Faça isto ANTES de fixar qualquer pin (Fase 2).
5. **[LOCAL]** Compare o validado com o construído e rode o linter nele:

   ```bash
   python tests/test_bia_v4_build.py
   python scripts/n8n_workflow_lint.py n8n/bia_v4/dist/bia_v4.validated.json
   ```

   Esperado: "Todas as verificacoes passaram." e `0 ERROR`. O teste compara os `jsCode` e os prompts do validado com o build, nó a nó; se falhar na sincronia, `code/`, `prompts/` ou `workflow/` mudou depois do build que você importou: refaça o build, reimporte e exporte de novo.

---

## 5. Fase 2 — Testes no n8n com a V4 inativa

Os testes usam a URL de teste do webhook (`/webhook-test/agent-bia-v4`), que só existe enquanto você está no editor com **Execute workflow** aguardando e escuta **uma única chamada** por vez. Nesta fase os nós LLM e os de incidente rodam de verdade; tudo o que escreve fora do n8n fica fixado (pin).

### 5.1 Pins

Fixe estes nós **uma vez** (painel Output do nó → Set mock data/Pin → cole o JSON → salve). Valem para todos os cenários e mantêm o handoff real, o CRM e a sombra V2 fora do teste:

| Nó | JSON do pin | Por quê |
|---|---|---|
| `08 Executar handoff` | `[{"sucesso": true}]` (no cenário S4: `[{"sucesso": false}]`) | o handoff real reatribui a conversa à Julia e não é idempotente |
| `13a Executar handoff (escalada)` | `[{"sucesso": true}]` | idem (só roda em escalada) |
| `15 Atualizar lead CRM`, `15n Criar lead CRM`, `17 Nota`, `16 Tags` | `[{"ok": true}]` | não gravar no CRM |
| `16b Tags atuais do lead` | `[{"tags": []}]` | o lead de teste não existe no CRM (a leitura daria 404 e um incidente que não é do cenário) |
| `[SHADOW] Chamar pipeline V2` | `[{"ok": true}]` | sem ruído no Conversas |

O nó `03 Consultar lead CRM` leva um pin **por cenário** (quatro formatos; a V4 lê `statusCode` e `body`):

```jsonc
// A — lead existente, triagem incompleta
[{"statusCode": 200, "headers": {}, "body": {"id": 990001, "nome": "Cliente Teste", "destinos": ["Atacama"], "num_viajantes": 2, "num_criancas": 0, "email": null}}]
// B — lead novo (404 não é falha)
[{"statusCode": 404, "headers": {}, "body": {"detail": "Lead não encontrado"}}]
// C — CRM com erro
[{"statusCode": 500, "headers": {}, "body": {"detail": "erro interno"}}]
// D — triagem completa, fora da fila (use datas futuras; ajuste se 2027-03 já passou)
[{"statusCode": 200, "headers": {}, "body": {"id": 990004, "nome": "Cliente Teste", "destinos": ["Atacama"], "data_chegada": "2027-03-10", "data_partida": "2027-03-16", "num_viajantes": 2, "num_criancas": 0, "email": "cliente.teste@exemplo.invalid"}}]
```

(Os comentários `//` são só para você; cole apenas o array do pin.) Não fixe o `00 Entrada`: é ele que recebe o `curl`. Ficam reais de propósito: os modelos Gemini, a KB (`consultar_contexto_bna`, só leitura), `16a Listar tags CRM` (só leitura), os nós de incidente e a telemetria.

### 5.2 Cenários

Funções de envio (Git Bash). `TEL` é o telefone de teste do dono: só dígitos, com DDI; **nunca** o de um cliente. Os corpos usam só ASCII (o emoji vai como escape JSON).

```bash
BASE="https://n8n.crmbrasileirosnoatacama.cloud"
ROTA="webhook-test/agent-bia-v4"      # Fase 2. Na Fase 3: ROTA="webhook/agent-bia"
TEL="<TELEFONE_DE_TESTE>"
postar() {   # $1 = corpo JSON cru
  curl -sS -i --max-time 200 -w "\ntempo_total=%{time_total}s\n" -X POST "$BASE/$ROTA" \
    -H "Content-Type: application/json" --data-binary "$1"
}
enviar() {   # $1 = conversation_id, $2 = mensagem, $3 = na_fila_humana (padrão false)
  postar "{\"conversation_id\":$1,\"lead_id\":$1,\"whatsapp\":\"$TEL\",\"nome\":\"Cliente Teste\",\"mensagem\":\"$2\",\"historico\":[{\"direction\":\"inbound\",\"content\":\"$2\",\"type\":\"text\"}],\"na_fila_humana\":${3:-false}}"
}
```

Para cada cenário: ajuste os pins (5.1), clique **Execute workflow** no editor, rode o comando, compare o HTTP e **espere a execução terminar no editor** (a telemetria é gravada depois da resposta); então confira as linhas novas em Data tables.

| # | Cenário e comando | `03` | HTTP esperado | `bia_incidentes` / `bia_execucoes` |
|---|---|---|---|---|
| S1 | **Nominal, triagem incompleta** (LLM real, sem pin nos nós `05` e `11`): `enviar 990001 "quero conhecer o Atacama em marco"` | A | `200 {"resposta":"…","acao":"respondido","handoff":false,"trace":"…"}`; a `resposta` se apresenta como Bia (assistente virtual) e pergunta o próximo dado (`total_dias`) | +0 / +1 (`respondido`, `handoff=false`, `latencia_ms` preenchida) |
| S2 | **CRM 404 (lead novo)**: `enviar 990002 "quero conhecer o Atacama em marco"` | B | igual ao S1 (a pergunta seguinte é o `nome`) | +0 / +1. 404 não é falha |
| S3 | **CRM 500**: `enviar 990003 "quero conhecer o Atacama em marco"` | C | igual ao S1 (a Bia segue sem os dados do lead) | +1 incidente: etapa `03 Consultar lead CRM`, `media`, detalhe "consulta do lead no CRM indisponível… HTTP 500" / +1 |
| S4 | **Handoff falha** (triagem completa, fora da fila), pin do `08` = `[{"sucesso": false}]`: `enviar 990004 "tudo certo, pode seguir"` | D | `200 respondido` com `"handoff":false`; a resposta **não** promete fila nem atendente | +1 incidente: etapa `08 Executar handoff`, `alta` (e-mail de alerta, se `ALERTA_EMAIL` estiver preenchido: avise a equipe) / +1 (`handoff=false`) |
| S5 | **Handoff ok**, pin do `08` = `[{"sucesso": true}]`: `enviar 990005 "tudo certo, pode seguir"` | D | `200 respondido` com `"handoff":true`; diz que a equipe continua o atendimento, sem se passar por humano | +0 / +1 (`handoff=true`) |
| S6 | **KB falha**, só numa cópia (abaixo): `enviar 990006 "quais passeios tem no pacote Atacama Suave"` | A | `200 respondido`: a Bia segue sem a base (pode passar pelo `11r`) | +0 / +1 |
| S7 | **Emoji (silêncio)**: `enviar 990007 '\ud83d\udc4d'` | n/a | `200 {"ignorar":true,"acao":"sem_resposta","trace":"…"}` | +0 / +0 |
| S8 | **Payload inválido** (sem `conversation_id`): `postar '{"mensagem":"oi"}'` | n/a | igual ao S7 | +1 incidente: etapa `01 Normalizar entrada`, `media`, detalhe "…conversation_id_invalido" / +0 |
| S9 | **Já na fila** pedindo humano: `enviar 990009 "quero falar com um atendente" true` | D | `200 respondido` com `"handoff":false`; na execução, `08` e `13a` **não** rodaram | +0 / +1 (`handoff=false`) |

**S6 (KB falha) numa cópia descartável.** Depois de fixar os pins (a cópia os leva junto), use **Duplicate** no menu ⋯ da V4, dê o nome "TESTE — V4 KB falha (descartável)" e mantenha-a não publicada. Na cópia, aponte o sub-nó `consultar_contexto_bna` para um workflow que não existe e rode o S6 só nela (a original continua intocada). Depois arquive a cópia. O resultado é aceito por dois caminhos: o `11` segue com o erro da tool ou o `11` falha e o `11r` (reserva, sem tools) responde.

**Sobre o S4.** O pin do n8n só alimenta a saída principal do nó. Um 5xx real do handoff sai pela saída de erro do `08` e vai direto ao `08f`, com o mesmo efeito para o cliente e o mesmo incidente; esse ramo é exercitado por `python tests/test_bia_v4_fluxo.py` (cenário "handoff falho e reescrita", com o erro 500 simulado).

Todo cenário termina em HTTP 200. Se algum devolver outra coisa, **a V4 não está pronta**: não avance.

### 5.3 Sonda dos nomes de modelo Gemini

Só `models/gemini-3.5-flash-lite` roda hoje em produção (o `VMQw…` e o WF-01 usam só ele). `models/gemini-3.5-flash` (redator principal e extrator reserva) **nunca rodou nesta instância**.

- Abra os 6 nós Gemini e confirme que o modelo configurado aparece na lista do seletor de modelo (a lista vem da API da conta).
- No S1, abra o painel de logs do nó `11 Bia — Redigir`: o sub-nó `Gemini 11 redator` deve estar verde. Vermelho com a execução "ok" significa que o nome do principal falhou e o reserva respondeu (`needsFallback`).
- Se algum nome falhar: troque a constante no topo de `n8n/bia_v4/workflow/bia_v4.workflow.template.js` (`MODELO_REDATOR`, `MODELO_REDATOR_RESERVA`, `MODELO_EXTRATOR`, `MODELO_EXTRATOR_RESERVA`, `MODELO_REESCRITA`), rode `node n8n/bia_v4/build.mjs`, reimporte (Fase 1) e exporte de novo. Nenhum teste fixa os nomes de modelo.

### 5.4 Latência

Rode o S1 pelo menos 10 vezes (mesmo `conversation_id`, um Execute workflow por chamada). Leia `tempo_total` no curl e `latencia_ms` nas linhas de `bia_execucoes`; calcule a mediana (p50) e o máximo (com 20 amostras ou menos, o p99 é o máximo).

- O Conversas espera até **240 s** (`AGENT_TIMEOUT.read`); a V4 é cortada pelo n8n em **150 s** (`executionTimeout`). Passar de 150 s equivale a falha para o Conversas (caminho degradado).
- Pior caso de HTTP antes da resposta: CRM 31 s (2 tentativas de 15 s + 1 s) e handoff 49 s (3 tentativas de 15 s + 2 de 2 s); as chamadas ao Gemini não têm timeout próprio.
- Referência: no `VMQw…` o máximo observado em 03–11/11 foi 44,5 s (WF-01 antigo: 73 s).
- Critério proposto (ajustável pelo dono): **p50 ≤ 20 s e máximo ≤ 60 s**. Acima disso, investigue antes de virar.

### 5.5 Limpeza

1. Remova **todos** os pins (Unpin em cada nó) e salve. Pin só vale em execução manual, mas não deixe lixo no workflow que vai ao ar.
2. Apague as linhas de teste de `bia_incidentes` e de `bia_execucoes` (`conversation_id` de 990001 a 990009).
3. Se você editou qualquer coisa além dos pins, exporte de novo para `dist/bia_v4.validated.json` e rode `python tests/test_bia_v4_build.py`.

O Error Workflow (Error Trigger) só dispara em execução de produção: não dá para testá-lo pelo editor; o primeiro teste real é a Fase 4. Do mesmo modo, as linhas de incidente dos cenários S3, S4 e S8 provam o conteúdo do incidente numa execução manual; que o Execute Workflow chega ao Incidentes em modo produção (com o Incidentes publicado) só é provado na Fase 3, passo (e).1b.

---

## 6. Fase 3 — Virada

**Quando:** manhã de dia útil (nunca sexta-feira nem véspera de feriado), em horário de pouco movimento no inbox, fora de qualquer disparo de marketing (inclusive os da Black Friday) e com você disponível para acompanhar as 2 primeiras horas. **Atenção a dois workflows com o MESMO nome** "BIA — CORREÇÃO — humano direto e Black": o ativo, que você vai despublicar, é `VMQw5dMYAO5CPPn4` (39 nós); `RIiXxydgL2Q51YsW` (24 nós) é uma cópia antiga, inativa. `RIiX…` e o `WF-01 Agente Bia` (`sd9gjIKZpGi75qmq`) também têm o path `agent-bia`: nunca publique esses dois. Confira sempre o ID na URL do editor (`/workflow/VMQw5dMYAO5CPPn4`).

**Pré-voo** (confira imediatamente antes do passo b):

- [ ] Portões da seção 2 cumpridos; Fases 0–2 concluídas; a V4 está salva, sem pins e sem alterações pendentes.
- [ ] **"BIA — Incidentes" (`QQW0I9BSKlo2ixF2`): Published**, na versão atual (edição posterior no Incidentes ou na V4 só vale em produção depois de um novo Publish). Sem isso os incidentes da V4 se perdem em silêncio (Fase 0, passo 6).
- [ ] `VMQw5dMYAO5CPPn4`: `versionId` = `activeVersionId` = `647f44a5-5109-4303-876c-061ecedc031e` e sem alterações não publicadas (portão 5); em Executions, nenhuma execução do `VMQw…` em andamento.
- [ ] Deploy do Conversas do EXP27-01 (que traz o patch F13) no ar há pelo menos 24 h, ou a decisão de fazer a virada antes dele registrada (portão 7).
- [ ] Sua conversa de teste pronta para os passos (e).2 e (e).3: Bia ativa e fora da fila humana; a Julia já avisada (portão 6).

Deixe duas abas abertas: a V4 (pronta para Publish) e o `VMQw5dMYAO5CPPn4` (pronto para Unpublish). Abra o editor do `VMQw…` só para clicar Unpublish/Publish; não mexa em nenhum nó dele.

- **(a) [DONO/VPS] Patch do Conversas (F13, que vai no deploy do EXP27-01): já no ar há pelo menos 24 h** (seção 9; nunca no mesmo dia da troca: assim uma regressão dele não se confunde com uma da V4 e, se algo falhar durante ou depois da troca, o cliente não recebe a frase de instabilidade). Sem o patch, essa frase continua existindo no caminho degradado.
- **(b) [DONO]** Na V4, nó `00 Entrada`: Path `agent-bia-v4` → `agent-bia`. **Save** (continua não publicada; salvar com path repetido é permitido, o conflito só aparece no Publish).
- **(c) [DONO]** Refaça a conferência do `versionId` do `VMQw…` (pré-voo) e então `VMQw5dMYAO5CPPn4` → **Unpublish**. Daqui até o passo (d), `/webhook/agent-bia` responde 404.
- **(d) [DONO]** V4 → **Publish**, imediatamente. Se o Publish recusar o path, confirme que o `VMQw…` está mesmo despublicado; se não publicar em 1 minuto, execute a reversão (seção 8).
- **(e) Verificação.** Cada comando abaixo é autônomo (define o que usa): não depende do terminal da Fase 2.
   1. **Provas sem efeito no cliente.**
      - **1a. Qual workflow atende `agent-bia`** (teste do emoji; não grava no CRM, não envia mensagem, não gera incidente nem telemetria):

        ```bash
        BASE="https://n8n.crmbrasileirosnoatacama.cloud"
        TEL="<TELEFONE_DE_TESTE>"
        curl -sS -i --max-time 60 -X POST "$BASE/webhook/agent-bia" -H "Content-Type: application/json" \
          --data-binary '{"conversation_id":990010,"lead_id":null,"whatsapp":"'"$TEL"'","nome":"Teste","mensagem":"\ud83d\udc4d","historico":[{"direction":"inbound","content":"\ud83d\udc4d","type":"text"}],"na_fila_humana":false}'
        ```

        Esperado: **HTTP 200** com `{"ignorar":true,"acao":"sem_resposta","trace":"…"}`. (O `VMQw…` respondia **204 sem corpo** a este mesmo teste: é assim que você distingue qual workflow está atendendo `agent-bia`.)
      - **1b. Prova do caminho de incidentes em produção** (payload inválido de propósito):

        ```bash
        BASE="https://n8n.crmbrasileirosnoatacama.cloud"
        curl -sS -i --max-time 60 -X POST "$BASE/webhook/agent-bia" -H "Content-Type: application/json" --data-binary '{"mensagem":"oi"}'
        ```

        Esperado: **HTTP 200** com `{"ignorar":true,"acao":"sem_resposta","trace":"…"}` e, em até ~10 s, UMA linha nova em `bia_incidentes`: etapa `01 Normalizar entrada`, severidade `media`, `execucao_id` igual ao `trace` devolvido e detalhe terminando em `conversation_id_invalido`. Como é `media`, não sai e-mail com o filtro proposto na Fase 0. **Apague essa linha** depois. Esta é a primeira prova do Execute Workflow → Incidentes em modo produção (nenhum cenário da Fase 2 a cobre). Se a linha NÃO aparecer em 1 minuto, os incidentes da V4 estão se perdendo: confira que o Incidentes está Published e que não há edição pendente nele nem na V4 (editar o Incidentes ou a V4 só vale em produção depois de um novo Publish), repita a sonda e, se continuar sem linha, reverta (seção 8): sem a rede de incidentes, uma falha de handoff ou uma escalada passaria sem aviso.
   2. **Mensagem real, do seu telefone** (o do dono) para o número da empresa, numa conversa de teste com a **Bia ATIVA**: no inbox do Conversas o botão da conversa deve mostrar "Desativar Bot" (bot ligado) e a conversa não pode estar encerrada; com o bot desligado ("Ativar Bot") ou a conversa encerrada, o Conversas nem chama o agente. A resposta chega depois do debounce de 15 s mais o processamento. Confira: (i) a resposta no telefone; (ii) em Executions, a execução da V4 com status success passando por `14 Responder ao Conversas`; (iii) uma linha nova em `bia_execucoes` com o `conversation_id` dessa conversa e `acao = respondido`.
   3. **Ensaio de handoff** (a única prova do handoff real antes de um cliente: todos os cenários da Fase 2 fixaram `08` e `13a`, e as provas 1a e 1b não disparam handoff). Use a MESMA conversa de teste, agora **fora da fila humana** e com a Bia ativa, e com a Julia avisada (portão 6): a conversa será reatribuída a ela. Do seu telefone, escreva "Quero falar com um atendente" (ou complete a triagem). Confira:
      - em Executions, UMA execução bem-sucedida do `Handoff Humano → Julia` (`8FDeO5HIaUauVoZB`) para essa conversa;
      - no inbox, a conversa na fila humana e atribuída à Julia; no CRM, o lead reatribuído a ela;
      - no lead, a anotação "Bia (IA): …" (resumo da triagem, com o número da conversa) e as tags "Atendimento Humano" e "Lead quente";
      - em `bia_execucoes`, a linha dessa conversa com `handoff = true`; a resposta no telefone diz que a equipe continua o atendimento, sem nome de atendente.

      Peça à Julia para encerrar a conversa de teste depois. Se o `8FDeO5HIaUauVoZB` não rodar ou falhar, trate como o G5 da Fase 4: investigue antes de seguir.
- **(f) Registrar.** Anote a hora da virada (UTC-3) como `VIRADA`: ela filtra todas as consultas da Fase 4. Anote também o `conversation_id` da sua conversa de teste (passos e.2 e e.3) para tirá-la das métricas. Avise a equipe (Julia) de que a V4 está no ar.

---

## 7. Fase 4 — Monitoramento (2 h, 24 h, 72 h)

Na primeira hora, olhe a cada ~15 min; depois nos marcos abaixo. Volume de referência: ~100 execuções por dia (908 em 03–11/11), ou seja, poucas por hora: uma amostra pequena engana, então os limites usam contagens. Os limites numéricos desta seção e da seguinte são propostas, ajustáveis pelo dono.

| Marco | O que olhar | Onde | Esperado |
|---|---|---|---|
| contínuo na 1ª hora | execuções da V4 com status Error | n8n → Executions (workflow V4, status Error) | 0 |
| contínuo na 1ª hora | caminho degradado do Conversas | logs do Conversas (comando abaixo) | nenhuma linha |
| 2 h | distribuição de `acao` | `bia_execucoes` | `respondido` na imensa maioria; `escalado_humano` esporádico |
| 2 h | taxa de handoff (`handoff = true` entre as linhas `respondido`), sem contar a conversa de teste | `bia_execucoes` | se houve conversa elegível (pedido explícito de humano ou triagem completa fora da fila), pelo menos 1 handoff; sem conversa elegível, adie para as 24 h (antes de 03/11 eram ~11 por dia, então em hora de pouco movimento é comum não haver nenhum) |
| 2 h | incidentes por `etapa` e `severidade` | `bia_incidentes` | 0 `critica`; cada `alta` investigada; `media` e `baixa` esporádicas |
| 2 h | handoff vivo | execuções do `Handoff Humano → Julia` (`8FDeO5HIaUauVoZB`) | o ensaio (e).3 já provou o mecanismo; aqui vale o fluxo orgânico: se houve conversa elegível, pelo menos 1 execução além do ensaio (estava em 0 desde 03/11); senão, adie para as 24 h |
| 2 h | CRM, por amostragem de até 3 conversas com `handoff = true` (as que houver; a do ensaio (e).3 é uma delas) | CRM | lead atualizado; anotação "Bia (IA): …" com o resumo; tags "Atendimento Humano" e "Lead quente" |
| 24 h | tudo acima, mais latência: p50 e p99 de `latencia_ms` | `bia_execucoes` (copie a coluna para uma planilha) | p50 ≤ 20 s; p99 ≤ 100 s |
| 24 h | texto fixo de erro entregue a cliente | consulta SQL abaixo (só enxerga o caminho SEM o patch do Conversas; ver G2) | 0 linhas |
| 24 h | uso do redator reserva e da reescrita: linhas com `modelo` = `models/gemini-3.5-flash-lite` (o principal grava "models/gemini-3.5-flash (reserva …)"); `guarda_motivos` com ` -> ` indica reescrita | `bia_execucoes` | abaixo de 20% das linhas (acima disso, o principal ou a guarda têm problema) |
| 72 h | resumo dos gatilhos e decisão: encerrar o monitoramento ou ajustar | n/a | nenhum gatilho disparado |

Logs do Conversas (na VPS, em `/opt/crm`):

```bash
cd /opt/crm
docker compose logs --since 2h conversas | grep -E "Agente IA retornou status|Timeout \(|sem texto utilizavel|Erro ao encaminhar para agente IA|Bia degradada"
```

Textos fixos de erro entregues depois da virada (consulta de leitura; só conta linhas). Edite `<VIRADA>` COM o deslocamento, ex.: `2026-11-13 08:00:00-03`: o Postgres roda em UTC de propósito (comentário do `docker-compose.yml`), então sem o deslocamento a hora seria lida como UTC; com ele, o `>=` compara instantes e só o rótulo da hora é convertido para Brasília. O `psql` dentro do contêiner exige senha (`docker/postgres/pg_hba.conf`: `local all all scram-sha-256`) e não consegue perguntar com `-T` e heredoc; por isso a senha vai em `PGPASSWORD`, entre aspas simples, para ser expandida pelo shell DO CONTÊINER (que já recebe `POSTGRES_PASSWORD`):

```bash
cd /opt/crm
docker compose exec -T postgres sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d crm_atacama' <<'SQL'
SELECT date_trunc('hour', created_at AT TIME ZONE 'America/Sao_Paulo') AS hora_sp, count(*) AS qtd
  FROM messages
 WHERE direction = 'outbound'
   AND created_at >= '<VIRADA>'::timestamptz
   AND (content ILIKE '%Ainda não tenho confirmação do encaminhamento%'
     OR content ILIKE '%Não consegui concluir sua solicitação agora%'
     OR content ILIKE '%Tive uma instabilidade%')
 GROUP BY 1 ORDER BY 1;
SQL
```

### Gatilhos de reversão (números propostos; ajustáveis pelo dono)

| # | Sinal | Limite proposto | Ação |
|---|---|---|---|
| G1 | O Conversas recebeu da V4 algo fora do contrato (HTTP diferente de 200, timeout, corpo inválido, `resposta` vazia): linhas do log acima. Um evento deixa até 2 linhas (o aviso de `_fetch_agent_parts` e, com o patch, o ERROR "Bia degradada…"): conte CONVERSAS distintas, não linhas | 1 conversa afetada nas 2 primeiras horas; depois, 3 ou mais conversas em 1 h | **Reverter** |
| G2 | Texto fixo de erro entregue a cliente (consulta SQL). Só enxerga o caminho SEM o patch: com o patch aplicado (o F13 vai no deploy do Conversas do EXP27-01, seção 9) a frase de instabilidade deixa de existir e não há mensagem outbound para contar, então a consulta fica cega a uma falha do agente a partir desse deploy (quem a cobre é o G1) e serve só para confirmar que os textos prontos antigos não voltaram | qualquer 1 depois da virada | **Reverter** (confirme a origem; costuma ser consequência do G1) |
| G3 | Execuções da V4 com status Error no n8n | 3 ou mais em 1 h | **Reverter** |
| G4 | `escalado_humano` em `bia_execucoes` | mais de 15% das linhas em 1 h, com pelo menos 5 linhas | **Investigar a causa**; reverter se for bug da V4 (guarda, prompt, nó) |
| G5 | Falha de handoff: incidentes `08 Executar handoff` ou `13a Executar handoff (escalada)` | 3 ou mais em 1 h | **Investigar a causa**; reverter só se a falha for da V4 |
| G6 | Latência: p99 de `latencia_ms` | acima de 100 s numa janela de 6 h | **Investigar**; reverter se aparecer G1 |
| G7 | Handoff continua morto: execuções do `8FDeO5HIaUauVoZB` (sem contar o ensaio (e).3) | 0 em 24 h com conversas elegíveis | **Investigar** (não reverter) |

**Antes de reverter, lembre o que a reversão NÃO conserta.** Queda do Gemini, Handoff Julia fora do ar ou CRM fora do ar: nesses casos a V4 já degrada com segurança (escala para humanos ou responde sem prometer fila, sempre com incidente) e o `VMQw…` não faria melhor: ele também usa Gemini e o handoff dele é inerte. Nesses casos, mantenha a V4 e avise a equipe.

**Fechamento (após 72 h sem gatilho):** mantenha o `VMQw…` despublicado e intacto por pelo menos 14 dias (prazo ajustável) antes de pensar em arquivá-lo; re-exporte o estado novo para `n8n/workflows/live_exports/<AAAAMMDD_HHMM>/` (regra do README de inventário; a pasta é local, fora do repositório).

---

## 8. Reversão (menos de 1 minuto)

1. **[DONO]** V4 → **Unpublish**.
2. **[DONO]** `VMQw5dMYAO5CPPn4` → **Publish**. Entre 1 e 2, alguns segundos de 404. Confira o ID na URL: publique exatamente o `VMQw5dMYAO5CPPn4` (não o `RIiXxydgL2Q51YsW`, que tem o mesmo nome, nem o `sd9gjIKZpGi75qmq`). **Antes de clicar**, repita a conferência do portão 5: o `versionId` do `VMQw…` tem de ser igual ao `activeVersionId` e ao do manifest (`647f44a5-5109-4303-876c-061ecedc031e`). Se o editor mostrar alterações não publicadas (o rascunho difere da versão publicada), **não publique o rascunho**: publique a versão do manifest pelo histórico de versões (**[VERIFICAR na UI]** Version history → versão `647f44a5-…` → restaurar/publicar). Abra o editor do `VMQw…` só para clicar Publish; não edite nada. Se não conseguir, vá direto ao Plano B.
3. **[DONO]** Na V4 (que continua não publicada), nó `00 Entrada`: Path `agent-bia` → `agent-bia-v4`. Save.
4. **Verificação** (comando autônomo: o mesmo teste do emoji da seção 6, passo e.1a). Deve responder **HTTP 204 sem corpo** (o nó "Ignorar mensagem" do `VMQw…`); 200 com JSON significa que a V4 ainda está atendendo `agent-bia`:

   ```bash
   BASE="https://n8n.crmbrasileirosnoatacama.cloud"
   TEL="<TELEFONE_DE_TESTE>"
   curl -sS -i --max-time 60 -X POST "$BASE/webhook/agent-bia" -H "Content-Type: application/json" \
     --data-binary '{"conversation_id":990010,"lead_id":null,"whatsapp":"'"$TEL"'","nome":"Teste","mensagem":"\ud83d\udc4d","historico":[{"direction":"inbound","content":"\ud83d\udc4d","type":"text"}],"na_fila_humana":false}'
   ```

**Plano B — o `VMQw…` não pode ser publicado** (foi apagado ou alterado). A baseline é o export `n8n/workflows/live_exports/20261111_bf/VMQw5dMYAO5CPPn4__bia-correcao-humano-direto-e-black.json` (cópia local do dono, fora do repositório), que vem dentro de um wrapper (`_export`, `workflow`, `triggerInfo`). Extraia o workflow (a raiz do repositório; o comando imprime o caminho do arquivo gerado), importe-o na UI (Import from File…), religue as credenciais por nome em cada nó (o export não traz o bloco de credenciais), confira o path `agent-bia` e publique. O workflow importado nasce com ID novo: registre-o.

```bash
node -e "const fs=require('fs'),os=require('os'),p=require('path');const w=JSON.parse(fs.readFileSync('n8n/workflows/live_exports/20261111_bf/VMQw5dMYAO5CPPn4__bia-correcao-humano-direto-e-black.json','utf8')).workflow;const o=p.join(os.tmpdir(),'VMQw_baseline.json');fs.writeFileSync(o,JSON.stringify({name:w.name,nodes:w.nodes,connections:w.connections,settings:w.settings}));console.log(o)"
```

**Avisos:**

- Os **textos prontos do `VMQw…` voltam** ("Ainda não tenho confirmação…", "Não consegui concluir…") e o handoff volta a ficar morto (RC1 das evidências). Reverter é ganhar tempo, não é o estado final.
- O patch do Conversas, se já estiver no ar, **continua valendo**: a frase "Tive uma instabilidade…" do Conversas não volta (só os textos prontos do próprio `VMQw…`).
- O "BIA — Incidentes" fica publicado (sem a V4 ninguém o chama). Não apague a V4 nem as execuções: são a evidência do diagnóstico.
- Para tentar de novo: entenda a causa, refaça o pré-voo e repita a partir da Fase 3 (passo b).

---

## 9. Patch do Conversas (F13)

> **Nota de 2026-12-09 — entregue junto com o EXP27-01.** O F13 (commit `70054c9`, "falha da Bia nao envia mais frase de instabilidade ao cliente") foi entregue junto com o EXP27-01, na branch `feat/expedicoes-2027`: o deploy do Conversas do EXP27-01 já o carrega. **Não abra o PR separado nem faça o deploy separado descritos abaixo** (os passos 1 e 3 não se aplicam; há um único deploy, o do EXP27-01). Siga [`docs/wps/REGISTRO_WP_EXP27_01.md`](../wps/REGISTRO_WP_EXP27_01.md), que também usa os passos 2 e 4 a 6 abaixo (testes, deploy, verificação, volta). O texto desta seção ficou como referência do que o patch muda e de como desfazê-lo. Efeito na virada: a partir do deploy do EXP27-01 o texto "Tive uma instabilidade…" deixa de ser enviado; a consulta SQL do G2 (seção 7) fica cega nesse ponto e o G1 continua sendo o sinal de falha da V4.

**O que muda.** Branch `fix/bia-sem-frase-instabilidade`, commit `8c00bc5`, sobre `ff8ec4f` (a ponta de `origin/feat/bia-v2-2026-08-29`, a linha que roda na VPS; **não** é `main`), no worktree local `agent-aa39d0cccfe9e94e7` (em `.claude/worktrees/` do repositório principal, ao lado deste), **sem push**. Em falha real do agente (timeout, HTTP diferente de 200, `resposta` inválida ou vazia) o Conversas deixa de enviar o texto fixo de instabilidade (`AGENT_FALLBACK_REPLY`, removido): não envia nada à Meta, não grava outbound, mantém a conversa indo para a fila humana e grava 1 linha ERROR. O silêncio deliberado (204/205 ou `{"ignorar": true}`) não muda. Arquivos: `conversas/app/routers/webhook.py` e 4 testes.

**Quando.** O deploy é o do EXP27-01 (nota acima), pelo menos 24 h antes da Fase 3 (portão 7): assim uma regressão do patch não se confunde com uma da V4. Faça numa manhã de dia útil, em horário de pouco movimento: reiniciar o contêiner derruba os debounces de 15 s pendentes e as chamadas ao agente em andamento (até 240 s), e o `build --no-cache` pesa na VPS compartilhada.

**Passo a passo:**

1. **[LOCAL] Conferir a branch:**

   ```bash
   PATCH="$(git rev-parse --git-common-dir)/../.claude/worktrees/agent-aa39d0cccfe9e94e7"   # worktree do patch (funciona de qualquer worktree)
   git -C "$PATCH" log --oneline -2
   ```

   Esperado: `8c00bc5 fix(conversas): falha da Bia nao envia mais frase de instabilidade ao cliente` e `ff8ec4f Merge pull request #53 …`.
2. **[LOCAL] Rodar os testes no ambiente do Conversas** (Python 3.12, `pip install -r conversas/requirements.txt` num venv **separado** do CRM: os pins conflitam; um processo por arquivo):

   ```bash
   cd "$PATCH"
   python tests/test_conversas_agent_timeout.py
   python tests/test_conversas_agent_silence.py
   python tests/test_conversas_bia_agente_fila.py
   python tests/test_v2_v1_intacta.py
   ```

   `test_v2_v1_intacta.py` trava o hash de `webhook.py`: o hash novo foi recalculado à mão no commit; qualquer outra edição desse arquivo exige recalcular o pin. Conjunto completo do Conversas (o mesmo laço do CI; alguns testes de PostgreSQL pedem banco de teste, veja `.github/workflows/test.yml`, job `conversas`):

   ```bash
   for t in $(grep -l CONVERSAS_DIR tests/test_*.py | grep -v '^tests/test_v2_e2e_distribuido\.py$'); do python "$t" || echo "FALHOU: $t"; done
   ```

   Na verificação do patch (2026-11-11): 73 de 74 arquivos OK; `test_v2_workers.py` é intermitente (corrida SQLite entre 2 threads) e não importa o router.
3. **[DONO] Push e PR** para a linha de produção. **PRs para `feat/bia-v2-2026-08-29` NÃO rodam CI** (o CI só dispara em PR para `main`): a verificação local acima é o único portão, e o PR deve dizer isso.

   ```bash
   git -C "$PATCH" push -u origin fix/bia-sem-frase-instabilidade
   gh pr create --base feat/bia-v2-2026-08-29 --head fix/bia-sem-frase-instabilidade \
     --title "fix(conversas): falha da Bia não envia mais frase de instabilidade (BIA-RESILIENCIA-01 / F13)" \
     --body "Em falha real do agente (timeout, HTTP != 200, resposta inválida ou vazia) o Conversas deixa de enviar o texto fixo de instabilidade: não envia nada, mantém a conversa indo para a fila humana e grava 1 ERROR. Silêncio deliberado (204/205/ignorar) inalterado. ATENÇÃO: PRs para esta linha não rodam CI; a verificação foi local (4 testes tocados + conjunto do Conversas, 73/74, o 1 intermitente é test_v2_workers.py). Deploy é ação humana na VPS (docs/runbooks/bia_v4_virada.md, seção 9)."
   ```

   O `feat/bia-v2-2026-08-29` **local** divergiu (commits V2 não publicados); a branch do patch parte de `origin/…`, não do local. Ao sincronizar depois, espere conflito em `webhook.py` e no pin de `test_v2_v1_intacta.py`.
4. **[DONO] Deploy na VPS** (depois do merge, no horário descrito acima). Antes, confira que existe backup recente do PostgreSQL (gate do projeto; o patch não toca o banco). A VPS roda um checkout destacado dessa linha e tem `docker-compose.yml` e `requirements.txt` rastreados modificados localmente; o checkout os carrega junto, porque o patch não toca esses arquivos:

   ```bash
   ANTES=$(git -C /opt/crm rev-parse HEAD); echo "ANTES=$ANTES"   # ANOTE: é para onde o passo 6 volta
   git -C /opt/crm log -1 --format='%h %s'      # deve mostrar ff8ec4f (ou a ponta atual da linha)
   git -C /opt/crm status --short               # esperado: só docker-compose.yml e requirements.txt modificados
   cd /opt/crm
   git fetch origin
   git log -3 --format='%h %s' origin/feat/bia-v2-2026-08-29     # deve incluir o merge do patch
   git checkout --detach origin/feat/bia-v2-2026-08-29
   docker compose build --no-cache conversas
   docker compose up -d --no-deps conversas
   ```

   `--no-deps` recria só o Conversas (o Postgres e os demais serviços ficam como estão). Se o `checkout` recusar com "would be overwritten", **pare**: a linha passou a mudar esses arquivos. Não use `-f` nem `reset --hard` (perderia as alterações locais da VPS).
5. **Verificar:**

   ```bash
   docker compose ps conversas
   docker compose exec -T conversas python -c "import urllib.request; print(urllib.request.urlopen('http://localhost:8001/api/health').status)"
   docker compose logs --since 5m conversas | tail -20
   ```

   Esperado: serviço healthy e `200`. Falha real do agente passa a deixar, além do aviso que o `_fetch_agent_parts` já gravava, 1 linha ERROR `Bia degradada na conversa … NENHUMA mensagem enviada ao cliente`.
6. **Desfazer o patch:** volte ao commit anotado em `ANTES` (use o valor que você anotou, não um fixo: a ponta da linha pode ter andado, e o shell do passo 4 pode já ter sido fechado): `git -C /opt/crm checkout --detach "$ANTES"`, depois `docker compose build --no-cache conversas && docker compose up -d --no-deps conversas`. O restart tem o mesmo custo do passo 4: faça no mesmo tipo de horário.

---

## 10. Pendências do dono (não bloqueiam a virada)

1. **Pendências de segurança do n8n:** checklist privado do dono (fora deste repositório, que é público).
2. **Revisar a tabela `bia_knowledge_base`** (`tFOsRhxI3RneMccG`). Ela é a KB de **produção**: o sub-workflow `ZaCLNwNbQ84y4eAW` (tool `consultar_contexto_bna`) lê esta tabela, e não a pasta versionada `bna_agent_context/` (que o replay local usa só como substituta). Conteúdos que contradizem as regras da Bia: "nunca admitir ser IA" (contradiz a apresentação como assistente virtual); um exemplo com "68.000 pesos" (contradiz a regra de não citar valores); "cotação em 24h" (promessa de prazo). Enquanto não for revisada, a guarda de saída é a rede de proteção, e o conteúdo real da tabela pode produzir respostas que a simulação não viu.

---

## 11. Comportamentos conhecidos e aceitos

- **Cliente sem lead no CRM que pede humano** não entra na fila naquele turno: o handoff exige lead. Em produção foram 0 de 915 consultas com 404 (o Conversas cria o lead antes). O incidente `08 Executar handoff` (`alta`) avisa a equipe.
- **Emergência com o cliente já na fila** não dispara nada novo: o handoff reatribui à Julia e não é idempotente, então a V4 só o chama fora da fila.
- **Lead com responsável humano e fora da fila** que cai em handoff recebe um novo handoff que reatribui à Julia (igual à produção antiga).
- **Lead com triagem completa, fora da fila, que escreve de novo** (mesmo um "oi") vai para handoff: é o que destrava as conversas que ficaram presas sem handoff desde 03/11.
- **A guarda de saída só vale para português**: respostas em espanhol ou inglês passam sem checagem.
- **Promessas ambíguas** ("a equipe vai te passar os valores", "nossa equipe vai confirmar e te avisar") passam pela guarda: é decisão de produto.
- **O bloco das Expedições 2027** (vigência de 01/12/2026 a 19/11/2027, sem valores) é dado datado: liga e desliga sozinho pela data, sem ação.

---

## Apêndice — IDs e arquivos de referência

| Item | ID / caminho |
|---|---|
| Produção atual (`agent-bia`) | `VMQw5dMYAO5CPPn4`; baseline `n8n/workflows/live_exports/20261111_bf/VMQw5dMYAO5CPPn4__bia-correcao-humano-direto-e-black.json` |
| BIA V4 — Atendimento | sem ID até a importação; fonte `n8n/bia_v4/`; build `node n8n/bia_v4/build.mjs` → `n8n/bia_v4/dist/bia_v4.workflow.json` (não versionado); export validado `n8n/bia_v4/dist/bia_v4.validated.json` |
| BIA — Incidentes | `QQW0I9BSKlo2ixF2`; export `n8n/workflows/live_exports/20261111_bf/v4/QQW0I9BSKlo2ixF2__bia-incidentes.json` |
| Handoff Humano → Julia | `8FDeO5HIaUauVoZB`; `POST http://n8n:5678/webhook/handoff-julia-interno` |
| Knowledge Base (sub-workflow) | `ZaCLNwNbQ84y4eAW`, que lê a tabela `bia_knowledge_base` (a KB de produção; `bna_agent_context/` é só a pasta versionada/substituta do replay) |
| Inventário dos 16 workflows exportados + Incidentes + V4 | [`n8n/workflows/README.md`](../../n8n/workflows/README.md); `n8n/workflows/live_exports/20261111_bf/MANIFEST.json` (local, fora do repositório) |
| Projeto n8n das data tables | `3trKfKFaOe4P2pDh` |
| Data tables | `bia_incidentes` `tcNRtRCpIahOO8Re`; `bia_execucoes` `v9IfNfgSuPY9Ps17`; `bia_knowledge_base` `tFOsRhxI3RneMccG` |
| Credenciais (nome → ID) | Google Gemini(PaLM) Api account → `bfExCtzPat75eohQ`; CRM Brasileiros API → `QulESeRfj4JdhZUI`; BNA n8n Internal Webhook Auth → `MBfZqF9htmi18keV`; Header Auth account (sombra V2) → `UAICtc5lz3DuKZEw`; Gmail account (só no Incidentes) → `SzxEuybhMFsQE2k1` |
| Conversas | produção `ff8ec4f`; F13 (commit `70054c9`, cherry-pick do `8c00bc5` da `fix/bia-sem-frase-instabilidade`) entregue junto com o EXP27-01 (`feat/expedicoes-2027`): o texto "Tive uma instabilidade…" deixa de ser enviado no deploy do Conversas do EXP27-01 |
| Linter | `python scripts/n8n_workflow_lint.py <arquivo ou pasta>` (saída 0 = sem ERROR) |
