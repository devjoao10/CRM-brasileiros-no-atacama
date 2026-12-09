"""
Meta Cloud API Webhook receiver.
Handles verification (GET) and incoming messages (POST).
Includes automatic replies based on business hours and auto-reply settings.
Includes debounce mechanism for batching rapid messages before AI processing.
"""

import asyncio
import hashlib
import hmac
import json
import logging
import re
from datetime import datetime, timedelta, timezone as tz

import httpx
from fastapi import APIRouter, Request, HTTPException, Query, Depends
from sqlalchemy import exc as sa_exc, or_
from sqlalchemy.orm import Session

from app.auth import User
from app.config import ENVIRONMENT, META_APP_SECRET, META_VERIFY_TOKEN, N8N_AGENT_ENABLED, N8N_BASE_URL, N8N_WEBHOOK_AUTH_HEADER, N8N_WEBHOOK_AUTH_VALUE
from app.database import get_db, SessionLocal
from app.models.conversation import Conversation, Message, service_window_open
from app.models.auto_reply import AutoReply, BusinessHours
from app.models.api_config import ApiConfig
from app.services import whatsapp
from app.services import crm as crm_service
from app.services import expedicoes_roteamento
from app.services import variables as variables_service
from app.services.atendimento import aplicar_estado_humano
from app.services.outbound import (
    record_outbound_message,
    NOT_FAILED_STATUSES,
    apply_status_rank,
    remember_pending_status,
)
from app.models.media_asset import MediaAsset

logger = logging.getLogger(__name__)

# CONV-AGENT-01 — a Bia (WF-10) e um agente LLM com tools: 1m27s e 2m36s sao
# execucoes NORMAIS, nao travamentos. Com o teto anterior de 60s o Conversas
# desistia da conexao, o n8n concluia com sucesso depois e o cliente ficava
# sem resposta nenhuma.
#
# Timeout SEPARADO por fase (httpx 0.28.1): o primeiro argumento posicional e o
# default aplicado a read/write/pool; `connect` sobrescreve so a conexao.
#   connect=10s -> n8n fora do ar falha rapido, sem segurar o webhook
#   read=240s   -> o agente tem folga para raciocinar e chamar suas tools
AGENT_TIMEOUT = httpx.Timeout(240.0, connect=10.0)


# AUDIT-2026-08-W1D (F1) — quais erros significam "Meta, tente de novo".
#
# Conservador DE PROPOSITO. Retry da Meta so ajuda quando a falha e do nosso
# lado E transitoria: banco fora do ar, conexao derrubada, pool esgotado, disco.
# Uma mensagem malformada vai falhar identicamente em toda reentrega — pedir
# retry dela so gera tempestade de reentrega e, no limite, a Meta desabilita a
# subscription do webhook. Por isso: erro de infra -> 503; qualquer outro -> 200.
#
# IntegrityError NAO entra aqui de proposito: e subclasse de DBAPIError mas
# significa "estes dados violam uma constraint", nao "o banco caiu".
#
# AUDIT-2026-08-F2 — ProgrammingError e DataError entraram, e a razao importa:
# esta lista era DIALETO-DEPENDENTE, e o dialeto de producao e o que nao estava
# coberto.
#
#   coluna/tabela/funcao inexistente  SQLite -> OperationalError  (na lista)
#                                     Postgres -> ProgrammingError (FORA)
#   valor fora do enum                SQLite -> OperationalError  (na lista)
#                                     Postgres -> DataError       (FORA)
#
# Consequencia em producao, e so em producao: qualquer drift de schema fazia a
# rota devolver 200 a Meta — "entreguei" — e a Meta NUNCA reenvia. Mensagem de
# cliente perdida em definitivo. A suite SQLite demonstrava o comportamento
# oposto (503 + reentrega) e por isso nada nunca acusou.
#
# IntegrityError continua FORA de proposito: e "estes dados violam uma
# constraint", nao "o banco caiu" — pedir reentrega de um dado invalido so gera
# tempestade. A corrida de primeiro contato, que passa a levantar IntegrityError
# quando o indice unico de `conversations.whatsapp` existir, e tratada no ponto
# de criacao da conversa, nao aqui.
_INFRA_ERRORS = (
    sa_exc.OperationalError,
    sa_exc.InterfaceError,
    sa_exc.InternalError,
    sa_exc.DisconnectionError,
    sa_exc.TimeoutError,     # pool exausto
    sa_exc.ResourceClosedError,
    sa_exc.ProgrammingError,  # PostgreSQL: 42703/42P01/42883 (schema drift)
    sa_exc.DataError,         # PostgreSQL: 22P02 (valor fora do enum/tipo)
    OSError,                  # cobre ConnectionError, socket, disco
)

# AUDIT-2026-08-W1D (F5) — precedencia de status de entrega da Meta: um
# 'delivered' atrasado nao pode regredir um 'read', e 'failed' e TERMINAL.
# AUDIT-2026-08-WD (D2): a regra (antes so aqui) mudou para
# `app.services.outbound.apply_status_rank` — agora e usada TAMBEM ao inserir
# uma mensagem cujo wamid tem um status orfao pendente
# (`outbound.consume_pending_status`), entao precisa valer nos dois lugares.


def _is_signature_required() -> bool:
    return ENVIRONMENT != "development" or bool(META_APP_SECRET)


