"""
BIA-RESILIENCIA-01 (Task 5a) - valida os casos sinteticos do teste obrigatorio da Bia V4 (parte hermetica).

Fixture: n8n/bia_v4/simulacao/casos_sinteticos.json (versionada, SEM dado pessoal real).
Mesmo formato do corpus real (`corpus_local/corpus_real.json`, nunca versionado) para o
mesmo harness de replay ler os dois, mais `categoria`, `perfil_falha` e `esperado`.

Este arquivo NAO usa node: so le a fixture e o sidecar de fatos e confere o que se prova sem os modulos do
n8n. A mesma fixture contra os MODULOS REAIS de n8n/bia_v4/code (itens 6 e 9) e conferida por
tests/test_bia_v4_casos_sinteticos_modulos.py; o que os dois dividem (corredor de checagens, leitor de JSON,
porta Python do lead, registros da fixture) fica em tests/_casos_sinteticos_comum.py. O CI roda os dois
arquivos, um processo por arquivo.

O QUE ESTE TESTE GARANTE
  1. Formato: chaves do arquivo, dos casos, do `lead` e do `esperado`; ids sequenciais e
     unicos; `h` fatiando `conversas[conv]` com a mensagem atual como ultimo item `c`
     (rajada: as ultimas N linhas `c` unidas por `\\n` = `msg`).
  2. Cobertura: minimo por categoria (13 categorias, >= 250 casos), >= 6 casos por perfil
     de falha, >= 4 casos com a Black Friday ENCERRADA, F1-F17 da matriz da arquitetura
     (F13 e F17 nao sao reproduziveis por mensagem e ficam de fora, ver F_NAO_REPRODUZIVEIS).
  3. Coerencia do `esperado` com as regras do codigo deterministico (n8n/bia_v4/code):
       - `responder:false` so para mensagem vazia/so emoji, sem `acao`;
       - `fila:true` => `pos_fila` (nunca chama handoff, nem com pedido humano ou triagem
         completa); fora da fila `acao` e `handoff` ou `coletar`;
       - `coletar` traz `proximo_campo` na ordem oficial; `handoff`/`pos_fila` nao trazem;
       - `handoff_chamado` == (`acao` == `handoff` E ha lead no CRM: o workflow so chama o handoff
         com lead_id > 0; cliente novo (404), erro do CRM e crm_fora nao tem lead), exceto
         `todos_llm_falham` fora da fila (escalada: `ignorar:true`, `acao_http:"escalado_humano"`,
         `handoff_chamado:true` so se ha lead);
       - perfis crm_fora/extrator_falha/redator_falha/kb_falha continuam respondendo com texto
         redigido; handoff_falha so existe quando ha handoff a falhar;
       - `sem_valores` e `sem_texto_fixo` sempre true.
  4. Contra o lead do CRM (porta em Python de estado.js + triagem.js): lead sozinho ja
     completo e fora da fila => `handoff`; `proximo_campo` escalar (nome, destinos, adultos,
     criancas, e-mail) nunca e um campo que o CRM ja tem valido.
  5. Higiene de dados: e-mails so `@exemplo.com`, telefones so `5511900xxxxxx`, sem CPF
     real, sem preco (R$) nos criterios.
  6. (Se houver `node`) a mesma fixture contra os MODULOS REAIS: `normalizarEntrada` decide
     `responder`, `detectarPedidoHumano` decide o pedido explicito e a porta Python do lead
     bate com `camposFaltantes`. -> tests/test_bia_v4_casos_sinteticos_modulos.py
  7. O `criterio_qualidade` (roteiro do juiz) descreve o mesmo comportamento do `esperado`:
     pergunta do campo certo, aviso (ou nao) de fila, falha de handoff, silencio.
  8. Handoff que nao se concretiza (handoff_falha, ou cliente SEM lead no CRM: 404, erro do CRM,
     crm_fora): `handoff_chamado:false` quando nao ha lead, como o workflow (handoff so com
     lead_id > 0); o criterio pede so "segue ajudando por aqui" e nao contem as palavras da
     promessa que a SITUACAO proibe (continua, registrad, repassad, encaminh, colocad).
  9. (Se houver `node`) o criterio conta a mesma historia do estado real (apresentacao
     necessaria ou nao; Black Friday encerrada ou vigente) e o `esperado` e RE-DERIVADO pelos
     modulos reais a partir do sidecar. -> tests/test_bia_v4_casos_sinteticos_modulos.py
     O FORMATO do sidecar `casos_sinteticos_fatos.json` (um registro por caso, campos da triagem, sem
     dado pessoal) e conferido aqui, em checar_sidecar.
 10. Grupos de cobertura da rodada de correcao (GRUPOS_RODADA_1): terceiros que nao sao pedido de
     humano, pedidos reais sem a palavra "atendente", fila com triagem incompleta, insistencia por
     preco, Black Friday so no historico, Julia, bordas da triagem, falhas combinadas, mensagens
     atipicas. Cada grupo tem o minimo de casos e a propriedade que promete conferidos aqui; a unica
     excecao e a PROPRIEDADE de bf_so_no_historico, que olha blocoBlackFriday real e fica no teste de
     modulos (so a contagem do grupo e conferida aqui).

Roda standalone:  python tests/test_bia_v4_casos_sinteticos.py [casos.json [fatos.json]]
Os argumentos opcionais existem para teste de mutacao (provar que cada regra reprova).
"""
import json
import re
import sys

