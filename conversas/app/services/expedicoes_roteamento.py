# -*- coding: utf-8 -*-
"""
EXP27-01 — roteamento da expedicao 2027: funil do lead novo, etiquetas, dono e fila.

A DETECCAO (qual expedicao o cliente citou e por qual porta) e uma regra de texto
pura e mora em `app.services.expedicoes`: quem decide e o codigo, nunca a Bia (LLM).
Este modulo age sobre ela — le o historico da conversa, escreve no CRM compartilhado
e atribui a conversa a vendedora das expedicoes — e e o que o webhook chama.

Nada aqui manda mensagem ao cliente, e nenhuma funcao publica levanta excecao: o
webhook ja gravou a mensagem recebida e o que vem depois dela tem de continuar.

O ROTEAMENTO
------------
Cada mencao e tratada UMA vez. O marcador (`lead_history`, evento `EVENTO_MARCADOR`)
guarda o id da ultima mensagem recebida ja tratada; `expedicao_pendente` ignora o que
vem antes dele. Assim a conversa que a vendedora devolve a Bia nao volta sozinha para
ela (a mencao antiga ja foi tratada), uma mencao NOVA volta, e uma falha deixa o
marcador sem gravar, entao a proxima mensagem refaz tudo. O marcador e o ULTIMO passo
de `rotear_expedicao`, na mesma transacao que atribui a conversa. Duas mensagens em
voo podem passar por `expedicao_pendente` com a MESMA mencao: quem pega a trava da
conversa depois le o marcador de novo e, se a mencao ja foi tratada, nao escreve nada.

CONVERSA QUE JA TEM OUTRA PESSOA
--------------------------------
Se um atendente que nao e a vendedora das expedicoes ja atende a conversa, nada
muda: nem a conversa, nem o funil do lead novo (`funil_do_lead_novo`), nem as
etiquetas. A regra vale ANTES de escolher o funil e e conferida de novo com a linha da
conversa TRAVADA (`_travar_conversa`), porque um claim ou assign humano pode commitar
entre o primeiro olhar e a escrita.
"""
import json
import logging
import os
import traceback
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from app.auth import User
from app.database import IS_SQLITE
from app.models.conversation import Conversation, Message
from app.services import atendimento, crm
from app.services.expedicoes import (
    FUNIL_EXPEDICOES,
    DeteccaoExpedicao,
    detectar_expedicao,
    tags_da_deteccao,
)

logger = logging.getLogger(__name__)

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


def _message_id_do_marcador(dados: dict | str | None) -> int | None:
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


# Raiz do pacote `app` (conversas/app na arvore, /app/app na imagem): um frame sob ela e codigo nosso.
_RAIZ_APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__))).replace("\\", "/") + "/"


def _diagnostico(e: Exception) -> str:
    """
    O que localiza uma falha inesperada sem vazar dado: a classe, o arquivo:linha e a funcao do frame
    mais interno do NOSSO codigo e, se o banco falhou, a classe do driver e o pgcode (SQLSTATE).

    O frame mais interno de um erro de banco e o do SQLAlchemy, que nao diz qual consulta falhou: vale o
    mais interno sob `_RAIZ_APP` (caminho com / ou \\) e so sem nenhum frame nosso vale o mais interno de todos.

    NUNCA `str(e)` nem a linha de codigo: a mensagem do driver carrega o SQL e seus parametros, e o
    texto de uma excecao pode trazer o que o cliente escreveu.
    """
    onde = ""
    quadros = traceback.extract_tb(e.__traceback__)
    if quadros:
        frame = next(
            (q for q in reversed(quadros) if q.filename.replace("\\", "/").startswith(_RAIZ_APP)), quadros[-1]
        )
        onde = f" em {os.path.basename(frame.filename)}:{frame.lineno} {frame.name}"
    driver = ""
    if isinstance(e, DBAPIError):
        driver = f"; driver {type(e.orig).__name__}, pgcode {getattr(e.orig, 'pgcode', None)}"
    return f"{type(e).__name__}{onde}{driver}"


