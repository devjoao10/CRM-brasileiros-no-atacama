# -*- coding: utf-8 -*-
"""
EXP27-01: roteamento da expedicao 2027 contra PostgreSQL (`conversas/app/services/expedicoes_roteamento.py`):
os cenarios 3.1 a 3.19 do funil, das etiquetas, do dono do lead e da fila da conversa. A Parte 1 (estatica) e a
Parte 2 (caminho feliz em SQLite) estao em tests/test_conversas_expedicoes_2027_roteamento.py.

Por que PostgreSQL: criar o lead NOVO (`lookup_lead_by_whatsapp`, `auto_create_lead_in_crm`: `regexp_replace`,
`::jsonb`) so existe nele, e a trava de linha da conversa (`FOR UPDATE`) e a concorrencia entre transacoes tambem:
o SQLite descarta a clausula. Os cenarios rodam num schema descartavel; os logs do roteamento ficam num handler
(o run verde nao joga linha no stderr) e nao carregam telefone nem texto do cliente.

OPT-IN por DATABASE_URL_EXP27_ROTEAMENTO_PROOF: um banco PostgreSQL descartavel (o teste cria e DROPA o proprio
schema nele). Sem a variavel, no CI (GITHUB_ACTIONS) o teste FALHA (um gate que sumisse em silencio seria so
decorativo) e fora do CI PULA em voz alta e sai 0. Nunca use o banco de producao.

Rodar (PYTHON_DOTENV_DISABLED=1 evita herdar o .env do checkout principal):
    DATABASE_URL_EXP27_ROTEAMENTO_PROOF=postgresql+psycopg2://user:senha@host:porta/base \
        python tests/test_conversas_expedicoes_2027_roteamento_pg.py
"""
import os
import pathlib
import re
import sys
import threading
import urllib.parse
from datetime import datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONVERSAS_DIR = ROOT / "conversas"
SCHEMA = "exp27_roteamento_test"   # PostgreSQL: schema descartavel

url_bruta = os.environ.get("DATABASE_URL_EXP27_ROTEAMENTO_PROOF", "").strip()
if not url_bruta:
    if os.environ.get("GITHUB_ACTIONS"):
        print("ERRO: DATABASE_URL_EXP27_ROTEAMENTO_PROOF ausente no CI. Sem ela a prova do roteamento da expedicao\n"
              "contra PostgreSQL (trava de linha, concorrencia, criar o lead novo) nao roda em lugar nenhum: confira o\n"
              "step 'Rodar suite Conversas' do .github/workflows/test.yml.")
        sys.exit(1)
    print("=" * 110)
    print("PULADO: DATABASE_URL_EXP27_ROTEAMENTO_PROOF nao esta definida. Os cenarios 3.1 a 3.19 do roteamento da\n"
          "expedicao 2027 contra PostgreSQL NAO rodaram, e dizer que passaram seria um verde falso. Para prova-los:\n"
          "    DATABASE_URL_EXP27_ROTEAMENTO_PROOF=postgresql+psycopg2://user:senha@host:porta/base \\\n"
          "        python tests/test_conversas_expedicoes_2027_roteamento_pg.py")
    print("=" * 110)
    sys.exit(0)
if not url_bruta.startswith(("postgresql", "postgres://")):
    print("ERRO: DATABASE_URL_EXP27_ROTEAMENTO_PROOF precisa ser uma URL de PostgreSQL (postgresql+psycopg2://...).")
    sys.exit(1)

import psycopg2  # noqa: E402
from psycopg2.extensions import ISOLATION_LEVEL_AUTOCOMMIT  # noqa: E402

bruto = psycopg2.connect(url_bruta.replace("postgresql+psycopg2://", "postgresql://", 1))
bruto.set_isolation_level(ISOLATION_LEVEL_AUTOCOMMIT)
with bruto.cursor() as cur:
    # Sem lock_timeout um DROP SCHEMA que esbarre numa transacao aberta espera para SEMPRE.
    cur.execute("SET lock_timeout = '10s'")
    cur.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
    cur.execute(f"CREATE SCHEMA {SCHEMA}")