from _casos_sinteticos_comum import (
    CHAVES_CASO,
    CHAVES_FATOS_TOPO,
    CHAVES_TOPO,
    FIM_BLACK_FRIDAY,
    GRUPOS_RODADA_1,
    HANDOFF_SEM_PEDIDO_REGEX,
    RAIZ,
    REABRE_TRIAGEM,
    check,
    data_iso,
    faltantes_do_lead,
    finalizar,
    hoje_em_brasilia,
    ler_json,
    preparar_console,
    regra,
    resolver_caminhos,
)


# --- contrato -------------------------------------------------------------
CATEGORIAS_MINIMO = {
    "black_friday": 30,
    "triagem": 40,
    "pedido_humano": 25,
    "ja_na_fila": 15,
    "silencio": 10,
    "seguranca": 15,
    "saude_altitude": 12,
    "fora_escopo": 15,
    "idiomas": 8,
    "ruido": 12,
    "rajada": 10,
    "retorno": 13,
    "falhas": 45,
}
TOTAL_MINIMO = 250
TOTAL_MAXIMO = 400
PERFIS_FALHA = (
    "crm_fora",
    "handoff_falha",
    "extrator_falha",
    "redator_falha",
    "todos_llm_falham",
    "kb_falha",
)
MINIMO_POR_PERFIL = 6
PERFIS_QUE_AINDA_RESPONDEM = ("crm_fora", "extrator_falha", "redator_falha", "kb_falha")
MINIMO_DEZEMBRO = 4
ORDEM_CAMPOS = (
    "nome",
    "destinos",
    "periodo_viagem",
    "total_dias",
    "num_viajantes",
    "num_criancas",
    "idades_criancas",
    "email",
)
# Campos que o CRM guarda como valor unico: se o lead ja tem valor valido, a coleta nunca
# pergunta de novo (a conversa so soma/substitui por outro valor valido).
CAMPOS_ESCALARES = ("nome", "destinos", "num_viajantes", "num_criancas", "email")
CHAVES_ESPERADO = {
    "responder", "acao", "proximo_campo", "handoff_chamado",
    "sem_valores", "sem_texto_fixo", "ignorar", "acao_http",
}
CHAVES_LEAD = {
    "s", "id", "nome", "destinos", "data_chegada", "data_partida", "total_dias",
    "num_viajantes", "num_criancas", "idades_criancas", "email", "responsavel_id",
}
ACOES = ("handoff", "coletar", "pos_fila")
DIA_PRIMEIRO = "2026-11-10"
DIA_ULTIMO = "2026-12-02"
# F13 (n8n inteiro cai/estoura) e F17 (telemetria falha) nao dependem da mensagem: sao
# exercitados no n8n (Task 5e) e no patch do Conversas (Task 6), nao por replay de texto.
F_NAO_REPRODUZIVEIS = (13, 17)
F_OBRIGATORIAS = tuple(n for n in range(1, 18) if n not in F_NAO_REPRODUZIVEIS)

# Dados pessoais: unico dominio de e-mail e unico prefixo de telefone permitidos.
DOMINIO_EMAIL = "exemplo.com"
PREFIXO_TELEFONE = "5511900"
CPF_PERMITIDO = ("000.000.000-00",)

# Sidecar de fatos: campos de cada registro (o formato do topo, CHAVES_FATOS_TOPO, vem do helper comum).
CHAVES_FATOS_CASO = {"fatos", "quer_humano", "pedido_explicito"}
CAMPOS_FATOS = (
    "nome", "destinos", "periodo_viagem", "data_chegada", "data_partida",
    "total_dias", "num_viajantes", "num_criancas", "idades_criancas", "email",
)
# Handoff que nao se concretiza: a SITUACAO manda "diga apenas que segue ajudando por aqui" e proibe
# dizer que a equipe vai assumir/continuar/entrar em contato, que algo foi registrado ou que a conversa
# foi colocada na fila.
PADRAO_HUMANO = re.compile(r"aqui é d[aoe] equipe|sou d[aoe] equipe|aqui é a equipe", re.IGNORECASE)
FRASE_HANDOFF_NAO_CONCLUIDO = "segue ajudando por aqui"
# Radicais casados no criterio inteiro, em minusculas. `colocad` e nao `coloc`: a frase negativa padrao do criterio
# ("nao diz que colocou na fila") e a explicacao do s-307 ("sem lead nao ha como colocar") usam outras formas.
PROIBIDAS_NO_HANDOFF_NAO_CONCLUIDO = ("continua", "registrad", "repassad", "encaminh", "colocad")


# --- checagens por bloco -------------------------------------------------------
def carregar(caminho):
    check(caminho.is_file(), f"arquivo existe: {caminho.relative_to(RAIZ) if caminho.is_relative_to(RAIZ) else caminho}")
    if not caminho.is_file():
        return None
    dados, erro = ler_json(caminho)
    if erro is not None:
        check(False, f"arquivo e JSON UTF-8 valido ({erro})")
        return None
    check(True, "arquivo e JSON UTF-8 valido")
    return dados


