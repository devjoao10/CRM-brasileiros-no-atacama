# Expedições 2027 — roteamento determinístico e contexto da Bia (EXP27-01)

> Design, 2026-12-08. Dono aprovou o rumo e liberou execução ("pode tocar ficha").

## Intenção

Leads das expedições em grupo de 2027 vão sempre para a Alessandra, num funil próprio,
com tags de origem e de expedição. A decisão é do código, nunca da Bia (IA). O cliente
não percebe nenhuma dessas regras. A Bia só responde, com o contexto das expedições
quando o assunto é expedição. A Black Friday sai do contexto da Bia.

## Decisões

| Tema | Decisão |
|---|---|
| Onde roda o roteamento | **Conversas** (Python), antes de montar o payload do n8n. Funciona com o n8n fora. |
| Quem atende | Alessandra (`EXPEDICOES_RESPONSAVEL_ID`, id do usuário no CRM). Sem sorteio. |
| Qualificação | Nenhuma obrigatória. Repasse imediato na detecção. |
| Funil | "Expedições 2027", resolvido **pelo nome**; o lead entra na etapa **"Sem Contato"** (mesma regra do funil principal; sem ela, a primeira etapa). |
| Tags | Criadas pelo código se faltarem (mesmo padrão da tag "WhatsApp"). |
| Bia (V4) | O bloco de Black Friday vira o bloco "Expedições 2027" (mesmo mecanismo: dados + gatilhos + vigência). |
| Bia repassar de novo | Impossível: a conversa já chega com `na_fila_humana=true` → ramo `pos_fila`. |
| PDF do calendário | Lacuna aberta: link do Drive entra depois (constante vazia na V4). |
| LP do calendário | O formulário passa a abrir o WhatsApp com um texto padrão (trecho de JS entregue ao dono). |

## Detecção (Conversas)

Texto normalizado: minúsculas, sem acento, pontuação vira espaço, espaços colapsados.
Varre as últimas 30 mensagens **recebidas** da conversa, menos as já tratadas (o marcador
de roteamento guarda o id da última mensagem tratada). Assim uma falha é refeita na próxima
mensagem e cada menção é tratada uma vez só — a conversa devolvida para a Bia não volta
sozinha para a Alessandra; uma menção nova, sim. Detecção vale até 19/11/2027.

Origem (primeira regra que casar):

1. `lp_calendario` — contém `pre cadastro vip` **e** `expedicoes 2027`.
2. `lp_carnaval` — contém `expedicao atacama ceus do carnaval` ou `expedicao ceus do carnaval 2027`
   (cobre os 5 botões da LP).
3. `whatsapp` — qualquer apelido abaixo.

Expedições = todos os apelidos que casarem (o formulário lista os títulos exatos).

| Código | Título (LP) | Datas 2027 | Apelidos |
|---|---|---|---|
| carnaval | ATACAMA: CÉUS DO CARNAVAL | 05–10/02 | `ceus do carnaval`, `eclipse` |
| pascoa | EXPEDIÇÃO DE PÁSCOA | 24–29/03 | `expedicao de pascoa` |
| uyuni_abril | ATACAMA & UYUNI: ENTRE DOIS MUNDOS | 18–25/04 | `entre dois mundos` |
| essencial | ATACAMA ESSENCIAL | 19–23/05 | `atacama essencial` |
| selvagem | ATACAMA SELVAGEM E CAMPING | 02–07/06 | `atacama selvagem`, `selvagem e camping` |
| snow_trip | SNOW TRIP CHILE: CORDILHEIRA & VINHOS | 17–24/07 | `snow trip`, `cordilheira e vinhos`, `cordilheira vinhos` |
| wellness | DESERTO INTERIOR: RETIRO WELLNESS | 18–23/08 | `retiro wellness`, `deserto interior` |
| private_luxury | ATACAMA & UYUNI PRIVATE LUXURY | 04–11/09 | `private luxury` |
| noites_andinas | ATACAMA: NOITES ANDINAS & VIA LÁCTEA | 28/10–02/11 | `noites andinas` |
| patagonia | PATAGÔNIA SELVAGEM: CIRCUITO W & PUMAS | 12–19/11 | `patagonia`, `circuito w`, `torres del paine` |

