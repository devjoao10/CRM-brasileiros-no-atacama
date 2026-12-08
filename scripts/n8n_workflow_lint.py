#!/usr/bin/env python
"""
n8n_workflow_lint.py - linter determinístico de exports JSON de workflows do n8n
(BIA-RESILIENCIA-01).

Trava, ANTES do deploy, os anti-padrões que derrubaram a agente Bia (WhatsApp) na
Black Friday de 2026. Causas-raiz (RC1..RC7) e números de produção:
docs/wps/BIA_RESILIENCIA_01_EVIDENCIAS.md. Somente stdlib, Python 3.11+. Só LÊ
arquivos .json: nunca escreve, nunca acessa rede nem o n8n.

Uso
---
    python scripts/n8n_workflow_lint.py [--json] CAMINHO [CAMINHO ...]

CAMINHO é um arquivo .json ou um diretório (varrido recursivamente atrás de *.json).
Aceita o export puro (`{nodes, connections, settings}`) e também o export embrulhado
em `{"data": {...}}` ou `{"workflow": {...}}`. JSON válido que não é workflow (sem
`nodes`, ex.: MANIFEST.json) achado numa VARREDURA de diretório é listado como "ignorado"
e não é erro; já um arquivo NOMEADO na linha de comando que não é workflow vira N8N000
(quem nomeia um arquivo espera que ele seja analisado). Arquivos com BOM UTF-8 são aceitos.

Código de saída
---------------
    0  nenhum achado ERROR (achados WARN não reprovam)
    1  ao menos um achado ERROR (inclui N8N000: arquivo ou diretório que não deu para analisar)
    2  erro de uso: nenhum caminho informado ou caminho inexistente

Regras (ERROR reprova, WARN só informa)
---------------------------------------
N8N001 ERROR  `$fromAI(` em qualquer string de `parameters` de toolHttpRequest. Nessa
              tool (v1.1) o valor de `$fromAI` num `fieldValue` nunca chega do modelo:
              `texto` da nota ficou ausente (422 em 534/534 chamadas) e
              `pronto_para_humano` ficou sempre `false` (600/600). Casa também `$fromai(`
              e `$fromAI (` (qualquer caixa, espaço antes do parêntese), para a regra
              não depender da grafia usada.
N8N002 ERROR  Item de parametersBody/Query/Headers.values[] cujo `valueProvider` não é
              fieldValue, modelRequired ou modelOptional (ex.: uma expressão `=` colada).
N8N003 ERROR  Parâmetro preenchido pelo modelo (valueProvider modelRequired/modelOptional,
              ou placeholder `{nome}` na URL/no jsonBody) com nome numérico
              (`num_*`, `total_*`, `qtd`/`quantidade`/`idade` como palavra inteira - com
              fronteira de identificador, então `idade_crianca` entra e `idades_criancas`
              não - ou exatamente `lead_id`) sem entrada em placeholderDefinitions.values[]
              com `type: number`. Só `number` salva: no n8n (makeParameterZodSchema) `type`
              ausente, `not specified` e `string` viram z.string(). Evidência:
              `Expected string, received number` derrubou o agente 70 vezes.
              Escape, para campo de texto de propósito: `lint-allow:N8N003` em `notes`.
N8N004 ERROR  Texto fixo para o cliente: (a) nó Set com assignment `output`, `resposta`,
              `text` ou `mensagem` cujo valor é literal (não começa com `=`) de 20+
              caracteres; (b) nó Code cujo `jsCode` atribui a `output` (`output: ...`,
              `output = ...`, `output += ...`) um literal de 25+ caracteres em posição de
              VALOR: sozinho, numa concatenação, nos ramos de um ternário (qualquer
              condição: `!ok`, comparação, chamada), em `||`/`??`, à direita de `&&` ou entre
              parênteses (`output = apresentacao + '...'`, `output: ok ? '' : '...'`,
              `output = falhou && '...'`: as formas dos nós "Confirmar encaminhamento" e
              "HUMANO - Conferir fila" da Bia). Escape: `lint-allow:N8N004` em `notes`.
N8N005 WARN   Simple Memory (memoryBufferWindow, memória do processo) em workflow com webhook.
N8N006 WARN   agent com `parameters.options.systemMessage` acima de 20000 caracteres.
N8N007 WARN   Workflow com webhook e sem `settings.errorWorkflow`.
N8N008 ERROR  If/Switch cuja condição (qualquer string de `parameters`) referencia uma flag
              decidida por LLM (`LLM_FLAGS`). O handoff para humano ficava atrás de
              `pronto_para_humano` e nunca disparou.
N8N009 WARN   agent com typeVersion < 2.1 ou sem `parameters.needsFallback == true`.
N8N000 ERROR  (infra, não é regra de workflow) o que não deu para analisar: arquivo
              ilegível (JSON inválido, vazio, fora de UTF-8 ou com valor que o Python recusa,
              como inteiro acima do limite de dígitos), diretório que a varredura não
              conseguiu ler, ou arquivo NOMEADO na linha de comando que não é workflow.

Nós com `disabled: true` são ignorados por TODAS as regras, inclusive na pergunta "o
workflow tem webhook?" (N8N005/N8N007).

Interpretações fixadas (a especificação deixa em aberto)
--------------------------------------------------------
- N8N003 só aceita `type: number` em placeholderDefinitions. `not specified`, `string` e a
  ausência de `type` (que o export omite por ser o default) viram schema string no n8n, então
  são acusados (decisão do coordenador, rodada de correção 1; a especificação original
  aceitava `not specified`).
- Item de parametersBody/Query/Headers SEM `valueProvider` é ignorado por N8N002 e
  N8N003: o n8n aplica o default e só se acusa valor explícito.
- Um achado por string/parâmetro/atribuição ofensora, não um por nó.
- Comparação de typeVersion é numérica; typeVersion ausente ou não numérico não prova
  versão >= 2.1 e é acusado (N8N009).
- N8N008 casa a flag com fronteira de identificador e diferencia maiúsculas:
  `pronto_para_humano_confirmado` é OUTRO campo e não acusa. `LLM_FLAGS` é lida na hora
  da chamada, então pode ser estendida.

Saída
-----
Texto (padrão): achados agrupados por arquivo, uma linha cada
(`SEVERIDADE REGRA [nó] caminho: mensagem`), e um resumo com contagem por regra e por
arquivo. Com `--json`: um objeto `{"achados": [...], "resumo": {...}}`, sempre em ASCII
puro (ensure_ascii), portanto JSON válido em qualquer codificação de console; cada achado
tem arquivo, regra, severidade, no, caminho e mensagem. A ordem é determinística:
arquivos por caminho; dentro do arquivo, achados do workflow primeiro, depois por
posição do nó no export, regra e caminho.

Limitações conhecidas
---------------------
- Análise estática do JSON: não resolve `connections`, não avalia expressões e não confere
  se o modelo reserva do agente existe de fato (N8N009 olha só `needsFallback`).
- N8N004(b) é léxico, não um parser de JS completo: lê só o valor atribuído a `output`
  (operandos, `+ || ?? && ? :`, grupos entre parênteses até 20 níveis; chamadas, índices,
  arrays e objetos são pulados por inteiro). Logo não vê texto montado antes de atribuir
  (`const msg = '...'; output = msg`) nem literal passado a função (`output = f('texto')`,
  de propósito: o valor é o retorno); ignora regex literal (`/'/`). `output` citado DENTRO
  de um literal (prompt com `{"output": "x"}`, `'Use output = '`) é descartado: só conta
  quando a atribuição está no código. Só `jsCode` (não Python); só Set v3
  (`assignments.assignments`), não Set v1/v2.
- Lê os `nodes` do export (o rascunho); a cópia em `activeVersion` não é analisada.
- N8N003 procura placeholders `{nome}` só em `url` e `jsonBody` (fora de blocos `{{ }}`).
- N8N005/N8N007 só reconhecem `n8n-nodes-base.webhook` como entrada.
- N8N006 mede o tamanho do string no export (inclui o `=` e as expressões não resolvidas).
"""

