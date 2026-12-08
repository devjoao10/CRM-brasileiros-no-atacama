"""
BIA-RESILIENCIA-01 - linter deterministico de exports JSON de workflows do n8n
(`scripts/n8n_workflow_lint.py`).

Trava os anti-padroes que derrubaram a agente Bia (WhatsApp) na Black Friday de
2026. Evidencias: docs/wps/BIA_RESILIENCIA_01_EVIDENCIAS.md (RC1..RC7). Cada
regra tem teste POSITIVO (o anti-padrao e acusado) e NEGATIVO (a forma correta
passa). Todas as fixtures sao sinteticas e inline: nenhum dado real, nenhuma PII.

OS CASOS QUE REALMENTE SEPARAM IMPLEMENTACAO CERTA DE ERRADA:

1. DESCARTADO NAO CONTA (grupo C). `disabled: true` vale para TODAS as regras,
   inclusive para a pergunta "o workflow tem webhook?": webhook desligado nao
   aciona N8N005 nem N8N007.

2. FRONTEIRAS EXATAS. 20000 caracteres de systemMessage NAO acusa e 20001 acusa;
   typeVersion 2.1 passa e 2.0 nao; texto fixo de 19 caracteres no Set passa e de
   20 acusa; 24 caracteres no Code passa e 25 acusa.

3. EXPRESSAO NAO E TEXTO FIXO (N8N004). Valor do Set que comeca com `=` e
   expressao. No Code, so e atribuicao quando `output` esta do lado esquerdo E o
   literal esta em posicao de VALOR (ramos do ternario, `||`, `??`, a direita de
   `&&`, concatenacao, entre parenteses). NAO acusam: comparacao (`===`, `==`,
   `!==`), arrow function, comentario, nome parecido (`outputs`, `saida_output`),
   literal que e CONDICAO do ternario ou lado de uma comparacao, e literal que e
   ARGUMENTO de funcao. Acusam: `output = !ok ? '...' : ''`, `output = f(x) ? '...' : ''`,
   `output = falhou && '...'`.

4. PLACEHOLDER NAO E CHAVE DE JS (N8N003). `{total_dias}` e placeholder; mas
   `={{ JSON.stringify({total_dias}) }}` e shorthand de objeto dentro de uma
   expressao e NAO e. E `{"a":{"b":{total_dias}}}` (JSON compacto, o placeholder
   colado nas chaves de fechamento) continua sendo placeholder.

5. SOBREPOSICAO REAL DO INCIDENTE (RC2/RC4). A expressao `$fromAI(...)` colada em
   `valueProvider` acende N8N001 (tem `$fromAI(`) E N8N002 (valueProvider invalido)
   no MESMO item - sao duas causas distintas e as duas devem aparecer.

6. IDENTIDADE DE FLAG (N8N008). `pronto_para_humano_confirmado` e OUTRO campo
   (decidido por codigo) e NAO acusa; so a flag exata, com fronteira de
   identificador.

INTERPRETACOES FIXADAS AQUI (a especificacao deixa em aberto; ver o cabecalho do
script):
- `placeholderDefinitions.values[]` so aceita `type: number` (N8N003). No n8n, tudo
  que nao e string/number/boolean/json - `not specified`, e a AUSENCIA de `type` -
  vira schema string, e o modelo que manda numero derruba o agente (decisao do
  coordenador, rodada de correcao 1). Campo de texto de proposito (ex.: a lista
  "5,8") usa `lint-allow:N8N003` em `notes` do no.
- nome "numerico" com fronteira de identificador: `idade_crianca`, `idade` e
  `idadeCrianca` entram; `idades_criancas` (texto) nao.
- item de parametersBody/Query/Headers SEM `valueProvider` e ignorado por N8N002
  e N8N003 (o n8n aplica o default; so se acusa valor explicito).
- um achado por string/parametro/atribuicao ofensora (nao um por no).
- caminho passado EXPLICITAMENTE na CLI que nao e workflow vira N8N000 (exit 1); so o
  JSON achado numa varredura de diretorio (ex.: MANIFEST.json) vira "ignorado".

FONTE 100% ASCII, e os rotulos tambem: com stdout redirecionado o Windows usa a
codepage local e um unico caractere fora dela levantaria UnicodeEncodeError dentro
do `check`. Todo dado dinamico entra nos rotulos por `ascii()`.

Roda standalone:  python tests/test_n8n_workflow_lint.py
"""
import ast
import contextlib
import copy
import importlib.util
import io
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCRIPT_PATH = ROOT / "scripts" / "n8n_workflow_lint.py"

failures = []
executados = []


def check(cond, msg):
    executados.append(msg)
    if cond:
        print(f"OK   {msg}")
    else:
        print(f"FAIL {msg}")
        failures.append(msg)


# Carrega o script sob teste por CAMINHO DE ARQUIVO (`scripts/` nao e pacote), e
# o registra em sys.modules antes de executar: o dataclass do modulo resolve
# anotacoes por `sys.modules[cls.__module__]`.
try:
    _spec = importlib.util.spec_from_file_location("n8n_workflow_lint", str(SCRIPT_PATH))
    lint = importlib.util.module_from_spec(_spec)
    sys.modules["n8n_workflow_lint"] = lint
    _spec.loader.exec_module(lint)
except Exception as exc:  # RED: o script ainda nao existe / nao importa
    check(False, f"A00 scripts/n8n_workflow_lint.py importavel ({type(exc).__name__}: {ascii(str(exc))})")
    print(f"\n{len(failures)} verificacao(oes) falharam.")
    sys.exit(1)


# === FIXTURES SINTETICAS ====================================================
TOOL_HTTP = "@n8n/n8n-nodes-langchain.toolHttpRequest"
AGENT = "@n8n/n8n-nodes-langchain.agent"
MEMORIA = "@n8n/n8n-nodes-langchain.memoryBufferWindow"
CHAIN_LLM = "@n8n/n8n-nodes-langchain.chainLlm"
TOOL_WORKFLOW = "@n8n/n8n-nodes-langchain.toolWorkflow"
WEBHOOK = "n8n-nodes-base.webhook"
SET = "n8n-nodes-base.set"
CODE = "n8n-nodes-base.code"
IF = "n8n-nodes-base.if"
SWITCH = "n8n-nodes-base.switch"
HTTP = "n8n-nodes-base.httpRequest"

TEXTO_FIXO = "Nao consegui concluir sua solicitacao agora."  # 44 caracteres


def no(nome, tipo, parametros=None, versao=1, **extra):
    d = {
        "id": "id-" + nome,
        "name": nome,
        "type": tipo,
        "typeVersion": versao,
        "position": [0, 0],
        "parameters": parametros if parametros is not None else {},
    }
    d.update(extra)
    return d


def wf(*nos, settings=None, conexoes=None):
    """Workflow sintetico. Por padrao COM errorWorkflow, para que os testes de
    outras regras nao herdem ruido de N8N007."""
    return {
        "name": "WF sintetico",
        "nodes": list(nos),
        "connections": conexoes if conexoes is not None else {},
        "settings": settings if settings is not None else {"errorWorkflow": "wf-erros-1"},
    }


def tool(nome, **parametros):
    return no(nome, TOOL_HTTP, parametros, 1.1)


def webhook(nome="Webhook Mensagem", **extra):
    return no(nome, WEBHOOK, {"httpMethod": "POST", "path": "agent-teste"}, 2, **extra)


def set_no(nome, atribuicoes, **extra):
    itens = [
        {"id": f"a{i}", "name": n, "value": v, "type": "string"}
        for i, (n, v) in enumerate(atribuicoes)
    ]
    return no(nome, SET, {"assignments": {"assignments": itens}, "options": {}}, 3.4, **extra)


def code_no(nome, js, **extra):
    return no(nome, CODE, {"jsCode": js}, 2, **extra)


def agente(nome="Agente Bia", versao=3.1, fallback=True, system_message=None, **extra):
    parametros = {}
    if fallback is not None:
        parametros["needsFallback"] = fallback
    if system_message is not None:
        parametros["options"] = {"systemMessage": system_message}
    return no(nome, AGENT, parametros, versao, **extra)


def if_no(nome, esquerda, direita="true", **extra):
    cond = {
        "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "strict", "version": 3},
        "conditions": [{
            "id": "c1", "leftValue": esquerda, "rightValue": direita,
            "operator": {"type": "string", "operation": "equals"},
        }],
        "combinator": "and",
    }
    return no(nome, IF, {"conditions": cond, "options": {}}, 2.3, **extra)


def achados(w, regra=None):
    return [a for a in lint.lint_workflow(w) if regra is None or a.regra == regra]


def ids(w):
    return sorted({a.regra for a in lint.lint_workflow(w)})


def espera(rotulo, w, regra, n, severidade=None, nome_no=None, caminho=None):
    """Confere quantidade (e, se pedido, severidade/no/caminho do 1o achado)."""
    r = achados(w, regra)
    check(len(r) == n, f"{rotulo}: {n} achado(s) {regra} (obtido={len(r)})")
    if n and r:
        if severidade is not None:
            check(r[0].severidade == severidade, f"{rotulo}: severidade {severidade} (obtido={ascii(r[0].severidade)})")
        if nome_no is not None:
            check(r[0].no == nome_no, f"{rotulo}: no {ascii(nome_no)} (obtido={ascii(r[0].no)})")
        if caminho is not None:
            check(r[0].caminho == caminho, f"{rotulo}: caminho {ascii(caminho)} (obtido={ascii(r[0].caminho)})")
    return r


def desligado(n):
    """Copia do no marcada como disabled."""
    c = copy.deepcopy(n)
    c["disabled"] = True
    return c


# === GRUPO A - ENTRADA, FORMATOS E ROBUSTEZ =================================
print("=== BIA-RESILIENCIA-01 - linter de workflows n8n (scripts/n8n_workflow_lint.py) ===\n")
print("--- A: entrada e formatos ---")

check(lint.lint_workflow({"nodes": [], "connections": {}}) == [], "A01 workflow vazio nao gera achados")
check(lint.lint_workflow({}) == [], "A02 mapa sem `nodes` nao gera achados nem levanta excecao")

_base = wf(tool("T", url="http://x/api"))
check(lint.extrair_workflow(_base) is _base, "A03 topo com `nodes` e o proprio workflow")
check(lint.extrair_workflow({"data": _base}) is _base, "A04 `{data: workflow}` e desembrulhado")
check(lint.extrair_workflow({"workflow": _base}) is _base, "A05 `{workflow: workflow}` e desembrulhado")
check(lint.extrair_workflow({"arquivos": [], "fonte": "x"}) is None, "A06 JSON sem `nodes` (ex.: MANIFEST) nao e workflow")
check(lint.extrair_workflow([_base]) is None, "A07 lista no topo nao e workflow")
check(lint.extrair_workflow("texto") is None, "A08 string no topo nao e workflow")
check(lint.extrair_workflow({"data": {"arquivos": []}}) is None, "A09 `{data: ...}` sem `nodes` dentro nao e workflow")
check(lint.extrair_workflow({"data": [_base]}) is None, "A10 `{data: [..]}` (lista) nao e workflow")
check(lint.extrair_workflow({"nodes": "nao-e-lista"}) is None, "A11 `nodes` que nao e lista nao e workflow")

