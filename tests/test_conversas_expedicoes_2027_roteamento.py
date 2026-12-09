# -*- coding: utf-8 -*-
"""
EXP27-01 — roteamento da expedicao 2027 (`conversas/app/services/expedicoes_roteamento.py`): funil do
lead novo, etiquetas, dono do lead e fila da conversa. E codigo, nunca a Bia, e nada disso fala com o
cliente. A deteccao do texto tem o teste dela em tests/test_conversas_expedicoes_2027.py.

Parte 1 - ESTATICA (sem banco): o `message_id` do marcador, a ordem das chamadas em
`_process_incoming_message` (lida do fonte) e as regras de `funil_do_lead_novo`.
Parte 2 - SQLite (sem DATABASE_URL de PostgreSQL): o caminho feliz, ponta a ponta, num lead que ja existe
e ja esta vinculado (criar o lead NOVO e so-PostgreSQL: `regexp_replace`, `::jsonb`).
Parte 3 - PostgreSQL (so com DATABASE_URL de PostgreSQL, no lugar da Parte 2; sem ele PULA, em voz alta):
os cenarios 3.1 a 3.17, num schema descartavel. Os logs do roteamento ficam num handler (o run verde nao
joga linha no stderr) e nao carregam telefone nem texto do cliente.

Rodar (PYTHON_DOTENV_DISABLED=1 evita herdar o .env do checkout principal):
    python tests/test_conversas_expedicoes_2027_roteamento.py                       # partes 1 e 2
    DATABASE_URL=postgresql+psycopg2://user:senha@host:porta/base \
        python tests/test_conversas_expedicoes_2027_roteamento.py                   # partes 1 e 3
"""
import ast
import contextlib
import logging
import os
import pathlib
import sys
import threading
import time
import urllib.parse
from datetime import date, datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONVERSAS_DIR = ROOT / "conversas"
WEBHOOK = CONVERSAS_DIR / "app" / "routers" / "webhook.py"
SCHEMA = "exp27_roteamento_test"                                # PostgreSQL: schema descartavel
DB_FILE = ROOT / "scratch" / "exp27_roteamento_sqlite_test.db"  # SQLite: arquivo descartavel

# O engine do Conversas nasce no primeiro import de `app` e le DATABASE_URL nesse instante:
# o ambiente precisa estar pronto ANTES dos imports abaixo.
url_bruta = os.environ.get("DATABASE_URL", "")
e_postgres = url_bruta.startswith(("postgresql", "postgres://"))
if e_postgres:
    import psycopg2
    from psycopg2.extensions import ISOLATION_LEVEL_AUTOCOMMIT

    bruto = psycopg2.connect(url_bruta.replace("postgresql+psycopg2://", "postgresql://", 1))
    bruto.set_isolation_level(ISOLATION_LEVEL_AUTOCOMMIT)
    with bruto.cursor() as cur:
        # Sem lock_timeout um DROP SCHEMA que esbarre numa transacao aberta espera para SEMPRE.
        cur.execute("SET lock_timeout = '10s'")
        cur.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
        cur.execute(f"CREATE SCHEMA {SCHEMA}")
    # lock_timeout tambem nas conexoes do teste: uma trava esquecida reprova em 10s em vez de travar o run.
    opcoes = urllib.parse.quote(f"-csearch_path={SCHEMA} -clock_timeout=10000")
    url_teste = f"{url_bruta}{'&' if '?' in url_bruta else '?'}options={opcoes}"
else:
    DB_FILE.parent.mkdir(exist_ok=True)
    DB_FILE.unlink(missing_ok=True)
    url_teste = f"sqlite:///{DB_FILE.as_posix()}"
os.environ.update({
    "ENVIRONMENT": "development", "DATABASE_URL": url_teste, "SECRET_KEY": "exp27-roteamento",
    "CONVERSAS_SEED_DEV_DATA": "false", "META_APP_SECRET": "", "N8N_AGENT_ENABLED": "false",
    # Funil e etapa do lead novo SEM expedicao: fixos, para o teste nao depender da maquina.
    "DEFAULT_FUNNEL_NOME": "Vendas: Principal", "DEFAULT_ETAPA_NOME": "Sem Contato",
})
os.environ.pop("DEFAULT_FUNNEL_ID", None)
sys.path.insert(0, str(CONVERSAS_DIR))

import asyncio  # noqa: E402
import json  # noqa: E402

from sqlalchemy import event, text  # noqa: E402

from app.database import engine, SessionLocal, Base  # noqa: E402
import app.models.media_asset  # noqa: E402,F401
import app.models.note  # noqa: E402,F401
import app.models.quick_reply  # noqa: E402,F401
import app.models.tag  # noqa: E402,F401
import app.models.template  # noqa: E402,F401
import app.services.crm as crm  # noqa: E402
import app.services.expedicoes_roteamento as roteamento  # noqa: E402
from app.models.conversation import Conversation, Message  # noqa: E402
from app.services.expedicoes import FUNIL_EXPEDICOES, DeteccaoExpedicao  # noqa: E402
from app.services.expedicoes_roteamento import (  # noqa: E402
    LIMITE_HISTORICO, ExpedicaoPendente, expedicao_pendente, funil_do_lead_novo, rotear_expedicao,
)

D = DeteccaoExpedicao
HOJE = date(2026, 12, 8)
ALESSANDRA, JULIA, EX_ATENDENTE = 7, 8, 9   # ids dos usuarios semeados (o ultimo e inativo)
FUNIL_PRINCIPAL, FUNIL_EXP = 1, 2            # ids dos funis semeados
T0 = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)   # instante de entrada na fila
T1 = datetime(2026, 12, 8, 13, 0, tzinfo=timezone.utc)   # primeira resposta humana
NUMERO = {n: f"551198765{n:04d}" for n in range(1, 30)}  # um wa_id por cenario

# Textos reais das landing pages.
CARNAVAL_LP = [
    "Olá! Tenho interesse na Expedição Atacama: Céus do Carnaval (05 a 10/02/2027).",
    "Olá! Quero reservar minha vaga na Expedição Atacama: Céus do Carnaval (05 a 10/02/2027) na opção: Plano Completo.",
    "Olá! Quero garantir minha vaga na Expedição Atacama: Céus do Carnaval (05 a 10/02/2027). Pode me enviar os próximos passos?",
]
FORM_2 = ("Olá! Fiz meu Pré-Cadastro VIP nas Expedições 2027 da BNA.\nNome: Ana\nE-mail: ana@x.com\n"
          "Expedições de interesse:\n- Março (24 a 29/03) - EXPEDIÇÃO DE PÁSCOA\n"
          "- Novembro (12 a 19/11) - PATAGÔNIA SELVAGEM: CIRCUITO W & PUMAS")

falhas = []


def check(cond, msg):
    print(f"  {'PASS' if cond else 'FAIL'}: {msg}")
    if not cond:
        falhas.append(msg)


