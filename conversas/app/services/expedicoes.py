# -*- coding: utf-8 -*-
"""
EXP27-01 — expedicao 2027 no texto do cliente: deteccao e roteamento deterministicos.

Quem decide que uma conversa e de expedicao 2027 (de qual expedicao e por qual
porta — landing page ou WhatsApp) e uma REGRA DE TEXTO, nunca a Bia (LLM): a
mesma mensagem produz sempre a mesma deteccao. O mesmo vale para quem atende: o
codigo poe o lead no funil das expedicoes e a conversa com a vendedora.

O modulo tem duas partes. A DETECCAO (as tabelas do topo e `detectar_expedicao`) e
PURA: so biblioteca padrao, sem banco nem rede, e `hoje` entra por parametro. O
ROTEAMENTO (a secao `Roteamento`, no fim do arquivo) le o historico da conversa,
escreve no CRM compartilhado e atribui a conversa; e o que o webhook chama.

A REGRA
-------
  * Normalizacao: sem acento, minusculas, todo caractere fora de [a-z0-9] vira
    espaco, espacos colapsados. Uma frase casa por PALAVRA INTEIRA
    ("atacama selvagem" nao casa "atacama selvagemente").
  * Cada expedicao tem apelidos; as frases genericas ("expedicoes 2027",
    "pre cadastro vip") detectam sem expedicao especifica. Palavras do produto
    regular — "uyuni", "expedicao", "pascoa", "pacote" — sozinhas NAO detectam.
  * A origem e decidida por texto, com precedencia lp_calendario > lp_carnaval >
    whatsapp; com varios textos vence a de maior precedencia.
  * So detecta ate `VIGENCIA_ATE` (inclusive).

O ROTEAMENTO
------------
Cada mencao e tratada UMA vez. O marcador (`lead_history`, evento `EVENTO_MARCADOR`)
guarda o id da ultima mensagem recebida ja tratada; `expedicao_pendente` ignora o que
vem antes dele. Assim a conversa que a vendedora devolve a Bia nao volta sozinha para
ela (a mencao antiga ja foi tratada), uma mencao NOVA volta, e uma falha deixa o
marcador sem gravar, entao a proxima mensagem refaz tudo. O marcador e o ULTIMO passo
de `rotear_expedicao`, na mesma transacao que atribui a conversa.

Nada aqui manda mensagem ao cliente.
"""
import json
import logging
import os
import re
import unicodedata
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Iterable

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.auth import User
from app.models.conversation import Conversation, Message
from app.services import atendimento, crm

logger = logging.getLogger(__name__)

FUNIL_EXPEDICOES = "Expedições 2027"

# Ultimo dia (inclusive) em que a deteccao vale.
VIGENCIA_ATE = date(2027, 11, 19)

COR_TAG_ORIGEM = "#0EA5E9"
COR_TAG_EXPEDICAO = "#F97316"

# Ordem = precedencia: com mais de um texto, vence a origem mais a esquerda.
TAG_ORIGEM = {
    "lp_calendario": "Origem: LP Calendário 2027",
    "lp_carnaval": "Origem: LP Céus do Carnaval",
    "whatsapp": "Origem: WhatsApp (expedição)",
}

TAG_EXPEDICAO = {
    "carnaval": "Expedição 2027: Céus do Carnaval",
    "pascoa": "Expedição 2027: Páscoa",
    "uyuni_abril": "Expedição 2027: Atacama & Uyuni",
    "essencial": "Expedição 2027: Atacama Essencial",
    "selvagem": "Expedição 2027: Selvagem e Camping",
    "snow_trip": "Expedição 2027: Snow Trip",
    "wellness": "Expedição 2027: Retiro Wellness",
    "private_luxury": "Expedição 2027: Private Luxury",
    "noites_andinas": "Expedição 2027: Noites Andinas",
    "patagonia": "Expedição 2027: Patagônia",
}

# Apelidos ja normalizados (ver `normalizar_texto`). Ordem = calendario: e a ordem
# de `DeteccaoExpedicao.expedicoes`. O "&" vira espaco, por isso "cordilheira
# vinhos" ao lado de "cordilheira e vinhos".
APELIDOS_EXPEDICAO = {
    "carnaval": ("ceus do carnaval", "eclipse"),
    "pascoa": ("expedicao de pascoa",),
    "uyuni_abril": ("entre dois mundos",),
    "essencial": ("atacama essencial",),
    "selvagem": ("atacama selvagem", "selvagem e camping"),
    "snow_trip": ("snow trip", "cordilheira e vinhos", "cordilheira vinhos"),
    "wellness": ("retiro wellness", "deserto interior"),
    "private_luxury": ("private luxury",),
    "noites_andinas": ("noites andinas",),
    "patagonia": ("patagonia", "circuito w", "torres del paine"),
}

