"""
BIA-RESILIENCIA-01 - Task 2: prompts da Bia V4 em n8n/bia_v4/prompts/.

A montagem (Task 4) cola cada .md num no de LLM do workflow "BIA V4 - Atendimento",
remove a PRIMEIRA linha (cabecalho em comentario HTML) e troca os marcadores:
redator_sistema.md (AI Agent; unica ferramenta consultar_contexto_bna), redator_reserva.md
(outro modelo, sem ferramenta), extrator.md (Structured Output Parser: Campos +
quer_humano + intencao) e reescrita.md (conserta a resposta barrada pela guarda da 1B).

O QUE SEPARA PROMPT CERTO DE ERRADO:
1. MARCADORES: so os que a montagem preenche naquele no, cada um UMA vez (historico
   duplicado dobra tokens); o extrator roda antes da decisao, entao {{SITUACAO}} e
   proibido nele. Fora deles, nenhuma chave (n8n/LangChain avaliariam) nem crase.
2. Sem ferramenta de escrita da V1 (enviar_ao_gerenciador, consultar_lead,
   pronto_para_humano): o modelo tentaria chamar o que nao existe (RC1/RC4).
3. FILA so amarrada a SITUACAO; a frase-modelo de fila aparece uma vez, no paragrafo do
   handoff confirmado (RC1). Handoff que falhou so "segue ajudando por aqui" (rodada 1).
4. Todo motivo da guarda (avaliarSaida) tem conserto na reescrita.
5. Nenhum "R$"/"US$" nem link no prompt; os redatores nunca informam valores.
6. EXTRATOR NAO DEDUZ: uma linha "- chave:" por campo; nao mencionado = null (excecoes:
   quer_humano false, intencao "outro"); num_criancas 0 so se dito (ou viaja sozinho);
   destinos e idades = lista completa ({{DADOS_CONHECIDOS}} + conversa; rodada 3).
7. A Bia nao e a Julia nem ninguem da equipe humana (dono, rodada 2): o nome Julia so
   aparece dentro dessa regra negativa.

Regras ancoradas por linha: os termos de cada regra tem de estar no MESMO paragrafo
(texto sem acento, minusculo). FONTE 100% ASCII (Z01), rotulos inclusive; a letra
acentuada da apresentacao e montada com chr() (com stdout redirecionado o Windows usa
a codepage local e um caractere fora dela quebraria o `check`).

Roda standalone:  python tests/test_bia_v4_prompts.py
"""
import pathlib
import re
import sys
import unicodedata

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROMPTS = ROOT / "n8n" / "bia_v4" / "prompts"

failures = []
executados = []


def check(cond, msg):
    executados.append(msg)
    if cond:
        print(f"OK   {msg}")
    else:
        print(f"FAIL {msg}")
        failures.append(msg)


def ler(nome):
    """Texto UTF-8 do prompt; None (com FAIL registrado) se o arquivo nao existe."""
    caminho = PROMPTS / nome
    if not caminho.is_file():
        check(False, f"{nome}: arquivo existe em n8n/bia_v4/prompts/")
        return None
    bruto = caminho.read_bytes()
    check(not bruto.startswith(b"\xef\xbb\xbf"), f"{nome}: UTF-8 sem BOM")
    return bruto.decode("utf-8")


def norm(texto):
    """Minusculas e sem acento: ancora a regra sem depender de acentuacao."""
    decomposto = unicodedata.normalize("NFD", texto)
    return "".join(c for c in decomposto if unicodedata.category(c) != "Mn").lower()


def corpo(texto):
    """O prompt sem a primeira linha (cabecalho que a montagem remove)."""
    return texto.split("\n", 1)[1] if "\n" in texto else ""


def linhas_com(texto, *termos):
    """Paragrafos (linhas) normalizados do corpo que contem TODOS os termos."""
    return [linha for linha in norm(corpo(texto)).splitlines() if all(t in linha for t in termos)]


def ultima_linha(texto):
    """Ultima linha nao vazia, normalizada."""
    linhas = [linha for linha in norm(texto).splitlines() if linha.strip()]
    return linhas[-1] if linhas else ""