def _desfazer_transacao(db: Session) -> None:
    """`db.rollback()` que nunca levanta: os catch-all abaixo prometem nao quebrar o webhook, e um
    rollback que falha (conexao caida) nao pode desfazer a promessa. So a classe da excecao vai ao log."""
    try:
        db.rollback()
    except Exception as e:
        logger.error("Roteamento de expedicao 2027: o rollback da sessao falhou (%s).", type(e).__name__)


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
        # Sem o texto da excecao: a mensagem do driver carrega o SQL e seus parametros.
        logger.error(
            "Deteccao de expedicao 2027 falhou ao ler o historico (%s); a conversa segue "
            "sem roteamento e a proxima mensagem refaz.", _diagnostico(e),
        )
        _desfazer_transacao(db)
        return None


def _id_do_responsavel() -> int | None:
    """Id (> 0) em EXPEDICOES_RESPONSAVEL_ID, ou None se ausente ou invalido. Nao loga."""
    try:
        responsavel_id = int(os.getenv("EXPEDICOES_RESPONSAVEL_ID", "").strip())
    except ValueError:
        return None
    return responsavel_id if responsavel_id > 0 else None


def _responsavel_configurado() -> int | None:
    """O mesmo de `_id_do_responsavel`, com ERROR no log quando falta: sem ele nada e roteado."""
    responsavel_id = _id_do_responsavel()
    if responsavel_id is None:
        logger.error(
            "Roteamento de expedicao 2027 NAO executado: EXPEDICOES_RESPONSAVEL_ID ausente "
            "ou invalido (%.30r). Defina o id do usuario no CRM que atende as expedicoes.",
            os.getenv("EXPEDICOES_RESPONSAVEL_ID", "").strip(),
        )
    return responsavel_id


def _atendida_por_outro(conversation: Conversation, responsavel_id: int | None) -> bool:
    """A conversa tem atendente e ele nao e a vendedora das expedicoes."""
    return conversation.atendente_id is not None and conversation.atendente_id != responsavel_id


def funil_do_lead_novo(
    conversation: Conversation, pendente: ExpedicaoPendente | None
) -> str | None:
    """
    Funil em que o webhook cria o lead NOVO desta conversa: `FUNIL_EXPEDICOES`, ou None
    (o funil padrao de sempre).

    None sem mencao pendente e, com ela, quando a conversa ja esta com OUTRA pessoa — nada
    muda ali, nem o funil do lead novo (a regra de `rotear_expedicao` vale antes da escolha
    do funil). Conversa livre ou ja com a vendedora das expedicoes: o funil das expedicoes,
    mesmo com EXPEDICOES_RESPONSAVEL_ID ausente (o roteamento recusa com ERROR, e o lead ja
    nasceu no funil certo).

    So le atributos da conversa (que `expedicao_pendente` ja carregou): sem consulta propria,
    sem log, nao levanta.
    """
    if pendente is None or _atendida_por_outro(conversation, _id_do_responsavel()):
        return None
    return FUNIL_EXPEDICOES


def _travar_conversa(db: Session, conversation: Conversation) -> None:
    """
    Le a conversa de novo, com a linha TRAVADA ate o fim da transacao (a que `_rotear` fecha).

    Mesmo padrao de `_lock_conversation` em routers/conversations.py (AUDIT-2026-08-WA,
    F-087/F-318): claim, assign, release e handoff tomam essa trava antes de decidir. Sem
    ela o roteamento leria `atendente_id`, passaria por varios commits (funil, etiquetas)
    e escreveria por cima de quem assumiu a conversa nesse intervalo. No PostgreSQL o
    `FOR UPDATE` serializa a outra transacao ate a nossa commitar; no SQLite o banco
    inteiro ja e serializado por lock de arquivo, entao so a releitura.

    Ordem das travas: conversa e depois lead (`sync_responsavel_to_crm`), a mesma do PUT.
    """
    if IS_SQLITE:
        db.refresh(conversation)
    else:
        db.refresh(conversation, with_for_update=True)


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