# Detectam sem expedicao especifica.
FRASES_GENERICAS = (
    "expedicao 2027", "expedicoes 2027", "expedicao de 2027", "expedicoes de 2027",
    "pre cadastro vip",
)

# Frases que so a landing page gera (o botao preenche a mensagem do WhatsApp).
FRASES_LP_CALENDARIO = ("pre cadastro vip", "expedicoes 2027")  # as DUAS, no mesmo texto
FRASES_LP_CARNAVAL = (  # qualquer uma
    "expedicao atacama ceus do carnaval", "expedicao ceus do carnaval 2027",
)


@dataclass(frozen=True)
class DeteccaoExpedicao:
    """O que o texto do cliente diz: a origem e as expedicoes citadas (calendario, sem
    repeticao; vazia quando so ha frase generica)."""
    origem: str
    expedicoes: tuple[str, ...]


def normalizar_texto(texto: str | None) -> str:
    """Sem acento, minusculas, tudo fora de [a-z0-9] vira espaco, espacos colapsados."""
    if not texto:
        return ""
    decomposto = unicodedata.normalize("NFD", texto)
    sem_marcas = "".join(c for c in decomposto if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", " ", sem_marcas.lower()).strip()


def _contem(texto_normalizado: str, frase: str) -> bool:
    """Casamento por palavra inteira (os dois lados ja normalizados)."""
    return f" {frase} " in f" {texto_normalizado} "


def _detectar_no_texto(texto: str | None) -> tuple[frozenset[str], str] | None:
    """(expedicoes citadas, origem) de UM texto; None se ele nao cita expedicao 2027."""
    norm = normalizar_texto(texto)
    codigos = frozenset(
        codigo for codigo, apelidos in APELIDOS_EXPEDICAO.items()
        if any(_contem(norm, apelido) for apelido in apelidos)
    )
    if not codigos and not any(_contem(norm, frase) for frase in FRASES_GENERICAS):
        return None
    if all(_contem(norm, frase) for frase in FRASES_LP_CALENDARIO):
        return codigos, "lp_calendario"
    if any(_contem(norm, frase) for frase in FRASES_LP_CARNAVAL):
        return codigos, "lp_carnaval"
    return codigos, "whatsapp"


def detectar_expedicao(textos: Iterable[str | None], hoje: date) -> DeteccaoExpedicao | None:
    """Une a deteccao de cada texto; a origem de maior precedencia vence. None se nenhum
    texto cita expedicao 2027 ou se `hoje` passou de `VIGENCIA_ATE`.

    `hoje` e a data de Brasilia (UTC-3) e tem de ser um `date`: um `datetime` levanta
    TypeError ao ser comparado com `VIGENCIA_ATE`.
    """
    if hoje > VIGENCIA_ATE:
        return None
    achados = [achado for achado in map(_detectar_no_texto, textos) if achado is not None]
    if not achados:
        return None
    codigos = frozenset().union(*(cods for cods, _ in achados))
    origens = {origem for _, origem in achados}
    return DeteccaoExpedicao(
        origem=next(origem for origem in TAG_ORIGEM if origem in origens),
        expedicoes=tuple(codigo for codigo in APELIDOS_EXPEDICAO if codigo in codigos),
    )


def tags_da_deteccao(deteccao: DeteccaoExpedicao) -> list[tuple[str, str]]:
    """(nome, cor) das etiquetas do lead: a de origem primeiro, depois uma por expedicao."""
    return [(TAG_ORIGEM[deteccao.origem], COR_TAG_ORIGEM)] + [
        (TAG_EXPEDICAO[codigo], COR_TAG_EXPEDICAO) for codigo in deteccao.expedicoes
    ]


# ══════════════════════════════════════════════════════════════════════════
# Roteamento — daqui em diante o modulo usa o banco (ver "O ROTEAMENTO" no topo)
# ══════════════════════════════════════════════════════════════════════════

# Quantas mensagens RECEBIDAS (as mais novas) a deteccao le em cada conversa.
LIMITE_HISTORICO = 30

# `lead_history.evento` do marcador: a ultima mensagem recebida cuja mencao ja foi tratada.
EVENTO_MARCADOR = "expedicao_roteada"

# Brasilia nao tem horario de verao desde 2019: UTC-3 fixo.
FUSO_BRASILIA = timezone(timedelta(hours=-3))


@dataclass(frozen=True)
class ExpedicaoPendente:
    """Mencao ainda nao tratada: o que ela diz e a ultima mensagem recebida ainda nao
    tratada (`rotear_expedicao` grava esse id no marcador)."""
    deteccao: DeteccaoExpedicao
    ate_mensagem_id: int


def _hoje_em_brasilia() -> date:
    return datetime.now(timezone.utc).astimezone(FUSO_BRASILIA).date()


def _message_id_do_marcador(dados) -> int | None:
    """`message_id` gravado no marcador. `dados` e coluna JSON: o PostgreSQL devolve dict,
    o SQLite devolve str."""
    if isinstance(dados, str):
        try:
            dados = json.loads(dados)
        except ValueError:
            return None
    message_id = dados.get("message_id") if isinstance(dados, dict) else None
    return message_id if isinstance(message_id, int) else None


def _ultima_mensagem_tratada(db: Session, lead_id: int) -> int | None:
    """Id da ultima mensagem recebida que o marcador mais recente do lead ja deu por tratada."""
    marcador = db.execute(
        text(
            "SELECT dados FROM lead_history WHERE lead_id = :lid AND evento = :evento "
            "ORDER BY id DESC LIMIT 1"
        ),
        {"lid": lead_id, "evento": EVENTO_MARCADOR},
    ).fetchone()
    return _message_id_do_marcador(marcador.dados) if marcador else None


def expedicao_pendente(
    conversation: Conversation, db: Session, hoje: date | None = None
) -> ExpedicaoPendente | None:
    """
    Mencao de expedicao 2027 ainda nao tratada nesta conversa, ou None.

    Le as ultimas `LIMITE_HISTORICO` mensagens RECEBIDAS (so o que o cliente escreveu: a
    resposta da Bia ou do atendente citando a expedicao nao conta). Sem mencao, para aqui
    sem tocar nas tabelas do CRM. Com mencao e lead vinculado, descarta o que o marcador
    do lead ja deu por tratado e detecta de novo no que sobrou.

    `hoje` padrao = a data de Brasilia (UTC-3).

    Nunca levanta: erro de banco vira rollback, ERROR e None (a proxima mensagem refaz).
    """
    try:
        recebidas = (
            db.query(Message.id, Message.content)
            .filter(Message.conversation_id == conversation.id, Message.direction == "inbound")
            .order_by(Message.id.desc())
            .limit(LIMITE_HISTORICO)
            .all()
        )
        if hoje is None:
            hoje = _hoje_em_brasilia()
        deteccao = detectar_expedicao([m.content for m in recebidas], hoje)
        if deteccao is None:
            return None

        lead_id = conversation.lead_id
        if lead_id and lead_id > 0:
            tratada_ate = _ultima_mensagem_tratada(db, lead_id)
            if tratada_ate is not None:
                recebidas = [m for m in recebidas if m.id > tratada_ate]
                deteccao = detectar_expedicao([m.content for m in recebidas], hoje)
                if deteccao is None:
                    return None
        return ExpedicaoPendente(deteccao, max(m.id for m in recebidas))
    except Exception as e:
        db.rollback()
        # So o tipo da excecao: a mensagem do driver carrega o SQL e seus parametros.
        logger.error(
            "Deteccao de expedicao 2027 falhou ao ler o historico (%s); a conversa segue "
            "sem roteamento e a proxima mensagem refaz.", type(e).__name__,
        )
        return None


def _responsavel_configurado() -> int | None:
    """Id do usuario que atende as expedicoes (env), ou None — ja logado — se ausente ou invalido."""
    bruto = os.getenv("EXPEDICOES_RESPONSAVEL_ID", "").strip()
    try:
        responsavel_id = int(bruto)
    except ValueError:
        responsavel_id = 0
    if responsavel_id <= 0:
        logger.error(
            "Roteamento de expedicao 2027 NAO executado: EXPEDICOES_RESPONSAVEL_ID ausente "
            "ou invalido (%.30r). Defina o id do usuario no CRM que atende as expedicoes.",
            bruto,
        )
        return None
    return responsavel_id


def _gravar_marcador(
    db: Session, lead_id: int, pendente: ExpedicaoPendente, resultado: str, descricao: str
) -> None:
    """Registra no historico do lead que a mencao foi tratada. NAO commita: quem chama fecha a transacao."""
    db.execute(
        text(
            "INSERT INTO lead_history (lead_id, evento, descricao, dados, created_at) "
            "VALUES (:lid, :evento, :descricao, :dados, CURRENT_TIMESTAMP)"
        ),
        {
            "lid": lead_id,
            "evento": EVENTO_MARCADOR,
            "descricao": descricao,
            "dados": json.dumps({
                "message_id": pendente.ate_mensagem_id,
                "origem": pendente.deteccao.origem,
                "expedicoes": list(pendente.deteccao.expedicoes),
                "resultado": resultado,
            }),
        },
    )


async def _rotear(conversation: Conversation, pendente: ExpedicaoPendente, db: Session) -> bool:
    responsavel_id = _responsavel_configurado()
    if responsavel_id is None:
        return False

    lead_id = conversation.lead_id
    if not lead_id or lead_id <= 0:
        logger.error(
            "Roteamento de expedicao 2027 NAO executado: a conversa %s esta sem lead "
            "vinculado; refeito na proxima mensagem.", conversation.id,
        )
        return False

    if conversation.atendente_id is not None and conversation.atendente_id != responsavel_id:
        # Outra pessoa ja atende: nada muda, e a mencao conta como tratada (senao voltaria a cada mensagem).
        logger.info(
            "Expedicao 2027 na conversa %s, que ja esta com o usuario #%s: nada muda e "
            "a mencao conta como tratada.", conversation.id, conversation.atendente_id,
        )
        _gravar_marcador(
            db, lead_id, pendente, "ignorada_outro_atendente",
            "Expedição 2027 citada com a conversa já atendida por outra pessoa; nada foi alterado",
        )
        db.commit()
        return False

    # So id e nome: a linha de `users` tambem tem hash de senha e api_key.
    responsavel = (
        db.query(User.id, User.nome)
        .filter(User.id == responsavel_id, User.is_active.is_(True))
        .first()
    )
    if responsavel is None:
        logger.error(
            "Roteamento de expedicao 2027 NAO executado: o usuario #%s, responsavel pelas "
            "expedicoes, nao existe ou esta inativo.", responsavel_id,
        )
        return False

    # Funil e etiquetas primeiro: cada um commita sozinho e e idempotente, entao uma
    # falha aqui nao deixa nada atribuido e a proxima mensagem refaz.
    if not crm.add_lead_to_funnel(lead_id, FUNIL_EXPEDICOES, db):
        logger.error("Roteamento de expedicao 2027 parou: o lead %s nao entrou no funil.", lead_id)
        return False
    for posicao, (nome, cor) in enumerate(tags_da_deteccao(pendente.deteccao), start=1):
        if not crm.add_tag_to_lead(lead_id, nome, cor, db):
            # Sem o nome da etiqueta: ela repete o que o cliente escreveu.
            logger.error(
                "Roteamento de expedicao 2027 parou: a etiqueta %s do lead %s nao foi aplicada.",
                posicao, lead_id,
            )
            return False

    # O fim: dono no CRM, conversa na fila com a Bia LIGADA, marcador. Uma transacao so.
    if not await crm.sync_responsavel_to_crm(lead_id, responsavel_id, db):
        logger.error("Roteamento de expedicao 2027 parou: o lead %s ficou sem dono no CRM.", lead_id)
        db.rollback()
        return False
    conversation.responsavel_id = responsavel.id
    conversation.responsavel_nome = responsavel.nome
    atendimento.aplicar_estado_humano(
        conversation, responsavel.id,
        keep_queue_position=True,
        # Entrada nova na fila: espera a 1a resposta dela. Quem ja esta na fila mantem o lugar.
        resetar_atendimento=conversation.queued_at is None,
        desligar_bia=False,
    )
    _gravar_marcador(
        db, lead_id, pendente, "roteada", f"Expedição 2027 roteada para {responsavel.nome}",
    )
    db.commit()
    logger.info(
        "Expedicao 2027: conversa %s roteada para o usuario #%s (lead %s).",
        conversation.id, responsavel.id, lead_id,
    )
    return True


async def rotear_expedicao(
    conversation: Conversation, pendente: ExpedicaoPendente, db: Session
) -> bool:
    """
    Poe o lead no funil das expedicoes, aplica as etiquetas e entrega a conversa a vendedora
    (`EXPEDICOES_RESPONSAVEL_ID`) na fila, com a Bia LIGADA. True so se roteou.

    Nunca levanta e nunca manda mensagem ao cliente. Qualquer falha antes do ultimo passo
    deixa a conversa SEM atribuicao e sem marcador: ERROR no log e a proxima mensagem refaz.
    Conversa que ja esta com OUTRA pessoa: nada muda, a mencao e dada como tratada, False.
    """
    conversa_id = None
    try:
        conversa_id = conversation.id
        return await _rotear(conversation, pendente, db)
    except Exception as e:
        db.rollback()
        logger.error(
            "Roteamento de expedicao 2027 da conversa %s falhou (%s); nada foi atribuido e "
            "a proxima mensagem refaz.", conversa_id, type(e).__name__,
        )
        return False