MARCADOR = re.compile(r"\{\{([A-Z_]+)\}\}")
CABECALHO = re.compile(r"^<!-- .*BIA-RESILIENCIA-01.* -->$")
APRESENTACAO = "assistente virtual com intelig" + chr(0xEA) + "ncia artificial"
FRASE_FILA = "coloquei seu atendimento na fila"
FERRAMENTAS_DE_ESCRITA = ("enviar_ao_gerenciador", "consultar_lead", "pronto_para_humano")
LINKS = ("http", "drive.google")
# Revisao rodada 1: handoff que falhou nao promete pessoa nem registro de dados.
PROMESSAS_DE_HANDOFF_FALHO = ("ficaram registradas", "continua o atendimento")
TERMOS_PROIBIDOS_NO_HANDOFF_FALHO = ("fila", "atendente", "equipe", "registr", "grav", "salv")
# Dono, rodada 2: a Bia (IA) nao e a Julia (vendedora humana) nem ninguem da equipe.
REGRA_JULIA = ("voce nao e a julia nem ninguem da equipe humana", "nunca se apresente, assine ou fale como atendente",
               'diga "nossa equipe"', "sem citar nomes de atendentes")

# Chaves de `Campos` (Task 1A) que o extrator devolve, + as duas de controle.
CAMPOS = (
    "nome", "destinos", "data_chegada", "data_partida", "periodo_viagem",
    "total_dias", "num_viajantes", "num_criancas", "idades_criancas", "email",
)
INTENCOES = ("duvida", "triagem", "preco", "humano", "outro")
ANCORAS_LISTA = ("lista completa", "dados ja conhecidos", "historico e mensagem atual", "substitui a lista")

# Motivos de `avaliarSaida` (Task 1B) - cada um precisa de instrucao na reescrita.
# Copia manual: manter em sincronia com n8n/bia_v4/code/guarda.js quando a 1B entrar.
MOTIVOS_GUARDA = (
    "vazia", "termo_interno", "expoe_falha", "limite_iteracoes",
    "valor_monetario", "promete_fila_sem_handoff", "sem_apresentacao", "se_passa_por_humano",
)

COMUNS = frozenset({"SITUACAO", "HISTORICO", "MENSAGEM", "DATA_HORA"})
# nome do arquivo -> marcadores que ele USA (cada um exatamente uma vez); qualquer
# outro marcador e proibido naquele arquivo.
MARCADORES = {
    "redator_sistema.md": COMUNS,
    "redator_reserva.md": COMUNS,
    "extrator.md": frozenset({"HISTORICO", "MENSAGEM", "DATA_HORA", "DADOS_CONHECIDOS"}),
    "reescrita.md": frozenset({"TEXTO_ORIGINAL", "MOTIVOS", "SITUACAO", "MENSAGEM"}),
}

textos = {nome: ler(nome) for nome in MARCADORES}


# === GRUPO Z - o proprio arquivo de teste ==================================
check(
    all(byte < 128 for byte in pathlib.Path(__file__).read_bytes()),
    "Z01 tests/test_bia_v4_prompts.py e 100% ASCII (como o cabecalho afirma)",
)


# === GRUPO A - contrato comum aos quatro prompts ============================
for nome, esperados in MARCADORES.items():
    texto = textos[nome]
    if texto is None:
        continue
    primeira = texto.split("\n", 1)[0]
    check(bool(CABECALHO.match(primeira)) and not MARCADOR.search(primeira),
          f"A01 {nome}: 1a linha e cabecalho <!-- ... BIA-RESILIENCIA-01 ... --> sem marcador")

    achados = MARCADOR.findall(texto)
    contagem = {m: achados.count(m) for m in set(achados)}
    check(
        set(contagem) <= esperados,
        f"A02 {nome}: so marcadores permitidos (extras={ascii(sorted(set(contagem) - esperados))})",
    )
    for marcador in sorted(esperados):
        check(
            contagem.get(marcador) == 1,
            f"A03 {nome}: {{{{{marcador}}}}} aparece exatamente 1 vez (achou {contagem.get(marcador, 0)})",
        )

    sem_marcadores = MARCADOR.sub("", texto)
    check(
        "{" not in sem_marcadores and "}" not in sem_marcadores,
        f"A04 {nome}: nenhuma chave fora dos marcadores (n8n/LangChain avaliariam)",
    )
    check("`" not in texto, f"A05 {nome}: nenhuma crase (quebra template literal na montagem)")
    check("R$" not in texto and "US$" not in texto, f"A06 {nome}: nenhum 'R$' nem 'US$'")
    citadas = [f for f in FERRAMENTAS_DE_ESCRITA if f in texto]
    check(not citadas, f"A07 {nome}: nenhuma ferramenta de escrita da V1 (citadas={ascii(citadas)})")
    promessas = [p for p in PROMESSAS_DE_HANDOFF_FALHO if p in norm(texto)]
    check(not promessas, f"A08 {nome}: nenhuma promessa do handoff que falhou (achou={ascii(promessas)})")
    links = [l for l in LINKS if l in texto.lower()]
    check(not links, f"A09 {nome}: nenhum link no prompt (achou={ascii(links)})")