# ═══ 1. Estatico — sem banco, roda sempre ═══════════════════════════════════
print("1) expedicoes_roteamento.py e webhook.py - o que se prova sem banco")

check(roteamento._message_id_do_marcador({"message_id": 12, "resultado": "roteada"}) == 12
      and roteamento._message_id_do_marcador('{"message_id": 12, "resultado": "roteada"}') == 12,
      "marcador: message_id lido de dict (PostgreSQL) e de str JSON (SQLite)")

# webhook_ordem: o fonte de `_process_incoming_message` (nao executa o webhook). O roteamento decide
# ANTES de a conversa ser vinculada ao lead (o funil do lead NOVO depende dele) e antes de qualquer
# resposta automatica sair.
arvore_webhook = ast.parse(WEBHOOK.read_text(encoding="utf-8"))
corpo_webhook = next(n for n in ast.walk(arvore_webhook)
                     if isinstance(n, ast.AsyncFunctionDef) and n.name == "_process_incoming_message")


def chamadas(nome):
    """Chamadas a `nome(...)` ou `x.nome(...)` em `_process_incoming_message`, em ordem de linha."""
    return sorted((n for n in ast.walk(corpo_webhook) if isinstance(n, ast.Call)
                   and nome in (getattr(n.func, "attr", None), getattr(n.func, "id", None))),
                  key=lambda n: n.lineno)


pendente_wh, vinculo_wh, roteio_wh, resposta_wh = (
    chamadas(n) for n in ("expedicao_pendente", "auto_link_conversation",
                          "rotear_expedicao", "_send_auto_reply_if_needed"))
check(len(pendente_wh) == len(vinculo_wh) == len(roteio_wh) == len(resposta_wh) == 1
      and pendente_wh[0].lineno < vinculo_wh[0].lineno < roteio_wh[0].lineno < resposta_wh[0].lineno,
      "webhook_ordem: expedicao_pendente -> auto_link_conversation -> rotear_expedicao -> "
      "_send_auto_reply_if_needed, uma chamada de cada")
funil_wh = next((k.value for k in vinculo_wh[0].keywords if k.arg == "funnel_nome"), None) if vinculo_wh else None
check(isinstance(funil_wh, ast.Call) and getattr(funil_wh.func, "attr", None) == "funil_do_lead_novo"
      and [getattr(a, "id", None) for a in funil_wh.args] == ["conversation", "expedicao"],
      "webhook_ordem: auto_link_conversation recebe funnel_nome=funil_do_lead_novo(conversation, expedicao): "
      "a regra 'outra pessoa ja atende' vale antes do funil")
importados = {f"{n.module}.{a.name}" for n in ast.walk(arvore_webhook) if isinstance(n, ast.ImportFrom) for a in n.names}
check("app.services.expedicoes_roteamento" in importados
      and not any(i == "app.services.expedicoes" or i.startswith("app.services.expedicoes.") for i in importados),
      "webhook_ordem: o webhook importa so o modulo de roteamento (a deteccao fica atras dele)")

# funil_do_lead_novo: funcao so da conversa, da mencao e da variavel de ambiente
PENDENTE = ExpedicaoPendente(D("whatsapp", ("snow_trip",)), 1)
for rotulo, variavel, atendente, pendente, esperado in (   # variavel = EXPEDICOES_RESPONSAVEL_ID
        ("sem mencao pendente", "7", None, None, None),
        ("mencao + conversa livre", "7", None, PENDENTE, FUNIL_EXPEDICOES),
        ("mencao + conversa que ja e da vendedora", "7", ALESSANDRA, PENDENTE, FUNIL_EXPEDICOES),
        ("mencao + conversa de OUTRA pessoa", "7", JULIA, PENDENTE, None),
        ("variavel ausente + conversa livre", None, None, PENDENTE, FUNIL_EXPEDICOES),
        ("variavel ausente + conversa de OUTRA pessoa", None, JULIA, PENDENTE, None),
        ("variavel nao numerica + conversa livre", "abc", None, PENDENTE, FUNIL_EXPEDICOES),
        ("variavel nao numerica + conversa de OUTRA pessoa", "abc", JULIA, PENDENTE, None),
        ("variavel zero + conversa livre", "0", None, PENDENTE, FUNIL_EXPEDICOES),
        ("variavel zero + conversa de OUTRA pessoa", "0", JULIA, PENDENTE, None)):
    os.environ.pop("EXPEDICOES_RESPONSAVEL_ID", None)
    if variavel is not None:
        os.environ["EXPEDICOES_RESPONSAVEL_ID"] = variavel
    obtido = funil_do_lead_novo(Conversation(whatsapp=NUMERO[29], atendente_id=atendente), pendente)   # sem sessao
    check(obtido == esperado, f"funil_do_lead_novo: {rotulo} -> {esperado!r} (obtido {obtido!r})")
os.environ["EXPEDICOES_RESPONSAVEL_ID"] = str(ALESSANDRA)


# ═══ Banco (SQLite na Parte 2, PostgreSQL na Parte 3): o recorte do CRM que o Conversas enxerga ══
class CapturaLogs(logging.Handler):
    """Guarda os registros: o teste afirma o que foi logado e o run verde nao joga log no stderr."""
    registros = []

    def emit(self, record):
        self.registros.append(record)

    def limpar(self):
        self.registros.clear()


captura = CapturaLogs()
servicos = logging.getLogger("app.services")   # pai de `expedicoes_roteamento` e de `crm`

