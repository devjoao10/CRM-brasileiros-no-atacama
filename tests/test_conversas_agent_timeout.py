"""
CONV-AGENT-01 — timeout da chamada Conversas -> Bia (n8n) e degradacao.

Bug de producao: a Bia e um agente LLM com tools; execucoes de 1m27s e 2m36s
sao NORMAIS. O Conversas chamava o n8n com `httpx.AsyncClient(timeout=60.0)`,
desistia da conexao aos 60s e engolia o `TimeoutException` num `logger.warning`.
O n8n concluia com sucesso depois, `Responder ao Conversas` devolvia JSON
valido — e o cliente nao recebia absolutamente nada.

BIA-RESILIENCIA-01 (F13) — a degradacao DEIXOU de falar com o cliente. Ate aqui
toda falha real da Bia (timeout, HTTP != 200, `resposta` invalida ou vazia)
fazia o Conversas mandar uma frase fixa de instabilidade; o dono proibiu
qualquer texto com cara de erro chegando ao cliente. Agora a falha NAO envia
nada, MAS a conversa continua indo para a fila humana (AUDIT-2026-08-WA) e o
log grava ERROR com o id da conversa. O silencio DELIBERADO da Bia (204 /
`{"ignorar": true}`) segue como era e e provado em test_conversas_agent_silence.py.

Prova que:
  T. o timeout configurado e `httpx.Timeout(240.0, connect=10.0)` — leitura
     longa, conexao curta — e a semantica vale para o httpx instalado;
  A. resposta que chega DEPOIS de 60s e antes de 240s e aceita e enviada
     (era exatamente o caso 1m27s / 2m36s de producao);
  X. timeout real (>240s): NADA vai a Meta, a conversa vai para a fila e o log
     grava UM ERROR (id da conversa, "nenhuma mensagem", destino na fila);
  C. conexao recusada / erro de rede -> idem;
  N. resposta normal -> nenhum efeito de degradacao (sem fila, sem ERROR);
  H. HTTP != 200 -> idem X;
  J. corpo nao-JSON e JSON sem `resposta` (ou vazia) -> idem X;
  R. NENHUM retry: exatamente 1 POST ao n8n por chamada, em todos os modos;
  S. nenhuma frase fixa de instabilidade: a constante e o texto nao existem mais;
  E. estado operacional: a conversa entra na fila sem dono novo, a posicao e
     preservada, preview e unread ficam como estavam (nada foi enviado);
  F. com a Meta fora do ar a degradacao nem tenta enviar (sem outbound 'failed');
  nenhuma linha de log da degradacao carrega telefone nem texto do cliente.

n8n e Meta mockados; nenhuma rede, nenhuma credencial real.
Roda standalone:  python tests/test_conversas_agent_timeout.py
"""
import os
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONVERSAS_DIR = ROOT / "conversas"
SCRATCH = ROOT / "scratch"
SCRATCH.mkdir(exist_ok=True)
DB_FILE = SCRATCH / "conv_agent_timeout_test.db"
if DB_FILE.exists():
    DB_FILE.unlink()

os.environ["ENVIRONMENT"] = "development"
os.environ["DATABASE_URL"] = f"sqlite:///{DB_FILE.as_posix()}"
os.environ["SECRET_KEY"] = "test-secret-key"
os.environ["CONVERSAS_SEED_DEV_DATA"] = "false"
os.environ["META_APP_SECRET"] = ""
os.environ["N8N_AGENT_ENABLED"] = "false"

sys.path.insert(0, str(CONVERSAS_DIR))

import asyncio  # noqa: E402
import logging  # noqa: E402
import re  # noqa: E402

import httpx  # noqa: E402

import app.main  # noqa: E402,F401  (registra TODOS os models no mapper)
from app.database import engine, Base, SessionLocal  # noqa: E402
from app.models.conversation import Conversation, Message  # noqa: E402
from app.services import whatsapp  # noqa: E402
import app.routers.webhook as wh  # noqa: E402

failures = []