# O engine do Conversas nasce no primeiro import de `app` e le DATABASE_URL nesse instante: o ambiente precisa estar
# pronto ANTES dos imports abaixo. A URL do app e a da prova com o schema descartavel no search_path; lock_timeout
# tambem nas conexoes do teste: uma trava esquecida reprova em 10s em vez de travar o run.
opcoes = urllib.parse.quote(f"-csearch_path={SCHEMA} -clock_timeout=10000")
os.environ["DATABASE_URL"] = f"{url_bruta}{'&' if '?' in url_bruta else '?'}options={opcoes}"
sys.path.insert(0, str(CONVERSAS_DIR))

import asyncio  # noqa: E402

from sqlalchemy import event, text  # noqa: E402

from _conversas_expedicoes_2027_comum import (  # noqa: E402
    ALESSANDRA, CARNAVAL_LP, ETAPAS, EX_ATENDENTE, FORM_2, FUNIL_EXP, FUNIL_PRINCIPAL, HOJE, JULIA, NUMERO, T0, T1, D,
    SessionLocal, captura, caso, check, confere_bia_desligada_segue_desligada, confere_calendario, confere_higiene,
    confere_mencao_roteia_uma_vez, consulta, criar_lead, db, engine, entrar_no_funil, erros, escrever, estado,
    falhas, funis_do_lead, historico_do_lead, marcador, marcadores, nada_atribuido, nova_conversa, receber, rodar,
    responsavel_do_lead, roteamento, saidas_para_o_cliente, tags_do_lead, trocar,
)
import app.services.crm as crm  # noqa: E402
from app.models.conversation import Conversation  # noqa: E402
from app.services.expedicoes import FUNIL_EXPEDICOES  # noqa: E402
from app.services.expedicoes_roteamento import (  # noqa: E402
    LIMITE_HISTORICO, ExpedicaoPendente, expedicao_pendente, funil_do_lead_novo, rotear_expedicao,
)


def fotografia():
    """Contagem de linhas das tabelas que o roteamento escreve: 'nada mudou' = fotografia igual."""
    return {t: consulta(f"SELECT count(*) AS n FROM {t}")[0].n
            for t in ("leads", "tags", "lead_tags", "funnel_entries", "lead_history")}


def da_julia(conv, lead):
    """A conversa e o dono do lead ficaram como a Julia deixou: nada do roteamento foi gravado."""
    est = estado(conv)
    return (est["atendente_id"] == JULIA and est["responsavel_nome"] == "Julia"
            and est["queued_at"] == T0 and responsavel_do_lead(lead) is None)


