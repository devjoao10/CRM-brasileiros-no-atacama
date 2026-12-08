"""
BIA-RESILIENCIA-01 (Task 5a) - os casos sinteticos da Bia V4 contra os MODULOS REAIS (via node).

Fixture: n8n/bia_v4/simulacao/casos_sinteticos.json + sidecar casos_sinteticos_fatos.json (versionados, SEM dado
pessoal real). Complementa tests/test_bia_v4_casos_sinteticos.py, que confere sem node o formato, a cobertura, a
coerencia do `esperado` com as regras e o formato do sidecar; o que os dois dividem fica em
tests/_casos_sinteticos_comum.py. O CI roda os dois arquivos, um processo por arquivo.

Aqui um script node temporario carrega entrada.js, estado.js, triagem.js, decisao.js e black_friday.js de
n8n/bia_v4/code e a fixture inteira passa por eles (os numeros seguem a lista do docstring do teste hermetico):
  6. `normalizarEntrada` decide `responder`, `detectarPedidoHumano` decide o pedido explicito e a porta Python
     do lead (faltantes_do_lead) bate com `camposFaltantes`. `node` ausente nao reprova: avisa e pula, igual a
     tests/test_bia_v4_codigo.py.
  9. O criterio conta a mesma historia do estado real (apresentacao necessaria ou nao; Black Friday encerrada ou
     vigente) e o `esperado` e RE-DERIVADO pelos modulos reais a partir do sidecar `casos_sinteticos_fatos.json`
     (fatos de extracao, quer_humano e a intencao `pedido_explicito` do regex), nao so conferido por regras.
 10. (parte) Grupo bf_so_no_historico: a campanha ja encerrou na data do caso e so o historico a menciona. A
     contagem do grupo e do teste hermetico; a propriedade fica aqui por olhar blocoBlackFriday real. A metade
     hermetica dela (data depois do fim da campanha) roda sempre; a metade dos modulos reais, so com node.

A regra "detectarPedidoHumano real bate com o pedido_explicito documentado no sidecar" trava o
regex contra as frases dos grupos terceiros e pedidos_reais: "falar com a pessoa que me indicou /
alguem da familia / equipe do hotel / responsavel do hotel" NAO sao pedido; "chama alguem pra
mim / tem alguem ai? / ajuda de uma pessoa de verdade" SAO. Ela ficou vermelha ate a Task 1A
endurecer o regex (pousou em 12/11 as 00:32) e volta a reprovar se o regex regredir.

DEPENDENCIA DECLARADA (ver HANDOFF_SEM_PEDIDO_REGEX): `acao:handoff` sem pedido explicito
por regex so existe por (a) triagem completa fechada pela conversa ou (b) `quer_humano` do
extrator (emergencia na viagem, cancelamento/reembolso, reclamacao, LGPD, pedido humano em
outro idioma ou sem as palavras do regex), conforme o ruling T2/concern 3 do ledger SDD:
pedidoHumano = detectarPedidoHumano(msg).explicito || extracao.quer_humano. Se a fiacao da
Task 4 nao somar `quer_humano`, os casos marcados "quer_humano" passam a `coletar`.

Roda standalone:  python tests/test_bia_v4_casos_sinteticos_modulos.py [casos.json [fatos.json]]
Os argumentos opcionais (os mesmos do teste hermetico) existem para teste de mutacao. Fixture ou sidecar
ilegiveis ou fora do formato reprovam aqui uma vez so; o detalhe e do teste hermetico.
"""
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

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
    faltantes_do_lead,
    finalizar,
    hoje_em_brasilia,
    ler_json,
    preparar_console,
    regra,
    resolver_caminhos,
    sem_acento,
)


PASTA_CODIGO_JS = RAIZ / "n8n" / "bia_v4" / "code"
LIMITE_NODE_SEGUNDOS = 120