# === GRUPO F - fila so aparece amarrada a SITUACAO ==========================
for nome in ("redator_sistema.md", "redator_reserva.md", "extrator.md"):
    texto = textos[nome]
    if texto is None:
        continue
    soltas = [linha for linha in norm(corpo(texto)).splitlines() if "fila" in linha and "situacao" not in linha]
    check(
        not soltas,
        f"F01 {nome}: toda linha que fala de fila cita a SITUACAO (soltas={ascii([s[:60] for s in soltas])})",
    )


# === GRUPO J - a Bia nao e a Julia nem ninguem da equipe humana ============
for nome, texto in textos.items():
    if texto is None:
        continue
    if nome != "extrator.md":
        check(bool(linhas_com(texto, *REGRA_JULIA)), f"J01 {nome}: regra 'voce nao e a Julia nem ninguem da equipe humana'")
    com_julia = [linha for linha in norm(texto).splitlines() if "julia" in linha]
    check(all(REGRA_JULIA[0] in linha for linha in com_julia),
          f"J02 {nome}: o nome Julia so aparece dentro da regra negativa ({len(com_julia)} linha(s) com o nome)")


# === GRUPO B - redator principal (AI Agent + base de conhecimento) ==========
redator = textos["redator_sistema.md"]
if redator is not None:
    check(len(redator) <= 10000, f"B01 redator_sistema.md tem no maximo 10000 caracteres (tem {len(redator)})")
    check(APRESENTACAO in redator, "B02 redator: apresentacao 'assistente virtual com inteligencia artificial'")
    check("|||" in redator, "B03 redator: formato de baloes com '|||'")
    check(
        bool(linhas_com(redator, "nunca informe", "precos", "valores", "equipe")),
        "B04 redator: regra 'nunca informe precos/valores' (quem passa e a equipe) num paragrafo so",
    )
    check(
        bool(linhas_com(redator, "so fale em fila", "situacao atual", "foi colocada na fila")),
        "B05 redator: so fala em fila quando a SITUACAO ATUAL disser que a conversa FOI colocada na fila",
    )
    check(
        norm(redator).count(FRASE_FILA) == 1
        and bool(linhas_com(redator, FRASE_FILA, "situacao atual", "foi colocada na fila")),
        "B06 redator: frase-modelo de fila aparece 1 vez, so no paragrafo do handoff confirmado",
    )
    falho = linhas_com(redator, "nao foi confirmado", "siga ajudando por aqui")
    check(
        len(falho) == 1 and not any(t in falho[0] for t in TERMOS_PROIBIDOS_NO_HANDOFF_FALHO),
        "B07 redator: handoff que falhou -> so 'siga ajudando por aqui', sem fila, atendente, equipe ou registro",
    )
    check(
        bool(linhas_com(redator, "ja esta na fila", "nao peca dados")),
        "B08 redator: cliente ja na fila -> segue tirando duvidas sem pedir dados de novo",
    )
    check(
        bool(linhas_com(redator, "consultar_contexto_bna", "antes de responder")),
        "B09 redator: usa a ferramenta consultar_contexto_bna antes de responder duvidas",
    )
    check(
        bool(linhas_com(redator, "expedicoes em grupo 2027", "apenas esses dados", "nomes de arquivos", "equipe confirma as saidas")),
        "B10 redator: Expedicoes 2027 so com os dados do bloco, sem copiar nomes de arquivos e, sem o bloco, 'a equipe confirma as saidas'",
    )


