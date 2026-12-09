# -*- coding: utf-8 -*-
"""
EXP27-01 — deteccao deterministica de expedicao 2027 no texto do cliente.

Quem decide que uma conversa e de expedicao 2027 (de qual expedicao e por qual
porta — landing page ou WhatsApp) e uma REGRA DE TEXTO, nunca a Bia (LLM): a
mesma mensagem produz sempre a mesma deteccao.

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

A deteccao e PURA (so biblioteca padrao: sem banco, sem rede; `hoje` entra por
parametro). As tabelas do topo sao a fonte unica do vocabulario. O que age sobre
ela — funil, etiquetas, dono do lead e fila da conversa — mora em
`app.services.expedicoes_roteamento`.
"""
import re
import unicodedata
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date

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