import argparse
import json
import os
import re
import sys
from bisect import bisect_left, bisect_right
from collections.abc import Iterator
from dataclasses import dataclass, replace
from pathlib import Path
from typing import NamedTuple

ERROR = "ERROR"
WARN = "WARN"

# --- Tipos de nó -------------------------------------------------------------
TIPO_TOOL_HTTP = "@n8n/n8n-nodes-langchain.toolHttpRequest"
TIPO_AGENTE = "@n8n/n8n-nodes-langchain.agent"
TIPO_MEMORIA = "@n8n/n8n-nodes-langchain.memoryBufferWindow"
TIPO_WEBHOOK = "n8n-nodes-base.webhook"
TIPO_SET = "n8n-nodes-base.set"
TIPO_CODE = "n8n-nodes-base.code"
TIPOS_CONDICIONAIS = frozenset({"n8n-nodes-base.if", "n8n-nodes-base.switch"})

# --- Parâmetros das regras ---------------------------------------------------
# Flags que o LLM decide (booleano escolhido pelo modelo). Conjunto mutável de
# propósito: quem mantém os workflows pode acrescentar flags sem editar as regras.
LLM_FLAGS = {"pronto_para_humano"}

SECOES_DE_PARAMETROS = ("parametersBody", "parametersQuery", "parametersHeaders")
PROVEDORES_VALIDOS = frozenset({"fieldValue", "modelRequired", "modelOptional"})
PROVEDORES_DO_MODELO = frozenset({"modelRequired", "modelOptional"})
# No n8n o schema da tool só vira número com `type: number`; `not specified`, `string` e a
# ausência de `type` viram z.string() (makeParameterZodSchema).
TIPO_QUE_ACEITA_NUMERO = "number"
# `num_`/`total_` e as raízes qtd/quantidade/idade como palavra inteira (fronteira de
# identificador: depois da raiz não vem letra minúscula). `idades_criancas` - coluna de
# TEXTO ("5,8") - fica de fora; `idade_crianca`, `idade` e `idadeCrianca` entram.
RE_NOME_NUMERICO = re.compile(r"^(?:num_|total_|(?:qtd|quantidade|idade)(?![a-z]))")
NOME_NUMERICO_EXATO = "lead_id"

CAMPOS_DE_RESPOSTA_NO_SET = frozenset({"output", "resposta", "text", "mensagem"})
MIN_CARACTERES_TEXTO_FIXO_SET = 20
MIN_CARACTERES_TEXTO_FIXO_CODE = 25
MARCADOR_DE_PERMISSAO = "lint-allow:"

LIMITE_SYSTEM_MESSAGE = 20000
VERSAO_MINIMA_AGENTE = 2.1

# Regra -> (severidade, título curto). Fonte única: a severidade de cada achado sai daqui.
REGRAS = {
    "N8N000": (ERROR, "arquivo ou diretório que não deu para analisar"),
    "N8N001": (ERROR, "`$fromAI(` em toolHttpRequest"),
    "N8N002": (ERROR, "valueProvider inválido em toolHttpRequest"),
    "N8N003": (ERROR, "parâmetro numérico do modelo sem tipo number"),
    "N8N004": (ERROR, "texto fixo para o cliente (Set/Code)"),
    "N8N005": (WARN, "Simple Memory em workflow com webhook"),
    "N8N006": (WARN, f"systemMessage acima de {LIMITE_SYSTEM_MESSAGE} caracteres"),
    "N8N007": (WARN, "webhook sem settings.errorWorkflow"),
    "N8N008": (ERROR, "If/Switch depende de flag decidida por LLM"),
    "N8N009": (WARN, "agente sem modelo reserva"),
}

