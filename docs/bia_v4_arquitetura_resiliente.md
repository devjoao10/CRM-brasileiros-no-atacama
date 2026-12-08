# BIA V4 — Arquitetura resiliente (BIA-RESILIENCIA-01)

> Rascunho de arquitetura, 2026-11-11. Evidências e causas-raiz:
> [`docs/wps/BIA_RESILIENCIA_01_EVIDENCIAS.md`](wps/BIA_RESILIENCIA_01_EVIDENCIAS.md).

## 1. Invariantes (o que a estrutura nova garante)

1. **Nenhum texto fixo de erro chega ao cliente.** Todo texto enviado é redigido por um
   LLM a partir do estado real; se nenhum LLM conseguir redigir, o cliente não recebe
   mensagem e a conversa vai para um humano com alerta à equipe.
2. **O LLM propõe, o código decide.** Nenhuma ação com efeito colateral (gravar lead, nota,
   handoff) depende de um booleano escolhido pelo modelo. Triagem completa, fila e handoff
   são calculados por código determinístico e testável.
3. **Efeito antes da redação.** O handoff e a gravação acontecem ANTES de redigir a
   resposta; o redator recebe o resultado real (`handoff_ok`, próximo campo). Nenhum nó
   reescreve o texto do LLM por regex depois.
4. **Falha de efeito colateral é interna.** CRM, nota e telemetria que falham geram
   incidente + alerta, mas não mudam o que o cliente lê (exceto handoff: a resposta não
   promete fila sem `handoff_ok`).
5. **Uma fonte de memória.** O histórico vem do Conversas (`historico`, banco). Sem
   "Simple Memory" em processo.
6. **Contexto enxuto e datado.** Prompt do redator ≈ 8–10 mil caracteres (hoje 47 mil). As
   Expedições 2027 são um bloco de dados com início/fim, injetado só quando ativo e relevante.

## 2. Fluxo (workflow "BIA V4 — Atendimento")

```
Webhook agent-bia (POST, responseNode)
 └─ 01 Normalizar entrada (Code)        valida payload, historico → últimos 20, gate de emoji
     ├─ sem conteúdo → R0 Responder "sem_resposta"
     └─ 02 Pedido humano explícito (Code, regex atual — funciona: 14/14)
         └─ 03 Consultar lead CRM (HTTP, retry 3x, continue)
             └─ 04 Estado da conversa (Code)  lead do CRM + flags + bloco Expedições 2027
                 └─ 05 Extrair dados (LLM chain + Structured Output, retry, modelo reserva)
                     │    erro → 05e Extração vazia (+ incidente)
                     └─ 06 Decidir ação (Code)   mescla+valida tipos, checklist, ação:
                         │                       handoff | coletar(próximo campo) | pos_fila
                         ├─ 07 Gravar lead CRM (HTTP, retry 3x; erro → incidente)
                         ├─ 08 Handoff (HTTP handoff-julia-interno, retry 3x; erro → alerta)
                         ├─ 09 Nota CRM (HTTP PUT …/anotacoes?texto=…; erro → incidente)
                         └─ 10 Situação para o redator (Code)
                             └─ 11 Bia — Redigir (AI Agent 3.1, needsFallback, só tool de KB)
                                 │    erro → 11r Redigir reserva (LLM chain, outro modelo)
                                 │             erro → 13 Escalar sem texto (handoff + alerta)
                                 └─ 12 Guarda de saída (Code)
                                     ├─ insegura → 11w Reescrever (modelo reserva, 1 vez)
                                     └─ 14 Responder ao Conversas {resposta, acao, …}
                                         └─ 15 Telemetria (data table; erro ignorado) + [SHADOW] V2
```

`Error Workflow` = "BIA — Incidentes" (Error Trigger → data table `bia_incidentes` +
alerta à equipe). Como ramos `continueErrorOutput` não disparam o Error Workflow, cada
ramo de erro grava o incidente explicitamente.

## 3. Contrato Conversas ⇄ n8n

Entrada (inalterada): `{conversation_id, lead_id, whatsapp, nome, mensagem, historico[], na_fila_humana}`.

Saída — usa só o que o Conversas de produção (`ff8ec4f`, `_fetch_agent_parts`) já entende:

| Resposta HTTP | Conversas faz | Uso na V4 |
|---|---|---|
| `200 {"resposta": "a\|\|\|b", …}` | envia cada balão | resposta normal |
| `200 {"ignorar": true, …}` ou `204` | não envia nada, sem erro | só emoji, payload inválido, escalado para humano |
| qualquer outra coisa (500, timeout, `resposta` vazia) | envia "Tive uma instabilidade… Pode me enviar novamente…?" e põe na fila humana | **nunca** deve acontecer na V4 |

