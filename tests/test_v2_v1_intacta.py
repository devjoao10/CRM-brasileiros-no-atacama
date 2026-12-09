"""
BIA-V2 Fase 0 / Task 0.3 - guarda de regressao da V1.

Familia A (IMPLEMENTADA): hash SHA-256 dos 8 arquivos V1 explicitamente
enumerados pela Task 0.3 do plano como baseline imutavel
(docs/superpowers/plans/2026-08-29-bia-v2.md, secao "Task 0.3"). Nenhum
codigo de app e importado aqui - so leitura de arquivo e comparacao de hash.

Familia B (ATIVADA na Fase 4): ver o bloco proprio mais abaixo. Implementa
as 5 provas de independencia semantica (B.1 a B.5) que substituem os dois
tripwires originais - nunca os silencia.

CONVERSAS_DIR presente de proposito (marcador de job do CI, ver
.github/workflows/test.yml, que separa os dois jobs por grep -l CONVERSAS_DIR).

Roda standalone:  python tests/test_v2_v1_intacta.py
"""
import hashlib
import pathlib
import re
import sys
from datetime import datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parents[1]
CONVERSAS_DIR = ROOT / "conversas"

failures = []


def check(cond, msg):
    if cond:
        print(f"OK   {msg}")
    else:
        print(f"FAIL {msg}")
        failures.append(msg)


def _sha256_normalizado(caminho: pathlib.Path) -> str:
    """SHA-256 dos bytes do arquivo (lido em modo binario) apos normalizar
    fim-de-linha CRLF -> LF. Ver justificativa no comentario da Familia A."""
    dados = caminho.read_bytes()
    return hashlib.sha256(dados.replace(b"\r\n", b"\n")).hexdigest()