Frases genéricas (detectam sem expedição específica, origem `whatsapp`): `expedicao(oes) 2027`,
`expedicao(oes) de 2027`, `pre cadastro vip`.

Fora de propósito: `uyuni`, `expedicao` e `pascoa` sozinhos (já existe o produto regular de Uyuni
chamado "expedições"; "páscoa" é data comum de viagem).

## Roteamento (Conversas)

Roda se houve detecção e a conversa **não** está com outro humano. Passos idempotentes,
nesta ordem (a atribuição local é o último passo — o "commit"):

1. Lead no CRM: novo → criado direto no funil "Expedições 2027"; existente → adicionado
   ao funil (409 = já está). Lead antigo continua também no funil em que já estava.
2. Tags: `Origem: …` + `Expedição 2027: …` (criadas se faltarem).
3. Responsável no CRM = Alessandra.
4. Conversa na fila, atribuída à Alessandra, **Bia ligada** (regra CONV-BIA-FILA-01).

Falha em 1–3 → log ERROR, nada atribuído, refeito na próxima mensagem. Conversa com outro
humano → nada muda e a menção conta como tratada. Nenhuma mensagem ao cliente sai deste passo.
`EXPEDICOES_RESPONSAVEL_ID` ausente ou inválido → roteamento não acontece + ERROR a cada detecção
(o lead novo já nasce no funil "Expedições 2027").

Tags:

- Origem: `Origem: LP Céus do Carnaval`, `Origem: LP Calendário 2027`, `Origem: WhatsApp (expedição)`.
- Expedição: `Expedição 2027: Céus do Carnaval`, `… Páscoa`, `… Atacama & Uyuni`, `… Atacama Essencial`,
  `… Selvagem e Camping`, `… Snow Trip`, `… Retiro Wellness`, `… Private Luxury`, `… Noites Andinas`, `… Patagônia`.

## Bia V4

- `black_friday.js` → `expedicoes_2027.js`: calendário (as 10, fonte = LP) + detalhes do Carnaval
  (roteiro, Casa Amma, inclui/não inclui, como funciona, reserva e cancelamento), **sem valores**.
- Gatilho do bloco: o **mesmo vocabulário** da detecção do Conversas (apelidos + frases genéricas),
  na mensagem ou em qualquer item do histórico. Assim a Bia só fala de expedição com quem o
  código já mandou para a Alessandra. Vigência de 01/12/2026 a 19/11/2027; expedição que já
  terminou sai do calendário.
- Regras no bloco: só fatos do bloco; valores e condições com a equipe; vaga depende de
  disponibilidade e pagamento; nunca citar funil, tag, landing page, formulário, sistema;
  falar "nossa equipe". Sem pergunta de triagem: a conversa roteada chega em `pos_fila`, que já
  proíbe pedir dados da viagem.
- `LINK_MATERIAL_EXPEDICOES = ''` — lacuna para o PDF no Drive; vazio = não citado.
- Remove a Black Friday do contexto (bloco, prompts, testes, simulação). A regex de preço da
  guarda mantém o termo "black friday": é proteção contra promessa de desconto, não contexto.
- Fonte da V4 passa a ser versionada neste branch (estava só numa pasta de sessão).

## Não objetivos (cortados de propósito)

Reorganização geral da base (RAG) — produção lê a tabela do n8n e o projeto novo substitui a
Bia do n8n; envio do formulário direto ao CRM; envio do PDF como arquivo; etapas de entrada
por origem; mudança no CRM (zero código lá).

## Implantação (ordem)

1. Dono cria o funil "Expedições 2027" no CRM (Pipeline → Gerenciar Funis), com a 1ª etapa "Sem Contato".
2. Dono informa o id da Alessandra → `EXPEDICOES_RESPONSAVEL_ID` no `.env` da VPS.
3. PR → `feat/bia-v2-2026-08-29` (sem CI nessa linha; verificação local é o portão) → rebuild `conversas`.
4. Export do workflow V4 ao vivo → diff com o build → importar a V4 nova (processo da virada de novembro).
5. Colar o trecho de JS na LP do calendário.

## Riscos aceitos

- Quem preenche o formulário e não envia a mensagem não entra no funil.
- Cliente que edita o texto pronto a ponto de tirar o nome da expedição não é detectado.
