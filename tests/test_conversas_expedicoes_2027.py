# -*- coding: utf-8 -*-
"""
EXP27-01 — deteccao de expedicao 2027 no texto do cliente e roteamento do lead.

Quem diz que uma conversa e de expedicao 2027 (de qual expedicao e por qual
porta — landing page ou WhatsApp) e uma REGRA DE TEXTO, nunca a Bia: a mesma
mensagem produz sempre a mesma deteccao. O roteamento que vem depois (funil,
etiquetas, dono do lead, fila da conversa) tambem e codigo, e nada dele fala com
o cliente. Este arquivo prova as duas metades.

Parte 1 — PURA (roda sempre; nenhuma consulta a banco, nenhuma rede, nenhum relogio):
`normalizar_texto`, `detectar_expedicao` e `tags_da_deteccao` de
`conversas/app/services/expedicoes.py`, mais a ordem das chamadas em
`_process_incoming_message` (lida do fonte).
  lp_carnaval             texto pronto que o botao da LP "Ceus do Carnaval" manda
  lp_calendario           formulario do Pre-Cadastro VIP; os 10 titulos exatos da LP
  whatsapp                cliente digitando; cada apelido da tabela; frases genericas
  variantes_de_digitacao  acento a menos, caixa, espaco duplo, emoji, "&" no lugar de "e"
  negativos               palavras do produto regular parecidas NAO detectam
  historico               varias mensagens; precedencia da origem; ordem do calendario
  vigencia                detecta ate 2027-11-19 (inclusive), nunca depois
  tags                    nomes e cores exatos das etiquetas
  marcador                `message_id` do marcador lido de dict (PostgreSQL) e de str (SQLite)
  webhook_ordem           pendente -> vinculo ao lead -> roteamento -> resposta automatica

Parte 2 — roteamento contra PostgreSQL (so com DATABASE_URL de PostgreSQL; sem ele
PULA, em voz alta — o SQL do crm.py e so-PostgreSQL):
  3.1   numero novo + botao da LP do Carnaval: o lead nasce SO no funil Expedicoes 2027
        (etapa sem_contato), com as 3 etiquetas, dono = a vendedora e a conversa na fila
        atribuida a ela com a Bia LIGADA; nenhuma mensagem sai para o cliente
  3.2   lead que ja esta no funil principal + formulario do calendario: fica nos DOIS funis
  3.3   sem mensagem nova, a mencao ja tratada nao volta; `add_lead_to_funnel` e idempotente
  3.4   conversa devolvida a Bia + "ok": nao volta para a vendedora
  3.5   mencao NOVA: roteia de novo
  3.6   funil ainda nao existe: nada e atribuido; com o funil criado a proxima mensagem conclui
  3.7   responsavel ausente, invalido, inativo ou inexistente: nada e atribuido, ERROR
  3.8   conversa com outro atendente: nada muda e a mencao conta como tratada
  3.9   fila: mantem `queued_at`; ja atendida e fora da fila volta a esperar; ja e dela
  3.10  dois funis ativos com o mesmo nome normalizado: recusa, ERROR
  3.11  conversa sem lead: False + ERROR
  3.12  historico: so mensagem RECEBIDA conta; janela de LIMITE_HISTORICO; sem mencao nem toca o CRM
  3.13  data padrao = Brasilia (UTC-3)
  3.14  erro de banco (tratado ou nao): nunca levanta, limpa a transacao e nao deixa atribuicao pela metade
  3.15  `funnel_nome` vale mais que DEFAULT_FUNNEL_ID; sem ele o lead novo nasce onde sempre nasceu
Os logs de `app.services.expedicoes` sao capturados com um handler: o run verde nao joga
linhas de log no stderr, e eles nao carregam telefone nem texto do cliente.

Rodar:
    PYTHON_DOTENV_DISABLED=1 python tests/test_conversas_expedicoes_2027.py        # Parte 1
    PYTHON_DOTENV_DISABLED=1 DATABASE_URL=postgresql+psycopg2://user:senha@host:porta/base \
        python tests/test_conversas_expedicoes_2027.py                            # completo
"""
import ast
import logging
import os
import pathlib
import sys
import urllib.parse
from datetime import date, datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONVERSAS_DIR = ROOT / "conversas"
WEBHOOK = CONVERSAS_DIR / "app" / "routers" / "webhook.py"

# Schema descartavel da Parte 2: criado e DERRUBADO aqui dentro, entao apontar
# DATABASE_URL para uma base povoada nao toca em nada existente.
SCHEMA = "exp27_roteamento_test"

# O engine do Conversas nasce no primeiro import de `app` e le DATABASE_URL nesse
# instante. A Parte 1 ja importa `app` (via expedicoes), entao o ambiente da Parte 2
# precisa estar pronto ANTES do import logo abaixo.
url_bruta = os.environ.get("DATABASE_URL", "")
e_postgres = url_bruta.startswith(("postgresql", "postgres://"))
bruto = None
if e_postgres:
    import psycopg2
    from psycopg2.extensions import ISOLATION_LEVEL_AUTOCOMMIT

    bruto = psycopg2.connect(url_bruta.replace("postgresql+psycopg2://", "postgresql://", 1))
    bruto.set_isolation_level(ISOLATION_LEVEL_AUTOCOMMIT)
    with bruto.cursor() as cur:
        # Sem lock_timeout, um DROP SCHEMA CASCADE que esbarre numa transacao aberta
        # (teste que falhou no meio) espera para SEMPRE — o teste travaria em vez de
        # reprovar. 10s e folga de sobra para um schema descartavel.
        cur.execute("SET lock_timeout = '10s'")
        cur.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
        cur.execute(f"CREATE SCHEMA {SCHEMA}")
    sep = "&" if "?" in url_bruta else "?"
    opcao = urllib.parse.quote(f"-csearch_path={SCHEMA}")
    os.environ.update({
        "ENVIRONMENT": "development",
        "DATABASE_URL": f"{url_bruta}{sep}options={opcao}",
        "SECRET_KEY": "exp27-roteamento",
        "CONVERSAS_SEED_DEV_DATA": "false",
        "META_APP_SECRET": "",
        "N8N_AGENT_ENABLED": "false",
        # Funil e etapa do lead novo SEM expedicao: fixos, para o teste nao depender da maquina.
        "DEFAULT_FUNNEL_NOME": "Vendas: Principal",
        "DEFAULT_ETAPA_NOME": "Sem Contato",
    })
    os.environ.pop("DEFAULT_FUNNEL_ID", None)
sys.path.insert(0, str(CONVERSAS_DIR))

import app.services.expedicoes as expedicoes  # noqa: E402
from app.services.expedicoes import (  # noqa: E402
    FUNIL_EXPEDICOES,
    DeteccaoExpedicao,
    detectar_expedicao,
    normalizar_texto,
    tags_da_deteccao,
)

D = DeteccaoExpedicao
HOJE = date(2026, 12, 8)