# --- Expressões regulares ----------------------------------------------------
RE_FROM_AI = re.compile(r"\$fromai\s*\(", re.IGNORECASE)
RE_NOME_SIMPLES = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
RE_BLOCO_DE_EXPRESSAO = re.compile(r"\{\{.*?\}\}", re.DOTALL)
RE_PLACEHOLDER = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*)\}")
RE_INTERPOLACAO_JS = re.compile(r"\$\{[^}]*\}")

_ASPA_OPCIONAL = "[\"']?"
# Literal de string do JS: aspas simples, duplas ou crase (template literal).
_LITERAL_JS = r"(?:'(?:[^'\\\r\n]|\\.)*'|\"(?:[^\"\\\r\n]|\\.)*\"|`(?:[^`\\]|\\.)*`)"
# `output` do lado ESQUERDO de uma atribuição (o valor é lido por `_valores_literais`):
#   - propriedade de objeto literal: `{ output: ... }`, `, "output": ...`;
#   - atribuição: `output = ...`, `output += ...`, `const output = ...`,
#     `item.json.output = ...`, `$json['output'] = ...`.
# Ficam de fora: comparação (`===`, `==`, `!==`) e arrow function (`=>`), pelo lookahead;
# ternário com `output` no ramo (`ok ? output : '...'`), porque a propriedade exige `{`
# ou `,` antes; e nomes parecidos (`outputs`, `saida_output`), pela fronteira de identificador.
RE_LADO_ESQUERDO_DE_OUTPUT = re.compile(
    r"(?:[{,]\s*" + _ASPA_OPCIONAL + r"output" + _ASPA_OPCIONAL + r"\s*:"
    r"|(?<![\w$])" + _ASPA_OPCIONAL + r"output" + _ASPA_OPCIONAL + r"\]?\s*\+?=(?![=>]))"
)
# Strings e comentários na MESMA alternância: `//` dentro de string não é comentário e
# aspas dentro de comentário não abrem string.
RE_TOKEN_JS = re.compile(
    r"(?P<texto>" + _LITERAL_JS + r")"
    r"|(?P<comentario>//[^\r\n]*|/\*.*?\*/)",
    re.DOTALL,
)
# Tokens do valor atribuído a `output`. Espaços e quebras de linha são descartados.
RE_TOKEN_EXPRESSAO = re.compile(
    r"(?P<espaco>\s+)"
    r"|(?P<texto>" + _LITERAL_JS + r")"
    r"|(?P<palavra>[\w$]+)"
    r"|(?P<operador>===|!==|\*\*|\?\?|\?\.|\|\||&&|==|!=|<=|>=|=>|\+=|\+\+|--|[-+*/%<>=!?:&|^~.])"
    r"|(?P<pontuacao>[()\[\]{};,])"
    r"|(?P<outro>.)",
    re.DOTALL,
)
# Posições de VALOR: um literal só pode ser o valor da expressão se o operador à sua esquerda
# é `+`, `||`, `??`, `&&`, `?` ou `:` (ou não há nenhum) e o da direita é `+`, `||`, `??`
# ou `:` (ou não há nenhum). Qualquer outro vizinho - comparação, aritmética, `?` ou `&&`
# logo depois (o literal seria a condição ou um operando de teste) - tira o literal do jogo.
OPERADORES_A_ESQUERDA_DO_VALOR = frozenset({"+", "||", "??", "&&", "?", ":"})
OPERADORES_A_DIREITA_DO_VALOR = frozenset({"+", "||", "??", ":"})
OPERADORES_BINARIOS = OPERADORES_A_ESQUERDA_DO_VALOR | frozenset(
    {"===", "!==", "==", "!=", "<=", ">=", "<", ">", "-", "*", "/", "%", "**", "|", "&", "^"}
)
OPERADORES_UNARIOS = frozenset({"!", "-", "+", "~", "++", "--"})
PALAVRAS_UNARIAS = frozenset({"typeof", "void", "await", "new", "delete"})
PROFUNDIDADE_MAXIMA_DE_GRUPO = 20  # parênteses aninhados lidos; além disso o grupo é opaco


@dataclass(frozen=True)
class Achado:
    """Um problema encontrado. `no` é None quando o achado é do workflow (ou do arquivo)."""

    regra: str
    severidade: str
    mensagem: str
    no: str | None = None
    caminho: str = ""
    arquivo: str = ""

    def como_dict(self) -> dict:
        return {
            "arquivo": self.arquivo,
            "regra": self.regra,
            "severidade": self.severidade,
            "no": self.no,
            "caminho": self.caminho,
            "mensagem": self.mensagem,
        }


@dataclass(frozen=True)
class ResultadoArquivo:
    """O que sobrou da análise de um arquivo. `ignorado`: JSON válido que não é workflow."""

    arquivo: str
    achados: tuple[Achado, ...] = ()
    ignorado: bool = False


@dataclass(frozen=True)
class Alvo:
    """Um arquivo a analisar. `explicito`: foi NOMEADO na linha de comando, em vez de achado
    numa varredura de diretório - um JSON que não é workflow só é "ignorado" no segundo caso."""

    caminho: Path
    explicito: bool = False


class _Token(NamedTuple):
    tipo: str  # texto | palavra | operador | pontuacao | outro
    texto: str
    pos: int


# --- Utilidades --------------------------------------------------------------
def _como_dict(valor) -> dict:
    return valor if isinstance(valor, dict) else {}


def _como_lista(valor) -> list:
    return valor if isinstance(valor, list) else []


def _tipo_do_no(no: dict) -> str:
    tipo = no.get("type")
    return tipo if isinstance(tipo, str) else ""


def _nome_do_no(no: dict) -> str:
    nome = no.get("name")
    return nome if isinstance(nome, str) else "<sem nome>"


def _resumir(valor, limite: int = 60) -> str:
    """Versão curta, numa linha só, para mostrar um valor dentro de uma mensagem."""
    texto = valor if isinstance(valor, str) else repr(valor)
    texto = " ".join(texto.split())
    return texto if len(texto) <= limite else texto[: limite - 3] + "..."