def _safe(text: str) -> str:
    encoding = getattr(sys.stdout, "encoding", None) or "utf-8"
    return text.encode(encoding, errors="backslashreplace").decode(encoding)


def check(cond, msg):
    if cond:
        print(f"  PASS: {_safe(msg)}")
    else:
        print(f"  FAIL: {_safe(msg)}")
        failures.append(msg)


Base.metadata.create_all(bind=engine)

# Texto do cliente que cada `run_agent` entrega ao `_forward_to_agent`: marcador unico para
# provar que nenhuma linha de log o carrega (BIA-RESILIENCIA-01).
TEXTO_DO_CLIENTE = "quero saber o preco do tour ao Atacama"


# ─── Mock da Meta: captura o texto REALMENTE enviado ──────────────────
sent_to_meta = []
_wamid = {"n": 0}
meta_mode = {"fail": False}
FAIL_RESPONSE = {"error": True, "status_code": 400, "summary": "HTTP 400: erro simulado"}


async def _fake_send_text(to, message, db=None):
    sent_to_meta.append({"to": to, "message": message})
    if meta_mode["fail"]:
        return FAIL_RESPONSE
    _wamid["n"] += 1
    return {"messages": [{"id": f"wamid.AGENT{_wamid['n']}"}]}


whatsapp.send_text_message = _fake_send_text


# ─── Mock do n8n: cada modo reproduz uma falha real ───────────────────
# `posts` conta as requisicoes: e o guard de "nenhum retry automatico".
posts = {"n": 0}
agent_mode = {"mode": "ok"}
client_kwargs = {}


class _FakeResp:
    def __init__(self, status_code, payload=None, text="", raise_json=False):
        self.status_code = status_code
        self._payload = payload
        self.text = text
        self._raise_json = raise_json

    def json(self):
        if self._raise_json:
            # Mesma excecao que httpx levanta em corpo nao-JSON.
            raise ValueError("Expecting value: line 1 column 1 (char 0)")
        return self._payload


post_kwargs = {}
# AUDIT-2026-08-WF2 — gancho executado DENTRO do POST ao agente, ou seja, com a
# chamada em voo. E o unico ponto de onde da para observar o que o resto do
# sistema ve enquanto a Bia processa (pool de conexoes, mensagem que chega no
# meio do lote).
agent_probe = {"fn": None}


class _FakeAsyncClient:
    def __init__(self, *a, **k):
        client_kwargs.clear()
        client_kwargs.update(k)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def post(self, url, json=None, **k):
        posts["n"] += 1
        post_kwargs.clear()
        post_kwargs.update(k)
        if agent_probe["fn"] is not None:
            await agent_probe["fn"](json)
        mode = agent_mode["mode"]
        if mode == "timeout":
            raise httpx.ReadTimeout("simulado: n8n passou de 240s")
        if mode == "connect_timeout":
            raise httpx.ConnectTimeout("simulado: n8n nao respondeu ao connect")
        if mode == "connect_refused":
            raise httpx.ConnectError("simulado: conexao recusada")
        if mode == "network":
            raise httpx.RemoteProtocolError("simulado: conexao caiu no meio")
        if mode == "http_500":
            return _FakeResp(500, text="Internal Server Error")
        if mode == "bad_json":
            return _FakeResp(200, raise_json=True, text="<html>502</html>")
        if mode == "no_field":
            return _FakeResp(200, payload={"outro": "campo"})
        if mode == "empty":
            return _FakeResp(200, payload={"resposta": "   "})
        if mode == "slow_ok":
            # Resposta VALIDA que chegaria aos ~2m36s: no mundo antigo (60s)
            # isso virava timeout; agora precisa ser aceita normalmente.
            return _FakeResp(200, payload={"resposta": "Resposta que demorou 2m36s"})
        return _FakeResp(200, payload={"resposta": "Parte um|||Parte dois"})


_orig_client = httpx.AsyncClient
httpx.AsyncClient = _FakeAsyncClient


# ─── Helpers ──────────────────────────────────────────────────────────
_conv_seq = {"n": 0}