# Textos reais das landing pages.
CARNAVAL_LP = [
    "Olá! Tenho interesse na Expedição Atacama: Céus do Carnaval (05 a 10/02/2027).",
    "Olá! Quero reservar minha vaga na Expedição Atacama: Céus do Carnaval (05 a 10/02/2027) na opção: Plano Completo.",
    "Olá! Quero garantir minha vaga na Expedição Atacama: Céus do Carnaval (05 a 10/02/2027). Pode me enviar os próximos passos?",
    "Olá! Gostaria de receber mais detalhes sobre a observação do Eclipse Solar e o roteiro da Expedição Céus do Carnaval 2027.",
    "Olá! Quero fazer minha reserva na Expedição Atacama: Céus do Carnaval (05 a 10/02/2027).",
]
CABECALHO_FORM = ("Olá! Fiz meu Pré-Cadastro VIP nas Expedições 2027 da BNA.\nNome: Ana\nE-mail: ana@x.com\n"
                  "Expedições de interesse:\n")
FORM_2 = (CABECALHO_FORM + "- Março (24 a 29/03) - EXPEDIÇÃO DE PÁSCOA\n"
          "- Novembro (12 a 19/11) - PATAGÔNIA SELVAGEM: CIRCUITO W & PUMAS")

# Os 10 titulos exatos da LP, na ordem do calendario.
TITULOS_LP = [
    ("carnaval", "ATACAMA: CÉUS DO CARNAVAL"),
    ("pascoa", "EXPEDIÇÃO DE PÁSCOA"),
    ("uyuni_abril", "ATACAMA & UYUNI: ENTRE DOIS MUNDOS"),
    ("essencial", "ATACAMA ESSENCIAL"),
    ("selvagem", "ATACAMA SELVAGEM E CAMPING"),
    ("snow_trip", "SNOW TRIP CHILE: CORDILHEIRA & VINHOS"),
    ("wellness", "DESERTO INTERIOR: RETIRO WELLNESS"),
    ("private_luxury", "ATACAMA & UYUNI PRIVATE LUXURY"),
    ("noites_andinas", "ATACAMA: NOITES ANDINAS & VIA LÁCTEA"),
    ("patagonia", "PATAGÔNIA SELVAGEM: CIRCUITO W & PUMAS"),
]
CODIGOS_CALENDARIO = tuple(codigo for codigo, _ in TITULOS_LP)

# Cada apelido da tabela, como o cliente digita (com acento, caixa e "&").
APELIDOS_NATURAIS = [
    ("carnaval", "o Céus do Carnaval"), ("carnaval", "o Eclipse"),
    ("pascoa", "a Expedição de Páscoa"),
    ("uyuni_abril", "a Entre Dois Mundos"),
    ("essencial", "o Atacama Essencial"),
    ("selvagem", "o Atacama Selvagem"), ("selvagem", "o Selvagem e Camping"),
    ("snow_trip", "a Snow Trip"), ("snow_trip", "a Cordilheira e Vinhos"),
    ("snow_trip", "a Cordilheira & Vinhos"),
    ("wellness", "o Retiro Wellness"), ("wellness", "o Deserto Interior"),
    ("private_luxury", "o Private Luxury"),
    ("noites_andinas", "as Noites Andinas"),
    ("patagonia", "a Patagônia"), ("patagonia", "o Circuito W"), ("patagonia", "Torres del Paine"),
]

# Etiquetas exatas (nome, expedicao) na ordem do calendario.
TAGS_EXPEDICAO = [
    ("carnaval", "Expedição 2027: Céus do Carnaval"),
    ("pascoa", "Expedição 2027: Páscoa"),
    ("uyuni_abril", "Expedição 2027: Atacama & Uyuni"),
    ("essencial", "Expedição 2027: Atacama Essencial"),
    ("selvagem", "Expedição 2027: Selvagem e Camping"),
    ("snow_trip", "Expedição 2027: Snow Trip"),
    ("wellness", "Expedição 2027: Retiro Wellness"),
    ("private_luxury", "Expedição 2027: Private Luxury"),
    ("noites_andinas", "Expedição 2027: Noites Andinas"),
    ("patagonia", "Expedição 2027: Patagônia"),
]

falhas = []


def check(cond, msg):
    print(f"  {'PASS' if cond else 'FAIL'}: {msg}")
    if not cond:
        falhas.append(msg)


def curto(texto, limite=40):
    """Rotulo ASCII e curto de um texto do cliente: o console do Windows e cp1252 e
    um emoji no print derrubaria o teste."""
    return ascii(texto[:limite] if texto else texto)


def check_deteccao(rotulo, textos, esperado, hoje=HOJE):
    """`esperado` = DeteccaoExpedicao ou None; a mensagem mostra o obtido quando diverge."""
    obtido = detectar_expedicao(textos, hoje)
    detalhe = "" if obtido == esperado else f" (obtido {obtido!r})"
    check(obtido == esperado, f"{rotulo} -> {esperado!r}{detalhe}")


# ══════════════════════════════════════════════════════════════════════════
# 1. Deteccao pura — sem banco, roda sempre
# ══════════════════════════════════════════════════════════════════════════
print("1) expedicoes.py - deteccao pura (sem banco)")

# normalizar_texto: a base de todo casamento
check(normalizar_texto("OLÁ!!  Céus-do   Carnaval 🌌") == "ola ceus do carnaval",
      "normalizar_texto: sem acento, minusculas, pontuacao/emoji viram espaco, espacos colapsados")
check(normalizar_texto("  Pré-Cadastro VIP\n") == "pre cadastro vip",
      "normalizar_texto: hifen e quebra de linha viram espaco; as pontas sao aparadas")
check(normalizar_texto("PATAGÔNIA & Circuito-W") == "patagonia circuito w",
      "normalizar_texto: '&' vira espaco (por isso 'cordilheira vinhos' tambem e apelido)")
check(normalizar_texto("") == "" and normalizar_texto(None) == "",
      "normalizar_texto: vazio e None -> ''")

# lp_carnaval: texto pronto que o botao da LP manda
for texto in CARNAVAL_LP:
    check_deteccao(f"lp_carnaval: {curto(texto)}", [texto], D("lp_carnaval", ("carnaval",)))

# lp_calendario: formulario do Pre-Cadastro VIP
check_deteccao("lp_calendario: FORM_2 (Pascoa + Patagonia)", [FORM_2],
               D("lp_calendario", ("pascoa", "patagonia")))
form_10 = CABECALHO_FORM + "\n".join(f"- {titulo}" for _, titulo in TITULOS_LP)
check_deteccao("lp_calendario: formulario com os 10 titulos exatos -> 10 codigos na ordem do calendario",
               [form_10], D("lp_calendario", CODIGOS_CALENDARIO))
form_10_invertido = CABECALHO_FORM + "\n".join(f"- {titulo}" for _, titulo in reversed(TITULOS_LP))
check_deteccao("lp_calendario: titulos listados de tras para frente -> mesma ordem do calendario",
               [form_10_invertido], D("lp_calendario", CODIGOS_CALENDARIO))
check_deteccao("lp_calendario: 'ATACAMA & UYUNI PRIVATE LUXURY' -> so private_luxury, nunca uyuni_abril",
               [CABECALHO_FORM + "- ATACAMA & UYUNI PRIVATE LUXURY"], D("lp_calendario", ("private_luxury",)))
check_deteccao("lp_calendario: formulario sem nenhuma expedicao marcada -> origem sem expedicoes",
               ["Fiz meu Pré-Cadastro VIP nas Expedições 2027 da BNA."], D("lp_calendario", ()))
