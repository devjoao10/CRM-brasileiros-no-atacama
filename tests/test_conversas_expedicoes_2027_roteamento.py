# -*- coding: utf-8 -*-
"""
EXP27-01 — roteamento da expedicao 2027 (`conversas/app/services/expedicoes_roteamento.py`): funil do
lead novo, etiquetas, dono do lead e fila da conversa. E codigo, nunca a Bia, e nada disso fala com o
cliente. A deteccao do texto tem o teste dela em tests/test_conversas_expedicoes_2027.py.

Parte 1 - ESTATICA (sem banco): o `message_id` do marcador, a ordem das chamadas em
`_process_incoming_message` (lida do fonte) e as regras de `funil_do_lead_novo`.
Parte 2 - SQLite (arquivo descartavel; nao precisa de DATABASE_URL): o caminho feliz, ponta a ponta, num lead que
ja existe e ja esta vinculado, e o que nao depende do dialeto: uma mencao roteia uma vez, a Bia que um humano
desligou continua desligada, a falha que nao levanta (nem quando o rollback falha) e diz onde foi, e a etiqueta
que nao entra e e nomeada no ERROR. Os logs do roteamento (INFO inclusive) ficam num handler (o run verde nao joga
linha no stderr) e nao carregam telefone nem texto do cliente.
Criar o lead NOVO e so-PostgreSQL (`regexp_replace`, `::jsonb`) e a trava de linha da conversa e a concorrencia
tambem: os cenarios 3.1 a 3.19 moram em tests/test_conversas_expedicoes_2027_roteamento_pg.py.

Rodar (PYTHON_DOTENV_DISABLED=1 evita herdar o .env do checkout principal):
    python tests/test_conversas_expedicoes_2027_roteamento.py
"""
import ast
import contextlib
import logging
import os
import pathlib
import re
import sys

from sqlalchemy import event

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONVERSAS_DIR = ROOT / "conversas"
WEBHOOK = CONVERSAS_DIR / "app" / "routers" / "webhook.py"
DB_FILE = ROOT / "scratch" / "exp27_roteamento_sqlite_test.db"  # SQLite: arquivo descartavel
ESTE_ARQUIVO = re.escape(pathlib.Path(__file__).name)

# O engine do Conversas nasce no primeiro import de `app` e le DATABASE_URL nesse instante: o ambiente
# precisa estar pronto ANTES dos imports abaixo. Este teste e SEMPRE SQLite, qualquer que seja o DATABASE_URL de fora.
DB_FILE.parent.mkdir(exist_ok=True)
DB_FILE.unlink(missing_ok=True)
os.environ["DATABASE_URL"] = f"sqlite:///{DB_FILE.as_posix()}"
sys.path.insert(0, str(CONVERSAS_DIR))

from _conversas_expedicoes_2027_comum import (  # noqa: E402
    ALESSANDRA, FORM_2, FUNIL_PRINCIPAL, HOJE, JULIA, NUMERO, D,
    captura, caso, check, confere_bia_desligada_segue_desligada, confere_calendario, confere_higiene,
    confere_mencao_roteia_uma_vez, criar_lead, db, engine, entrar_no_funil, erros, falhas, nada_atribuido,
    nova_conversa, receber, rodar, roteamento, trocar,
)
import app.services.crm as crm  # noqa: E402
from app.models.conversation import Conversation  # noqa: E402
from app.services.expedicoes import FUNIL_EXPEDICOES  # noqa: E402
from app.services.expedicoes_roteamento import (  # noqa: E402
    ExpedicaoPendente, expedicao_pendente, funil_do_lead_novo, rotear_expedicao,
)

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


# _diagnostico: o frame que localiza a falha e o mais interno do NOSSO codigo (sob conversas/app, com / ou \ no caminho):
# o mais interno de um erro de banco e do SQLAlchemy e nao diz qual consulta falhou. So sem frame nosso vale o mais interno.
def diagnostico_do_erro_chamado_de(arquivo):
    """`_diagnostico` de um ValueError levantado em `interno.py` (uma biblioteca) e chamado de `arquivo`."""
    ns = {}
    exec(compile("def interno():\n    raise ValueError('x')\n", "/site-packages/lib/interno.py", "exec"), ns)
    exec(compile("def intermediaria(f):\n    f()\n", arquivo, "exec"), ns)
    try:
        ns["intermediaria"](ns["interno"])
    except ValueError as e:
        return roteamento._diagnostico(e)


