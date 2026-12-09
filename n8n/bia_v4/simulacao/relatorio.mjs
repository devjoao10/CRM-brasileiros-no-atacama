// BIA-RESILIENCIA-01 — Task 5b: relatório do replay local (agregação + markdown, funções puras).
//
// Lê só os `resultado.jsonl` (e as notas dos juízes) já carregados por replay.mjs e produz o
// markdown. Sem timestamps: o mesmo conjunto de resultados gera sempre o mesmo texto.
//
// Privacidade: números e ids valem para qualquer fonte, mas texto de mensagem e de resposta só
// aparece para casos SINTÉTICOS (sem PII). Casos reais entram apenas em contagens e ids.
import { INCIDENTES, PERFIS } from './pipeline.mjs';

const MOTIVOS_GUARDA = [
  'vazia',
  'termo_interno',
  'expoe_falha',
  'limite_iteracoes',
  'valor_monetario',
  'promete_fila_sem_handoff',
  'sem_apresentacao',
  'se_passa_por_humano'
];
// Motivos de silêncio do nó 01 (`motivo_silencio`): os quatro primeiros são mensagens sem conteúdo
// (F2: só emoji, reação, figurinha, vazia); os outros são payload inválido e laço robô↔robô.
const MOTIVOS_SEM_CONTEUDO = ['so_emoji', 'mensagem_vazia', 'reacao', 'figurinha'];
const MOTIVOS_SILENCIO = [...MOTIVOS_SEM_CONTEUDO, 'mensagem_automatica_repetida', 'entrada_invalida'];
const CATEGORIAS_PRODUCAO = ['llm', 'pronta_sem_confirmacao', 'pronta_erro', 'ignorada'];
const PRONTAS_NA_PRODUCAO = ['pronta_erro', 'pronta_sem_confirmacao'];
const ACOES = ['respondido', 'sem_resposta', 'escalado_humano'];
const LIMITE_LISTAS = 40;
const LIMITE_EXEMPLO = 220;
const EXEMPLOS_POR_CATEGORIA = 2;
const NOTA_BAIXA = 2;

// Linhas da matriz de falhas do spec (seção 4). `casa` decide se um resultado exercitou a falha;
// `naoSimulada` explica por que o replay não consegue exercitá-la.
const MATRIZ = [
  { id: 'F1', nome: 'Payload inválido', casa: (r) => tipos(r).includes(INCIDENTES.PAYLOAD_INVALIDO) },
  { id: 'F2', nome: 'Só emoji / reação / figurinha / mensagem vazia', casa: (r) => MOTIVOS_SEM_CONTEUDO.includes(r.motivo_silencio) },
  { id: 'F3', nome: 'CRM fora na consulta', casa: (r) => tipos(r).includes(INCIDENTES.CRM_INDISPONIVEL) },
  { id: 'F4', nome: 'LLM de extração falha', casa: (r) => r.perfil === 'extrator_falha' || tipos(r).includes(INCIDENTES.EXTRACAO_INVALIDA) },
  { id: 'F5', nome: 'Extração com tipo errado (campo descartado)', casa: (r) => (r.descartados_n ?? 0) > 0 },
  { id: 'F6', nome: 'Gravar lead falha', naoSimulada: 'efeito interno, não muda o texto ao cliente' },
  { id: 'F7', nome: 'Nota no CRM falha', naoSimulada: 'efeito interno, não muda o texto ao cliente' },
  { id: 'F8', nome: 'Handoff falha (ou sem lead_id)', casa: (r) => detalheHandoff(r).ok === false },
  { id: 'F9', nome: 'Redator principal falha (usa o reserva)', casa: (r) => r.redator === 'reserva' },
  { id: 'F10', nome: 'Saída insegura (reescrita)', casa: (r) => Boolean(r.guarda1) && r.guarda1.segura === false },
  { id: 'F11', nome: 'Todos os modelos falham', casa: (r) => r.perfil === 'todos_llm_falham' },
  { id: 'F12', nome: 'KB falha', casa: (r) => r.perfil === 'kb_falha' },
  { id: 'F13', nome: 'n8n inteiro cai / timeout', naoSimulada: 'tratado no Conversas (Task 6), fora do n8n' },
  { id: 'F14', nome: 'Já na fila humana', casa: (r) => r.fila === true },
  { id: 'F15', nome: 'Expedições 2027 fora da janela (tema citado)', casa: (r) => Boolean(r.expedicoes) && r.expedicoes.ativo === false && r.expedicoes.relevante === true },
  { id: 'F16', nome: 'Pedido humano explícito', casa: (r) => r.pedido_humano === true },
  { id: 'F17', nome: 'Telemetria falha', naoSimulada: 'efeito interno, não muda o texto ao cliente' }
];

