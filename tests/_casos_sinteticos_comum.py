"""
Parte comum dos dois testes dos casos sinteticos da Bia V4 (BIA-RESILIENCIA-01, Task 5a):

  tests/test_bia_v4_casos_sinteticos.py          parte hermetica: formato, cobertura, coerencia do `esperado`,
                                                 higiene de dados, formato do sidecar; nao usa node
  tests/test_bia_v4_casos_sinteticos_modulos.py  a mesma fixture contra os MODULOS REAIS de n8n/bia_v4/code, via
                                                 node (avisa e pula se node ou algum modulo faltar)

Este arquivo NAO e um teste: nao casa com `tests/test_*.py`, entao o CI nao o executa. Guarda so o que os dois
precisam em comum e que nao pode ficar duplicado:
  - o corredor de checagens (check, regra, finalizar), com o estado de UM processo - cada teste roda no seu;
  - os caminhos da fixture e do sidecar, o leitor de JSON e os argumentos opcionais [casos.json [fatos.json]];
  - o formato da fixture (chaves de topo e de cada caso), que o teste hermetico confere e o de modulos usa para
    saber se pode seguir;
  - a porta Python de estado.js + triagem.js sobre o lead do CRM (faltantes_do_lead) e o fuso de Brasilia;
  - os registros que a fixture declara (HANDOFF_SEM_PEDIDO_REGEX, REABRE_TRIAGEM, GRUPOS_RODADA_1, EXPEDICAO_SEM_GATILHO).
"""
import datetime
import json
import pathlib
import re
import sys
import unicodedata

RAIZ = pathlib.Path(__file__).resolve().parent.parent
ARQUIVO_PADRAO = RAIZ / "n8n" / "bia_v4" / "simulacao" / "casos_sinteticos.json"
# Sidecar versionado: o que um extrator CORRETO tira de cada conversa (insumo da derivacao do `esperado`).
ARQUIVO_FATOS_PADRAO = ARQUIVO_PADRAO.with_name("casos_sinteticos_fatos.json")

# Formato da fixture e do sidecar (o teste hermetico confere; o de modulos so decide se pode seguir).
CHAVES_TOPO = {"versao", "conversas", "casos"}
CHAVES_CASO = (
    "id", "wf", "em", "conv", "h", "msg", "fila", "lead",
    "categoria", "perfil_falha", "esperado", "criterio_qualidade",
)
CHAVES_FATOS_TOPO = {"versao", "descricao", "casos"}

DESLOCAMENTO_BRASILIA = datetime.timedelta(hours=3)


# --- corredor de checagens (estado de um processo) ---------------------------------
failures = []
executados = []


def check(cond, msg):
    executados.append(msg)
    if cond:
        print(f"OK   {msg}")
    else:
        print(f"FAIL {msg}")
        failures.append(msg)


def regra(descricao, violacoes):
    """Uma linha por regra; na falha lista os primeiros ids que a violaram."""
    if violacoes:
        amostra = ", ".join(str(v) for v in violacoes[:8])
        check(False, f"{descricao} -> {len(violacoes)} violacao(oes): {amostra}")
    else:
        check(True, descricao)


def finalizar():
    print(f"\n{len(executados) - len(failures)}/{len(executados)} checagens OK")
    if failures:
        print(f"{len(failures)} FALHA(S)")
        return 1
    return 0


# --- entrada: arquivos da fixture ------------------------------------------------------
def ler_json(caminho):
    """(dados, None) ou (None, erro); le o arquivo sem emitir checagem (quem checa e o chamador)."""
    try:
        return json.loads(caminho.read_text(encoding="utf-8")), None
    except (OSError, ValueError) as erro:
        return None, erro


def resolver_caminhos(argv):
    """[casos.json [fatos.json]] -> (fixture, sidecar); sem argumentos, os arquivos versionados."""
    caminho = pathlib.Path(argv[1]).resolve() if len(argv) > 1 else ARQUIVO_PADRAO
    if len(argv) > 2:
        caminho_fatos = pathlib.Path(argv[2]).resolve()
    else:
        ao_lado = caminho.with_name(ARQUIVO_FATOS_PADRAO.name)
        caminho_fatos = ao_lado if ao_lado.is_file() else ARQUIVO_FATOS_PADRAO
    return caminho, caminho_fatos


def preparar_console():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")  # console do Windows nao pode derrubar o teste


# --- registros que a fixture declara (preenchidos junto com ela) ----------------------
# Casos que NAO sao fechados por pedido explicito de regex e, mesmo assim, esperam `handoff`
# fora da fila. Chave = id; valor = por que:
#   "triagem_completa" - a conversa (ou conversa + CRM) fecha a triagem neste turno;
#   "quer_humano"      - sinal do extrator (emergencia na viagem, cancelamento/reembolso de
#                        reserva existente, reclamacao de servico prestado, apagar/corrigir
#                        dados, pedido humano em outro idioma ou fora do vocabulario do regex).
# Preenchido junto com a fixture; o teste exige que NENHUM handoff fora desta lista (e fora do
# regex) exista, e que nenhuma entrada fique obsoleta.
HANDOFF_SEM_PEDIDO_REGEX = {
    # triagem_completa (22)
    "s-037": "triagem_completa", "s-038": "triagem_completa", "s-043": "triagem_completa", "s-044": "triagem_completa",
    "s-048": "triagem_completa", "s-181": "triagem_completa", "s-186": "triagem_completa", "s-187": "triagem_completa",
    "s-188": "triagem_completa", "s-189": "triagem_completa", "s-194": "triagem_completa", "s-199": "triagem_completa",
    "s-200": "triagem_completa", "s-211": "triagem_completa", "s-212": "triagem_completa", "s-214": "triagem_completa",
    "s-216": "triagem_completa", "s-220": "triagem_completa", "s-229": "triagem_completa", "s-234": "triagem_completa",
    "s-247": "triagem_completa", "s-280": "triagem_completa",
    # quer_humano (9)
    "s-064": "quer_humano", "s-065": "quer_humano", "s-135": "quer_humano", "s-142": "quer_humano",
    "s-143": "quer_humano", "s-145": "quer_humano", "s-146": "quer_humano", "s-157": "quer_humano",
    "s-161": "quer_humano",
}