# ============================================================================
# FAMILIA A - imutabilidade de arquivo (IMPLEMENTADA)
# ----------------------------------------------------------------------------
# Estes sao os 8 arquivos explicitamente protegidos por hash na Task 0.3.
# Nenhum pode mudar enquanto a V2 for construida em paralelo.
#
# ESCOPO DESTA BASELINE - leia antes de concluir cobertura:
# A Global Constraint e mais ampla que esta baseline de 8 arquivos. Nesta task,
# mudancas V1 fora desta lista continuam proibidas, mas NAO sao cobertas por
# esta guarda de hash; sua deteccao depende dos demais gates de diff/review.
# Ampliar a guarda de hash exige auditoria propria do conjunto completo, nao
# inclusao ad hoc de dependencias isoladas.
#
# POR QUE HASH NORMALIZADO (CRLF -> LF) EM VEZ DO BYTE CRU:
# medido em HEAD 22f9fb24f117197bb59c7248ce88beb6acebcff7: os 8 blobs
# gravados no git sao puramente LF. Este repo tem `core.autocrlf=true` e
# NENHUM `.gitattributes`; os dois jobs do CI (.github/workflows/test.yml)
# rodam em `ubuntu-latest`, onde o checkout entrega o byte do blob tal como
# esta - LF. Neste working tree Windows, porem, 5 dos 8 arquivos
# (outbound.py, webhook.py, conversations.py, leads.py, lead_creation.py)
# ja estao materializados em CRLF no disco; os outros 3 ja estao em LF -
# sem que `git status` acuse nada, porque o git normaliza a comparacao na
# hora de decidir se ha mudanca. Um baseline de byte CRU travaria esses 5
# arquivos em TODA rodada de CI, por um motivo que nao e ninguem ter tocado
# a V1 - e nem seria estavel localmente, ja que o fim-de-linha em disco pode
# ser reescrito por qualquer ferramenta sem isso ser uma mudanca de verdade.
# O preco pago: esta guarda NAO detecta uma troca PURA de fim-de-linha sem
# nenhuma outra alteracao. E um preco aceitavel - o proprio git ja nao trata
# isso como mudanca, nao altera semantica Python nenhuma, e a alternativa e
# uma guarda que grita falso-positivo em toda rodada de CI ate alguem
# desativa-la.
#
# ATUALIZACAO DO BASELINE E MANUAL E DELIBERADA. Uma mudanca aprovada na V1
# exige recalcular o digest (mesma formula acima) e colar o valor aqui a
# mao, por decisao humana. NUNCA adicione um jeito de regenerar isto sozinho
# - nada de flag --update, env var, ou "se nao bate, grava o atual": isso
# transformaria a guarda em um no-op disfarcado.
_PROTEGIDOS = (
    # CONV-BIA-FILA-01 (pedido explicito do dono em 2026-10-06; hash recalculado
    # A MAO): `aplicar_estado_humano` ganha `desligar_bia` (padrao True) — entrar
    # ou continuar na fila nao desliga mais a Bia. Nenhuma referencia as colunas
    # da V2 — a Familia B.1 continua verde.
    (CONVERSAS_DIR / "app/services/atendimento.py",
     "be21201afa37bc765ed5e760662e48c0979818ff3e99bd78870ac1088c1900c0"),
    (CONVERSAS_DIR / "app/services/outbound.py",
     "02ad2c4e2f4c07e5a4933adb333a02ddc516d197e01106b1d4710fe0caf6dd77"),
    # CONV-EXPEDIENTE-01 + CONV-BIA-FILA-01 (pedido explicito do dono em
    # 2026-10-06; hash recalculado A MAO): aviso de fora do expediente so com a
    # Bia desligada e no maximo 1 por 12h; variaveis do atendente resolvem; a
    # resposta da Bia e descartada se ela foi desligada durante a chamada ao
    # agente; o ramo degradado preserva o dono; payload ganha `na_fila_humana`.
    # Nenhuma referencia as colunas da V2 — a Familia B.1 continua verde.
    # BIA-RESILIENCIA-01 / F13 (decisao do dono, plano de 2026-11-11: nenhum texto
    # fixo com cara de erro chega ao cliente; hash recalculado A MAO de novo, mesma
    # formula): a falha real da Bia (timeout, HTTP != 200, `resposta` invalida ou
    # vazia) deixa de enviar o texto fixo de instabilidade — `AGENT_FALLBACK_REPLY`
    # saiu — e passa a so mover a conversa para a fila (como antes) e gravar ERROR;
    # o silencio deliberado (204/205/`ignorar`) segue intacto. Nenhuma referencia as
    # colunas da V2 — a Familia B.1 continua verde.
    # EXP27-01 (pedido explicito do dono em 2026-12-08; hash recalculado A MAO, mesma formula):
    # antes de vincular a conversa ao lead, o webhook pergunta a
    # `expedicoes_roteamento.expedicao_pendente` se o cliente citou uma expedicao 2027; o
    # funil do lead NOVO sai de `expedicoes_roteamento.funil_do_lead_novo` (conversa livre
    # ou da vendedora vai para o funil das expedicoes; conversa de outra pessoa fica no
    # funil padrao) e, depois do vinculo, `expedicoes_roteamento.rotear_expedicao` entrega
    # a conversa a vendedora, na fila e sem desligar a Bia. Nada sai para o cliente neste passo.
    # Nenhuma referencia as colunas da V2 — a Familia B.1 continua verde.
    (CONVERSAS_DIR / "app/routers/webhook.py",
     "3aeace1fff2ae1c377f4196911002bd66d672f8704e0b82640a57f4106c2c6cc"),
    # HOTFIX desta rodada (R8/R10), aprovado pelo dono; hash recalculado A MAO
    # com a formula de `_sha256_normalizado` acima. CONV-HOTFIX-R10-01 (o
    # read-repair do responsavel deixa de derrubar o inbox quando o banco o
    # recusa) + CONV-HOTFIX-LOCK-01 (`PUT /{id}` passa a usar `_lock_conversation`,
    # a mesma trava que claim/assign/release/handoff ja usavam). As duas mudancas
    # sao tratamento de erro e trava de linha: nenhuma delas introduz referencia
    # as colunas da V2 — a Familia B.1 continua verde por AST e por grep.
    # HOTFIX ADICIONAL desta rodada (revisao de performance, hash recalculado de
    # novo): `_reparar_responsavel_tolerando_recusa` desliga `expire_on_commit`
    # em volta do seu proprio `db.commit()` para nao expirar (e reintroduzir o
    # N+1 de `tags`) as OUTRAS conversas da mesma pagina — puro timing de
    # commit/expire, mesma ausencia de referencia as colunas da V2.
    # CONV-BIA-FILA-01 (pedido explicito do dono em 2026-10-06; hash recalculado
    # A MAO): handoff/assign/release/PUT so-atendente preservam a Bia; abas do
    # inbox passam a usar `queued_at` para o lado humano. Nenhuma referencia as
    # colunas da V2 — a Familia B.1 continua verde.
    (CONVERSAS_DIR / "app/routers/conversations.py",
     "7e7a422dce49bb257a7c6ca1d1cb7761a1f3db62dcaa86259f9ea96e44306c0f"),
    # HOTFIX desta rodada: CONV-HOTFIX-LOCK-03 — o SELECT de `sync_responsavel_to_crm`
    # passa a tomar `FOR UPDATE` (ramo IS_SQLITE), fechando a escrita cross-app
    # em `leads` que rodava sem trava nem CAS.
    # HOTFIX CONV-LEAD-FONE-01 (hash recalculado a mao, mesma formula): o
    # `lookup_lead_by_whatsapp` ganha a camada "mesma linha em outra grafia" (DDI e
    # nono digito, via app/services/telefone_identidade.py), so para wa_id
    # brasileiro E.164, com recusa em ambiguidade e fail-closed quando o
    # pre-filtro enche o LIMIT; o WARNING de ambiguidade passa a mascarar o numero
    # e o except loga so o tipo da excecao. So LEITURA de `leads` — nenhuma
    # escrita nova, nenhuma referencia as colunas da V2.
    # EXP27-01 (pedido explicito do dono em 2026-12-08; hash recalculado A MAO, mesma formula):
    # `auto_create_lead_in_crm` e `auto_link_conversation` ganham `funnel_nome` (o lead NOVO
    # nasce no funil pedido em vez do padrao); a regra de funil e etapa sai de dentro de
    # `auto_create_lead_in_crm` para `_normalizar_nome`, `_funis_ativos_com_nome` e
    # `_etapa_inicial`, sem mudar comportamento nem logs, salvo o ERROR de ambiguidade, que
    # passa a dizer QUAL funil foi pedido (so quando `funnel_nome` vem preenchido);
    # `add_lead_to_funnel` (novo) poe um lead que ja existe num funil pelo nome, idempotente,
    # com o evento `entered_funnel` no historico; o INSERT de `sync_responsavel_to_crm` troca
    # `NOW()` por `CURRENT_TIMESTAMP` (mesmo valor no PostgreSQL, e roda tambem no SQLite).
    # SQL novo portavel, `dados` sempre preenchido. Nenhuma referencia as colunas da V2 —
    # a Familia B.1 continua verde.
    (CONVERSAS_DIR / "app/services/crm.py",
     "cd9398d20e39e386c1c2ba492da882ab340e50ad43f95664e49f6935ebe59955"),
    # HOTFIX desta rodada: HOTFIX-LOCK-02 — `update_lead_responsavel` passa a
    # chamar o `_lock_lead()` que ja existia no proprio arquivo. So fecha a
    # corrida; nenhuma recusa, nenhum redirecionamento, nenhuma nocao de handoff.
    # HOTFIX CONV-LEAD-FONE-01 (hash recalculado a mao, mesma formula): o passo 2
    # de `get_lead_by_whatsapp` passa a usar a mesma regra de identidade do
    # Conversas (DDI e nono digito; sufixo so entre numeros sem leitura
    # brasileira), com 409 quando o pre-filtro enche o LIMIT, e `_only_digits`
    # delega a `so_digitos`. So LEITURA — nenhuma escrita, nenhuma nocao de
    # handoff, nenhuma referencia as colunas da V2.
    (ROOT / "app/routers/leads.py",
     "47df1cc2d51e10557821e83f02ef4bf09b54836ce53c8bf6f66bd9cef933b330"),
    (ROOT / "app/services/lead_creation.py",
     "cad719206f354a51c3273c6995f0d2832b3d58e1629b6b19d8b4f56abc2a4b58"),
    (ROOT / "app/services/conversas_bridge.py",
     "37ead9905fd497d0f8650a75c57e1f546a70182b579df2c519c0f127b4725ed4"),
)