function tipos(resultado) {
  return (resultado.incidentes ?? []).map((incidente) => incidente.tipo);
}

function detalheHandoff(resultado) {
  return resultado.handoff_detalhe ?? { executado: false, ok: null };
}

function violacoesDe(resultado) {
  return resultado.violacoes ?? [];
}

function contar(lista, predicado) {
  return lista.filter(predicado).length;
}

function contagemPorAcao(lista) {
  const contagem = { total: lista.length };
  for (const acao of ACOES) contagem[acao] = contar(lista, (r) => r.acao === acao);
  return contagem;
}

function comparar(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------------------
// Agregação
// ---------------------------------------------------------------------------------------

function producaoXv4(reais) {
  const categorias = [...CATEGORIAS_PRODUCAO];
  for (const categoria of [...new Set(reais.map((r) => r.prod_cat ?? 'sem_categoria'))].sort()) {
    if (!categorias.includes(categoria)) categorias.push(categoria);
  }
  return {
    total: reais.length,
    textoPronto: contar(reais, (r) => PRONTAS_NA_PRODUCAO.includes(r.prod_cat)),
    textoProntoV4: contar(reais, (r) => violacoesDe(r).some((v) => v.codigo === 'I2')),
    handoffsOk: contar(reais, (r) => detalheHandoff(r).executado === true && detalheHandoff(r).ok === true),
    handoffsFalhos: contar(reais, (r) => detalheHandoff(r).ok === false),
    v4: Object.fromEntries(ACOES.map((acao) => [acao, contar(reais, (r) => r.acao === acao)])),
    linhas: categorias.map((categoria) => {
      const casos = reais.filter((r) => (r.prod_cat ?? 'sem_categoria') === categoria);
      return {
        categoria,
        ...contagemPorAcao(casos),
        handoffsOk: contar(casos, (r) => detalheHandoff(r).executado === true && detalheHandoff(r).ok === true)
      };
    })
  };
}

function tabelaPorPerfil(resultados) {
  return PERFIS.map((perfil) => {
    const casos = resultados.filter((r) => r.perfil === perfil);
    return {
      perfil,
      ...contagemPorAcao(casos),
      incidentes: casos.reduce((soma, r) => soma + (r.incidentes ?? []).length, 0),
      violacoes: contar(casos, (r) => violacoesDe(r).length > 0)
    };
  });
}

function matrizDeFalhas(resultados) {
  return MATRIZ.map((linha) => {
    if (!linha.casa) return { id: linha.id, nome: linha.nome, naoSimulada: linha.naoSimulada };
    const casos = resultados.filter(linha.casa);
    return {
      id: linha.id,
      nome: linha.nome,
      ...contagemPorAcao(casos),
      handoffsOk: contar(casos, (r) => detalheHandoff(r).executado === true && detalheHandoff(r).ok === true),
      violacoes: contar(casos, (r) => violacoesDe(r).length > 0)
    };
  });
}

// Casos em que a V4 não respondeu de propósito, por `motivo_silencio` (todo motivo visto entra na tabela).
function silenciosPorMotivo(resultados) {
  const silenciados = resultados.filter((r) => r.acao === 'sem_resposta');
  const motivoDe = (r) => r.motivo_silencio ?? 'sem_motivo';
  const motivos = [...MOTIVOS_SILENCIO];
  for (const r of silenciados) if (!motivos.includes(motivoDe(r))) motivos.push(motivoDe(r));
  return {
    total: silenciados.length,
    alertasDeLaco: contar(resultados, (r) => tipos(r).includes(INCIDENTES.POSSIVEL_LACO_BOT)),
    linhas: motivos.map((motivo) => {
      const casos = silenciados.filter((r) => motivoDe(r) === motivo);
      return { motivo, total: casos.length, reais: contar(casos, (r) => r.fonte === 'real'), sinteticos: contar(casos, (r) => r.fonte === 'sint') };
    })
  };
}

function motivosDaGuarda(resultados) {
  const motivos = [...MOTIVOS_GUARDA];
  for (const resultado of resultados) {
    for (const motivo of [...(resultado.guarda1?.motivos ?? []), ...(resultado.guarda2?.motivos ?? [])]) {
      if (!motivos.includes(motivo)) motivos.push(motivo);
    }
  }
  return {
    avaliadas1: contar(resultados, (r) => Boolean(r.guarda1)),
    barradas1: contar(resultados, (r) => Boolean(r.guarda1) && r.guarda1.segura === false),
    avaliadas2: contar(resultados, (r) => Boolean(r.guarda2)),
    barradas2: contar(resultados, (r) => Boolean(r.guarda2) && r.guarda2.segura === false),
    linhas: motivos.map((motivo) => ({
      motivo,
      passada1: contar(resultados, (r) => r.guarda1?.motivos.includes(motivo) === true),
      passada2: contar(resultados, (r) => r.guarda2?.motivos.includes(motivo) === true)
    }))
  };
}

function resumoExpedicoes(resultados) {
  return ['real', 'sint'].map((fonte) => {
    const casos = resultados.filter((r) => r.fonte === fonte && r.expedicoes);
    return {
      fonte,
      avaliados: casos.length,
      ativa: contar(casos, (r) => r.expedicoes.ativo),
      relevante: contar(casos, (r) => r.expedicoes.relevante),
      bloco: contar(casos, (r) => r.expedicoes.ativo && r.expedicoes.relevante)
    };
  });
}

function porCategoria(sinteticos) {
  const nomes = [...new Set(sinteticos.map((r) => r.categoria ?? 'sem_categoria'))].sort();
  return nomes.map((categoria) => {
    const casos = sinteticos.filter((r) => (r.categoria ?? 'sem_categoria') === categoria);
    const comEsperado = casos.filter((r) => r.esperado_comparado === true);
    const naoAtendidas = comEsperado.filter((r) => (r.divergencias ?? []).length > 0).length;
    return {
      categoria,
      ...contagemPorAcao(casos),
      comEsperado: comEsperado.length,
      atendidas: comEsperado.length - naoAtendidas,
      naoAtendidas,
      violacoes: contar(casos, (r) => violacoesDe(r).length > 0)
    };
  });
}

function listaDivergencias(sinteticos) {
  return sinteticos
    .filter((r) => (r.divergencias ?? []).length > 0)
    .map((r) => ({ id: r.id, categoria: r.categoria ?? 'sem_categoria', divergencias: r.divergencias }))
    .sort((a, b) => comparar(a.categoria, b.categoria) || comparar(a.id, b.id));
}

function listaViolacoes(resultados) {
  return resultados
    .filter((r) => violacoesDe(r).length > 0)
    .map((r) => ({ fonte: r.fonte, id: r.id, violacoes: r.violacoes }))
    .sort((a, b) => comparar(a.fonte, b.fonte) || comparar(a.id, b.id));
}

function resumoJuiz(juizes) {
  const validos = juizes.filter((j) => Number.isFinite(Number(j.nota)));
  const distribuicao = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const juiz of validos) {
    const nota = Math.round(Number(juiz.nota));
    if (distribuicao[nota] !== undefined) distribuicao[nota] += 1;
  }
  const soma = validos.reduce((acumulado, j) => acumulado + Number(j.nota), 0);
  return {
    total: validos.length,
    media: validos.length ? soma / validos.length : null,
    distribuicao,
    baixas: validos
      .filter((j) => Number(j.nota) <= NOTA_BAIXA)
      .map((j) => ({ id: String(j.id), fonte: j.fonte ?? null, nota: Number(j.nota), motivo: j.fonte === 'sint' ? j.motivo ?? null : null }))
      .sort((a, b) => comparar(a.id, b.id))
  };
}