_sujo = {
    "nodes": [
        None,
        "texto",
        42,
        {"name": "Sem tipo"},
        {"name": "Sem parametros", "type": TOOL_HTTP},
        {"name": "Parametros nulos", "type": TOOL_HTTP, "parameters": None},
        {"name": "Parametros lista", "type": AGENT, "parameters": []},
        {"name": "Opcoes nulas", "type": AGENT, "typeVersion": "x", "parameters": {"options": None, "needsFallback": True}},
        {"name": "Values nulo", "type": TOOL_HTTP, "parameters": {"parametersBody": {"values": None}, "placeholderDefinitions": None}},
        {"name": "Item nao-dict", "type": TOOL_HTTP, "parameters": {"parametersBody": {"values": ["x", None, 3]}}},
    ],
    "connections": None,
    "settings": None,
}
try:
    _r = lint.lint_workflow(_sujo)
    check(True, "A12 estrutura suja (nos nao-dict, parameters nulo, settings nulo) nao levanta excecao")
    check(all(isinstance(a, lint.Achado) for a in _r), "A13 tudo que lint_workflow devolve e Achado")
except Exception as exc:  # noqa: BLE001 - o teste existe para pegar qualquer excecao
    check(False, f"A12 estrutura suja nao levanta excecao ({type(exc).__name__}: {ascii(str(exc))})")

check(lint.LLM_FLAGS == {"pronto_para_humano"}, f"A14 LLM_FLAGS e exatamente {{pronto_para_humano}} (obtido={ascii(lint.LLM_FLAGS)})")

# Determinismo: mesma entrada, mesma saida, mesma ordem.
_det = wf(
    webhook(),
    if_no("Pronto?", "={{ $json.body.pronto_para_humano }}"),
    tool("Tool B", parametersBody={"values": [{"name": "x", "valueProvider": "={{ $fromAI('x') }}"}]}),
    settings={},
)
check(lint.lint_workflow(_det) == lint.lint_workflow(copy.deepcopy(_det)), "A15 lint_workflow e deterministico (duas chamadas, mesmos achados na mesma ordem)")
_ordem = [(a.no, a.regra) for a in lint.lint_workflow(_det)]
check(_ordem[0] == (None, "N8N007"), f"A16 achado de nivel workflow (sem no) vem primeiro (obtido={ascii(_ordem[0])})")
_nos_ordem = [n for n, _ in _ordem if n is not None]
check(_nos_ordem == ["Pronto?", "Tool B", "Tool B"],
      f"A17 achados de no seguem a ordem dos nos no export, nao a ordem alfabetica das regras (obtido={ascii(_nos_ordem)})")

_sem_nome = {"nodes": [{"type": TOOL_HTTP, "typeVersion": 1.1, "parameters": {"url": "={{ $fromAI('a') }}"}}]}
check([a.no for a in lint.lint_workflow(_sem_nome)] == ["<sem nome>"], "A18 no sem `name` ainda e acusado e aparece como <sem nome>")

# Formato real do export via MCP: {_export, workflow: {..., nodes, activeVersion: {nodes}}, triggerInfo}.
# A copia em activeVersion.nodes e a mesma lista de nos: nao pode dobrar os achados.
_base_erro = wf(tool("Tool Adicionar Nota", url="={{ $fromAI('texto', 'x') }}"))
_embrulho_real = {
    "_export": {"fonte": "sintetico"},
    "workflow": dict(_base_erro, activeVersion={"nodes": copy.deepcopy(_base_erro["nodes"]), "connections": {}}),
    "triggerInfo": "sintetico",
}
_extraido = lint.extrair_workflow(_embrulho_real)
check(_extraido is _embrulho_real["workflow"], "A19 export no formato do MCP (_export + workflow + triggerInfo) entrega o objeto `workflow`")
check([a.regra for a in lint.lint_workflow(_extraido)] == ["N8N001"], "A20 a copia em activeVersion.nodes nao dobra os achados")


# === GRUPO B1 - N8N001: $fromAI( em toolHttpRequest =========================
print("\n--- N8N001: $fromAI( em toolHttpRequest ---")
_nota = tool(
    "Tool Adicionar Nota",
    method="PUT",
    url="http://crm.interno/api/leads/{lead_id}/anotacoes",
    sendQuery=True,
    parametersQuery={"values": [
        {"name": "texto", "valueProvider": "fieldValue",
         "value": "={{ $fromAI('texto', 'Resumo da conversa', 'string') }}"},
    ]},
    placeholderDefinitions={"values": [{"name": "lead_id", "description": "ID do lead", "type": "number"}]},
)
espera("N8N001-01 $fromAI em fieldValue de parametersQuery", wf(_nota), "N8N001", 1,
       "ERROR", "Tool Adicionar Nota", "parameters.parametersQuery.values[0].value")

_corpo = tool(
    "Tool Enviar",
    sendBody=True,
    parametersBody={"values": [
        {"name": "whatsapp", "valueProvider": "fieldValue", "value": "={{ $json.whatsapp }}"},
        {"name": "pronto_para_humano", "valueProvider": "fieldValue",
         "value": "={{ $fromAI('pronto_para_humano', 'handoff', 'boolean', false) ? 'true' : 'false' }}"},
    ]},
)
espera("N8N001-02 $fromAI em fieldValue de parametersBody", wf(_corpo), "N8N001", 1,
       "ERROR", "Tool Enviar", "parameters.parametersBody.values[1].value")

espera("N8N001-03 $fromAI na url", wf(tool("T", url="={{ $fromAI('u', 'x') }}")), "N8N001", 1,
       caminho="parameters.url")
espera("N8N001-04 $fromAI em jsonBody", wf(tool("T", specifyBody="json", jsonBody="={{ JSON.stringify({a: $fromAI('a', 'x')}) }}")),
       "N8N001", 1, caminho="parameters.jsonBody")
espera("N8N001-05 $fromAI em string aninhada fundo (qualquer string de parameters)",
       wf(tool("T", extra={"nivel1": [{"nivel2": {"texto": "x $fromAI('q') y"}}]})), "N8N001", 1,
       caminho="parameters.extra.nivel1[0].nivel2.texto")
espera("N8N001-06 duas strings ofensoras = dois achados (um por string)",
       wf(tool("T", url="={{ $fromAI('a') }}", jsonBody="={{ $fromAI('b') }}")), "N8N001", 2)
espera("N8N001-07 variante `$fromAI (` com espaco tambem acusa", wf(tool("T", url="={{ $fromAI ('a') }}")), "N8N001", 1)
espera("N8N001-08 variante `$fromai(` minuscula tambem acusa", wf(tool("T", url="={{ $fromai('a') }}")), "N8N001", 1)
espera("N8N001-08b chave de parameters que nao e identificador vira caminho com colchetes",
       wf(tool("T", **{"x y": "={{ $fromAI('a') }}"})), "N8N001", 1, caminho='parameters["x y"]')

# negativos
espera("N8N001-09 tool sem $fromAI (fieldValue com expressao comum)",
       wf(tool("T", parametersBody={"values": [{"name": "w", "valueProvider": "fieldValue", "value": "={{ $json.w }}"}]})),
       "N8N001", 0)
espera("N8N001-10 modelOptional sem $fromAI", wf(tool("T", parametersBody={"values": [{"name": "nome", "valueProvider": "modelOptional"}]})), "N8N001", 0)
espera("N8N001-11 texto que cita fromAI sem `$` e sem parenteses nao acusa",
       wf(tool("T", toolDescription="Nao use fromAI aqui; preencha por codigo.")), "N8N001", 0)
for _tipo, _rotulo in ((HTTP, "httpRequest comum"), (SET, "set"), (AGENT, "agent"), (TOOL_WORKFLOW, "toolWorkflow"), (CODE, "code")):
    espera(f"N8N001-12 $fromAI( em no {_rotulo} NAO acusa (regra e so de toolHttpRequest)",
           wf(no("Outro", _tipo, {"x": "={{ $fromAI('a') }}"})), "N8N001", 0)


# === GRUPO B2 - N8N002: valueProvider invalido ==============================
print("\n--- N8N002: valueProvider invalido ---")
_prod = tool(
    "Tool Enviar ao Gerenciador",
    sendBody=True,
    parametersBody={"values": [
        {"name": "total_dias", "valueProvider": "={{ $fromAI('total_dias', 'dias', 'number', -1) }}"},
        {"name": "nome", "valueProvider": "modelOptional"},
        {"name": "whatsapp", "valueProvider": "fieldValue", "value": "={{ $json.whatsapp }}"},
        {"name": "email", "valueProvider": "modelRequired"},
    ]},
)
espera("N8N002-01 expressao colada em valueProvider (so o item invalido acusa)", wf(_prod), "N8N002", 1,
       "ERROR", "Tool Enviar ao Gerenciador", "parameters.parametersBody.values[0].valueProvider")
_msg = achados(wf(_prod), "N8N002")[0].mensagem
check("$fromAI(" in _msg, f"N8N002-02 a mensagem mostra o valor invalido encontrado (obtido={ascii(_msg[:120])})")
check(ids(wf(_prod)) == ["N8N001", "N8N002"], f"N8N002-03 SOBREPOSICAO: a mesma expressao acende N8N001 e N8N002 (obtido={ascii(ids(wf(_prod)))})")

for _secao in ("parametersBody", "parametersQuery", "parametersHeaders"):
    for _invalido in ("model", "FieldValue", "field", "=fieldValue", ""):
        _t = tool("T", **{_secao: {"values": [{"name": "campo", "valueProvider": _invalido, "value": "x"}]}})
        espera(f"N8N002-04 {_secao} com valueProvider {ascii(_invalido)}", wf(_t), "N8N002", 1,
               caminho=f"parameters.{_secao}.values[0].valueProvider")
    _t = tool("T", **{_secao: {"values": [
        {"name": "a", "valueProvider": "fieldValue", "value": "x"},
        {"name": "b", "valueProvider": "modelRequired"},
        {"name": "c", "valueProvider": "modelOptional"},
    ]}})
    espera(f"N8N002-05 {_secao} com os tres valueProvider validos", wf(_t), "N8N002", 0)

espera("N8N002-06 valueProvider nulo ou nao-string e invalido",
       wf(tool("T", parametersBody={"values": [{"name": "a", "valueProvider": None}, {"name": "b", "valueProvider": 7}]})),
       "N8N002", 2)
espera("N8N002-07 item SEM valueProvider nao acusa (o n8n aplica o default)",
       wf(tool("T", parametersBody={"values": [{"name": "a", "value": "x"}]})), "N8N002", 0)
espera("N8N002-08 outro tipo de no com valueProvider invalido nao acusa",
       wf(no("H", HTTP, {"parametersBody": {"values": [{"name": "a", "valueProvider": "=x"}]}})), "N8N002", 0)


# === GRUPO B3 - N8N003: parametro numerico sem tipo number ==================
print("\n--- N8N003: parametro numerico sem type number ---")
_NUMERICOS = ["num_viajantes", "num_criancas", "total_dias", "qtd_adultos", "qtd", "quantidade_noites",
              "quantidade", "idade_crianca", "idade", "qtdAdultos", "quantidadeNoites", "idadeCrianca", "idade2",
              "lead_id"]
# `idades_criancas` e uma coluna de TEXTO ("5,8"): a fronteira de identificador a deixa de fora.
_NAO_NUMERICOS = ["nome", "email", "whatsapp", "destinos", "numero", "num", "numero_whatsapp",
                  "dias_total", "crm_lead_id", "lead_id_externo", "id_lead", "contexto_conversa",
                  "idades_criancas", "idades", "quantidades", "qtdx"]


def tool_modelo(nome_param, provedor="modelOptional", secao="parametersBody", defs=None):
    p = {secao: {"values": [{"name": nome_param, "valueProvider": provedor}]}}
    if defs is not None:
        p["placeholderDefinitions"] = {"values": defs}
    return tool("Tool Modelo", **p)