async def como_o_webhook(conv):
    """`_process_incoming_message` (ordem conferida em `webhook_ordem`): detecta, vincula (o lead NOVO nasce no funil de `funil_do_lead_novo`) e roteia."""
    pendente = expedicao_pendente(conv, db, hoje=HOJE)
    if conv.lead_id is None or conv.lead_id <= 0:
        await crm.auto_link_conversation(conv, db, funnel_nome=funil_do_lead_novo(conv, pendente))
    return pendente, (await rotear_expedicao(conv, pendente, db) if pendente else None)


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
          f"sem desligar a Bia (obtido {est_1})")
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
          "3.5 etiquetas da mencao nova, conversa de volta a vendedora (sem desligar a Bia) e um marcador por mencao tratada")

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
        check(len(erros()) == 1
              and re.search(r"em expedicoes_roteamento\.py:\d+ _ultima_mensagem_tratada; driver UndefinedTable, pgcode 42P01",
                            erros()[0])
              and not any(s in erros()[0] for s in ("SELECT", "lead_history")),
              f"3.14 o ERROR diz ONDE no NOSSO codigo (arquivo:linha funcao, nao o frame do SQLAlchemy), a classe do "
              f"driver e o pgcode, sem o SQL nem a tabela (obtido {erros()})")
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
    check(len(erros()) == 1
          and re.search(r"em expedicoes_roteamento\.py:\d+ _rotear; driver UndefinedTable, pgcode 42P01", erros()[0])
          and "tabela_que_nao_existe" not in erros()[0],
          f"3.14b o ERROR diz ONDE no NOSSO codigo (arquivo:linha funcao, nao o frame do SQLAlchemy), a classe do driver "
          f"e o pgcode, sem o SQL (obtido {erros()})")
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

    # 3.17b ... e a transacao dela esta ABERTA com a linha travada: o roteamento espera ela acabar. A espera NAO e medida:
    #       sem a trava o UPDATE final tambem bloquearia na linha dela, pelo mesmo tempo. Quem prova a trava e o estado
    #       final: a conversa fica com a Julia (a leitura sem trava veria a conversa livre e escreveria por cima dela).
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
        try:
            roteou_17b = await rotear_expedicao(conv_17b, pendente_17b, db)
        finally:
            if outra:
                outra["timer"].join()
    check(roteou_17b is False and da_julia(conv_17b, lead_17b)
          and marcadores(lead_17b) == [marcador(msg_17b, "whatsapp", ["snow_trip"])] and erros() == [],
          f"3.17b a Julia commitou segurando a trava: False, a conversa e o dono do lead ficam como ela deixou, "
          f"marcador 'ignorada_outro_atendente' e nenhum ERROR (obtido {estado(conv_17b)}, {marcadores(lead_17b)}, {erros()})")

    # 3.18 a MESMA mencao em duas mensagens em voo roteia UMA vez
    await confere_mencao_roteia_uma_vez("3.18", NUMERO[30])

    # 3.18b ... inclusive quando a outra mensagem roteia e commita no instante em que este roteamento vai pegar a trava:
    #       ele pega a trava depois dela e tem de reler o marcador DEPOIS da trava. A outra mensagem roda numa thread,
    #       com sessao e transacao proprias.
    lead_18b, conv_18b, msg_18b = caso(NUMERO[31], "quero a snow trip")
    id_18b, pendente_18b = conv_18b.id, expedicao_pendente(conv_18b, db, hoje=HOJE)
    outra_18b = {}
    travar_original = roteamento._travar_conversa

    def a_outra_mensagem_roteia():
        sessao = SessionLocal()
        try:
            outra_18b["resultado"] = asyncio.run(
                rotear_expedicao(sessao.get(Conversation, id_18b), pendente_18b, sessao))
        finally:
            sessao.close()

    def a_outra_roteia_e_so_depois_trava(sessao, conversa):
        if not outra_18b:   # a outra mensagem tambem passa por aqui, ja com o dicionario preenchido
            outra_18b["iniciada"] = True
            fio = threading.Thread(target=a_outra_mensagem_roteia)
            fio.start()
            fio.join()
        travar_original(sessao, conversa)

    with trocar(roteamento, "_travar_conversa", a_outra_roteia_e_so_depois_trava):
        captura.limpar()
        roteou_18b = await rotear_expedicao(conv_18b, pendente_18b, db)
    eventos_18b = [h[0] for h in historico_do_lead(lead_18b)]
    check(outra_18b.get("resultado") is True and roteou_18b is False
          and marcadores(lead_18b) == [marcador(msg_18b, "whatsapp", ["snow_trip"], "roteada")]
          and eventos_18b.count("responsavel_changed") == 1 and estado(conv_18b)["atendente_id"] == ALESSANDRA
          and erros() == [],
          f"3.18b a outra mensagem roteou no meio: ela -> True, este roteamento -> False, um so marcador 'roteada' e um so "
          f"responsavel_changed, a conversa com a vendedora e nenhum ERROR (obtido {outra_18b}, {roteou_18b}, "
          f"{marcadores(lead_18b)}, {eventos_18b}, {estado(conv_18b)}, {erros()})")

    # 3.19 a Bia que um humano desligou continua desligada
    await confere_bia_desligada_segue_desligada("3.19", NUMERO[32])

    confere_higiene()


# ═══ Execucao ═══════════════════════════════════════════════════════════════
print("3) roteamento contra PostgreSQL")
try:
    rodar(cenarios)
finally:
    with bruto.cursor() as cur:   # `rodar` ja soltou a sessao e o engine: o DROP SCHEMA CASCADE nao espera por eles
        cur.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
    bruto.close()

print(f"\n{'FALHOU' if falhas else 'OK'} - {len(falhas)} falha(s)")
sys.exit(1 if falhas else 0)
