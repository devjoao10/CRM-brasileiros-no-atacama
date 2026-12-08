"""
BIA-RESILIENCIA-01 - Task 4: o fluxo do workflow "BIA V4 - Atendimento" no arquivo que o dono
importa na UI do n8n (n8n/bia_v4/dist/bia_v4.workflow.json, gerado por n8n/bia_v4/build.mjs).

1. UMA RESPOSTA POR EXECUCAO. A partir de "00 Entrada", toda combinacao de saidas exclusivas
   (If: sim/nao; no com continueErrorOutput: principal/erro) chega a EXATAMENTE UM Respond; ramos
   paralelos somam. Zero = beco antes da resposta (o Conversas espera o timeout e manda a frase de
   instabilidade); dois = a segunda resposta falha. O verificador prova que acusa a remocao das
   ligacoes "12v -> 13" (nao) e "11r -> 13" (erro).
2. CORPO DAS RESPOSTAS. R0/R2: {ignorar, acao, trace}; 14: {resposta, acao, handoff, trace}.
3. CAMINHO FELIZ DE CADA CODE NODE. Cada jsCode roda com `$`/`$input` nominais em 9 cenarios
   (coleta, handoff ok, 404 sem lead, CRM fora, escalada, handoff falho + reescrita, escalada com
   handoff falho, handoff sem lead (07l nao -> 08f), handoff com erro nulo): nenhum no cai no
   catch (inclusive os que nao carregam `falha`: 08c/08f/13/13c/13f/15p) e as saidas que importam (PUT ignora periodo_viagem, POST
   so com 404 + nome, nota so com handoff confirmado, uniao de tags preserva tag alheia,
   handoff_necessario da escalada, decisao do 06).
5. ERRO MASCARADO. noResumoErro (04, 08f, 13) e o detalhe dos incidentes (05i, 16i, 17i) trocam
   e-mail e numero longo por <email>/<numero>; erro nulo vira 'erro sem mensagem'.
6. INCIDENTE DA ENTRADA (Task FR). Com o 01 real: laco de robo silenciado logo depois de uma
   resposta da Bia (transicao respondido -> silenciado, alerta_laco; vale para a mensagem repetida
   e para o item de varias linhas do lote) e payload invalido disparam o R0i/R0n (detalhe
   possivel_laco_bot, sem texto do cliente); silencio comum (emoji, reacao) e silencio sustentado
   nao disparam. Tambem: a resposta da Bia gravada depois do lote (cauda) nao vira "copia anterior",
   o pedido explicito de atendente nunca e silenciado pelo laco e o historico do prompt nao repete o
   texto atual (corte unico: separarLoteAtual).
4. GUARDA QUE QUEBRA ESCALA. Excecao no "12 Guarda de saida" sai com ok=false e "12e" leva a 13.

`node` ausente do PATH: o dist (gitignored) nao pode ser gerado; tudo vira SKIP com AVISO (mesma
regra de tests/test_bia_v4_codigo.py). node presente com build quebrado reprova.
Roda standalone:  python tests/test_bia_v4_fluxo.py
"""
import copy
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
BUILD = ROOT / "n8n" / "bia_v4" / "build.mjs"
FLUXO = ROOT / "n8n" / "bia_v4" / "dist" / "bia_v4.workflow.json"
LIMITE_SEGUNDOS = 120
RESPOND = "n8n-nodes-base.respondToWebhook"

failures = []


def check(cond, msg):
    print(f"{'OK  ' if cond else 'FAIL'} {msg}")
    if not cond:
        failures.append(msg)


# --- 1 e 2: grafo ------------------------------------------------------------
def respostas_possiveis(nos, ligacoes):
    """Conjunto de quantos Respond uma execucao pode atingir, sobre todas as escolhas."""
    memo = {}

    def somar(conjuntos):
        total = {0}
        for conjunto in conjuntos:
            total = {a + b for a in total for b in conjunto}
        return total

    def visitar(nome):
        if nome not in memo:
            no = nos[nome]
            saidas = [somar(visitar(alvo["node"]) for alvo in (destinos or []))
                      for destinos in ligacoes.get(nome, {}).get("main", [])]
            if no["type"] == "n8n-nodes-base.if" or no.get("onError") == "continueErrorOutput":
                saidas += [{0}] * (2 - len(saidas))  # saida sem ligacao = beco
                filhos = set().union(*saidas)
            else:
                filhos = somar(saidas)
            proprio = 1 if no["type"] == RESPOND else 0
            memo[nome] = {proprio + quantidade for quantidade in filhos}
        return memo[nome]

    return visitar("00 Entrada")