def make_conv(**kw):
    _conv_seq["n"] += 1
    sess = SessionLocal()
    try:
        defaults = dict(
            lead_id=0, whatsapp=f"551190000{_conv_seq['n']:04d}",
            nome=f"Cliente {_conv_seq['n']}", status="aberta",
            unread_count=3, ultimo_msg="preview antigo",
            is_bot_active=True, atendente_id=None,
        )
        defaults.update(kw)
        c = Conversation(**defaults)
        sess.add(c)
        sess.commit()
        sess.refresh(c)
        return c.id
    finally:
        sess.close()


def get_conv(cid):
    sess = SessionLocal()
    try:
        return sess.query(Conversation).filter(Conversation.id == cid).first()
    finally:
        sess.close()


def outbound(cid):
    sess = SessionLocal()
    try:
        return sess.query(Message).filter(
            Message.conversation_id == cid, Message.direction == "outbound"
        ).order_by(Message.id).all()
    finally:
        sess.close()


class _CapturaLog(logging.Handler):
    """Guarda (nivel, mensagem) de tudo que chega ao logger raiz."""

    def __init__(self):
        super().__init__()
        self.registros = []

    def emit(self, record):
        self.registros.append((record.levelname, record.getMessage()))


# Linhas de log da ULTIMA execucao de `run_agent` (mesmo padrao de `posts`/`post_kwargs`).
ultimo_log = {"registros": []}


def run_agent(cid, mode):
    """Executa _forward_to_agent no modo dado e devolve (posts, enviados).

    O log da execucao fica em `ultimo_log["registros"]`."""
    agent_mode["mode"] = mode
    posts["n"] = 0
    before_sent = len(sent_to_meta)
    captura = _CapturaLog()
    logging.getLogger().addHandler(captura)
    sess = SessionLocal()
    try:
        conv = sess.query(Conversation).filter(Conversation.id == cid).first()
        asyncio.run(wh._forward_to_agent(conv, TEXTO_DO_CLIENTE, sess))
    finally:
        sess.close()
        logging.getLogger().removeHandler(captura)
    ultimo_log["registros"] = captura.registros
    return posts["n"], sent_to_meta[before_sent:]


def erros_de_degradacao(cid):
    """ERRORs da ultima execucao que dizem que a Bia falhou NESTA conversa e que
    nenhuma mensagem foi enviada."""
    return [m for nivel, m in ultimo_log["registros"]
            if nivel == "ERROR" and "NENHUMA mensagem" in m and re.search(rf"\b{cid}\b", m)]


def log_com_dado_do_cliente(cid):
    """Linhas da ultima execucao que carregam o telefone ou o texto do cliente."""
    telefone = get_conv(cid).whatsapp
    return [m for _, m in ultimo_log["registros"] if telefone in m or TEXTO_DO_CLIENTE in m]


# ============ T. Timeout configurado ============
print("T — timeout da chamada ao agente")

t = wh.AGENT_TIMEOUT
check(isinstance(t, httpx.Timeout), "AGENT_TIMEOUT e um httpx.Timeout (por fase)")
check(t.read == 240.0, f"read = 240s (got {t.read})")
check(t.write == 240.0, f"write = 240s (got {t.write})")
check(t.pool == 240.0, f"pool = 240s (got {t.pool})")
check(t.connect == 10.0, f"connect = 10s, curto (got {t.connect})")
check(t.connect < t.read, "conexao curta, leitura longa (a semantica pedida)")

src = (CONVERSAS_DIR / "app" / "routers" / "webhook.py").read_text(encoding="utf-8")
check("timeout=60.0" not in src, "o teto antigo de 60.0s nao existe mais no webhook")
check("httpx.Timeout(240.0, connect=10.0)" in src,
      "timeout declarado exatamente como httpx.Timeout(240.0, connect=10.0)")

# O httpx instalado precisa ter a semantica que o codigo assume.
probe = httpx.Timeout(240.0, connect=10.0)
check((probe.connect, probe.read, probe.write, probe.pool) == (10.0, 240.0, 240.0, 240.0),
      f"httpx {httpx.__version__}: 1o posicional = default de read/write/pool; connect sobrescreve")