function exemplos(sinteticos) {
  const saida = [];
  const categorias = [...new Set(sinteticos.map((r) => r.categoria ?? 'sem_categoria'))].sort();
  for (const categoria of categorias) {
    const casos = sinteticos
      .filter((r) => (r.categoria ?? 'sem_categoria') === categoria)
      .sort((a, b) => comparar(a.id, b.id))
      .slice(0, EXEMPLOS_POR_CATEGORIA);
    for (const r of casos) {
      saida.push({ categoria, id: r.id, mensagem: r.mensagem ?? '', acao: r.acao, resposta: r.resposta });
    }
  }
  return saida;
}

function cobertura(lotes) {
  return ['real', 'sint'].map((fonte) => {
    const doFonte = lotes.filter((l) => l.fonte === fonte);
    return {
      fonte,
      lotes: doFonte.length,
      finalizados: contar(doFonte, (l) => l.finalizado === true),
      casosNosLotes: doFonte.reduce((soma, l) => soma + (l.casos ?? 0), 0),
      totalNaFonte: doFonte.length ? doFonte[0].total_fonte ?? null : null,
      pendentes: doFonte.filter((l) => l.finalizado !== true).map((l) => `${l.nome} (${l.etapa})`),
      desatualizados: doFonte.filter((l) => l.desatualizado === true).map((l) => l.nome)
    };
  });
}