def sem_ligacao(ligacoes, origem, saida, destino):
    copia = copy.deepcopy(ligacoes)
    copia[origem]["main"][saida] = [alvo for alvo in copia[origem]["main"][saida] if alvo["node"] != destino]
    return copia


def chaves_do_corpo(corpo):
    return set(re.findall(r"[{,]\s*(\w+)\s*:", corpo or ""))


def checar_grafo(fluxo):
    nos = {no["name"]: no for no in fluxo["nodes"]}
    ligacoes = fluxo["connections"]
    check(respostas_possiveis(nos, ligacoes) == {1}, "toda execucao a partir de 00 Entrada chega a exatamente UM Respond")
    for origem, saida, destino in [("12v Reescrita segura?", 1, "13 Escalar sem texto"),
                                   ("11r Redigir (reserva)", 1, "13 Escalar sem texto")]:
        check(respostas_possiveis(nos, sem_ligacao(ligacoes, origem, saida, destino)) != {1},
              f"o verificador acusa a remocao de {ascii(origem)} -> 13 (saida {saida})")
    esperados = {
        "R0 Responder sem texto": ({"ignorar", "acao", "trace"}, "sem_resposta"),
        "R2 Responder escalado": ({"ignorar", "acao", "trace"}, "escalado_humano"),
        "14 Responder ao Conversas": ({"resposta", "acao", "handoff", "trace"}, "respondido"),
    }
    responds = sorted(nome for nome, no in nos.items() if no["type"] == RESPOND)
    check(responds == sorted(esperados), f"os Respond sao exatamente R0, R2 e 14 (achou {ascii(responds)})")
    for nome, (chaves, acao) in esperados.items():
        corpo = nos.get(nome, {}).get("parameters", {}).get("responseBody", "")
        check(chaves_do_corpo(corpo) == chaves and f"acao: '{acao}'" in corpo,
              f"{ascii(nome)} responde 200 com as chaves {sorted(chaves)} e acao {acao}")
        check(nos.get(nome, {}).get("parameters", {}).get("options", {}).get("responseCode") == 200, f"{ascii(nome)} responde 200")
    guarda = ligacoes.get("12 Guarda de saída", {}).get("main", [[]])
    rota = ligacoes.get("12e Guarda avaliou?", {}).get("main", [[], []])
    check([alvo["node"] for alvo in guarda[0]] == ["12e Guarda avaliou?"], "12 Guarda de saida segue para 12e Guarda avaliou?")
    check([alvo["node"] for alvo in rota[0]] == ["12s Saída segura?"] and [alvo["node"] for alvo in rota[1]] == ["13 Escalar sem texto"],
          "12e: guarda avaliou -> 12s; guarda quebrou -> 13 Escalar sem texto")


# --- 3 e 4: execucao dos Code nodes ------------------------------------------
EXECUTOR = r"""
import { readFileSync } from 'node:fs';
const { codigos, cenarios } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const resultado = cenarios.map((cenario) => {
  const dados = { '00 Entrada': { body: cenario.corpo }, ...cenario.fixos };
  const nos = {};
  for (const [no, deOnde] of cenario.passos) {
    const $ = (nome) => {
      if (!(nome in dados)) throw new Error(`no nao executado: ${nome}`);
      return { first: () => ({ json: dados[nome] }) };
    };
    const $input = { first: () => ({ json: deOnde === null ? {} : dados[deOnde] }) };
    const json = new Function('$', '$input', '$execution', codigos[no])($, $input, { id: 'teste-fluxo' })[0].json;
    dados[no] = json;
    nos[no] = json;
  }
  return { nome: cenario.nome, nos };
});
process.stdout.write(JSON.stringify(resultado));
"""

BIA = "oi! eu sou a Bia, assistente virtual com inteligência artificial da Brasileiros no Atacama"
LEAD = {"statusCode": 200, "body": {"id": 99, "nome": "Ana", "destinos": ["Atacama"], "num_viajantes": None, "num_criancas": 0, "email": "ana@exemplo.com"}}
TAGS = {"16a Listar tags CRM": {"total": 6, "tags": [{"id": 1, "nome": "Atacama"}, {"id": 2, "nome": "WhatsApp"}, {"id": 3, "nome": "IA Atendimento"},
                                                   {"id": 4, "nome": "Atendimento Humano"}, {"id": 5, "nome": "Lead quente"}, {"id": 9, "nome": "Indicação"}]},
        "16b Tags atuais do lead": {"lead_id": 99, "tags": [{"id": 9, "nome": "Indicação"}]}}