# O timeout precisa CHEGAR ao cliente, nao so existir como constante.
run_agent(make_conv(), "ok")
check(client_kwargs.get("timeout") is wh.AGENT_TIMEOUT,
      f"AsyncClient recebe o AGENT_TIMEOUT (got {client_kwargs.get('timeout')!r})")


# ============ D2 — cabecalho de auth do webhook da Bia ============
# AUDIT-2026-08-WF2 — `/webhook/agent-bia` esta aberto na internet. O webhook
# irmao (`/webhook/gerenciador-leads`) ja ganhou Header Auth na D1, mas este NAO
# podia ganhar: o Conversas nao mandava cabecalho nenhum, entao ligar a
# autenticacao no n8n derrubaria a Bia no mesmo instante. O lado-repo agora
# manda o cabecalho quando configurado.
#
# A ordem importa e esta travada aqui: SEM configuracao o comportamento e
# IDENTICO ao de hoje (nenhum cabecalho), o que torna seguro subir o Conversas
# antes de mexer no n8n. O contrario — ligar no n8n primeiro — corta a Bia.
print()
print("D2 — cabecalho de autenticacao no POST para o agente")

run_agent(make_conv(), "ok")
check(post_kwargs.get("headers") == {},
      f"SEM configuracao: nenhum cabecalho de auth (got {post_kwargs.get('headers')!r}) — "
      f"e o comportamento de hoje, byte a byte")

_orig_nome = wh.N8N_WEBHOOK_AUTH_HEADER
_orig_valor = wh.N8N_WEBHOOK_AUTH_VALUE
try:
    wh.N8N_WEBHOOK_AUTH_HEADER = "X-BnA-Webhook-Token"
    wh.N8N_WEBHOOK_AUTH_VALUE = "segredo-de-teste"
    run_agent(make_conv(), "ok")
    check(post_kwargs.get("headers") == {"X-BnA-Webhook-Token": "segredo-de-teste"},
          f"COM configuracao: o cabecalho chega ao POST (got {post_kwargs.get('headers')!r})")

    # Meio-configurado nao vale: mandar um cabecalho com valor vazio seria pior
    # que nao mandar — o n8n recusaria e a Bia cairia, com a configuracao
    # parecendo feita.
    wh.N8N_WEBHOOK_AUTH_VALUE = ""
    run_agent(make_conv(), "ok")
    check(post_kwargs.get("headers") == {},
          f"nome sem valor -> NENHUM cabecalho (got {post_kwargs.get('headers')!r})")

    wh.N8N_WEBHOOK_AUTH_HEADER = ""
    wh.N8N_WEBHOOK_AUTH_VALUE = "segredo-de-teste"
    run_agent(make_conv(), "ok")
    check(post_kwargs.get("headers") == {},
          f"valor sem nome -> NENHUM cabecalho (got {post_kwargs.get('headers')!r})")
finally:
    wh.N8N_WEBHOOK_AUTH_HEADER = _orig_nome
    wh.N8N_WEBHOOK_AUTH_VALUE = _orig_valor


# ============ A. Resposta lenta (>60s, <240s) e ACEITA ============
print("\nA — resposta que antes estourava os 60s")

cid = make_conv()
n_posts, enviados = run_agent(cid, "slow_ok")
check(n_posts == 1, f"exatamente 1 POST ao n8n (got {n_posts})")
check([e["message"] for e in enviados] == ["Resposta que demorou 2m36s"],
      f"resposta lenta enviada ao cliente (got {[e['message'] for e in enviados]})")
check(get_conv(cid).queued_at is None and not erros_de_degradacao(cid),
      "resposta lenta valida NAO e degradacao: conversa fora da fila e sem ERROR")
rows = outbound(cid)
check(len(rows) == 1 and rows[0].content == "Resposta que demorou 2m36s" and rows[0].status == "sent",
      f"persistida como outbound 'sent' (got {[(m.content, m.status) for m in rows]})")


# ============ N. Resposta normal -> nenhum efeito de degradacao ============
print("\nN — resposta normal")