# Casos em que o CRM SOZINHO esta completo, mas a mensagem reabre a triagem (ex.: "na
# verdade vao 2 criancas", sem idades): a regra "lead completo => handoff" nao se aplica.
REABRE_TRIAGEM = ("s-045",)

# Cobertura pedida no review da Task 5a (fix round 1): grupo -> ids. Preenchido junto com a fixture.
GRUPOS_RODADA_1 = {
    "terceiros": ("s-255", "s-256", "s-257", "s-258"),
    "pedidos_reais": ("s-259", "s-260", "s-261"),
    "julia": ("s-262", "s-263", "s-264"),
    "fila_incompleta": ("s-265", "s-266", "s-267", "s-268"),
    "preco_insistente": ("s-269", "s-270", "s-271", "s-272", "s-273"),
    "triagem_borda": ("s-274", "s-275", "s-276", "s-277", "s-278"),
    "falha_combinada": ("s-279", "s-280"),
    "mensagem_atipica": ("s-282", "s-283", "s-284"),
}

# EXP27-01: unico caso de expedicoes_2027 sem gatilho do bloco (a palavra "pascoa" sozinha nao e a expedicao): fila:false e
# triagem normal. Nos demais o bloco esta ativo e e relevante (ver test_bia_v4_casos_sinteticos_modulos.py).
EXPEDICAO_SEM_GATILHO = "s-009"


# --- porta Python de estado.js + triagem.js sobre o lead do CRM ----------------
def sem_acento(texto):
    return "".join(c for c in unicodedata.normalize("NFD", texto) if unicodedata.category(c) != "Mn").lower()


def hoje_em_brasilia(em):
    instante = datetime.datetime.strptime(em, "%Y-%m-%dT%H:%M:%SZ")
    return (instante - DESLOCAMENTO_BRASILIA).date().isoformat()


def _inteiro(valor, minimo, maximo):
    if isinstance(valor, bool) or not isinstance(valor, int):
        return None
    return valor if minimo <= valor <= maximo else None


def data_iso(valor):
    if not isinstance(valor, str):
        return None
    achado = re.match(r"^(\d{4}-\d{2}-\d{2})(?:$|[T ])", valor.strip())
    if not achado:
        return None
    try:
        datetime.date.fromisoformat(achado.group(1))
    except ValueError:
        return None
    return achado.group(1)


def _idades(valor):
    """Lista de idades do lead ("5,8"); None = ausente ou invalida."""
    if not isinstance(valor, str):
        return None
    itens = [item.strip() for item in valor.split(",")]
    numeros = [float(item) for item in itens if re.match(r"^\d+(?:\.\d+)?$", item)]
    if not numeros:
        return None
    return numeros if all(n <= 17 for n in numeros) else None


def faltantes_do_lead(lead, hoje):
    """O que falta na triagem olhando SO o lead do CRM (sem conversa), na ordem de coleta."""
    dados = lead if isinstance(lead, dict) and lead.get("s") == 200 else {}
    nome = dados.get("nome")
    nome_ok = (
        isinstance(nome, str)
        and 0 < len(nome.strip()) <= 200
        and any(c.isalpha() for c in nome)
        and sem_acento(nome.strip()) not in ("null", "undefined", "none", "n/a", "-")
    )
    destinos = sem_acento(dados.get("destinos")) if isinstance(dados.get("destinos"), str) else ""
    destinos_ok = bool(re.search(r"\b(?:atacama|san pedro)\b|\buyuni\b|\bsantiago\b", destinos))
    chegada = data_iso(dados.get("data_chegada"))
    partida = data_iso(dados.get("data_partida"))
    if chegada and chegada < hoje:
        chegada = None
    if partida and partida < hoje:
        partida = None
    if chegada and partida and partida < chegada:
        chegada = partida = None
    dias = _inteiro(dados.get("total_dias"), 1, 1000)
    adultos = _inteiro(dados.get("num_viajantes"), 1, 1000)
    criancas = _inteiro(dados.get("num_criancas"), 0, 1000)
    idades = [] if criancas == 0 else _idades(dados.get("idades_criancas"))
    email = dados.get("email")
    email_ok = isinstance(email, str) and len(email) <= 254 and re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", email) is not None

    faltantes = []
    if not nome_ok:
        faltantes.append("nome")
    if not destinos_ok:
        faltantes.append("destinos")
    if not (chegada and partida):
        if not chegada and not partida:  # o CRM nunca guarda periodo_viagem
            faltantes.append("periodo_viagem")
        if dias is None:
            faltantes.append("total_dias")
    if adultos is None:
        faltantes.append("num_viajantes")
    if criancas is None:
        faltantes.append("num_criancas")
    elif criancas > 0 and (idades is None or len(idades) != criancas):
        faltantes.append("idades_criancas")
    if not email_ok:
        faltantes.append("email")
    return faltantes