// Quantos casos tiveram cada incidente e quantas ocorrências no total.
function incidentesPorTipo(resultados) {
  const porTipo = new Map();
  for (const resultado of resultados) {
    const doCaso = tipos(resultado);
    for (const tipo of doCaso) {
      const linha = porTipo.get(tipo) ?? { tipo, casos: 0, ocorrencias: 0 };
      linha.ocorrencias += 1;
      porTipo.set(tipo, linha);
    }
    for (const tipo of new Set(doCaso)) porTipo.get(tipo).casos += 1;
  }
  return [...porTipo.values()].sort((a, b) => comparar(a.tipo, b.tipo));
}

/**
 * Agrega os resultados do replay.
 * @param {{resultados: object[], juizes?: object[], lotes?: object[]}} entrada
 */
export function agregar({ resultados, juizes = [], lotes = [] }) {
  const reais = resultados.filter((r) => r.fonte === 'real');
  const sinteticos = resultados.filter((r) => r.fonte === 'sint');
  return {
    totais: { resultados: resultados.length, reais: reais.length, sinteticos: sinteticos.length },
    cobertura: cobertura(lotes),
    producao: producaoXv4(reais),
    perfis: tabelaPorPerfil(resultados),
    matriz: matrizDeFalhas(resultados),
    incidentes: incidentesPorTipo(resultados),
    silencios: silenciosPorMotivo(resultados),
    guarda: motivosDaGuarda(resultados),
    expedicoes: resumoExpedicoes(resultados),
    categorias: porCategoria(sinteticos),
    divergencias: listaDivergencias(sinteticos),
    violacoes: listaViolacoes(resultados),
    juiz: resumoJuiz(juizes),
    exemplos: exemplos(sinteticos)
  };
}

// ---------------------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------------------

function percentual(parte, total) {
  return total === 0 ? '0,0%' : `${((parte / total) * 100).toFixed(1).replace('.', ',')}%`;
}

function tabela(cabecalho, linhas) {
  const formatar = (celulas) => `| ${celulas.map((c) => String(c).replace(/\|/g, '\\|')).join(' | ')} |`;
  return [formatar(cabecalho), formatar(cabecalho.map(() => '---')), ...linhas.map(formatar)].join('\n');
}

function cortar(texto, limite) {
  const limpo = String(texto ?? '').replace(/\s*\|\|\|\s*/g, ' / ').replace(/\s+/g, ' ').trim();
  return limpo.length > limite ? `${limpo.slice(0, limite - 1)}…` : limpo;
}

function listaLimitada(itens, limite = LIMITE_LISTAS) {
  const linhas = itens.slice(0, limite);
  if (itens.length > limite) linhas.push(`- … e mais ${itens.length - limite}`);
  return linhas;
}