cid = make_conv()
n_posts, enviados = run_agent(cid, "ok")
check(n_posts == 1, f"1 POST (got {n_posts})")
check([e["message"] for e in enviados] == ["Parte um", "Parte dois"],
      f"duas partes enviadas na ordem (got {[e['message'] for e in enviados]})")
check(get_conv(cid).queued_at is None and get_conv(cid).is_bot_active is True
      and not erros_de_degradacao(cid),
      "resposta normal NAO e degradacao: conversa fora da fila, Bia ligada e sem ERROR")
rows = outbound(cid)
check(len(rows) == 2 and all(m.status == "sent" for m in rows), "2 outbound 'sent'")
check(get_conv(cid).ultimo_msg == "Parte dois", "preview = ultima parte enviada")
check(get_conv(cid).unread_count == 0, "unread zerado no sucesso")


# ============ X / C. Falhas reais -> NADA ao cliente, fila e ERROR ============
# BIA-RESILIENCIA-01 (F13): ate esta fase cada um destes modos terminava numa frase fixa
# de instabilidade enviada ao cliente. Agora o cliente nao recebe texto nenhum; quem
# precisa saber da falha e a equipe — pela fila humana (a conversa continua indo para la,
# como em AUDIT-2026-08-WA) e pelo log ERROR.
print("\nX/C — timeout, conexao, rede, HTTP != 200 e corpo invalido")

FAIL_MODES = [
    ("timeout", "timeout de LEITURA (>240s)"),
    ("connect_timeout", "timeout de CONEXAO"),
    ("connect_refused", "conexao recusada"),
    ("network", "erro de rede no meio da resposta"),
    ("http_500", "HTTP 500 do n8n"),
    ("bad_json", "corpo que nao e JSON"),
    ("no_field", "JSON 200 sem o campo `resposta`"),
    ("empty", "JSON 200 com `resposta` vazia"),
]

for mode, rotulo in FAIL_MODES:
    cid = make_conv()
    n_posts, enviados = run_agent(cid, mode)
    rows = outbound(cid)
    after = get_conv(cid)
    erros = erros_de_degradacao(cid)
    check(n_posts == 1, f"{rotulo}: exatamente 1 POST — nenhum retry (got {n_posts})")
    check(enviados == [],
          f"{rotulo}: NADA vai a Meta — nenhum texto de erro ao cliente (got {enviados})")
    check(rows == [],
          f"{rotulo}: nenhuma outbound persistida (got {[(m.content[:20], m.status) for m in rows]})")
    check(after.queued_at is not None and after.is_bot_active is False,
          f"{rotulo}: a conversa continua indo para a fila humana "
          f"(queued_at={after.queued_at!r}, is_bot_active={after.is_bot_active!r})")
    check(len(erros) == 1 and "FILA" in erros[0],
          f"{rotulo}: UM log ERROR com o id da conversa, 'NENHUMA mensagem' e o destino "
          f"na fila (got {erros})")
    check(log_com_dado_do_cliente(cid) == [],
          f"{rotulo}: nenhuma linha de log carrega telefone nem texto do cliente "
          f"(got {log_com_dado_do_cliente(cid)})")


# ============ S. Nenhuma frase fixa de instabilidade ============
print("\nS — a frase fixa de instabilidade nao existe mais")

check(not hasattr(wh, "AGENT_FALLBACK_REPLY"), "a constante AGENT_FALLBACK_REPLY saiu do webhook")
check(not [n for n, v in vars(wh).items() if isinstance(v, str) and "instabilidade" in v.lower()],
      "nenhuma constante de texto do webhook fala em instabilidade")
check("AGENT_FALLBACK_REPLY" not in src and "Tive uma instabilidade" not in src
      and "Pode me enviar novamente" not in src,
      "nem a constante nem a frase aparecem no fonte do webhook")


# ============ E. Estado operacional intacto ============
print("\nE — estado operacional da conversa")

