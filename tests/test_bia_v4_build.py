"""
BIA-RESILIENCIA-01 - Task 4: montagem do workflow "BIA V4 - Atendimento".

`node n8n/bia_v4/build.mjs` le os modulos de n8n/bia_v4/code/, os trechos de cada Code node
(n8n/bia_v4/workflow/nos/), os prompts (n8n/bia_v4/prompts/) e a descricao do workflow
(n8n/bia_v4/workflow/bia_v4.workflow.template.js) e gera n8n/bia_v4/dist/bia_v4.workflow.json,
o arquivo que o dono importa na UI do n8n. Este teste olha esse JSON (o que vai rodar). Depois
da importacao, o export tirado do n8n fica em n8n/bia_v4/dist/bia_v4.validated.json.

O QUE ESTE TESTE TRAVA (cada item e uma forma real de a Bia mandar texto fixo ou cair):

1. NOMES DO CONTRATO. Os nos citados no brief (00 Entrada ... [SHADOW]) existem com o nome
   exato: outros nos, expressoes e a Task 5 os referenciam por nome.
2. CODE NODE NUNCA DERRUBA A EXECUCAO. Todo Code node gerado e um unico try/catch e o catch
   devolve um item. Prova por execucao: cada jsCode roda com `$`/`$input` que explodem e
   ainda assim devolve [{json}] (sem isso, um bug antes do Respond vira 500 e o Conversas
   manda a frase de instabilidade ao cliente).
3. PROMPTS MONTADOS. Nenhum marcador `{{SITUACAO}}`-style nem placeholder `%%...%%` sobra, e
   a linha 1 (comentario HTML) de cada prompt foi descartada.
4. LINTER. scripts/n8n_workflow_lint.py sobre dist/bia_v4.workflow.json (o arquivo que o dono
   importa na UI do n8n) e sobre o JSON validado quando ele existir: zero ERROR.
5. JSON VALIDADO = BUILD ATUAL. Os jsCode e os prompts do JSON salvo sao identicos aos do
   build de agora: modulo ou prompt alterado depois da importacao reprova ate o workflow ser
   atualizado no n8n e o JSON salvo de novo. Sem JSON validado (antes da importacao): SKIP.
6. CREDENCIAIS COM ID. O JSON exportado traz {id, name} das 4 credenciais da instancia, para a
   importacao na UI ja ligar cada no a credencial certa.
7. CONFIGURACAO QUE O PLANO EXIGE: webhook POST agent-bia-v4 sem auth com responseNode;
   errorWorkflow = BIA - Incidentes; agente 3.1 com needsFallback e DOIS modelos; todo
   incidente chama QQW0I9BSKlo2ixF2 sem esperar e com continueRegularOutput.
8. ERRO MASCARADO. O catch de todo Code node troca e-mail por <email> e numero longo por
   <numero> (a mensagem vai para incidente e telemetria); erro nulo vira 'erro sem mensagem'.

Nomes de no acentuados saem na tela via ascii() (o console do Windows pode estar em cp1252).
`node` ausente do PATH: o dist (gitignored) nao pode ser gerado, entao tudo o que depende do
build vira SKIP com AVISO (mesma regra de tests/test_bia_v4_codigo.py); node presente com build
quebrado reprova. O JSON validado, se existir, e checado sempre.

Roda standalone:  python tests/test_bia_v4_build.py
"""
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
BUILD = ROOT / "n8n" / "bia_v4" / "build.mjs"
CONSTRUIDO = ROOT / "n8n" / "bia_v4" / "dist" / "bia_v4.workflow.json"
VALIDADO = ROOT / "n8n" / "bia_v4" / "dist" / "bia_v4.validated.json"

# Nome da credencial -> (tipo, id na instancia), como em global-constraints.md.
CREDENCIAIS = {
    "Google Gemini(PaLM) Api account": ("googlePalmApi", "bfExCtzPat75eohQ"),
    "CRM Brasileiros API": ("httpHeaderAuth", "QulESeRfj4JdhZUI"),
    "BNA n8n Internal Webhook Auth": ("httpHeaderAuth", "MBfZqF9htmi18keV"),
    "Header Auth account": ("httpHeaderAuth", "UAICtc5lz3DuKZEw"),
}
LINTER = ROOT / "scripts" / "n8n_workflow_lint.py"

ID_INCIDENTES = "QQW0I9BSKlo2ixF2"
LIMITE_SEGUNDOS = 120