def _juntar(caminho: str, chave) -> str:
    chave = str(chave)
    if RE_NOME_SIMPLES.fullmatch(chave):
        return f"{caminho}.{chave}"
    return f'{caminho}["{chave}"]'


def _percorrer_strings(valor, caminho: str) -> Iterator[tuple[str, str]]:
    """(caminho, texto) de TODA string dentro de `valor`, em ordem estável."""
    if isinstance(valor, str):
        yield caminho, valor
    elif isinstance(valor, dict):
        for chave, filho in valor.items():
            yield from _percorrer_strings(filho, _juntar(caminho, chave))
    elif isinstance(valor, list):
        for indice, filho in enumerate(valor):
            yield from _percorrer_strings(filho, f"{caminho}[{indice}]")


def _achado(regra: str, no: dict | None, caminho: str, mensagem: str) -> Achado:
    severidade = REGRAS[regra][0]
    return Achado(regra, severidade, mensagem, None if no is None else _nome_do_no(no), caminho)


def _permitido(no: dict, regra: str) -> bool:
    """True se `notes` do nó traz o escape explícito `lint-allow:<REGRA>`."""
    notas = no.get("notes")
    return isinstance(notas, str) and f"{MARCADOR_DE_PERMISSAO}{regra}" in notas


def _itens_de_parametros(parametros: dict) -> Iterator[tuple[str, int, dict]]:
    """(seção, índice, item) de parametersBody/Query/Headers.values[] que são objetos."""
    for secao in SECOES_DE_PARAMETROS:
        for indice, item in enumerate(_como_lista(_como_dict(parametros.get(secao)).get("values"))):
            if isinstance(item, dict):
                yield secao, indice, item


def _placeholders(texto: str) -> list[str]:
    """Nomes `{nome}` de um texto. Em expressões (`=...`) os blocos `{{ }}` são código JS
    e saem antes: `{total_dias}` ali é shorthand de objeto, não placeholder."""
    if texto.startswith("="):
        texto = RE_BLOCO_DE_EXPRESSAO.sub(" ", texto)
    return RE_PLACEHOLDER.findall(texto)


def _nome_parece_numerico(nome: str) -> bool:
    return nome == NOME_NUMERICO_EXATO or RE_NOME_NUMERICO.match(nome) is not None


def _declara_type_number(parametros: dict, nome: str) -> bool:
    """Há entrada em placeholderDefinitions para `nome` com `type: number`? Qualquer outro
    caso - `not specified`, `string`, `type` ausente - o n8n transforma em schema string."""
    entradas = _como_lista(_como_dict(parametros.get("placeholderDefinitions")).get("values"))
    return any(
        isinstance(entrada, dict) and entrada.get("name") == nome and entrada.get("type") == TIPO_QUE_ACEITA_NUMERO
        for entrada in entradas
    )


def _versao_numerica(valor) -> float | None:
    if isinstance(valor, bool):
        return None
    if isinstance(valor, (int, float)):
        return float(valor)
    if isinstance(valor, str):
        try:
            return float(valor)
        except ValueError:
            return None
    return None


def _sem_comentarios_js(codigo: str) -> str:
    """Troca comentários por espaços (mantém quebras de linha e posições) sem tocar nas
    strings, para o `output = '...'` de um comentário não virar achado."""

    def trocar(m: re.Match) -> str:
        if m.group("comentario") is None:
            return m.group(0)
        return re.sub(r"[^\r\n]", " ", m.group(0))

    return RE_TOKEN_JS.sub(trocar, codigo)


# --- Regras por nó -----------------------------------------------------------
def _n8n001(no: dict) -> Iterator[Achado]:
    if _tipo_do_no(no) != TIPO_TOOL_HTTP:
        return
    for caminho, texto in _percorrer_strings(no.get("parameters"), "parameters"):
        if RE_FROM_AI.search(texto):
            yield _achado(
                "N8N001", no, caminho,
                "`$fromAI(` em tool HTTP: nessa tool (v1.1) o valor não chega do modelo - o campo "
                "some ou cai no default (nota sem `texto`, `pronto_para_humano` sempre false; RC3/RC4). "
                "Use modelRequired/modelOptional ou calcule o valor em código antes da tool.",
            )


def _n8n002(no: dict) -> Iterator[Achado]:
    if _tipo_do_no(no) != TIPO_TOOL_HTTP:
        return
    for secao, indice, item in _itens_de_parametros(_como_dict(no.get("parameters"))):
        if "valueProvider" not in item:
            continue  # sem a chave, o n8n aplica o default: não há o que acusar
        provedor = item["valueProvider"]
        if isinstance(provedor, str) and provedor in PROVEDORES_VALIDOS:
            continue
        yield _achado(
            "N8N002", no, f"parameters.{secao}.values[{indice}].valueProvider",
            f"valueProvider inválido (`{_resumir(provedor)}`): os valores aceitos são fieldValue, "
            "modelRequired e modelOptional. Expressão colada no seletor não define valor nem tipo "
            "do parâmetro (RC2).",
        )


def _candidatos_n8n003(parametros: dict) -> dict[str, tuple[str, str]]:
    """nome -> (caminho, origem) dos parâmetros que o MODELO preenche, na ordem do export."""
    candidatos = {}
    for secao, indice, item in _itens_de_parametros(parametros):
        provedor = item.get("valueProvider")
        nome = item.get("name")
        if isinstance(provedor, str) and provedor in PROVEDORES_DO_MODELO and isinstance(nome, str):
            candidatos.setdefault(nome, (f"parameters.{secao}.values[{indice}]", f"{secao}, {provedor}"))
    for campo, origem in (("url", "placeholder na URL"), ("jsonBody", "placeholder no corpo")):
        texto = parametros.get(campo)
        if isinstance(texto, str):
            for nome in _placeholders(texto):
                candidatos.setdefault(nome, (f"parameters.{campo}", origem))
    return candidatos