# Tabelas do CRM na base compartilhada (recorte do schema real; `users` vem do espelho do Conversas).
# `SERIAL` vira `INTEGER PRIMARY KEY` no SQLite (ver `montar`).
DDL = [
    "CREATE TABLE leads (id SERIAL PRIMARY KEY, nome VARCHAR(200) NOT NULL, email VARCHAR(255), whatsapp VARCHAR(30),"
    " campos_personalizados JSON NOT NULL DEFAULT '{}', status_venda VARCHAR(30) NOT NULL DEFAULT 'em_negociacao',"
    " is_active BOOLEAN NOT NULL DEFAULT true, responsavel_id INTEGER REFERENCES users(id) ON DELETE SET NULL,"
    " created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    "CREATE TABLE tags (id SERIAL PRIMARY KEY, nome VARCHAR(100) UNIQUE NOT NULL, cor VARCHAR(20),"
    " created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    "CREATE TABLE lead_tags (lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE,"
    " tag_id INTEGER REFERENCES tags(id) ON DELETE CASCADE, PRIMARY KEY (lead_id, tag_id))",
    "CREATE TABLE funnels (id SERIAL PRIMARY KEY, nome VARCHAR(200) UNIQUE NOT NULL,"
    " etapas JSON NOT NULL DEFAULT '[]', is_active BOOLEAN NOT NULL DEFAULT true)",
    "CREATE TABLE funnel_entries (id SERIAL PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,"
    " funnel_id INTEGER NOT NULL REFERENCES funnels(id) ON DELETE CASCADE, etapa_id VARCHAR(100) NOT NULL,"
    " posicao INTEGER DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,"
    " updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    "CREATE UNIQUE INDEX uq_funnel_entries_lead_funnel ON funnel_entries (lead_id, funnel_id)",
    "CREATE TABLE lead_history (id SERIAL PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,"
    " evento VARCHAR(50) NOT NULL, descricao TEXT, funnel_id INTEGER REFERENCES funnels(id) ON DELETE SET NULL,"
    " etapa_origem VARCHAR(100), etapa_destino VARCHAR(100), funnel_origem_id INTEGER, dados JSON,"
    " created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)",
]
ETAPAS = '[{"id": "sem_contato", "nome": "Sem Contato"}, {"id": "em_contato", "nome": "Em contato"}]'

db = SessionLocal()  # fechada no `finally` la embaixo, inclusive quando um check estoura


def escrever(sql, **params):
    """Escreve e COMMITA numa conexao propria, sem tocar na transacao da sessao do teste; devolve o 1o valor."""
    with engine.begin() as con:
        resultado = con.execute(text(sql), params)
        return resultado.scalar() if resultado.returns_rows else None


def montar():
    Base.metadata.create_all(engine)   # `users` (espelho), conversations, messages...
    for stmt in DDL:
        escrever(stmt if e_postgres else stmt.replace("SERIAL PRIMARY KEY", "INTEGER PRIMARY KEY"))
    for uid, nome, ativo in ((ALESSANDRA, "Alessandra", True), (JULIA, "Julia", True),
                             (EX_ATENDENTE, "Ex-atendente", False)):
        escrever("INSERT INTO users (id, nome, email, hashed_password, is_active, email_verified)"
                 " VALUES (:i, :n, :e, 'x', :a, true)", i=uid, n=nome, e=f"u{uid}@exp27.test", a=ativo)
    for fid, nome in ((FUNIL_PRINCIPAL, "Vendas: Principal"), (FUNIL_EXP, "Expedições 2027")):
        escrever("INSERT INTO funnels (id, nome, etapas, is_active) VALUES (:i, :n, :e, true)", i=fid, n=nome, e=ETAPAS)


@contextlib.contextmanager
def trocar(modulo, nome, novo):
    """Troca `modulo.nome` por `novo` so dentro do `with`."""
    original = getattr(modulo, nome)
    setattr(modulo, nome, novo)
    try:
        yield
    finally:
        setattr(modulo, nome, original)


def consulta(sql, **params):
    """Le o que ESTA COMMITADO: encerra a transacao aberta da sessao antes de consultar."""
    db.rollback()
    return db.execute(text(sql), params).fetchall()


def nova_conversa(numero, **campos):
    conv = Conversation(whatsapp=numero, nome="Maria", lead_id=campos.pop("lead_id", 0), status="aberta", **campos)
    db.add(conv)
    db.commit()
    db.refresh(conv)
    return conv


def receber(conv, texto, direcao="inbound"):
    """Grava UMA mensagem na conversa e devolve o id dela."""
    msg = Message(conversation_id=conv.id, direction=direcao, content=texto, msg_type="text",
                  status="received" if direcao == "inbound" else "sent")
    db.add(msg)
    db.commit()
    return msg.id


def criar_lead(nome, whatsapp, responsavel_id=None):
    return escrever("INSERT INTO leads (nome, whatsapp, responsavel_id) VALUES (:n, :w, :r) RETURNING id",
                    n=nome, w=whatsapp, r=responsavel_id)


def entrar_no_funil(lead_id, funnel_id, etapa):
    escrever("INSERT INTO funnel_entries (lead_id, funnel_id, etapa_id) VALUES (:l, :f, :e)",
             l=lead_id, f=funnel_id, e=etapa)


def caso(numero, texto, **campos):
    """Lead + conversa ja vinculada a ele + 1 mensagem recebida: (lead_id, conversa, message_id)."""
    lead_id = criar_lead(f"Cliente {numero[-4:]}", numero)
    conv = nova_conversa(numero, lead_id=lead_id, **campos)
    return lead_id, conv, receber(conv, texto)


def tags_do_lead(lead_id):
    return {r.nome for r in consulta(
        "SELECT t.nome FROM tags t JOIN lead_tags lt ON lt.tag_id = t.id WHERE lt.lead_id = :l", l=lead_id)}


def funis_do_lead(lead_id):
    return {r.funnel_id: r.etapa_id for r in consulta(
        "SELECT funnel_id, etapa_id FROM funnel_entries WHERE lead_id = :l", l=lead_id)}


def responsavel_do_lead(lead_id):
    return consulta("SELECT responsavel_id FROM leads WHERE id = :l", l=lead_id)[0].responsavel_id


def historico_do_lead(lead_id):
    """(evento, funnel_id, etapa_destino, dados) de cada linha, da mais antiga a mais nova."""
    return [(r.evento, r.funnel_id, r.etapa_destino, r.dados if isinstance(r.dados, dict) else json.loads(r.dados))
            for r in consulta("SELECT evento, funnel_id, etapa_destino, dados FROM lead_history"
                              " WHERE lead_id = :l ORDER BY id", l=lead_id)]


def marcadores(lead_id):
    """`dados` dos marcadores do lead, do mais antigo ao mais novo."""
    return [h[3] for h in historico_do_lead(lead_id) if h[0] == roteamento.EVENTO_MARCADOR]


def marcador(msg, origem, expedicoes, resultado="ignorada_outro_atendente"):
    """O `dados` esperado do marcador gravado para a mensagem `msg`."""
    return {"message_id": msg, "origem": origem, "expedicoes": expedicoes, "resultado": resultado}


def fotografia():
    """Contagem de linhas das tabelas que o roteamento escreve: 'nada mudou' = fotografia igual."""
    return {t: consulta(f"SELECT count(*) AS n FROM {t}")[0].n
            for t in ("leads", "tags", "lead_tags", "funnel_entries", "lead_history")}


def estado(conv):
    db.refresh(conv)
    return {c: getattr(conv, c) for c in (
        "atendente_id", "queued_at", "is_bot_active", "responsavel_id", "responsavel_nome",
        "primeira_resposta_humana_at")}


def da_julia(conv, lead):
    """A conversa e o dono do lead ficaram como a Julia deixou: nada do roteamento foi gravado."""
    est = estado(conv)
    return (est["atendente_id"] == JULIA and est["responsavel_nome"] == "Julia"
            and est["queued_at"] == T0 and responsavel_do_lead(lead) is None)


def nada_atribuido(conv, lead):
    """Roteamento recusado: sem atendente, sem fila, sem dono no CRM e sem marcador."""
    est = estado(conv)
    return (est["atendente_id"] is None and est["queued_at"] is None
            and responsavel_do_lead(lead) is None and marcadores(lead) == [])


def saidas_para_o_cliente(conv):
    return consulta("SELECT count(*) AS n FROM messages WHERE conversation_id = :c AND direction = 'outbound'",
                    c=conv.id)[0].n


def erros():
    return [r.getMessage() for r in captura.registros if r.levelno == logging.ERROR]


async def como_o_webhook(conv):
    """`_process_incoming_message` (ordem conferida em `webhook_ordem`): detecta, vincula (o lead NOVO nasce no funil de `funil_do_lead_novo`) e roteia."""
    pendente = expedicao_pendente(conv, db, hoje=HOJE)
    if conv.lead_id is None or conv.lead_id <= 0:
        await crm.auto_link_conversation(conv, db, funnel_nome=funil_do_lead_novo(conv, pendente))
    return pendente, (await rotear_expedicao(conv, pendente, db) if pendente else None)


def confere_calendario(rotulo, lead, conv, msg):
    """O lead que JA estava no funil principal, depois do formulario do calendario roteado."""
    check(funis_do_lead(lead) == {FUNIL_PRINCIPAL: "em_contato", FUNIL_EXP: "sem_contato"},
          f"{rotulo} o lead fica nos DOIS funis e a etapa do antigo nao muda (obtido {funis_do_lead(lead)})")
    check(tags_do_lead(lead) == {"Origem: LP Calendário 2027", "Expedição 2027: Páscoa", "Expedição 2027: Patagônia"},
          f"{rotulo} etiquetas: origem do calendario + Pascoa + Patagonia (obtido {sorted(tags_do_lead(lead))})")
    historico = historico_do_lead(lead)
    check([h[0] for h in historico] == ["entered_funnel", "responsavel_changed", roteamento.EVENTO_MARCADOR]
          and historico[0][1:] == (FUNIL_EXP, "sem_contato", {}),
          f"{rotulo} historico: entered_funnel (com dados), responsavel_changed (sync_responsavel_to_crm) "
          f"e o marcador (obtido {[h[0] for h in historico]})")
    est = estado(conv)
    check(responsavel_do_lead(lead) == ALESSANDRA and est["atendente_id"] == ALESSANDRA
          and est["responsavel_id"] == ALESSANDRA and est["responsavel_nome"] == "Alessandra"
          and est["queued_at"] is not None and est["primeira_resposta_humana_at"] is None
          and est["is_bot_active"] is True,
          f"{rotulo} dono do lead no CRM e conversa atribuida a ela, na fila esperando a 1a resposta dela, "
          f"com a Bia LIGADA (obtido {est})")
    check(marcadores(lead) == [marcador(msg, "lp_calendario", ["pascoa", "patagonia"], "roteada")],
          f"{rotulo} marcador com o id da mensagem tratada (obtido {marcadores(lead)})")
    check(saidas_para_o_cliente(conv) == 0, f"{rotulo} nenhuma mensagem sai para o cliente")


def confere_higiene():
    """Do inicio ao fim: nenhuma linha de historico sem `dados`; nenhum log com telefone nem texto do cliente."""
    check(consulta("SELECT count(*) AS n FROM lead_history WHERE dados IS NULL")[0].n == 0,
          "lead_history.dados preenchido em TODA linha escrita pelo roteamento")
    logs = [r.getMessage() for r in captura.registros if r.name == "app.services.expedicoes_roteamento"]
    segredos = list(NUMERO.values()) + ["snow trip", "patagônia", "carnaval", "oi, tudo bem"]
    check(all(s.lower() not in m.lower() for m in logs for s in segredos),
          "os logs do roteamento nao carregam telefone nem texto do cliente")


# ═══ 2. SQLite — o caminho feliz, ponta a ponta ═════════════════════════════
async def cenario_sqlite():
    lead = criar_lead("Ana (CRM)", NUMERO[2])
    entrar_no_funil(lead, FUNIL_PRINCIPAL, "em_contato")
    conv = nova_conversa(NUMERO[2], lead_id=lead)
    msg = receber(conv, FORM_2)
    pendente = expedicao_pendente(conv, db, hoje=HOJE)
    check(pendente == ExpedicaoPendente(D("lp_calendario", ("pascoa", "patagonia")), msg),
          f"2.1 o formulario do calendario e detectado (obtido {pendente!r})")
    check(await rotear_expedicao(conv, pendente, db) is True, "2.1 rotear_expedicao -> True, ate o fim, em SQLite")
    confere_calendario("2.1", lead, conv, msg)
    check(expedicao_pendente(conv, db, hoje=HOJE) is None and erros() == [],
          f"2.1 sem mensagem nova a mencao ja tratada nao volta, e nenhum ERROR no caminho feliz (obtido {erros()})")
    confere_higiene()


# ═══ 3. PostgreSQL — criar lead (crm.py) e so-PostgreSQL; a trava de linha e a concorrencia so existem aqui ═══
async def cenarios():
    # 3.1 numero novo, 1a mensagem = botao da LP "Ceus do Carnaval"
    conv_1 = nova_conversa(NUMERO[1])
    msg_1 = receber(conv_1, CARNAVAL_LP[0])
    pendente = expedicao_pendente(conv_1, db, hoje=HOJE)
    check(pendente == ExpedicaoPendente(D("lp_carnaval", ("carnaval",)), msg_1),
          f"3.1 a 1a mensagem e detectada: lp_carnaval/carnaval ate a mensagem {msg_1} (obtido {pendente!r})")
    ligado = await crm.auto_link_conversation(conv_1, db, funnel_nome=funil_do_lead_novo(conv_1, pendente))
    lead_1 = conv_1.lead_id
    check(ligado is True and lead_1 > 0 and funis_do_lead(lead_1) == {FUNIL_EXP: "sem_contato"},
          f"3.1 a conversa vincula a um lead novo que nasce SO no funil Expedicoes 2027, na etapa sem_contato "
          f"(lead_id={lead_1}, obtido {funis_do_lead(lead_1)})")
    check(await rotear_expedicao(conv_1, pendente, db) is True, "3.1 rotear_expedicao -> True")
    check(tags_do_lead(lead_1) == {"WhatsApp", "Origem: LP Céus do Carnaval", "Expedição 2027: Céus do Carnaval"},
          f"3.1 etiquetas: WhatsApp + origem + expedicao (obtido {sorted(tags_do_lead(lead_1))})")
    est_1 = estado(conv_1)
    check(responsavel_do_lead(lead_1) == ALESSANDRA and est_1["atendente_id"] == ALESSANDRA
          and est_1["responsavel_id"] == ALESSANDRA and est_1["responsavel_nome"] == "Alessandra"
          and est_1["queued_at"] is not None and est_1["primeira_resposta_humana_at"] is None
          and est_1["is_bot_active"] is True,
          f"3.1 dono do lead no CRM e conversa atribuida a ela (nome no cache), na fila esperando a 1a resposta dela, "
          f"com a Bia LIGADA (obtido {est_1})")
    check(marcadores(lead_1) == [marcador(msg_1, "lp_carnaval", ["carnaval"], "roteada")] and saidas_para_o_cliente(conv_1) == 0,
          f"3.1 marcador com o id da mensagem tratada e nenhuma mensagem sai para o cliente (obtido {marcadores(lead_1)})")

    # 3.2 lead que JA esta no funil principal + formulario do calendario
    lead_2 = criar_lead("Ana (CRM)", NUMERO[2])
    entrar_no_funil(lead_2, FUNIL_PRINCIPAL, "em_contato")
    conv_2 = nova_conversa(NUMERO[2])
    msg_2 = receber(conv_2, FORM_2)
    pendente_2 = expedicao_pendente(conv_2, db, hoje=HOJE)
    check(pendente_2 == ExpedicaoPendente(D("lp_calendario", ("pascoa", "patagonia")), msg_2),
          f"3.2 o formulario e detectado: lp_calendario/pascoa+patagonia (obtido {pendente_2!r})")
    await crm.auto_link_conversation(conv_2, db, funnel_nome=FUNIL_EXPEDICOES)
    check(conv_2.lead_id == lead_2 and await rotear_expedicao(conv_2, pendente_2, db) is True,
          "3.2 a conversa vincula ao lead que JA existe, sem criar outro, e rotear_expedicao -> True")
    confere_calendario("3.2", lead_2, conv_2, msg_2)

    # 3.3 sem mensagem nova a mencao ja tratada nao volta
    antes, est_antes = fotografia(), estado(conv_1)
    check(expedicao_pendente(conv_1, db, hoje=HOJE) is None
          and crm.add_lead_to_funnel(lead_1, FUNIL_EXPEDICOES, db) is True
          and fotografia() == antes and estado(conv_1) == est_antes,
          "3.3 sem mensagem nova: expedicao_pendente -> None; add_lead_to_funnel de quem ja esta no funil -> True e "
          "nada muda (nenhuma linha nova em lead/funil/etiqueta/historico, conversa igual)")

    # 3.4 a vendedora devolve a conversa a Bia e o cliente manda "ok"
    conv_1.atendente_id, conv_1.queued_at, conv_1.primeira_resposta_humana_at, conv_1.is_bot_active = None, None, None, True
    db.commit()
    receber(conv_1, "ok")
    pendente_4 = expedicao_pendente(conv_1, db, hoje=HOJE)
    est = estado(conv_1)
    check(pendente_4 is None and est["atendente_id"] is None and est["queued_at"] is None and est["is_bot_active"] is True,
          "3.4 'ok' depois da devolucao: a mencao antiga nao reenvia a conversa a vendedora; segue com a Bia")

    # 3.5 mencao NOVA depois da devolucao
    msg_5 = receber(conv_1, "e a patagônia?")
    pendente_5 = expedicao_pendente(conv_1, db, hoje=HOJE)
    check(pendente_5 == ExpedicaoPendente(D("whatsapp", ("patagonia",)), msg_5)
          and await rotear_expedicao(conv_1, pendente_5, db) is True,
          f"3.5 a mencao nova e detectada, so ela, e roteada (obtido {pendente_5!r})")
    est = estado(conv_1)
    check({"Expedição 2027: Patagônia", "Origem: WhatsApp (expedição)"} <= tags_do_lead(lead_1)
          and est["atendente_id"] == ALESSANDRA and est["queued_at"] is not None and est["is_bot_active"] is True
          and [m["message_id"] for m in marcadores(lead_1)] == [msg_1, msg_5],
          "3.5 etiquetas da mencao nova, conversa de volta a vendedora (Bia ligada) e um marcador por mencao tratada")

    # 3.6 o funil ainda nao existe (inativo): nada e atribuido; com ele criado a proxima mensagem conclui
    escrever("UPDATE funnels SET is_active = false WHERE id = :f", f=FUNIL_EXP)
    captura.limpar()
    conv_6 = nova_conversa(NUMERO[6])
    receber(conv_6, "quero saber da snow trip")
    pendente_6 = expedicao_pendente(conv_6, db, hoje=HOJE)
    await crm.auto_link_conversation(conv_6, db, funnel_nome=FUNIL_EXPEDICOES)
    lead_6 = conv_6.lead_id
    check(lead_6 > 0 and funis_do_lead(lead_6) == {} and any("Expedições 2027" in m for m in erros()),
          "3.6 sem o funil ativo o lead nasce SEM funil, com ERROR citando o nome pedido")
    captura.limpar()
    check(await rotear_expedicao(conv_6, pendente_6, db) is False and nada_atribuido(conv_6, lead_6)
          and tags_do_lead(lead_6) == {"WhatsApp"} and erros(),
          "3.6 rotear_expedicao -> False, nada atribuido (sem etiqueta de expedicao) e ERROR logado")
    escrever("UPDATE funnels SET is_active = true WHERE id = :f", f=FUNIL_EXP)
    msg_6 = receber(conv_6, "oi")
    pendente_6b = expedicao_pendente(conv_6, db, hoje=HOJE)
    check(pendente_6b == ExpedicaoPendente(D("whatsapp", ("snow_trip",)), msg_6)
          and await rotear_expedicao(conv_6, pendente_6b, db) is True
          and funis_do_lead(lead_6) == {FUNIL_EXP: "sem_contato"} and estado(conv_6)["atendente_id"] == ALESSANDRA,
          "3.6 com o funil de volta, 'oi' ainda acha a mencao antiga e a proxima mensagem conclui o roteamento")

    # 3.7 EXPEDICOES_RESPONSAVEL_ID ausente, invalido, usuario inativo ou inexistente
    conv_7 = nova_conversa(NUMERO[7])
    msg_7 = receber(conv_7, CARNAVAL_LP[1])
    pendente_7 = expedicao_pendente(conv_7, db, hoje=HOJE)
    await crm.auto_link_conversation(conv_7, db, funnel_nome=FUNIL_EXPEDICOES)
    lead_7 = conv_7.lead_id
    # (rotulo, valor da variavel, o que o ERROR tem de apontar: a variavel ou o usuario)
    for rotulo, valor, culpado in (("ausente", None, "EXPEDICOES_RESPONSAVEL_ID"),
                                   ("nao numerico", "abc", "EXPEDICOES_RESPONSAVEL_ID"),
                                   ("vazio", "", "EXPEDICOES_RESPONSAVEL_ID"),
                                   ("usuario inativo", str(EX_ATENDENTE), f"#{EX_ATENDENTE}"),
                                   ("usuario inexistente", "999", "#999")):
        os.environ.pop("EXPEDICOES_RESPONSAVEL_ID", None)
        if valor is not None:
            os.environ["EXPEDICOES_RESPONSAVEL_ID"] = valor
        captura.limpar()
        resultado = await rotear_expedicao(conv_7, pendente_7, db)
        check(resultado is False and nada_atribuido(conv_7, lead_7) and len(erros()) == 1 and culpado in erros()[0],
              f"3.7 {rotulo}: False, nada atribuido e UM ERROR apontando {culpado!r} (obtido {erros()})")
    os.environ["EXPEDICOES_RESPONSAVEL_ID"] = str(ALESSANDRA)
    check(expedicao_pendente(conv_7, db, hoje=HOJE) == ExpedicaoPendente(D("lp_carnaval", ("carnaval",)), msg_7)
          and await rotear_expedicao(conv_7, pendente_7, db) is True,
          "3.7 configuracao corrigida: a mesma mencao conclui o roteamento")

    # 3.8 conversa com OUTRO atendente: nada muda e a mencao conta como tratada
    lead_8, conv_8, msg_8 = caso(NUMERO[8], "queria saber da snow trip", atendente_id=JULIA,
                                 responsavel_id=JULIA, responsavel_nome="Julia", queued_at=T0)
    entrar_no_funil(lead_8, FUNIL_PRINCIPAL, "em_contato")
    pendente_8, antes_8 = expedicao_pendente(conv_8, db, hoje=HOJE), fotografia()
    check(await rotear_expedicao(conv_8, pendente_8, db) is False and da_julia(conv_8, lead_8),
          f"3.8 rotear_expedicao -> False e a conversa continua com a Julia, intacta (obtido {estado(conv_8)})")
    check(marcadores(lead_8) == [marcador(msg_8, "whatsapp", ["snow_trip"])],
          f"3.8 marcador 'ignorada_outro_atendente' (obtido {marcadores(lead_8)})")
    check(funis_do_lead(lead_8) == {FUNIL_PRINCIPAL: "em_contato"} and tags_do_lead(lead_8) == set()
          and fotografia() == {**antes_8, "lead_history": antes_8["lead_history"] + 1},
          "3.8 o funil e as etiquetas do lead nao mudam; so o marcador entra no historico")
    receber(conv_8, "obrigada")
    check(expedicao_pendente(conv_8, db, hoje=HOJE) is None, "3.8 proxima mensagem sem mencao: expedicao_pendente -> None")

    # 3.9 fila: mantem queued_at; ja atendida e fora da fila volta a esperar; ja e dela
    for rotulo, numero, campos, fila_ok, resposta in (
            ("ja na fila: queued_at preservado (a atribuicao nao manda a conversa para o fim da fila)", NUMERO[9],
             {"queued_at": T0}, lambda q: q == T0, None),
            ("ja atendida e fora da fila: entrada NOVA, volta a esperar a 1a resposta dela", NUMERO[10],
             {"primeira_resposta_humana_at": T1}, lambda q: q is not None, None),
            ("ja e dela: o atendimento que ela ja fez nao e apagado", NUMERO[11],
             {"atendente_id": ALESSANDRA, "queued_at": T0, "primeira_resposta_humana_at": T1}, lambda q: q == T0, T1)):
        lead_9, conv_9, _ = caso(numero, CARNAVAL_LP[2], **campos)
        roteou_9 = await rotear_expedicao(conv_9, expedicao_pendente(conv_9, db, hoje=HOJE), db)
        est = estado(conv_9)
        check(roteou_9 is True and est["atendente_id"] == ALESSANDRA and fila_ok(est["queued_at"])
              and est["primeira_resposta_humana_at"] == resposta and funis_do_lead(lead_9) == {FUNIL_EXP: "sem_contato"},
              f"3.9 {rotulo} (obtido {est})")

    # 3.10 dois funis ativos com o mesmo nome normalizado: recusa, ERROR que diz qual funil foi pedido
    insere_funil = "INSERT INTO funnels (id, nome, etapas, is_active) VALUES (:i, :n, :e, true)"
    escrever(insere_funil, i=3, n="EXPEDIÇÕES_2027", e=ETAPAS)
    lead_10 = criar_lead("Cliente do funil ambiguo", NUMERO[12])
    captura.limpar()
    check(crm.add_lead_to_funnel(lead_10, FUNIL_EXPEDICOES, db) is False
          and funis_do_lead(lead_10) == {} and len(erros()) == 1,
          f"3.10 add_lead_to_funnel com funil ambiguo -> False, lead fora de qualquer funil, UM ERROR (obtido {erros()})")
    conv_10 = nova_conversa(NUMERO[13])
    captura.limpar()
    check(await crm.auto_link_conversation(conv_10, db, funnel_nome=FUNIL_EXPEDICOES) is True
          and funis_do_lead(conv_10.lead_id) == {} and len(erros()) == 1
          and "AMBIGUIDADE" in erros()[0] and repr(FUNIL_EXPEDICOES) in erros()[0],
          f"3.10 criacao de lead com funil ambiguo: o lead nasce SEM funil e o ERROR diz QUAL funil foi pedido "
          f"(obtido {erros()})")
    escrever("DELETE FROM funnels WHERE id = 3")
    # Sem `funnel_nome` a mensagem e a de sempre, palavra por palavra: so DEFAULT_FUNNEL_NOME decide.
    escrever(insere_funil, i=4, n="VENDAS: PRINCIPAL", e=ETAPAS)
    conv_10b = nova_conversa(NUMERO[28])
    captura.limpar()
    await crm.auto_link_conversation(conv_10b, db)
    check(erros() == [f"AMBIGUIDADE: 2 funis ATIVOS normalizam para o mesmo nome (ids [{FUNIL_PRINCIPAL}, 4]). "
                      f"O lead {conv_10b.lead_id} sera criado SEM funil — renomeie para desambiguar."],
          f"3.10 sem funnel_nome o ERROR de ambiguidade segue identico ao de sempre (obtido {erros()})")
    escrever("DELETE FROM funnels WHERE id = 4")

    # 3.11 conversa sem lead
    conv_11 = nova_conversa(NUMERO[14])
    receber(conv_11, "quero a snow trip")
    pendente_11 = expedicao_pendente(conv_11, db, hoje=HOJE)
    for rotulo, sem_lead in (("lead_id=0", conv_11), ("lead_id=None", Conversation(whatsapp=NUMERO[14], lead_id=None))):
        captura.limpar()
        check(await rotear_expedicao(sem_lead, pendente_11, db) is False and len(erros()) == 1
              and "sem lead" in erros()[0] and estado(conv_11)["atendente_id"] is None,
              f"3.11 conversa com {rotulo}: False + ERROR 'sem lead vinculado', nada atribuido")

    # 3.12 historico: so a mensagem RECEBIDA conta, ate LIMITE_HISTORICO, e sem mencao nem toca o CRM
    conv_12 = nova_conversa(NUMERO[15])
    receber(conv_12, "quero a snow trip")
    for _ in range(LIMITE_HISTORICO - 1):
        receber(conv_12, "ok")
    receber(conv_12, "Temos a Expedição de Páscoa em março!", direcao="outbound")   # a mais nova; NAO e mencao do cliente
    na_janela = expedicao_pendente(conv_12, db, hoje=HOJE)
    receber(conv_12, "ok")
    check(na_janela is not None and na_janela.deteccao.expedicoes == ("snow_trip",)
          and expedicao_pendente(conv_12, db, hoje=HOJE) is None,
          f"3.12 a mensagem enviada (Pascoa) nao conta; a mencao na {LIMITE_HISTORICO}a mensagem recebida mais "
          f"recente ainda e detectada (so a snow trip); na {LIMITE_HISTORICO + 1}a, nao (obtido {na_janela!r})")
    _, conv_12c, _ = caso(NUMERO[17], "oi, tudo bem?")
    sqls = []
    ouvinte = lambda conn, cursor, statement, *resto: sqls.append(statement)  # noqa: E731
    event.listen(engine, "before_cursor_execute", ouvinte)
    try:
        sem_mencao = expedicao_pendente(conv_12c, db, hoje=HOJE)
    finally:
        event.remove(engine, "before_cursor_execute", ouvinte)
    check(sem_mencao is None and sqls and not any(t in s for s in sqls for t in ("lead_history", "leads", "funnel")),
          f"3.12 sem mencao: None e nenhuma consulta as tabelas do CRM ({len(sqls)} consulta(s))")

    # 3.13 sem `hoje`, a data e a de Brasilia (UTC-3): 02:30Z de 20/11 ainda e 19/11 em Brasilia
    conv_13 = nova_conversa(NUMERO[18])
    receber(conv_13, CARNAVAL_LP[0])
    detectou = []
    for agora in (datetime(2027, 11, 20, 2, 30, tzinfo=timezone.utc), datetime(2027, 11, 20, 3, 0, tzinfo=timezone.utc)):
        relogio = type("RelogioCongelado", (datetime,), {"now": classmethod(lambda cls, tz=None, _t=agora: _t)})
        with trocar(roteamento, "datetime", relogio):   # o `datetime` do modulo, com `now()` congelado
            detectou.append(expedicao_pendente(conv_13, db) is not None)
    check(detectou == [True, False],
          f"3.13 a vigencia vai ate 19/11 EM BRASILIA: 02:30Z de 20/11 detecta; 03:00Z (00:00 em Brasilia) nao (obtido {detectou})")

    # 3.14 erro de banco: nunca levanta e nao deixa atribuicao pela metade
    lead_14, conv_14, _ = caso(NUMERO[19], CARNAVAL_LP[0])
    pendente_14 = expedicao_pendente(conv_14, db, hoje=HOJE)
    db.rollback()   # o DDL abaixo espera o ACCESS EXCLUSIVE: a sessao nao pode segurar a tabela
    escrever("ALTER TABLE lead_history RENAME TO lead_history_fora")
    try:
        captura.limpar()
        sem_historico = expedicao_pendente(conv_14, db, hoje=HOJE)
        check(sem_historico is None and len(erros()) == 1 and db.execute(text("SELECT 1")).scalar() == 1,
              "3.14 expedicao_pendente com o historico fora do ar: None + UM ERROR, sem levantar, e a sessao segue "
              "utilizavel (a transacao abortada foi limpa)")
        captura.limpar()
        roteou = await rotear_expedicao(conv_14, pendente_14, db)
    finally:
        db.rollback()
        escrever("ALTER TABLE lead_history_fora RENAME TO lead_history")
    check(roteou is False and len(erros()) >= 1 and nada_atribuido(conv_14, lead_14),
          "3.14 rotear_expedicao com o historico fora do ar: False + ERROR; nada atribuido")
    check(await rotear_expedicao(conv_14, pendente_14, db) is True and estado(conv_14)["atendente_id"] == ALESSANDRA,
          "3.14 o banco volta: a mesma mencao conclui o roteamento")

    # 3.14b erro inesperado no passo final (que o crm.py nao trata): nao levanta, limpa a transacao e nao atribui
    lead_14b, conv_14b, _ = caso(NUMERO[22], CARNAVAL_LP[0])
    pendente_14b = expedicao_pendente(conv_14b, db, hoje=HOJE)

    async def sync_que_explode(lead_id, responsavel_id, sessao):
        sessao.execute(text("SELECT * FROM tabela_que_nao_existe"))   # aborta a transacao do PostgreSQL

    with trocar(crm, "sync_responsavel_to_crm", sync_que_explode):
        captura.limpar()
        roteou_b = await rotear_expedicao(conv_14b, pendente_14b, db)
        sessao_ok = db.execute(text("SELECT 1")).scalar() == 1
    check(roteou_b is False and sessao_ok and len(erros()) == 1 and nada_atribuido(conv_14b, lead_14b),
          "3.14b erro inesperado no passo final: False + UM ERROR, sessao utilizavel, nada atribuido")
    check(await rotear_expedicao(conv_14b, pendente_14b, db) is True and estado(conv_14b)["atendente_id"] == ALESSANDRA,
          "3.14b a mesma mencao conclui o roteamento quando o erro passa")

    # 3.15 `funnel_nome` vale mais que DEFAULT_FUNNEL_ID; sem ele o lead novo nasce onde sempre nasceu
    os.environ["DEFAULT_FUNNEL_ID"] = str(FUNIL_PRINCIPAL)
    try:
        conv_15 = nova_conversa(NUMERO[20])
        await crm.auto_link_conversation(conv_15, db, funnel_nome=FUNIL_EXPEDICOES)
        conv_15b = nova_conversa(NUMERO[21])
        await crm.auto_link_conversation(conv_15b, db)
    finally:
        os.environ.pop("DEFAULT_FUNNEL_ID", None)
    check(funis_do_lead(conv_15.lead_id) == {FUNIL_EXP: "sem_contato"}
          and funis_do_lead(conv_15b.lead_id) == {FUNIL_PRINCIPAL: "sem_contato"},
          "3.15 com DEFAULT_FUNNEL_ID definido, o funil pedido (funnel_nome) vale mais; sem funnel_nome nada muda: "
          "o lead novo nasce no funil padrao")

    # 3.16 lead NOVO de conversa que ja tem atendente: a regra "outra pessoa atende" vem ANTES do funil
    conv_16a = nova_conversa(NUMERO[23], atendente_id=JULIA, responsavel_id=JULIA, responsavel_nome="Julia",
                             queued_at=T0)
    msg_16a = receber(conv_16a, "queria saber da snow trip")
    _, roteou_16a = await como_o_webhook(conv_16a)
    lead_16a = conv_16a.lead_id
    check(lead_16a > 0 and funis_do_lead(lead_16a) == {FUNIL_PRINCIPAL: "sem_contato"},
          f"3.16a conversa da Julia, ainda sem lead: o lead novo nasce SO no funil padrao (obtido {funis_do_lead(lead_16a)})")
    est_16a = estado(conv_16a)
    check(roteou_16a is False and tags_do_lead(lead_16a) == {"WhatsApp"} and responsavel_do_lead(lead_16a) is None
          and est_16a["atendente_id"] == JULIA and est_16a["queued_at"] == T0
          and marcadores(lead_16a) == [marcador(msg_16a, "whatsapp", ["snow_trip"])],
          f"3.16a nao roteia: sem etiqueta de expedicao, sem dono no CRM, a conversa segue com a Julia, na fila, e a "
          f"mencao conta como tratada (obtido {est_16a}, {marcadores(lead_16a)})")
    conv_16b = nova_conversa(NUMERO[24], atendente_id=ALESSANDRA)
    receber(conv_16b, CARNAVAL_LP[0])
    _, roteou_16b = await como_o_webhook(conv_16b)
    lead_16b = conv_16b.lead_id
    check(lead_16b > 0 and roteou_16b is True and funis_do_lead(lead_16b) == {FUNIL_EXP: "sem_contato"}
          and responsavel_do_lead(lead_16b) == ALESSANDRA and estado(conv_16b)["atendente_id"] == ALESSANDRA,
          f"3.16b conversa que ja e da Alessandra: o lead novo nasce SO no funil das expedicoes e roteia "
          f"(obtido {funis_do_lead(lead_16b)})")
    os.environ.pop("EXPEDICOES_RESPONSAVEL_ID", None)
    conv_16c = nova_conversa(NUMERO[25])
    receber(conv_16c, "quero a snow trip")
    captura.limpar()
    _, roteou_16c = await como_o_webhook(conv_16c)
    lead_16c = conv_16c.lead_id
    check(lead_16c > 0 and funis_do_lead(lead_16c) == {FUNIL_EXP: "sem_contato"} and roteou_16c is False
          and len(erros()) == 1 and "EXPEDICOES_RESPONSAVEL_ID" in erros()[0] and nada_atribuido(conv_16c, lead_16c),
          f"3.16c conversa livre e variavel ausente: o lead nasce SO no funil das expedicoes, o roteamento recusa com "
          f"ERROR e nada e atribuido (obtido {erros()})")
    os.environ["EXPEDICOES_RESPONSAVEL_ID"] = str(ALESSANDRA)

    # 3.17 outra pessoa assume a conversa DURANTE o roteamento: ela fica com a conversa. Os ids saem dos
    #      objetos ANTES: a outra transacao roda numa thread e nao pode tocar na sessao do teste.
    def assume(conversa_id, con):
        """A Julia clica em 'assumir' — outra conexao, outra transacao."""
        con.execute(text("UPDATE conversations SET atendente_id = :j, responsavel_id = :j,"
                         " responsavel_nome = 'Julia', queued_at = :t WHERE id = :c"),
                    {"j": JULIA, "t": T0, "c": conversa_id})

    tag_original = crm.add_tag_to_lead

    # 3.17a ... e commita ENTRE a leitura de `atendente_id` e a escrita: o roteamento le de novo, ja travado
    lead_17a, conv_17a, msg_17a = caso(NUMERO[26], "quero a snow trip")
    id_17a, pendente_17a = conv_17a.id, expedicao_pendente(conv_17a, db, hoje=HOJE)

    def tag_e_a_julia_assume(lead_id, nome, cor, sessao):
        aplicada = tag_original(lead_id, nome, cor, sessao)
        with engine.begin() as con:
            assume(id_17a, con)
        return aplicada

    with trocar(crm, "add_tag_to_lead", tag_e_a_julia_assume):
        captura.limpar()
        roteou_17a = await rotear_expedicao(conv_17a, pendente_17a, db)
    check(roteou_17a is False and da_julia(conv_17a, lead_17a)
          and marcadores(lead_17a) == [marcador(msg_17a, "whatsapp", ["snow_trip"])] and erros() == [],
          f"3.17a a Julia assumiu no meio: False, a conversa e o dono do lead ficam como ela deixou, marcador "
          f"'ignorada_outro_atendente' e nenhum ERROR (obtido {estado(conv_17a)}, {marcadores(lead_17a)}, {erros()})")

    # 3.17b ... e a transacao dela esta ABERTA com a linha travada: o roteamento espera ela acabar
    ESPERA = 1.0
    lead_17b, conv_17b, msg_17b = caso(NUMERO[27], "quero a snow trip")
    id_17b, pendente_17b = conv_17b.id, expedicao_pendente(conv_17b, db, hoje=HOJE)
    outra = {}

    def tag_e_a_julia_trava(lead_id, nome, cor, sessao):
        aplicada = tag_original(lead_id, nome, cor, sessao)
        if not outra:   # o UPDATE dela trava a linha AQUI, antes de a chamada voltar; o commit vem ESPERA depois
            con = engine.connect()
            tx = con.begin()
            assume(id_17b, con)
            outra["timer"] = threading.Timer(ESPERA, lambda: (tx.commit(), con.close()))
            outra["timer"].start()
        return aplicada

    with trocar(crm, "add_tag_to_lead", tag_e_a_julia_trava):
        captura.limpar()
        inicio = time.monotonic()
        try:
            roteou_17b = await rotear_expedicao(conv_17b, pendente_17b, db)
        finally:
            if outra:
                outra["timer"].join()
        esperou = time.monotonic() - inicio
    check(esperou >= 0.8 * ESPERA, f"3.17b o roteamento esperou a transacao dela acabar ({esperou:.2f}s de {ESPERA}s)")
    check(roteou_17b is False and da_julia(conv_17b, lead_17b)
          and marcadores(lead_17b) == [marcador(msg_17b, "whatsapp", ["snow_trip"])] and erros() == [],
          f"3.17b a Julia commitou segurando a trava: False, a conversa e o dono do lead ficam como ela deixou, "
          f"marcador 'ignorada_outro_atendente' e nenhum ERROR (obtido {estado(conv_17b)}, {marcadores(lead_17b)}, {erros()})")

    confere_higiene()


# ═══ Execucao ═══════════════════════════════════════════════════════════════
print("\n3) roteamento contra PostgreSQL" if e_postgres else "\n2) caminho feliz do roteamento contra SQLite")
try:
    montar()
    servicos.addHandler(captura)
    servicos.propagate = False   # o registro fica so no handler de captura: nada vai ao root nem ao stderr
    asyncio.run(cenarios() if e_postgres else cenario_sqlite())
finally:
    servicos.removeHandler(captura)
    servicos.propagate = True
    # A ORDEM importa: a sessao segura uma transacao aberta e o DROP SCHEMA CASCADE espera por ela.
    db.close()
    engine.dispose()
    if e_postgres:
        with bruto.cursor() as cur:
            cur.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
        bruto.close()
    else:
        with contextlib.suppress(OSError):
            DB_FILE.unlink(missing_ok=True)

if not e_postgres:
    print(f"\n3) cenarios contra PostgreSQL - PULADOS (DATABASE_URL={url_bruta or '(vazia)'} nao e PostgreSQL):")
    print("     criar o lead novo (lookup_lead_by_whatsapp, auto_create_lead_in_crm) e a trava de linha da conversa so")
    print("     existem em PostgreSQL; dizer que passaram seria um verde falso. DATABASE_URL=postgresql+psycopg2://... prova-os.")
print(f"\n{'FALHOU' if falhas else 'OK'} - {len(falhas)} falha(s)" + ("" if e_postgres else " (partes 1 e 2)"))
sys.exit(1 if falhas else 0)