# Nomes exatos do brief (task-4-brief-extra.md, secao "Nos").
NOS_DO_BRIEF = [
    "00 Entrada",
    "01 Normalizar entrada",
    "R0 Responder sem texto",
    "03 Consultar lead CRM",
    "04 Estado da conversa",
    "05 Extrair dados",
    "05r Extrair dados (reserva)",
    "05e Extração vazia",
    "06 Decidir ação",
    "07 Precisa handoff?",
    "08 Executar handoff",
    "08c Conferir handoff",
    "08f Handoff falhou",
    "10 Situação para o redator",
    "11 Bia — Redigir",
    "consultar_contexto_bna",
    "11r Redigir (reserva)",
    "12 Guarda de saída",
    "12s Saída segura?",
    "12w Reescrever",
    "12g Guarda após reescrita",
    "13 Escalar sem texto",
    "14 Responder ao Conversas",
    "R2 Responder escalado",
    "15 Atualizar lead CRM",
    "16 Tags",
    "17 Nota",
    "18 Telemetria",
    "[SHADOW] Chamar pipeline V2",
]

# Tipo e versao que o brief fixa para os nos principais.
TIPOS_DO_BRIEF = {
    "00 Entrada": ("n8n-nodes-base.webhook", 2.1),
    "R0 Responder sem texto": ("n8n-nodes-base.respondToWebhook", 1.5),
    "14 Responder ao Conversas": ("n8n-nodes-base.respondToWebhook", 1.5),
    "R2 Responder escalado": ("n8n-nodes-base.respondToWebhook", 1.5),
    "03 Consultar lead CRM": ("n8n-nodes-base.httpRequest", 4.4),
    "08 Executar handoff": ("n8n-nodes-base.httpRequest", 4.4),
    "05 Extrair dados": ("@n8n/n8n-nodes-langchain.chainLlm", 1.9),
    "05r Extrair dados (reserva)": ("@n8n/n8n-nodes-langchain.chainLlm", 1.9),
    "11r Redigir (reserva)": ("@n8n/n8n-nodes-langchain.chainLlm", 1.9),
    "12w Reescrever": ("@n8n/n8n-nodes-langchain.chainLlm", 1.9),
    "11 Bia — Redigir": ("@n8n/n8n-nodes-langchain.agent", 3.1),
    "consultar_contexto_bna": ("@n8n/n8n-nodes-langchain.toolWorkflow", 2.2),
    "05e Extração vazia": ("n8n-nodes-base.set", 3.4),
    "07 Precisa handoff?": ("n8n-nodes-base.if", 2.3),
    "12s Saída segura?": ("n8n-nodes-base.if", 2.3),
}

# onError que o brief fixa (o resto do workflow e conferido pela regra dos incidentes).
ON_ERROR_DO_BRIEF = {
    "03 Consultar lead CRM": "continueRegularOutput",
    "05 Extrair dados": "continueErrorOutput",
    "05r Extrair dados (reserva)": "continueErrorOutput",
    "08 Executar handoff": "continueErrorOutput",
    "11 Bia — Redigir": "continueErrorOutput",
    "11r Redigir (reserva)": "continueErrorOutput",
    "[SHADOW] Chamar pipeline V2": "continueRegularOutput",
}

RE_MARCADOR = re.compile(r"\{\{[A-Z_]+\}\}")
RE_ABRE_TRY = re.compile(r"\A(?:\s*//[^\n]*\n)*\s*try \{\n")
RE_FECHA_CATCH = re.compile(r"\n\} catch \(erro\) \{\n[\s\S]*\breturn \[\{\s*json:[\s\S]*\n\}\s*\Z")
RE_PROIBIDO_NO_CODE = re.compile(r"\brequire\s*\(|\$env\b")

failures = []


def check(cond, msg):
    if cond:
        print(f"OK   {msg}")
    else:
        print(f"FAIL {msg}")
        failures.append(msg)


def rotulo(texto):
    """Nome de no em ASCII para a mensagem (o console pode nao ser UTF-8)."""
    return ascii(texto)


# --- build -------------------------------------------------------------------
def rodar_build(node):
    try:
        resultado = subprocess.run(
            [node, str(BUILD)], cwd=ROOT, capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=LIMITE_SEGUNDOS,
        )
    except subprocess.TimeoutExpired:
        check(False, f"build passou de {LIMITE_SEGUNDOS}s")
        return False
    if resultado.returncode != 0:
        print(resultado.stdout[-2000:])
        print(resultado.stderr[-2000:])
    check(resultado.returncode == 0, f"node n8n/bia_v4/build.mjs sai com 0 (saiu {resultado.returncode})")
    return resultado.returncode == 0