for _n in _NUMERICOS:
    espera(f"N8N003-01 parametersBody modelOptional {_n} sem placeholderDefinitions", wf(tool_modelo(_n)), "N8N003", 1, "ERROR", "Tool Modelo")
for _n in _NAO_NUMERICOS:
    espera(f"N8N003-02 nome nao numerico {_n} nao acusa", wf(tool_modelo(_n)), "N8N003", 0)

for _secao in ("parametersBody", "parametersQuery", "parametersHeaders"):
    for _prov in ("modelRequired", "modelOptional"):
        espera(f"N8N003-03 {_secao} {_prov} num_viajantes", wf(tool_modelo("num_viajantes", _prov, _secao)), "N8N003", 1,
               caminho=f"parameters.{_secao}.values[0]")
espera("N8N003-04 fieldValue com nome numerico NAO e preenchido pelo modelo: nao acusa",
       wf(tool("T", parametersBody={"values": [{"name": "num_viajantes", "valueProvider": "fieldValue", "value": "3"}]})), "N8N003", 0)
espera("N8N003-05 item sem valueProvider nao acusa (ignorado, como em N8N002)",
       wf(tool("T", parametersBody={"values": [{"name": "num_viajantes"}]})), "N8N003", 0)
_msg3 = achados(wf(tool_modelo("num_viajantes")), "N8N003")[0].mensagem
check("num_viajantes" in _msg3, f"N8N003-06 a mensagem nomeia o parametro (obtido={ascii(_msg3[:120])})")
check("type: number" in _msg3 and "lint-allow:N8N003" in _msg3,
      f"N8N003-06b a mensagem manda declarar `type: number` e cita o escape lint-allow:N8N003 (obtido={ascii(_msg3[-200:])})")
check("(ou `not specified`)" not in _msg3 and "ou not specified" not in _msg3,
      "N8N003-06c a mensagem NAO sugere mais `not specified` como saida")

# tipo declarado em placeholderDefinitions: so `number` salva. `not specified` e a ausencia
# de `type` viram z.string() no n8n (makeParameterZodSchema), logo o numero do modelo quebra.
_def = lambda **kw: [dict({"name": "num_viajantes", "description": "qtd"}, **kw)]  # noqa: E731
espera("N8N003-07 type number declarado: passa", wf(tool_modelo("num_viajantes", defs=_def(type="number"))), "N8N003", 0)
espera("N8N003-08 type `not specified` declarado: ACUSA (vira string no n8n)",
       wf(tool_modelo("num_viajantes", defs=_def(type="not specified"))), "N8N003", 1)
espera("N8N003-09 entrada sem a chave `type` (= not specified = string): ACUSA",
       wf(tool_modelo("num_viajantes", defs=_def())), "N8N003", 1)
espera("N8N003-09b entrada com type nulo: ACUSA", wf(tool_modelo("num_viajantes", defs=_def(type=None))), "N8N003", 1)
espera("N8N003-10 type string declarado: acusa", wf(tool_modelo("num_viajantes", defs=_def(type="string"))), "N8N003", 1)
espera("N8N003-11 type boolean declarado: acusa", wf(tool_modelo("num_viajantes", defs=_def(type="boolean"))), "N8N003", 1)
espera("N8N003-12 entrada de OUTRO parametro nao cobre este: acusa",
       wf(tool_modelo("num_viajantes", defs=[{"name": "total_dias", "type": "number"}])), "N8N003", 1)
espera("N8N003-13 placeholderDefinitions vazio: acusa", wf(tool_modelo("num_viajantes", defs=[])), "N8N003", 1)

# placeholders {nome} na URL e no corpo
_pu = tool("Tool Url", url="http://crm.interno/api/leads/{lead_id}/anotacoes")
espera("N8N003-14 placeholder {lead_id} na url sem definicao", wf(_pu), "N8N003", 1, "ERROR", "Tool Url", "parameters.url")
_pu2 = tool("Tool Url", url="http://crm.interno/api/leads/{lead_id}/anotacoes",
            placeholderDefinitions={"values": [{"name": "lead_id", "description": "ID numerico do lead"}]})
espera("N8N003-15 {lead_id} com entrada sem `type` (= string no n8n): ACUSA", wf(_pu2), "N8N003", 1)
_pu3 = tool("Tool Url", url="http://crm.interno/api/leads/{lead_id}/anotacoes",
            placeholderDefinitions={"values": [{"name": "lead_id", "description": "ID", "type": "number"}]})
espera("N8N003-16 {lead_id} com type number: passa", wf(_pu3), "N8N003", 0)
_pb = tool("Tool Corpo", specifyBody="json", jsonBody='{ "total_dias": {total_dias}, "nome": "{nome}" }')
espera("N8N003-17 placeholder {total_dias} no jsonBody sem definicao (so o numerico acusa)", wf(_pb), "N8N003", 1,
       caminho="parameters.jsonBody")
espera("N8N003-18 JSON compacto: placeholder colado nas chaves de fechamento ainda e placeholder",
       wf(tool("T", specifyBody="json", jsonBody='{"dados":{"total":{total_dias}}}')), "N8N003", 1)
espera("N8N003-19 {total_dias} dentro de `{{ }}` (shorthand de JS em expressao) NAO e placeholder",
       wf(tool("T", specifyBody="json", jsonBody="={{ JSON.stringify({total_dias}) }}")), "N8N003", 0)
espera("N8N003-20 chaves de JSON comum nao viram placeholder",
       wf(tool("T", specifyBody="json", jsonBody='{ "total_dias": 3, "num_criancas": 2 }')), "N8N003", 0)
espera("N8N003-21 mesmo parametro na url e no jsonBody = UM achado so",
       wf(tool("T", url="http://x/{lead_id}", specifyBody="json", jsonBody='{ "id": {lead_id} }')), "N8N003", 1)
espera("N8N003-22 dois parametros numericos distintos = dois achados",
       wf(tool("T", specifyBody="json", jsonBody='{ "a": {num_viajantes}, "b": {num_criancas} }')), "N8N003", 2)
espera("N8N003-23 parametro de modelo + placeholder com o mesmo nome = um achado so",
       wf(tool("T", url="http://x/{lead_id}", parametersQuery={"values": [{"name": "lead_id", "valueProvider": "modelRequired"}]})),
       "N8N003", 1)
espera("N8N003-24 outro tipo de no (httpRequest comum) nao acusa",
       wf(no("H", HTTP, {"url": "http://x/{lead_id}", "parametersBody": {"values": [{"name": "num_viajantes", "valueProvider": "modelOptional"}]}})),
       "N8N003", 0)

# escape deliberado: campo de TEXTO com nome parecido com numerico (ex.: lista "5,8")
_dois_num = dict(parametersBody={"values": [{"name": "num_viajantes", "valueProvider": "modelOptional"},
                                            {"name": "total_dias", "valueProvider": "modelOptional"}]})
espera("N8N003-25 sem escape, dois parametros numericos = dois achados", wf(tool("T", **_dois_num)), "N8N003", 2)
espera("N8N003-26 notes com lint-allow:N8N003 suprime todos os achados N8N003 do no",
       wf(no("T", TOOL_HTTP, _dois_num, 1.1, notes="campos de texto de proposito. lint-allow:N8N003")), "N8N003", 0)
espera("N8N003-27 notes com o escape de OUTRA regra (lint-allow:N8N004) NAO suprime N8N003",
       wf(no("T", TOOL_HTTP, _dois_num, 1.1, notes="lint-allow:N8N004")), "N8N003", 2)
espera("N8N003-28 notes nulo nao quebra e nao suprime", wf(no("T", TOOL_HTTP, _dois_num, 1.1, notes=None)), "N8N003", 2)
_com_fromai = dict(_dois_num, url="={{ $fromAI('u') }}")
espera("N8N003-29 o escape de N8N003 nao esconde as OUTRAS regras do no (N8N001 continua)",
       wf(no("T", TOOL_HTTP, _com_fromai, 1.1, notes="lint-allow:N8N003")), "N8N001", 1)
espera("N8N003-30 escape no placeholder da URL tambem vale",
       wf(no("T", TOOL_HTTP, {"url": "http://x/{lead_id}"}, 1.1, notes="lint-allow:N8N003")), "N8N003", 0)


# === GRUPO B4 - N8N004: texto fixo para o cliente ===========================
print("\n--- N8N004: texto fixo para o cliente ---")
# (a) no Set
for _campo in ("output", "resposta", "text", "mensagem"):
    espera(f"N8N004-01 Set com assignment `{_campo}` e literal de 44 caracteres", wf(set_no("Fallback", [(_campo, TEXTO_FIXO)])), "N8N004", 1,
           "ERROR", "Fallback", "parameters.assignments.assignments[0].value")
for _campo in ("status", "motivo", "nome", "Output", "saida"):
    espera(f"N8N004-02 Set com assignment `{_campo}` (fora da lista) nao acusa", wf(set_no("Fallback", [(_campo, TEXTO_FIXO)])), "N8N004", 0)
espera("N8N004-03 fronteira Set: 20 caracteres acusa", wf(set_no("F", [("output", "a" * 20)])), "N8N004", 1)
espera("N8N004-04 fronteira Set: 19 caracteres nao acusa", wf(set_no("F", [("output", "a" * 19)])), "N8N004", 0)
espera("N8N004-05 Set: valor que comeca com `=` e expressao, nao acusa", wf(set_no("F", [("output", "={{ $json.resposta_do_llm_que_e_longa }}")])), "N8N004", 0)
espera("N8N004-06 Set: valor nao-string (numero) nao acusa", wf(set_no("F", [("output", 123456789012345678901234567890)])), "N8N004", 0)
espera("N8N004-07 Set com dois assignments ofensores = dois achados (caminhos distintos)",
       wf(set_no("F", [("output", TEXTO_FIXO), ("resposta", TEXTO_FIXO)])), "N8N004", 2)
_dois = achados(wf(set_no("F", [("output", TEXTO_FIXO), ("resposta", TEXTO_FIXO)])), "N8N004")
check(sorted(a.caminho for a in _dois) == ["parameters.assignments.assignments[0].value", "parameters.assignments.assignments[1].value"],
      f"N8N004-08 os dois achados apontam assignments[0] e assignments[1] (obtido={ascii([a.caminho for a in _dois])})")
espera("N8N004-09 Set sem assignments nao acusa", wf(no("F", SET, {"options": {}}, 3.4)), "N8N004", 0)
_msg4 = achados(wf(set_no("F", [("output", TEXTO_FIXO)])), "N8N004")[0].mensagem
check("Nao consegui" in _msg4, f"N8N004-10 a mensagem mostra o inicio do texto fixo (obtido={ascii(_msg4[:140])})")

# escape explicito por notes
espera("N8N004-11 notes com lint-allow:N8N004 suprime o achado no Set",
       wf(set_no("F", [("output", TEXTO_FIXO)], notes="Saida interna para o Bia. lint-allow:N8N004")), "N8N004", 0)
espera("N8N004-12 notes sem o marcador NAO suprime", wf(set_no("F", [("output", TEXTO_FIXO)], notes="texto interno")), "N8N004", 1)
espera("N8N004-13 notes de outra regra (lint-allow:N8N001) NAO suprime N8N004",
       wf(set_no("F", [("output", TEXTO_FIXO)], notes="lint-allow:N8N001")), "N8N004", 1)
espera("N8N004-14 notes nulo nao quebra", wf(set_no("F", [("output", TEXTO_FIXO)], notes=None)), "N8N004", 1)