check_deteccao("lp_calendario: titulo do Carnaval com 'Expedição' no MESMO texto -> lp_calendario vence",
               [CABECALHO_FORM + "- Expedição Atacama: Céus do Carnaval"], D("lp_calendario", ("carnaval",)))

# whatsapp: o cliente digitando
check_deteccao("whatsapp: expedicao de pascoa", ["vcs vão ter a expedição de páscoa?"],
               D("whatsapp", ("pascoa",)))
check_deteccao("whatsapp: 'eclipse' e a expedicao do Carnaval", ["quero ver o eclipse"],
               D("whatsapp", ("carnaval",)))
check_deteccao("whatsapp: snow trip", ["e a snow trip?"], D("whatsapp", ("snow_trip",)))
check_deteccao("whatsapp: Torres del Paine e a Patagonia", ["Torres del Paine em novembro"],
               D("whatsapp", ("patagonia",)))
check_deteccao("whatsapp: frase generica -> detecta sem expedicao especifica",
               ["quero saber das expedições de 2027"], D("whatsapp", ()))
for frase in ["expedição 2027", "Expedições 2027", "expedição de 2027", "pré-cadastro VIP"]:
    check_deteccao(f"whatsapp: frase generica {curto(frase)}", [frase], D("whatsapp", ()))
for codigo, natural in APELIDOS_NATURAIS:
    check_deteccao(f"whatsapp: apelido {curto(natural)}", [f"vocês têm {natural}?"],
                   D("whatsapp", (codigo,)))

# variantes_de_digitacao: o texto pronto da LP mexido pelo cliente continua detectado
check_deteccao("variantes_de_digitacao: sem acento", ["expedicao atacama ceus do carnaval"],
               D("lp_carnaval", ("carnaval",)))
check_deteccao("variantes_de_digitacao: espaco duplo e emoji",
               ["OLÁ!!  quero a   Expedição Atacama:   Céus do Carnaval 🌌"],
               D("lp_carnaval", ("carnaval",)))
check_deteccao("variantes_de_digitacao: caixa alta", ["EXPEDIÇÃO ATACAMA: CÉUS DO CARNAVAL"],
               D("lp_carnaval", ("carnaval",)))
check_deteccao("variantes_de_digitacao: '&' trocado por 'e'",
               ["snow trip chile cordilheira e vinhos"], D("whatsapp", ("snow_trip",)))

# negativos: palavras do produto regular parecidas com expedicao
for texto in ["quero ir pro uyuni", "vou viajar na páscoa", "expedição pro salar",
              "pacote atacama total", "atacama selvagemente lindo", "", None]:
    check_deteccao(f"negativos: {curto(texto)}", [texto], None)

# historico: varias mensagens da mesma conversa
check_deteccao("historico: a mencao pode estar em qualquer mensagem",
               ["oi", CARNAVAL_LP[0], "tudo bem?"], D("lp_carnaval", ("carnaval",)))
check_deteccao("historico: lp_calendario vence lp_carnaval; expedicoes somadas na ordem do calendario",
               [CARNAVAL_LP[0], FORM_2], D("lp_calendario", ("carnaval", "pascoa", "patagonia")))
check_deteccao("historico: a precedencia nao depende da ordem das mensagens",
               [FORM_2, CARNAVAL_LP[0]], D("lp_calendario", ("carnaval", "pascoa", "patagonia")))
check_deteccao("historico: lp_carnaval vence whatsapp",
               ["quero ver o eclipse", CARNAVAL_LP[0]], D("lp_carnaval", ("carnaval",)))
check_deteccao("historico: origem lp_calendario exige as duas frases no MESMO texto",
               ["Fiz meu Pré-Cadastro VIP", "quero saber das expedições 2027"], D("whatsapp", ()))
check_deteccao("historico: ordem do calendario, sem repeticao",
               ["quero a patagônia", "e a expedição de páscoa?", "patagônia de novo"],
               D("whatsapp", ("pascoa", "patagonia")))
check_deteccao("historico: aceita iterador de uso unico",
               (texto for texto in ["oi", CARNAVAL_LP[0]]), D("lp_carnaval", ("carnaval",)))
check_deteccao("historico: sem mensagens -> None", [], None)
check_deteccao("historico: so vazias -> None", [None, "", "   "], None)

# vigencia: detecta ate 2027-11-19 (inclusive)
check_deteccao("vigencia: 2027-11-19 detecta", [CARNAVAL_LP[0]], D("lp_carnaval", ("carnaval",)),
               hoje=date(2027, 11, 19))
check_deteccao("vigencia: 2027-11-20 nao detecta", [CARNAVAL_LP[0]], None, hoje=date(2027, 11, 20))

# tags: (nome, cor) — a de origem primeiro, depois uma por expedicao
check(tags_da_deteccao(D("lp_calendario", ("pascoa", "patagonia"))) == [
    ("Origem: LP Calendário 2027", "#0EA5E9"),
    ("Expedição 2027: Páscoa", "#F97316"),
    ("Expedição 2027: Patagônia", "#F97316"),
], "tags: lp_calendario + pascoa + patagonia -> origem primeiro, depois uma por expedicao")
check(tags_da_deteccao(D("lp_carnaval", ())) == [("Origem: LP Céus do Carnaval", "#0EA5E9")],
      "tags: lp_carnaval sem expedicoes -> so a etiqueta de origem")
for codigo, nome in TAGS_EXPEDICAO:
    check(tags_da_deteccao(D("whatsapp", (codigo,))) == [
        ("Origem: WhatsApp (expedição)", "#0EA5E9"), (nome, "#F97316")],
        f"tags: whatsapp + {codigo} -> {ascii(nome)}")
check(FUNIL_EXPEDICOES == "Expedições 2027", "funil: nome exato do funil de destino (com acentos)")

# marcador: o `message_id` volta igual do PostgreSQL (coluna JSON -> dict) e do SQLite (str)
check(expedicoes._message_id_do_marcador({"message_id": 12, "resultado": "roteada"}) == 12
      and expedicoes._message_id_do_marcador('{"message_id": 12, "resultado": "roteada"}') == 12,
      "marcador: message_id lido de dict (PostgreSQL) e de str JSON (SQLite)")

# webhook_ordem: o fonte de `_process_incoming_message` (nao executa o webhook). O roteamento
# decide ANTES de a conversa ser vinculada ao lead (o funil do lead NOVO depende dele) e
# antes de qualquer resposta automatica sair.
arvore_webhook = ast.parse(WEBHOOK.read_text(encoding="utf-8"))
corpo_webhook = next(n for n in ast.walk(arvore_webhook)
                     if isinstance(n, ast.AsyncFunctionDef) and n.name == "_process_incoming_message")


def chamadas(nome):
    """Chamadas a `nome(...)` ou `x.nome(...)` dentro de `_process_incoming_message`, em ordem de linha."""
    return sorted(
        (n for n in ast.walk(corpo_webhook)
         if isinstance(n, ast.Call)
         and (getattr(n.func, "attr", None) == nome or getattr(n.func, "id", None) == nome)),
        key=lambda n: n.lineno,
    )