cid = make_conv(is_bot_active=True, atendente_id=None, unread_count=7)
before = get_conv(cid)
b_bot, b_atend, b_queue, b_status = (
    before.is_bot_active, before.atendente_id, before.queued_at, before.status,
)
_, enviados = run_agent(cid, "timeout")
after = get_conv(cid)
# AUDIT-2026-08-WA — REGRA INVERTIDA, de proposito.
#
# Este bloco afirmava que uma falha da Bia NAO mexe no estado operacional. A
# intencao era boa (um blip de rede nao deve reorganizar a fila), mas o efeito
# real era o oposto do pretendido: a conversa ficava em ATENDIMENTOS BIA com
# `is_bot_active=True` e NENHUM humano a via. O cliente escrevia, recebia o
# fallback pedindo para reenviar, escrevia de novo, o agente falhava de novo —
# o "loop do repita sua mensagem" que a operacao relatou, com o cliente
# invisivel para a equipe o tempo todo.
#
# Agora uma falha DEGRADADA joga a conversa na FILA DE ESPERA humana: quem
# escreveu e nao foi atendido pela automacao precisa alcancar uma pessoa. O
# custo (a Bia para de responder essa conversa) e reversivel pelo proprio
# atendente, que pode religar o bot no painel.
#
# BIA-RESILIENCIA-01 (F13): o cliente deixou de receber o texto de instabilidade,
# mas a regra acima FICA — a fila e o que alcanca quem ficou sem resposta. Como
# nada e enviado, preview e unread nao mudam: a equipe continua vendo a mensagem
# do cliente como nao lida.
check(after.is_bot_active is False,
      "AUDIT-2026-08-WA: falha da Bia DESLIGA o bot (conversa vai para humano)")
check(after.atendente_id == b_atend,
      "atendente_id NAO muda — isto e excecao, nao handoff de triagem concluida")
check(after.queued_at is not None,
      "AUDIT-2026-08-WA: conversa entra na FILA DE ESPERA (nao fica invisivel)")
check(after.primeira_resposta_humana_at is None,
      "continua aguardando humano — a falha da Bia nao e atendimento")
check(after.status == b_status, "status da conversa NAO muda")
check(enviados == [], f"nada foi enviado ao cliente (got {enviados})")
check(after.ultimo_msg == "preview antigo",
      "BIA-RESILIENCIA-01: preview intacto — nada foi enviado ao cliente")
check(after.unread_count == 7,
      "BIA-RESILIENCIA-01: unread NAO zerado — ninguem respondeu, a mensagem segue nao lida")

# Idempotencia: uma segunda falha nao empurra a conversa para o fim da fila.
fila_1 = after.queued_at
run_agent(cid, "timeout")
after2 = get_conv(cid)
check(after2.queued_at == fila_1,
      "AUDIT-2026-08-WA: falha repetida PRESERVA a posicao na fila (FIFO intacto)")


# ============ F. Meta fora do ar: a degradacao nem tenta enviar ============
# BIA-RESILIENCIA-01 (F13): antes o fallback podia falhar na Meta e ficar 'failed' +
# last_error no historico. Sem fallback nao ha envio que falhar: a Meta nem e chamada.
print("\nF — Meta fora do ar durante uma falha da Bia")

meta_mode["fail"] = True
cid = make_conv(unread_count=4, ultimo_msg="preview antigo")
n_posts, enviados = run_agent(cid, "timeout")
check(n_posts == 1, "ainda 1 POST — nenhum retry no n8n")
check(enviados == [], f"a Meta nem e chamada na degradacao (got {enviados})")
check(outbound(cid) == [], f"nenhuma outbound 'failed' no historico (got {outbound(cid)})")
after = get_conv(cid)
check(after.ultimo_msg == "preview antigo" and after.unread_count == 4,
      "preview e unread intactos")
check(after.queued_at is not None, "e a conversa entra na fila do mesmo jeito")
meta_mode["fail"] = False


# ============ R. Nenhum retry em lugar nenhum ============
print("\nR — ausencia de retry automatico")

check("tenacity" not in src and "backoff" not in src, "nenhuma biblioteca de retry no webhook")
check("transport=" not in src and "HTTPTransport" not in src,
      "sem HTTPTransport(retries=...) escondido no cliente")