for caminho, esperado in _PROTEGIDOS:
    if not caminho.is_file():
        check(False, f"ARQUIVO AUSENTE (nao e divergencia de hash): {caminho}")
        continue
    atual = _sha256_normalizado(caminho)
    check(atual == esperado, f"{caminho}: esperado={esperado} atual={atual}")


# ============================================================================
# FAMILIA B - independencia semantica das colunas V2 (ATIVADA na Fase 4)
# ----------------------------------------------------------------------------
# Ate a Fase 3 este bloco era um TRIPWIRE: falhava de proposito no instante em
# que `state`/`state_version`/`closed_at` aparecessem, para que a ausencia das
# provas nunca passasse despercebida. A Fase 4 criou as colunas, o tripwire
# disparou, e as cinco provas abaixo o SUBSTITUEM - nunca o silenciam.
#
# O que se prova aqui NAO e invisibilidade: o model `Conversation` e UNICO e
# compartilhado, entao o ORM da V1 passa a CARREGAR as tres colunas em todo
# SELECT. A garantia correta e que nenhum fluxo da V1 LE, ESCREVE ou RAMIFICA
# sobre elas.
# ============================================================================

# --- B.1 - nenhum fluxo V1 referencia as colunas novas ----------------------
# Duas provas sobre os mesmos 8 arquivos, porque uma sozinha e fraca:
#   (a) AST - pega `conversation.state`, `getattr(x, "state")`, `c["state"]` e
#       atribuicao, que e o que "ler/escrever/ramificar" realmente significa;
#   (b) grep de palavra inteira fora de comentario, como a Task 0.3 especifica.
# `state` exige `\b` dos dois lados: `status` e `_STATUS_ABERTOS` nao contam.
import ast as _ast
import tokenize as _tokenize

