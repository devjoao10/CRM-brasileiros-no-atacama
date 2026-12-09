# -*- coding: utf-8 -*-
"""
EXP27-01 — deteccao de expedicao 2027 no texto do cliente.

Quem diz que uma conversa e de expedicao 2027 (de qual expedicao e por qual
porta — landing page ou WhatsApp) e uma REGRA DE TEXTO, nunca a Bia: a mesma
mensagem produz sempre a mesma deteccao. Este arquivo prova so a regra
(`normalizar_texto`, `detectar_expedicao` e `tags_da_deteccao` de
`conversas/app/services/expedicoes.py`) e e PURO: nenhuma consulta a banco,
nenhuma rede, nenhum relogio. Roda sempre.
  lp_carnaval             texto pronto que o botao da LP "Ceus do Carnaval" manda
  lp_calendario           formulario do Pre-Cadastro VIP; os 10 titulos exatos da LP
  whatsapp                cliente digitando; cada apelido da tabela; frases genericas
  variantes_de_digitacao  acento a menos, caixa, espaco duplo, emoji, "&" no lugar de "e"
  negativos               palavras do produto regular parecidas NAO detectam
  historico               varias mensagens; precedencia da origem; ordem do calendario
  vigencia                detecta ate 2027-11-19 (inclusive), nunca depois
  tags                    nomes e cores exatos das etiquetas

O que age sobre a deteccao — funil, etiquetas, dono do lead, fila da conversa e a
ordem das chamadas no webhook — esta em
tests/test_conversas_expedicoes_2027_roteamento.py.

Rodar:
    python tests/test_conversas_expedicoes_2027.py
"""
import pathlib
import sys
from datetime import date

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONVERSAS_DIR = ROOT / "conversas"
sys.path.insert(0, str(CONVERSAS_DIR))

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

print()
print(f"{'FALHOU' if falhas else 'OK'} - {len(falhas)} falha(s)")
sys.exit(1 if falhas else 0)
