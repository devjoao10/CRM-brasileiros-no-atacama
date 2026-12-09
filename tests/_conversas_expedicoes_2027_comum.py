# -*- coding: utf-8 -*-
"""
Parte comum dos dois testes do roteamento da expedicao 2027 (EXP27-01):

  tests/test_conversas_expedicoes_2027_roteamento.py      partes 1 e 2: o que se prova sem banco e o caminho feliz em SQLite
  tests/test_conversas_expedicoes_2027_roteamento_pg.py   os cenarios 3.1 a 3.19 contra PostgreSQL (opt-in; ver o cabecalho dele)

Este arquivo NAO e um teste: nao casa com `tests/test_*.py`, entao o CI nao o executa. Guarda so o que os dois precisam em
comum e que nao pode ficar duplicado:
  - o corredor de checagens (`check`, `falhas`), com o estado de UM processo - cada teste roda no seu;
  - o recorte do CRM que o Conversas enxerga (DDL, usuarios e funis semeados), o `montar()` que o cria e o `rodar()`;
  - a captura de logs e os leitores do que ficou gravado (lead, funis, etiquetas, historico, conversa);
  - as conferencias que valem nos dois bancos: o calendario roteado, a higiene dos logs, "uma mencao roteia uma vez" e
    "a Bia que um humano desligou continua desligada".

IMPORTAR so DEPOIS de o teste pos o DATABASE_URL dele no ambiente e o diretorio do Conversas no sys.path: o engine do
Conversas nasce no primeiro import de `app` e le a URL nesse instante.
"""
import asyncio
import contextlib
import json
import logging
import os
from datetime import date, datetime, timezone

# O ambiente do Conversas que nao e o banco (a URL do banco o teste ja pos).
os.environ.update({
    "ENVIRONMENT": "development", "SECRET_KEY": "exp27-roteamento",
    "CONVERSAS_SEED_DEV_DATA": "false", "META_APP_SECRET": "", "N8N_AGENT_ENABLED": "false",
    # Funil e etapa do lead novo SEM expedicao: fixos, para o teste nao depender da maquina.
    "DEFAULT_FUNNEL_NOME": "Vendas: Principal", "DEFAULT_ETAPA_NOME": "Sem Contato",
})
os.environ.pop("DEFAULT_FUNNEL_ID", None)

from sqlalchemy import text  # noqa: E402

from app.database import engine, SessionLocal, Base, IS_SQLITE  # noqa: E402
import app.models.media_asset  # noqa: E402,F401
import app.models.note  # noqa: E402,F401
import app.models.quick_reply  # noqa: E402,F401
import app.models.tag  # noqa: E402,F401
import app.models.template  # noqa: E402,F401
import app.services.expedicoes_roteamento as roteamento  # noqa: E402
from app.models.conversation import Conversation, Message  # noqa: E402
from app.services.expedicoes import DeteccaoExpedicao  # noqa: E402
from app.services.expedicoes_roteamento import expedicao_pendente, rotear_expedicao  # noqa: E402

D = DeteccaoExpedicao
HOJE = date(2026, 12, 8)
ALESSANDRA, JULIA, EX_ATENDENTE = 7, 8, 9   # ids dos usuarios semeados (o ultimo e inativo)
FUNIL_PRINCIPAL, FUNIL_EXP = 1, 2            # ids dos funis semeados
T0 = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)   # instante de entrada na fila
T1 = datetime(2026, 12, 8, 13, 0, tzinfo=timezone.utc)   # primeira resposta humana
NUMERO = {n: f"551198765{n:04d}" for n in range(1, 40)}  # um wa_id por cenario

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


class CapturaLogs(logging.Handler):
    """Guarda os registros: o teste afirma o que foi logado e o run verde nao joga log no stderr.

    `registros` e zerado por `limpar()` (cada cenario olha so o que ele mesmo logou); `todos` nunca: a higiene do fim
    olha o run inteiro."""

    def __init__(self):
        super().__init__()
        self.registros = []
        self.todos = []

    def emit(self, record):
        self.registros.append(record)
        self.todos.append(record)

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

db = SessionLocal()  # fechada no `finally` de `rodar`, inclusive quando um check estoura


def escrever(sql, **params):
    """Escreve e COMMITA numa conexao propria, sem tocar na transacao da sessao do teste; devolve o 1o valor."""
    with engine.begin() as con:
        resultado = con.execute(text(sql), params)
        return resultado.scalar() if resultado.returns_rows else None


def montar():
    Base.metadata.create_all(engine)   # `users` (espelho), conversations, messages...
    for stmt in DDL:
        escrever(stmt.replace("SERIAL PRIMARY KEY", "INTEGER PRIMARY KEY") if IS_SQLITE else stmt)
    for uid, nome, ativo in ((ALESSANDRA, "Alessandra", True), (JULIA, "Julia", True),
                             (EX_ATENDENTE, "Ex-atendente", False)):
        escrever("INSERT INTO users (id, nome, email, hashed_password, is_active, email_verified)"
                 " VALUES (:i, :n, :e, 'x', :a, true)", i=uid, n=nome, e=f"u{uid}@exp27.test", a=ativo)
    for fid, nome in ((FUNIL_PRINCIPAL, "Vendas: Principal"), (FUNIL_EXP, "Expedições 2027")):
        escrever("INSERT INTO funnels (id, nome, etapas, is_active) VALUES (:i, :n, :e, true)", i=fid, n=nome, e=ETAPAS)