# (b) no Code
_CODE_ACUSA = [
    ("output: aspas simples (objeto retornado)", "return [{ json: { output: 'Nao consegui concluir sua solicitacao agora.' } }];"),
    ("output: aspas duplas", 'return [{ json: { output: "Nao consegui concluir sua solicitacao agora." } }];'),
    ("output = aspas duplas em item.json", 'const item = $input.first();\nitem.json.output = "Nao consegui concluir sua solicitacao agora.";\nreturn [item];'),
    ("const output = aspas simples", "const output = 'Nao consegui concluir sua solicitacao agora.';\nreturn [{ json: { output } }];"),
    ("let output =<quebra de linha>literal", "let output =\n    'Nao consegui concluir sua solicitacao agora.';\nreturn [{ json: { output } }];"),
    ("output = crase (template literal)", "return [{ json: { output: `Nao consegui concluir sua solicitacao agora.` } }];"),
    ("chave com aspas 'output':", "return [{ json: { 'output': 'Nao consegui concluir sua solicitacao agora.' } }];"),
    ("chave com aspas duplas \"output\":", 'return [{ json: { "output": "Nao consegui concluir sua solicitacao agora." } }];'),
    ("sem espacos: output='...'", "output='Nao consegui concluir sua solicitacao agora.';"),
    ("acesso por colchetes: $json['output'] = ...", "$json['output'] = 'Nao consegui concluir sua solicitacao agora.';"),
    ("acesso por colchetes com aspas duplas: $json[\"output\"] = ...", "$json[\"output\"] = 'Nao consegui concluir sua solicitacao agora.';"),
    ("citacao em literal ANTES e atribuicao real depois (a real continua acusada)",
     "const p = 'Formato: {\"output\": \"x\"}. ';\noutput = 'Nao consegui concluir sua solicitacao agora.';"),
    ("segunda propriedade do objeto", "return [{ json: { ok: false, output: 'Nao consegui concluir sua solicitacao agora.' } }];"),
    ("aspas escapadas dentro do literal", "output = 'Nao consegui concluir a solicitacao d\\'agora, tente depois';"),
    ("// dentro de string nao come o resto da linha", "const url = 'http://x.interno/a'; output = 'Nao consegui concluir sua solicitacao agora.';"),
    ("crase com interpolacao e texto fixo grande", "output = `Ola ${nome}, nao consegui concluir sua solicitacao agora.`;"),
    # Formas do codigo REAL da Bia (no "Confirmar encaminhamento" e "HUMANO - Conferir fila"):
    # o literal nao vem colado no `=`; vem depois de um operando, de `||`, `??` ou de um ternario.
    ("variavel + literal, com quebras de linha (Confirmar encaminhamento)",
     "let output = '';\nif (confirmado) {\n  output =\n    apresentacao +\n    'Seu atendimento foi colocado na fila da nossa equipe.';\n}\nreturn [{ json: { output } }];"),
    ("variavel + variavel + literal", "output = prefixo + sufixo + 'Nao consegui concluir sua solicitacao agora.';"),
    ("literal curto + literal longo", "output = 'Oi! ' + 'Nao consegui concluir sua solicitacao agora.';"),
    ("literal longo + variavel", "output = 'Nao consegui concluir sua solicitacao agora. ' + detalhe;"),
    ("fallback com ||", "output = resposta || 'Nao consegui concluir sua solicitacao agora.';"),
    ("fallback com ??", "output = resposta ?? 'Nao consegui concluir sua solicitacao agora.';"),
    ("ternario com literal longo no ramo falso (HUMANO - Conferir fila)",
     "return [{json:{ok:valido,output:valido?'':'Nao consegui concluir a transferencia neste momento.'}}];"),
    ("ternario com literal longo no ramo verdadeiro", "output = falhou ? 'Nao consegui concluir sua solicitacao agora.' : resposta;"),
    ("+= acrescenta texto fixo", "output += 'Nao consegui concluir sua solicitacao agora.';"),
    # Rodada de correcao 1: condicao do ternario com `!`, comparacao ou chamada; cadeias com `&&`.
    ("ternario com condicao negada (!)", "output = !ok ? 'Nao consegui concluir sua solicitacao agora.' : '';"),
    ("ternario com condicao por comparacao (===)", "output = status === 'erro' ? 'Nao consegui concluir sua solicitacao agora.' : '';"),
    ("ternario com condicao por comparacao (!== e >)", "output = total !== 0 && total > 5 ? 'Nao consegui concluir sua solicitacao agora.' : '';"),
    ("ternario com chamada na condicao", "output = temErro(resultado) ? 'Nao consegui concluir sua solicitacao agora.' : '';"),
    ("ternario com chamada de metodo e argumentos aninhados na condicao",
     "output = Array.isArray(lista) && lista.includes(nome('x')) ? 'Nao consegui concluir sua solicitacao agora.' : '';"),
    ("ternario com typeof na condicao", "output = typeof valor === 'string' ? 'Nao consegui concluir sua solicitacao agora.' : '';"),
    ("ternarios encadeados", "output = a ? 'x' : b ? 'y' : 'Nao consegui concluir sua solicitacao agora.';"),
    ("&& a direita (falhou && literal)", "output = falhou && 'Nao consegui concluir sua solicitacao agora.';"),
    ("&& com condicao negada", "output = !ok && 'Nao consegui concluir sua solicitacao agora.';"),
    ("&& seguido de ||", "output = falhou && 'Nao consegui concluir sua solicitacao agora.' || '';"),
    ("grupo entre parenteses", "output = (x || 'Nao consegui concluir sua solicitacao agora.');"),
    ("grupo com ternario dentro de concatenacao",
     "output = apresentacao + (ok ? '' : 'Seu atendimento foi colocado na fila da nossa equipe.');"),
    ("indice e ?? dentro de grupo (as perguntas do Confirmar encaminhamento)",
     "output = apresentacao + (perguntas[retorno.faltantes[0]] ?? \"Qual informacao da viagem voce pode confirmar agora?\");"),
    ("metodo chamado no proprio literal", "output = 'Nao consegui concluir sua solicitacao agora.'.trim();"),
    ("operador no comeco da linha seguinte", "output = apresentacao\n  + 'Seu atendimento foi colocado na fila da nossa equipe.';"),
    ("depois de spread e antes de outra propriedade",
     "return [{ json: { ...base, output: ok ? '' : 'Nao consegui concluir sua solicitacao agora.', depois: 1 } }];"),
    ("dentro de arrow que devolve objeto", "const f = x => ({ output: 'Nao consegui concluir sua solicitacao agora.' });"),
]
for _rot, _js in _CODE_ACUSA:
    espera(f"N8N004-20 Code acusa: {_rot}", wf(code_no("Fallback JS", _js)), "N8N004", 1, "ERROR", "Fallback JS", "parameters.jsCode")

_CODE_NAO_ACUSA = [
    ("output vazio", "return [{ json: { output: '', ignorada: true } }];"),
    ("literal curto (24 caracteres)", "output = '" + "a" * 24 + "';"),
    ("output recebe variavel", "const resposta = $json.resposta; return [{ json: { output: resposta } }];"),
    ("comparacao ===", "if (output === 'Nao consegui concluir sua solicitacao agora.') { return []; }"),
    ("comparacao ==", "if (output == 'Nao consegui concluir sua solicitacao agora.') { return []; }"),
    ("diferente !==", "if (output !== 'Nao consegui concluir sua solicitacao agora.') { return []; }"),
    ("diferente !=", "if (output != 'Nao consegui concluir sua solicitacao agora.') { return []; }"),
    ("arrow function com parametro output", "const f = items.map(output => 'Nao consegui concluir sua solicitacao agora.');"),
    ("ternario: output no ramo verdadeiro", "const r = ok ? output : 'Nao consegui concluir sua solicitacao agora.';"),
    ("outra variavel recebe o literal", "const mensagem = 'Nao consegui concluir sua solicitacao agora.'; return [];"),
    ("nome parecido: outputs", "outputs = 'Nao consegui concluir sua solicitacao agora.';"),
    ("nome parecido: saida_output", "saida_output = 'Nao consegui concluir sua solicitacao agora.';"),
    ("nome parecido: outputFinal", "outputFinal = 'Nao consegui concluir sua solicitacao agora.';"),
    ("comentario de linha", "// output = 'Nao consegui concluir sua solicitacao agora.'\nreturn [];"),
    ("comentario de bloco", "/* output: 'Nao consegui concluir sua solicitacao agora.' */\nreturn [];"),
    ("comentario de bloco em varias linhas", "/*\n antes:\n output = 'Nao consegui concluir sua solicitacao agora.'\n*/\nreturn [];"),
    ("sem output no codigo", "return $input.all();"),
    ("concatenacao so de variaveis", "output = apresentacao + resposta;"),
    ("concatenacao com literais curtos", "output = apresentacao + ' - ' + resposta;"),
    ("fallback vazio com ??", "output = item.output ?? '';"),
    ("String(x ?? '').trim()", "const output = String(item.output ?? '').trim();"),
    ("literal longo so como ARGUMENTO de funcao", "output = normalizar('Nao consegui concluir sua solicitacao agora.');"),
    ("comparacao ===  com concatenacao", "if (output === apresentacao + 'Nao consegui concluir sua solicitacao agora.') { return []; }"),
    ("+= de variavel", "output += detalhe;"),
    ("crase so com interpolacoes (nenhum texto fixo)", "output = `${JSON.stringify($json.resultado)}${$json.detalhe_extra}`;"),
    ("propriedade vizinha com literal longo (virgula encerra a cadeia)",
     "return [{ json: { output: resposta, motivo: 'Nao consegui concluir sua solicitacao agora.' } }];"),
    ("literal longo na linha seguinte, em outro statement",
     "let output = resposta\nconst aviso = 'Nao consegui concluir sua solicitacao agora.';"),
    # Literal longo que NAO e o valor atribuido: condicao do ternario, lado de comparacao, argumento.
    ("literal longo e a CONDICAO do ternario", "output = 'Nao consegui concluir sua solicitacao agora.' ? a : b;"),
    ("literal longo comparado (a direita de ===)", "output = modo === 'Nao consegui concluir sua solicitacao agora.' ? a : b;"),
    ("literal longo comparado (a esquerda de ===)", "output = 'Nao consegui concluir sua solicitacao agora.' === modo ? a : b;"),
    ("literal longo a ESQUERDA de && (o valor e o da direita)", "output = 'Nao consegui concluir sua solicitacao agora.' && resposta;"),
    ("literal longo como argumento de chamada na condicao", "output = temErro('Nao consegui concluir sua solicitacao agora.') ? a : b;"),
    ("literal longo como argumento de chamada num ramo", "output = ok ? formatar('Nao consegui concluir sua solicitacao agora.') : b;"),
    ("literal longo dentro de colchetes (indice)", "output = tabela['Nao consegui concluir sua solicitacao agora.'];"),
    ("literal longo dentro de array", "output = ['Nao consegui concluir sua solicitacao agora.'];"),
    ("literal longo dentro de objeto", "output = { aviso: 'Nao consegui concluir sua solicitacao agora.' };"),
    ("literal longo em aritmetica", "output = 'Nao consegui concluir sua solicitacao agora.' * 2;"),
    ("ternario so com variaveis e condicao com chamada", "output = temErro(x) ? a : b;"),
    ("comparacao atribuida direto (literal a direita de ===)", "output = modo === 'Nao consegui concluir sua solicitacao agora.';"),
    ("comparacao atribuida direto (literal a esquerda de !==)", "output = 'Nao consegui concluir sua solicitacao agora.' !== modo;"),
    ("aritmetica com o literal a direita", "output = 2 * 'Nao consegui concluir sua solicitacao agora.';"),
    ("literal negado (booleano, nao texto)", "output = !'Nao consegui concluir sua solicitacao agora.';"),
    ("typeof de literal (o nome do tipo, nao o texto)", "output = typeof 'Nao consegui concluir sua solicitacao agora.';"),
    # `output` CITADO dentro de um literal (um prompt com exemplo de JSON, uma instrucao): nao e
    # codigo, mesmo que depois do literal venha concatenacao com outro texto longo.
    ("output citado dentro de aspas simples (exemplo de JSON), depois concatenacao",
     "const p = 'Formato: {\"output\": \"x\"}. ' + regras + 'Seu atendimento foi colocado na fila da nossa equipe.';"),
    ("output citado dentro de crase (exemplo de JSON), depois concatenacao",
     "const p = `Formato: {\"output\": \"x\"}. ` + regras + 'Seu atendimento foi colocado na fila da nossa equipe.';"),
    ("`output = ` citado no meio de um literal, depois concatenacao",
     "const p = 'Use output = ' + regras + ' e depois ' + 'Seu atendimento foi colocado na fila da nossa equipe.';"),
    ("literal que COMECA com `output = ` (a aspa de abertura nao e a chave entre aspas)",
     "const p = 'output = ' + regras + 'Seu atendimento foi colocado na fila da nossa equipe.';"),
    ("`output: ` citado no meio de um literal, depois concatenacao",
     "const p = 'Responda { output: texto }. ' + regras + 'Seu atendimento foi colocado na fila da nossa equipe.';"),
]
for _rot, _js in _CODE_NAO_ACUSA:
    espera(f"N8N004-21 Code NAO acusa: {_rot}", wf(code_no("JS", _js)), "N8N004", 0)