def _n8n003(no: dict) -> Iterator[Achado]:
    if _tipo_do_no(no) != TIPO_TOOL_HTTP or _permitido(no, "N8N003"):
        return
    parametros = _como_dict(no.get("parameters"))
    for nome, (caminho, origem) in _candidatos_n8n003(parametros).items():
        if _nome_parece_numerico(nome) and not _declara_type_number(parametros, nome):
            yield _achado(
                "N8N003", no, caminho,
                f"parâmetro `{nome}` ({origem}) é preenchido pelo modelo e tem nome numérico, mas "
                "placeholderDefinitions não o declara com `type: number`: no n8n o schema da tool vira "
                "string com `type` ausente, `not specified` ou `string`, e o modelo que mandar número "
                "derruba o agente ('Expected string, received number'; RC2). Declare `type: number`; "
                "se o campo for texto de propósito (ex.: a lista \"5,8\"), marque `lint-allow:N8N003` "
                "em `notes` do nó.",
            )


def _texto_fixo_no_set(no: dict) -> Iterator[Achado]:
    atribuicoes = _como_dict(_como_dict(no.get("parameters")).get("assignments")).get("assignments")
    for indice, atribuicao in enumerate(_como_lista(atribuicoes)):
        if not isinstance(atribuicao, dict):
            continue
        campo, valor = atribuicao.get("name"), atribuicao.get("value")
        if not (isinstance(campo, str) and campo in CAMPOS_DE_RESPOSTA_NO_SET):
            continue
        if not isinstance(valor, str) or valor.startswith("="):
            continue  # número/booleano, ou expressão (não é texto fixo)
        if len(valor) >= MIN_CARACTERES_TEXTO_FIXO_SET:
            yield _achado(
                "N8N004", no, f"parameters.assignments.assignments[{indice}].value",
                f"texto fixo de {len(valor)} caracteres em `{campo}` (\"{_resumir(valor, 40)}\"): o cliente "
                "receberia essa frase pronta, desligada do que o LLM disse (RC6). Gere a resposta por LLM "
                "a partir do estado real; se não for texto ao cliente, marque `lint-allow:N8N004` em `notes`.",
            )


def _tokenizar(codigo: str) -> list[_Token]:
    return [
        _Token(casou.lastgroup, casou.group(), casou.start())
        for casou in RE_TOKEN_EXPRESSAO.finditer(codigo)
        if casou.lastgroup != "espaco"
    ]


def _depois_do_fechamento(tokens: list[_Token], i: int) -> int:
    """tokens[i] abre `(`, `[` ou `{`: índice logo depois do fechamento correspondente, ou
    len(tokens) se o código acaba antes de fechar."""
    nivel = 0
    for j in range(i, len(tokens)):
        if tokens[j].tipo != "pontuacao":
            continue
        if tokens[j].texto in "([{":
            nivel += 1
        elif tokens[j].texto in ")]}":
            nivel -= 1
            if nivel == 0:
                return j + 1
    return len(tokens)


def _depois_dos_sufixos(tokens: list[_Token], i: int) -> int:
    """Pula o que gruda num operando: `.nome`, `?.nome`, `[...]` (índice) e `(...)` (chamada)."""
    n = len(tokens)
    while i < n:
        tok = tokens[i]
        if tok.tipo == "operador" and tok.texto in (".", "?.") and i + 1 < n and tokens[i + 1].tipo == "palavra":
            i += 2
        elif tok.tipo == "operador" and tok.texto == "?." and i + 1 < n and tokens[i + 1].texto in ("(", "["):
            i += 1
        elif tok.tipo == "pontuacao" and tok.texto in ("(", "["):
            i = _depois_do_fechamento(tokens, i)
        else:
            break
    return i


def _texto_fixo_do_literal(literal: str) -> str:
    """Conteúdo do literal; numa crase, sem o que está em `${...}`."""
    conteudo = literal[1:-1]
    return RE_INTERPOLACAO_JS.sub("", conteudo) if literal[0] == "`" else conteudo


def _valores_literais(tokens: list[_Token], i: int, profundidade: int = 0) -> list[tuple[str, int]]:
    """Lê a expressão JS que começa em tokens[i] e devolve [(texto, posição)] dos literais de
    string que podem ser o VALOR dela: os dos ramos de um ternário, de `||`/`??`, o da direita
    de `&&` e os de uma concatenação, inclusive entre parênteses. Ficam de fora o literal que é
    condição ou lado de uma comparação, o argumento de uma chamada, o índice, o que está dentro
    de array/objeto e o negado (`!`, `typeof`...). A expressão termina em `;`, `,`, num
    fechamento sem abertura, em dois operandos seguidos (fim de statement) ou no fim do código.
    Nunca levanta exceção: código truncado ou estranho só rende menos literais."""
    operandos = []  # (literais, negado) de cada operando, em ordem
    operadores = []  # operadores[k] fica entre operandos[k] e operandos[k + 1]
    esperando_operando = True
    negado = False
    n = len(tokens)
    while i < n:
        tok = tokens[i]
        if not esperando_operando:
            if tok.tipo != "operador" or tok.texto not in OPERADORES_BINARIOS:
                break
            operadores.append(tok.texto)
            esperando_operando = True
            i += 1
            continue
        if (tok.tipo == "operador" and tok.texto in OPERADORES_UNARIOS) or (
            tok.tipo == "palavra" and tok.texto in PALAVRAS_UNARIAS
        ):
            negado = True
            i += 1
            continue
        if tok.tipo == "texto":
            literais = [(_texto_fixo_do_literal(tok.texto), tok.pos)]
            i += 1
        elif tok.tipo == "pontuacao" and tok.texto == "(":
            ler_grupo = profundidade < PROFUNDIDADE_MAXIMA_DE_GRUPO
            literais = _valores_literais(tokens, i + 1, profundidade + 1) if ler_grupo else []
            i = _depois_do_fechamento(tokens, i)
        elif tok.tipo == "pontuacao" and tok.texto in ("[", "{"):
            literais = []
            i = _depois_do_fechamento(tokens, i)
        elif tok.tipo == "palavra":
            literais = []
            i += 1
        else:
            break
        i = _depois_dos_sufixos(tokens, i)
        operandos.append((literais, negado))
        negado = False
        esperando_operando = False
    valores = []
    for k, (literais, nega) in enumerate(operandos):
        esquerda = operadores[k - 1] if k > 0 else None
        direita = operadores[k] if k < len(operadores) else None
        if nega:
            continue
        if esquerda is not None and esquerda not in OPERADORES_A_ESQUERDA_DO_VALOR:
            continue
        if direita is not None and direita not in OPERADORES_A_DIREITA_DO_VALOR:
            continue
        valores.extend(literais)
    return valores


