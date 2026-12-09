# Registro — EXP27-01 (Expedições 2027: roteamento por código + contexto da Bia V4)

| Campo | Valor |
|---|---|
| Branch | `feat/expedicoes-2027`; base `ff8ec4f` (merge da PR #53; ancestral comum com `origin/feat/bia-v2-2026-08-29`, a linha da VPS) |
| Spec e plano | `docs/superpowers/specs/2026-12-08-expedicoes-2027-design.md` (autoridade), `docs/superpowers/plans/2026-12-08-expedicoes-2027.md` |
| Modo | PR para `feat/bia-v2-2026-08-29` (sem CI nessa linha: o portão é a verificação local, inclusive o `_pg` com PostgreSQL); deploy é ação humana |

## Resumo
Leads das expedições em grupo de 2027 vão sempre para a Alessandra, num funil próprio, com tag de origem e tag da
expedição; quem decide é o código (Conversas), nunca a Bia, e o roteamento nunca envia mensagem ao cliente. Junto: contexto
das expedições na Bia V4 e JS da LP do calendário. **Sem migration; `app/` (CRM) intocado.**

## O que mudou

### Conversas (`conversas/`)
- **Detecção** (`app/services/expedicoes.py`, função pura): apelido de qualquer das 10 expedições ou `expedicao(oes) 2027`,
  `expedicao(oes) de 2027`, `pre cadastro vip`; origem `lp_calendario` › `lp_carnaval` › `whatsapp`. Vale até 19/11/2027
  (dia em Brasília).
- **Roteamento** (`app/services/expedicoes_roteamento.py`, chamado por `app/routers/webhook.py`; sem n8n): detecta antes
  de vincular a conversa ao lead e roteia depois. Lê as últimas 30 mensagens **recebidas** ainda não tratadas; lead
  **novo** nasce no funil `Expedições 2027`, **existente** entra nele (e fica nos dois); aplica as tags; responsável do
  lead = a vendedora; conversa atribuída a ela e na fila (`queued_at`), **sem desligar a Bia** (`pos_fila` no n8n); grava
  o marcador. Atribuição e marcador fecham numa transação, com a conversa travada e a regra "outra pessoa atende"
  conferida de novo. Falha: ERROR no log, nada atribuído, a próxima mensagem refaz. Com outra pessoa atendendo nada muda e
  a menção conta como tratada.
- **`app/services/crm.py`**: `funnel_nome` em `auto_create_lead_in_crm` e `auto_link_conversation`; novo
  `add_lead_to_funnel`; `sync_responsavel_to_crm` usa `CURRENT_TIMESTAMP`. `docker-compose.yml` repassa
  `EXPEDICOES_RESPONSAVEL_ID`. Hashes de `webhook.py` e `crm.py` em `tests/test_v2_v1_intacta.py` recalculados à mão
  (pedido do dono, 2026-12-08).
- Divergência com o spec: "(409 = já está)" supõe HTTP; o código escreve SQL direto e "já está no funil" é sucesso.
- Divergência com o spec: "Bia ligada" vira `desligar_bia=False` (CONV-BIA-FILA-01): preserva o flag, **nunca religa**.
- Divergência com o spec: o bloco da Bia V4 não liga por "qualquer item do histórico"; conta só a mensagem atual e os
  itens do cliente, a mesma regra do Conversas, que só roteia por mensagem recebida.

### Bia V4 (`n8n/bia_v4/`)
- `code/black_friday.js` virou `code/expedicoes_2027.js`: calendário das 10 saídas e detalhes do Carnaval, **sem valor,
  preço, percentual, parcela nem condição de pagamento**.
- **Gatilho: só o que o cliente escreveu**: a mensagem do lote atual e os itens do histórico cujo papel é o do cliente,
  com o vocabulário do Conversas; texto de saída (equipe ou Bia) não liga o bloco. Vigência 01/12/2026 a 19/11/2027; o nó
  `04` devolve `expedicoes_2027` e o nó `10` o anexa à SITUAÇÃO (inclusive em `pos_fila`).
- **Material**: `LINK_MATERIAL_EXPEDICOES` (`code/expedicoes_2027.js`) agora guarda a pasta do Drive com os PDFs (calendário 2027 e Céus do Carnaval), preenchida em follow-up; a Bia envia o link na primeira resposta sobre as expedições e quando o cliente pede material, PDF ou roteiro; `redator_sistema` aceita esse link além dos da base; o `redator_reserva`, só ele.

### LP do calendário
`docs/expedicoes_2027/lp_calendario_whatsapp.md`: JS do formulário da LP do calendário, que abre o WhatsApp da BNA com
texto pronto que o Conversas reconhece (não mude a primeira linha nem os títulos). LP do Carnaval inalterada.

### Correção trazida junto (BIA-RESILIENCIA-01 F13)
Cherry-pick de `fix/bia-sem-frase-instabilidade`: em falha real do agente o Conversas não envia mais o texto fixo de
instabilidade (`AGENT_FALLBACK_REPLY`, removido); a conversa vai para a fila humana e sai 1 linha ERROR. **O
deploy do `conversas` leva a F13; ela ainda não está no ar.** No runbook da V4 (`docs/runbooks/bia_v4_virada.md`, seção 9)
é um patch à parte, sem push; aqui vai neste PR: os passos 1 e 3 (conferir a branch, PR próprio) se dispensam; valem o 2
e os 4 a 6.

## Configuração exigida (antes do deploy)
- **Funil `Expedições 2027`**, criado pelo dono; **o código não o cria**. Nome normalizado
  (acentos contam); tem de estar **ativo** e ser o **único** com esse nome; senão o lead novo nasce **sem funil** e o
  existente não entra (ERROR).
- **Etapa inicial**: a que casa com `DEFAULT_ETAPA_NOME` (padrão `Sem Contato`) por `id` e, na falta, por `nome`; sem
  ela, a 1ª etapa (WARNING); funil sem etapas: `nova_oportunidade` (WARNING).
- **Tags**, criadas por nome exato: origem: `Origem: LP Calendário 2027`, `Origem: LP Céus do Carnaval`,
  `Origem: WhatsApp (expedição)`; expedição, prefixo `Expedição 2027: `: `Céus do Carnaval`, `Páscoa`, `Atacama & Uyuni`, `Atacama Essencial`,
  `Selvagem e Camping`, `Snow Trip`, `Retiro Wellness`, `Private Luxury`, `Noites Andinas`, `Patagônia`.
- **`EXPEDICOES_RESPONSAVEL_ID`** no `.env` da VPS: inteiro > 0, o `id` da Alessandra no CRM.
  Ausente, vazio, ≤ 0, não numérico ou usuária inexistente/inativa: nada é roteado (o lead novo de conversa livre ainda
  nasce no funil, sem tags, dono nem fila) e sai ERROR a cada detecção.

## Ordem de implantação (a da spec, com detalhes)
1. **Dono**: cria o funil `Expedições 2027`, com a etapa `Sem Contato`, **antes** do rebuild do `conversas`.
2. **Dono**: coloca o id da Alessandra em `EXPEDICOES_RESPONSAVEL_ID` no `.env` da VPS.
3. **PR para `feat/bia-v2-2026-08-29` e deploy do `conversas`** (runbook da V4, seção 9, passos 4 a 6; pouco movimento;
   backup recente do PostgreSQL). Anote o commit atual da VPS (para a volta). O `docker-compose.yml` da VPS tem alteração
   local e este PR o muda: `git checkout --detach` recusa (o runbook manda parar; aqui é esperado);
   nunca `-f` nem `reset --hard`. Na raiz do checkout:
   ```bash
   git fetch origin
   git diff docker-compose.yml > ~/docker-compose.local.diff
   git stash push -m compose-local -- docker-compose.yml         # guarda só esse arquivo
   git checkout --detach origin/feat/bia-v2-2026-08-29
   git stash apply        # conflito: resolva à mão e mantenha a linha EXPEDICOES_RESPONSAVEL_ID
   grep -n EXPEDICOES_RESPONSAVEL_ID docker-compose.yml          # tem de aparecer; então: git stash drop
   docker compose build --no-cache conversas && docker compose up -d --no-deps conversas
   docker compose exec -T conversas sh -c 'test -n "$EXPEDICOES_RESPONSAVEL_ID" && echo set'
   ```
   **Nunca use `docker compose config`: imprime segredos.** Este deploy leva a F13: **espere pelo menos 1 dia antes de
   importar a V4**, para uma regressão continuar atribuível.
4. **Dono, V4 nova.** Antes de importar: exporte a V4 ao vivo (base de reversão; o `live_exports/20261111_bf` citado no README e no runbook
   é local do dono, fora do repositório); refaça o replay
   (portão 1 do runbook, `n8n/bia_v4/simulacao/replay.mjs`), porque `code/` e `prompts/` mudaram; conclua o
   checklist privado de segurança do n8n do dono; rode `node n8n/bia_v4/build.mjs` e compare o export com o
   `n8n/bia_v4/dist/bia_v4.workflow.json` gerado (só devem diferir o `jsCode` dos nós `01`, `04` e `10` e os prompts
   `redator_sistema`, `redator_reserva` e `extrator`; outra diferença: pare e investigue). Importe como na virada
   de novembro (runbook, Fases 1 a 4) e rode **uma conversa de teste** (avise a Alessandra): "Olá! Tenho interesse na
   Expedição Atacama: Céus do Carnaval (05 a 10/02/2027)." e "qual o valor?"; esperado: conversa na fila dela, Bia como estava (ligada, no caso comum),
   resposta **sem valor**; arquive o lead de teste.
5. **Dono, LP**: cola o JS e testa com um número de teste e 2 expedições (lead no funil com
   `Origem: LP Calendário 2027` e uma `Expedição 2027: …` por expedição).

**Desligar ou reverter.** Desligar: esvaziar `EXPEDICOES_RESPONSAVEL_ID` e recriar o contêiner. Conversas: voltar ao
commit anotado (seção 9, passo 6; desfaz também a F13; o `docker-compose.yml` local pode travar o checkout: repita o
stash). V4, **inferência** (a seção 8 do runbook só volta ao workflow anterior à V4): despublicar a V4 nova e
publicar de novo a atual, ou reimportar o export.

## Como conferir em produção (somente leitura)
```sql
SELECT id, nome, is_active FROM funnels WHERE nome = 'Expedições 2027';       -- antes do deploy: 1 linha, ativa
SELECT id, nome, is_active FROM users WHERE id = <EXPEDICOES_RESPONSAVEL_ID>;
-- depois de uma mensagem de expedição:
SELECT f.nome, fe.etapa_id FROM funnel_entries fe JOIN funnels f ON f.id = fe.funnel_id WHERE fe.lead_id = <lead_id>;
SELECT t.nome FROM lead_tags lt JOIN tags t ON t.id = lt.tag_id WHERE lt.lead_id = <lead_id>;
SELECT descricao, dados FROM lead_history WHERE lead_id = <lead_id> AND evento = 'expedicao_roteada';
SELECT l.responsavel_id, c.atendente_id, c.queued_at, c.is_bot_active
  FROM leads l JOIN conversations c ON c.lead_id = l.id WHERE l.id = <lead_id>;
```
Esperado: o funil na etapa inicial; 1 tag `Origem: …` e 1 `Expedição 2027: …` por expedição citada; `responsavel_id` e
`atendente_id` = a vendedora; marcador com `dados` `{"message_id","origem","expedicoes","resultado":"roteada"}`;
`queued_at` preenchido, `is_bot_active` verdadeiro. No Conversas: aba **Fila de espera**, selo "aguardando humano" e botão
**Desativar Bot** (Bia ligada, se já estava antes do roteamento).

Log: `docker compose logs --since 1h conversas | grep -iE "expedicao 2027|nao entrou no funil|nenhum funil ativo"`
- INFO `Expedicao 2027: conversa N roteada para o usuario #M (lead L).` = roteou; INFO `Expedicao 2027 na conversa N,
  que ja esta com o usuario #M: …` = outra pessoa atende.
- ERROR: `Roteamento de expedicao 2027 NAO executado: …` (variável ausente/inválida **no contêiner**, usuária
  inexistente/inativa, conversa sem lead); `Lead L NAO entrou no funil 'Expedições 2027': …` ou
  `Nenhum funil ATIVO chamado …` (funil ausente, inativo ou ambíguo); `Roteamento de expedicao 2027 parou: …` ou
  `… falhou (…)` (passo falhou); `Bia degradada na conversa N — NENHUMA mensagem enviada ao cliente; …` (F13).

## Comportamento conhecido
- **Uma menção, um tratamento**: o marcador `expedicao_roteada` (`lead_history`; `dados.resultado` = `roteada` ou
  `ignorada_outro_atendente`) guarda a última mensagem tratada: se a Alessandra devolve a conversa à Bia, um "ok" do
  cliente não reroteia; menção nova, sim.
- **Primeiro deploy**: sem marcadores, a conversa cujas últimas 30 recebidas já citam expedição é roteada na próxima
  mensagem; leads antigos podem ir para a Alessandra (desenho aprovado).
- Até a V4 nova entrar, a Bia ao vivo responde sem o bloco. Expedição já realizada sai do calendário da Bia no dia
  seguinte ao fim, mas o Conversas continua roteando até 19/11/2027.
- **Pré-existente**: `auto_link_conversation` sobrescreve o responsável exibido da conversa com o do lead
  novo, mesmo com pessoa atendendo; `_repair_responsavel_cache` realinha.

## Riscos aceitos
- LP: formulário sem mensagem enviada, e texto pronto editado sem o nome da expedição, não são detectados (spec).
- Normalizador JS tira só U+0300–U+036F; o Python, todas as marcas combinantes: marca exótica roteia sem acionar o bloco
  da Bia.
- Simulação: `s-002` não traz o R$/parcelas do botão real (a guarda de preço é código, com teste); a categoria da
  campanha encerrada saiu (43 casos; o teste exigia 30) e o mínimo total do teste caiu de 250 para 230.

## Testes
Um processo por arquivo; ambiente do Conversas (Python 3.12).

| Arquivo | O que prova |
|---|---|
| `tests/test_conversas_expedicoes_2027.py` (novo) | Detecção pura, vigência, tags |
| `tests/test_conversas_expedicoes_2027_roteamento.py` (novo) | Checagens estáticas (ordem no webhook, `funil_do_lead_novo`) e caminho feliz em SQLite |
| `tests/test_conversas_expedicoes_2027_roteamento_pg.py` (novo) | PostgreSQL: trava e nova checagem, rollback, data de Brasília, funil do lead novo, "Bia desligada continua desligada", menção repetida roteia uma vez |
| `n8n/bia_v4/tests/expedicoes_2027.test.mjs` (novo) | Bloco da Bia: gatilho só do cliente, vigência, sem `R$`/`%`/parcela |
| `tests/test_bia_v4_casos_sinteticos_modulos.py` | Inclui a paridade do vocabulário JS×Python |
| `tests/test_v2_v1_intacta.py`, `tests/test_postgres_dialect_divergence.py`, `tests/test_bia_v4_*.py`, `tests/test_n8n_workflow_lint.py` | Hashes novos; texto de mensagem; `expedicoes_2027` no lugar de `black_friday` |
| `tests/test_conversas_agent_timeout.py`, `test_conversas_agent_silence.py`, `test_conversas_bia_agente_fila.py` | F13 |

```bash
DATABASE_URL_EXP27_ROTEAMENTO_PROOF=<url do PostgreSQL> python tests/test_conversas_expedicoes_2027_roteamento_pg.py
```

Sem a variável, o `_pg` **pula em voz alta** localmente e **falha** no CI, onde o job `conversas` a fornece. Ele cria e
apaga o próprio schema: só em PostgreSQL descartável. Demais suítes: runbook, seção 2 (portões 2 e 3, V4) e seção 9
(passo 2, Conversas).