pendente_wh, vinculo_wh, roteio_wh, resposta_wh = (
    chamadas(n) for n in ("expedicao_pendente", "auto_link_conversation",
                          "rotear_expedicao", "_send_auto_reply_if_needed"))
check(len(pendente_wh) == len(vinculo_wh) == len(roteio_wh) == len(resposta_wh) == 1
      and pendente_wh[0].lineno < vinculo_wh[0].lineno < roteio_wh[0].lineno < resposta_wh[0].lineno,
      "webhook_ordem: expedicao_pendente -> auto_link_conversation -> rotear_expedicao -> "
      "_send_auto_reply_if_needed, uma chamada de cada")
check(bool(vinculo_wh) and any(k.arg == "funnel_nome" for k in vinculo_wh[0].keywords),
      "webhook_ordem: auto_link_conversation recebe funnel_nome=")

# ══════════════════════════════════════════════════════════════════════════
# 2. Roteamento contra PostgreSQL — o SQL do roteamento passa pelo crm.py (so-PostgreSQL)
# ══════════════════════════════════════════════════════════════════════════
if not e_postgres:
    print("\n2) roteamento contra o banco - PULADO")
    print(f"     DATABASE_URL={url_bruta or '(vazia)'} nao e PostgreSQL.")
    print("     O roteamento passa pelo crm.py, que e SO-PostgreSQL (sync_responsavel_to_crm e")
    print("     auto_create_lead_in_crm usam NOW(); a criacao do lead usa ::jsonb): em SQLite ele")
    print("     levanta e o resultado seria um verde falso.")
    print("     Rode de novo com DATABASE_URL=postgresql+psycopg2://... para provar o comportamento.")
    print(f"\n{'FALHOU' if falhas else 'OK'} - {len(falhas)} falha(s) (so a Parte 1)")
    sys.exit(1 if falhas else 0)

print("\n2) roteamento contra PostgreSQL")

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
from app.models.conversation import Conversation, Message  # noqa: E402
from app.services.expedicoes import (  # noqa: E402
    LIMITE_HISTORICO,
    ExpedicaoPendente,
    expedicao_pendente,
    rotear_expedicao,
)

ALESSANDRA, JULIA, EX_ATENDENTE = 7, 8, 9   # ids dos usuarios semeados (o ultimo e inativo)
FUNIL_PRINCIPAL, FUNIL_EXP = 1, 2            # ids dos funis semeados
T0 = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)   # instante de entrada na fila
T1 = datetime(2026, 12, 8, 13, 0, tzinfo=timezone.utc)   # primeira resposta humana
NUMERO = {n: f"551198765{n:04d}" for n in range(1, 30)}  # um wa_id por cenario


class CapturaLogs(logging.Handler):
    """Guarda os registros dos loggers sob teste: o teste afirma o que foi logado e o run
    verde nao joga linha de log no stderr (sem handler, o `lastResort` imprime todo WARNING)."""

    def __init__(self):
        super().__init__(level=logging.DEBUG)
        self.registros = []

    def emit(self, record):
        self.registros.append(record)

    def limpar(self):
        self.registros.clear()

    def mensagens(self, nivel=None):
        """Mensagens JA formatadas; de exatamente `nivel` se informado, senao de todos."""
        return [r.getMessage() for r in self.registros if nivel is None or r.levelno == nivel]


captura = CapturaLogs()
LOGGERS = [logging.getLogger("app.services.expedicoes"), logging.getLogger("app.services.crm")]

# Tabelas do CRM que o Conversas enxerga na base compartilhada (recorte do schema real, com as
# colunas de `lead_history` que o evento `entered_funnel` usa). `users` vem do espelho do Conversas.
DDL = [
    "CREATE TABLE leads (id SERIAL PRIMARY KEY, nome VARCHAR(200) NOT NULL,"
    " email VARCHAR(255), whatsapp VARCHAR(30),"
    " campos_personalizados JSON NOT NULL DEFAULT '{}',"
    " status_venda VARCHAR(30) NOT NULL DEFAULT 'em_negociacao',"
    " is_active BOOLEAN NOT NULL DEFAULT true,"
    " responsavel_id INTEGER REFERENCES users(id) ON DELETE SET NULL,"
    " created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),"
    " updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())",
    "CREATE INDEX ix_leads_whatsapp ON leads (whatsapp)",
    "CREATE TABLE tags (id SERIAL PRIMARY KEY, nome VARCHAR(100) UNIQUE NOT NULL,"
    " cor VARCHAR(20), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())",
    "CREATE TABLE lead_tags (lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE,"
    " tag_id INTEGER REFERENCES tags(id) ON DELETE CASCADE, PRIMARY KEY (lead_id, tag_id))",
    "CREATE TABLE funnels (id SERIAL PRIMARY KEY, nome VARCHAR(200) UNIQUE NOT NULL,"
    " etapas JSON NOT NULL DEFAULT '[]', is_active BOOLEAN NOT NULL DEFAULT true)",
    "CREATE TABLE funnel_entries (id SERIAL PRIMARY KEY,"
    " lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,"
    " funnel_id INTEGER NOT NULL REFERENCES funnels(id) ON DELETE CASCADE,"
    " etapa_id VARCHAR(100) NOT NULL, posicao INTEGER DEFAULT 0,"
    " created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),"
    " updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())",
    "CREATE UNIQUE INDEX uq_funnel_entries_lead_funnel ON funnel_entries (lead_id, funnel_id)",
    "CREATE TABLE lead_history (id SERIAL PRIMARY KEY,"
    " lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,"
    " evento VARCHAR(50) NOT NULL, descricao TEXT,"
    " funnel_id INTEGER REFERENCES funnels(id) ON DELETE SET NULL,"
    " etapa_origem VARCHAR(100), etapa_destino VARCHAR(100), funnel_origem_id INTEGER,"
    " dados JSON, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())",
]
ETAPAS = '[{"id": "sem_contato", "nome": "Sem Contato"}, {"id": "em_contato", "nome": "Em contato"}]'


def montar():
    Base.metadata.create_all(engine)   # `users` (espelho), conversations, messages...
    with engine.begin() as con:
        for stmt in DDL:
            con.execute(text(stmt))
        for uid, nome, ativo in ((ALESSANDRA, "Alessandra", True), (JULIA, "Julia", True),
                                 (EX_ATENDENTE, "Ex-atendente", False)):
            con.execute(
                text("INSERT INTO users (id, nome, email, hashed_password, is_active, email_verified)"
                     " VALUES (:i, :n, :e, 'x', :a, true)"),
                {"i": uid, "n": nome, "e": f"u{uid}@exp27.test", "a": ativo})
        for fid, nome in ((FUNIL_PRINCIPAL, "Vendas: Principal"), (FUNIL_EXP, "Expedições 2027")):
            con.execute(
                text("INSERT INTO funnels (id, nome, etapas, is_active) VALUES (:i, :n, :e, true)"),
                {"i": fid, "n": nome, "e": ETAPAS})


db = SessionLocal()  # fechada no `finally` la embaixo, inclusive quando um check estoura


def consulta(sql, **params):
    """Le o que ESTA COMMITADO: encerra a transacao aberta da sessao antes de consultar."""
    db.rollback()
    return db.execute(text(sql), params).fetchall()