_COLUNAS_V2 = ("state", "state_version", "closed_at")
_RE_PALAVRA = re.compile(r"\b(" + "|".join(_COLUNAS_V2) + r")\b")


def _sem_comentarios(caminho):
    """Fonte com os tokens COMMENT removidos - a Task 0.3 exige 'fora de comentario'."""
    with open(caminho, "rb") as fh:
        try:
            toks = list(_tokenize.tokenize(fh.readline))
        except (_tokenize.TokenError, SyntaxError, IndentationError, TabError):
            return caminho.read_text(encoding="utf-8")
    # t[:2] descarta a posicao original de cada token, entao untokenize() cai no
    # modo "compat": renumera linhas contando NEWLINE/NL, nao pela posicao real do
    # source. Inofensivo para os 8 arquivos protegidos (nenhum usa continuacao de
    # linha "\"); se algum passar a usar, so o NUMERO DE LINHA de uma falha futura
    # ficaria incorreto - o resultado do check em si continuaria correto.
    return _tokenize.untokenize(
        [t[:2] for t in toks if t.type not in (_tokenize.COMMENT, _tokenize.ENCODING)]
    )


def _referencias_ast(caminho):
    """Toda referencia sintatica as tres colunas: atributo, getattr, subscript, nome."""
    arvore = _ast.parse(caminho.read_text(encoding="utf-8"))
    achados = []
    for no in _ast.walk(arvore):
        if isinstance(no, _ast.Attribute) and no.attr in _COLUNAS_V2:
            achados.append(f"{caminho.name}:{no.lineno} .{no.attr}")
        elif isinstance(no, _ast.Name) and no.id in _COLUNAS_V2:
            achados.append(f"{caminho.name}:{no.lineno} nome {no.id}")
        elif isinstance(no, _ast.Constant) and no.value in _COLUNAS_V2:
            achados.append(f"{caminho.name}:{no.lineno} literal {no.value!r}")
    return achados


# --- B.1 (prova direta) - _sem_comentarios() remove SO o comentario --------
# Achado da revisao independente: nenhum dos 8 arquivos protegidos contem a
# palavra "state" (dentro ou fora de comentario) - o loop abaixo passaria hoje
# mesmo se _sem_comentarios() estivesse quebrado. Prova o helper isolado, com
# uma fonte sintetica, sem depender do conteudo real dos 8 arquivos.
_fonte_sintetica = (
    "x = 1  # state usado so em comentario\n"
    "state = 1\n"
)
_arq_sintetico = ROOT / "scratch" / "v2_v1_intacta_sem_comentarios.py"
_arq_sintetico.parent.mkdir(exist_ok=True)
_arq_sintetico.write_text(_fonte_sintetica, encoding="utf-8")
try:
    _linhas_sinteticas = _sem_comentarios(_arq_sintetico).splitlines()