def _dentro_de_literal(tokens: list[_Token], posicoes: list[int], inicio: int) -> bool:
    """O `output` achado em `inicio` está escrito DENTRO de um literal de string (um prompt com
    exemplo de JSON, uma instrução...) e portanto não é código? A única exceção é a chave entre
    aspas que é o literal inteiro: `$json['output'] = ...` começa na aspa do literal `'output'`."""
    i = bisect_right(posicoes, inicio) - 1
    if i < 0:
        return False
    tok = tokens[i]
    if tok.tipo != "texto" or inicio >= tok.pos + len(tok.texto):
        return False
    return not (inicio == tok.pos and tok.texto[1:-1] == "output")


def _texto_fixo_no_code(no: dict) -> Iterator[Achado]:
    codigo = _como_dict(no.get("parameters")).get("jsCode")
    if not isinstance(codigo, str):
        return
    limpo = _sem_comentarios_js(codigo)
    tokens = _tokenizar(limpo)
    posicoes = [tok.pos for tok in tokens]
    for casou in RE_LADO_ESQUERDO_DE_OUTPUT.finditer(limpo):
        if _dentro_de_literal(tokens, posicoes, casou.start()):
            continue
        valores = _valores_literais(tokens, bisect_left(posicoes, casou.end()))
        fixo = next(((t, p) for t, p in valores if len(t) >= MIN_CARACTERES_TEXTO_FIXO_CODE), None)
        if fixo is None:
            continue  # um achado por atribuição: o primeiro literal fixo basta
        texto, pos = fixo
        linha = limpo.count("\n", 0, pos) + 1
        yield _achado(
            "N8N004", no, "parameters.jsCode",
            f"linha {linha}: literal de {len(texto)} caracteres atribuído a `output` "
            f"(\"{_resumir(texto, 40)}\") - texto fixo para o cliente (RC6). Gere a resposta por LLM "
            "a partir do estado real; se não for texto ao cliente, marque `lint-allow:N8N004` em `notes`.",
        )


def _n8n004(no: dict) -> Iterator[Achado]:
    tipo = _tipo_do_no(no)
    if tipo not in (TIPO_SET, TIPO_CODE) or _permitido(no, "N8N004"):
        return
    yield from (_texto_fixo_no_set(no) if tipo == TIPO_SET else _texto_fixo_no_code(no))


def _n8n006(no: dict) -> Iterator[Achado]:
    if _tipo_do_no(no) != TIPO_AGENTE:
        return
    prompt = _como_dict(_como_dict(no.get("parameters")).get("options")).get("systemMessage")
    if isinstance(prompt, str) and len(prompt) > LIMITE_SYSTEM_MESSAGE:
        yield _achado(
            "N8N006", no, "parameters.options.systemMessage",
            f"systemMessage com {len(prompt)} caracteres (limite {LIMITE_SYSTEM_MESSAGE}): prompt gigante "
            "encarece, deixa a agente lenta e dilui as regras (RC7). Mova dados voláteis para tool "
            "ou base de conhecimento.",
        )


def _n8n008(no: dict) -> Iterator[Achado]:
    if _tipo_do_no(no) not in TIPOS_CONDICIONAIS:
        return
    for flag in sorted(LLM_FLAGS):  # lida agora: LLM_FLAGS pode ter sido estendida
        fronteira = re.compile(r"(?<!\w)" + re.escape(flag) + r"(?!\w)")
        for caminho, texto in _percorrer_strings(no.get("parameters"), "parameters"):
            if fronteira.search(texto):
                yield _achado(
                    "N8N008", no, caminho,
                    f"a condição usa `{flag}`, flag decidida pelo LLM: o handoff para humano ficava atrás "
                    "dela e nunca disparou (RC1). Decida em código determinístico, a partir do estado real.",
                )


def _n8n009(no: dict) -> Iterator[Achado]:
    if _tipo_do_no(no) != TIPO_AGENTE:
        return
    motivos = []
    versao = _versao_numerica(no.get("typeVersion"))
    if versao is None:
        motivos.append(f"typeVersion ausente ou não numérico ({_resumir(no.get('typeVersion'))})")
    elif versao < VERSAO_MINIMA_AGENTE:
        motivos.append(f"typeVersion {versao:g} (< {VERSAO_MINIMA_AGENTE:g})")
    if _como_dict(no.get("parameters")).get("needsFallback") is not True:
        motivos.append("parameters.needsFallback ausente ou diferente de true")
    if motivos:
        yield _achado(
            "N8N009", no, "parameters.needsFallback",
            f"agente sem modelo reserva: {' e '.join(motivos)}. Se o modelo principal falha (429/503), "
            "a execução cai no ramo de erro. Use agente >= 2.1 com needsFallback=true e um segundo modelo.",
        )


_REGRAS_POR_NO = (_n8n001, _n8n002, _n8n003, _n8n004, _n8n006, _n8n008, _n8n009)


