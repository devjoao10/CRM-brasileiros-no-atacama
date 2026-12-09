// BIA-RESILIENCIA-01 — 06 Decidir ação: o CÓDIGO decide handoff, fila e o próximo dado a
// pedir. O extrator só propõe valores; normalizarCampos decide o que vale.
// modulos: triagem.js, decisao.js
const entrada = $('01 Normalizar entrada').first().json;
const estado = $('04 Estado da conversa').first().json.estado;
// Chega de "05 Extrair dados" ou "05r Extrair dados (reserva)" ({output}) ou de "05e Extração vazia" ({}).
const chegada = $input.first().json;
const extracao = chegada && chegada.output && typeof chegada.output === 'object' && !Array.isArray(chegada.output) ? chegada.output : {};
const hoje = entrada.hoje_iso;
const antes = normalizarCampos(estado.campos_crm, hoje).campos;
const novos = normalizarCampos(extracao, hoje);
const campos = normalizarCampos(mesclarCampos(antes, novos.campos), hoje).campos;
const faltantes = camposFaltantes(campos);
const pedidoHumano = entrada.pedido_humano.explicito === true || extracao.quer_humano === true;
return [{
  json: {
    ok: true,
    extracao_vazia: Object.keys(extracao).length === 0,
    intencao: typeof extracao.intencao === 'string' ? extracao.intencao : null,
    pedido_humano: pedidoHumano,
    campos_antes: antes,
    campos,
    descartados: novos.descartados,
    faltantes,
    decisao: decidirAcao({ campos, faltantes, naFilaHumana: entrada.conversa.na_fila_humana, pedidoHumano }),
    alterados: camposAlterados(antes, campos)
  }
}];
// --- seguro ---
// Decidir handoff às cegas é pior que falhar: "06v Decisão tomada?" leva a "13 Escalar sem texto".
return [{ json: { ok: false, falha } }];