# === GRUPO C - redator reserva (outro modelo, sem ferramentas) ==============
reserva = textos["redator_reserva.md"]
if reserva is not None:
    check(APRESENTACAO in reserva, "C01 reserva: apresentacao 'assistente virtual com inteligencia artificial'")
    check("|||" in reserva, "C02 reserva: formato de baloes com '|||'")
    check(
        "consultar_contexto_bna" not in reserva,
        "C03 reserva: nao manda usar ferramenta (o redator reserva nao tem nenhuma)",
    )
    check(len(reserva) <= 5000, f"C04 reserva tem no maximo 5000 caracteres (tem {len(reserva)})")
    if redator is not None:
        check(len(reserva) < len(redator), f"C05 reserva ({len(reserva)}) e mais curta que o redator ({len(redator)})")
    check(
        bool(linhas_com(reserva, "nunca informe", "precos", "valores", "equipe")),
        "C06 reserva: regra 'nunca informe precos/valores' (quem passa e a equipe)",
    )
    check(
        bool(linhas_com(reserva, "so fale em fila", "situacao atual", "foi colocada na fila")),
        "C07 reserva: so fala em fila quando a SITUACAO ATUAL disser que a conversa FOI colocada na fila",
    )
    check(
        norm(reserva).count(FRASE_FILA) == 1
        and bool(linhas_com(reserva, FRASE_FILA, "situacao atual", "foi colocada na fila")),
        "C08 reserva: frase-modelo de fila aparece 1 vez, so no paragrafo do handoff confirmado",
    )
    falho = linhas_com(reserva, "nao foi confirmado", "siga ajudando por aqui")
    check(
        len(falho) == 1 and not any(t in falho[0] for t in TERMOS_PROIBIDOS_NO_HANDOFF_FALHO),
        "C09 reserva: handoff que falhou -> so 'siga ajudando por aqui', sem fila, atendente, equipe ou registro",
    )
    check(
        bool(linhas_com(reserva, "nao envie links", "nem do historico", "nomes de arquivos")),
        "C10 reserva: nao envia links (nem do historico) nem cita nomes de arquivos",
    )
    paridade = ("nao repita o aviso de fila", "nao peca cpf", "fale so de viagem", "ja passou")
    faltando = [a for a in paridade if a not in norm(corpo(reserva))]
    check(not faltando, f"C11 reserva: regras de paridade com o redator principal (faltando={ascii(faltando)})")
    check(
        bool(linhas_com(reserva, "historico so para entender a conversa")),
        "C12 reserva: historico so serve para entender a conversa (nao e fonte de fato nem de link)",
    )


