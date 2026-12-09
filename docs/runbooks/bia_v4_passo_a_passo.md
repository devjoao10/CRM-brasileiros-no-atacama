# Bia V4 — passo a passo da virada (versão curta)

> BIA-RESILIENCIA-01. Versão resumida do runbook completo (`docs/runbooks/bia_v4_virada.md`), que tem os detalhes, as consultas de monitoramento e o plano B. Tempo total: ~40 min de mãos no n8n + 2 h de acompanhamento.

Arquivo para importar: `BIA_V4_Atendimento_importar_no_n8n.json` (nasce **inativo**, no endereço de teste `agent-bia-v4` — importar não afeta a Bia de produção).

---

## Etapa 1 — "BIA — Incidentes" (10 min)

O workflow já existe no n8n, inativo. É ele que registra os problemas e avisa a equipe.

1. Abra **BIA — Incidentes** → nó **Alertar equipe por e-mail** → em *Credential*, selecione **Gmail account** → Save.
2. Nó **Configuração** → preencha `ALERTA_EMAIL` com o e-mail que deve receber os alertas.
3. (Recomendado) e-mail só para severidade `alta` e `critica` — instrução exata no runbook, seção 3, passo 2. Sem isso, chega 1 e-mail por incidente.
4. Data tables → `bia_incidentes` → apague as 7 linhas de TESTE (ids 1 a 7).
5. **Publish** no "BIA — Incidentes". (Obrigatório: sem isso os incidentes da V4 se perdem em silêncio.)

## Etapa 2 — Importar a V4 (5 min)

1. Workflows → novo workflow → menu ⋯ → **Import from File…** → escolha `BIA_V4_Atendimento_importar_no_n8n.json` → **Save**.
2. Confira: nome **BIA V4 — Atendimento**, **não publicado**, nó `00 Entrada` com path `agent-bia-v4`.
3. Confira que nenhum nó mostra aviso de credencial (são 4: Google Gemini(PaLM) Api account, CRM Brasileiros API, BNA n8n Internal Webhook Auth, Header Auth account). Se algum pedir, selecione a credencial com esse nome.
4. Settings do workflow: **Error Workflow = BIA — Incidentes**.

## Etapa 3 — Testes com a V4 ainda inativa (15 min)

Me avise que importou: eu rodo os testes pelo n8n (sem efeito em clientes — CRM e handoff ficam fixados) e confirmo os nomes dos modelos Gemini. Ou siga o runbook, seção 5. Só siga para a Etapa 4 com os testes verdes.

## Etapa 4 — Virada (5 min, em horário de pouco movimento)

1. Na V4, nó `00 Entrada`: path `agent-bia-v4` → **`agent-bia`** → Save (ainda não publicada).
2. Abra **BIA — CORREÇÃO — humano direto e Black** — confira na URL o id **`VMQw5dMYAO5CPPn4`** (há outro com o mesmo nome; não é ele) → **Unpublish**.
3. Imediatamente: V4 → **Publish**. (Entre o 2 e o 3, alguns segundos sem resposta da Bia.)
4. Prova 1 — no terminal (troque `<TELEFONE_DE_TESTE>` pelo seu número):
   ```bash
   curl -sS -i -X POST "https://n8n.crmbrasileirosnoatacama.cloud/webhook/agent-bia" -H "Content-Type: application/json" --data-binary '{"conversation_id":990010,"lead_id":null,"whatsapp":"<TELEFONE_DE_TESTE>","nome":"Teste","mensagem":"👍","historico":[{"direction":"inbound","content":"👍","type":"text"}],"na_fila_humana":false}'
   ```
   Esperado: **HTTP 200** com `"acao":"sem_resposta"` (a Bia antiga respondia 204 vazio).
5. Prova 2 — incidente em produção:
   ```bash
   curl -sS -i -X POST "https://n8n.crmbrasileirosnoatacama.cloud/webhook/agent-bia" -H "Content-Type: application/json" --data-binary '{"mensagem":"oi"}'
   ```
   Esperado: HTTP 200 e, em ~10 s, uma linha nova em `bia_incidentes` (etapa `01 Normalizar entrada`). Apague essa linha depois.
6. Prova 3 — do seu WhatsApp, numa conversa de teste com a Bia ativa (botão "Desativar Bot" visível): mande "oi". A Bia responde se apresentando como assistente virtual.
7. Prova 4 — ensaio de handoff (avise a Julia antes): na mesma conversa, peça "quero falar com um atendente". Confira: a conversa vai para a fila da Julia, o lead ganha a anotação "Bia (IA): …" e as tags "Atendimento Humano" e "Lead quente". Peça à Julia para encerrar a conversa de teste.

## Etapa 5 — Acompanhar (2 h)

- n8n → Executions da V4: nenhuma com erro.
- `bia_incidentes`: olhe o que aparecer (cada linha diz a etapa e o motivo, sem texto de cliente).
- Inbox: clientes recebendo respostas; nenhuma frase de erro.

## Se algo der errado — reverter em 1 minuto

1. V4 → **Unpublish**.
2. `VMQw5dMYAO5CPPn4` → **Publish** (confira o id na URL).
3. V4, nó `00 Entrada`: path de volta para `agent-bia-v4` → Save.
4. Rode a Prova 1: agora deve voltar **204** (Bia antiga).

## Pendências que não travam a virada (fazer nos próximos dias)

- **Arquivar no Conversas a conversa com o robô da Claro** (a Bia atual responde a ela sem parar — 15% de todo o tráfego).
- **Revisar a base de conhecimento** (tabela `bia_knowledge_base`): 7 textos mandam dizer "Pix tem desconto" e "até 3x sem juros"; também "nunca admitir ser IA", o exemplo de "68.000 pesos" e "cotação em 24h". A V4 barra isso na saída, mas a base deve ser corrigida.
- **Patch do Conversas** (branch `fix/bia-sem-frase-instabilidade`): tira a frase "Tive uma instabilidade…" que o próprio Conversas manda quando o n8n cai. Já vai junto com o deploy do Conversas do EXP27-01 (F13), sem deploy separado: o texto deixa de ser enviado nesse deploy (runbook, seção 9, e `docs/wps/REGISTRO_WP_EXP27_01.md`).
- **Segurança**: pendências de segurança do n8n: checklist privado do dono (fora deste repositório, que é público).
- **Limitação conhecida**: cliente que escreve em espanhol/inglês recebe resposta em português simples (melhoria futura).