check(src.count("client.post(agent_url") == 1, "existe UM unico POST ao agente no codigo")
for pattern in ("for _ in range", "while True"):
    check(pattern not in src.split("_fetch_agent_parts")[1].split("async def _forward_to_agent")[0],
          f"nenhum laco {pattern!r} em torno da chamada ao agente")


# ============ P. AUDIT-2026-08-WF2 (D1) — pool durante a espera ============
# A Bia leva 1m30-4m (AGENT_TIMEOUT.read = 240s). Se a sessao ficar aberta
# durante esse `await`, cada lote em debounce segura UMA conexao do pool, que
# tem teto de 15 (pool_size=5 + max_overflow=10, conversas/app/database.py).
# Numa rajada de inbound o pool zera: a proxima requisicao — inclusive o
# proprio POST /webhook e o polling do inbox — espera `pool_timeout` e recebe
# sqlalchemy.exc.TimeoutError, que esta em `_INFRA_ERRORS` e vira 503; a Meta
# reentrega, gera mais lotes e o pool nao se recupera.
print()
print("P — conexao do pool durante a chamada ao agente")

from datetime import datetime as _datetime, timezone as _tz  # noqa: E402
from sqlalchemy import event as _sa_event  # noqa: E402

_pool = {"out": 0, "durante_agente": None}


@_sa_event.listens_for(engine, "checkout")
def _pool_checkout(dbapi_con, con_record, con_proxy):
    _pool["out"] += 1


@_sa_event.listens_for(engine, "checkin")
def _pool_checkin(dbapi_con, con_record):
    _pool["out"] -= 1


async def _sonda_pool(payload):
    _pool["durante_agente"] = _pool["out"]


agent_probe["fn"] = _sonda_pool
cid = make_conv()
n_posts, enviados = run_agent(cid, "slow_ok")
agent_probe["fn"] = None

check(_pool["durante_agente"] == 0,
      f"NENHUMA conexao do pool retida durante a chamada ao agente "
      f"(got {_pool['durante_agente']})")
rows = outbound(cid)
check([e["message"] for e in enviados] == ["Resposta que demorou 2m36s"],
      f"a resposta continua chegando ao cliente (got {[e['message'] for e in enviados]})")
check(len(rows) == 1 and rows[0].status == "sent",
      f"e continua sendo persistida depois de reabrir a sessao "
      f"(got {[(m.content[:20], m.status) for m in rows]})")

# Soltar a sessao so e correto se o estado for RECARREGADO depois da espera:
# em 4 minutos um atendente pode ter assumido a conversa. Aplicar o objeto lido
# ANTES do await escreveria decisao velha por cima do estado novo.
cid = make_conv()


async def _humano_assume(payload):
    s = SessionLocal()
    try:
        c = s.query(Conversation).filter(Conversation.id == cid).first()
        c.primeira_resposta_humana_at = _datetime.now(_tz.utc)
        c.queued_at = None
        s.commit()
    finally:
        s.close()


agent_probe["fn"] = _humano_assume
_, enviados = run_agent(cid, "timeout")  # degradado: e o ramo que mexe no estado operacional
agent_probe["fn"] = None

depois = get_conv(cid)
check(depois.primeira_resposta_humana_at is not None,
      "o atendimento humano registrado durante a espera sobreviveu")
check(depois.queued_at is None,
      f"conversa JA atendida por um humano NAO volta para a fila — a decisao usa "
      f"o estado de depois do await, nao o de antes (got {depois.queued_at!r})")
# BIA-RESILIENCIA-01 (F13): sem fila para fazer, a falha tambem nao fala com o cliente —
# antes, este era o caso em que o texto de instabilidade saia para quem um humano ja atendia.
erros = erros_de_degradacao(cid)
check(enviados == [], f"e NADA e enviado ao cliente que o humano ja atendia (got {enviados})")
check(len(erros) == 1 and "NAO movida" in erros[0],
      f"o ERROR diz que a conversa NAO foi movida para a fila (got {erros})")