def rodar(cenario):
    """Monta o recorte do CRM, roda `cenario()` (corrotina) com os logs do roteamento so no handler de captura e solta a
    sessao e o engine, haja o que houver. Quem chamou limpa o que for do banco dele (schema, arquivo) DEPOIS."""
    nivel_anterior = servicos.level
    # A vendedora das expedicoes; o cenario que testa a variavel a troca e devolve.
    os.environ["EXPEDICOES_RESPONSAVEL_ID"] = str(ALESSANDRA)
    try:
        montar()
        servicos.addHandler(captura)
        servicos.propagate = False   # o registro fica so no handler de captura: nada vai ao root nem ao stderr
        # Sem isto o nivel efetivo e WARNING e os INFO do roteamento nunca chegam a captura; em producao o log e INFO.
        servicos.setLevel(logging.DEBUG)
        asyncio.run(cenario())
    finally:
        servicos.removeHandler(captura)
        servicos.propagate = True
        servicos.setLevel(nivel_anterior)
        # A ORDEM importa: a sessao segura uma transacao aberta e o DROP SCHEMA CASCADE (do teste) espera por ela.
        db.close()
        engine.dispose()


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


def estado(conv):
    db.refresh(conv)
    return {c: getattr(conv, c) for c in (
        "atendente_id", "queued_at", "is_bot_active", "responsavel_id", "responsavel_nome",
        "primeira_resposta_humana_at")}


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
          f"sem desligar a Bia (obtido {est})")
    check(marcadores(lead) == [marcador(msg, "lp_calendario", ["pascoa", "patagonia"], "roteada")],
          f"{rotulo} marcador com o id da mensagem tratada (obtido {marcadores(lead)})")
    check(saidas_para_o_cliente(conv) == 0, f"{rotulo} nenhuma mensagem sai para o cliente")


async def confere_mencao_roteia_uma_vez(rotulo, numero):
    """A MESMA mencao entregue duas vezes a `rotear_expedicao` (duas mensagens em voo passaram por `expedicao_pendente`
    antes de qualquer uma rotear): so a primeira roteia, a segunda nao escreve nada."""
    captura.limpar()
    lead, conv, msg = caso(numero, "quero a snow trip")
    pendente = expedicao_pendente(conv, db, hoje=HOJE)
    primeira = await rotear_expedicao(conv, pendente, db)
    fila = estado(conv)["queued_at"]
    segunda = await rotear_expedicao(conv, pendente, db)   # o MESMO `pendente`
    eventos = [h[0] for h in historico_do_lead(lead)]
    check(primeira is True and segunda is False
          and marcadores(lead) == [marcador(msg, "whatsapp", ["snow_trip"], "roteada")]
          and eventos.count("responsavel_changed") == 1 and estado(conv)["queued_at"] == fila and erros() == [],
          f"{rotulo} a mesma mencao roteia UMA vez: a 2a chamada -> False, sem 2o marcador 'roteada', sem 2o "
          f"responsavel_changed e com a fila intacta (obtido {primeira}/{segunda}, {marcadores(lead)}, {eventos}, "
          f"{estado(conv)}, {erros()})")


async def confere_bia_desligada_segue_desligada(rotulo, numero):
    """Conversa livre cuja Bia um humano desligou cita uma expedicao: entra na fila da vendedora e a Bia CONTINUA
    desligada (o roteamento preserva o flag e nunca liga a Bia)."""
    lead, conv, _ = caso(numero, "quero a snow trip", is_bot_active=False)
    roteou = await rotear_expedicao(conv, expedicao_pendente(conv, db, hoje=HOJE), db)
    est = estado(conv)
    check(roteou is True and responsavel_do_lead(lead) == ALESSANDRA and est["atendente_id"] == ALESSANDRA
          and est["queued_at"] is not None and est["is_bot_active"] is False,
          f"{rotulo} Bia desligada por um humano: a conversa vai para a fila da vendedora e is_bot_active continua "
          f"False (obtido {est})")


def confere_higiene():
    """Do inicio ao fim: nenhuma linha de historico sem `dados`; nenhum log com telefone nem texto do cliente."""
    check(consulta("SELECT count(*) AS n FROM lead_history WHERE dados IS NULL")[0].n == 0,
          "lead_history.dados preenchido em TODA linha escrita pelo roteamento")
    logs = [r.getMessage() for r in captura.todos if r.name == "app.services.expedicoes_roteamento"]
    segredos = list(NUMERO.values()) + ["snow trip", "patagônia", "carnaval", "oi, tudo bem"]
    check(all(s.lower() not in m.lower() for m in logs for s in segredos),
          "os logs do roteamento nao carregam telefone nem texto do cliente")