def sem_comentarios(codigo):
    """Codigo sem linhas de comentario `//` (os cabecalhos dos modulos citam require e $env)."""
    return "\n".join(linha for linha in codigo.split("\n") if not linha.lstrip().startswith("//"))


TIPOS_DE_LLM = ("@n8n/n8n-nodes-langchain.chainLlm", "@n8n/n8n-nodes-langchain.agent")


def prompts_por_no(fluxo):
    """No de LLM -> (text, systemMessage) do JSON do workflow."""
    return {
        no["name"]: (no["parameters"].get("text"), (no["parameters"].get("options") or {}).get("systemMessage"))
        for no in fluxo.get("nodes", []) if no.get("type") in TIPOS_DE_LLM
    }


def codigos_por_no(fluxo):
    return {no["name"]: no["parameters"]["jsCode"] for no in fluxo.get("nodes", []) if no.get("type") == "n8n-nodes-base.code"}


def checar_estrutura(fluxo):
    """Nomes, marcadores e try/catch no JSON que o dono importa. Devolve os jsCode."""
    nomes = {no.get("name") for no in fluxo.get("nodes", [])}
    for nome in NOS_DO_BRIEF:
        check(nome in nomes, f"workflow tem o no {rotulo(nome)}")
    texto = json.dumps(fluxo, ensure_ascii=False)
    check(RE_MARCADOR.search(texto) is None, "nenhum marcador {{SITUACAO}}-style sobra no workflow")
    check("%%" not in texto, "nenhum placeholder %%...%% sobra no workflow")
    check("<!--" not in texto, "a linha 1 (comentario HTML) dos prompts foi descartada")
    codigos = list(codigos_por_no(fluxo).values())
    check(len(codigos) == 13, f"workflow tem os 13 Code nodes da V4 (achou {len(codigos)})")
    for codigo in codigos:
        cabeca = codigo.split("\n", 1)[0][:70]
        check(RE_ABRE_TRY.search(codigo) is not None, f"Code node abre com try {{ antes de qualquer codigo: {rotulo(cabeca)}")
        check(RE_FECHA_CATCH.search(codigo) is not None, f"Code node fecha com catch (erro) que devolve item: {rotulo(cabeca)}")
        check(RE_PROIBIDO_NO_CODE.search(sem_comentarios(codigo)) is None, f"Code node sem require/$env fora de comentario: {rotulo(cabeca)}")
        check("module.exports" not in codigo, f"Code node sem o trecho de exports dos modulos: {rotulo(cabeca)}")
    prompts = [valor for par in prompts_por_no(fluxo).values() for valor in par if valor]
    check(len(prompts) >= 6, f"workflow tem os prompts dos nos de LLM (achou {len(prompts)})")
    return codigos


EXECUTOR_HOSTIL = r"""
import { readFileSync } from 'node:fs';
const codigos = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const ERRO_COM_DADOS = new Error('falhou para ana@exemplo.com no 5511987654321');
const $execution = { id: 'teste-hostil', mode: 'test' };
function rodar(codigo, erro) {
  const explode = () => { throw erro; };
  const saida = new Function('$', '$input', '$execution', codigo)(explode, { first: explode, all: explode, last: explode }, $execution);
  const ok = Array.isArray(saida) && saida.length >= 1 && saida.every(
    (item) => item !== null && typeof item === 'object' && item.json !== null && typeof item.json === 'object' && !Array.isArray(item.json));
  return { ok, texto: JSON.stringify(saida), erro: ok && saida[0].json.falha ? saida[0].json.falha.erro : null };
}
const resultados = codigos.map((codigo) => {
  const cabeca = codigo.split('\n', 1)[0];
  try {
    const comDados = rodar(codigo, ERRO_COM_DADOS);
    const nulo = rodar(codigo, null);
    return { cabeca, ok: comDados.ok && nulo.ok, texto: comDados.texto, erro_com_dados: comDados.erro, erro_nulo: nulo.erro, detalhe: '' };
  } catch (erro) {
    return { cabeca, ok: false, detalhe: String(erro && erro.message ? erro.message : erro).slice(0, 200) };
  }
});
process.stdout.write(JSON.stringify(resultados));
"""