def _dar_por_tratada_sem_mudar(
    conversation: Conversation, lead_id: int, pendente: ExpedicaoPendente, db: Session
) -> bool:
    """Outra pessoa atende a conversa: nada muda e a mencao conta como tratada (senao
    voltaria a cada mensagem). Commita o marcador, o que solta a trava se ela estiver
    tomada. Sempre False: nao roteou."""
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


async def _rotear(
    conversation: Conversation, conversa_id: int, pendente: ExpedicaoPendente, db: Session
) -> bool:
    """`conversa_id` e o de `conversation.id` lido ANTES de qualquer commit: depois dele o objeto
    expira e ler o id de novo vira uma consulta (que pode falhar ja com tudo commitado)."""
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

    if _atendida_por_outro(conversation, responsavel_id):
        return _dar_por_tratada_sem_mudar(conversation, lead_id, pendente, db)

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
    for nome, cor in tags_da_deteccao(pendente.deteccao):
        if not crm.add_tag_to_lead(lead_id, nome, cor, db):
            logger.error(
                "Roteamento de expedicao 2027 parou: a etiqueta %r do lead %s nao foi aplicada.",
                nome, lead_id,
            )
            return False

    # O fim, numa transacao so: dono no CRM, conversa na fila sem desligar a Bia, marcador.
    # Com a conversa travada: quem assumiu nos commits acima e visto aqui, e quem tentar
    # assumir daqui em diante espera a nossa transacao acabar.
    # Invariante: nenhum await que suspenda entre a trava e o commit (sync_responsavel_to_crm hoje nao suspende).
    _travar_conversa(db, conversation)
    tratada_ate = _ultima_mensagem_tratada(db, lead_id)
    if tratada_ate is not None and tratada_ate >= pendente.ate_mensagem_id:
        # Duas mensagens em voo passaram por `expedicao_pendente` com a mesma mencao e o outro
        # roteamento, que pegou a trava antes, ja commitou o marcador: nada a escrever aqui.
        logger.info(
            "Expedicao 2027 na conversa %s: a mencao ate a mensagem %s ja foi tratada por outro "
            "roteamento; nada muda.", conversa_id, pendente.ate_mensagem_id,
        )
        db.rollback()   # nao escreveu nada: so solta a trava
        return False
    if _atendida_por_outro(conversation, responsavel_id):
        return _dar_por_tratada_sem_mudar(conversation, lead_id, pendente, db)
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
        conversa_id, responsavel.id, lead_id,
    )
    return True


async def rotear_expedicao(
    conversation: Conversation, pendente: ExpedicaoPendente, db: Session
) -> bool:
    """
    Poe o lead no funil das expedicoes, aplica as etiquetas e entrega a conversa a vendedora
    (`EXPEDICOES_RESPONSAVEL_ID`) na fila, sem desligar a Bia. True so se roteou.

    Nunca levanta e nunca manda mensagem ao cliente. Qualquer falha antes do ultimo passo
    deixa a conversa SEM atribuicao e sem marcador: ERROR no log e a proxima mensagem refaz.
    Conversa que ja esta com OUTRA pessoa — vista no inicio ou com a linha travada, no fim —:
    nada muda na conversa, a mencao e dada como tratada, False. Mencao que outro roteamento
    ja tratou (o marcador, lido com a linha travada): nada e escrito, False.
    """
    conversa_id = None
    try:
        conversa_id = conversation.id
        return await _rotear(conversation, conversa_id, pendente, db)
    except Exception as e:
        # Sem o texto da excecao: a mensagem do driver carrega o SQL e seus parametros.
        logger.error(
            "Roteamento de expedicao 2027 da conversa %s falhou (%s); nada foi atribuido e "
            "a proxima mensagem refaz.", conversa_id, _diagnostico(e),
        )
        _desfazer_transacao(db)
        return False