FILA = "claro! já coloquei seu atendimento na fila da nossa equipe|||o atendimento é por ordem de chegada e, quando chegar a sua vez, um atendente continua com você por aqui"
N01, N04, N06, N10, N12 = "01 Normalizar entrada", "04 Estado da conversa", "06 Decidir ação", "10 Situação para o redator", "12 Guarda de saída"
N15, N16, N11, N11R = "15p Planejar pós-resposta", "16c Unir tags", "11 Bia — Redigir", "11r Redigir (reserva)"
INICIO = [[N01, None], [N04, "03 Consultar lead CRM"], [N06, "05 Extrair dados"]]


def corpo(mensagem, historico_antes=(("outbound", BIA),), nome="Ana"):
    itens = [{"direction": d, "content": t, "type": "text"} for d, t in historico_antes] + [{"direction": "inbound", "content": mensagem, "type": "text"}]
    return {"conversation_id": 4321, "lead_id": 99, "whatsapp": "5511900000000", "nome": nome, "mensagem": mensagem, "historico": itens, "na_fila_humana": False}


CENARIOS = [
    {"nome": "coleta", "corpo": corpo("quero ir em março, somos 2 adultos"),
     "fixos": {"03 Consultar lead CRM": LEAD, "05 Extrair dados": {"output": {"destinos": ["Atacama"], "periodo_viagem": "2027-03", "num_viajantes": 2, "quer_humano": False}},
               N11: {"output": "março é ótimo para o Atacama|||quantos dias vocês pretendem ficar?"}, **TAGS},
     "passos": INICIO + [[N10, N06], [N12, N11], [N15, N12], [N16, N15]]},
    {"nome": "handoff ok", "corpo": corpo("quero falar com um atendente"),
     "fixos": {"03 Consultar lead CRM": LEAD, "05 Extrair dados": {"output": {"quer_humano": True}}, "08 Executar handoff": {"sucesso": True}, N11: {"output": FILA}, **TAGS},
     "passos": INICIO + [["08c Conferir handoff", "08 Executar handoff"], [N10, "08c Conferir handoff"], [N12, N11], [N15, N12], [N16, N15]]},
    {"nome": "404 sem lead", "corpo": corpo("sou o Pedro e quero ir a Uyuni", historico_antes=(), nome="5511900000000"),
     "fixos": {"03 Consultar lead CRM": {"statusCode": 404, "body": {"detail": "Lead não encontrado"}}, "05 Extrair dados": {"output": {"nome": "Pedro", "destinos": ["Uyuni"]}},
               N11: {"output": "oi, Pedro! eu sou a Bia, assistente virtual com inteligência artificial da Brasileiros no Atacama|||em que mês você pretende viajar?"}},
     "passos": INICIO + [[N10, N06], [N12, N11], [N15, N12]]},
    {"nome": "CRM fora", "corpo": corpo("quero ir em maio"),
     "fixos": {"03 Consultar lead CRM": {"error": {"message": "connect ECONNREFUSED 10.0.0.5:8000 (lead ana@exemplo.com 5511987654321)"}}, "05 Extrair dados": {"output": {"periodo_viagem": "2027-05"}},
               N11: {"output": "maio é uma ótima época|||quantos dias você pretende ficar?"}},
     "passos": INICIO + [[N10, N06], [N12, N11], [N15, N12]]},
    {"nome": "escalada", "corpo": corpo("quanto custa o pacote?"),
     "fixos": {"03 Consultar lead CRM": LEAD, "05 Extrair dados": {"output": {"intencao": "preco"}}, N11R: {"error": "Gemini 503 Service Unavailable para 5511987654321"},
               "13a Executar handoff (escalada)": {"sucesso": True}},
     "passos": INICIO + [[N10, N06], ["13 Escalar sem texto", N11R], ["13c Conferir handoff (escalada)", "13a Executar handoff (escalada)"], [N15, "13c Conferir handoff (escalada)"]]},
    {"nome": "handoff falho e reescrita", "corpo": corpo("quero falar com um atendente"),
     "fixos": {"03 Consultar lead CRM": LEAD, "05 Extrair dados": {"output": {"quer_humano": True}}, "08 Executar handoff": {"error": {"message": "Request failed with status code 500"}},
               N11: {"output": FILA}, "12w Reescrever": {"text": "anotei seu pedido e sigo por aqui com você|||quer saber dos passeios?"}},
     "passos": INICIO + [["08f Handoff falhou", "08 Executar handoff"], [N10, "08f Handoff falhou"], [N12, N11],
                         ["12g Guarda após reescrita", "12w Reescrever"], [N15, "12g Guarda após reescrita"]]},
    {"nome": "escalada com handoff falho", "corpo": corpo("tem desconto?"),
     "fixos": {"03 Consultar lead CRM": LEAD, "05 Extrair dados": {"output": {}}, "12v Reescrita segura?": {"segura": False, "motivos": ["valor_monetario"]},
               "13a Executar handoff (escalada)": {"error": {"message": "timeout of 15000ms exceeded"}}},
     "passos": INICIO + [[N10, N06], ["13 Escalar sem texto", "12v Reescrita segura?"], ["13f Handoff da escalada falhou", "13a Executar handoff (escalada)"],
                         [N15, "13f Handoff da escalada falhou"]]},
    {"nome": "handoff sem lead", "corpo": corpo("quero falar com um atendente"),
     "fixos": {"03 Consultar lead CRM": {"statusCode": 404, "body": {}}, "05 Extrair dados": {"output": {"quer_humano": True}},
               N11: {"output": "anotei seu pedido e sigo por aqui com voc\u00ea|||quer saber dos passeios?"}},
     "passos": INICIO + [["08f Handoff falhou", N06], [N10, "08f Handoff falhou"], [N12, N11], [N15, N12]]},
    {"nome": "handoff erro nulo", "corpo": corpo("quero falar com um atendente"),
     "fixos": {"03 Consultar lead CRM": LEAD, "05 Extrair dados": {"output": {"quer_humano": True}}, "08 Executar handoff": {"error": None}},
     "passos": INICIO + [["08f Handoff falhou", "08 Executar handoff"]]},
    {"nome": "guarda quebra", "corpo": corpo("oi"), "fixos": {N11: {"output": "oi"}}, "passos": [[N12, N11]]},
]