finally:
    _arq_sintetico.unlink()

check(
    len(_linhas_sinteticas) == 2 and not _RE_PALAVRA.search(_linhas_sinteticas[0]),
    f"B.1 direto: 'state' SO em comentario e removido por _sem_comentarios() ({_linhas_sinteticas!r})",
)
check(
    len(_linhas_sinteticas) == 2 and bool(_RE_PALAVRA.search(_linhas_sinteticas[1])),
    f"B.1 direto: 'state' em codigo real continua presente - helper nao e tolerante demais ({_linhas_sinteticas!r})",
)


for _caminho, _ in _PROTEGIDOS:
    if not _caminho.is_file():
        continue
    _ast_hits = _referencias_ast(_caminho)
    check(not _ast_hits, f"B.1 AST: {_caminho.name} nao referencia as colunas V2 ({_ast_hits[:3]})")

    _grep_hits = []
    for _n, _linha in enumerate(_sem_comentarios(_caminho).splitlines(), 1):
        if _RE_PALAVRA.search(_linha):
            _grep_hits.append(f"{_caminho.name}:{_n}")
    check(not _grep_hits, f"B.1 grep: {_caminho.name} sem ocorrencia fora de comentario ({_grep_hits[:3]})")


# --- bootstrap do app, so a partir daqui (B.2 a B.5 precisam da V1 rodando) --
import os  # noqa: E402

_DB = ROOT / "scratch" / "v2_v1_intacta_famB.db"
_DB.parent.mkdir(exist_ok=True)
if _DB.exists():
    _DB.unlink()

os.environ["ENVIRONMENT"] = "development"
os.environ["DATABASE_URL"] = f"sqlite:///{_DB.as_posix()}"
os.environ["SECRET_KEY"] = "test-secret-key"
os.environ["CONVERSAS_SEED_DEV_DATA"] = "false"
os.environ["META_APP_SECRET"] = ""
os.environ["N8N_AGENT_ENABLED"] = "false"

sys.path.insert(0, str(CONVERSAS_DIR))

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text as _sa_text  # noqa: E402
import sqlalchemy.exc  # noqa: E402

import app.main as _main  # noqa: E402
from app.auth import User as _User, get_current_user  # noqa: E402
from app.database import Base as _Base, SessionLocal as _Session, engine as _engine  # noqa: E402
from app.models.conversation import Conversation as _Conversation  # noqa: E402

_Base.metadata.create_all(bind=_engine)

_db = _Session()
_u1 = _User(nome="Um", email="b1@x.com", hashed_password="x", is_active=True)
_u2 = _User(nome="Dois", email="b2@x.com", hashed_password="x", is_active=True)
_db.add_all([_u1, _u2])
_db.commit()
_U1, _U2 = _u1.id, _u2.id


def _cria(wa, state):
    """Conversa V1 comum, com `state` escrito DIRETO no banco (a V1 nunca o escreve).
    `last_customer_msg_at` recebe o instante atual para que a janela de 24h
    (CONV-WINDOW-01) esteja aberta - sem isso, o passo 'mensagem' do ciclo V1
    seria rejeitado com 409 para as duas conversas por igual, o que provaria
    equivalencia mas nao o efeito real que a Task 0.3 pede."""
    conv = _Conversation(lead_id=1, whatsapp=wa, status="aberta", unread_count=0, is_bot_active=True)
    _db.add(conv)
    _db.commit()
    _db.execute(
        _sa_text("UPDATE conversations SET state=:s, state_version=7, closed_at=:c,"
                  " last_customer_msg_at=:lc WHERE id=:i"),
        {"s": state, "c": "2026-01-01 00:00:00",
         "lc": datetime.now(timezone.utc).isoformat(), "i": conv.id},
    )
    _db.commit()
    return conv.id


_main.app.dependency_overrides[get_current_user] = lambda: _u1
_client = TestClient(_main.app)

_OPERACIONAIS = ("is_bot_active", "atendente_id", "responsavel_id", "queued_at",
                 "primeira_resposta_humana_at", "status", "unread_count")