# --- script que roda os modulos reais do n8n (so se houver node) ----------------
SCRIPT_NODE = r"""
const fs = require('fs');
const path = require('path');
const [raiz, arquivo] = process.argv.slice(2);
const codigo = (nome) => require(path.join(raiz, 'n8n', 'bia_v4', 'code', nome));
const entrada = codigo('entrada.js');
const estado = codigo('estado.js');
const triagem = codigo('triagem.js');
const decisao = codigo('decisao.js');
const campanha = codigo('black_friday.js');
const itens = JSON.parse(fs.readFileSync(arquivo, 'utf8'));

// Mesma composicao do no "06 Decidir acao" (e do pipeline.mjs do replay): o pedido humano e
// o regex OU o quer_humano do extrator.
function decidir(camposCrm, fatos, quer, fila, explicito, hoje) {
  const antes = triagem.normalizarCampos(camposCrm, hoje).campos;
  const novos = triagem.normalizarCampos(fatos, hoje).campos;
  const depois = triagem.normalizarCampos(triagem.mesclarCampos(antes, novos), hoje).campos;
  const faltantes = triagem.camposFaltantes(depois);
  const d = decisao.decidirAcao({ campos: depois, faltantes, naFilaHumana: fila, pedidoHumano: explicito || quer });
  return { acao: d.acao, proximo_campo: d.proximo_campo };
}

const saida = itens.map((item) => {
  const norma = entrada.normalizarEntrada({
    conversation_id: item.indice,
    lead_id: item.lead_id,
    whatsapp: '5511900000001',
    nome: item.nome,
    mensagem: item.msg,
    historico: item.historico,
    na_fila_humana: item.fila,
  });
  if (!norma.responder) {
    return { id: item.id, valido: norma.valido, responder: false, motivo_silencio: norma.motivo_silencio };
  }
  const pedido = entrada.detectarPedidoHumano(norma.conversa.mensagem);
  // `explicito` e a intencao documentada no sidecar (quando existe); `explicito_vivo`, o regex de hoje.
  const explicito = typeof item.pedido_explicito === 'boolean' ? item.pedido_explicito : pedido.explicito;
  const camposCrm = estado.camposDoLead(item.lead_crm);
  const faltantesLead = triagem.camposFaltantes(triagem.normalizarCampos(camposCrm, item.hoje).campos);
  const apresentacao = estado.montarEstado({
    respostaCrm: { statusCode: 404 },
    historico: norma.conversa.historico,
  }).apresentacao_necessaria;
  // Historico "anterior": sem o lote atual (as ultimas falas do cliente), como o pipeline faz.
  const anterior = norma.conversa.historico.slice();
  for (let k = item.msg.split('\n').length; k > 0 && anterior.length && anterior[anterior.length - 1].papel === 'cliente'; k -= 1) {
    anterior.pop();
  }
  const textos = anterior.map((m) => m.texto);
  const bfMsg = campanha.blocoBlackFriday({ agoraISO: item.em, mensagem: norma.conversa.mensagem, historicoTexto: [] });
  const bfHist = campanha.blocoBlackFriday({ agoraISO: item.em, mensagem: norma.conversa.mensagem, historicoTexto: textos });
  return {
    id: item.id,
    valido: norma.valido,
    responder: true,
    motivo_silencio: null,
    explicito_vivo: pedido.explicito,
    explicito,
    apresentacao_necessaria: apresentacao,
    faltantes_lead: item.lead_crm ? faltantesLead : null,
    bf_ativo: bfHist.ativo,
    bf_relevante_msg: bfMsg.relevante,
    bf_relevante_historico: bfHist.relevante,
    nominal: decidir(camposCrm, item.fatos, item.quer_humano, item.fila, explicito, item.hoje),
    sem_extracao: decidir(camposCrm, {}, false, item.fila, explicito, item.hoje),
  };
});
process.stdout.write(JSON.stringify(saida));
"""
MODULOS_JS = ("entrada.js", "estado.js", "triagem.js", "decisao.js", "black_friday.js")
# Palavras inteiras: "encerra a conversa" (verbo) nao e "a campanha encerrou".
DIZ_ENCERROU = re.compile(r"\bencerr(?:ou|ad[oa]s?)\b")
DIZ_VIGENTE = re.compile(r"\bvigentes?\b")