espera("N8N004-21b cadeia com DOIS literais longos e UMA atribuicao = um achado so",
       wf(code_no("JS", "output = ok ? 'Tudo certo, sua solicitacao foi concluida.' : 'Nao consegui concluir sua solicitacao agora.';")), "N8N004", 1)
_linhas = achados(wf(code_no("JS", "const a = 1;\n\noutput =\n  prefixo +\n  'Nao consegui concluir sua solicitacao agora.';")), "N8N004")
check(len(_linhas) == 1 and "linha 5" in _linhas[0].mensagem,
      f"N8N004-21c a mensagem aponta a linha do literal, nao a do `output` (obtido={ascii([a.mensagem[:40] for a in _linhas])})")
espera("N8N004-22 fronteira Code: 25 caracteres acusa", wf(code_no("JS", "output = '" + "a" * 25 + "';")), "N8N004", 1)
espera("N8N004-23 fronteira Code: 24 caracteres nao acusa", wf(code_no("JS", "output = '" + "a" * 24 + "';")), "N8N004", 0)
espera("N8N004-24 atribuicao depois de comentario na mesma linha ainda acusa",
       wf(code_no("JS", "/* ok */ output = 'Nao consegui concluir sua solicitacao agora.'; // fim")), "N8N004", 1)
espera("N8N004-25 duas atribuicoes ofensoras no mesmo Code = dois achados",
       wf(code_no("JS", "output = 'Nao consegui concluir sua solicitacao agora.';\noutput = 'Tente novamente em alguns minutos, por favor.';")), "N8N004", 2)
espera("N8N004-26 notes com lint-allow:N8N004 suprime o achado no Code",
       wf(code_no("JS", "output = 'Nao consegui concluir sua solicitacao agora.';", notes="lint-allow:N8N004")), "N8N004", 0)
espera("N8N004-27 Code sem jsCode nao acusa", wf(no("JS", CODE, {}, 2)), "N8N004", 0)
espera("N8N004-28 jsCode que nao e string nao acusa", wf(no("JS", CODE, {"jsCode": None}, 2)), "N8N004", 0)
espera("N8N004-29 literal em outro tipo de no (httpRequest) nao acusa",
       wf(no("H", HTTP, {"jsCode": "output = 'Nao consegui concluir sua solicitacao agora.';"})), "N8N004", 0)
espera("N8N004-30 if/else com duas atribuicoes ofensoras na mesma linha = dois achados",
       wf(code_no("JS", "if (ok) output = 'Tudo certo, sua solicitacao foi concluida.'; else output = 'Nao consegui concluir sua solicitacao agora.';")),
       "N8N004", 2)
_citacao = achados(wf(code_no("JS", "const p = 'Formato: {\"output\": \"x\"}. ' + regras + 'Seu atendimento foi colocado na fila da nossa equipe.';\n"
                                    "output = 'Nao consegui concluir sua solicitacao agora.';")), "N8N004")
check(len(_citacao) == 1 and "linha 2" in _citacao[0].mensagem,
      f"N8N004-30b citacao de `output` num literal (linha 1) + atribuicao real (linha 2): so a real e acusada (obtido={ascii([a.mensagem[:10] for a in _citacao])})")

# Reproducao sintetica do no "Confirmar encaminhamento" da Bia (RC6): tres textos prontos que
# trocavam a resposta do LLM - dois por `apresentacao + '...'` e um por `?? "..."` entre parenteses.
_CONFIRMAR = (
    "const outputOriginal = String(item.output ?? '').trim();\n"
    "const perguntas = { datas: 'Pode confirmar as datas da viagem?' };\n"
    "let output = outputOriginal;\n"
    "if (confirmado) {\n"
    "  output =\n"
    "    apresentacao +\n"
    "    'Seu atendimento foi colocado na fila da nossa equipe. Atendemos por ordem.';\n"
    "} else if (retorno && retorno.faltantes.length) {\n"
    "  output = apresentacao + (perguntas[retorno.faltantes[0]] ?? \"Qual informacao da viagem voce pode confirmar?\");\n"
    "} else if (anunciaEncaminhamento || anuncioPassivo) {\n"
    "  output =\n"
    "    apresentacao +\n"
    "    'Ainda nao tenho confirmacao do encaminhamento para atendimento humano.';\n"
    "}\n"
    "return [{ json: { ...item, output } }];\n"
)
_confirmar = achados(wf(code_no("Confirmar encaminhamento", _CONFIRMAR)), "N8N004")
check(len(_confirmar) == 3, f"N8N004-31 o no 'Confirmar encaminhamento' sintetico tem 3 textos prontos e os 3 sao acusados (obtido={len(_confirmar)})")
_linhas_confirmar = sorted(int(m.group(1)) for m in (re.search(r"linha (\d+)", a.mensagem) for a in _confirmar) if m)
check(_linhas_confirmar == [7, 9, 13], f"N8N004-31b cada achado aponta a linha do seu literal (obtido={_linhas_confirmar})")

# Aninhamento: ate o limite de profundidade o grupo e lido; alem dele o grupo e opaco, sem
# estourar a pilha (cada nivel e uma chamada recursiva).
_PROFUNDO = 'Nao consegui concluir sua solicitacao agora.'
espera("N8N004-32 10 niveis de parenteses ainda sao lidos",
       wf(code_no("JS", "output = " + "(" * 10 + "'" + _PROFUNDO + "'" + ")" * 10 + ";")), "N8N004", 1)
espera("N8N004-33 5000 niveis de parenteses nao estouram a pilha (e nao sao lidos)",
       wf(code_no("JS", "output = " + "(" * 5000 + "'" + _PROFUNDO + "'" + ")" * 5000 + ";")), "N8N004", 0)

# Codigo truncado ou malformado nunca levanta excecao.
_MALFORMADOS = ["output =", "output = (", "output = f(((", "output = a ) 'x'", "output = [", "output = {",
                "output = a ? ", "output = ? : :", "output = 'aberta", "output: ", "{ output:", "output = `a${",
                "output = a +", "output += ", "output = !", "output = typeof", "output = a.", "output = a?."]
_quebrou = []
for _js in _MALFORMADOS:
    try:
        lint.lint_workflow(wf(code_no("JS", _js)))
    except Exception as exc:  # noqa: BLE001 - qualquer excecao e falha deste teste
        _quebrou.append(f"{_js!r}: {type(exc).__name__}")
check(not _quebrou, f"N8N004-34 {len(_MALFORMADOS)} fragmentos de JS truncados/malformados nao levantam excecao (quebrou={ascii(_quebrou)})")


# === GRUPO B5 - N8N005: Simple Memory em workflow com webhook ===============
print("\n--- N8N005: memoryBufferWindow + webhook ---")
_mem = no("Memoria Conversa", MEMORIA, {"sessionIdType": "customKey", "contextWindowLength": 5}, 1.3)
espera("N8N005-01 memoryBufferWindow em workflow com webhook", wf(webhook(), _mem), "N8N005", 1, "WARN", "Memoria Conversa")
espera("N8N005-02 memoryBufferWindow SEM webhook nao acusa", wf(_mem), "N8N005", 0)
espera("N8N005-03 webhook sem memoria nao acusa", wf(webhook()), "N8N005", 0)
espera("N8N005-04 dois nos de memoria = dois achados", wf(webhook(), _mem, no("Outra Memoria", MEMORIA, {}, 1.3)), "N8N005", 2)
espera("N8N005-05 memoria desligada nao acusa", wf(webhook(), desligado(_mem)), "N8N005", 0)
espera("N8N005-06 webhook desligado nao conta como webhook", wf(desligado(webhook()), _mem), "N8N005", 0)


# === GRUPO B6 - N8N006: systemMessage gigante ===============================
print("\n--- N8N006: systemMessage acima de 20000 caracteres ---")
espera("N8N006-01 20001 caracteres acusa", wf(agente(system_message="x" * 20001)), "N8N006", 1, "WARN", "Agente Bia", "parameters.options.systemMessage")
espera("N8N006-02 20000 caracteres NAO acusa (fronteira)", wf(agente(system_message="x" * 20000)), "N8N006", 0)
espera("N8N006-03 prompt pequeno nao acusa", wf(agente(system_message="Voce e a Bia.")), "N8N006", 0)
espera("N8N006-04 agente sem options nao acusa", wf(agente()), "N8N006", 0)
espera("N8N006-05 systemMessage que nao e string nao acusa", wf(no("A", AGENT, {"options": {"systemMessage": 123}, "needsFallback": True}, 3.1)), "N8N006", 0)
espera("N8N006-06 outro tipo de no (chainLlm) com texto gigante nao acusa",
       wf(no("C", CHAIN_LLM, {"options": {"systemMessage": "x" * 30000}}, 1.5)), "N8N006", 0)
_msg6 = achados(wf(agente(system_message="x" * 47195)), "N8N006")[0].mensagem
check("47195" in _msg6, f"N8N006-07 a mensagem informa o tamanho (obtido={ascii(_msg6[:140])})")
espera("N8N006-08 expressao (`=` + texto) conta o tamanho do string inteiro", wf(agente(system_message="=" + "x" * 20000)), "N8N006", 1)