NOSSO = str(CONVERSAS_DIR / "app" / "services" / "fantasma.py")
for separador, caminho in (("/", NOSSO.replace("\\", "/")), ("\\", NOSSO.replace("/", "\\"))):
    check(diagnostico_do_erro_chamado_de(caminho) == "ValueError em fantasma.py:2 intermediaria",
          f"_diagnostico: o frame do nosso codigo ganha do frame mais interno (da biblioteca), com '{separador}' no caminho")
check(diagnostico_do_erro_chamado_de("/outro/lugar/fantasma.py") == "ValueError em interno.py:2 interno",
      "_diagnostico: sem nenhum frame nosso vale o frame mais interno")


# ═══ 2. SQLite — o caminho feliz, ponta a ponta, e o que nao depende do dialeto ═══════════
async def cenario_sqlite():
    lead = criar_lead("Ana (CRM)", NUMERO[2])
    entrar_no_funil(lead, FUNIL_PRINCIPAL, "em_contato")
    conv = nova_conversa(NUMERO[2], lead_id=lead)
    msg = receber(conv, FORM_2)
    pendente = expedicao_pendente(conv, db, hoje=HOJE)
    check(pendente == ExpedicaoPendente(D("lp_calendario", ("pascoa", "patagonia")), msg),
          f"2.1 o formulario do calendario e detectado (obtido {pendente!r})")
    # A ordem em que o engine viu as consultas e os commits do roteamento: depois do commit final nada se le.
    ordem = []
    ao_consultar = lambda conn, cursor, statement, *resto: ordem.append("sql")  # noqa: E731
    ao_commitar = lambda conn: ordem.append("commit")  # noqa: E731
    event.listen(engine, "before_cursor_execute", ao_consultar)
    event.listen(engine, "commit", ao_commitar)
    try:
        roteou = await rotear_expedicao(conv, pendente, db)
    finally:
        event.remove(engine, "before_cursor_execute", ao_consultar)
        event.remove(engine, "commit", ao_commitar)
    check(roteou is True, "2.1 rotear_expedicao -> True, ate o fim, em SQLite")
    check(ordem and ordem[-1] == "commit",
          "2.1 nada e lido depois do commit final: o INFO de sucesso nao toca objeto expirado (uma consulta a mais, "
          "que podia falhar e logar 'nada foi atribuido' de um roteamento ja commitado)")
    confere_calendario("2.1", lead, conv, msg)
    check(expedicao_pendente(conv, db, hoje=HOJE) is None and erros() == [],
          f"2.1 sem mensagem nova a mencao ja tratada nao volta, e nenhum ERROR no caminho feliz (obtido {erros()})")

    # 2.2 / 2.3 a mesma mencao roteia uma vez; a Bia que um humano desligou continua desligada
    await confere_mencao_roteia_uma_vez("2.2", NUMERO[3])
    await confere_bia_desligada_segue_desligada("2.3", NUMERO[4])

    # 2.4 erro inesperado no passo final E o rollback da sessao tambem falha: nao levanta, nada e atribuido, e o
    #     ERROR diz ONDE foi (arquivo:linha funcao) sem o texto da excecao, que pode trazer telefone ou o SQL
    lead_4, conv_4, _ = caso(NUMERO[5], "quero a snow trip")
    pendente_4 = expedicao_pendente(conv_4, db, hoje=HOJE)

    async def sync_que_explode(lead_id, responsavel_id, sessao):
        raise RuntimeError(f"{NUMERO[5]} segredo-da-falha")

    def rollback_que_explode():
        raise RuntimeError(f"{NUMERO[5]} segredo-do-rollback")

    captura.limpar()
    levantou_4 = None
    with trocar(crm, "sync_responsavel_to_crm", sync_que_explode), trocar(db, "rollback", rollback_que_explode):
        try:
            roteou_4 = await rotear_expedicao(conv_4, pendente_4, db)
        except Exception as e:   # o contrato e NAO levantar: o teste so anota se levantou
            roteou_4, levantou_4 = None, type(e).__name__
    db.rollback()   # o de verdade: o rollback trocado nao desfez a transacao que ficou aberta
    erros_4 = erros()
    check(roteou_4 is False and levantou_4 is None and nada_atribuido(conv_4, lead_4),
          f"2.4 erro no passo final com o rollback tambem falhando: False, sem levantar, nada atribuido "
          f"(obtido {roteou_4}, levantou {levantou_4})")
    check(len(erros_4) == 2 and re.search(r"RuntimeError em expedicoes_roteamento\.py:\d+ _rotear\b", erros_4[0])
          and not re.search(ESTE_ARQUIVO, erros_4[0]) and "rollback" in erros_4[1] and "RuntimeError" in erros_4[1],
          f"2.4 o ERROR da falha diz a classe e ONDE no NOSSO codigo (arquivo:linha funcao; nao o do stub do teste) e o do "
          f"rollback diz so a classe (obtido {erros_4})")
    check(not any(s in m for m in erros_4 for s in (*NUMERO.values(), "segredo")),
          "2.4 nenhum ERROR carrega o texto da excecao (telefone, segredo)")

    # 2.5 o mesmo no catch-all de `expedicao_pendente` (None em vez de False)
    lead_5, conv_5, _ = caso(NUMERO[6], "quero a snow trip")

    def le_marcador_que_explode(sessao, lead_id):
        raise RuntimeError(f"{NUMERO[6]} segredo-da-falha")

    captura.limpar()
    levantou_5, pendente_5 = None, "nao rodou"
    with trocar(roteamento, "_ultima_mensagem_tratada", le_marcador_que_explode), \
            trocar(db, "rollback", rollback_que_explode):
        try:
            pendente_5 = expedicao_pendente(conv_5, db, hoje=HOJE)
        except Exception as e:
            levantou_5 = type(e).__name__
    db.rollback()
    erros_5 = erros()
    check(pendente_5 is None and levantou_5 is None,
          f"2.5 expedicao_pendente com a leitura do marcador e o rollback falhando: None, sem levantar "
          f"(obtido {pendente_5!r}, levantou {levantou_5})")
    check(len(erros_5) == 2 and re.search(r"RuntimeError em expedicoes_roteamento\.py:\d+ expedicao_pendente\b", erros_5[0])
          and not re.search(ESTE_ARQUIVO, erros_5[0]) and "rollback" in erros_5[1] and "RuntimeError" in erros_5[1]
          and not any(s in m for m in erros_5 for s in (*NUMERO.values(), "segredo")),
          f"2.5 o ERROR diz a classe e ONDE no NOSSO codigo, o do rollback so a classe, e nenhum carrega o texto da excecao "
          f"(obtido {erros_5})")

    # 2.6 a etiqueta que nao entra e nomeada no ERROR (os nomes sao constantes de expedicoes.py, nao texto do cliente)
    lead_6, conv_6, _ = caso(NUMERO[7], "quero saber das expedicoes 2027")   # so frase generica: so a etiqueta de origem
    pendente_6 = expedicao_pendente(conv_6, db, hoje=HOJE)
    captura.limpar()
    with trocar(crm, "add_tag_to_lead", lambda lead_id, nome, cor, sessao: False):
        roteou_6 = await rotear_expedicao(conv_6, pendente_6, db)
    check(roteou_6 is False and nada_atribuido(conv_6, lead_6) and len(erros()) == 1
          and "Origem: WhatsApp (expedição)" in erros()[0] and str(lead_6) in erros()[0],
          f"2.6 etiqueta que nao foi aplicada: False, nada atribuido e UM ERROR com o NOME da etiqueta e o lead (obtido {erros()})")

    check(any(r.levelno == logging.INFO and r.name == "app.services.expedicoes_roteamento" for r in captura.todos),
          "o INFO de sucesso do roteamento chega a captura (o logger dela fica em DEBUG; em producao o log e INFO)")
    confere_higiene()


# ═══ Execucao ═══════════════════════════════════════════════════════════════
print("\n2) caminho feliz do roteamento contra SQLite")
try:
    rodar(cenario_sqlite)
finally:
    with contextlib.suppress(OSError):
        DB_FILE.unlink(missing_ok=True)

print("\n3) cenarios contra PostgreSQL: em tests/test_conversas_expedicoes_2027_roteamento_pg.py (criar o lead novo e a trava")
print("     de linha da conversa so existem em PostgreSQL; ele pula em voz alta sem DATABASE_URL_EXP27_ROTEAMENTO_PROOF)")
print(f"\n{'FALHOU' if falhas else 'OK'} - {len(falhas)} falha(s) (partes 1 e 2)")
sys.exit(1 if falhas else 0)