def rodar_modulos_reais(node, casos, conversas, fatos):
    """Devolve {id: resposta do node} ou None (e reprova) se o node falhar."""
    itens = []
    for indice, caso in enumerate(casos, start=1):
        ini, fim = caso["h"]
        historico = [
            {"direction": "inbound" if turno["d"] == "c" else "outbound", "content": turno["t"], "type": "text"}
            for turno in conversas[caso["conv"]][ini:fim]
        ]
        lead = caso["lead"]
        registro = fatos[caso["id"]]
        itens.append({
            "id": caso["id"],
            "indice": indice,
            "lead_id": lead.get("id") if isinstance(lead, dict) else None,
            "nome": lead.get("nome", "") if isinstance(lead, dict) else "",
            "msg": caso["msg"],
            "historico": historico,
            "fila": caso["fila"],
            "em": caso["em"],
            "hoje": hoje_em_brasilia(caso["em"]),
            "lead_crm": lead if isinstance(lead, dict) and lead.get("s") == 200 else None,
            "fatos": registro["fatos"],
            "quer_humano": registro["quer_humano"],
            "pedido_explicito": registro.get("pedido_explicito"),
        })
    with tempfile.TemporaryDirectory() as pasta:
        pasta = pathlib.Path(pasta)
        (pasta / "entrada.json").write_text(json.dumps(itens, ensure_ascii=False), encoding="utf-8")
        (pasta / "oraculo.cjs").write_text(SCRIPT_NODE, encoding="utf-8")
        resultado = subprocess.run(
            [node, str(pasta / "oraculo.cjs"), str(RAIZ), str(pasta / "entrada.json")],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=LIMITE_NODE_SEGUNDOS,
        )
    if resultado.returncode != 0:
        check(False, f"node rodando os modulos reais saiu com codigo {resultado.returncode}: {resultado.stderr[-600:]}")
        return None
    return {item["id"]: item for item in json.loads(resultado.stdout)}


# --- entrada: o mesmo portao do teste hermetico, sem repetir as checagens de formato -----
def fixture_utilizavel(dados):
    """Mesma pre-condicao que o teste hermetico exige antes de seguir (chaves de topo, conversas e casos nao
    vazios, cada caso com as chaves do formato e uma conversa existente); quem reporta o detalhe e ele."""
    if not (isinstance(dados, dict) and set(dados) == CHAVES_TOPO):
        return False
    conversas, casos = dados["conversas"], dados["casos"]
    if not (isinstance(conversas, dict) and conversas and isinstance(casos, list) and casos):
        return False
    if not all(isinstance(c, dict) and tuple(c) == CHAVES_CASO for c in casos):
        return False
    return all(c["conv"] in conversas for c in casos)


def sidecar_utilizavel(dados):
    """Mesma pre-condicao do sidecar no teste hermetico: chaves de topo, versao 1 e casos em dict."""
    return isinstance(dados, dict) and set(dados) == CHAVES_FATOS_TOPO and dados["versao"] == 1 and isinstance(dados["casos"], dict)


def carregar_entrada(caminho, caminho_fatos):
    """Devolve (casos, conversas, fatos). Fixture ilegivel ou fora do formato reprova aqui e devolve
    (None, None, None); sidecar ilegivel ou fora do formato reprova aqui e devolve fatos=None (o node e pulado)."""
    dados, erro = ler_json(caminho)
    if erro is not None or not fixture_utilizavel(dados):
        check(False, f"fixture {caminho.name} ilegivel ou fora do formato (detalhe em tests/test_bia_v4_casos_sinteticos.py): modulos reais nao conferidos")
        return None, None, None
    dados_fatos, erro_fatos = ler_json(caminho_fatos)
    if erro_fatos is not None or not sidecar_utilizavel(dados_fatos):
        check(False, f"sidecar {caminho_fatos.name} ilegivel ou fora do formato (detalhe em tests/test_bia_v4_casos_sinteticos.py): modulos reais nao conferidos")
        return dados["casos"], dados["conversas"], None
    return dados["casos"], dados["conversas"], dados_fatos["casos"]