# --- Regras de workflow ------------------------------------------------------
def _regras_de_workflow(nos: list[tuple[int, dict]], settings) -> Iterator[tuple[int, Achado]]:
    """(posição, achado) das regras que dependem de o workflow ter webhook."""
    webhooks = [no for _, no in nos if _tipo_do_no(no) == TIPO_WEBHOOK]
    if not webhooks:
        return
    for indice, no in nos:
        if _tipo_do_no(no) == TIPO_MEMORIA:
            yield indice, _achado(
                "N8N005", no, "",
                "Simple Memory (memoryBufferWindow) fica na memória do processo do n8n: some a cada restart "
                "ou nova versão do workflow e duplica o histórico que o Conversas já envia (RC7). "
                "Use uma só fonte de memória, vinda do banco.",
            )
    erro_workflow = _como_dict(settings).get("errorWorkflow")
    if not (isinstance(erro_workflow, str) and erro_workflow.strip()):
        nomes = ", ".join(_nome_do_no(no) for no in webhooks)
        yield -1, _achado(
            "N8N007", None, "settings.errorWorkflow",
            f"workflow com webhook ({nomes}) sem settings.errorWorkflow: falha de execução não gera "
            "incidente nem alerta para a equipe. Aponte para um workflow com Error Trigger.",
        )


def extrair_workflow(dados) -> dict | None:
    """O dict do workflow dentro do JSON lido, ou None se não for um export de workflow.
    Aceita o export puro, `{"data": {...}}` e `{"workflow": {...}}`."""
    if not isinstance(dados, dict):
        return None
    if isinstance(dados.get("nodes"), list):
        return dados
    for chave in ("data", "workflow"):
        interno = extrair_workflow(dados.get(chave))
        if interno is not None:
            return interno
    return None


def lint_workflow(workflow, arquivo: str = "") -> list[Achado]:
    """Achados de um workflow (dict já carregado), em ordem determinística: os do workflow
    primeiro; depois por posição do nó no export, regra e caminho. Nós desligados
    (`disabled: true`) não entram em regra nenhuma."""
    workflow = _como_dict(workflow)
    nos = [
        (indice, no)
        for indice, no in enumerate(_como_lista(workflow.get("nodes")))
        if isinstance(no, dict) and no.get("disabled") is not True
    ]
    encontrados = []
    for indice, no in nos:
        for regra in _REGRAS_POR_NO:
            encontrados.extend((indice, achado) for achado in regra(no))
    encontrados.extend(_regras_de_workflow(nos, workflow.get("settings")))
    encontrados.sort(key=lambda par: (par[0], par[1].regra, par[1].caminho))
    return [replace(achado, arquivo=arquivo) for _, achado in encontrados]


# --- Arquivos ----------------------------------------------------------------
def _problema_no_arquivo(arquivo: str, motivo: str) -> ResultadoArquivo:
    """O arquivo (ou diretório) não pôde ser analisado: um achado N8N000, que reprova."""
    return ResultadoArquivo(
        arquivo,
        (Achado("N8N000", REGRAS["N8N000"][0], motivo, None, "", arquivo),),
    )


def lint_arquivo(caminho: str | os.PathLike, explicito: bool = False) -> ResultadoArquivo:
    """Lê um .json e devolve o `ResultadoArquivo`. Arquivo ilegível vira achado N8N000. JSON
    válido que não é workflow vira `ignorado=True` quando achado numa varredura de diretório;
    se foi NOMEADO na linha de comando (`explicito=True`) vira N8N000: quem nomeia um arquivo
    espera que ele seja analisado, e "ignorar" em silêncio deixaria o erro passar."""
    arquivo = Path(caminho).as_posix()
    try:
        bruto = Path(caminho).read_bytes()
    except OSError as erro:
        return _problema_no_arquivo(arquivo, f"não foi possível ler o arquivo: {erro.strerror or erro}")
    try:
        texto = bruto.decode("utf-8-sig")
    except UnicodeDecodeError as erro:
        return _problema_no_arquivo(
            arquivo, f"o arquivo não é UTF-8 válido (byte {erro.start}); salve o export como UTF-8"
        )
    try:
        dados = json.loads(texto)
    except json.JSONDecodeError as erro:
        return _problema_no_arquivo(arquivo, f"JSON inválido (linha {erro.lineno}, coluna {erro.colno}): {erro.msg}")
    except RecursionError:
        return _problema_no_arquivo(arquivo, "JSON aninhado fundo demais para ser lido")
    except ValueError as erro:  # JSONDecodeError já saiu acima; sobra, por ex., inteiro além do limite de dígitos
        return _problema_no_arquivo(arquivo, f"JSON com valor que o Python se recusa a ler: {_resumir(str(erro), 100)}")
    workflow = extrair_workflow(dados)
    if workflow is None:
        if explicito:
            return _problema_no_arquivo(
                arquivo,
                "o arquivo não é um export de workflow n8n (JSON sem `nodes`): confira se é o arquivo certo",
            )
        return ResultadoArquivo(arquivo, (), ignorado=True)
    return ResultadoArquivo(arquivo, tuple(lint_workflow(workflow, arquivo)))


def coletar_arquivos(entradas: list[str | os.PathLike]) -> tuple[list[Alvo], list[ResultadoArquivo]]:
    """Expande arquivos e diretórios (recursivo, só *.json) em alvos ordenados por caminho e
    sem repetição, mesmo que o arquivo venha por dois caminhos (o nome explícito vale mais que
    o achado na varredura). Devolve também um N8N000 para cada diretório que a varredura não
    conseguiu ler: pular em silêncio deixaria arquivos sem análise e o CI verde."""
    por_identidade: dict[str, Alvo] = {}
    ilegiveis: list[ResultadoArquivo] = []

    def registrar(caminho: Path, explicito: bool) -> None:
        chave = os.path.normcase(os.path.realpath(caminho))
        anterior = por_identidade.get(chave)
        if anterior is None or (explicito and not anterior.explicito):
            por_identidade[chave] = Alvo(caminho, explicito)

    def diretorio_ilegivel(erro: OSError) -> None:
        pasta = Path(erro.filename).as_posix() if erro.filename else "<diretório desconhecido>"
        ilegiveis.append(_problema_no_arquivo(pasta, f"não foi possível ler o diretório: {erro.strerror or erro}"))

    for entrada in entradas:
        if os.path.isdir(entrada):
            for pasta, subpastas, nomes in os.walk(entrada, onerror=diretorio_ilegivel):
                subpastas.sort()
                for nome in sorted(nomes):
                    if nome.lower().endswith(".json"):
                        registrar(Path(pasta) / nome, explicito=False)
        else:
            registrar(Path(entrada), explicito=True)
    return sorted(por_identidade.values(), key=lambda alvo: alvo.caminho.as_posix()), ilegiveis