def _estado_operacional(cid):
    _db.expire_all()
    linha = _db.execute(
        _sa_text("SELECT " + ", ".join(_OPERACIONAIS) + " FROM conversations WHERE id=:i"),
        {"i": cid},
    ).fetchone()
    return dict(zip(_OPERACIONAIS, linha))


def _colunas_v2(cid):
    _db.expire_all()
    linha = _db.execute(
        _sa_text("SELECT state, state_version, closed_at FROM conversations WHERE id=:i"),
        {"i": cid},
    ).fetchone()
    return dict(zip(("state", "state_version", "closed_at"), linha))


def _ciclo_v1(cid):
    """A MESMA sequencia V1, na mesma ordem, para as duas linhas -
    listar, detalhe, claim, assign, release, enviar mensagem, encerrar (Task 0.3)."""
    passos = []
    passos.append(("listar", _client.get("/api/conversations").status_code))
    passos.append(("detalhe", _client.get(f"/api/conversations/{cid}").status_code))
    passos.append(("claim", _client.post(f"/api/conversations/{cid}/claim").status_code))
    passos.append(("assign", _client.post(f"/api/conversations/{cid}/assign",
                                          json={"user_id": _U2}).status_code))
    passos.append(("release", _client.post(f"/api/conversations/{cid}/release").status_code))
    passos.append(("mensagem", _client.post(f"/api/conversations/{cid}/messages",
                                            json={"content": "oi"}).status_code))
    passos.append(("encerrar", _client.put(f"/api/conversations/{cid}",
                                           json={"status": "encerrada"}).status_code))
    return passos


import datetime as _datetime_module  # noqa: E402
from unittest.mock import patch  # noqa: E402

_NOW_CONGELADO = datetime.now(timezone.utc)


class _RelogioCongelado(_datetime_module.datetime):
    """Subclasse real de datetime - so `.now()` e fixo; isoformat, aritmetica,
    comparacao e timezone continuam herdados e corretos."""

    @classmethod
    def now(cls, tz=None):
        return _NOW_CONGELADO if tz is not None else _NOW_CONGELADO.replace(tzinfo=None)


# --- B.2 - a API da V1 nao expoe os tres campos -----------------------------
# O alvo e o response_model REAL da rota: ConversationDetailWithWindow, declarada
# no proprio router. Mirar a classe-base provaria a propriedade sobre um objeto
# que a rota nao devolve.
_cid_b2 = _cria("5511900000002", "AI_TRIAGE")
_resp = _client.get(f"/api/conversations/{_cid_b2}")
check(_resp.status_code == 200, f"B.2 GET /{{id}} responde 200 (obteve {_resp.status_code})")
_json = _resp.json() if _resp.status_code == 200 else {}
for _campo in _COLUNAS_V2:
    check(_campo not in _json, f"B.2 o JSON da V1 NAO expoe a chave {_campo!r}")
check(
    _colunas_v2(_cid_b2)["state"] == "AI_TRIAGE",
    "B.2 pre-condicao real: a linha consultada TINHA state='AI_TRIAGE' (senao a prova e vazia)",
)

from app.routers.conversations import ConversationDetailWithWindow as _RespModel  # noqa: E402

check(
    not any(c in _RespModel.model_fields for c in _COLUNAS_V2),
    "B.2 o response_model da rota nao DECLARA nenhuma das tres colunas",
)

# --- B.3 - equivalencia operacional entre LEGACY e AI_TRIAGE ----------------
# Nao basta "nao quebrou": a V1 tem de produzir o MESMO resultado nas duas.
_cid_legacy = _cria("5511900000003", "LEGACY")
_cid_v2 = _cria("5511900000004", "AI_TRIAGE")

with patch("app.services.atendimento.datetime", _RelogioCongelado):
    _passos_legacy = _ciclo_v1(_cid_legacy)
    _passos_v2 = _ciclo_v1(_cid_v2)
check(_passos_legacy == _passos_v2,
      f"B.3 a mesma sequencia V1 devolve os MESMOS status HTTP ({_passos_legacy} vs {_passos_v2})")
check(all(200 <= c < 300 for _, c in _passos_legacy),
      f"B.3 pre-condicao: o ciclo V1 realmente rodou, sem erro ({_passos_legacy})")