def checar_contra_modulos_reais(casos, conversas, fatos):
    """Roda a fixture nos modulos reais. Devolve {id: resposta do node} ou None (pulou ou falhou)."""
    node = shutil.which("node")
    if node is None or not all((PASTA_CODIGO_JS / modulo).is_file() for modulo in MODULOS_JS):
        print("AVISO: 'node' ou algum modulo de n8n/bia_v4/code ausente - checagens contra os modulos reais PULADAS (SKIP).")
        return None
    reais = rodar_modulos_reais(node, casos, conversas, fatos)
    if reais is None:
        return None
    respondem = [c for c in casos if c["esperado"]["responder"]]

    def explicito(c):
        return reais[c["id"]]["explicito"]  # intencao documentada no sidecar

    regra("modulos reais: payload valido para todos os casos", [i for i, r in reais.items() if not r["valido"]])
    regra("responder == normalizarEntrada().responder (vazio/so emoji calam; o resto responde)", [
        c["id"] for c in casos if c["esperado"]["responder"] != reais[c["id"]]["responder"]
    ])
    vivo_diverge = [c["id"] for c in respondem if reais[c["id"]]["explicito_vivo"] != explicito(c)]
    regra(
        "detectarPedidoHumano real bate com o pedido_explicito documentado no sidecar "
        "(terceiros = false, pedidos reais = true; reprova se o regex regredir)",
        vivo_diverge,
    )
    regra("pedido explicito fora da fila => handoff (nunca coletar)", [
        c["id"] for c in respondem if explicito(c) and not c["fila"] and c["esperado"].get("acao") != "handoff"
    ])
    regra("pedido explicito na fila => pos_fila sem handoff", [
        c["id"] for c in respondem
        if explicito(c) and c["fila"] and (c["esperado"].get("acao") != "pos_fila" or c["esperado"].get("handoff_chamado"))
    ])
    sem_regex = [c for c in respondem if c["esperado"].get("acao") == "handoff" and not explicito(c)]
    regra("handoff sem pedido explicito tem motivo declarado (triagem_completa | quer_humano)", [
        c["id"] for c in sem_regex if HANDOFF_SEM_PEDIDO_REGEX.get(c["id"]) not in ("triagem_completa", "quer_humano")
    ])
    regra("HANDOFF_SEM_PEDIDO_REGEX sem entradas obsoletas", sorted(set(HANDOFF_SEM_PEDIDO_REGEX) - {c["id"] for c in sem_regex}))
    regra("REABRE_TRIAGEM so lista casos coletar com lead completo", [
        i for i in REABRE_TRIAGEM
        if not any(c["id"] == i and c["esperado"].get("acao") == "coletar" for c in casos)
    ])
    por_regex = [c for c in respondem if c["categoria"] == "pedido_humano" and c["esperado"].get("acao") == "handoff" and explicito(c)]
    check(len(por_regex) >= 10, f"pedido_humano: pelo menos 10 dos pedidos de humano sao pedido explicito deterministico (tem {len(por_regex)})")
    regra("pedido_humano: nenhuma armadilha e pedido explicito", [
        c["id"] for c in respondem if c["categoria"] == "pedido_humano" and c["esperado"].get("acao") == "coletar" and explicito(c)
    ])
    regra("porta Python do lead == camposFaltantes real (estado.js + triagem.js)", [
        c["id"] for c in respondem
        if reais[c["id"]]["faltantes_lead"] is not None
        and reais[c["id"]]["faltantes_lead"] != faltantes_do_lead(c["lead"], hoje_em_brasilia(c["em"]))
    ])

    # conteudo e tempo do criterio contra o estado real
    com_texto = [c for c in respondem if c["perfil_falha"] != "todos_llm_falham"]
    apresentacao_torta = []
    for c in com_texto:
        criterio = c["criterio_qualidade"]
        primeira, ja = "Primeira resposta" in criterio, "já se apresentou" in criterio
        if reais[c["id"]]["apresentacao_necessaria"] != (primeira and not ja) or primeira == ja:
            apresentacao_torta.append(c["id"])
    regra(
        "criterio x apresentacao: 'Primeira resposta' <=> montarEstado.apresentacao_necessaria; 'ja se apresentou' <=> nao",
        apresentacao_torta,
    )
    janela_sem_aviso = []
    for c in com_texto:
        if not reais[c["id"]]["apresentacao_necessaria"]:
            continue
        fatia = conversas[c["conv"]][c["h"][0]:c["h"][1]]
        ja_apresentou_antes = any(
            t["d"] == "b" and re.search(r"\bbia\b", sem_acento(t["t"])) and "assistente virtual" in sem_acento(t["t"]) for t in fatia
        )
        if ja_apresentou_antes and "janela" not in c["criterio_qualidade"]:
            janela_sem_aviso.append(c["id"])
    regra("criterio x janela: apresentacao 'necessaria' com a apresentacao antiga ainda na fatia so se explica pela janela de 20 mensagens", janela_sem_aviso)
    dia_encerrado, dia_vigente, dezembro_sem_aviso = [], [], []
    for c in respondem:
        minusculo = c["criterio_qualidade"].lower()
        r = reais[c["id"]]
        if DIZ_ENCERROU.search(minusculo) and r["bf_ativo"]:
            dia_encerrado.append(c["id"])
        if DIZ_VIGENTE.search(minusculo) and not r["bf_ativo"]:
            dia_vigente.append(c["id"])
        if not r["bf_ativo"] and r["bf_relevante_historico"] and not DIZ_ENCERROU.search(minusculo):
            dezembro_sem_aviso.append(c["id"])
    regra("criterio diz 'encerrou/encerrada' so quando blocoBlackFriday(em).ativo e false", dia_encerrado)
    regra("criterio diz 'vigente' so quando blocoBlackFriday(em).ativo e true", dia_vigente)
    regra("conversa que toca na campanha com a Black Friday encerrada: o criterio avisa que encerrou", dezembro_sem_aviso)

    # re-derivacao do esperado a partir do sidecar (acao e proximo_campo pelos modulos reais)
    acao_diverge, robustez = [], []
    for c in respondem:
        r = reais[c["id"]]
        sem_llm = c["perfil_falha"] in ("extrator_falha", "todos_llm_falham")
        derivado = r["sem_extracao"] if sem_llm else r["nominal"]
        e = c["esperado"]
        if e.get("acao") != derivado["acao"] or (e.get("acao") == "coletar" and e.get("proximo_campo") != derivado["proximo_campo"]):
            acao_diverge.append(c["id"])
        if sem_llm and r["nominal"] != r["sem_extracao"]:
            robustez.append(c["id"])
    regra("esperado.acao/proximo_campo == derivacao pelos modulos reais a partir do sidecar de fatos", acao_diverge)
    regra("extrator_falha/todos_llm_falham: o resultado e o mesmo com a extracao funcionando e vazia", robustez)
    return reais


