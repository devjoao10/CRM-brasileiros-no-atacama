# BIA-RESILIENCIA-01 — Evidências do incidente (Black Friday 2026)

> Coleta em 2026-11-11 (somente leitura). Fonte: execuções do n8n
> (`/rest/executions`, sessão do dono, retenção desde 2026-10-28) e o
> `historico` que o Conversas envia em cada execução. O Conversas de produção
> NÃO foi consultado por conversa: `GET /api/conversations/{id}` zera
> `unread_count` e faz read-repair no banco (`conversas/app/routers/conversations.py`
> `get_conversation`), então a leitura foi feita só pelo lado do n8n.
> Sem PII neste arquivo: conversas aparecem só como contagens.

## Linha do tempo dos workflows (execuções por dia)

| Período | Bia (entrada `agent-bia`) | Gerenciador | Handoff Julia (`8FDeO5HIaUauVoZB`) |
|---|---|---|---|
| 28/10 → 03/11 | `sd9gjIKZpGi75qmq` WF-01 Agente Bia (556) | `6o8aUBnewvDU7eTT` (560) | 79 execuções (~11/dia) |
| 03/11 → 04/11 | `RIiXxydgL2Q51YsW` CORREÇÃO (74, hoje inativo) | `03GScvUCzQaVVQ2Q` FINAL (22) | 0 |
| 04/11 → hoje | `VMQw5dMYAO5CPPn4` "BIA — CORREÇÃO — humano direto e Black" (834) | `3zpcwIGdOMbW32uG` "CORREÇÃO de falha complementar" (578) | **0** |

Todas as 2.927 execuções retidas terminaram com status `success`: as falhas são
engolidas DENTRO do workflow (`onError: continueErrorOutput` + nós que trocam o
texto), por isso não aparecem como erro no n8n.

## O que o cliente recebeu (908 execuções da Bia, 03/11 → 11/11)

| Categoria | Execuções | % | Texto enviado |
|---|---:|---:|---|
| Resposta do LLM sem alteração | 698 | 76,9% | — |
| Troca por "Confirmar encaminhamento" | 122 | 13,4% | "Ainda não tenho confirmação do encaminhamento para atendimento humano. Posso continuar ajudando com as dúvidas sobre sua viagem por aqui." |
| Troca por "Fallback — erro Bia" | 72 | 7,9% | "Não consegui concluir sua solicitação agora.\|\|\|Posso continuar ajudando com alguma dúvida sobre sua viagem?" |
| Humano direto (pedido explícito) com fila ok | 14 | 1,5% | "Seu atendimento foi encaminhado para a fila de atendimento humano. A continuidade será pelo WhatsApp." |
| Só emoji (204, sem resposta) | 2 | 0,2% | — |

Linha de base (WF-01 antigo, 556 execuções): saída de erro do agente em 4
execuções (0,7%), nenhuma ocorrência de "Ainda não tenho confirmação…", e
mensagens de fila reais ("um atendente dará continuidade") com handoff efetivo.

Impacto por conversa (workflow atual `VMQw…`, 141 conversas):
- 101 conversas (72%) receberam ao menos uma mensagem pronta; 37 receberam mais de uma.
- **64 conversas (45%) têm uma mensagem pronta como ÚLTIMA resposta da Bia** — o atendimento parou ali.
- 92 conversas (65%) chegaram ao ponto de handoff (Bia anunciou fila) sem handoff real.
- No `historico`, a frase mais repetida de toda a operação é a mensagem pronta "Ainda não tenho confirmação…" (63 vezes, 49 conversas).

## Causas-raiz confirmadas

### RC1 — Handoff para a Julia morto desde 03/11 (decisão booleana do LLM)
- O Gerenciador só chama `Executar Handoff Julia` se `body.pronto_para_humano == "true"`
  (nó "Pronto para humano?").
- Nas **600/600** execuções do Gerenciador desde 03/11, `pronto_para_humano` chegou como `"false"`.
  `Executar Handoff Julia` rodou **0** vezes; o workflow de Handoff não recebeu nenhuma chamada.
- O campo é montado na tool da Bia com `$fromAI('pronto_para_humano', …, 'boolean', false) === true ? 'true' : 'false'`
  dentro de um parâmetro `fieldValue` da `toolHttpRequest` v1.1. Em 40 chamadas inspecionadas, o modelo
  mandou o campo em 6 (todas `false`); nas outras 34 vale o default `false`.
- Efeito: a Bia diz "coloquei na fila", o Gerenciador devolve `status: concluido, handoff_confirmado: false`,
  e o nó "Confirmar encaminhamento" troca a resposta pela mensagem pronta.
- **Por que funcionava antes:** no WF-01 o `pronto_para_humano` já era `$fromAI` (também inerte); quem fazia o
  handoff de verdade era a cadeia determinística "Garantir handoff?" → "Buscar lead para handoff final" →
  "Garantir Handoff Julia" (disparada por pedido humano OU promessa de fila no texto). No `VMQw…` essa
  cadeia está **desativada** (`disabled: true`) e nada a substituiu — é a regressão de 03/11.