// Premissas que o replay assume (e que mudam o que os números significam): vão em todo relatório.
function secaoPremissas() {
  return [
    '## Premissas da simulação',
    '',
    '- **CRM**: `lead: null` no corpus significa "sem snapshot" (era do WF-01, ou caminho que pulou a consulta). Na produção o Conversas cria o lead antes de chamar o n8n (0 respostas 404 em 915 consultas), então esses casos são simulados como lead EXISTENTE sem dados (id sintético e nome da conversa): o handoff é possível. `{s: 404}` é lead NOVO (sem `lead_id`). Erro do CRM e o perfil `crm_fora` são CRM indisponível (também sem `lead_id`).',
    '- **Handoff** exige `lead_id` inteiro maior que zero, como os nós `07l`, `08` e `13` do workflow (e a escalada não repete um handoff já confirmado). Sem lead nada é chamado (`executado: false, ok: false`), o incidente `handoff_sem_lead` é registrado e a resposta não promete fila. Por isso sintéticos com `{s: 404}` que esperam `handoff_chamado: true` aparecem como "expectativa não atendida": é a regra do workflow, não defeito do harness.',
    '- **Histórico**: `{{HISTORICO}}` sai sem os itens do cliente que compõem a mensagem atual (regra do nó 01, inclusive para trechos maiores que o corte de 2000 caracteres do histórico); uma mensagem anterior sem resposta continua. A relevância do bloco Expedições 2027 usa esse mesmo histórico, sem o lote atual.',
    '- **Prompts**: chaves viram parênteses e o título "SITUAÇÃO ATUAL" não se repete (regras do build do workflow). Cada lote guarda a impressão digital dos prompts e módulos de quando foi preparado.',
    '- **Extração**: um objeto sem nenhum campo da triagem, sem `quer_humano` e sem `intencao` conta como extração inválida (incidente `extracao_invalida`), não como extração vazia.',
    '- **Não simulado**: gravação do lead, nota, tags, telemetria e a queda do n8n inteiro (F6, F7, F13 e F17).'
  ];
}

function secaoCobertura(agregado) {
  const linhas = ['## Cobertura', ''];
  const comLotes = agregado.cobertura.filter((c) => c.lotes > 0);
  if (comLotes.length === 0) linhas.push('Nenhum lote preparado ainda.');
  for (const c of comLotes) {
    const total = c.totalNaFonte === null ? '?' : c.totalNaFonte;
    linhas.push(
      `- **${c.fonte}**: ${c.finalizados} de ${c.lotes} lotes finalizados (${c.casosNosLotes} casos nos lotes, ${total} no corpus).`
    );
    if (c.pendentes.length) linhas.push(`  - pendentes: ${c.pendentes.slice(0, 12).join(', ')}${c.pendentes.length > 12 ? ', …' : ''}`);
    if (c.desatualizados.length) {
      linhas.push(`  - ATENÇÃO, preparados com outra versão dos prompts/módulos (resultados de versão anterior): ${c.desatualizados.slice(0, 12).join(', ')}${c.desatualizados.length > 12 ? ', …' : ''}`);
    }
  }
  linhas.push('', `Resultados agregados: ${agregado.totais.resultados} (${agregado.totais.reais} reais, ${agregado.totais.sinteticos} sintéticos).`);
  if (agregado.totais.resultados === 0) linhas.push('Nenhum lote finalizado: as tabelas abaixo estão vazias.');
  return linhas;
}

function secaoProducao(agregado) {
  const p = agregado.producao;
  const linhas = ['## Produção × V4 (casos reais)', ''];
  if (p.total === 0) return [...linhas, 'Sem casos reais finalizados.'];
  linhas.push(
    `Texto pronto de erro/fila na produção: **${p.textoPronto} de ${p.total}** casos (${percentual(p.textoPronto, p.total)}). ` +
      `V4: **${p.textoProntoV4}** respostas com texto pronto (invariante I2).`,
    '',
    `V4 nos ${p.total} casos: ${p.v4.respondido} respondidos, ${p.v4.sem_resposta} sem resposta, ${p.v4.escalado_humano} escalados para humano; ` +
      `handoffs confirmados: ${p.handoffsOk}; handoffs com falha: ${p.handoffsFalhos}.`,
    '',
    tabela(
      ['Categoria na produção', 'Casos', 'V4 respondido', 'V4 sem resposta', 'V4 escalado', 'V4 handoff ok'],
      p.linhas.map((l) => [l.categoria, l.total, l.respondido, l.sem_resposta, l.escalado_humano, l.handoffsOk])
    )
  );
  return linhas;
}