def executar(node, codigos):
    with tempfile.TemporaryDirectory() as pasta:
        executor = pathlib.Path(pasta) / "executor.mjs"
        entrada = pathlib.Path(pasta) / "cenarios.json"
        executor.write_text(EXECUTOR, encoding="utf-8")
        entrada.write_text(json.dumps({"codigos": codigos, "cenarios": CENARIOS}), encoding="utf-8")
        resultado = subprocess.run([node, str(executor), str(entrada)], capture_output=True, text=True,
                                   encoding="utf-8", errors="replace", timeout=LIMITE_SEGUNDOS)
    check(resultado.returncode == 0, f"executor dos cenarios rodou ({resultado.stderr[-300:]})")
    return {item["nome"]: item["nos"] for item in json.loads(resultado.stdout)} if resultado.returncode == 0 else None


def caiu_no_catch(json_no):
    """Item seguro do catch: com `falha`, ou o texto 'falha ao ...' dos nos que nao levam `falha`."""
    if json_no.get("falha") is not None:
        return True
    motivo = (json_no.get("handoff") or {}).get("motivo") or json_no.get("motivo") or ""
    return motivo.startswith("falha ao") or (json_no.get("telemetria") or {}).get("acao") == "desconhecida"


EXECUTOR_EXPRESSAO = r"""
import { readFileSync } from 'node:fs';
const casos = JSON.parse(readFileSync(process.argv[2], 'utf8'));
process.stdout.write(JSON.stringify(casos.map(({ expressao, json }) => {
  const corpo = expressao.replace(/^=\{\{\s*/, '').replace(/\s*\}\}$/, '');
  return String(new Function('$json', `return (${corpo});`)(json));
})));
"""


def checar_mascara_dos_incidentes(node, fluxo):
    """O detalhe dos incidentes de erro HTTP/LLM mascara e-mail e numero longo; erro nulo e legivel."""
    nos = {no["name"]: no for no in fluxo["nodes"]}
    erros = [{"error": {"message": "falhou ana@exemplo.com 5511987654321"}}, {"error": "texto ana@exemplo.com 5511987654321"}, {"error": None}]
    casos = [{"no": nome, "expressao": nos[nome]["parameters"]["workflowInputs"]["value"]["detalhe"], "json": erro}
             for nome in ("05i Incidente: extra\u00e7\u00e3o vazia", "16i Incidente: tags", "17i Incidente: nota") for erro in erros]
    with tempfile.TemporaryDirectory() as pasta:
        executor = pathlib.Path(pasta) / "expressao.mjs"
        entrada = pathlib.Path(pasta) / "casos.json"
        executor.write_text(EXECUTOR_EXPRESSAO, encoding="utf-8")
        entrada.write_text(json.dumps(casos), encoding="utf-8")
        resultado = subprocess.run([node, str(executor), str(entrada)], capture_output=True, text=True,
                                   encoding="utf-8", errors="replace", timeout=LIMITE_SEGUNDOS)
    check(resultado.returncode == 0, f"expressoes dos incidentes avaliadas ({resultado.stderr[-200:]})")
    if resultado.returncode != 0:
        return
    for caso, texto in zip(casos, json.loads(resultado.stdout)):
        if caso["json"]["error"] is None:
            check(texto.endswith("erro sem mensagem"), f"{ascii(caso['no'])}: erro nulo vira 'erro sem mensagem'")
        else:
            check("<email>" in texto and "<numero>" in texto and "ana@exemplo.com" not in texto, f"{ascii(caso['no'])}: detalhe mascara e-mail e numero longo")