# === GRUPO B7 - N8N007: webhook sem errorWorkflow ===========================
print("\n--- N8N007: webhook sem settings.errorWorkflow ---")
espera("N8N007-01 webhook sem errorWorkflow acusa (nivel workflow)", wf(webhook(), settings={}), "N8N007", 1, "WARN")
check(achados(wf(webhook(), settings={}), "N8N007")[0].no is None, "N8N007-02 o achado e do workflow (campo `no` e None)")
espera("N8N007-03 webhook COM errorWorkflow nao acusa", wf(webhook(), settings={"errorWorkflow": "abc123"}), "N8N007", 0)
espera("N8N007-04 workflow sem webhook nao acusa", wf(tool("T", url="http://x"), settings={}), "N8N007", 0)
espera("N8N007-05 errorWorkflow vazio conta como ausente", wf(webhook(), settings={"errorWorkflow": ""}), "N8N007", 1)
espera("N8N007-06 errorWorkflow nulo conta como ausente", wf(webhook(), settings={"errorWorkflow": None}), "N8N007", 1)
_sem_settings = wf(webhook())
del _sem_settings["settings"]
espera("N8N007-07 sem a chave settings acusa", _sem_settings, "N8N007", 1)
espera("N8N007-08 dois webhooks = UM achado (e do workflow)", wf(webhook("W1"), webhook("W2"), settings={}), "N8N007", 1)
espera("N8N007-09 webhook desligado nao conta", wf(desligado(webhook()), settings={}), "N8N007", 0)


# === GRUPO B8 - N8N008: handoff atras de flag decidida por LLM ==============
print("\n--- N8N008: condicao depende de flag decidida por LLM ---")
espera("N8N008-01 IF com a flag no leftValue (expressao real do incidente)",
       wf(if_no("Pronto para humano?", "={{ String($('Webhook').first().json.body.pronto_para_humano ?? '').trim().toLowerCase() }}")),
       "N8N008", 1, "ERROR", "Pronto para humano?", "parameters.conditions.conditions[0].leftValue")
espera("N8N008-02 flag no rightValue tambem acusa", wf(if_no("X", "true", direita="={{ $json.pronto_para_humano }}")), "N8N008", 1)
_sw = no("Roteador", SWITCH, {"rules": {"values": [{"conditions": {"conditions": [
    {"leftValue": "={{ $json.pronto_para_humano }}", "rightValue": "true", "operator": {"type": "string", "operation": "equals"}}]},
    "renameOutput": True, "outputKey": "humano"}]}}, 3)
espera("N8N008-03 Switch com a flag numa regra", wf(_sw), "N8N008", 1, "ERROR", "Roteador")
espera("N8N008-04 IF sobre outra condicao nao acusa", wf(if_no("X", "={{ $json.handoff_ok }}")), "N8N008", 0)
espera("N8N008-05 `pronto_para_humano_confirmado` (outro campo, decidido por codigo) nao acusa",
       wf(if_no("X", "={{ $json.pronto_para_humano_confirmado }}")), "N8N008", 0)
espera("N8N008-06 prefixo grudado (`x_pronto_para_humano`) nao acusa", wf(if_no("X", "={{ $json.x_pronto_para_humano }}")), "N8N008", 0)
espera("N8N008-07 `.pronto_para_humano` com ponto antes e a flag", wf(if_no("X", "={{ $json.body.pronto_para_humano }}")), "N8N008", 1)
espera("N8N008-08 `['pronto_para_humano']` com colchete e aspas e a flag", wf(if_no("X", "={{ $json['pronto_para_humano'] }}")), "N8N008", 1)
for _tipo, _rotulo in ((SET, "set"), (CODE, "code"), (HTTP, "httpRequest"), (AGENT, "agent")):
    espera(f"N8N008-09 flag em no {_rotulo} NAO acusa (regra e so de if/switch)",
           wf(no("N", _tipo, {"jsCode": "const f = $json.pronto_para_humano;", "x": "={{ $json.pronto_para_humano }}"})), "N8N008", 0)
espera("N8N008-10 if desligado nao acusa", wf(desligado(if_no("X", "={{ $json.pronto_para_humano }}"))), "N8N008", 0)

# LLM_FLAGS e lida na hora da chamada: da para estender a lista.
_flags_orig = set(lint.LLM_FLAGS)
try:
    lint.LLM_FLAGS.add("cliente_quer_comprar")
    espera("N8N008-11 flag acrescentada a LLM_FLAGS passa a ser acusada",
           wf(if_no("X", "={{ $json.cliente_quer_comprar }}")), "N8N008", 1)
finally:
    lint.LLM_FLAGS.clear()
    lint.LLM_FLAGS.update(_flags_orig)
espera("N8N008-12 e deixa de ser acusada depois que sai de LLM_FLAGS",
       wf(if_no("X", "={{ $json.cliente_quer_comprar }}")), "N8N008", 0)
check(lint.LLM_FLAGS == {"pronto_para_humano"}, "N8N008-13 LLM_FLAGS restaurada ao valor original")


# === GRUPO B9 - N8N009: agente sem modelo reserva ===========================
print("\n--- N8N009: agente sem modelo reserva ---")
espera("N8N009-01 typeVersion 1.7 com needsFallback true acusa so pela versao", wf(agente(versao=1.7, fallback=True)), "N8N009", 1, "WARN", "Agente Bia")
_m9 = achados(wf(agente(versao=1.7, fallback=True)), "N8N009")[0].mensagem
check("1.7" in _m9, f"N8N009-02 a mensagem informa a typeVersion (obtido={ascii(_m9[:140])})")
espera("N8N009-03 typeVersion 3.1 SEM needsFallback acusa", wf(agente(versao=3.1, fallback=None)), "N8N009", 1)
espera("N8N009-04 needsFallback false acusa", wf(agente(versao=3.1, fallback=False)), "N8N009", 1)
espera("N8N009-05 needsFallback como string \"true\" nao vale (so booleano true)", wf(agente(versao=3.1, fallback="true")), "N8N009", 1)
espera("N8N009-06 typeVersion 3.1 + needsFallback true: passa", wf(agente(versao=3.1, fallback=True)), "N8N009", 0)
espera("N8N009-07 fronteira: typeVersion 2.1 + needsFallback true passa", wf(agente(versao=2.1, fallback=True)), "N8N009", 0)
espera("N8N009-08 fronteira: typeVersion 2.0 + needsFallback true acusa", wf(agente(versao=2.0, fallback=True)), "N8N009", 1)
espera("N8N009-09 typeVersion inteira 2 acusa; inteira 3 passa",
       wf(agente("A", versao=2, fallback=True)), "N8N009", 1)
espera("N8N009-10 typeVersion inteira 3 + fallback passa", wf(agente("A", versao=3, fallback=True)), "N8N009", 0)
espera("N8N009-11 versao antiga E sem fallback = UM achado so (os dois motivos na mesma mensagem)",
       wf(agente(versao=1.7, fallback=None)), "N8N009", 1)
espera("N8N009-12 typeVersion ausente nao passa (nao da para provar >= 2.1)",
       wf(no("A", AGENT, {"needsFallback": True}, None)), "N8N009", 1)
_sem_versao = no("A", AGENT, {"needsFallback": True})
del _sem_versao["typeVersion"]
espera("N8N009-13 sem a chave typeVersion tambem acusa", wf(_sem_versao), "N8N009", 1)
espera("N8N009-14 outro tipo de no (chainLlm) nao acusa", wf(no("C", CHAIN_LLM, {}, 1.5)), "N8N009", 0)
espera("N8N009-15 dois agentes ruins = dois achados", wf(agente("A1", 1.7, None), agente("A2", 1.7, None)), "N8N009", 2)


# === GRUPO C - NOS DESLIGADOS SAO IGNORADOS POR TODAS AS REGRAS =============
print("\n--- C: disabled: true e ignorado por todas as regras ---")
_OFENSORES = [
    ("N8N001", tool("N", url="={{ $fromAI('a') }}")),
    ("N8N002", tool("N", parametersBody={"values": [{"name": "a", "valueProvider": "=x"}]})),
    ("N8N003", tool_modelo("num_viajantes")),
    ("N8N004", set_no("N", [("output", TEXTO_FIXO)])),
    ("N8N004", code_no("N", "output = 'Nao consegui concluir sua solicitacao agora.';")),
    ("N8N006", agente("N", system_message="x" * 20001)),
    ("N8N008", if_no("N", "={{ $json.pronto_para_humano }}")),
    ("N8N009", agente("N", versao=1.7, fallback=None)),
]
for _regra, _n in _OFENSORES:
    espera(f"C01 {_regra} ligado acusa (controle)", wf(_n), _regra, 1)
    espera(f"C02 {_regra} desligado NAO acusa", wf(desligado(_n)), _regra, 0)
check(achados(wf(desligado(agente("N", versao=1.7, fallback=None), ))) == [], "C03 agente desligado nao gera nenhum achado")
check(achados(wf(webhook(), desligado(_mem), settings={})) != [] and ids(wf(webhook(), desligado(_mem), settings={})) == ["N8N007"],
      "C04 memoria desligada ao lado de webhook ligado: so N8N007 (sem N8N005)")
check(ids(wf(desligado(webhook()), desligado(_mem), settings={})) == [], "C05 webhook e memoria desligados: nenhum achado")
espera("C06 disabled como string \"true\" NAO desliga (so booleano true)", wf(tool("N", url="={{ $fromAI('a') }}", **{}) | {"disabled": "true"}), "N8N001", 1)


# === GRUPO D - WORKFLOWS COMPLETOS (INCIDENTE E VERSAO RESILIENTE) ==========
print("\n--- D: o incidente inteiro e a versao resiliente ---")
_incidente = wf(
    webhook("Webhook Mensagem"),
    agente("Agente Bia", versao=1.7, fallback=None, system_message="x" * 47195),
    no("Memoria Conversa", MEMORIA, {"contextWindowLength": 5}, 1.3),
    tool(
        "Tool Enviar ao Gerenciador de Leads",
        method="POST",
        sendBody=True,
        parametersBody={"values": [
            {"name": "whatsapp", "valueProvider": "fieldValue", "value": "={{ $('Webhook Mensagem').first().json.body.whatsapp }}"},
            {"name": "num_viajantes", "valueProvider": "modelOptional"},
            {"name": "total_dias", "valueProvider": "={{ $fromAI('total_dias', 'dias', 'number', -1) }}"},
            {"name": "pronto_para_humano", "valueProvider": "fieldValue",
             "value": "={{ $fromAI('pronto_para_humano', 'handoff', 'boolean', false) ? 'true' : 'false' }}"},
        ]},
    ),
    if_no("Pronto para humano?", "={{ String($json.body.pronto_para_humano ?? '') }}"),
    set_no("Fallback - erro Bia", [("output", "Nao consegui concluir sua solicitacao agora.|||Posso continuar ajudando?")]),
    settings={},
)
check(ids(_incidente) == ["N8N001", "N8N002", "N8N003", "N8N004", "N8N005", "N8N006", "N8N007", "N8N008", "N8N009"],
      f"D01 o workflow do incidente acende as nove regras (obtido={ascii(ids(_incidente))})")
_sev = {a.regra: a.severidade for a in lint.lint_workflow(_incidente)}
check(all(_sev[r] == "ERROR" for r in ("N8N001", "N8N002", "N8N003", "N8N004", "N8N008")),
      "D02 N8N001/002/003/004/008 sao ERROR")
check(all(_sev[r] == "WARN" for r in ("N8N005", "N8N006", "N8N007", "N8N009")), "D03 N8N005/006/007/009 sao WARN")