def nova_conversa(numero, **campos):
    conv = Conversation(whatsapp=numero, nome="Maria", lead_id=campos.pop("lead_id", 0),
                        status="aberta", **campos)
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
    with engine.begin() as con:
        return con.execute(
            text("INSERT INTO leads (nome, whatsapp, responsavel_id) VALUES (:n, :w, :r) RETURNING id"),
            {"n": nome, "w": whatsapp, "r": responsavel_id}).scalar()


def entrar_no_funil(lead_id, funnel_id, etapa):
    with engine.begin() as con:
        con.execute(
            text("INSERT INTO funnel_entries (lead_id, funnel_id, etapa_id) VALUES (:l, :f, :e)"),
            {"l": lead_id, "f": funnel_id, "e": etapa})


def tags_do_lead(lead_id):
    return {r.nome for r in consulta(
        "SELECT t.nome FROM tags t JOIN lead_tags lt ON lt.tag_id = t.id WHERE lt.lead_id = :l",
        l=lead_id)}


def funis_do_lead(lead_id):
    return {r.funnel_id: r.etapa_id for r in consulta(
        "SELECT funnel_id, etapa_id FROM funnel_entries WHERE lead_id = :l", l=lead_id)}


def responsavel_do_lead(lead_id):
    return consulta("SELECT responsavel_id FROM leads WHERE id = :l", l=lead_id)[0].responsavel_id


def marcadores(lead_id):
    """`dados` dos marcadores do lead, do mais antigo ao mais novo."""
    return [r.dados if isinstance(r.dados, dict) else json.loads(r.dados) for r in consulta(
        "SELECT dados FROM lead_history WHERE lead_id = :l AND evento = :e ORDER BY id",
        l=lead_id, e=expedicoes.EVENTO_MARCADOR)]


def fotografia():
    """Contagem de linhas das tabelas que o roteamento escreve: 'nada mudou' = fotografia igual."""
    return {t: consulta(f"SELECT count(*) AS n FROM {t}")[0].n
            for t in ("leads", "tags", "lead_tags", "funnel_entries", "lead_history")}


def estado(conv):
    db.refresh(conv)
    return {c: getattr(conv, c) for c in (
        "atendente_id", "queued_at", "is_bot_active", "responsavel_id", "responsavel_nome",
        "primeira_resposta_humana_at")}


def saidas_para_o_cliente(conv):
    return consulta("SELECT count(*) AS n FROM messages WHERE conversation_id = :c"
                    " AND direction = 'outbound'", c=conv.id)[0].n


def devolver_a_bia(conv):
    conv.atendente_id, conv.queued_at = None, None
    conv.primeira_resposta_humana_at, conv.is_bot_active = None, True
    db.commit()


def erros():
    return captura.mensagens(logging.ERROR)