EXECUTOR_01 = r"""
import { readFileSync } from 'node:fs';
const { codigo, casos } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const resultados = casos.map((caso) => {
  const $ = (nome) => ({ first: () => ({ json: nome === '00 Entrada' ? { body: caso.body } : {} }) });
  const saida = new Function('$', '$input', '$execution', codigo)($, { first: () => ({ json: {} }) }, { id: 'teste' });
  const json = saida[0].json;
  return { caso: caso.nome, falha: json.falha || null, anterior: (json.historico_anterior || []).map((item) => item.texto), prompt: json.historico_prompt };
});
process.stdout.write(JSON.stringify(resultados));
"""


def historico(*itens):
    return [{"direction": direcao, "content": texto, "type": "text"} for direcao, texto in itens]


def checar_lote_fora_do_historico(node, codigo_01):
    """01 tira do {{HISTORICO}} os itens do cliente que compoem a mensagem atual, inclusive item
    com mais de 2000 caracteres (o historico guarda so o comeco dele; a mensagem guarda ate 4000)."""
    check(bool(codigo_01), "workflow tem o jsCode do 01 Normalizar entrada")
    if not codigo_01:
        return
    bia = "oi! eu sou a Bia, assistente virtual"
    longa = "quero levar minha familia " + "e conhecer o deserto " * 120  # ~2500 caracteres
    enorme = "inicio da mensagem " + "x" * 5000
    base = {"conversation_id": 7, "whatsapp": "5511900000000", "na_fila_humana": False}
    casos = [
        {"nome": "lote de dois itens", "body": {**base, "mensagem": "quero ir pro atacama\nem marco",
            "historico": historico(("outbound", bia), ("inbound", "quero ir pro atacama"), ("inbound", "em marco"))}},
        {"nome": "item com mais de 2000", "body": {**base, "mensagem": longa,
            "historico": historico(("outbound", bia), ("inbound", longa))}},
        {"nome": "mensagem antiga sem resposta fica", "body": {**base, "mensagem": "novo",
            "historico": historico(("outbound", bia), ("inbound", "sim"), ("inbound", "novo"))}},
        {"nome": "mensagem cortada no comeco", "body": {**base, "mensagem": enorme,
            "historico": historico(("outbound", bia), ("inbound", enorme))}},
    ]
    with tempfile.TemporaryDirectory() as pasta:
        executor = pathlib.Path(pasta) / "executor_01.mjs"
        entrada = pathlib.Path(pasta) / "casos.json"
        executor.write_text(EXECUTOR_01, encoding="utf-8")
        entrada.write_text(json.dumps({"codigo": codigo_01, "casos": casos}), encoding="utf-8")
        resultado = subprocess.run(
            [node, str(executor), str(entrada)], capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=LIMITE_SEGUNDOS,
        )
    check(resultado.returncode == 0, f"executor do 01 rodou ({resultado.stderr[-300:]})")
    if resultado.returncode != 0:
        return
    por_caso = {item["caso"]: item for item in json.loads(resultado.stdout)}
    for item in por_caso.values():
        check(item["falha"] is None, f"01 nao caiu no catch em '{item['caso']}': {item['falha']}")
    check(por_caso["lote de dois itens"]["anterior"] == [bia], "lote de dois itens sai inteiro do historico")
    check(por_caso["item com mais de 2000"]["anterior"] == [bia],
          "item do lote com mais de 2000 caracteres sai do historico (comparado pelo corte do historico)")
    check(longa[:60] not in por_caso["item com mais de 2000"]["prompt"], "mensagem longa nao aparece duplicada no {{HISTORICO}}")
    check(por_caso["mensagem antiga sem resposta fica"]["anterior"] == [bia, "sim"],
          "mensagem do cliente que ficou sem resposta antes do lote continua no historico")
    check(por_caso["mensagem cortada no comeco"]["anterior"][-1].startswith("inicio da mensagem"),
          "mensagem acima de 4000 (perdeu o comeco) mantem o comeco no historico")