# ============ L. AUDIT-2026-08-WF2 (D2) — lote em voo ============
# `_debounce_then_forward` apaga a conversa de `_debounce_tasks`/`_debounce_cutoffs`
# ANTES de chamar a Bia. Uma mensagem que chega durante a chamada nao encontra
# corte em memoria e recalcula a partir do ultimo outbound COMMITADO — e as
# respostas da Bia so commitam no fim — entao o lote seguinte reinclui o que o
# primeiro ja mandou: o cliente recebe duas respostas para a mesma pergunta e as
# tools do Gerenciador rodam duas vezes sobre a mesma mensagem.
print()
print("L — lote em voo: a mesma mensagem nao vai duas vezes ao agente")

M1 = "M1 quero um pacote para o Atacama"
M2 = "M2 alo?"

lotes = []
eventos = []
_no_ar = {"ev": None}
_liberar = {"ev": None}


def _inbound(cid, texto):
    s = SessionLocal()
    try:
        s.add(Message(conversation_id=cid, direction="inbound", content=texto,
                      msg_type="text", status="received"))
        s.commit()
    finally:
        s.close()


def _chegou_do_cliente(cid, texto):
    """O que `_process_incoming_message` faz por mensagem do cliente: persiste,
    fotografa o corte do lote e (re)agenda o debounce."""
    _inbound(cid, texto)
    s = SessionLocal()
    try:
        wh._remember_agent_cutoff(cid, s)
    finally:
        s.close()
    wh._schedule_agent_debounce(cid)


async def _lote_em_voo(payload):
    idx = len(lotes) + 1
    lotes.append(payload.get("mensagem"))
    eventos.append(f"inicio {idx}")
    if idx == 1:
        _no_ar["ev"].set()
        await _liberar["ev"].wait()   # segura o lote 1 EM VOO
    eventos.append(f"fim {idx}")


async def _cenario_lote_em_voo(cid):
    _no_ar["ev"] = asyncio.Event()
    _liberar["ev"] = asyncio.Event()
    _chegou_do_cliente(cid, M1)
    await asyncio.wait_for(_no_ar["ev"].wait(), timeout=10)
    # A Bia esta processando M1. O cliente impaciente manda M2.
    _chegou_do_cliente(cid, M2)
    # Tempo de sobra para o debounce de M2 estourar com o lote 1 ainda em voo.
    await asyncio.sleep(0.3)
    _liberar["ev"].set()
    for _ in range(50):
        pend = [t for t in asyncio.all_tasks() if t is not asyncio.current_task()]
        if not pend:
            break
        await asyncio.wait(pend, timeout=10)


_deb_orig = wh.AGENT_DEBOUNCE_SECONDS
wh.AGENT_DEBOUNCE_SECONDS = 0.05
agent_mode["mode"] = "slow_ok"   # resposta de UMA parte, sem sleep entre partes
agent_probe["fn"] = _lote_em_voo
cid = make_conv()
asyncio.run(_cenario_lote_em_voo(cid))
agent_probe["fn"] = None
wh.AGENT_DEBOUNCE_SECONDS = _deb_orig

check(sum(1 for lote in lotes if M1 in (lote or "")) == 1,
      f"M1 foi entregue ao agente UMA unica vez (got {lotes})")
check(len(lotes) == 2 and lotes[1] == M2,
      f"o 2o lote leva SO a mensagem nova (got {lotes})")
check(eventos == ["inicio 1", "fim 1", "inicio 2", "fim 2"],
      f"lotes da MESMA conversa nao se sobrepoem (got {eventos})")
check(len(outbound(cid)) == 2,
      f"uma resposta por lote — nenhuma resposta duplicada (got {len(outbound(cid))})")


# ─── Resultado ────────────────────────────────────────────────────────
httpx.AsyncClient = _orig_client

print("\n" + "=" * 60)
if failures:
    print(f"{len(failures)} FALHA(S):")
    for f in failures:
        print(f"  - {_safe(f)}")
    sys.exit(1)
print("TODOS OS CHECKS PASSARAM")