async def cenarios():
    os.environ["EXPEDICOES_RESPONSAVEL_ID"] = str(ALESSANDRA)

    # 3.1 numero novo, 1a mensagem = botao da LP "Ceus do Carnaval"
    conv_1 = nova_conversa(NUMERO[1])
    msg_1 = receber(conv_1, CARNAVAL_LP[0])
    pendente = expedicao_pendente(conv_1, db, hoje=HOJE)
    check(pendente == ExpedicaoPendente(D("lp_carnaval", ("carnaval",)), msg_1),
          f"3.1 a 1a mensagem e detectada: lp_carnaval/carnaval ate a mensagem {msg_1} (obtido {pendente!r})")
    ligado = await crm.auto_link_conversation(conv_1, db, funnel_nome=FUNIL_EXPEDICOES)
    lead_1 = conv_1.lead_id
    check(ligado is True and lead_1 > 0, f"3.1 a conversa foi vinculada a um lead novo (lead_id={lead_1})")
    check(funis_do_lead(lead_1) == {FUNIL_EXP: "sem_contato"},
          f"3.1 o lead novo nasce SO no funil Expedicoes 2027, na etapa sem_contato (obtido {funis_do_lead(lead_1)})")
    check(await rotear_expedicao(conv_1, pendente, db) is True, "3.1 rotear_expedicao -> True")
    check(tags_do_lead(lead_1) == {"WhatsApp", "Origem: LP Céus do Carnaval", "Expedição 2027: Céus do Carnaval"},
          f"3.1 etiquetas: WhatsApp + origem + expedicao (obtido {sorted(tags_do_lead(lead_1))})")
    check(responsavel_do_lead(lead_1) == ALESSANDRA, "3.1 o dono do lead no CRM e a vendedora")
    est_1 = estado(conv_1)
    check(est_1["atendente_id"] == ALESSANDRA and est_1["responsavel_id"] == ALESSANDRA
          and est_1["responsavel_nome"] == "Alessandra",
          f"3.1 conversa atribuida a ela, com o nome dela no cache (obtido {est_1})")
    check(est_1["queued_at"] is not None and est_1["primeira_resposta_humana_at"] is None
          and est_1["is_bot_active"] is True,
          "3.1 conversa entra na fila esperando a 1a resposta dela, com a Bia LIGADA")
    check(marcadores(lead_1) == [{"message_id": msg_1, "origem": "lp_carnaval",
                                  "expedicoes": ["carnaval"], "resultado": "roteada"}],
          f"3.1 marcador com o id da mensagem tratada (obtido {marcadores(lead_1)})")
    check(saidas_para_o_cliente(conv_1) == 0, "3.1 nenhuma mensagem sai para o cliente")

    # 3.2 lead que JA esta no funil principal + formulario do calendario
    lead_2 = criar_lead("Ana (CRM)", NUMERO[2])
    entrar_no_funil(lead_2, FUNIL_PRINCIPAL, "em_contato")
    conv_2 = nova_conversa(NUMERO[2])
    msg_2 = receber(conv_2, FORM_2)
    pendente_2 = expedicao_pendente(conv_2, db, hoje=HOJE)
    check(pendente_2 == ExpedicaoPendente(D("lp_calendario", ("pascoa", "patagonia")), msg_2),
          f"3.2 o formulario e detectado: lp_calendario/pascoa+patagonia (obtido {pendente_2!r})")
    await crm.auto_link_conversation(conv_2, db, funnel_nome=FUNIL_EXPEDICOES)
    check(conv_2.lead_id == lead_2, "3.2 a conversa vincula ao lead que JA existe, sem criar outro")
    check(await rotear_expedicao(conv_2, pendente_2, db) is True, "3.2 rotear_expedicao -> True")
    check(funis_do_lead(lead_2) == {FUNIL_PRINCIPAL: "em_contato", FUNIL_EXP: "sem_contato"},
          f"3.2 o lead fica nos DOIS funis e a etapa do antigo nao muda (obtido {funis_do_lead(lead_2)})")
    historico_funil = [(r.funnel_id, r.etapa_destino, r.dados) for r in consulta(
        "SELECT funnel_id, etapa_destino, dados FROM lead_history WHERE lead_id = :l"
        " AND evento = 'entered_funnel'", l=lead_2)]
    check(historico_funil == [(FUNIL_EXP, "sem_contato", {})],
          f"3.2 lead_history entered_funnel do funil novo, com dados preenchidos (obtido {historico_funil})")
    check(tags_do_lead(lead_2) == {"Origem: LP Calendário 2027", "Expedição 2027: Páscoa",
                                   "Expedição 2027: Patagônia"},
          f"3.2 etiquetas: origem do calendario + Pascoa + Patagonia (obtido {sorted(tags_do_lead(lead_2))})")

    # 3.3 sem mensagem nova a mencao ja tratada nao volta
    antes, est_antes = fotografia(), estado(conv_1)
    check(expedicao_pendente(conv_1, db, hoje=HOJE) is None,
          "3.3 sem mensagem nova, expedicao_pendente -> None (a mencao ja foi tratada)")
    check(crm.add_lead_to_funnel(lead_1, FUNIL_EXPEDICOES, db) is True,
          "3.3 add_lead_to_funnel de lead que ja esta no funil -> True")
    check(fotografia() == antes and estado(conv_1) == est_antes,
          "3.3 nada mudou: nenhuma linha nova em lead/funil/etiqueta/historico e a conversa igual")

    # 3.4 a vendedora devolve a conversa a Bia e o cliente manda "ok"
    devolver_a_bia(conv_1)
    receber(conv_1, "ok")
    check(expedicao_pendente(conv_1, db, hoje=HOJE) is None,
          "3.4 'ok' depois da devolucao: a mencao antiga nao reenvia a conversa a vendedora")
    est = estado(conv_1)
    check(est["atendente_id"] is None and est["queued_at"] is None and est["is_bot_active"] is True,
          "3.4 a conversa segue com a Bia")

    # 3.5 mencao NOVA depois da devolucao
    msg_5 = receber(conv_1, "e a patagônia?")
    pendente_5 = expedicao_pendente(conv_1, db, hoje=HOJE)
    check(pendente_5 == ExpedicaoPendente(D("whatsapp", ("patagonia",)), msg_5),
          f"3.5 a mencao nova e detectada, so ela (obtido {pendente_5!r})")
    check(await rotear_expedicao(conv_1, pendente_5, db) is True, "3.5 rotear_expedicao -> True")
    check({"Expedição 2027: Patagônia", "Origem: WhatsApp (expedição)"} <= tags_do_lead(lead_1),
          "3.5 etiquetas da mencao nova aplicadas")
    est = estado(conv_1)
    check(est["atendente_id"] == ALESSANDRA and est["queued_at"] is not None and est["is_bot_active"] is True,
          "3.5 a conversa volta para a vendedora, ainda com a Bia ligada")
    check([m["message_id"] for m in marcadores(lead_1)] == [msg_1, msg_5],
          "3.5 um marcador por mencao tratada")

    # 3.6 o funil ainda nao existe (inativo): nada e atribuido; com ele criado a proxima mensagem conclui
    with engine.begin() as con:
        con.execute(text("UPDATE funnels SET is_active = false WHERE id = :f"), {"f": FUNIL_EXP})
    captura.limpar()
    conv_6 = nova_conversa(NUMERO[6])
    receber(conv_6, "quero saber da snow trip")
    pendente_6 = expedicao_pendente(conv_6, db, hoje=HOJE)
    await crm.auto_link_conversation(conv_6, db, funnel_nome=FUNIL_EXPEDICOES)
    lead_6 = conv_6.lead_id
    check(lead_6 > 0 and funis_do_lead(lead_6) == {}
          and any("Expedições 2027" in m for m in erros()),
          "3.6 sem o funil ativo o lead nasce SEM funil, com ERROR citando o nome pedido")
    captura.limpar()
    check(await rotear_expedicao(conv_6, pendente_6, db) is False, "3.6 rotear_expedicao -> False")
    est = estado(conv_6)
    check(est["atendente_id"] is None and est["queued_at"] is None and responsavel_do_lead(lead_6) is None
          and marcadores(lead_6) == [] and tags_do_lead(lead_6) == {"WhatsApp"} and erros(),
          "3.6 nada atribuido: sem dono, sem fila, sem marcador, sem etiqueta de expedicao; ERROR logado")
    with engine.begin() as con:
        con.execute(text("UPDATE funnels SET is_active = true WHERE id = :f"), {"f": FUNIL_EXP})
    msg_6 = receber(conv_6, "oi")
    pendente_6b = expedicao_pendente(conv_6, db, hoje=HOJE)
    check(pendente_6b == ExpedicaoPendente(D("whatsapp", ("snow_trip",)), msg_6),
          f"3.6 com o funil de volta, 'oi' ainda acha a mencao antiga (obtido {pendente_6b!r})")
    check(await rotear_expedicao(conv_6, pendente_6b, db) is True
          and funis_do_lead(lead_6) == {FUNIL_EXP: "sem_contato"}
          and estado(conv_6)["atendente_id"] == ALESSANDRA,
          "3.6 a proxima mensagem conclui o roteamento")

    # 3.7 EXPEDICOES_RESPONSAVEL_ID ausente, invalido, usuario inativo ou inexistente
    conv_7 = nova_conversa(NUMERO[7])
    msg_7 = receber(conv_7, CARNAVAL_LP[1])
    pendente_7 = expedicao_pendente(conv_7, db, hoje=HOJE)
    await crm.auto_link_conversation(conv_7, db, funnel_nome=FUNIL_EXPEDICOES)
    lead_7 = conv_7.lead_id
    # (rotulo, valor da variavel, o que o ERROR tem de apontar: a variavel ou o usuario)
    config_7 = [("ausente", None, "EXPEDICOES_RESPONSAVEL_ID"),
                ("nao numerico", "abc", "EXPEDICOES_RESPONSAVEL_ID"),
                ("vazio", "", "EXPEDICOES_RESPONSAVEL_ID"),
                ("usuario inativo", str(EX_ATENDENTE), f"#{EX_ATENDENTE}"),
                ("usuario inexistente", "999", "#999")]
    for rotulo, valor, culpado in config_7:
        if valor is None:
            os.environ.pop("EXPEDICOES_RESPONSAVEL_ID", None)
        else:
            os.environ["EXPEDICOES_RESPONSAVEL_ID"] = valor
        captura.limpar()
        resultado = await rotear_expedicao(conv_7, pendente_7, db)
        est = estado(conv_7)
        check(resultado is False and est["atendente_id"] is None and est["queued_at"] is None
              and responsavel_do_lead(lead_7) is None and marcadores(lead_7) == [],
              f"3.7 {rotulo}: False, nada atribuido, sem marcador")
        check(len(erros()) == 1 and culpado in erros()[0],
              f"3.7 {rotulo}: exatamente UM ERROR, apontando {culpado!r} (obtido {erros()})")
    os.environ["EXPEDICOES_RESPONSAVEL_ID"] = str(ALESSANDRA)
    check(expedicao_pendente(conv_7, db, hoje=HOJE) == ExpedicaoPendente(
              D("lp_carnaval", ("carnaval",)), msg_7)
          and await rotear_expedicao(conv_7, pendente_7, db) is True,
          "3.7 configuracao corrigida: a mesma mencao conclui o roteamento")

    # 3.8 conversa com OUTRO atendente: nada muda e a mencao conta como tratada
    lead_8 = criar_lead("Cliente da Julia", NUMERO[8])
    entrar_no_funil(lead_8, FUNIL_PRINCIPAL, "em_contato")
    conv_8 = nova_conversa(NUMERO[8], lead_id=lead_8, atendente_id=JULIA, responsavel_id=JULIA,
                           responsavel_nome="Julia", queued_at=T0)
    msg_8 = receber(conv_8, "queria saber da snow trip")
    pendente_8 = expedicao_pendente(conv_8, db, hoje=HOJE)
    antes_8 = fotografia()
    check(await rotear_expedicao(conv_8, pendente_8, db) is False, "3.8 rotear_expedicao -> False")
    est = estado(conv_8)
    check(est["atendente_id"] == JULIA and est["responsavel_nome"] == "Julia" and est["queued_at"] == T0,
          f"3.8 a conversa continua com a Julia, intacta (obtido {est})")
    check(marcadores(lead_8) == [{"message_id": msg_8, "origem": "whatsapp", "expedicoes": ["snow_trip"],
                                  "resultado": "ignorada_outro_atendente"}],
          f"3.8 marcador 'ignorada_outro_atendente' (obtido {marcadores(lead_8)})")
    depois_8 = fotografia()
    check(funis_do_lead(lead_8) == {FUNIL_PRINCIPAL: "em_contato"} and tags_do_lead(lead_8) == set()
          and {t: n for t, n in depois_8.items() if t != "lead_history"}
          == {t: n for t, n in antes_8.items() if t != "lead_history"}
          and depois_8["lead_history"] == antes_8["lead_history"] + 1,
          "3.8 o funil e as etiquetas do lead nao mudam; so o marcador entra no historico")
    receber(conv_8, "obrigada")
    check(expedicao_pendente(conv_8, db, hoje=HOJE) is None,
          "3.8 proxima mensagem sem mencao: expedicao_pendente -> None")

    # 3.9 fila: mantem queued_at; ja atendida e fora da fila volta a esperar; ja e dela
    lead_9 = criar_lead("Cliente na fila", NUMERO[9])
    conv_9 = nova_conversa(NUMERO[9], lead_id=lead_9, queued_at=T0)
    receber(conv_9, CARNAVAL_LP[2])
    check(await rotear_expedicao(conv_9, expedicao_pendente(conv_9, db, hoje=HOJE), db) is True,
          "3.9 conversa ja na fila -> roteada")
    est = estado(conv_9)
    check(est["atendente_id"] == ALESSANDRA and est["queued_at"] == T0,
          f"3.9 a atribuicao NAO manda a conversa para o fim da fila: queued_at preservado (obtido {est['queued_at']})")
    lead_9b = criar_lead("Cliente ja atendido", NUMERO[10])
    conv_9b = nova_conversa(NUMERO[10], lead_id=lead_9b, primeira_resposta_humana_at=T1)
    receber(conv_9b, CARNAVAL_LP[2])
    check(await rotear_expedicao(conv_9b, expedicao_pendente(conv_9b, db, hoje=HOJE), db) is True,
          "3.9 conversa ja atendida e fora da fila -> roteada")
    est = estado(conv_9b)
    check(est["atendente_id"] == ALESSANDRA and est["queued_at"] is not None
          and est["primeira_resposta_humana_at"] is None,
          "3.9 entrada NOVA na fila: volta a esperar a 1a resposta dela")
    lead_9c = criar_lead("Cliente dela", NUMERO[11])
    conv_9c = nova_conversa(NUMERO[11], lead_id=lead_9c, atendente_id=ALESSANDRA, queued_at=T0,
                            primeira_resposta_humana_at=T1)
    receber(conv_9c, CARNAVAL_LP[2])
    check(await rotear_expedicao(conv_9c, expedicao_pendente(conv_9c, db, hoje=HOJE), db) is True,
          "3.9 conversa que JA e dela -> roteada (funil e etiquetas)")
    est = estado(conv_9c)
    check(est["queued_at"] == T0 and est["primeira_resposta_humana_at"] == T1
          and funis_do_lead(lead_9c) == {FUNIL_EXP: "sem_contato"},
          "3.9 o atendimento que ela ja fez nao e apagado")

    # 3.10 dois funis ativos com o mesmo nome normalizado: recusa, ERROR
    with engine.begin() as con:
        con.execute(text("INSERT INTO funnels (id, nome, etapas, is_active) VALUES (3, :n, :e, true)"),
                    {"n": "EXPEDIÇÕES_2027", "e": ETAPAS})
    lead_10 = criar_lead("Cliente do funil ambiguo", NUMERO[12])
    captura.limpar()
    check(crm.add_lead_to_funnel(lead_10, FUNIL_EXPEDICOES, db) is False
          and funis_do_lead(lead_10) == {} and len(erros()) == 1,
          f"3.10 add_lead_to_funnel com funil ambiguo -> False, lead fora de qualquer funil, UM ERROR (obtido {erros()})")
    conv_10 = nova_conversa(NUMERO[13])
    captura.limpar()
    check(await crm.auto_link_conversation(conv_10, db, funnel_nome=FUNIL_EXPEDICOES) is True
          and funis_do_lead(conv_10.lead_id) == {} and len(erros()) == 1,
          "3.10 criacao de lead com funil ambiguo: o lead nasce SEM funil, com ERROR")
    with engine.begin() as con:
        con.execute(text("DELETE FROM funnels WHERE id = 3"))

    # 3.11 conversa sem lead
    conv_11 = nova_conversa(NUMERO[14])
    receber(conv_11, "quero a snow trip")
    pendente_11 = expedicao_pendente(conv_11, db, hoje=HOJE)
    for rotulo, sem_lead in (("lead_id=0", conv_11), ("lead_id=None", Conversation(whatsapp=NUMERO[14], lead_id=None))):
        captura.limpar()
        check(await rotear_expedicao(sem_lead, pendente_11, db) is False and len(erros()) == 1
              and "sem lead" in erros()[0],
              f"3.11 conversa com {rotulo}: False + ERROR 'sem lead vinculado'")
    check(estado(conv_11)["atendente_id"] is None, "3.11 nada atribuido")

    # 3.12 historico: so a mensagem RECEBIDA conta, ate LIMITE_HISTORICO, e sem mencao nem toca o CRM
    conv_12 = nova_conversa(NUMERO[15])
    receber(conv_12, "Temos a Expedição de Páscoa em março!", direcao="outbound")
    receber(conv_12, "oi")
    check(expedicao_pendente(conv_12, db, hoje=HOJE) is None,
          "3.12 a Bia/atendente citando a expedicao (mensagem enviada) NAO conta como mencao do cliente")
    conv_12b = nova_conversa(NUMERO[16])
    receber(conv_12b, "quero a snow trip")
    for _ in range(LIMITE_HISTORICO - 1):
        receber(conv_12b, "ok")
    check(expedicao_pendente(conv_12b, db, hoje=HOJE) is not None,
          f"3.12 a mencao e a {LIMITE_HISTORICO}a mensagem recebida mais recente: ainda detectada")
    receber(conv_12b, "ok")
    check(expedicao_pendente(conv_12b, db, hoje=HOJE) is None,
          f"3.12 a mencao ficou na {LIMITE_HISTORICO + 1}a: fora da janela, nao detectada")
    lead_12 = criar_lead("Cliente sem mencao", NUMERO[17])
    conv_12c = nova_conversa(NUMERO[17], lead_id=lead_12)
    receber(conv_12c, "oi, tudo bem?")
    sqls = []

    def capturar_sql(conn, cursor, statement, parameters, context, executemany):
        sqls.append(statement)

    event.listen(engine, "before_cursor_execute", capturar_sql)
    try:
        sem_mencao = expedicao_pendente(conv_12c, db, hoje=HOJE)
    finally:
        event.remove(engine, "before_cursor_execute", capturar_sql)
    check(sem_mencao is None and sqls and not any(
              t in s for s in sqls for t in ("lead_history", "leads", "funnel")),
          f"3.12 sem mencao: None e nenhuma consulta as tabelas do CRM ({len(sqls)} consulta(s))")

    # 3.13 sem `hoje`, a data e a de Brasilia (UTC-3): 02:30Z de 20/11 ainda e 19/11 em Brasilia
    class RelogioCongelado(datetime):
        agora = None

        @classmethod
        def now(cls, tz=None):
            return cls.agora

    conv_13 = nova_conversa(NUMERO[18])
    receber(conv_13, CARNAVAL_LP[0])
    original = expedicoes.datetime
    expedicoes.datetime = RelogioCongelado
    try:
        RelogioCongelado.agora = datetime(2027, 11, 20, 2, 30, tzinfo=timezone.utc)
        ultimo_dia = expedicao_pendente(conv_13, db)
        RelogioCongelado.agora = datetime(2027, 11, 20, 3, 0, tzinfo=timezone.utc)
        dia_seguinte = expedicao_pendente(conv_13, db)
    finally:
        expedicoes.datetime = original
    check(ultimo_dia is not None and dia_seguinte is None,
          "3.13 a vigencia vai ate 19/11 EM BRASILIA: 02:30Z de 20/11 detecta; 03:00Z (00:00 em Brasilia) nao")

    # 3.14 erro de banco: nunca levanta e nao deixa atribuicao pela metade
    lead_14 = criar_lead("Cliente com o historico fora do ar", NUMERO[19])
    conv_14 = nova_conversa(NUMERO[19], lead_id=lead_14)
    receber(conv_14, CARNAVAL_LP[0])
    pendente_14 = expedicao_pendente(conv_14, db, hoje=HOJE)
    db.rollback()   # o DDL abaixo espera o ACCESS EXCLUSIVE: a sessao nao pode segurar a tabela
    with engine.begin() as con:
        con.execute(text("ALTER TABLE lead_history RENAME TO lead_history_fora"))
    try:
        captura.limpar()
        db.rollback()
        sem_historico = expedicao_pendente(conv_14, db, hoje=HOJE)
        check(sem_historico is None and len(erros()) == 1,
              "3.14 expedicao_pendente com o historico fora do ar: None + UM ERROR, sem levantar")
        check(db.execute(text("SELECT 1")).scalar() == 1,
              "3.14 e a sessao segue utilizavel: a transacao abortada foi limpa")
        captura.limpar()
        roteou = await rotear_expedicao(conv_14, pendente_14, db)
    finally:
        db.rollback()
        with engine.begin() as con:
            con.execute(text("ALTER TABLE lead_history_fora RENAME TO lead_history"))
    est = estado(conv_14)
    check(roteou is False and len(erros()) >= 1 and est["atendente_id"] is None and est["queued_at"] is None
          and responsavel_do_lead(lead_14) is None and marcadores(lead_14) == [],
          "3.14 rotear_expedicao com o historico fora do ar: False + ERROR; sem dono, sem fila, sem marcador")
    check(await rotear_expedicao(conv_14, pendente_14, db) is True
          and estado(conv_14)["atendente_id"] == ALESSANDRA,
          "3.14 o banco volta: a mesma mencao conclui o roteamento")

    # 3.14b erro inesperado no passo final (que o crm.py nao trata): nao levanta, limpa a transacao e nao atribui
    lead_14b = criar_lead("Cliente com falha inesperada", NUMERO[22])
    conv_14b = nova_conversa(NUMERO[22], lead_id=lead_14b)
    receber(conv_14b, CARNAVAL_LP[0])
    pendente_14b = expedicao_pendente(conv_14b, db, hoje=HOJE)

    async def sync_que_explode(lead_id, responsavel_id, sessao):
        sessao.execute(text("SELECT * FROM tabela_que_nao_existe"))   # aborta a transacao do PostgreSQL

    sync_original = crm.sync_responsavel_to_crm
    crm.sync_responsavel_to_crm = sync_que_explode
    try:
        captura.limpar()
        roteou_b = await rotear_expedicao(conv_14b, pendente_14b, db)
        sessao_ok = db.execute(text("SELECT 1")).scalar() == 1
    finally:
        crm.sync_responsavel_to_crm = sync_original
    est = estado(conv_14b)
    check(roteou_b is False and sessao_ok and len(erros()) == 1 and est["atendente_id"] is None
          and est["queued_at"] is None and marcadores(lead_14b) == [],
          "3.14b erro inesperado no passo final: False + UM ERROR, sessao utilizavel, nada atribuido, sem marcador")
    check(await rotear_expedicao(conv_14b, pendente_14b, db) is True
          and estado(conv_14b)["atendente_id"] == ALESSANDRA,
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
    check(funis_do_lead(conv_15.lead_id) == {FUNIL_EXP: "sem_contato"},
          "3.15 com DEFAULT_FUNNEL_ID definido, o funil pedido (funnel_nome) vale mais")
    check(funis_do_lead(conv_15b.lead_id) == {FUNIL_PRINCIPAL: "sem_contato"},
          "3.15 sem funnel_nome nada muda: o lead novo nasce no funil padrao")

    # Do inicio ao fim: nenhuma linha de historico sem `dados`; nenhum log com telefone nem texto do cliente.
    check(consulta("SELECT count(*) AS n FROM lead_history WHERE dados IS NULL")[0].n == 0,
          "lead_history.dados preenchido em TODA linha escrita pelo roteamento")
    logs_exp = [r.getMessage() for r in captura.registros if r.name == "app.services.expedicoes"]
    segredos = list(NUMERO.values()) + ["snow trip", "patagônia", "carnaval", "oi, tudo bem"]
    check(all(s.lower() not in m.lower() for m in logs_exp for s in segredos),
          "os logs do roteamento nao carregam telefone nem texto do cliente")


try:
    montar()
    for lg in LOGGERS:
        lg.addHandler(captura)
        lg.propagate = False   # o registro fica so no handler de captura: nada vai ao root nem ao stderr
    asyncio.run(cenarios())
finally:
    for lg in LOGGERS:
        lg.removeHandler(captura)
        lg.propagate = True
    # A ORDEM importa: a sessao segura uma transacao aberta e o DROP SCHEMA
    # CASCADE fica na fila atras dela. Fechar primeiro, derrubar depois.
    db.close()
    engine.dispose()
    with bruto.cursor() as cur:
        cur.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
    bruto.close()

print(f"\n{'FALHOU' if falhas else 'OK'} - {len(falhas)} falha(s)")
sys.exit(1 if falhas else 0)