def checar_catch_por_execucao(node, codigos):
    """Roda cada jsCode com `$`/`$input` que explodem: o catch devolve [{json}], mascara e-mail e
    numero longo da mensagem e transforma erro nulo em 'erro sem mensagem'."""
    with tempfile.TemporaryDirectory() as pasta:
        executor = pathlib.Path(pasta) / "executor.mjs"
        entrada = pathlib.Path(pasta) / "codigos.json"
        executor.write_text(EXECUTOR_HOSTIL, encoding="utf-8")
        entrada.write_text(json.dumps(codigos), encoding="utf-8")
        resultado = subprocess.run(
            [node, str(executor), str(entrada)], capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=LIMITE_SEGUNDOS,
        )
    check(resultado.returncode == 0, f"executor hostil rodou (saida {resultado.returncode}: {resultado.stderr[-300:]})")
    if resultado.returncode != 0:
        return
    for item in json.loads(resultado.stdout):
        cabeca = rotulo(item["cabeca"][:70])
        check(item["ok"], f"Code node devolve [{{json}}] mesmo com tudo falhando: {cabeca} {item['detalhe']}")
        if not item["ok"]:
            continue
        check("ana@exemplo.com" not in item["texto"] and "5511987654321" not in item["texto"],
              f"catch nao vaza e-mail nem numero longo da excecao: {cabeca}")
        if item["erro_com_dados"] is not None:
            check("<email>" in item["erro_com_dados"] and "<numero>" in item["erro_com_dados"], f"falha.erro sai mascarado: {cabeca}")
            check(item["erro_nulo"] == "erro sem mensagem", f"erro nulo vira 'erro sem mensagem': {cabeca} ({item['erro_nulo']!r})")


# --- JSON validado -----------------------------------------------------------
def nos_por_nome(workflow):
    return {no.get("name"): no for no in workflow.get("nodes", []) if isinstance(no, dict)}


def checar_credenciais(workflow):
    """O JSON importado na UI ja vem ligado as credenciais da instancia (id + nome)."""
    usadas = set()
    for no in workflow.get("nodes", []):
        for tipo, credencial in (no.get("credentials") or {}).items():
            nome = credencial.get("name")
            usadas.add(nome)
            check(CREDENCIAIS.get(nome) == (tipo, credencial.get("id")),
                  f"{rotulo(no.get('name'))}: credencial {tipo} '{nome}' com o id da instancia")
    check(usadas == set(CREDENCIAIS), f"usa exatamente as 4 credenciais do plano (usou {sorted(usadas)})")
    por_no = {no.get("name"): no.get("credentials") or {} for no in workflow.get("nodes", [])}
    check(por_no.get("08 Executar handoff", {}).get("httpHeaderAuth", {}).get("id") == "MBfZqF9htmi18keV",
          "handoff usa BNA n8n Internal Webhook Auth")
    check(por_no.get("[SHADOW] Chamar pipeline V2", {}).get("httpHeaderAuth", {}).get("id") == "UAICtc5lz3DuKZEw",
          "sombra V2 usa Header Auth account")


def checar_linter(caminho):
    resultado = subprocess.run(
        [sys.executable, str(LINTER), "--json", str(caminho)], cwd=ROOT, capture_output=True,
        text=True, encoding="utf-8", errors="replace", timeout=LIMITE_SEGUNDOS,
    )
    try:
        relatorio = json.loads(resultado.stdout)
    except json.JSONDecodeError:
        check(False, f"linter devolveu JSON legivel (saida {resultado.returncode})")
        return
    erros = [a for a in relatorio["achados"] if a["severidade"] == "ERROR"]
    avisos = [a for a in relatorio["achados"] if a["severidade"] == "WARN"]
    for achado in erros:
        print(f"     ERROR {achado['regra']} [{achado['no']}] {achado['caminho']}")
    check(not erros and resultado.returncode == 0, f"linter: zero ERROR em {caminho.name} (achou {len(erros)})")
    print(f"INFO linter: {len(avisos)} WARN em {caminho.name}")