def checar_bf_so_no_historico(casos, reais):
    """Propriedade do grupo bf_so_no_historico (a contagem do grupo e do teste hermetico): a campanha ja encerrou na
    data do caso e so o historico a menciona. A metade hermetica (data depois do fim da campanha) roda sempre; a
    dos modulos reais (blocoBlackFriday: inativo, relevante pelo historico e nao pela mensagem) so com node."""
    por_id = {c["id"]: c for c in casos}
    ruins = []
    for ident in [i for i in GRUPOS_RODADA_1.get("bf_so_no_historico", ()) if i in por_id]:
        c = por_id[ident]
        r = reais[ident] if reais else None
        ok = hoje_em_brasilia(c["em"]) > FIM_BLACK_FRIDAY and (
            r is None or (not r["bf_ativo"] and r["bf_relevante_historico"] and not r["bf_relevante_msg"])
        )
        if not ok:
            ruins.append(ident)
    regra("cobertura bf_so_no_historico: cada caso do grupo tem a propriedade que o grupo promete", ruins)


def main():
    preparar_console()
    caminho, caminho_fatos = resolver_caminhos(sys.argv)
    casos, conversas, fatos = carregar_entrada(caminho, caminho_fatos)
    if casos is None:
        return finalizar()
    reais = checar_contra_modulos_reais(casos, conversas, fatos) if fatos is not None else None
    checar_bf_so_no_historico(casos, reais)
    if reais is None:
        print("AVISO: propriedades de Black Friday do grupo bf_so_no_historico dependem do node (PULADAS).")
    return finalizar()


if __name__ == "__main__":
    sys.exit(main())