# --- Saída -------------------------------------------------------------------
def _resumo(resultados: list[ResultadoArquivo]) -> dict:
    achados = [a for r in resultados for a in r.achados]
    por_regra = {}
    for achado in achados:
        por_regra[achado.regra] = por_regra.get(achado.regra, 0) + 1
    por_arquivo = {
        r.arquivo: {
            ERROR: sum(1 for a in r.achados if a.severidade == ERROR),
            WARN: sum(1 for a in r.achados if a.severidade == WARN),
        }
        for r in resultados
        if r.achados
    }
    return {
        "arquivos": len(resultados),
        "ignorados": [r.arquivo for r in resultados if r.ignorado],
        "erros": sum(1 for a in achados if a.severidade == ERROR),
        "avisos": sum(1 for a in achados if a.severidade == WARN),
        "por_regra": dict(sorted(por_regra.items())),
        "por_arquivo": por_arquivo,
    }


def _linha_do_achado(achado: Achado) -> str:
    if achado.no is not None:
        alvo = f"[{achado.no}]"
    else:
        alvo = "[arquivo]" if achado.regra == "N8N000" else "[workflow]"
    onde = f" {achado.caminho}:" if achado.caminho else ":"
    return f"{achado.severidade:<5} {achado.regra} {alvo}{onde} {achado.mensagem}"


def _texto_do_relatorio(resultados: list[ResultadoArquivo]) -> str:
    resumo = _resumo(resultados)
    linhas = []
    for resultado in resultados:
        if resultado.achados:
            linhas.append(resultado.arquivo)
            linhas.extend("  " + _linha_do_achado(a) for a in resultado.achados)
            linhas.append("")
    total = resumo["erros"] + resumo["avisos"]
    linhas.append(
        f"Resumo: {resumo['arquivos']} arquivo(s) lido(s), {len(resumo['ignorados'])} ignorado(s) "
        f"(JSON que não é workflow n8n); {total} achado(s): {resumo['erros']} ERROR, {resumo['avisos']} WARN."
    )
    if resumo["por_regra"]:
        linhas.append("Por regra:")
        for regra, quantidade in resumo["por_regra"].items():
            severidade, titulo = REGRAS[regra]
            linhas.append(f"  {regra}  {severidade:<5} {quantidade:>4}  {titulo}")
        linhas.append("Por arquivo:")
        for arquivo, contagem in resumo["por_arquivo"].items():
            linhas.append(f"  {arquivo}: {contagem[ERROR]} ERROR, {contagem[WARN]} WARN")
    if resumo["ignorados"]:
        linhas.append("Ignorados (sem `nodes`, não são workflow n8n):")
        linhas.extend(f"  {arquivo}" for arquivo in resumo["ignorados"])
    if total:
        linhas.append("Causas-raiz (RC1..RC7): docs/wps/BIA_RESILIENCIA_01_EVIDENCIAS.md")
    return "\n".join(linhas)


def _json_do_relatorio(resultados: list[ResultadoArquivo]) -> str:
    achados = [a.como_dict() for r in resultados for a in r.achados]
    # ensure_ascii: a saída é sempre ASCII puro, então é JSON válido em qualquer console.
    return json.dumps({"achados": achados, "resumo": _resumo(resultados)}, ensure_ascii=True, indent=2)


def _montar_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="n8n_workflow_lint.py",
        add_help=False,
        description="Linter determinístico de exports JSON de workflows do n8n (BIA-RESILIENCIA-01).",
    )
    parser.add_argument("-h", "--help", action="help", help="mostra esta ajuda e sai")
    parser.add_argument("caminhos", nargs="*", metavar="CAMINHO", help="arquivo .json ou diretório (varre *.json)")
    parser.add_argument("--json", dest="como_json", action="store_true", help="imprime o relatório como JSON")
    return parser


def main(argv: list[str] | None = None) -> int:
    """Roda o linter. Devolve 0 (sem ERROR), 1 (ao menos um ERROR) ou 2 (erro de uso)."""
    parser = _montar_parser()
    args = parser.parse_args(argv)
    if not args.caminhos:
        parser.error("informe ao menos um arquivo .json ou um diretório")
    inexistentes = [c for c in args.caminhos if not os.path.exists(c)]
    if inexistentes:
        for caminho in inexistentes:
            print(f"ERRO: caminho não encontrado: {caminho}", file=sys.stderr)
        return 2
    alvos, ilegiveis = coletar_arquivos(args.caminhos)
    resultados = [lint_arquivo(alvo.caminho, alvo.explicito) for alvo in alvos] + ilegiveis
    resultados.sort(key=lambda resultado: resultado.arquivo)
    print(_json_do_relatorio(resultados) if args.como_json else _texto_do_relatorio(resultados))
    return 1 if any(a.severidade == ERROR for r in resultados for a in r.achados) else 0


def _blindar_saida() -> None:
    """Nome de nó ou de arquivo fora da codepage do console (pipe no Windows) não pode
    derrubar o CLI com UnicodeEncodeError: o que não cabe sai como escape."""
    for fluxo in (sys.stdout, sys.stderr):
        reconfigurar = getattr(fluxo, "reconfigure", None)
        if reconfigurar is not None:
            reconfigurar(errors="backslashreplace")


if __name__ == "__main__":
    _blindar_saida()
    sys.exit(main())