_resiliente = wf(
    webhook("Webhook Mensagem"),
    agente("Bia - Redigir", versao=3.1, fallback=True, system_message="Voce e a Bia." * 500),
    tool(
        "Tool Consultar Lead",
        url="http://crm.interno/api/leads/{lead_id}",
        placeholderDefinitions={"values": [{"name": "lead_id", "description": "ID do lead", "type": "number"}]},
    ),
    tool(
        "Tool Enviar ao Gerenciador de Leads",
        method="POST",
        sendBody=True,
        parametersBody={"values": [
            {"name": "whatsapp", "valueProvider": "fieldValue", "value": "={{ $('Webhook Mensagem').first().json.body.whatsapp }}"},
            {"name": "nome", "valueProvider": "modelOptional"},
            {"name": "num_viajantes", "valueProvider": "modelOptional"},
        ]},
        placeholderDefinitions={"values": [{"name": "num_viajantes", "description": "qtd de viajantes", "type": "number"}]},
    ),
    if_no("Handoff executado?", "={{ $json.handoff_ok }}"),
    set_no("Montar resposta", [("output", "={{ $json.texto_do_redator }}"), ("status", "Resposta redigida pelo LLM a partir do estado")]),
    settings={"errorWorkflow": "wf-incidentes"},
)
check(lint.lint_workflow(_resiliente) == [], f"D04 o desenho resiliente (V4) nao gera nenhum achado (obtido={ascii([(a.regra, a.no) for a in lint.lint_workflow(_resiliente)])})")


# === GRUPO E - ARQUIVOS E CLI ===============================================
print("\n--- E: arquivos e CLI ---")


def gravar(base, rel, objeto, bom=False):
    p = pathlib.Path(base) / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    texto = objeto if isinstance(objeto, str) else json.dumps(objeto, ensure_ascii=True, indent=2)
    p.write_bytes((b"\xef\xbb\xbf" if bom else b"") + texto.encode("utf-8"))
    return p


def rodar_main(argv):
    saida, erro = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(saida), contextlib.redirect_stderr(erro):
        rc = lint.main(argv)
    return rc, saida.getvalue(), erro.getvalue()


_COM_ERRO = wf(tool("Tool Adicionar Nota", url="={{ $fromAI('texto', 'x') }}"))
_SO_AVISO = wf(agente("Agente Antigo", versao=1.7, fallback=True))
_LIMPO = wf(agente("Agente Novo", versao=3.1, fallback=True))