Campos extras (ignorados pelo Conversas, úteis para telemetria): `acao`
(`respondido` \| `sem_resposta` \| `escalado_humano`), `handoff` (bool), `trace` (id da execução).

Com isso a V4 cumpre o invariante 1 em todos os caminhos que o n8n controla, SEM mudar o
Conversas. Sobra só F13 (o n8n inteiro cair ou estourar 240 s), em que o Conversas ainda
manda a frase de instabilidade — tratado pelo patch opcional da seção 6.

## 4. Matriz de falhas (simulada na fase de testes)

| # | Falha | Tratamento | O cliente vê |
|---|---|---|---|
| F1 | Payload inválido | `sem_resposta` + incidente | nada |
| F2 | Só emoji/reação | `sem_resposta` | nada |
| F3 | CRM fora (consulta) | retry 3x; segue sem lead; incidente | resposta normal |
| F4 | LLM de extração falha | retry + modelo reserva; senão extração vazia + incidente | resposta normal |
| F5 | Extração com tipo errado (número/texto/data inválida) | coerção e validação no código; campo inválido descartado | resposta normal |
| F6 | Gravar lead falha | retry 3x; incidente | resposta normal |
| F7 | Nota falha | incidente | resposta normal |
| F8 | Handoff falha | retry 3x; alerta; redator NÃO promete fila | resposta honesta |
| F9 | Redator principal falha (429/503/vazio/iterações) | modelo reserva → redator reserva | resposta normal |
| F10 | Saída insegura (termo interno, preço, fila sem handoff) | reescrita pelo modelo reserva | resposta normal |
| F11 | Todos os modelos falham | handoff + alerta; `resposta: null` | nada (humano assume) |
| F12 | KB falha | tool devolve `{ok:false}`; agente segue | resposta normal |
| F13 | n8n cai / 500 / timeout | (patch Conversas) não envia; fila humana + log | nada (humano assume) |
| F14 | Já na fila humana | sem novo handoff; Bia segue tirando dúvidas | resposta normal |
| F15 | Expedições 2027 fora da janela | bloco desligado pela data | resposta sem as expedições |
| F16 | Pedido humano explícito | handoff determinístico antes da redação | resposta natural |
| F17 | Telemetria falha | ignorada | nada muda |

## 5. Expedições 2027 (EXP27-01)

Bloco de dados versionado (`vigencia` de 2026-12-01 a 2027-11-19, em Brasília), com o
calendário das dez saídas em grupo de 2027 e, para a Céus do Carnaval, o roteiro, a
hospedagem e o que inclui. Não traz valor, desconto, parcela nem condição de pagamento: a
regra "valores e condições com a equipe" vai junto. É anexado à SITUAÇÃO em qualquer ação
(inclusive `pos_fila`) só quando a data está na vigência, ainda há saída por vir (o
calendário lista só as que não terminaram) E a conversa toca no tema (mensagem ou histórico,
com o mesmo vocabulário que o Conversas usa para detectar). Fora disso, não ocupa contexto.

## 6. Mudanças fora do n8n

- **Conversas (opcional, F13)** — `conversas/app/routers/webhook.py`, `_forward_to_agent`:
  quando o n8n inteiro falha, trocar `AGENT_FALLBACK_REPLY` por "não enviar nada + fila humana
  (já existe: `aplicar_estado_humano(..., keep_queue_position=True)`) + log ERROR". A base
  tem de ser `origin/feat/bia-v2-2026-08-29` (`ff8ec4f`, o que roda em produção) — o
  `feat/bia-v2-2026-08-29` local divergiu com commits V2 não publicados. PR nessa linha não
  roda CI; deploy é ação do dono no VPS.

## 7. Implantação

| Fase | O quê | Risco | Reversão |
|---|---|---|---|
| 0 | Hotfix no workflow atual: tipos da tool, decisão de handoff determinística, nota e `periodo_viagem` | baixo, cirúrgico | republicar a versão anterior |
| 1 | V4 + "BIA — Incidentes" criados INATIVOS; simulação da matriz de falhas | nenhum em produção | — |
| 2 | Virada: despublicar o atual e publicar a V4 no mesmo path `agent-bia` | médio | republicar o anterior (segundos) |
| 3 | Patch do Conversas (sem mensagem genérica) | baixo | revert do commit |