### RC2 — Schema da tool rejeita números → agente quebra → mensagem pronta
- 70 das 72 falhas do agente: `Received tool input did not match expected schema — Expected string, received number`
  em `num_criancas` (18), `num_viajantes` (25), `total_dias` (27); 1 em `email` (null).
- Os campos da tool "Tool Enviar ao Gerenciador de Leads" são `modelOptional` (schema string) ou têm uma
  expressão `$fromAI(…, 'number', -1)` colada em `valueProvider`. O Gemini manda número → a validação zod
  falha → o nó "Agente Bia" sai pelo ramo de erro → "Fallback — erro Bia".
- Os dados daquele turno também NÃO são gravados no CRM.

### RC3 — Nota no CRM falha 100% (422)
- "Tool Adicionar Nota" do Gerenciador: 534/534 chamadas com `Request failed with status code 422`.
- A rota do CRM é `PUT /api/leads/{lead_id}/anotacoes?texto=…` com `texto` obrigatório
  (`app/routers/leads.py` `append_anotacao`). A tool monta `texto` com `$fromAI(…)` num `fieldValue` de query;
  o input real da tool contém só `{"lead_id": "…"}` → `texto` ausente → 422.
- Efeito: nenhum resumo de conversa chega ao vendedor desde 03/11.

### RC4 — `$fromAI` em `fieldValue` da `toolHttpRequest` v1.1 não é preenchido pelo modelo
- Causa comum de RC1 e RC3 e também de `periodo_viagem` (montado do mesmo jeito → nunca enviado),
  o que impede a triagem de fechar por "mês/ano + total de dias".

### RC5 — 80/600 execuções do Gerenciador terminam `incompleto`
- `dados_nao_confirmados_no_crm` (72) e `processamento_incompleto` (8): o sub-agente LLM do Gerenciador
  não grava o que a Bia mandou e a validação pós-gravação diverge → "Fallback — erro Gerenciador"
  → Bia recebe `incompleto` → nova mensagem pronta ou texto improvisado expondo instabilidade
  ("como o retorno do nosso sistema ficou instável agora…").

### RC6 — Arquitetura que transforma qualquer falha em texto fixo
- Três camadas de texto fixo para o cliente: n8n ("Fallback — erro Bia", "Confirmar encaminhamento",
  "HUMANO - Falha sem reiniciar IA") e o fallback genérico do Conversas (`_fetch_agent_parts` → `[]`).
- O texto final é decidido DEPOIS da resposta do LLM por regex, contradizendo o que o LLM acabou de dizer.

### RC6b — Guardas por regex com falso positivo (simulado com o código real dos nós)
- "Confirmar encaminhamento": a regex de "anúncio de fila" casa com respostas legítimas sobre os pacotes
  ("o Atacama Total inclui … suporte da nossa equipe") e troca a resposta inteira por texto fixo — atinge
  justamente as respostas da Black Friday.
- "Validar saída da Bia": a regra de "valor comercial" bloqueia "veículo 4x4", "100% em português",
  "reembolso de 85%" (conteúdo da própria base `bna_agent_context`) — latente: 0 ocorrências no período.
- "Detectar pedido humano direto": acerta os 13 pedidos reais do período, mas dispara com "Julia" (resposta
  ao nome), "me passa o valor por pessoa", "Preciso de alguém que fale português no passeio?" → pula a IA
  e atribui a conversa à Julia.

### RC7 — Contexto e memória
- System prompt de **47.195 caracteres** (36 seções, maioria sobre fila/handoff) + `JSON.stringify` da
  campanha Black Friday (nó de 8.593 caracteres) num modelo `gemini-3.5-flash-lite`, temperatura 0.2,
  `maxIterations` 10.
- Duas memórias concorrentes: `historico` do Conversas no prompt E "Simple Memory"
  (`memoryBufferWindow`, 5 turnos, em memória do processo — perde tudo a cada restart/novo workflow).

- Prompt com regras contraditórias: preço (link do catálogo × "a equipe confirma"), idioma do guia,
  ferramentas que não existem mais (`consultar_lead`, "enviar_ao_gerenciador"), e frases-modelo de fila que
  disparam a troca por texto fixo.
- Retry do agente desligado (WF-01 tinha 5 tentativas com temperatura 1, que mascaravam os erros de schema).

## Segurança (fora do escopo do incidente, reportar ao dono)
- Pendências de segurança do n8n: checklist privado do dono (fora deste repositório, que é público).

## Observações sem impacto direto no cliente
- `BIA — Buscar Contexto BNA` (`xysFckiB0Q5CMpD8`): nenhuma execução no período.
- `Analista de Métricas`: 14/14 execuções com erro (uma por dia desde 29/10) — fora do escopo da Bia.
- Execuções da Bia: máximo de 44,5 s (WF-01 antigo: 73 s) — o timeout de 240 s do Conversas não foi atingido.
- Pipeline V2 em modo sombra (`[SHADOW] Chamar pipeline V2`, depois da resposta): **150/150** amostras
  recentes com `etapa_final: interpretacao_falhou`, `erro_tecnico: CHAMADA_LLM_FALHOU`, ~258 ms. A V2 não
  está em condição de substituir o n8n; sem efeito no cliente (sombra).