def _verify_meta_signature(raw_body: bytes, signature_header: str) -> bool:
    if not signature_header or not signature_header.startswith("sha256="):
        return False
    expected = "sha256=" + hmac.new(
        META_APP_SECRET.encode("utf-8"),
        raw_body,
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(signature_header, expected)


# CONV-EXPEDIENTE-01 (D7) — anti-spam do aviso "Fora do expediente": no maximo UM
# por conversa a cada 12h. Antes, cada mensagem de madrugada recebia o aviso de
# novo (ver `_aviso_fora_do_expediente_recente`).
OUT_OF_HOURS_COOLDOWN = timedelta(hours=12)

# CONV-EXPEDIENTE-01 (D7) — GUARDA DE ENVIO EM VOO do aviso "Fora do expediente".
#
# O cooldown acima consulta o aviso JA GRAVADO, mas o registro so e salvo DEPOIS do `await`
# da Meta (`send_text_message` + `_save_outbound_message`). Quando o cliente manda 2-3
# mensagens em sequencia, as seguintes chegam NESSA janela, nao enxergam aviso nenhum e cada
# uma envia o seu (provado: 3 inbounds concorrentes = 3 avisos). O id da conversa entra neste
# conjunto ANTES do `await` e sai no `finally`: quem chega com o primeiro envio em voo cede.
# Um envio que falha libera a guarda, e a proxima mensagem tenta de novo.
#
# ponytail: estado de UM processo, no mesmo padrao e com a mesma ressalva de `_agent_locks` /
# `_agent_delivered_until` (mais abaixo): com mais de um worker uvicorn dois inbounds da mesma
# conversa podem cair em processos diferentes e a guarda nao os enxerga — para valer entre
# workers isto precisaria virar marcador no banco. Sem TTL de proposito: a entrada so existe
# durante o `await` do envio e e removida no `finally`.
_avisos_fora_do_expediente_em_voo: set[int] = set()


# ─── Debounce system for batching rapid messages ─────────────
AGENT_DEBOUNCE_SECONDS = 15  # Wait 15s after last message before sending to agent
# AUDIT-2026-08-W1D (F8): teto de mensagens enviadas como historico ao n8n.
# ponytail: corte fixo simples; se a Bia precisar de janela por tempo ou por
# tokens, trocar por um sumarizador — mas nao antes de haver evidencia disso.
AGENT_HISTORY_LIMIT = 30
_debounce_tasks: dict[int, asyncio.Task] = {}  # conversation_id -> scheduled task
# AUDIT-2026-08-W1D (F2): conversation_id -> inicio do lote pendente (ultimo
# outbound ANTES da resposta automatica). Escrito por _remember_agent_cutoff,
# lido por _schedule_agent_debounce, removido quando o lote e consumido.
_debounce_cutoffs: dict = {}

# AUDIT-2026-08-WF2 (D2) — LOTE EM VOO.
#
# `_debounce_cutoffs` so cobre a janela de 15s do debounce: a entrada e apagada
# ANTES da chamada a Bia, que dura de 1m30 a AGENT_TIMEOUT.read (240s). Uma
# mensagem que chega nesse meio nao acha corte em memoria e recalcula pelo
# ultimo outbound COMMITADO — e as respostas da Bia so commitam no fim
# (`record_outbound_message(..., commit=False)`). O corte volta para ANTES do
# lote em voo e o lote seguinte reinclui o que ja foi enviado: o cliente recebe
# duas respostas para a mesma pergunta e as tools do Gerenciador (Criar Lead,
# Alterar Responsavel) rodam duas vezes sobre a mesma mensagem — exatamente o
# que a docstring de `_fetch_agent_parts` proibe para o retry.
#
# Duas pecas, as duas necessarias:
#
#   _agent_locks           enfileira os lotes da MESMA conversa (conversas
#                          diferentes seguem em paralelo). So o corte nao
#                          bastaria: rodando junto com o lote 1, o lote 2 monta
#                          o `historico` sem a resposta que o lote 1 ainda esta
#                          produzindo e a Bia responde/age de novo assim mesmo.
#   _agent_delivered_until created_at da ULTIMA mensagem ja entregue ao agente.
#                          E um PISO que so avanca: nenhum lote desce abaixo
#                          dele, entao nenhuma mensagem vai ao agente duas vezes
#                          mesmo quando o corte foi recalculado do banco no meio
#                          do voo. Nunca ENCOLHE o lote alem disso: e comparado
#                          com o corte e vence so quando e mais novo.
#
# ponytail: estado de UM processo, como `_debounce_tasks`/`_debounce_cutoffs` e
# `outbound._pending_statuses`. Com mais de um worker uvicorn, dois lotes da
# mesma conversa caem em processos diferentes e a garantia cai junto — para
# valer entre workers isto precisa virar lock/marcador no banco, nao mais um
# dict. Sem limpeza de proposito: fica um Lock + um datetime por conversa
# atendida pela Bia enquanto o processo viver; remover a entrada enquanto um
# lote espera na fila do lock quebraria a exclusao (o proximo criaria OUTRO
# lock). Se o consumo incomodar, TTL como o de `_pending_statuses`.
_agent_locks: dict[int, asyncio.Lock] = {}
_agent_delivered_until: dict = {}

router = APIRouter(tags=["Webhook"])


def _get_verify_token(db: Session) -> str:
    """Get verify token — DB config takes priority over env var."""
    config = db.query(ApiConfig).filter(ApiConfig.id == 1).first()
    if config and config.meta_verify_token:
        return config.meta_verify_token
    return META_VERIFY_TOKEN


@router.get("/webhook")
async def verify_webhook(
    hub_mode: str = Query(None, alias="hub.mode"),
    hub_challenge: str = Query(None, alias="hub.challenge"),
    hub_verify_token: str = Query(None, alias="hub.verify_token"),
    db: Session = Depends(get_db),
):
    """
    Meta Cloud API webhook verification.
    Meta sends a GET request to verify the webhook URL.
    """
    expected_token = _get_verify_token(db)

    # AUDIT-2026-08-WF2 (2) — `GET /webhook` e PUBLICO: a assinatura HMAC so
    # existe no POST. Logo `hub.verify_token` e um palpite de terceiro contra um
    # segredo, e `==` entre strings sai no PRIMEIRO byte diferente: o tempo da
    # resposta diz quanto do token o palpite acertou. `compare_digest` percorre
    # os dois operandos inteiros (mesma regra que `_verify_password` ja aplica em
    # conversas/app/routers/auth.py, no outro sentido).
    #
    # Em BYTES de proposito: a query string aceita qualquer Unicode e
    # `compare_digest` sobre `str` nao-ASCII levanta TypeError — o que
    # transformaria uma recusa (403) num erro do servidor (500).
    if (
        hub_mode == "subscribe"
        and expected_token
        and hmac.compare_digest(
            (hub_verify_token or "").encode("utf-8"),
            expected_token.encode("utf-8"),
        )
    ):
        logger.info("Webhook verificado com sucesso!")
        return int(hub_challenge)

    # AUDIT-2026-08-WF2 (2) — nada do que o terceiro enviou entra no log. O
    # token e um palpite contra um segredo, e a query string aceita quebra de
    # linha: ecoar o valor deixa quem chamou FORJAR uma linha inteira dentro do
    # log. Registramos so os fatos que servem para diagnosticar a recusa.
    logger.warning(
        "Verificacao do webhook Meta recusada "
        "(mode_subscribe=%s, token_enviado=%s, token_configurado=%s)",
        hub_mode == "subscribe",
        hub_verify_token is not None,
        bool(expected_token),
    )
    raise HTTPException(status_code=403, detail="Verification failed")


@router.post("/webhook")
async def receive_webhook(request: Request, db: Session = Depends(get_db)):
    """
    Receive incoming messages from Meta Cloud API.
    Parses the webhook payload and stores messages in the database.
    Sends auto-replies based on business hours and configuration.
    """
    raw_body = await request.body()
    sig = request.headers.get("X-Hub-Signature-256", "")

    if META_APP_SECRET:
        if not _verify_meta_signature(raw_body, sig):
            logger.warning("Assinatura HMAC inválida ou ausente no webhook Meta")
            raise HTTPException(status_code=403, detail="Invalid signature")
    elif _is_signature_required():
        logger.error("META_APP_SECRET não configurado; webhook Meta rejeitado em ambiente não-development")
        raise HTTPException(status_code=500, detail="Webhook signature verification not configured")
    else:
        logger.warning("META_APP_SECRET não configurado; validação HMAC desativada apenas em development")

    try:
        body = json.loads(raw_body)
    except (json.JSONDecodeError, ValueError):
        raise HTTPException(status_code=400, detail="Invalid JSON payload")

    logger.info("Webhook Meta recebido e validado")

    # AUDIT-2026-08-W1D (F1) — ISOLAMENTO POR ITEM.
    #
    # Antes UM unico try/except envolvia os tres lacos e caia em `return 200`.
    # Tres consequencias, todas confirmadas:
    #   (a) uma mensagem venenosa abortava TODAS as irmas do mesmo lote — a Meta
    #       agrupa varias mensagens por POST, entao perdia-se o lote inteiro;
    #   (b) a Meta recebia 200 ("entreguei") e NUNCA reenviava — perda definitiva;
    #   (c) banco fora do ar era indistinguivel de sucesso.
    #
    # Agora cada mensagem e cada status tem seu proprio try/except, com rollback
    # da sessao (uma transacao suja envenenaria a proxima mensagem do lote) e o
    # laco continua. So erro de INFRA marca o POST inteiro para reentrega.
    infra_failure = False
    processed = 0

    try:
        for entry in body.get("entry", []) or []:
            for change in entry.get("changes", []) or []:
                value = change.get("value", {}) or {}

                for msg in value.get("messages", []) or []:
                    try:
                        await _process_incoming_message(msg, value, db)
                        processed += 1
                    except Exception as e:
                        db.rollback()
                        infra = isinstance(e, _INFRA_ERRORS)
                        infra_failure = infra_failure or infra
                        logger.error(
                            f"Falha ao processar mensagem inbound "
                            f"{msg.get('id') or '(sem id)'} "
                            f"({'INFRA -> pedir reentrega' if infra else 'dados -> descartada'}): "
                            f"{type(e).__name__}",
                            exc_info=True,
                        )

                for status_update in value.get("statuses", []) or []:
                    try:
                        await _process_status_update(status_update, db)
                        processed += 1
                    except Exception as e:
                        db.rollback()
                        infra = isinstance(e, _INFRA_ERRORS)
                        infra_failure = infra_failure or infra
                        logger.error(
                            f"Falha ao processar status "
                            f"{status_update.get('id') or '(sem id)'} "
                            f"({'INFRA -> pedir reentrega' if infra else 'dados -> descartado'}): "
                            f"{type(e).__name__}",
                            exc_info=True,
                        )
    except Exception as e:
        # Envelope malformado (entry/changes que nao sao o que dizem ser).
        # Reentregar nao muda nada: o payload seria igualmente invalido. 200.
        logger.error(
            f"Envelope do webhook Meta invalido, lote descartado: {type(e).__name__}",
            exc_info=True,
        )
        return {"status": "ok"}

    if infra_failure:
        # 503 e o unico caso em que QUEREMOS o retry da Meta. O que ja foi
        # consumido antes da falha e idempotente na reentrega (dedupe por
        # whatsapp_msg_id), entao pedir reentrega nao duplica mensagem.
        logger.error(
            f"Webhook Meta com falha de infraestrutura ({processed} item(ns) consumido(s) "
            f"antes): devolvendo 503 para forcar reentrega."
        )
        raise HTTPException(status_code=503, detail="Temporary processing failure, retry")

    return {"status": "ok"}


def _is_within_business_hours(db: Session) -> bool:
    """
    Check if current time falls within configured business hours.
    Uses UTC-3 (Brasilia timezone) for checking.
    """
    now_utc = datetime.now(tz.utc)
    # Convert to BRT (UTC-3)
    brt_offset = timedelta(hours=-3)
    now_brt = now_utc + brt_offset

    weekday = now_brt.weekday()  # 0=Monday, 6=Sunday
    current_time = now_brt.strftime("%H:%M")

    hours = db.query(BusinessHours).filter(BusinessHours.weekday == weekday).first()
    if not hours:
        return True  # If no config, assume open

    if not hours.is_open:
        return False

    if hours.open_time and hours.close_time:
        return hours.open_time <= current_time <= hours.close_time

    return True


def _resolve_auto_reply(
    trigger: str, db: Session, conversation: Conversation | None = None
) -> tuple[bool, str | None]:
    """
    Resolve a resposta automatica de um trigger.

    Retorna `(configurada, texto)`:
      - (False, None) -> NAO existe resposta ativa para este trigger;
      - (True,  texto) -> existe e resolveu;
      - (True,  None)  -> existe mas NAO resolveu (variavel sem valor,
                          desconhecida, inativa...) e deve ser PULADA.

    A distincao entre "nao configurada" e "configurada mas pulada" e o que
    impede que pular uma resposta promova OUTRA no lugar dela: se o
    `out_of_hours` do cliente falha na resolucao, ele nao pode receber a
    saudacao de boas-vindas as 3h da manha.

    CONV-VAR-01-HARD-01: resolucao TUDO OU NADA — nunca token literal, texto
    mutilado ou string vazia; nunca levanta excecao.

    CONV-EXPEDIENTE-01 (D8): `@NOMEATENDENTE`/`@EMAILATENDENTE` resolvem para o
    atendente da conversa (`atendente_id`). Sem atendente continuam insoluveis e
    a resposta e PULADA, como no CONV-VAR-01-HARD-01.
    """
    reply = db.query(AutoReply).filter(
        AutoReply.trigger == trigger,
        AutoReply.is_active == True,
    ).first()

    if not (reply and reply.message and reply.message.strip()):
        return False, None

    # CONV-EXPEDIENTE-01 (D8): o contexto saia com `user=None`, entao as variaveis
    # do atendente eram SEMPRE insoluveis no webhook e a frase era pulada em
    # silencio. A consulta e por id e so acontece quando ha atendente. Carrega SO
    # nome e email (o que `VariableContext` le): a linha inteira de `users` traz o
    # hash da senha e a API key, que nao tem por que passar por este caminho.
    atendente = None
    if conversation is not None and conversation.atendente_id:
        atendente = db.query(User.nome, User.email).filter(User.id == conversation.atendente_id).first()

    return True, variables_service.render_auto_reply(
        db,
        reply.message,
        variables_service.VariableContext(db, conversation=conversation, user=atendente),
        trigger=trigger,
    )


def _aviso_fora_do_expediente_recente(
    db: Session, conversation_id: int, texto: str, agora: datetime | None = None
) -> bool:
    """
    CONV-EXPEDIENTE-01 (D7) — o MESMO aviso ja foi enviado nesta conversa dentro
    de `OUT_OF_HOURS_COOLDOWN`?

    Conta so envio com o mesmo texto e status diferente de `failed`: um aviso que
    a Meta recusou nao chegou ao cliente e e tentado de novo na proxima mensagem.
    `NOT_FAILED_STATUSES` NAO serve aqui — ele nao inclui `delivered`/`read`, e um
    aviso entregue ou lido tambem ja foi enviado.

    `agora` e o relogio (UTC, com tzinfo) e por padrao e o instante atual. Existe para
    os testes fixarem a fronteira EXATA — enviado ha 12h nao bloqueia, ha 12h menos 1
    microssegundo bloqueia — e o caminho tz-aware do PostgreSQL, sem mexer no relogio.
    """
    if agora is None:
        agora = datetime.now(tz.utc)

    ultimo = db.query(Message).filter(
        Message.conversation_id == conversation_id,
        Message.direction == "outbound",
        Message.content == texto,
        Message.status != "failed",
    ).order_by(Message.created_at.desc()).first()
    if ultimo is None:
        return False

    enviado_em = ultimo.created_at
    if enviado_em.tzinfo is None:
        # SQLite devolve datetime sem tzinfo; o que se grava e sempre UTC.
        enviado_em = enviado_em.replace(tzinfo=tz.utc)
    return agora - enviado_em < OUT_OF_HOURS_COOLDOWN


async def _enviar_aviso_fora_do_expediente(
    conversation: Conversation,
    message: str,
    db: Session,
    *,
    bia_vai_responder: bool,
) -> None:
    """
    CONV-EXPEDIENTE-01 (D6/D7) — decide se o aviso "Fora do expediente" sai e, saindo, envia e grava.

    Cede, nesta ordem: (1) a Bia vai responder esta mensagem (D6); (2) outro aviso desta
    conversa esta em envio (guarda em memoria, ver `_avisos_fora_do_expediente_em_voo`); (3) o
    mesmo aviso ja foi gravado dentro de `OUT_OF_HOURS_COOLDOWN` (D7). Cada cessao loga em INFO,
    identificando a conversa so pelo id.
    """
    # O id e o telefone sao lidos UMA vez, antes de qualquer commit: `_save_outbound_message`
    # commita e o commit EXPIRA `conversation`. Reler `conversation.id` no `finally` custaria um
    # SELECT que, com o banco fora do ar, levantaria DENTRO do `finally` — mascara o erro original
    # e pula o `discard`, deixando o id preso na guarda ate o processo reiniciar.
    conversation_id = conversation.id
    phone = conversation.whatsapp

    if bia_vai_responder:
        logger.info(
            f"Aviso de fora do expediente nao enviado na conversa "
            f"{conversation_id}: a Bia vai responder esta mensagem"
        )
        return

    if conversation_id in _avisos_fora_do_expediente_em_voo:
        logger.info(
            f"Aviso de fora do expediente nao enviado na conversa "
            f"{conversation_id}: outro aviso desta conversa esta em envio"
        )
        return

    if _aviso_fora_do_expediente_recente(db, conversation_id, message):
        logger.info(
            f"Aviso de fora do expediente nao enviado na conversa "
            f"{conversation_id}: ja enviado nas ultimas "
            f"{OUT_OF_HOURS_COOLDOWN.total_seconds() / 3600:g}h"
        )
        return

    # O `add` vem ANTES do `await`, e entre o teste de pertinencia acima e ele so ha codigo
    # sincrono (a consulta do cooldown): o laco de eventos nao troca de tarefa ali, entao dois
    # inbounds da mesma conversa nunca passam juntos pela decisao. O registro so e salvo depois da
    # Meta responder; o `finally` solta a guarda mesmo se o envio ou o salvamento falharem.
    _avisos_fora_do_expediente_em_voo.add(conversation_id)
    try:
        wa_response = await whatsapp.send_text_message(phone, message, db)
        _save_outbound_message(conversation, message, db, wa_response)
    finally:
        _avisos_fora_do_expediente_em_voo.discard(conversation_id)
    logger.info(f"Auto-reply (fora do expediente) processado para {phone}")


async def _send_auto_reply_if_needed(
    conversation: Conversation,
    is_new_conversation: bool,
    db: Session,
    *,
    bia_vai_responder: bool,
) -> None:
    """
    Determine and send the appropriate auto-reply based on:
    1. Business hours (out_of_hours if outside)
    2. New conversation greeting
    3. Waiting for attendant

    CONV-EXPEDIENTE-01 (D6): `bia_vai_responder` diz que esta mensagem segue para
    a Bia (agente global ligado E Bia ligada na conversa). Nesse caso o aviso de
    fora do expediente nao sai — a Bia responde — mas ele continua tendo
    prioridade sobre greeting/waiting.
    """
    phone = conversation.whatsapp

    # CONV-VAR-01-HARD-01: o `return` acontece quando o trigger ESTA
    # CONFIGURADO, mesmo que a resposta tenha sido pulada por variavel nao
    # resolvida. Pular uma resposta nunca pode promover a resposta seguinte.

    # Check business hours first
    if not _is_within_business_hours(db):
        configured, message = _resolve_auto_reply("out_of_hours", db, conversation)
        if configured:
            # CONV-EXPEDIENTE-01 (D6/D7): o aviso so sai se a Bia NAO vai responder, se nenhum
            # outro aviso desta conversa esta em envio e se o mesmo aviso nao foi enviado dentro
            # de OUT_OF_HOURS_COOLDOWN (a decisao e do helper). Em qualquer caso o `return`
            # abaixo se mantem: fora do horario com `out_of_hours` configurado,
            # greeting/waiting continuam suprimidos.
            if message:
                await _enviar_aviso_fora_do_expediente(
                    conversation, message, db, bia_vai_responder=bia_vai_responder,
                )
            return

    # New conversation — send greeting
    if is_new_conversation:
        configured, message = _resolve_auto_reply("greeting", db, conversation)
        if configured:
            if message:
                wa_response = await whatsapp.send_text_message(phone, message, db)
                _save_outbound_message(conversation, message, db, wa_response)
                logger.info(f"Auto-reply (saudação) processado para {phone}")
            return

    # Existing conversation without attendant — send waiting message
    if not conversation.atendente_id:
        _configured, message = _resolve_auto_reply("waiting", db, conversation)
        if message:
            # Only send if we haven't sent a waiting message recently (avoid spam)
            recent_outbound = db.query(Message).filter(
                Message.conversation_id == conversation.id,
                Message.direction == "outbound",
                Message.content == message,
            ).order_by(Message.created_at.desc()).first()

            if recent_outbound:
                time_since = datetime.now(tz.utc) - (recent_outbound.created_at.replace(tzinfo=tz.utc) if recent_outbound.created_at.tzinfo is None else recent_outbound.created_at)
                if time_since < timedelta(hours=1):
                    return  # Don't spam the same waiting message

            wa_response = await whatsapp.send_text_message(phone, message, db)
            _save_outbound_message(conversation, message, db, wa_response)
            logger.info(f"Auto-reply (aguardando) processado para {phone}")


def _save_outbound_message(conversation: Conversation, content: str, db: Session, wa_response):
    """
    Save an auto-reply message to the database.
    CONV-08b: status fiel ao resultado do envio (nunca 'sent' em falha).
    """
    return record_outbound_message(
        db, conversation, content, "text", wa_response,
        update_preview=False,
    )


def _customer_msg_at(msg: dict) -> datetime:
    """
    AUDIT-2026-08-W1D (F6) — ancora da janela de 24h no relogio da META.

    O `timestamp` (epoch em segundos) vinha sendo lido e jogado fora; a janela era
    ancorada em `datetime.now()`, ou seja, na hora em que NOS recebemos. Numa
    reentrega da Meta ou com fila acumulada a nossa janela fica mais tarde que a
    dela: o sistema mostra "aberta", o operador manda texto livre e a Meta recusa
    com 131047 na cara dele. A Meta e a dona do relogio — usamos o dela.

    Ausente/ilegivel -> now() (nao ha nada melhor, e o comportamento antigo).
    """
    try:
        return datetime.fromtimestamp(int(msg["timestamp"]), tz.utc)
    except (KeyError, TypeError, ValueError, OSError, OverflowError):
        return datetime.now(tz.utc)


def _advance_customer_msg_at(conversation: Conversation, msg_at: datetime) -> datetime:
    """
    AUDIT-2026-08-W1D (F6): a ancora NUNCA anda para tras. Reentrega de uma
    mensagem antiga nao pode encolher uma janela que uma mensagem mais nova ja
    abriu. `max()` com normalizacao UTC (SQLite devolve naive, Postgres aware).
    """
    prev = conversation.last_customer_msg_at
    if prev is None:
        return msg_at
    if prev.tzinfo is None:
        prev = prev.replace(tzinfo=tz.utc)
    return max(prev, msg_at)


async def _process_incoming_message(msg: dict, value: dict, db: Session):
    """Process a single incoming WhatsApp message."""
    whatsapp_number = msg.get("from", "")
    # `or None`: sem id, "" colidiria no UNIQUE de whatsapp_msg_id — a segunda
    # mensagem sem id estouraria IntegrityError. NULL nao colide.
    msg_id = msg.get("id") or None
    msg_type = msg.get("type", "text")
    # AUDIT-2026-08-W1D (F6): antes `timestamp` era lido e nunca mais usado.
    msg_at = _customer_msg_at(msg)

    # Extract content based on message type
    content = ""
    media_url = None
    media_meta = None  # CONV-01: metadados Meta p/ media_assets (so tipos de midia)

    if msg_type == "text":
        content = msg.get("text", {}).get("body", "")
    elif msg_type in ("image", "video", "audio", "document"):
        media_data = msg.get(msg_type, {})
        content = media_data.get("caption", f"[{msg_type.upper()}]")
        media_url = media_data.get("id")  # Media ID (needs download via Graph API)
        # CONV-01: o payload da Meta JA traz metadados publicos — capturar em vez
        # de descartar (mime_type/sha256 sempre; filename so em document).
        media_meta = {
            "meta_media_id": media_data.get("id"),
            "meta_mime_type": media_data.get("mime_type"),
            "meta_sha256": media_data.get("sha256"),
            "filename": media_data.get("filename"),
        }
    elif msg_type == "location":
        loc = msg.get("location", {})
        content = f"Localização: {loc.get('latitude', '')}, {loc.get('longitude', '')}"
    elif msg_type == "contacts":
        content = "Contato compartilhado"
    elif msg_type == "sticker":
        content = "Sticker"
    elif msg_type == "reaction":
        reaction = msg.get("reaction", {})
        content = f"Reação: {reaction.get('emoji', '')}"
    elif msg_type == "interactive":
        interactive = msg.get("interactive", {})
        int_type = interactive.get("type", "")
        if int_type == "button_reply":
            content = interactive.get("button_reply", {}).get("title", "[Botão]")
        elif int_type == "list_reply":
            content = interactive.get("list_reply", {}).get("title", "[Lista]")
        else:
            content = f"[INTERACTIVE: {int_type}]"
    else:
        content = f"[{msg_type.upper()}]"

    # CONV-WINDOW-01: a documentacao oficial da Meta diz que a janela abre quando
    # "a WhatsApp user messages you or calls you", mas NAO enumera os tipos, e a
    # referencia de webhook de `reaction` nao menciona a customer service window
    # em nenhum ponto. Sem prova oficial, reagir NAO reabre a janela: um
    # falso-ABERTO liberaria texto livre que a Meta recusaria (erro na cara do
    # operador); um falso-FECHADO no maximo exige um template a mais.
    # A reacao continua sendo persistida como Message e continua contando em
    # unread_count — so nao avanca o relogio da janela.
    opens_window = msg_type != "reaction"

    # Extract sender name from contacts
    sender_name = ""
    contacts = value.get("contacts", [])
    if contacts:
        profile = contacts[0].get("profile", {})
        sender_name = profile.get("name", "")

    # Check if message already processed (idempotency).
    # ANTES de tocar na Conversation: um retry da Meta nao pode incrementar
    # unread_count nem sobrescrever ultimo_msg/status/last_customer_msg_at.
    # So dedupa quando HA id: com msg_id None, `== msg_id` viraria `IS NULL` e
    # casaria com QUALQUER mensagem anterior sem id — a segunda seria descartada
    # como duplicata da primeira (perda silenciosa, com 200 devolvido a Meta).
    if msg_id:
        existing = db.query(Message).filter(Message.whatsapp_msg_id == msg_id).first()
        if existing:
            logger.info(f"Mensagem duplicada ignorada: {msg_id}")
            return

    # Find or create conversation
    is_new_conversation = False
    conversation = db.query(Conversation).filter(
        Conversation.whatsapp == whatsapp_number
    ).first()

    if not conversation:
        conversation = Conversation(
            lead_id=0,  # Will be linked later via CRM
            whatsapp=whatsapp_number,
            nome=sender_name or whatsapp_number,
            status="aberta",
            ultimo_msg=content[:200] if content else "",
            unread_count=1,
            last_customer_msg_at=msg_at if opens_window else None,
        )
        db.add(conversation)
        # AUDIT-2026-08-F2 — a corrida de PRIMEIRO CONTATO precisa ser resolvida
        # AQUI, e precisa existir ANTES de a m011 rodar.
        #
        # Isto e um busca-e-cria-se-nao-achar sem lock. Duas mensagens do mesmo
        # numero chegando juntas (a Meta agrupa, e o cliente manda em rajada)
        # entram as duas no ramo de criacao. Hoje, sem o indice unico, o perdedor
        # cria uma SEGUNDA conversa e o historico do cliente nasce partido em
        # dois — ruim, mas visivel e recuperavel.
        #
        # Assim que `uq_conversations_whatsapp` (m011) existir, o perdedor passa
        # a levantar IntegrityError, que NAO esta em _INFRA_ERRORS de proposito:
        # ele cairia no except que devolve 200 a Meta, e a Meta nunca reenvia.
        # A conversa duplicada viraria MENSAGEM PERDIDA — a migration trocaria um
        # defeito visivel por um invisivel.
        #
        # A saida e a canonica: quem perde a corrida releva o erro, volta a
        # buscar e segue com a linha que o vencedor criou.
        try:
            db.flush()
            is_new_conversation = True
            logger.info(f"Nova conversa criada: {sender_name} ({whatsapp_number})")
        except sa_exc.IntegrityError:
            db.rollback()
            conversation = db.query(Conversation).filter(
                Conversation.whatsapp == whatsapp_number
            ).first()
            if conversation is None:
                # Nao foi a corrida do numero: e outra constraint, e nao ha o que
                # reconciliar. Deixa subir para o tratamento por mensagem.
                raise
            logger.info(
                f"Corrida de primeiro contato em {whatsapp_number}: outra "
                f"requisicao criou a conversa {conversation.id}; seguindo com ela"
            )

    # `is_new_conversation` so vira True apos o flush dar certo, entao quem
    # PERDEU a corrida cai aqui junto com quem ja tinha conversa — sem repetir as
    # duas linhas de atualizacao e, mais importante, sem pular a reabertura
    # abaixo. Era `else:` do `if not conversation:` e nao cobria o perdedor.
    if not is_new_conversation:
        # Update existing conversation
        conversation.ultimo_msg = content[:200] if content else conversation.ultimo_msg
        conversation.unread_count = (conversation.unread_count or 0) + 1
        # PACOTE-A: REABERTURA e um ciclo NOVO de atendimento — volta para a
        # BIA e nao herda o atendente anterior. Mensagem em conversa que JA
        # estava aberta nao pode tocar o estado operacional (senao qualquer
        # inbound reativaria a BIA e furaria o FIFO).
        if conversation.status == "encerrada":
            conversation.atendente_id = None
            conversation.is_bot_active = True
            conversation.queued_at = None
            # AUDIT-2026-08-WA — reabrir e comecar do zero: o atendimento
            # humano anterior nao vale para a conversa nova. Sem isto ela
            # voltaria ja marcada como "atendida" e nunca apareceria na fila.
            conversation.primeira_resposta_humana_at = None
        conversation.status = "aberta"
        if opens_window:
            conversation.last_customer_msg_at = _advance_customer_msg_at(conversation, msg_at)
        if sender_name and not conversation.nome:
            conversation.nome = sender_name

    # Save message
    message = Message(
        conversation_id=conversation.id,
        direction="inbound",
        content=content,
        msg_type=msg_type,
        media_url=media_url,
        whatsapp_msg_id=msg_id,
        status="received",
    )
    db.add(message)
    db.commit()

    # CONV-01: persiste a referencia de midia em transacao PROPRIA — uma falha
    # aqui nunca pode desfazer/perder a mensagem inbound ja commitada.
    if media_meta and media_meta.get("meta_media_id"):
        try:
            db.add(MediaAsset(
                message_id=message.id,
                meta_media_id=media_meta["meta_media_id"],
                meta_mime_type=media_meta["meta_mime_type"],
                meta_sha256=media_meta["meta_sha256"],
                filename=media_meta["filename"],
                status="referenced",
            ))
            db.commit()
        except Exception as e:
            db.rollback()
            logger.warning(
                f"Falha ao registrar media_asset da mensagem {message.id}: {type(e).__name__}"
            )

    logger.info(f"Mensagem recebida de {sender_name} ({whatsapp_number}): {content[:50]}")

    # Mark as read on WhatsApp
    await whatsapp.mark_as_read(msg_id, db)

    # EXP27-01: expedicao citada pelo cliente decide o funil do lead novo e o
    # roteamento para a responsavel das expedicoes — decisao do codigo, nunca da Bia.
    expedicao = expedicoes_roteamento.expedicao_pendente(conversation, db)

    # ─── CRM Auto-Link: vincular conversa ao lead do CRM ───
    if is_new_conversation or (conversation.lead_id is None or conversation.lead_id <= 0):
        linked = await crm_service.auto_link_conversation(
            conversation, db,
            funnel_nome=expedicoes_roteamento.funil_do_lead_novo(conversation, expedicao),
        )
        if linked:
            logger.info(f"Conversa auto-vinculada ao lead CRM #{conversation.lead_id}")

    if expedicao:
        await expedicoes_roteamento.rotear_expedicao(conversation, expedicao, db)

    # AUDIT-2026-08-W1D (F7): `opens_window` ja dizia que reagir NAO reabre a
    # janela, mas a resposta automatica e o encaminhamento a Bia rodavam assim
    # mesmo e ninguem consultava a janela. Uma reacao a uma mensagem antiga
    # disparava um envio de texto livre com recusa GARANTIDA (131047) da Meta.
    if not opens_window and not service_window_open(conversation.last_customer_msg_at):
        logger.info(
            f"Janela de 24h fechada e {msg_type} nao reabre: auto-reply e agente "
            f"pulados para conversa {conversation.id} (envio seria recusado pela Meta)"
        )
        return

    # AUDIT-2026-08-W1D (F2): o corte do lote pendente TEM que ser fotografado
    # aqui, ANTES de `_send_auto_reply_if_needed` commitar qualquer outbound.
    forward_to_agent = N8N_AGENT_ENABLED and conversation.is_bot_active
    if forward_to_agent:
        _remember_agent_cutoff(conversation.id, db)

    # Send auto-reply if needed.
    # CONV-EXPEDIENTE-01 (D6): se a mensagem vai para a Bia, o aviso de fora do
    # expediente nao sai (ver `_send_auto_reply_if_needed`).
    await _send_auto_reply_if_needed(
        conversation, is_new_conversation, db, bia_vai_responder=forward_to_agent,
    )

    # ─── N8N Agent: encaminhar para IA se bot ativo (com debounce) ───
    if forward_to_agent:
        _schedule_agent_debounce(conversation.id)


async def _process_status_update(status_update: dict, db: Session):
    """Process a message status update (sent, delivered, read, failed)."""
    msg_id = status_update.get("id", "")
    new_status = status_update.get("status", "")

    if not msg_id or not new_status:
        return

    message = db.query(Message).filter(Message.whatsapp_msg_id == msg_id).first()
    if not message:
        # AUDIT-2026-08-WD (D2): o Message pode nao existir AINDA — o loop de
        # resposta da Bia persiste cada parte com commit=False e um sleep de
        # 1.2s entre elas (`_forward_to_agent` abaixo), entao o callback de
        # status da Meta pode chegar antes do commit do envio. AUDIT-2026-08-W1D
        # (F5): antes isto era um `return` mudo e o status se perdia para
        # sempre (delivered/read nunca aparecia, ou pior, uma falha real ficava
        # invisivel). Agora fica pendente por wamid e e aplicado quando
        # `record_outbound_message` inserir a linha (`outbound.consume_pending_status`),
        # com a MESMA regra de precedencia de sempre.
        remember_pending_status(msg_id, new_status)
        logger.warning(
            f"Status '{new_status}' para wamid desconhecido no banco: {msg_id} "
            f"(guardado como pendente ate a mensagem ser persistida)"
        )
        return

    # AUDIT-2026-08-W1D (F5) — SO AVANCA, nunca regride; 'failed' e TERMINAL.
    # AUDIT-2026-08-WD (D2): regra agora em `outbound.apply_status_rank`
    # (compartilhada com a reconciliacao do status orfao acima).
    resolved = apply_status_rank(message.status, new_status)
    if resolved is None:
        logger.info(
            f"Status '{new_status}' IGNORADO para {msg_id}: nao avanca sobre "
            f"'{message.status}' (a Meta nao garante ordem de callback, e "
            f"'failed' e terminal)"
        )
        return

    message.status = resolved
    db.commit()
    logger.info(f"Status atualizado: {msg_id} -> {resolved}")

    # If message failed, log the error details
    if new_status == "failed":
        errors = status_update.get("errors", [])
        if errors:
            error_detail = errors[0]
            logger.error(
                f"Mensagem falhou: {msg_id} - "
                f"code={error_detail.get('code')}, "
                f"title={error_detail.get('title')}"
            )


def _remember_agent_cutoff(conversation_id: int, db: Session):
    """
    AUDIT-2026-08-W1D (F2) — CORTE DO LOTE PENDENTE, FOTOGRAFADO ANTES DA
    RESPOSTA AUTOMATICA.

    O bug: `_debounce_then_forward` deduzia o lote como "inbound mais novo que o
    ULTIMO outbound". Mas `_send_auto_reply_if_needed` COMMITA um outbound logo
    antes do agendamento, e esse outbound e sempre mais novo que a mensagem do
    cliente — `pending_msgs` voltava VAZIO e a funcao retornava no guard. Como a
    saudacao dispara em TODA conversa nova, a primeira mensagem de todo lead novo
    nunca era processada pela Bia. A resposta de "aguardando" e deduplicada por
    hora, entao em producao a falha parecia intermitente.

    A correcao nao infere processamento a partir de timestamp de outbound —
    resposta automatica NAO e processamento do agente. O corte e tirado antes de
    qualquer envio automatico e guardado aqui. (Sem coluna nova: a migration
    pertence a outra wave.)

    `if not in`: se ja existe corte, ha um lote em curso e o corte dele e o mais
    ANTIGO (foi tirado antes, no tempo) — sobrescrever faria o lote esquecer as
    mensagens que ja estavam nele. A entrada e removida quando o lote e
    consumido, em `_debounce_then_forward`.
    """
    if conversation_id in _debounce_cutoffs:
        return
    last_outbound = db.query(Message.created_at).filter(
        Message.conversation_id == conversation_id,
        Message.direction == "outbound",
    ).order_by(Message.created_at.desc()).first()
    # None = nenhum outbound ainda -> TODO o inbound e pendente (conversa nova).
    _debounce_cutoffs[conversation_id] = last_outbound[0] if last_outbound else None


def _schedule_agent_debounce(conversation_id: int):
    """
    Schedule (or reschedule) the agent forwarding with debounce.
    Each new message resets the timer. When the timer expires,
    all accumulated messages are sent at once to the agent.

    AUDIT-2026-08-W1D (F2): a assinatura fica de UM argumento de proposito — o
    corte viaja por `_debounce_cutoffs` (ver `_remember_agent_cutoff`), que e
    quem conhece a regra de preservar o corte mais antigo do lote.
    """
    # Cancel any existing scheduled task for this conversation
    existing_task = _debounce_tasks.get(conversation_id)
    if existing_task and not existing_task.done():
        existing_task.cancel()
        logger.debug(f"Debounce resetado para conversa {conversation_id}")

    # Schedule a new task
    task = asyncio.create_task(
        _debounce_then_forward(conversation_id, _debounce_cutoffs.get(conversation_id))
    )
    _debounce_tasks[conversation_id] = task


async def _debounce_then_forward(conversation_id: int, cutoff=None):
    """
    Wait AGENT_DEBOUNCE_SECONDS, then forward all recent unprocessed
    messages to the AI agent as a single batch.

    AUDIT-2026-08-WF2 (D2): da consulta do lote ate a resposta da Bia estar
    commitada a conversa fica sob `_agent_locks` — um lote por conversa, por
    vez. O lock e tomado ANTES de `SessionLocal()` de proposito: quem espera na
    fila nao pode segurar conexao do pool (e `SessionLocal()` sozinho nao tira
    conexao — a primeira query e que tira).
    """
    try:
        await asyncio.sleep(AGENT_DEBOUNCE_SECONDS)
    except asyncio.CancelledError:
        # Another message arrived — this task was replaced
        return

    # Clean up the task reference
    _debounce_tasks.pop(conversation_id, None)
    _debounce_cutoffs.pop(conversation_id, None)

    # AUDIT-2026-08-WF2 (D2): daqui ate o commit da resposta, um lote por vez
    # nesta conversa. Espera em vez de desistir — desistir perderia a mensagem
    # do cliente que este lote acabou de tirar da fila do debounce.
    lock = _agent_locks.setdefault(conversation_id, asyncio.Lock())
    await lock.acquire()

    # Use a fresh DB session (we're in a background task)
    db = SessionLocal()
    try:
        conversation = db.query(Conversation).filter(
            Conversation.id == conversation_id
        ).first()

        if not conversation:
            logger.warning(f"Conversa {conversation_id} não encontrada para debounce")
            return

        if not conversation.is_bot_active:
            logger.info(f"Bot desativado para conversa {conversation_id}, ignorando")
            return

        # CONV-BIA-FILA-01 (D5): conversa encerrada enquanto o lote esperava (os 15s do debounce
        # ou a fila do lock) — a Bia nao responde num atendimento fechado. Mesma regra do
        # descarte de `_forward_to_agent`, que cobre o fechamento DURANTE a chamada ao agente.
        if conversation.status == "encerrada":
            logger.info(f"Conversa {conversation_id} encerrada, ignorando")
            return

        # AUDIT-2026-08-W1D (F2) — o lote pendente vem do CORTE fotografado no
        # webhook, nao do ultimo outbound consultado agora. Consultar agora
        # incluiria a resposta automatica que acabou de ser commitada, que e
        # sempre mais nova que a mensagem do cliente: o lote vinha vazio e a Bia
        # nunca respondia. `cutoff is None` = conversa sem outbound nenhum no
        # momento em que a mensagem chegou -> todo o inbound e pendente.
        # AUDIT-2026-08-WF2 (D2) — PISO: o corte fotografado no webhook OU a
        # ultima mensagem ja entregue ao agente, o que for mais NOVO. O corte
        # pode ter sido recalculado do banco enquanto o lote anterior estava em
        # voo (as respostas da Bia ainda nao estavam commitadas), e nesse caso
        # ele aponta para ANTES de mensagens que ja foram ao agente.
        entregue_ate = _agent_delivered_until.get(conversation_id)
        if entregue_ate is not None and (cutoff is None or entregue_ate > cutoff):
            cutoff = entregue_ate

        query = db.query(Message).filter(
            Message.conversation_id == conversation_id,
            Message.direction == "inbound",
        )
        if cutoff is not None:
            query = query.filter(Message.created_at > cutoff)

        pending_msgs = query.order_by(Message.created_at.asc()).all()

        if not pending_msgs:
            logger.debug(f"Nenhuma mensagem pendente para conversa {conversation_id}")
            return

        # AUDIT-2026-08-WF2 (D2): avanca o piso AQUI, na mesma fatia sincrona da
        # consulta. Sem ponto de suspensao entre as duas, nenhum outro lote pode
        # ver estas mensagens como pendentes.
        #
        # ANTES da chamada, e nao depois, de proposito: se a chamada falhar, a
        # conversa vai para a fila humana (e o cliente nao recebe texto algum —
        # BIA-RESILIENCIA-01) — mandar as MESMAS mensagens de novo no lote
        # seguinte seria a duplicacao que este piso existe para impedir, e o n8n
        # pode ter executado a Bia inteira mesmo quando nos desistimos da conexao
        # (`responseMode: responseNode`).
        _agent_delivered_until[conversation_id] = pending_msgs[-1].created_at

        # Combine all pending messages into one text
        combined_text = "\n".join(m.content for m in pending_msgs if m.content)
        logger.info(
            f"Debounce: enviando {len(pending_msgs)} msg(s) agrupadas "
            f"para agente — conversa {conversation_id}"
        )

        await _forward_to_agent(conversation, combined_text, db)
    except Exception as e:
        logger.error(f"Erro no debounce da conversa {conversation_id}: {e}", exc_info=True)
    finally:
        # Soltar o lock PRIMEIRO: `db.close()` pode levantar (rollback sobre
        # conexao morta) e um lock nunca solto travaria essa conversa para
        # sempre, sem recuperacao possivel a nao ser reiniciar o processo.
        lock.release()
        db.close()


def _split_agent_reply(resposta: str) -> list:
    """`|||` e quebras de paragrafo -> partes, para um ritmo natural no WhatsApp."""
    partes = []
    for raw in (resposta or "").split("|||"):
        partes.extend(p.strip() for p in re.split(r"\n\s*\n", raw) if p.strip())
    return partes


def _agent_auth_headers() -> dict:
    """
    Cabecalho de autenticacao do webhook da Bia, se configurado.

    AUDIT-2026-08-WF2 (D2) — `/webhook/agent-bia` esta aberto na internet. O
    irmao dele (`/webhook/gerenciador-leads`) ja ganhou Header Auth na D1, mas
    este nao podia: o Conversas nao mandava cabecalho nenhum, entao ligar a
    autenticacao no n8n derrubaria a Bia no mesmo instante.

    Dicionario VAZIO quando nao configurado — e o comportamento de hoje, byte a
    byte. Configurar aqui e seguro com o n8n ainda aberto (um cabecalho a mais
    e ignorado); o contrario nao e. Por isso a ordem no deploy e: Conversas
    primeiro, n8n depois.

    AUDIT-2026-08-WF2 (3) — com so UMA das duas variaveis definidas o retorno
    tambem e `{}`, indistinguivel de "nao configurado": e o log que passa a
    distinguir os dois estados.
    """
    if N8N_WEBHOOK_AUTH_HEADER and N8N_WEBHOOK_AUTH_VALUE:
        return {N8N_WEBHOOK_AUTH_HEADER: N8N_WEBHOOK_AUTH_VALUE}

    # AUDIT-2026-08-WF2 (3) — meia-configuracao. Nao e atacavel de fora: e
    # armadilha de DEPLOY. O operador define uma variavel so, ve `{}` (igual a
    # "nao configurado"), segue a ordem documentada acima, liga o Header Auth no
    # n8n — e a Bia para de responder a TODOS os clientes, sem uma linha no log.
    #
    # O RETORNO continua `{}`: mandar um cabecalho com valor vazio, ou com nome
    # vazio, seria pior que nao mandar nada. O que muda e o aviso. Ele repete a
    # cada tentativa de propósito — enquanto a configuracao estiver pela metade,
    # cada mensagem de cliente e uma chance de o operador notar.
    #
    # Nunca o VALOR do segredo: so o NOME da variavel que falta.
    if N8N_WEBHOOK_AUTH_HEADER or N8N_WEBHOOK_AUTH_VALUE:
        faltando = ("N8N_WEBHOOK_AUTH_VALUE" if N8N_WEBHOOK_AUTH_HEADER
                    else "N8N_WEBHOOK_AUTH_HEADER")
        logger.warning(
            "Header Auth do agente pela METADE: %s nao esta definida. Nenhum "
            "cabecalho de autenticacao sera enviado ao n8n; se o Header Auth ja "
            "estiver ligado la, a Bia nao respondera a nenhum cliente.",
            faltando,
        )
    return {}


async def _fetch_agent_parts(agent_url: str, payload: dict, conversation_id):
    """
    CONV-AGENT-01 — devolve `(partes, silencio)`.

    AUDIT-2026-08-F2 — antes devolvia so `list`, e a docstring dizia que "quem
    chama nao precisa distinguir os modos de falha". Precisa: sao DOIS
    resultados diferentes, com acoes opostas.

      partes nao vazio        -> responder ao cliente com essas partes
      ([], silencio=True)     -> a Bia DECIDIU nao responder. Nao mandar nada,
                                 nao logar erro, nao mexer na conversa.
      ([], silencio=False)    -> a Bia nao CONSEGUIU responder. Degradacao:
                                 tambem nada ao cliente (BIA-RESILIENCIA-01),
                                 mas a conversa vai para a fila humana e o log
                                 grava ERROR — quem decide isso e o chamador.

    O workflow atual da Bia tem um portao para mensagem composta so de emoji
    (node `Ignorar mensagem`), que responde 204 sem corpo. Enquanto todo
    nao-200 era degradacao, um cliente que mandasse um polegar pra cima era
    tratado como falha: recebia o aviso de instabilidade e cada reacao gravava
    uma linha de ERRO no log de um evento perfeitamente normal. Hoje a
    degradacao nao escreve ao cliente, mas ainda poe a conversa na fila humana
    — por isso a distincao entre silencio e falha continua valendo.

    Tambem aceita `200 {"ignorar": true}` como silencio, para o caso de o
    workflow preferir responder 200 — assim a correcao nao depende de qual das
    duas formas o operador aplicar no n8n.

    Cobre, sem levantar: timeout (leitura e conexao), conexao recusada e demais
    erros de rede, HTTP != 200, corpo que nao e JSON, JSON sem `resposta` e
    `resposta` vazia — todos deixavam o cliente sem resposta nenhuma.

    NAO ha retry, deliberadamente. O n8n usa `responseMode: responseNode`: ao
    abandonarmos a conexao a execucao CONTINUA no servidor dele, entao repetir
    o POST criaria uma segunda execucao da Bia — respostas e acoes de tool
    duplicadas para o mesmo cliente.
    """
    try:
        async with httpx.AsyncClient(timeout=AGENT_TIMEOUT) as client:
            resp = await client.post(agent_url, json=payload, headers=_agent_auth_headers())

            # 204/205 = "recebi e nao ha o que responder". E a resposta certa
            # para o portao de emoji, e NAO e degradacao.
            if resp.status_code in (204, 205):
                logger.debug(
                    f"Agente IA sinalizou silencio ({resp.status_code}) "
                    f"para a conversa {conversation_id}"
                )
                return [], True

            if resp.status_code != 200:
                logger.warning(
                    f"Agente IA retornou status {resp.status_code} "
                    f"(conversa {conversation_id}): {resp.text[:200]}"
                )
                return [], False

            corpo = resp.json()
            if corpo.get("ignorar") is True:
                logger.debug(
                    f"Agente IA pediu para ignorar a conversa {conversation_id}"
                )
                return [], True

            partes = _split_agent_reply(corpo.get("resposta", ""))
            if not partes:
                logger.warning(
                    f"Agente IA respondeu 200 sem texto utilizavel "
                    f"(conversa {conversation_id})"
                )
            return partes, False
    except httpx.TimeoutException:
        logger.warning(
            f"Timeout ({AGENT_TIMEOUT.read}s) ao chamar agente IA "
            f"para conversa {conversation_id}"
        )
        return [], False
    except Exception as e:
        # Rede, DNS, conexao recusada, corpo nao-JSON: resumo seguro, sem o
        # texto bruto da excecao (pode carregar URL/payload).
        logger.error(
            f"Erro ao encaminhar para agente IA (conversa {conversation_id}): "
            f"{type(e).__name__}"
        )
        return [], False


async def _forward_to_agent(conversation: Conversation, message_text: str, db: Session):
    """
    Forward the incoming message to the N8N AI Agent (WF-10 Bia).
    The agent processes the message and returns a response that gets sent
    back to the customer via WhatsApp.

    CONV-AGENT-01: obter a resposta e ENVIAR a resposta sao passos separados.

    BIA-RESILIENCIA-01 (F13): se a Bia nao responder (timeout, HTTP != 200,
    `resposta` invalida ou vazia) NADA e enviado ao cliente — nenhum texto fixo
    de instabilidade, nem outbound no historico. A conversa vai para a fila
    humana (quem precisa ser alcancado e a equipe) e o log grava ERROR com o id
    da conversa. O silencio DELIBERADO da Bia (204/205 ou `{"ignorar": true}`)
    nao muda nada: sem envio, sem fila, sem ERROR.
    """
    # AUDIT-2026-08-W1D (F8) — historico LIMITADO e so com o que o cliente viu.
    #
    # A variavel se chamava `recent_msgs` mas a query nao tinha `.limit()` nem
    # janela: em toda rodada o payload carregava a conversa INTEIRA para o n8n.
    # Numa conversa longa isso incha a chamada, o custo de token da Bia e o
    # tempo de resposta, sem ganho — o agente ja tem o contexto recente.
    # Pior: incluia outbound 'failed', mensagens que NUNCA chegaram ao cliente,
    # e a Bia raciocinava como se ele as tivesse lido.
    # Ordena DESC + limit para pegar as N ULTIMAS (e nao as N primeiras) e
    # inverte para a ordem cronologica que o agente espera.
    recent_msgs = db.query(Message).filter(
        Message.conversation_id == conversation.id,
        or_(Message.direction != "outbound", Message.status != "failed"),
    ).order_by(Message.created_at.desc(), Message.id.desc()).limit(AGENT_HISTORY_LIMIT).all()
    recent_msgs.reverse()

    historico = [
        {"direction": m.direction, "content": m.content, "type": m.msg_type}
        for m in recent_msgs
    ]

    payload = {
        "conversation_id": conversation.id,
        "lead_id": conversation.lead_id,
        "whatsapp": conversation.whatsapp,
        "nome": conversation.nome or conversation.whatsapp,
        "mensagem": message_text,
        "historico": historico,
        # CONV-BIA-FILA-01 (D11) — sinal DETERMINISTICO para o WF-01: a conversa
        # ja esta na fila humana (`queued_at` preenchido). A Bia continua ligada
        # na fila, e sem este sinal o n8n nao tem como saber que abrir uma 2a
        # entrada na fila seria duplicar. Inerte ate o WF-01 le-lo.
        "na_fila_humana": conversation.queued_at is not None,
    }

    agent_url = f"{N8N_BASE_URL}/webhook/agent-bia"

    # AUDIT-2026-08-WF2 (D1) — DEVOLVER A CONEXAO AO POOL ANTES DA ESPERA.
    #
    # Ate aqui so houve leitura, mas a transacao esta aberta e a sessao segura
    # UMA conexao. O await abaixo dura ate AGENT_TIMEOUT.read (240s; era 60s
    # antes desta rodada, entao o tempo de retencao quadruplicou) e o pool do
    # Conversas tem teto de 15 (pool_size=5 + max_overflow=10, database.py).
    # Numa rajada de inbound — resposta a disparo de marketing — 15 lotes em voo
    # zeram o pool: a 16a requisicao, inclusive o proprio POST /webhook e o
    # polling do inbox, espera `pool_timeout` e recebe sqlalchemy.exc.TimeoutError,
    # que esta em `_INFRA_ERRORS` -> 503 -> a Meta reentrega -> mais lotes -> o
    # pool nao se recupera e o inbox dos atendentes cai junto.
    #
    # `close()` e nao `commit()` de proposito: alem de soltar a conexao ele
    # DESLIGA os objetos da sessao, entao um acesso distraido a `conversation`
    # depois do await falha alto em vez de ler valor velho em silencio. A sessao
    # continua utilizavel — a proxima query abre transacao nova. Nao ha commit
    # pendente para perder: so houve leitura ate aqui, tanto neste caminho
    # quanto no unico chamador (`_debounce_then_forward`).
    conversation_id = conversation.id
    db.close()

    partes, silencio = await _fetch_agent_parts(agent_url, payload, conversation_id)

    # AUDIT-2026-08-F2: silencio DELIBERADO da Bia (portao de emoji) nao e
    # degradacao. Sai daqui sem enviar nada e sem marcar falha — tratar como
    # falha poria a conversa na fila humana e gravaria ERROR por um evento
    # perfeitamente normal (o cliente que so reagiu com um emoji).
    if silencio:
        return

    # AUDIT-2026-08-WF2 (D1) — RECARREGA depois da espera, e usa o que voltou.
    #
    # Passaram-se ate 4 minutos com a sessao fechada: um atendente pode ter
    # assumido, respondido ou encerrado a conversa. O objeto lido antes do await
    # esta DETACHED e com valores velhos; escrever por cima dele aplicaria
    # decisao vencida — em especial no ramo de falha da Bia (`not partes`), que
    # decide pela `primeira_resposta_humana_at` se a conversa volta para a fila
    # de espera.
    conversation = db.query(Conversation).filter(
        Conversation.id == conversation_id
    ).first()
    if conversation is None:
        logger.error(
            f"Conversa {conversation_id} desapareceu durante a chamada ao agente: "
            f"resposta da Bia descartada, cliente sem resposta"
        )
        return

    # CONV-BIA-FILA-01 (D5) — A BIA NAO FALA POR CIMA DA VENDEDORA.
    #
    # A Bia continua ligada na fila humana, entao a vendedora pode clicar em
    # "Desativar Bot" (ou assumir a conversa) enquanto a chamada ao agente esta em
    # voo — e ela dura ate AGENT_TIMEOUT.read (240s). A resposta que volta depois
    # disso pertence a uma decisao vencida: envia-la seria a Bia atropelando a
    # humana, e a falha degradada idem (ela poria a conversa na fila por cima da
    # decisao da vendedora). Descarta TUDO, sem tocar em nenhum campo e sem
    # commit — o que a vendedora decidiu vale.
    #
    # A mesma regra vale quando a conversa foi ENCERRADA durante a espera: encerrar nao
    # mexe em `is_bot_active`, entao a Bia ainda parece ligada, mas responder (ou tratar a
    # falha, que ainda poria a conversa na fila) num atendimento fechado e falar por cima
    # da decisao de quem o encerrou.
    if not conversation.is_bot_active or conversation.status == "encerrada":
        motivo = "Bia desligada" if not conversation.is_bot_active else "Conversa encerrada"
        logger.info(
            f"{motivo} durante a chamada ao agente na conversa {conversation_id}: "
            f"resposta descartada"
        )
        return

    # BIA-RESILIENCIA-01 (F13) — FALHA DA BIA: NADA vai ao cliente, a conversa vai
    # para a fila.
    #
    # `partes` vazio a esta altura e falha real — timeout, HTTP != 200, corpo
    # invalido ou `resposta` vazia (o silencio deliberado ja saiu acima). Ate aqui o
    # Conversas respondia com uma frase fixa de instabilidade; o dono proibiu
    # qualquer texto com cara de erro chegando ao cliente. Agora nada e enviado e
    # nenhuma outbound e gravada: quem alcanca o cliente e um humano, pela fila
    # abaixo, avisado pelo ERROR no log. Preview e unread tambem ficam como estao —
    # ninguem respondeu, entao a mensagem do cliente segue como nao lida.
    #
    # AUDIT-2026-08-WA — a falha da Bia manda a conversa para a fila.
    #
    # Ate aqui esta funcao nao tocava estado operacional em hipotese alguma,
    # com a justificativa de que "uma falha da Bia nao move a conversa de
    # fila". O efeito real era o oposto do pretendido: a conversa ficava em
    # ATENDIMENTOS BIA com `is_bot_active=True` e NENHUM humano a via. O
    # cliente escrevia, recebia o aviso de instabilidade pedindo os dados de
    # novo, escrevia de novo, e o ciclo se repetia — o "loop do repita sua
    # mensagem" que a operacao relatou.
    #
    # Falha da Bia significa que o agente falhou ou devolveu saida bloqueada. Um
    # cliente sem resposta da automacao PRECISA alcancar um humano, e a fila e
    # exatamente o lugar de quem espera por um. `keep_queue_position=True`
    # torna isto idempotente: falhas repetidas nao empurram a conversa para o
    # fim da fila.
    #
    # Nao atribuimos atendente NOVO aqui de proposito: isto e uma excecao, nao um
    # handoff de triagem concluida. Sem dono, ela entra na fila sem dono e
    # qualquer atendente pode assumir.
    # CONV-BIA-FILA-01: quem JA era dono continua. Com a Bia ligada na fila a
    # conversa pode ja ter atendente, e passar `None` aqui o zeraria por causa de
    # uma falha da automacao.
    #
    # Conversa que um humano JA atendeu (`primeira_resposta_humana_at`) nao volta
    # para a fila: nesse caso so o ERROR registra a falha.
    if not partes:
        na_fila = not conversation.primeira_resposta_humana_at
        if na_fila:
            aplicar_estado_humano(conversation, conversation.atendente_id, keep_queue_position=True)
            db.commit()
        destino = (
            "conversa movida para a FILA DE ESPERA humana (bot desligado)" if na_fila
            else "conversa NAO movida para a fila (ja houve resposta humana)"
        )
        # Nunca telefone nem texto do cliente: so o id da conversa.
        logger.error(
            f"Bia degradada na conversa {conversation_id} — NENHUMA mensagem enviada "
            f"ao cliente; {destino}"
        )
        return

    # CONV-08b: cada parte e persistida com status fiel ao envio;
    # preview/unread so mudam se ao menos uma parte foi aceita.
    last_ok_part = None
    for i, parte in enumerate(partes):
        # Send each part as a separate WhatsApp message
        wa_response = await whatsapp.send_text_message(conversation.whatsapp, parte, db)

        # Small delay between messages for natural feel
        if i < len(partes) - 1:
            await asyncio.sleep(1.2)

        # Save each part as outbound message (status real)
        agent_msg = record_outbound_message(
            db, conversation, parte, "text", wa_response,
            update_preview=False, commit=False,
        )
        # AUDIT-2026-08-W1D (F3): em development o envio simulado tambem "passou"
        # — nao e falha. Nao aceitar 'simulated' aqui faria todo dev ver o log de
        # "cliente sem resposta" a cada resposta da Bia.
        if agent_msg.status in NOT_FAILED_STATUSES:
            last_ok_part = parte

    # Update conversation preview only with the last SENT part.
    if last_ok_part is not None:
        conversation.ultimo_msg = last_ok_part[:200]
        conversation.unread_count = 0

    db.commit()

    logger.info(f"Resposta da Bia ({len(partes)} msgs) para {conversation.whatsapp}")