function secaoMatriz(agregado) {
  const linhasMatriz = agregado.matriz.map((m) =>
    m.naoSimulada
      ? [m.id, m.nome, '—', '—', '—', '—', '—', `não simulado: ${m.naoSimulada}`]
      : [m.id, m.nome, m.total, m.respondido, m.sem_resposta, m.escalado_humano, m.handoffsOk, m.violacoes]
  );
  return [
    '## Matriz de falhas (F1–F17)',
    '',
    'Um caso pode contar em mais de uma linha. `Violações` = casos com alguma invariante violada (esperado 0).',
    '',
    tabela(['#', 'Falha', 'Casos', 'Respondido', 'Sem resposta', 'Escalado', 'Handoff ok', 'Violações / observação'], linhasMatriz),
    '',
    '### Por perfil de falha',
    '',
    tabela(
      ['Perfil', 'Casos', 'Respondido', 'Sem resposta', 'Escalado', 'Incidentes', 'Casos com violação'],
      agregado.perfis.map((l) => [l.perfil, l.total, l.respondido, l.sem_resposta, l.escalado_humano, l.incidentes, l.violacoes])
    ),
    '',
    '### Incidentes por tipo',
    '',
    agregado.incidentes.length === 0
      ? 'Nenhum incidente registrado.'
      : tabela(
          ['Incidente', 'Casos', 'Ocorrências'],
          agregado.incidentes.map((l) => [l.tipo, l.casos, l.ocorrencias])
        )
  ];
}

function secaoSilencios(agregado) {
  const s = agregado.silencios;
  return [
    '## Silêncios por motivo',
    '',
    `Casos em que a V4 não respondeu de propósito (\`sem_resposta\`): **${s.total}**. O motivo vem do nó 01 (\`motivo_silencio\`). ` +
      `Laço de robô: o silêncio logo depois de uma resposta da Bia (respondido → silenciado) abre o incidente \`possivel_laco_bot\` (**${s.alertasDeLaco}** alerta(s)); os silêncios sem resposta da Bia no meio só entram na linha \`mensagem_automatica_repetida\`. ` +
      'No replay cada caso é avaliado contra o histórico real, em que a Bia respondia a tudo: o número de alertas aqui supera o de uma conversa em que ela fica calada.',
    '',
    tabela(
      ['Motivo', 'Casos', 'Reais', 'Sintéticos'],
      s.linhas.map((l) => [l.motivo, l.total, l.reais, l.sinteticos])
    )
  ];
}

function secaoGuarda(agregado) {
  const g = agregado.guarda;
  return [
    '## Motivos da guarda',
    '',
    `1ª passada: ${g.avaliadas1} textos avaliados, ${g.barradas1} barrados (${percentual(g.barradas1, g.avaliadas1)}). ` +
      `2ª passada (reescrita): ${g.avaliadas2} avaliados, ${g.barradas2} ainda inseguros e escalados para humano.`,
    '',
    tabela(
      ['Motivo', '1ª passada', '2ª passada'],
      g.linhas.map((l) => [l.motivo, l.passada1, l.passada2])
    )
  ];
}

function secaoExpedicoes(agregado) {
  return [
    '## Expedições 2027',
    '',
    'Ativa = data de hoje na janela das expedições e ainda com saída por vir; relevante = a conversa toca no tema; bloco = os dois (o bloco só entra no prompt nesse caso).',
    '',
    tabela(
      ['Fonte', 'Casos que chegaram à decisão', 'Bloco ativo', 'Tema relevante', 'Bloco injetado'],
      agregado.expedicoes.map((b) => [b.fonte, b.avaliados, b.ativa, b.relevante, b.bloco])
    )
  ];
}