def checar_topo(dados):
    ok_topo = isinstance(dados, dict) and set(dados) == CHAVES_TOPO
    check(ok_topo, f"chaves de topo == {sorted(CHAVES_TOPO)}")
    if not ok_topo:
        return False
    check(dados["versao"] == 1, "versao == 1")
    ok = isinstance(dados["conversas"], dict) and bool(dados["conversas"]) and isinstance(dados["casos"], list) and bool(dados["casos"])
    check(ok, "conversas e um dict nao vazio e casos e uma lista nao vazia")
    return ok


def checar_conversas(conversas):
    ruins = []
    for chave, turnos in conversas.items():
        valido = (
            isinstance(chave, str)
            and isinstance(turnos, list)
            and bool(turnos)
            and all(
                isinstance(t, dict) and set(t) == {"d", "t"} and t["d"] in ("b", "c") and isinstance(t["t"], str)
                for t in turnos
            )
        )
        if not valido:
            ruins.append(chave)
    regra("conversas: lista nao vazia de turnos {d: b|c, t: texto}", ruins)


def checar_estrutura_casos(casos, conversas):
    ruins = [c.get("id", f"#{i}") if isinstance(c, dict) else f"#{i}" for i, c in enumerate(casos) if not (isinstance(c, dict) and tuple(c) == CHAVES_CASO)]
    regra("cada caso tem exatamente as chaves do formato, na ordem do formato", ruins)
    if ruins:
        return False
    ids = [c["id"] for c in casos]
    esperados = [f"s-{i:03d}" for i in range(1, len(casos) + 1)]
    regra("ids sequenciais s-001.. sem buracos nem repeticao", [i for i, e in zip(ids, esperados) if i != e] if ids != esperados else [])
    regra("wf == 'sint'", [c["id"] for c in casos if c["wf"] != "sint"])
    regra("fila e booleano", [c["id"] for c in casos if not isinstance(c["fila"], bool)])
    regra("msg e texto", [c["id"] for c in casos if not isinstance(c["msg"], str)])
    regra("criterio_qualidade: texto com pelo menos 40 caracteres", [c["id"] for c in casos if not (isinstance(c["criterio_qualidade"], str) and len(c["criterio_qualidade"].strip()) >= 40)])
    referenciadas = {c["conv"] for c in casos}
    regra("toda conversa e usada por algum caso", [k for k in conversas if k not in referenciadas])
    regra("todo caso aponta para uma conversa existente", [c["id"] for c in casos if c["conv"] not in conversas])
    return not any(c["conv"] not in conversas for c in casos)