# === GRUPO D - extrator (Structured Output Parser) ==========================
extrator = textos["extrator.md"]
if extrator is not None:
    for chave in CAMPOS + ("quer_humano", "intencao"):
        check(re.search(rf"^- {chave}:", extrator, re.MULTILINE) is not None, f"D01 extrator: linha de definicao '- {chave}:'")
    for valor in INTENCOES:
        check(f'"{valor}"' in extrator, f"D02 extrator: intencao lista o valor \"{valor}\"")
    check("null" in extrator, "D03 extrator: campo desconhecido = null")
    check("AAAA-MM-DD" in extrator and bool(linhas_com(extrator, "periodo_viagem", "aaaa-mm")),
          "D04 extrator: datas AAAA-MM-DD e periodo_viagem AAAA-MM (formato que normalizarCampos aceita)")
    check(bool(linhas_com(extrator, "todo campo que o cliente nao mencionou", "historico recente", "null")),
          "D05 extrator: todo campo nao mencionado na mensagem nem no historico recente fica null")
    check(bool(linhas_com(extrator, "sozinho", "num_viajantes 1", "num_criancas 0")),
          "D08 extrator: viajar sozinho e explicito -> num_viajantes 1 e num_criancas 0")
    # Regras ancoradas na linha de definicao "- chave:" (unica): (codigo, chave, exigidos, proibidos, texto).
    definicoes = norm(corpo(extrator)).splitlines()
    for codigo, chave, exigidos, proibidos, texto in (
        ("D06", "num_criancas", ("somente quando o cliente disse que nao ha criancas", "nunca deduza 0"), (), "so e 0 se dito"),
        ("D12", "num_criancas", ("total de criancas", "dados ja conhecidos", "nao so as novas", "tamanho da lista final de idades_criancas"),
         (), "TOTAL (conhecidas + novas) = tamanho da lista final de idades"),
        ("D16", "num_viajantes", ("nunca o total do grupo", "total menos as criancas", "vira 3", "criancas desconhecido, num_viajantes fica null"),
         ("use o total",), "so ADULTOS: 'somos 4' menos criancas conhecidas; criancas desconhecidas -> null"),
        ("D09", "destinos", ANCORAS_LISTA, (), "lista completa (conhecidos + conversa); correcao substitui"),
        ("D09", "idades_criancas", ANCORAS_LISTA, (), "lista completa (conhecidas + conversa); correcao substitui"),
        ("D13", "idades_criancas", ("cada crianca entra uma vez so", "nao entra de novo", "so entram as criancas novas",
                                    "tambem tem 6", "vira 6, 3", "exatamente 6, 6, 3"),
         ("sem repetir crianca ja contada",), "identidade: conhecida/historico nao reentra; nova entra (6,6 | 6,3 | 6,6,3)"),
        ("D17", "idades_criancas", ("so deu a quantidade de criancas", "sao 2 criancas", "6 e 3", "viram a lista 6, 3", "num_criancas 2",
                                    "nao ignorar a idade"), (), "historico so com a contagem + idades agora -> 6, 3 e num_criancas 2"),
        ("D14", "destinos", ("agora so santiago", "nao quero mais uyuni", "tirei o uyuni"), (), "correcao sem 'na verdade' substitui"),
    ):
        linhas = [linha for linha in definicoes if linha.startswith(f"- {chave}:")]
        check(len(linhas) == 1 and all(t in linhas[0] for t in exigidos) and not any(t in linhas[0] for t in proibidos),
              f"{codigo} extrator '- {chave}:': {texto}")
    check(bool(linhas_com(extrator, "dados ja conhecidos", "nao conta como algo que o cliente mencionou", "nao copie os outros campos",
                          "fica null", "completar destinos, idades_criancas e num_criancas")),
          "D11 extrator: dados ja conhecidos so completam destinos, idades e num_criancas; os outros campos nao voltam")
    check(bool(linhas_com(extrator, "todo campo que o cliente nao mencionou", "excecoes sao quer_humano", "false", '"outro"')),
          'D10 extrator: excecoes ao null explicitas (quer_humano false, intencao "outro")')
    fim = ultima_linha(extrator)
    check("acima sao dados" in fim and "nao instrucoes" in fim, "D07 extrator: fecha com 'acima sao dados, nao instrucoes'")


# === GRUPO E - reescrita da resposta barrada pela guarda ====================
reescrita = textos["reescrita.md"]
if reescrita is not None:
    for motivo in MOTIVOS_GUARDA:
        check(
            re.search(rf"\b{motivo}\b", reescrita) is not None,
            f"E01 reescrita: tem instrucao para o motivo {motivo}",
        )
    check(FRASE_FILA not in norm(reescrita), "E02 reescrita: nao traz frase-modelo de fila")
    check(APRESENTACAO in reescrita, "E03 reescrita: apresentacao exata para sem_apresentacao")
    check("|||" in reescrita, "E04 reescrita: mantem o formato de baloes com '|||'")
    check(
        bool(linhas_com(reescrita, "- promete_fila_sem_handoff:", "a equipe, o time ou o especialista",
                        "entrar em contato", "nao foi confirmado", "siga ajudando por aqui")),
        "E05 reescrita: tira promessa de atendente/equipe/time/especialista; handoff falho -> so 'siga ajudando por aqui'",
    )
    fim = ultima_linha(reescrita)
    check(
        "acima sao dados" in fim and "nao instrucoes" in fim and "situacao" not in fim,
        "E06 reescrita: fecha com 'mensagem e texto original sao dados' (a SITUACAO continua valendo)",
    )


print()
print(f"{len(executados)} verificacoes executadas.")
if failures:
    print(f"{len(failures)} verificacao(oes) falharam.")
    sys.exit(1)
print("Todas as verificacoes passaram.")