function secaoSinteticos(agregado) {
  const linhas = ['## Sintéticos por categoria', ''];
  if (agregado.categorias.length === 0) return [...linhas, 'Nenhum caso sintético finalizado.'];
  linhas.push(
    tabela(
      ['Categoria', 'Casos', 'Respondido', 'Sem resposta', 'Escalado', 'Expectativas atendidas', 'Expectativas não atendidas', 'Com violação'],
      agregado.categorias.map((c) => [c.categoria, c.total, c.respondido, c.sem_resposta, c.escalado_humano, `${c.atendidas}/${c.comEsperado}`, c.naoAtendidas, c.violacoes])
    ),
    '',
    '### Expectativas não atendidas',
    ''
  );
  if (agregado.divergencias.length === 0) return [...linhas, 'Nenhuma expectativa não atendida.'];
  const itens = agregado.divergencias.flatMap((d) =>
    d.divergencias.map((x) => `- expectativa não atendida: \`${d.id}\` (${d.categoria}) — ${x.campo}: esperado ${JSON.stringify(x.esperado)}, obtido ${JSON.stringify(x.obtido)}`)
  );
  return [...linhas, ...listaLimitada(itens, LIMITE_LISTAS)];
}

function secaoViolacoes(agregado) {
  const linhas = ['## Violações de invariantes', ''];
  if (agregado.violacoes.length === 0) {
    return [...linhas, 'Nenhuma violação (I0–I5) em todos os casos finalizados.'];
  }
  const itens = agregado.violacoes.map((v) => `- ${v.fonte}/${v.id}: ${v.violacoes.map((x) => `${x.codigo} (${x.detalhe})`).join('; ')}`);
  return [...linhas, `${agregado.violacoes.length} caso(s) com violação (esperado 0):`, '', ...listaLimitada(itens)];
}

function secaoJuiz(agregado) {
  const j = agregado.juiz;
  const linhas = ['## Notas do juiz', ''];
  if (j.total === 0) return [...linhas, 'Nenhuma nota de juiz disponível.'];
  linhas.push(
    `${j.total} avaliações, média ${j.media.toFixed(2).replace('.', ',')}.`,
    '',
    tabela(['Nota', '1', '2', '3', '4', '5'], [['Casos', ...[1, 2, 3, 4, 5].map((n) => j.distribuicao[n])]]),
    '',
    `Notas ≤ ${NOTA_BAIXA}:`
  );
  if (j.baixas.length === 0) return [...linhas, '', 'Nenhuma.'];
  const itens = j.baixas.map((b) => `- ${b.fonte ?? '?'}/${b.id}: nota ${b.nota}${b.motivo ? ` — ${cortar(b.motivo, 160)}` : ''}`);
  return [...linhas, '', ...listaLimitada(itens)];
}

function secaoExemplos(agregado) {
  const linhas = ['## Exemplos (sintéticos, sem PII)', ''];
  if (agregado.exemplos.length === 0) return [...linhas, 'Nenhum exemplo disponível.'];
  const itens = agregado.exemplos.map(
    (e) => `- **${e.categoria}** \`${e.id}\` — cliente: "${cortar(e.mensagem, LIMITE_EXEMPLO)}" → V4 (${e.acao}): ${e.resposta ? `"${cortar(e.resposta, LIMITE_EXEMPLO)}"` : 'sem texto ao cliente'}`
  );
  return [...linhas, ...itens];
}

/** Markdown do relatório (determinístico para o mesmo agregado). */
export function renderizarRelatorio(agregado) {
  const secoes = [
    ['# BIA-RESILIENCIA-01 — Relatório do replay local da Bia V4', '', 'Gerado por `n8n/bia_v4/simulacao/replay.mjs relatorio` a partir dos `resultado.jsonl` dos lotes. LLM = agentes Claude fazendo o papel do Gemini; código e prompts = os do workflow V4.'],
    secaoPremissas(),
    secaoCobertura(agregado),
    secaoProducao(agregado),
    secaoMatriz(agregado),
    secaoSilencios(agregado),
    secaoGuarda(agregado),
    secaoExpedicoes(agregado),
    secaoSinteticos(agregado),
    secaoViolacoes(agregado),
    secaoJuiz(agregado),
    secaoExemplos(agregado)
  ];
  return `${secoes.map((linhas) => linhas.join('\n')).join('\n\n')}\n`;
}