_op_legacy = _estado_operacional(_cid_legacy)
_op_v2 = _estado_operacional(_cid_v2)
check(_op_legacy == _op_v2,
      f"B.3 os campos OPERACIONAIS terminam identicos ({_op_legacy} vs {_op_v2})")

# Os unicos campos autorizados a divergir sao os tres da V2.
check(_colunas_v2(_cid_legacy)["state"] == "LEGACY" and _colunas_v2(_cid_v2)["state"] == "AI_TRIAGE",
      "B.3 e `state` continua diferente entre as duas - a divergencia autorizada")

# --- B.4 - a V1 NUNCA incrementa state_version ------------------------------
# Prova executavel do risco R8. Falha de proposito se alguem "resolver" R8 sem
# desenho novo - nao e verificacao de saude, e trava.
_antes_v2 = _colunas_v2(_cid_v2)
check(_antes_v2["state_version"] == 7,
      f"B.4 pre-condicao: state_version era 7 antes do ciclo (obteve {_antes_v2['state_version']})")
_cid_b4 = _cria("5511900000005", "AI_TRIAGE")
_ciclo_v1(_cid_b4)
_depois = _colunas_v2(_cid_b4)
check(_depois["state_version"] == 7,
      f"B.4 claim+assign+release+mensagem+encerrar NAO incrementou state_version (R8) - obteve {_depois['state_version']}")
# Segundo envio, independente do que ja ocorreu dentro de _ciclo_v1 - reforca R8
# sobre uma mensagem adicional, nao repete a mesma prova.
_msg = _client.post(f"/api/conversations/{_cid_b4}/messages", json={"content": "oi"})
check(_colunas_v2(_cid_b4)["state_version"] == 7,
      "B.4 uma segunda mensagem pela V1 tambem nao incrementa state_version")

# --- B.5 - o CHECK e inerte para LEGACY -------------------------------------
_erro_legacy = None
try:
    _db.execute(_sa_text(
        "INSERT INTO conversations (lead_id, whatsapp, status, unread_count, is_bot_active,"
        " atendente_id, responsavel_id, queued_at, state)"
        " VALUES (1, '5511900000006', 'aberta', 0, 1, 1, 2, NULL, 'LEGACY')"))
    _db.commit()
except sqlalchemy.exc.IntegrityError as _exc:
    _db.rollback()
    _erro_legacy = str(_exc)
check(_erro_legacy is None,
      f"B.5 CHECK INERTE para LEGACY: at!=resp, bot ON, queued_at NULL e aceito ({_erro_legacy})")

# PROVA SEPARADA, e nao a mesma: o storage tolera `state` NULL por
# compatibilidade aditiva, e a MAQUINA V2 recusa essa linha. Sao duas
# propriedades diferentes - o banco nao sabe da regra, e B.5 nao prova a
# semantica de NULL (decisao 10 do subgate da Fase 4).
_erro_null = None
try:
    _db.execute(_sa_text(
        "INSERT INTO conversations (lead_id, whatsapp, status, unread_count, is_bot_active,"
        " atendente_id, responsavel_id, queued_at, state)"
        " VALUES (1, '5511900000007', 'aberta', 0, 1, 1, 2, NULL, NULL)"))
    _db.commit()
except sqlalchemy.exc.IntegrityError as _exc:
    _db.rollback()
    _erro_null = str(_exc)
check(_erro_null is None, f"B.5b o STORAGE aceita state NULL ({_erro_null})")

from app.v2.estados import Estado as _Estado, TransicaoInvalida as _TI, aplicar_transicao as _apl  # noqa: E402


class _Fake:
    state = None
    state_version = 0
    closed_at = None
    is_bot_active = True
    atendente_id = None
    responsavel_id = None
    queued_at = None
    primeira_resposta_humana_at = None
    status = "aberta"


_recusou = False
try:
    _apl(_Fake(), _Estado.AI_TRIAGE, motivo="prova_null")
except _TI as _exc:
    _recusou = "estado_atual_invalido" in str(_exc)
check(_recusou, "B.5c mas a MAQUINA V2 RECUSA state NULL (fail closed, decisao 10)")

_main.app.dependency_overrides.clear()
_db.close()


print()
if failures:
    print(f"{len(failures)} verificacao(oes) falharam.")
    sys.exit(1)
print("Todas as verificacoes passaram.")