with tempfile.TemporaryDirectory() as tmp:
    base = pathlib.Path(tmp)
    f_erro = gravar(base, "erro.json", _COM_ERRO)
    f_aviso = gravar(base, "aviso.json", _SO_AVISO)
    f_limpo = gravar(base, "limpo.json", _LIMPO)

    # --- codigo de saida ---
    rc, out, err = rodar_main([str(f_erro)])
    check(rc == 1, f"E01 achado ERROR => exit 1 (obtido={rc})")
    check("N8N001" in out and "ERROR" in out, "E02 a saida cita regra e severidade")
    _linha = [l for l in out.splitlines() if "[Tool Adicionar Nota]" in l]
    check(len(_linha) == 1 and "N8N001" in _linha[0] and "ERROR" in _linha[0] and "parameters.url" in _linha[0],
          f"E03 a linha do achado traz severidade, regra, [no] e caminho (obtido={ascii(_linha)})")
    check("erro.json" in out, "E04 a saida nomeia o arquivo")
    check("Resumo" in out and "1 ERROR" in out and "0 WARN" in out, f"E05 a saida fecha com resumo de contagens (obtido={ascii(out[-300:])})")

    rc, out, err = rodar_main([str(f_aviso)])
    check(rc == 0, f"E06 so WARN => exit 0 (obtido={rc})")
    check("N8N009" in out and "WARN" in out and "0 ERROR, 1 WARN" in out, f"E07 o WARN e impresso e contado no resumo (obtido={ascii(out[-200:])})")
    rc, out, err = rodar_main(["--json", str(f_aviso)])
    _ra = json.loads(out)["resumo"]
    check(rc == 0 and _ra["erros"] == 0 and _ra["avisos"] == 1 and _ra["por_regra"] == {"N8N009": 1},
          f"E07b --json de arquivo so com WARN: avisos=1, erros=0, exit 0 (obtido={ascii(_ra)}, rc={rc})")

    rc, out, err = rodar_main([str(f_limpo)])
    check(rc == 0, f"E08 arquivo limpo => exit 0 (obtido={rc})")
    check("N8N" not in out.split("Resumo")[0], "E09 arquivo limpo nao imprime achados")

    # --- varredura de diretorio ---
    gravar(base, "pasta/sub/fundo.json", _COM_ERRO)
    gravar(base, "pasta/sub/aviso2.json", _SO_AVISO)
    gravar(base, "pasta/MANIFEST.json", {"exportado_em": "2026-11-11", "arquivos": []})
    gravar(base, "pasta/leia-me.txt", "isto nao e JSON e nem deve ser lido")
    gravar(base, "pasta/notas.md", "# ignorado")
    rc, out, err = rodar_main([str(base / "pasta")])
    check(rc == 1, f"E10 diretorio com ERROR em subpasta => exit 1 (obtido={rc})")
    check("fundo.json" in out and "aviso2.json" in out, "E11 varre subdiretorios recursivamente")
    check("leia-me.txt" not in out and "notas.md" not in out, "E12 so considera *.json")
    check("MANIFEST.json" in out, "E13 JSON que nao e workflow aparece como ignorado (sem erro)")
    check("N8N000" not in out, "E14 JSON valido que nao e workflow nao vira achado")

    rc1, out1, _ = rodar_main([str(base / "pasta")])
    rc2, out2, _ = rodar_main([str(base / "pasta")])
    check(out1 == out2 and rc1 == rc2, "E15 saida do CLI e deterministica entre execucoes")

    rc, out, err = rodar_main([str(base / "pasta"), str(base / "pasta" / "sub" / "fundo.json")])
    check(rc == 1 and "fundo.json" in out, f"E16 aceita diretorio e arquivo juntos (rc={rc})")
    _linhas_n8n001 = [l for l in out.splitlines() if "N8N001" in l and "[Tool Adicionar Nota]" in l]
    check(len(_linhas_n8n001) == 1, f"E17 arquivo repetido (via diretorio e direto) e analisado uma vez so (linhas={len(_linhas_n8n001)})")

    # --- --json ---
    rc, out, err = rodar_main(["--json", str(f_erro)])
    try:
        dados = json.loads(out)
        check(True, "E18 --json imprime JSON valido")
    except ValueError as exc:
        dados = {}
        check(False, f"E18 --json imprime JSON valido ({ascii(str(exc))}; saida={ascii(out[:200])})")
    check(rc == 1, f"E19 --json mantem exit 1 com ERROR (obtido={rc})")
    _a = (dados.get("achados") or [{}])[0]
    check(_a.get("regra") == "N8N001" and _a.get("severidade") == "ERROR" and _a.get("no") == "Tool Adicionar Nota"
          and _a.get("caminho") == "parameters.url" and str(_a.get("arquivo", "")).endswith("erro.json") and _a.get("mensagem"),
          f"E20 --json: achado com arquivo/regra/severidade/no/caminho/mensagem (obtido={ascii(_a)})")
    _r = dados.get("resumo", {})
    check(_r.get("erros") == 1 and _r.get("avisos") == 0 and _r.get("arquivos") == 1 and _r.get("por_regra") == {"N8N001": 1},
          f"E21 --json: resumo com erros/avisos/arquivos/por_regra (obtido={ascii(_r)})")
    check(out.count("\n") > 1 and out.lstrip().startswith("{"), "E22 --json e so o JSON (sem texto solto antes)")

    rc, out, err = rodar_main(["--json", str(base / "pasta")])
    _r = json.loads(out)["resumo"]
    check(any(str(p).endswith("MANIFEST.json") for p in _r.get("ignorados", [])), f"E23 --json lista os ignorados no resumo (obtido={ascii(_r.get('ignorados'))})")

    # --- formatos de arquivo ---
    f_data = gravar(base, "embrulhado_data.json", {"data": _COM_ERRO})
    f_wrk = gravar(base, "embrulhado_workflow.json", {"workflow": _COM_ERRO})
    for _f in (f_data, f_wrk):
        rc, out, err = rodar_main([str(_f)])
        check(rc == 1 and "N8N001" in out, f"E24 {_f.name}: o wrapper e desembrulhado e o achado aparece (rc={rc})")
    f_bom = gravar(base, "com_bom.json", _COM_ERRO, bom=True)
    rc, out, err = rodar_main([str(f_bom)])
    check(rc == 1 and "N8N001" in out and "N8N000" not in out, f"E25 JSON com BOM UTF-8 e lido normalmente (rc={rc})")

    # --- arquivo ilegivel ---
    f_quebrado = gravar(base, "quebrado.json", "{ isto nao e json ")
    rc, out, err = rodar_main([str(f_quebrado)])
    check(rc == 1 and "N8N000" in out, f"E26 JSON invalido => achado N8N000 ERROR e exit 1 (rc={rc}, saida={ascii(out[:160])})")
    check("quebrado.json" in out, "E27 o N8N000 nomeia o arquivo")
    f_bin = base / "binario.json"
    f_bin.write_bytes(b"\xff\xfe\x00\x01 nao e utf-8 \xff")
    rc, out, err = rodar_main([str(f_bin)])
    check(rc == 1 and "N8N000" in out, f"E28 arquivo que nao decodifica como UTF-8 => N8N000 (rc={rc})")
    f_vazio = gravar(base, "vazio.json", "")
    rc, out, err = rodar_main([str(f_vazio)])
    check(rc == 1 and "N8N000" in out, f"E29 arquivo vazio => N8N000 (rc={rc})")

    # --- erros de uso ---
    rc, out, err = rodar_main([str(base / "nao-existe-mesmo")])
    check(rc == 2 and "nao-existe-mesmo" in err, f"E30 caminho inexistente => exit 2 e mensagem em stderr (rc={rc}, err={ascii(err[:160])})")
    try:
        rodar_main([])
        _cod = None
    except SystemExit as exc:
        _cod = exc.code
    check(_cod == 2, f"E31 sem caminhos => erro de uso, exit 2 (obtido={_cod})")
    _vazia = base / "vazia"
    _vazia.mkdir()
    rc, out, err = rodar_main([str(_vazia)])
    check(rc == 0 and "0 arquivo" in out, f"E32 diretorio sem JSON => exit 0 e resumo com 0 arquivos (rc={rc}, saida={ascii(out[-200:])})")

    # --- processo de verdade: __main__, exit code e stdout sem UnicodeEncodeError ---
    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    p = subprocess.run([sys.executable, str(SCRIPT_PATH), str(f_erro)], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", timeout=60, cwd=tmp, env=env)
    check(p.returncode == 1 and "N8N001" in p.stdout, f"E33 processo real: exit 1 e achado no stdout (rc={p.returncode}, err={ascii(p.stderr[:200])})")
    p = subprocess.run([sys.executable, str(SCRIPT_PATH), str(f_limpo)], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", timeout=60, cwd=tmp, env=env)
    check(p.returncode == 0, f"E34 processo real: arquivo limpo => exit 0 (rc={p.returncode})")

    nome_exotico = "Handoff \u2192 Julia \u2014 \U0001F916"
    f_exotico = gravar(base, "exotico.json", wf(tool(nome_exotico, url="={{ $fromAI('a') }}")))
    env_ascii = dict(os.environ)
    env_ascii["PYTHONIOENCODING"] = "ascii"
    p = subprocess.run([sys.executable, str(SCRIPT_PATH), str(f_exotico)], capture_output=True, timeout=60, cwd=tmp, env=env_ascii)
    _out = p.stdout.decode("ascii", errors="replace")
    _err = p.stderr.decode("ascii", errors="replace")
    check(p.returncode == 1 and "N8N001" in _out and "Traceback" not in _err and "UnicodeEncodeError" not in _err,
          f"E35 stdout ASCII (pipe do Windows) com nome de no nao-ASCII: sem UnicodeEncodeError (rc={p.returncode}, err={ascii(_err[:200])})")
    p = subprocess.run([sys.executable, str(SCRIPT_PATH), "--json", str(f_exotico)], capture_output=True, timeout=60, cwd=tmp, env=env_ascii)
    try:
        json.loads(p.stdout.decode("ascii"))
        check(p.returncode == 1, "E36 --json com stdout ASCII e nome nao-ASCII continua sendo JSON valido")
    except Exception as exc:  # noqa: BLE001
        check(False, f"E36 --json com stdout ASCII e nome nao-ASCII continua sendo JSON valido ({type(exc).__name__}: {ascii(str(exc))})")

    # --- rotulos de achados sem no, leitura impossivel, extensao e ajuda ---
    f_webhook = gravar(base, "webhook_sem_erro.json", wf(webhook("Webhook X"), settings={}))
    rc, out, err = rodar_main([str(f_webhook)])
    _l = [x for x in out.splitlines() if "N8N007" in x and "[workflow]" in x]
    check(rc == 0 and len(_l) == 1, f"E37 achado de workflow aparece como [workflow] e WARN nao reprova (rc={rc}, linhas={ascii(_l)})")
    rc, out, err = rodar_main([str(f_quebrado)])
    check(any("N8N000" in x and "[arquivo]" in x for x in out.splitlines()), "E38 achado de arquivo ilegivel aparece como [arquivo]")

    _res = lint.lint_arquivo(base)  # um diretorio no lugar de um arquivo: OSError na leitura
    check(len(_res.achados) == 1 and _res.achados[0].regra == "N8N000" and not _res.ignorado,
          f"E39 caminho que nao da para ler vira N8N000, sem excecao (obtido={ascii([a.regra for a in _res.achados])})")

    f_sem_ext = gravar(base, "export_sem_extensao.txt", _COM_ERRO)
    rc, out, err = rodar_main([str(f_sem_ext)])
    check(rc == 1 and "N8N001" in out, f"E40 arquivo passado explicitamente e analisado mesmo sem extensao .json (rc={rc})")

    try:
        _saida_ajuda = io.StringIO()
        with contextlib.redirect_stdout(_saida_ajuda):
            lint.main(["--help"])
        _cod_ajuda = None
    except SystemExit as exc:
        _cod_ajuda = exc.code
    check(_cod_ajuda == 0 and "CAMINHO" in _saida_ajuda.getvalue() and "--json" in _saida_ajuda.getvalue(),
          f"E41 --help sai com 0 e descreve CAMINHO e --json (codigo={_cod_ajuda})")

    # --- caminho EXPLICITO que nao e workflow = N8N000; o mesmo arquivo achado numa varredura = ignorado ---
    f_manifest = gravar(base, "explicito/MANIFEST.json", {"exportado_em": "2026-11-11", "arquivos": []})
    rc, out, err = rodar_main([str(f_manifest)])
    check(rc == 1 and any("N8N000" in x and "[arquivo]" in x for x in out.splitlines()),
          f"E42 JSON que nao e workflow, passado EXPLICITAMENTE, vira N8N000 e exit 1 (rc={rc}, saida={ascii(out[:200])})")
    _antes_do_resumo = out.split("Resumo")[0]
    check("workflow" in _antes_do_resumo and "nodes" in _antes_do_resumo,
          f"E42b a mensagem explica que nao e export de workflow (sem `nodes`) (obtido={ascii(_antes_do_resumo[:260])})")
    check("Ignorados" not in out, "E42c o explicito nao aparece na lista de ignorados")
    rc, out, err = rodar_main(["--json", str(f_manifest)])
    _r = json.loads(out)
    check(rc == 1 and [a["regra"] for a in _r["achados"]] == ["N8N000"] and _r["resumo"]["ignorados"] == [],
          f"E43 --json: o explicito vira achado N8N000 e NAO entra em `ignorados` (rc={rc}, obtido={ascii(_r['resumo'])})")
    rc, out, err = rodar_main([str(base / "explicito")])
    check(rc == 0 and "N8N000" not in out and "MANIFEST.json" in out,
          f"E44 o MESMO arquivo achado por varredura de diretorio continua so 'ignorado' (rc={rc})")
    rc, out, err = rodar_main([str(base / "explicito"), str(f_manifest)])
    _linhas_arq = [x for x in out.splitlines() if "[arquivo]" in x]
    check(rc == 1 and len(_linhas_arq) == 1,
          f"E45 achado na varredura E nomeado explicitamente: vale o explicito, uma vez so (rc={rc}, linhas={len(_linhas_arq)})")
    _res = lint.lint_arquivo(f_manifest, explicito=True)
    check(len(_res.achados) == 1 and _res.achados[0].regra == "N8N000" and not _res.ignorado,
          "E46 lint_arquivo(explicito=True) devolve N8N000 para JSON que nao e workflow")
    _res = lint.lint_arquivo(f_manifest)
    check(_res.ignorado and not _res.achados, "E47 lint_arquivo() sem `explicito` continua devolvendo 'ignorado'")
    rc, out, err = rodar_main([str(f_limpo), str(f_manifest)])
    check(rc == 1 and "N8N000" in out, f"E48 um explicito que nao e workflow reprova mesmo ao lado de um workflow limpo (rc={rc})")

    # --- diretorio ilegivel durante a varredura: N8N000, nao silencio nem traceback ---
    _walk_original = os.walk

    def _walk_que_falha_em(subdiretorio):
        """os.walk que, ao varrer `top`, avisa por `onerror` que nao leu `top/subdiretorio`."""
        def _walk(top, topdown=True, onerror=None, followlinks=False):
            if onerror is not None:
                onerror(PermissionError(13, "Acesso negado", str(pathlib.Path(top) / subdiretorio)))
            yield from _walk_original(top, topdown, None, followlinks)
        return _walk

    lint.os.walk = _walk_que_falha_em("trancada")
    try:
        rc, out, err = rodar_main([str(base / "explicito")])
    finally:
        lint.os.walk = _walk_original
    _saida_linhas = out.splitlines()
    _i_dir = next((k for k, x in enumerate(_saida_linhas) if x.endswith("/trancada")), None)
    check(rc == 1 and _i_dir is not None and "N8N000" in _saida_linhas[_i_dir + 1] and "[arquivo]" in _saida_linhas[_i_dir + 1],
          f"E49 diretorio que o os.walk nao conseguiu ler vira N8N000 sob o seu proprio nome, e exit 1 (rc={rc}, saida={ascii(out[:260])})")
    check("MANIFEST.json" in out, "E49b o resto da varredura continua (o arquivo legivel do mesmo diretorio e visto)")
    # o relatorio segue a ordem dos caminhos, inclusive para o N8N000 de um diretorio ilegivel
    gravar(base, "ordem/zzz.json", _COM_ERRO)
    lint.os.walk = _walk_que_falha_em("aaa")
    try:
        rc, out, err = rodar_main([str(base / "ordem")])
    finally:
        lint.os.walk = _walk_original
    _linhas_ordem = out.splitlines()
    _i_aaa = next((k for k, x in enumerate(_linhas_ordem) if x.endswith("/aaa")), -1)
    _i_zzz = next((k for k, x in enumerate(_linhas_ordem) if x.endswith("/zzz.json")), -1)
    check(0 <= _i_aaa < _i_zzz, f"E49c a ordem do relatorio e por caminho, tambem para o diretorio ilegivel (aaa={_i_aaa}, zzz={_i_zzz})")

    # --- JSON legivel mas que o Python recusa: inteiro gigante (ValueError) e aninhamento (RecursionError) ---
    _limite_digitos = sys.get_int_max_str_digits()
    try:
        sys.set_int_max_str_digits(640)  # o minimo aceito; o padrao do Python e 4300
        f_gigante = gravar(base, "gigante.json", '{"nodes": [], "n": ' + "9" * 700 + "}")
        rc, out, err = rodar_main([str(f_gigante)])
    finally:
        sys.set_int_max_str_digits(_limite_digitos)
    check(rc == 1 and "N8N000" in out and "gigante.json" in out and "Traceback" not in err,
          f"E50 inteiro maior que o limite de digitos do Python vira N8N000, sem traceback (rc={rc}, saida={ascii(out[:220])})")
    f_aninhado = gravar(base, "aninhado.json", "[" * 60000 + "]" * 60000)
    rc, out, err = rodar_main([str(f_aninhado)])
    check(rc == 1 and "N8N000" in out and "aninhado.json" in out and "Traceback" not in err,
          f"E51 JSON aninhado fundo demais vira N8N000, sem traceback (rc={rc})")


# === GRUPO F - HIGIENE DO PROPRIO SCRIPT (stdlib, sem rede, 3.11) ===========
print("\n--- F: higiene do script ---")
_fonte = SCRIPT_PATH.read_text(encoding="utf-8")
_arvore = ast.parse(_fonte)
_raizes = set()
for _n in ast.walk(_arvore):
    if isinstance(_n, ast.Import):
        _raizes.update(a.name.split(".")[0] for a in _n.names)
    elif isinstance(_n, ast.ImportFrom) and _n.level == 0 and _n.module:
        _raizes.add(_n.module.split(".")[0])
_fora = sorted(r for r in _raizes if r not in sys.stdlib_module_names)
check(not _fora, f"F01 o script importa somente a stdlib (fora da stdlib={ascii(_fora)})")
_rede = sorted(_raizes & {"socket", "ssl", "urllib", "http", "ftplib", "smtplib", "requests", "httpx", "aiohttp", "websockets"})
check(not _rede, f"F02 o script nao importa nada de rede (obtido={ascii(_rede)})")
for _caminho in (SCRIPT_PATH, pathlib.Path(__file__)):
    # Checagem PARCIAL: feature_version so recusa parte da sintaxe nova (nao pega, por exemplo,
    # aspas aninhadas em f-string do 3.12). Quem prova o 3.11 e o job `crm` do CI.
    try:
        ast.parse(_caminho.read_text(encoding="utf-8"), feature_version=(3, 11))
        check(True, f"F03 {_caminho.name} parseia com a gramatica do 3.11 (checagem parcial; a prova e o job crm do CI)")
    except SyntaxError as exc:
        check(False, f"F03 {_caminho.name} parseia com a gramatica do 3.11 ({ascii(str(exc))})")
check(_fonte.lstrip().startswith(('"""', "#!")) and "BIA-RESILIENCIA-01" in _fonte.split('"""')[1],
      "F04 o cabecalho do script cita BIA-RESILIENCIA-01")

# Fumaca: o linter nao pode levantar excecao em nenhum export real do repo, qualquer
# que seja o formato (so a robustez; o CONTEUDO dos achados nao e afirmado aqui).
_REAIS = ROOT / "n8n" / "workflows"
if _REAIS.is_dir():
    _quebrou = []
    _lidos = 0
    for _p in sorted(_REAIS.rglob("*.json")):
        try:
            _res = lint.lint_arquivo(_p)
            _lidos += 1
            if not all(isinstance(a, lint.Achado) for a in _res.achados):
                _quebrou.append(_p.name)
        except Exception as exc:  # noqa: BLE001
            _quebrou.append(f"{_p.name}: {type(exc).__name__}")
    check(not _quebrou, f"F05 lint_arquivo nao levanta excecao em nenhum dos {_lidos} JSON de n8n/workflows (quebrou={ascii(_quebrou)})")
else:
    print("SKIP F05 n8n/workflows ausente")


print()
print(f"{len(executados)} verificacoes executadas.")
if failures:
    print(f"{len(failures)} verificacao(oes) falharam.")
    sys.exit(1)
print("Todas as verificacoes passaram.")