def checar_configuracao(workflow):
    nos = nos_por_nome(workflow)
    for nome in NOS_DO_BRIEF:
        check(nome in nos, f"JSON validado tem o no {rotulo(nome)}")
    for nome, (tipo, versao) in TIPOS_DO_BRIEF.items():
        no = nos.get(nome, {})
        check(no.get("type") == tipo and float(no.get("typeVersion", 0)) == versao,
              f"{rotulo(nome)} e {tipo} {versao}")
    for nome, modo in ON_ERROR_DO_BRIEF.items():
        check(nos.get(nome, {}).get("onError") == modo, f"{rotulo(nome)} tem onError {modo}")

    settings = workflow.get("settings") or {}
    check(settings.get("errorWorkflow") == ID_INCIDENTES, "settings.errorWorkflow = BIA - Incidentes")
    check(settings.get("executionTimeout") == 150, "settings.executionTimeout = 150")
    check(settings.get("saveDataErrorExecution") == "all", "settings.saveDataErrorExecution = all")

    gatilho = nos.get("00 Entrada", {}).get("parameters", {})
    check(gatilho.get("path") == "agent-bia-v4" and gatilho.get("httpMethod") == "POST",
          "webhook POST no path agent-bia-v4 (a virada troca para agent-bia)")
    check(gatilho.get("responseMode") == "responseNode", "webhook responde pelo Respond node")
    check(gatilho.get("authentication", "none") == "none", "webhook sem autenticacao (o Conversas nao manda header)")

    agente = nos.get("11 Bia — Redigir", {})
    check(agente.get("parameters", {}).get("needsFallback") is True, "agente com needsFallback = true")
    modelos = [
        origem for origem, saidas in workflow.get("connections", {}).items()
        for ligacao in (saidas.get("ai_languageModel") or [])
        for alvo in (ligacao or []) if alvo.get("node") == "11 Bia — Redigir"
    ]
    check(len(modelos) == 2, f"agente recebe DOIS modelos (principal + reserva), achou {len(modelos)}")

    incidentes = [no for no in nos.values() if no.get("type") == "n8n-nodes-base.executeWorkflow"]
    check(len(incidentes) >= 6, f"ramos de erro chamam o workflow de incidentes (achou {len(incidentes)} nos)")
    for no in incidentes:
        parametros = no.get("parameters", {})
        alvo = (parametros.get("workflowId") or {}).get("value")
        espera = (parametros.get("options") or {}).get("waitForSubWorkflow")
        check(alvo == ID_INCIDENTES and espera is False and no.get("onError") == "continueRegularOutput",
              f"{rotulo(no.get('name'))} chama {ID_INCIDENTES} sem esperar e com continueRegularOutput")


def checar_sincronia(validado, construido):
    """O export tirado do n8n tem os mesmos jsCode e prompts do build atual, no por no."""
    check(codigos_por_no(validado) == codigos_por_no(construido),
          "jsCode do export do n8n = build atual (se falhar: rode o build, reimporte no n8n e exporte de novo)")
    check(prompts_por_no(validado) == prompts_por_no(construido),
          "prompts do export do n8n = build atual (se falhar: rode o build, reimporte no n8n e exporte de novo)")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="backslashreplace")
    node = shutil.which("node")
    construido = None
    if node is None:
        print("AVISO: 'node' nao encontrado no PATH - o dist (gitignored) nao pode ser gerado: build, "
              "estrutura e execucao dos Code nodes NAO testados (SKIP).")
    elif rodar_build(node):
        # JSON do build: o arquivo que o dono importa na UI do n8n.
        check(CONSTRUIDO.is_file(), "build gerou n8n/bia_v4/dist/bia_v4.workflow.json")
        if CONSTRUIDO.is_file():
            construido = json.loads(CONSTRUIDO.read_text(encoding="utf-8"))
            check(construido.get("name") == "BIA V4 — Atendimento" and construido.get("active") is False,
                  "JSON exportado: nome 'BIA V4 - Atendimento' e active=false")
            codigos = checar_estrutura(construido)
            checar_catch_por_execucao(node, codigos)
            checar_lote_fora_do_historico(node, codigos_por_no(construido).get("01 Normalizar entrada"))
            checar_linter(CONSTRUIDO)
            checar_configuracao(construido)
            checar_credenciais(construido)

    # JSON validado: export tirado do n8n DEPOIS da importacao (nao e copia do build).
    if not VALIDADO.is_file():
        print("SKIP JSON validado ausente: e o export tirado do n8n DEPOIS de importar dist/bia_v4.workflow.json "
              "na UI; salve-o em dist/bia_v4.validated.json e rode de novo (o teste compara com o build).")
    else:
        bruto = json.loads(VALIDADO.read_text(encoding="utf-8"))
        validado = bruto.get("workflow") or bruto.get("data") or bruto
        checar_linter(VALIDADO)
        checar_configuracao(validado)
        if any(no.get("credentials") for no in validado.get("nodes", [])):
            checar_credenciais(validado)
        else:
            print("INFO export sem o campo credentials (o MCP nao o devolve): conferir as 4 credenciais na UI.")
        if construido is not None:
            checar_sincronia(validado, construido)

    print()
    if failures:
        print(f"{len(failures)} falha(s).")
        return 1
    print("Todas as verificacoes passaram.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