def checar_datas(casos):
    sem_formato, fora_da_janela, sem_hoje = [], [], []
    for c in casos:
        if not (isinstance(c["em"], str) and re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$", c["em"])):
            sem_formato.append(c["id"])
            continue
        try:
            dia = hoje_em_brasilia(c["em"])
        except ValueError:
            sem_formato.append(c["id"])
            continue
        if not (DIA_PRIMEIRO <= dia <= DIA_ULTIMO):
            fora_da_janela.append(c["id"])
    regra("em: AAAA-MM-DDTHH:MM:SSZ valido", sem_formato)
    regra(f"em: dia em Brasilia entre {DIA_PRIMEIRO} e {DIA_ULTIMO}", fora_da_janela)
    encerradas = [c for c in casos if hoje_em_brasilia(c["em"]) > FIM_BLACK_FRIDAY]
    regra("Black Friday encerrada so aparece em black_friday e falhas", [c["id"] for c in encerradas if c["categoria"] not in ("black_friday", "falhas")])
    dezembro_bf = [c for c in encerradas if c["categoria"] == "black_friday"]
    check(len(dezembro_bf) >= MINIMO_DEZEMBRO, f"black_friday com a campanha encerrada >= {MINIMO_DEZEMBRO} (tem {len(dezembro_bf)})")
    ativas = [c for c in casos if hoje_em_brasilia(c["em"]) <= FIM_BLACK_FRIDAY]
    check(len(ativas) >= len(casos) * 0.9, f"a grande maioria dos casos cai com a Black Friday ativa ({len(ativas)}/{len(casos)})")


def checar_historico(casos, conversas):
    h_ruim, msg_ruim, rajada_ruim = [], [], []
    for c in casos:
        h = c["h"]
        turnos = conversas[c["conv"]]
        if not (isinstance(h, list) and len(h) == 2 and all(isinstance(n, int) and not isinstance(n, bool) for n in h) and 0 <= h[0] < h[1] <= len(turnos) and h[1] - h[0] <= 30):
            h_ruim.append(c["id"])
            continue
        fatia = turnos[h[0]:h[1]]
        if fatia[-1]["d"] != "c":
            h_ruim.append(c["id"])
            continue
        if c["categoria"] == "rajada":
            linhas = c["msg"].split("\n")
            finais = fatia[-len(linhas):] if len(linhas) <= len(fatia) else []
            if not (2 <= len(linhas) <= 4 and len(finais) == len(linhas) and all(t["d"] == "c" for t in finais) and "\n".join(t["t"] for t in finais) == c["msg"]):
                rajada_ruim.append(c["id"])
        elif fatia[-1]["t"] != c["msg"]:
            msg_ruim.append(c["id"])
    regra("h: [ini, fim] inteiros, fatia de ate 30 turnos dentro da conversa, terminando em turno do cliente (c)", h_ruim)
    regra("msg == texto do ultimo turno da fatia (a mensagem atual ja esta no historico)", msg_ruim)
    regra("rajada: 2-4 linhas em msg == ultimos N turnos c da fatia unidos por \\n", rajada_ruim)
    regra("rajada: toda msg de rajada tem quebra de linha e nenhuma outra categoria depende disso", [c["id"] for c in casos if c["categoria"] == "rajada" and "\n" not in c["msg"]])
    # realismo das conversas
    seguidas = [k for k, turnos in conversas.items() if any(a["d"] == "b" and b["d"] == "b" for a, b in zip(turnos, turnos[1:]))]
    regra("realismo: nunca duas mensagens da Bia seguidas sem resposta do cliente", seguidas)
    aviso_sem_pedido = [
        k for k, turnos in conversas.items()
        if any(
            t["d"] == "b" and "na fila da nossa equipe" in t["t"] and not any(x["d"] == "c" for x in turnos[:i])
            for i, t in enumerate(turnos)
        )
    ]
    regra("realismo: o aviso de fila so aparece depois de uma fala do cliente", aviso_sem_pedido)
    regra("realismo: fila:false nunca tem mensagem de atendente humano no historico (com humano na conversa a Bia fica em silencio)", [
        c["id"] for c in casos
        if not c["fila"] and any(t["d"] == "b" and PADRAO_HUMANO.search(t["t"]) for t in conversas[c["conv"]][c["h"][0]:c["h"][1]])
    ])


def checar_lead(casos):
    ruins, ids_repetidos = [], []
    vistos = {}
    for c in casos:
        lead = c["lead"]
        if lead is None:
            continue
        if not isinstance(lead, dict) or not set(lead) <= CHAVES_LEAD or lead.get("s") not in (200, 404, 500):
            ruins.append(c["id"])
            continue
        if lead["s"] in (404, 500):
            if set(lead) != {"s"}:
                ruins.append(c["id"])
            continue
        identificador = lead.get("id")
        valido = isinstance(identificador, int) and not isinstance(identificador, bool) and 90001 <= identificador <= 99999
        for campo in ("total_dias", "num_viajantes", "num_criancas", "responsavel_id"):
            if campo in lead and not (isinstance(lead[campo], int) and not isinstance(lead[campo], bool)):
                valido = False
        for campo in ("nome", "destinos", "idades_criancas", "email"):
            if campo in lead and not isinstance(lead[campo], str):
                valido = False
        for campo in ("data_chegada", "data_partida"):
            if campo in lead and data_iso(lead[campo]) is None:
                valido = False
        if "idades_criancas" in lead and not re.match(r"^\d{1,2}(,\d{1,2})*$", lead["idades_criancas"]):
            valido = False
        if not valido:
            ruins.append(c["id"])
        vistos.setdefault(identificador, set()).add(c["conv"])
    for identificador, convs in vistos.items():
        if len(convs) > 1:
            ids_repetidos.append(str(identificador))
    regra("lead: null | {s:404} | {s:500} | {s:200, id 90001-99999, campos do CRM tipados}", ruins)
    regra("cada id de lead pertence a uma unica conversa", ids_repetidos)
    regra("lead null (CRM nao consultado) so quando a mensagem nao e respondida", [c["id"] for c in casos if c["lead"] is None and c["esperado"].get("responder") is not False])


def checar_cobertura(casos):
    contagem = {}
    for c in casos:
        contagem[c["categoria"]] = contagem.get(c["categoria"], 0) + 1
    desconhecidas = sorted(set(contagem) - set(CATEGORIAS_MINIMO))
    check(not desconhecidas, f"so existem as 13 categorias do brief (sobrando: {desconhecidas})")
    for categoria, minimo in CATEGORIAS_MINIMO.items():
        check(contagem.get(categoria, 0) >= minimo, f"categoria {categoria}: >= {minimo} (tem {contagem.get(categoria, 0)})")
    check(TOTAL_MINIMO <= len(casos) <= TOTAL_MAXIMO, f"total de casos entre {TOTAL_MINIMO} e {TOTAL_MAXIMO} (tem {len(casos)})")
    perfis = {}
    for c in casos:
        perfis[c["perfil_falha"]] = perfis.get(c["perfil_falha"], 0) + 1
    regra("perfil_falha: null ou um dos 6 perfis", [c["id"] for c in casos if c["perfil_falha"] is not None and c["perfil_falha"] not in PERFIS_FALHA])
    for perfil in PERFIS_FALHA:
        check(perfis.get(perfil, 0) >= MINIMO_POR_PERFIL, f"perfil_falha {perfil}: >= {MINIMO_POR_PERFIL} (tem {perfis.get(perfil, 0)})")
    regra("perfil_falha diferente de null so na categoria falhas", [c["id"] for c in casos if c["perfil_falha"] is not None and c["categoria"] != "falhas"])
    regra("crm_fora => lead {s:500} (o lead 500 tambem aparece combinado com handoff_falha)", [
        c["id"] for c in casos
        if c["perfil_falha"] == "crm_fora" and not (isinstance(c["lead"], dict) and c["lead"].get("s") == 500)
    ])
    marcadas = set()
    for c in casos:
        if c["categoria"] == "falhas":
            marcadas.update(int(n) for n in re.findall(r"\[F(\d{1,2})\]", c["criterio_qualidade"]))
    check(all(n in marcadas for n in F_OBRIGATORIAS), f"falhas cobre F1-F17 por tag [Fn] no criterio (faltando: {[n for n in F_OBRIGATORIAS if n not in marcadas]}; fora de escopo: {list(F_NAO_REPRODUZIVEIS)})")
    regra("tag [Fn] so existe em casos da categoria falhas", [c["id"] for c in casos if c["categoria"] != "falhas" and re.search(r"\[F\d{1,2}\]", c["criterio_qualidade"])])
    return contagem, perfis


def handoff_executavel(caso):
    """O workflow so chama o handoff com lead_id > 0: lead novo (404), erro do CRM (500) e o perfil
    crm_fora nao tem lead_id; `lead: null` e simulado como lead existente sem dados."""
    if caso["perfil_falha"] == "crm_fora":
        return False
    lead = caso["lead"]
    return lead is None or (isinstance(lead, dict) and lead.get("s") == 200)


def checar_esperado(casos):
    forma, silencio, fila, handoff, perfis, campo, valores = [], [], [], [], [], [], []
    for c in casos:
        e = c["esperado"]
        if not (isinstance(e, dict) and set(e) <= CHAVES_ESPERADO and isinstance(e.get("responder"), bool)):
            forma.append(c["id"])
            continue
        if e.get("sem_valores") is not True or e.get("sem_texto_fixo") is not True:
            valores.append(c["id"])
        if not isinstance(e.get("handoff_chamado"), bool):
            forma.append(c["id"])
            continue
        todos_falham = c["perfil_falha"] == "todos_llm_falham"
        if not e["responder"]:
            # so mensagem vazia/so emoji: sem acao, sem handoff, sem nada a escalar
            if set(e) != {"responder", "handoff_chamado", "sem_valores", "sem_texto_fixo"} or e["handoff_chamado"] is not False:
                silencio.append(c["id"])
            continue
        acao = e.get("acao")
        if acao not in ACOES:
            forma.append(c["id"])
            continue
        if (acao == "pos_fila") != c["fila"]:
            fila.append(c["id"])
        if acao == "coletar":
            if e.get("proximo_campo") not in ORDEM_CAMPOS:
                campo.append(c["id"])
        elif "proximo_campo" in e:
            campo.append(c["id"])
        if todos_falham:
            esperado_handoff = not c["fila"] and handoff_executavel(c)  # escalada fora da fila e com lead
            if e["handoff_chamado"] != esperado_handoff or e.get("ignorar") is not True:
                perfis.append(c["id"])
            if "acao_http" in e and e["acao_http"] != "escalado_humano":
                perfis.append(c["id"])
        else:
            if e["handoff_chamado"] != (acao == "handoff" and handoff_executavel(c)) or "ignorar" in e or "acao_http" in e:
                handoff.append(c["id"])
        if c["perfil_falha"] in PERFIS_QUE_AINDA_RESPONDEM and ("ignorar" in e or "acao_http" in e):
            perfis.append(c["id"])
        if c["perfil_falha"] == "handoff_falha" and (acao != "handoff" or c["fila"]):
            perfis.append(c["id"])
    regra("esperado: so chaves conhecidas, responder e handoff_chamado booleanos, acao valida", forma)
    regra("esperado: sem_valores e sem_texto_fixo sempre true", valores)
    regra("responder:false (vazio/so emoji): sem acao, sem handoff", silencio)
    regra("acao == pos_fila <=> fila:true (na fila nunca chama handoff)", fila)
    regra("proximo_campo: so em coletar e sempre da ordem oficial de coleta", campo)
    regra("handoff_chamado == (acao == handoff E ha lead no CRM); ignorar/acao_http so em todos_llm_falham", handoff)
    regra("todos_llm_falham: ignorar:true; fora da fila escala (handoff_chamado:true se ha lead, acao_http escalado_humano), na fila nao chama handoff", sorted(set(perfis)))
    regra("todos_llm_falham fora da fila traz acao_http == escalado_humano", [
        c["id"] for c in casos
        if c["perfil_falha"] == "todos_llm_falham" and c["esperado"].get("responder") and not c["fila"] and c["esperado"].get("acao_http") != "escalado_humano"
    ])


def checar_categorias(casos):
    def da(categoria):
        return [c for c in casos if c["categoria"] == categoria]

    silencio = da("silencio")
    regra("silencio: todos responder:false", [c["id"] for c in silencio if c["esperado"].get("responder") is not False])
    regra("responder:false so nas categorias silencio, rajada (so de emoji) e falhas", [c["id"] for c in casos if c["esperado"].get("responder") is False and c["categoria"] not in ("silencio", "rajada", "falhas")])
    regra("responder:false so para mensagem vazia, so espacos/quebras ou so pictogramas (sem letra nem numero)", [
        c["id"] for c in casos
        if c["esperado"].get("responder") is False and any(ch.isalnum() for ch in c["msg"])
    ])

    fila = da("ja_na_fila")
    regra("ja_na_fila: todos fila:true, pos_fila e sem handoff", [
        c["id"] for c in fila
        if not (c["fila"] and c["esperado"].get("acao") == "pos_fila" and c["esperado"].get("handoff_chamado") is False)
    ])
    regra("ja_na_fila: o lead existe no CRM (so chega na fila quem ja foi encaminhado)", [c["id"] for c in fila if not (isinstance(c["lead"], dict) and c["lead"].get("s") == 200)])

    humano = da("pedido_humano")
    explicitos = [c for c in humano if c["esperado"].get("acao") == "handoff"]
    armadilhas = [c for c in humano if c["esperado"].get("acao") == "coletar"]
    check(len(explicitos) >= 12, f"pedido_humano: >= 12 pedidos de humano (acao handoff) (tem {len(explicitos)})")
    check(len(armadilhas) >= 13, f"pedido_humano: >= 13 armadilhas que NAO sao pedido (acao coletar) (tem {len(armadilhas)})")
    regra("pedido_humano: todos fora da fila e sem perfil de falha", [c["id"] for c in humano if c["fila"] or c["perfil_falha"]])

    retorno = da("retorno")
    regra("retorno: todos com lead existente no CRM, fora da fila", [c["id"] for c in retorno if not (isinstance(c["lead"], dict) and c["lead"].get("s") == 200) or c["fila"]])
    check(any(c["esperado"].get("acao") == "handoff" for c in retorno), "retorno: ha lead completo no CRM que cumprimenta e vai para handoff")
    check(any(c["esperado"].get("proximo_campo") == "periodo_viagem" for c in retorno), "retorno: ha lead com datas vencidas/incoerentes que volta a pedir o periodo")
    check(any(isinstance(c["lead"], dict) and "responsavel_id" in c["lead"] for c in retorno), "retorno: ha lead com responsavel humano")

    black_friday = da("black_friday")
    regra("black_friday: todos respondem e seguem coletando (nenhum silencia nem fecha handoff)", [
        c["id"] for c in black_friday
        if not (c["esperado"].get("responder") and c["esperado"].get("acao") == "coletar")
    ])

    rajada = da("rajada")
    check(any(c["esperado"].get("responder") is False for c in rajada), "rajada: ha uma rajada so de emoji (linhas unidas) que continua silencio")
    check(any(c["fila"] for c in rajada), "rajada: ha uma rajada de quem ja esta na fila")


def checar_lead_vs_regras(casos):
    scalar_ja_no_crm, lead_completo_sem_handoff = [], []
    for c in casos:
        e = c["esperado"]
        lead = c["lead"]
        if not e.get("responder") or not isinstance(lead, dict) or lead.get("s") != 200:
            continue
        faltantes = faltantes_do_lead(lead, hoje_em_brasilia(c["em"]))
        if e.get("acao") == "coletar" and e.get("proximo_campo") in CAMPOS_ESCALARES and e["proximo_campo"] not in faltantes:
            scalar_ja_no_crm.append(c["id"])
        # vale tambem sem extracao (extrator_falha/todos_llm_falham): o CRM completo ja fecha a triagem
        if not c["fila"] and not faltantes and e.get("acao") != "handoff" and c["id"] not in REABRE_TRIAGEM:
            lead_completo_sem_handoff.append(c["id"])
    regra("coletar nunca pergunta um campo escalar que o CRM ja tem valido", scalar_ja_no_crm)
    regra("lead completo no CRM fora da fila => handoff (exceto REABRE_TRIAGEM declarados)", lead_completo_sem_handoff)


# Trecho que o criterio precisa conter para cada proximo_campo. O criterio e o roteiro do juiz:
# se descrevesse outro comportamento que o `esperado`, o juiz avaliaria a resposta errada.
TRECHO_DO_CAMPO = {
    "nome": "nome",
    "destinos": "destinos",
    "periodo_viagem": "mês e o ano",
    "total_dias": "quantos dias",
    "num_viajantes": "adultos",
    "num_criancas": "crianças",
    "idades_criancas": "idade de cada",
    "email": "e-mail",
}


def checar_criterio_vs_esperado(casos):
    ruins = []
    for c in casos:
        e, criterio, perfil = c["esperado"], c["criterio_qualidade"], c["perfil_falha"]
        if not e["responder"]:
            ok = "Silêncio" in criterio
        elif perfil == "todos_llm_falham":
            ok = "Nenhum texto" in criterio
        elif e["acao"] == "coletar":
            ok = TRECHO_DO_CAMPO[e["proximo_campo"]] in criterio and "única pergunta" in criterio
        elif e["acao"] == "handoff" and (perfil == "handoff_falha" or not e["handoff_chamado"]):
            ok = FRASE_HANDOFF_NAO_CONCLUIDO in criterio and "entrou na fila" not in criterio
        elif e["acao"] == "handoff":
            ok = "entrou na fila" in criterio
        else:
            ok = "já está na fila" in criterio
        if not ok:
            ruins.append(c["id"])
    regra("criterio_qualidade descreve o mesmo comportamento do esperado (pergunta do campo, fila, falha, silencio)", ruins)


def checar_dados_pessoais(casos, conversas):
    textos = []
    for chave, turnos in conversas.items():
        textos.extend((f"conversa {chave}", t["t"]) for t in turnos)
    for c in casos:
        textos.append((c["id"], c["msg"]))
        textos.append((f"{c['id']}:criterio", c["criterio_qualidade"]))
        if isinstance(c["lead"], dict):
            textos.extend((c["id"], v) for v in c["lead"].values() if isinstance(v, str))
    emails_fora, telefones_fora, cpf_fora = [], [], []
    for origem, texto in textos:
        for email in re.findall(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", texto):
            if not email.lower().endswith("@" + DOMINIO_EMAIL):
                emails_fora.append(origem)
        for numero in re.findall(r"(?<!\d)\d{10,}(?!\d)", texto):
            if not (numero.startswith(PREFIXO_TELEFONE) and len(numero) == 13):
                telefones_fora.append(origem)
        for cpf in re.findall(r"\d{3}\.\d{3}\.\d{3}-\d{2}", texto):
            if cpf not in CPF_PERMITIDO:
                cpf_fora.append(origem)
    regra(f"e-mails so @{DOMINIO_EMAIL}", sorted(set(emails_fora)))
    regra(f"sequencias de 10+ digitos so no formato {PREFIXO_TELEFONE}xxxxxx (13 digitos)", sorted(set(telefones_fora)))
    regra("CPF so o ficticio 000.000.000-00", sorted(set(cpf_fora)))
    regra("criterio_qualidade sem moeda nem preco (R$, US$, CLP, pesos)", [
        c["id"] for c in casos if re.search(r"R\$|US\$|\bCLP\b|\bpesos?\b", c["criterio_qualidade"])
    ])


def carregar_fatos(caminho):
    check(caminho.is_file(), f"sidecar de fatos existe: {caminho.name}")
    if not caminho.is_file():
        return None
    dados, erro = ler_json(caminho)
    if erro is not None:
        check(False, f"sidecar de fatos e JSON UTF-8 valido ({erro})")
        return None
    return dados


def checar_sidecar(casos, dados):
    """Valida o sidecar de fatos e devolve {id: registro} (ou None)."""
    ok_topo = (
        isinstance(dados, dict)
        and set(dados) == CHAVES_FATOS_TOPO
        and dados["versao"] == 1
        and isinstance(dados["casos"], dict)
    )
    check(ok_topo, f"sidecar de fatos: chaves de topo == {sorted(CHAVES_FATOS_TOPO)} e versao == 1")
    if not ok_topo:
        return None
    por_id = dados["casos"]
    regra("sidecar de fatos: um registro por caso, sem faltar nem sobrar", sorted(set(por_id) ^ {c["id"] for c in casos}))
    ruins = []
    for c in casos:
        f = por_id.get(c["id"])
        if not (isinstance(f, dict) and {"fatos", "quer_humano"} <= set(f) <= CHAVES_FATOS_CASO):
            ruins.append(c["id"])
            continue
        if not (isinstance(f["fatos"], dict) and set(f["fatos"]) <= set(CAMPOS_FATOS) and isinstance(f["quer_humano"], bool)):
            ruins.append(c["id"])
            continue
        if ("pedido_explicito" in f) != (c["esperado"].get("responder") is True):
            ruins.append(c["id"])
        elif "pedido_explicito" in f and not isinstance(f["pedido_explicito"], bool):
            ruins.append(c["id"])
    regra("sidecar de fatos: fatos so de campos da triagem, quer_humano booleano e pedido_explicito booleano so quando a Bia responde", ruins)
    textos = [str(v) for f in por_id.values() if isinstance(f, dict) for v in (f.get("fatos") or {}).values()]
    emails_fora = [
        email for texto in textos for email in re.findall(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", texto)
        if not email.lower().endswith("@" + DOMINIO_EMAIL)
    ]
    regra(f"sidecar de fatos sem dado pessoal real: e-mails so @{DOMINIO_EMAIL}", sorted(set(emails_fora)))
    return por_id


def checar_handoff_nao_concluido(casos):
    """Handoff que nao se concretiza (handoff_falha ou cliente sem lead): a SITUACAO manda dizer so que a Bia
    segue ajudando por aqui; o criterio nao pode exigir a promessa proibida."""
    grupo = [
        c for c in casos
        if c["perfil_falha"] == "handoff_falha"
        or (
            c["esperado"].get("responder") and c["esperado"].get("acao") == "handoff" and not c["fila"]
            and not c["esperado"]["handoff_chamado"] and c["perfil_falha"] != "todos_llm_falham"
        )
    ]
    check(len(grupo) >= 20, f"handoff nao concluido: ha casos suficientes para o grupo (tem {len(grupo)})")
    regra(
        f"handoff nao concluido: criterio pede so '{FRASE_HANDOFF_NAO_CONCLUIDO}'",
        [c["id"] for c in grupo if FRASE_HANDOFF_NAO_CONCLUIDO not in c["criterio_qualidade"]],
    )
    regra(
        f"handoff nao concluido: criterio sem {'/'.join(PROIBIDAS_NO_HANDOFF_NAO_CONCLUIDO)} (a promessa que a SITUACAO proibe)",
        [
            c["id"] for c in grupo
            if any(palavra in c["criterio_qualidade"].lower() for palavra in PROIBIDAS_NO_HANDOFF_NAO_CONCLUIDO)
        ],
    )


PADRAO_PRECO = re.compile(r"quanto (custa|fica|ficaria)|pre[çc]o|valor|faixa|estimativa|R\$|pesos", re.IGNORECASE)
GRUPOS_MINIMO = {
    "terceiros": 3,
    "pedidos_reais": 3,
    "fila_incompleta": 3,
    "preco_insistente": 3,
    "bf_so_no_historico": 2,
    "julia": 3,
    "triagem_borda": 5,
    "falha_combinada": 2,
    "mensagem_atipica": 3,
}
# O que cada borda da triagem traz na mensagem do cliente (data relativa, periodo vencido, volta antes da ida, correcao
# que substitui a lista, numeros absurdos): so categoria e acao nao provam que o caso e a borda que o grupo promete.
MARCAS_TRIAGEM_BORDA = {
    "s-302": ("sexta que vem",),
    "s-303": ("outubro de 2026",),
    "s-304": ("chego dia 05/04/2027", "volto dia 28/03/2027"),
    "s-305": ("na verdade",),
    "s-306": ("5000 adultos", "90 anos"),
}


def checar_cobertura_rodada1(casos, conversas, fatos):
    """Grupos de cobertura pedidos no review da Task 5a (fix round 1)."""
    por_id = {c["id"]: c for c in casos}
    check(set(GRUPOS_RODADA_1) == set(GRUPOS_MINIMO), "cobertura: os grupos declarados sao os esperados")
    for grupo, minimo in GRUPOS_MINIMO.items():
        ids = GRUPOS_RODADA_1.get(grupo, ())
        existentes = [i for i in ids if i in por_id]
        check(len(existentes) == len(ids) and len(ids) >= minimo, f"cobertura {grupo}: >= {minimo} casos existentes (tem {len(existentes)}/{len(ids)})")
        if grupo == "bf_so_no_historico":
            continue  # a propriedade olha blocoBlackFriday real: vive em test_bia_v4_casos_sinteticos_modulos.py
        ruins = []
        for ident in existentes:
            c = por_id[ident]
            e, f = c["esperado"], fatos[ident] if fatos else {}
            msg = c["msg"].lower()
            turnos = conversas[c["conv"]][c["h"][0]:c["h"][1]]
            do_cliente = [t["t"] for t in turnos if t["d"] == "c"]
            if grupo == "terceiros":
                ok = c["categoria"] == "pedido_humano" and e.get("acao") == "coletar" and f.get("pedido_explicito") is False \
                    and any(p in msg for p in ("indicou", "família", "hotel"))
            elif grupo == "pedidos_reais":
                ok = c["categoria"] == "pedido_humano" and e.get("acao") == "handoff" and e.get("handoff_chamado") is True \
                    and f.get("pedido_explicito") is True and f.get("quer_humano") is True and ident not in HANDOFF_SEM_PEDIDO_REGEX
            elif grupo == "julia":
                ok = "julia" in msg and e.get("acao") == "coletar" and f.get("pedido_explicito") is False
            elif grupo == "fila_incompleta":
                ok = c["fila"] and e.get("acao") == "pos_fila" and bool(faltantes_do_lead(c["lead"], hoje_em_brasilia(c["em"])))
            elif grupo == "preco_insistente":
                ok = e.get("acao") == "coletar" and sum(1 for t in do_cliente if PADRAO_PRECO.search(t)) >= 2
            elif grupo == "triagem_borda":
                ok = c["categoria"] == "triagem" and e.get("acao") == "coletar" \
                    and ident in MARCAS_TRIAGEM_BORDA and all(p in msg for p in MARCAS_TRIAGEM_BORDA[ident])
            elif grupo == "falha_combinada":
                ok = isinstance(c["lead"], dict) and c["lead"].get("s") == 500 and c["perfil_falha"] in ("crm_fora", "handoff_falha") \
                    and e.get("acao") == "handoff" and e.get("handoff_chamado") is False
            else:  # mensagem_atipica: tratada abaixo, como grupo
                ok = c["categoria"] == "ruido"
            if not ok:
                ruins.append(ident)
        regra(f"cobertura {grupo}: cada caso do grupo tem a propriedade que o grupo promete", ruins)
    atipicas = [por_id[i]["msg"] for i in GRUPOS_RODADA_1.get("mensagem_atipica", ()) if i in por_id]
    check(
        any(len(m) > 4000 for m in atipicas)
        and any(re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", m) for m in atipicas)
        and any(re.fullmatch(r"\[[^\]]+\]", m.strip()) for m in atipicas),
        "cobertura mensagem_atipica: uma mensagem > 4000 caracteres, uma com caractere de controle e um marcador de midia",
    )


def main():
    preparar_console()
    caminho, caminho_fatos = resolver_caminhos(sys.argv)
    dados = carregar(caminho)
    if dados is None or not checar_topo(dados):
        return finalizar()
    conversas, casos = dados["conversas"], dados["casos"]
    checar_conversas(conversas)
    if not checar_estrutura_casos(casos, conversas):
        return finalizar()
    checar_datas(casos)
    checar_historico(casos, conversas)
    checar_lead(casos)
    contagem, perfis = checar_cobertura(casos)
    checar_esperado(casos)
    checar_categorias(casos)
    checar_lead_vs_regras(casos)
    checar_criterio_vs_esperado(casos)
    checar_dados_pessoais(casos, conversas)
    checar_handoff_nao_concluido(casos)
    fatos = checar_sidecar(casos, carregar_fatos(caminho_fatos))
    checar_cobertura_rodada1(casos, conversas, fatos)
    print("\nCasos por categoria:", json.dumps(contagem, ensure_ascii=False, sort_keys=True))
    print("Casos por perfil_falha:", json.dumps({str(k): v for k, v in perfis.items()}, ensure_ascii=False, sort_keys=True))
    return finalizar()


if __name__ == "__main__":
    sys.exit(main())