EXECUTOR_ENTRADA = r"""
import { readFileSync } from 'node:fs';
const { codigo, condicao, detalhe, casos } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const corpoDe = (expressao) => expressao.replace(/^=\{\{\s*/, '').replace(/\s*\}\}$/, '');
process.stdout.write(JSON.stringify(casos.map(({ nome, body }) => {
  const $entrada = (no) => ({ first: () => ({ json: no === '00 Entrada' ? { body } : {} }) });
  const saida = new Function('$', '$input', '$execution', codigo)($entrada, { first: () => ({ json: {} }) }, { id: 'teste' })[0].json;
  const $ = (no) => ({ first: () => ({ json: no === '01 Normalizar entrada' ? saida : {} }) });
  const dispara = new Function('$', `return (${corpoDe(condicao)});`)($);
  return { nome, responder: saida.responder, motivo_silencio: saida.motivo_silencio, alerta_laco: saida.alerta_laco,
           historico_prompt: saida.historico_prompt,
           dispara, detalhe: dispara ? new Function('$', `return (${corpoDe(detalhe)});`)($) : null };
})));
"""


def checar_incidente_da_entrada(node, fluxo):
    """R0i/R0n com o 01 real: laco e payload invalido alertam; emoji e reacao so silenciam."""
    nos = {no["name"]: no for no in fluxo["nodes"]}
    laco = "Este numero nao recebe mensagens. Ligue para a central de atendimento."
    historico_laco = [{"direction": d, "content": c, "type": "text"} for d, c in
                      [("inbound", laco), ("outbound", "oi! como posso ajudar?"), ("inbound", laco),
                       ("outbound", "posso ajudar com sua viagem?"), ("inbound", laco)]]
    base = {"conversation_id": 77, "whatsapp": "5511900000000", "historico": [], "na_fila_humana": False}
    # Forma real do laco: o robo manda MENSAGENS de varias linhas; cada lote traz uma estavel e uma variavel.
    estavel = ("Para resolver sua solicitacao acesse o aplicativo da operadora\n"
               "Digite 1 para falar sobre faturas ou 2 para outros assuntos\n"
               "Digite 3 para ouvir as opcoes de novo")

    def variavel(n):
        return f"Protocolo {n} registrado para a sua solicitacao\nAguarde o retorno em ate 24 horas uteis"

    def itens(*pares):
        return [{"direction": d, "content": c, "type": "text"} for d, c in pares]

    de_cliente, da_bia = "inbound", "outbound"
    lotes = [(de_cliente, estavel), (de_cliente, variavel(1)), (da_bia, "r1"),
             (de_cliente, estavel), (de_cliente, variavel(2)), (da_bia, "r2"),
             (de_cliente, estavel), (de_cliente, variavel(3)), (da_bia, "r3"),
             (de_cliente, estavel), (de_cliente, variavel(4))]
    sem_respostas = [par for par in lotes if par[0] == de_cliente]
    pergunta = "Qual o horario do passeio ao Salar de Uyuni amanha cedo?"
    pedido = "Quero falar com um atendente, por favor, preciso de ajuda com a minha reserva"
    casos = [
        {"nome": "laco", "body": {**base, "mensagem": laco, "historico": historico_laco}},
        {"nome": "emoji", "body": {**base, "mensagem": "\U0001F44D"}},
        {"nome": "reacao", "body": {**base, "mensagem": "rea\u00e7\u00e3o: \U0001F44D"}},
        {"nome": "invalido", "body": {**base, "conversation_id": "x", "mensagem": "oi"}},
        {"nome": "laco_item", "body": {**base, "mensagem": f"{estavel}\n{variavel(4)}", "historico": itens(*lotes)}},
        {"nome": "laco_item_sem_resposta", "body": {**base, "mensagem": f"{estavel}\n{variavel(4)}", "historico": itens(*sem_respostas)}},
        {"nome": "cauda_humano", "body": {**base, "mensagem": pergunta, "historico": itens(
            (de_cliente, pergunta), (da_bia, "a"), (de_cliente, "Obrigado pela resposta"), (da_bia, "b"), (de_cliente, pergunta), (da_bia, "c"))}},
        {"nome": "cauda_robo", "body": {**base, "mensagem": laco, "historico": itens(
            (de_cliente, laco), (da_bia, "a"), (de_cliente, laco), (da_bia, "b"), (de_cliente, laco), (da_bia, "c"))}},
        {"nome": "pedido_humano", "body": {**base, "mensagem": pedido, "historico": itens(
            (de_cliente, pedido), (da_bia, "a"), (de_cliente, pedido), (da_bia, "b"), (de_cliente, pedido))}},
        {"nome": "rajada_figurinha", "body": {**base, "mensagem": "quero saber dos passeios\nSticker", "historico": itens(
            (da_bia, "Oi! Sou a Bia."), (de_cliente, "quero saber dos passeios"), (de_cliente, "Sticker"))}},
    ]
    entrada = {"codigo": nos["01 Normalizar entrada"]["parameters"]["jsCode"],
               "condicao": nos["R0i Entrada inv\u00e1lida?"]["parameters"]["conditions"]["conditions"][0]["leftValue"],
               "detalhe": nos["R0n Incidente: entrada inv\u00e1lida"]["parameters"]["workflowInputs"]["value"]["detalhe"],
               "casos": casos}
    with tempfile.TemporaryDirectory() as pasta:
        executor = pathlib.Path(pasta) / "entrada.mjs"
        arquivo = pathlib.Path(pasta) / "casos.json"
        executor.write_text(EXECUTOR_ENTRADA, encoding="utf-8")
        arquivo.write_text(json.dumps(entrada), encoding="utf-8")
        resultado = subprocess.run([node, str(executor), str(arquivo)], capture_output=True, text=True,
                                   encoding="utf-8", errors="replace", timeout=LIMITE_SEGUNDOS)
    check(resultado.returncode == 0, f"01 + R0i + R0n avaliados ({resultado.stderr[-200:]})")
    if resultado.returncode != 0:
        return
    caso = {item["nome"]: item for item in json.loads(resultado.stdout)}
    check(caso["laco"]["responder"] is False and caso["laco"]["alerta_laco"] is True, "[laco] 01 silencia e passa alerta_laco=true")
    check(caso["laco"]["dispara"] is True and caso["laco"]["detalhe"] == "possivel_laco_bot", "[laco] R0i dispara e R0n registra possivel_laco_bot (sem texto do cliente)")
    for nome in ("emoji", "reacao"):
        check(caso[nome]["responder"] is False and caso[nome]["alerta_laco"] is False and caso[nome]["dispara"] is False,
              f"[{nome}] silencio comum ({caso[nome]['motivo_silencio']}) nao abre incidente")
    check(caso["reacao"]["motivo_silencio"] == "reacao", "[reacao] 01 classifica a reacao como silencio 'reacao'")
    check(caso["invalido"]["dispara"] is True and caso["invalido"]["detalhe"].startswith("payload do Conversas inv"),
          "[invalido] payload invalido continua abrindo o incidente")
    # Transicao respondido -> silenciado: so alerta quando o item logo antes do lote e uma resposta da Bia.
    check(caso["laco_item"]["responder"] is False and caso["laco_item"]["alerta_laco"] is True,
          "[laco_item] 01 silencia pelo item do lote logo depois de uma resposta da Bia e passa alerta_laco=true")
    check(caso["laco_item"]["dispara"] is True and caso["laco_item"]["detalhe"] == "possivel_laco_bot",
          "[laco_item] R0i dispara e R0n registra possivel_laco_bot (paridade do caminho do item)")
    check(caso["laco_item_sem_resposta"]["responder"] is False and caso["laco_item_sem_resposta"]["alerta_laco"] is False
          and caso["laco_item_sem_resposta"]["dispara"] is False,
          "[laco_item_sem_resposta] silencio sustentado (lote anterior sem resposta) nao abre incidente")
    # Resposta da Bia gravada DEPOIS do lote (o Conversas ordena por created_at): o lote e achado antes dela.
    check(caso["cauda_humano"]["responder"] is True and caso["cauda_humano"]["dispara"] is False,
          "[cauda_humano] a 2a vez da pergunta, com resposta da Bia depois dela, continua respondida")
    check(caso["cauda_humano"]["historico_prompt"].count("Cliente: Qual o horario") == 1
          and caso["cauda_humano"]["historico_prompt"].splitlines()[-1].startswith("Bia: "),
          "[cauda_humano] o historico do prompt nao repete a pergunta atual e mantem a resposta da cauda")
    check(caso["cauda_robo"]["responder"] is False and caso["cauda_robo"]["alerta_laco"] is True and caso["cauda_robo"]["dispara"] is True,
          "[cauda_robo] o laco com a resposta da Bia depois do lote continua detectado e alerta")
    check(caso["pedido_humano"]["responder"] is True and caso["pedido_humano"]["dispara"] is False,
          "[pedido_humano] pedido explicito de atendente repetido nao e silenciado pelo laco")
    check(caso["rajada_figurinha"]["historico_prompt"] == "Bia: Oi! Sou a Bia.",
          "[rajada_figurinha] figurinha na fronteira sai com o lote: o historico do prompt nao repete o texto atual")


def checar_cenarios(node, fluxo):
    codigos = {no["name"]: no["parameters"]["jsCode"] for no in fluxo["nodes"] if no["type"] == "n8n-nodes-base.code"}
    exercitados = {no for cenario in CENARIOS for no, _ in cenario["passos"]}
    check(set(codigos) <= exercitados, f"os cenarios executam todos os Code nodes (faltam {ascii(sorted(set(codigos) - exercitados))})")
    saidas = executar(node, codigos)
    if saidas is None:
        return
    for nome, nos in saidas.items():
        if nome != "guarda quebra":
            for no, json_no in nos.items():
                check(not caiu_no_catch(json_no), f"[{nome}] {ascii(no)} rodou sem cair no catch: {ascii(json.dumps(json_no)[:160])}")
    coleta, handoff, novo, fora = saidas["coleta"], saidas["handoff ok"], saidas["404 sem lead"], saidas["CRM fora"]
    escalada, reescrita, escalada_falha = saidas["escalada"], saidas["handoff falho e reescrita"], saidas["escalada com handoff falho"]
    check(coleta[N06]["decisao"] == {"acao": "coletar", "motivo": "triagem_incompleta", "proximo_campo": "total_dias"}, "[coleta] 06 decide coletar total_dias")
    check(coleta[N12].get("segura") is True and coleta[N12].get("ok") is True, "[coleta] guarda aprova o texto")
    check(coleta[N15]["plano"]["lead"] == {"acao": "atualizar", "corpo": {"num_viajantes": 2}}, "[coleta] PUT so com campo gravavel alterado (periodo_viagem fica de fora)")
    check(coleta[N15]["plano"]["nota"]["gravar"] is False, "[coleta] sem handoff nao grava nota")
    check(9 in coleta[N16]["tag_ids"] and {1, 2, 3} <= set(coleta[N16]["tag_ids"]) and coleta[N16]["mudou"] is True,
          "[coleta] 16c une as tags e preserva a tag alheia ao fluxo")
    check(handoff[N06]["decisao"]["acao"] == "handoff" and handoff[N06]["decisao"]["motivo"] == "pedido_explicito", "[handoff ok] 06 decide handoff por pedido explicito")
    check(handoff["08c Conferir handoff"]["handoff"]["ok"] is True and handoff[N10]["handoff"]["ok"] is True, "[handoff ok] handoff confirmado chega a 10")
    check(handoff[N12]["segura"] is True, "[handoff ok] aviso de fila e seguro com handoff confirmado")
    check(handoff[N15]["plano"]["nota"]["gravar"] is True and "pediu atendimento humano" in handoff[N15]["plano"]["nota"]["texto"], "[handoff ok] grava a nota do handoff")
    check({4, 5, 9} <= set(handoff[N16]["tag_ids"]) and handoff[N15]["telemetria"]["handoff"] is True, "[handoff ok] tags de atendimento humano e telemetria com handoff")
    check(novo[N04]["estado"]["status_consulta"] == "novo" and novo[N15]["plano"]["lead"]["acao"] == "criar"
          and novo[N15]["plano"]["lead"]["corpo"].get("nome") == "Pedro" and novo[N15]["plano"]["lead"]["corpo"].get("whatsapp") == "5511900000000",
          "[404 sem lead] POST do lead novo com nome e whatsapp")
    check(novo[N15]["plano"]["tags"]["gravar"] is False and novo[N15]["plano"]["nota"]["gravar"] is False, "[404 sem lead] sem id nao grava tags nem nota")
    check(fora[N04]["estado"]["status_consulta"] == "indisponivel" and fora[N04]["crm_erro"] and "10.0.0.5" in fora[N04]["crm_erro"],
          "[CRM fora] estado indisponivel com o erro resumido")
    check(fora[N15]["plano"]["lead"]["acao"] == "nenhuma" and fora[N15]["plano"]["tags"]["gravar"] is False, "[CRM fora] nada e gravado no CRM (evita lead duplicado)")
    check(escalada["13 Escalar sem texto"]["handoff_necessario"] is True and escalada["13 Escalar sem texto"]["crm_lead_id"] == 99
          and "11r" in escalada["13 Escalar sem texto"]["motivo"], "[escalada] 13 pede handoff (fora da fila, com lead, sem handoff anterior)")
    plano = escalada[N15]
    check(plano["telemetria"]["acao"] == "escalado_humano" and plano["telemetria"]["handoff"] is True and plano["plano"]["nota"]["texto"].startswith("Escalada:"),
          "[escalada] telemetria escalado_humano com handoff e nota marcada como escalada")
    check(reescrita["08f Handoff falhou"]["handoff"] == {"executado": True, "ok": False, "motivo": reescrita["08f Handoff falhou"]["handoff"]["motivo"]}
          and reescrita[N10]["handoff"]["ok"] is False, "[handoff falho] 08f registra a falha e 10 recebe ok=false")
    check("promete_fila_sem_handoff" in reescrita[N12]["motivos"] and reescrita["12g Guarda após reescrita"]["segura"] is True,
          "[handoff falho] promessa de fila e barrada e a reescrita passa")
    check(reescrita[N15]["telemetria"]["papel"] == "reescrita" and reescrita[N15]["plano"]["nota"]["gravar"] is False,
          "[handoff falho] telemetria registra a reescrita e nenhuma nota e gravada")
    check(escalada_falha["13f Handoff da escalada falhou"]["handoff"]["ok"] is False and escalada_falha[N15]["telemetria"]["handoff"] is False,
          "[escalada com handoff falho] 13f registra a falha e a telemetria fica sem handoff")
    check(handoff["08c Conferir handoff"]["handoff"] == {"executado": True, "ok": True, "motivo": None}, "[handoff ok] 08c confere sucesso=true")
    check(escalada["13c Conferir handoff (escalada)"]["handoff"] == {"executado": True, "ok": True, "motivo": None}, "[escalada] 13c confere sucesso=true")
    e13 = escalada["13 Escalar sem texto"]
    check(e13["escalada"] is True and e13["conversation_id"] == 4321, "[escalada] 13 marca a escalada com a conversa")
    check("<numero>" in e13["motivo"] and "5511987654321" not in e13["motivo"], "[escalada] motivo do 13 mascara numero longo do erro")
    check(reescrita["08f Handoff falhou"]["handoff"]["motivo"].startswith("chamada ao handoff falhou:"), "[handoff falho] 08f explica a falha da chamada")
    f13 = escalada_falha["13f Handoff da escalada falhou"]["handoff"]
    check(f13["executado"] is True and f13["motivo"].startswith("chamada ao handoff falhou:"), "[escalada com handoff falho] 13f explica a falha da chamada")
    e13f = escalada_falha["13 Escalar sem texto"]
    check(e13f["handoff_necessario"] is True and e13f["motivo"].startswith("sa\u00edda insegura mesmo ap\u00f3s a reescrita"),
          "[escalada com handoff falho] 13 escala por saida insegura e pede handoff")
    sem_lead = saidas["handoff sem lead"]
    check(sem_lead["08f Handoff falhou"]["handoff"] == {"executado": False, "ok": False, "motivo": "lead do CRM n\u00e3o identificado: handoff n\u00e3o chamado"},
          "[handoff sem lead] 07l nao -> 08f: handoff nem e chamado")
    check(sem_lead[N10]["handoff"]["ok"] is False and sem_lead[N15]["plano"]["nota"]["gravar"] is False, "[handoff sem lead] redatora sem fila e nenhuma nota")
    check(saidas["handoff erro nulo"]["08f Handoff falhou"]["handoff"]["motivo"] == "chamada ao handoff falhou: erro sem mensagem",
          "[handoff erro nulo] erro nulo vira 'erro sem mensagem'")
    check("<email>" in fora[N04]["crm_erro"] and "<numero>" in fora[N04]["crm_erro"] and "ana@exemplo.com" not in fora[N04]["crm_erro"],
          "[CRM fora] erro do CRM mascara e-mail e numero longo")
    quebra = saidas["guarda quebra"][N12]
    check(quebra.get("ok") is False and quebra.get("falha", {}).get("etapa") == N12, "[guarda quebra] excecao na guarda sai com ok=false (12e leva a 13)")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="backslashreplace")
    node = shutil.which("node")
    if node is None:
        print("AVISO: 'node' nao encontrado no PATH - o dist (gitignored) nao pode ser gerado: verificacoes do fluxo NAO executadas (SKIP).")
        return 0
    construiu = subprocess.run([node, str(BUILD)], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=LIMITE_SEGUNDOS)
    check(construiu.returncode == 0, f"build roda ({construiu.stderr[-300:]})")
    check(FLUXO.is_file(), "n8n/bia_v4/dist/bia_v4.workflow.json existe")
    if construiu.returncode == 0 and FLUXO.is_file():
        fluxo = json.loads(FLUXO.read_text(encoding="utf-8"))
        checar_grafo(fluxo)
        checar_cenarios(node, fluxo)
        checar_mascara_dos_incidentes(node, fluxo)
        checar_incidente_da_entrada(node, fluxo)
    print()
    print(f"{len(failures)} falha(s)." if failures else "Todas as verificacoes passaram.")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
