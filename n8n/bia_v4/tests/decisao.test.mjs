// BIA-RESILIENCIA-01 — testes de n8n/bia_v4/code/decisao.js
// Rodar: node --test n8n/bia_v4/tests/decisao.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import entrada from '../code/entrada.js';
import triagem from '../code/triagem.js';
import decisao from '../code/decisao.js';
import { registrarTestesDeCompatibilidade, registrarTesteSemCaracteresInvisiveis } from './_compat_n8n.mjs';

const { decidirAcao, camposAlterados, corpoAtualizacaoLead, tagsDesejadas, resumoNota } = decisao;

describe('decidirAcao', () => {
  it('na fila humana + triagem completa → pos_fila (NÃO chama o handoff de novo)', () => {
    assert.deepEqual(
      decidirAcao({ campos: {}, faltantes: [], naFilaHumana: true, pedidoHumano: false }),
      { acao: 'pos_fila', motivo: 'na_fila', proximo_campo: null }
    );
  });

  it('na fila humana + triagem incompleta → pos_fila (a Bia só tira dúvidas)', () => {
    assert.deepEqual(
      decidirAcao({ campos: {}, faltantes: ['email'], naFilaHumana: true, pedidoHumano: false }),
      { acao: 'pos_fila', motivo: 'na_fila', proximo_campo: null }
    );
  });

  it('na fila humana + novo pedido de humano → pos_fila (o handoff reatribui à Julia e não é idempotente)', () => {
    const r = decidirAcao({ campos: {}, faltantes: [], naFilaHumana: true, pedidoHumano: { explicito: true, evidencia: 'atendimento humano' } });
    assert.equal(r.acao, 'pos_fila');
    assert.equal(r.motivo, 'na_fila');
  });

  it('pedido explícito fora da fila → handoff/pedido_explicito, mesmo com triagem incompleta', () => {
    assert.deepEqual(
      decidirAcao({ campos: {}, faltantes: ['nome', 'email'], naFilaHumana: false, pedidoHumano: true }),
      { acao: 'handoff', motivo: 'pedido_explicito', proximo_campo: null }
    );
  });

  it('triagem completa fora da fila → handoff/triagem_completa', () => {
    assert.deepEqual(
      decidirAcao({ campos: {}, faltantes: [], naFilaHumana: false, pedidoHumano: false }),
      { acao: 'handoff', motivo: 'triagem_completa', proximo_campo: null }
    );
  });

  it('pedido explícito com triagem completa fica registrado como pedido_explicito', () => {
    assert.equal(
      decidirAcao({ campos: {}, faltantes: [], naFilaHumana: false, pedidoHumano: true }).motivo,
      'pedido_explicito'
    );
  });

  it('faltando e-mail → coletar, próximo campo "email"', () => {
    assert.deepEqual(
      decidirAcao({ campos: {}, faltantes: ['email'], naFilaHumana: false, pedidoHumano: false }),
      { acao: 'coletar', motivo: 'triagem_incompleta', proximo_campo: 'email' }
    );
  });

  it('com vários faltantes pergunta o primeiro da lista', () => {
    assert.equal(
      decidirAcao({ campos: {}, faltantes: ['nome', 'destinos', 'email'], naFilaHumana: false, pedidoHumano: false }).proximo_campo,
      'nome'
    );
  });

  it('pedidoHumano aceita o booleano ou o objeto devolvido por detectarPedidoHumano', () => {
    for (const pedidoHumano of [true, { explicito: true, evidencia: 'x' }]) {
      assert.equal(decidirAcao({ faltantes: ['nome'], naFilaHumana: false, pedidoHumano }).acao, 'handoff');
    }
  });

  it('o objeto { explicito: false } NÃO é pedido (objeto é sempre truthy: erro clássico de ligação)', () => {
    for (const pedidoHumano of [{ explicito: false, evidencia: '' }, {}, null, undefined, false, 'false', 'sim', 1]) {
      assert.equal(
        decidirAcao({ faltantes: ['nome'], naFilaHumana: false, pedidoHumano }).acao,
        'coletar',
        JSON.stringify(pedidoHumano)
      );
    }
  });

  it('naFilaHumana: true e "true" bloqueiam o handoff; "false" não', () => {
    assert.equal(decidirAcao({ faltantes: [], naFilaHumana: 'true' }).acao, 'pos_fila');
    assert.equal(decidirAcao({ faltantes: [], naFilaHumana: 'false' }).acao, 'handoff');
    assert.equal(decidirAcao({ faltantes: [] }).acao, 'handoff');
  });

  it('faltantes que não é lista é erro de ligação: lança em vez de decidir handoff às cegas', () => {
    assert.throws(() => decidirAcao({ naFilaHumana: false }), TypeError);
    assert.throws(() => decidirAcao({ faltantes: 'email' }), TypeError);
    assert.throws(() => decidirAcao({ faltantes: null }), TypeError);
    assert.throws(() => decidirAcao(), TypeError);
  });

  it('a decisão usa faltantes; campos é aceito mas não influencia', () => {
    assert.equal(decidirAcao({ campos: null, faltantes: [], naFilaHumana: false }).motivo, 'triagem_completa');
    assert.equal(decidirAcao({ campos: { nome: 'x' }, faltantes: ['nome'], naFilaHumana: false }).motivo, 'triagem_incompleta');
  });
});

describe('camposAlterados', () => {
  it('lista, na ordem canônica, o que mudou ou apareceu', () => {
    const antes = { nome: 'Maria', num_viajantes: 2 };
    const depois = { nome: 'Maria', num_viajantes: 3, email: 'm@x.com', destinos: ['Atacama'] };
    assert.deepEqual(camposAlterados(antes, depois), ['destinos', 'num_viajantes', 'email']);
  });

  it('valor equivalente não é alteração: número como texto, destinos em outra ordem, e-mail em outra caixa', () => {
    const antes = { num_viajantes: 2, total_dias: '5', destinos: ['Atacama', 'Uyuni'], email: 'Maria@Exemplo.com', idades_criancas: [5, 8] };
    const depois = { num_viajantes: '2', total_dias: 5, destinos: ['Uyuni', 'Atacama'], email: 'maria@exemplo.com', idades_criancas: [8, 5] };
    assert.deepEqual(camposAlterados(antes, depois), []);
  });

  it('o que sumiu no "depois" não conta: nunca se apaga dado do CRM', () => {
    assert.deepEqual(camposAlterados({ email: 'a@b.com', destinos: ['Atacama'] }, {}), []);
    assert.deepEqual(camposAlterados({ email: 'a@b.com' }, { email: null, nome: '' }), []);
  });

  it('antes ausente → tudo o que há em "depois"', () => {
    assert.deepEqual(camposAlterados(null, { nome: 'Ana', num_viajantes: 2 }), ['nome', 'num_viajantes']);
    assert.deepEqual(camposAlterados(undefined, undefined), []);
  });

  it('zero é valor: de 2 para 0 e de ausente para 0 são alterações; lista vazia de idades não', () => {
    assert.deepEqual(camposAlterados({ num_criancas: 2, idades_criancas: [5, 8] }, { num_criancas: 0, idades_criancas: [] }), ['num_criancas']);
    assert.deepEqual(camposAlterados({}, { num_criancas: 0, idades_criancas: [] }), ['num_criancas']);
  });

  it('conhece todas as chaves da triagem (não deixa campo novo de fora)', () => {
    const exemplo = {
      nome: 'Ana', destinos: ['Atacama'], periodo_viagem: '2027-03', data_chegada: '2027-03-10',
      data_partida: '2027-03-15', total_dias: 5, num_viajantes: 2, num_criancas: 1, idades_criancas: [4], email: 'a@b.com'
    };
    assert.deepEqual(Object.keys(exemplo).sort(), [...triagem.CAMPOS].sort());
    for (const campo of triagem.CAMPOS) {
      assert.deepEqual(camposAlterados({}, { [campo]: exemplo[campo] }), [campo], campo);
    }
    assert.deepEqual(camposAlterados({}, exemplo), [...triagem.CAMPOS]);
  });
});

describe('corpoAtualizacaoLead', () => {
  it('monta o corpo do PUT: destinos "Atacama, Uyuni", idades "5,8", números como inteiros', () => {
    const corpo = corpoAtualizacaoLead({
      nome: 'Maria Souza',
      destinos: ['Atacama', 'Uyuni'],
      periodo_viagem: '2027-03',
      data_chegada: '2027-03-10',
      data_partida: '2027-03-15',
      total_dias: 5,
      num_viajantes: 2,
      num_criancas: 2,
      idades_criancas: [5, 8],
      email: 'maria@exemplo.com'
    });
    assert.deepEqual(corpo, {
      nome: 'Maria Souza',
      email: 'maria@exemplo.com',
      destinos: 'Atacama, Uyuni',
      data_chegada: '2027-03-10',
      data_partida: '2027-03-15',
      total_dias: 5,
      num_viajantes: 2,
      num_criancas: 2,
      idades_criancas: '5,8'
    });
  });

  it('periodo_viagem não vai ao CRM: não há coluna para ele (fica só na nota)', () => {
    assert.deepEqual(corpoAtualizacaoLead({ periodo_viagem: '2027-03' }), {});
  });

  it('números como texto viram inteiros (regressão RC2)', () => {
    assert.deepEqual(
      corpoAtualizacaoLead({ num_viajantes: '2', total_dias: '5', num_criancas: '1', idades_criancas: '7' }),
      { num_viajantes: 2, total_dias: 5, num_criancas: 1, idades_criancas: '7' }
    );
  });

  it('só envia o que se sabe: no CRM "" significa "não mexa" e null apagaria o campo', () => {
    assert.deepEqual(corpoAtualizacaoLead({ nome: 'Ana' }), { nome: 'Ana' });
    assert.deepEqual(corpoAtualizacaoLead({}), {});
    assert.deepEqual(corpoAtualizacaoLead(null), {});
    assert.deepEqual(corpoAtualizacaoLead({ nome: '  ', email: null, destinos: [], idades_criancas: [] }), {});
  });

  it('sem crianças limpa idades antigas com null (a string vazia seria ignorada pelo CRM)', () => {
    assert.deepEqual(
      corpoAtualizacaoLead({ num_criancas: 0, idades_criancas: [] }),
      { num_criancas: 0, idades_criancas: null }
    );
  });

  it('nenhuma chave do corpo fica com undefined', () => {
    const corpo = corpoAtualizacaoLead({ nome: 'Ana', email: undefined, total_dias: undefined });
    assert.deepEqual(Object.keys(corpo), ['nome']);
  });

  it('não altera a entrada', () => {
    const campos = { destinos: ['Atacama', 'Uyuni'], idades_criancas: [5, 8], num_criancas: 2 };
    const copia = JSON.parse(JSON.stringify(campos));
    corpoAtualizacaoLead(campos);
    assert.deepEqual(campos, copia);
  });
});

describe('tagsDesejadas', () => {
  it('com handoff: destinos, WhatsApp, Atendimento Humano e Lead quente', () => {
    assert.deepEqual(
      tagsDesejadas({ destinos: ['Atacama', 'Uyuni'], handoff: true }),
      ['Atacama', 'Uyuni', 'WhatsApp', 'Atendimento Humano', 'Lead quente']
    );
  });

  it('sem handoff: destinos, WhatsApp e IA Atendimento', () => {
    assert.deepEqual(
      tagsDesejadas({ destinos: ['Santiago'], handoff: false }),
      ['Santiago', 'WhatsApp', 'IA Atendimento']
    );
  });

  it('sem destinos conhecidos só entram as tags de canal e de situação', () => {
    assert.deepEqual(tagsDesejadas({ destinos: [], handoff: false }), ['WhatsApp', 'IA Atendimento']);
    assert.deepEqual(tagsDesejadas({ handoff: true }), ['WhatsApp', 'Atendimento Humano', 'Lead quente']);
  });

  it('ignora destino fora da lista e repetido; aceita texto com vírgulas e caixa diferente', () => {
    assert.deepEqual(
      tagsDesejadas({ destinos: 'atacama, Peru, ATACAMA', handoff: false }),
      ['Atacama', 'WhatsApp', 'IA Atendimento']
    );
  });

  it('handoff só vale se for exatamente true (nunca por valor truthy qualquer)', () => {
    for (const handoff of ['sim', 1, {}, undefined, null, 'false']) {
      assert.deepEqual(tagsDesejadas({ destinos: [], handoff }), ['WhatsApp', 'IA Atendimento'], String(handoff));
    }
  });

  it('chamada sem argumentos não quebra', () => {
    assert.deepEqual(tagsDesejadas(), ['WhatsApp', 'IA Atendimento']);
  });
});

describe('resumoNota', () => {
  const CAMPOS_NOTA = {
    nome: 'Maria Souza',
    destinos: ['Atacama', 'Uyuni'],
    periodo_viagem: '2027-03',
    total_dias: 5,
    num_viajantes: 2,
    num_criancas: 2,
    idades_criancas: [5, 8],
    email: 'maria@exemplo.com'
  };

  it('triagem completa: resume a conversa e os dados em uma linha só', () => {
    const nota = resumoNota({ campos: CAMPOS_NOTA, motivo: 'triagem_completa', conversation_id: 123 });
    for (const trecho of [
      'triagem completa', 'Conversa #123', 'Nome: Maria Souza', 'Destinos: Atacama, Uyuni',
      'março de 2027', '5 dias', 'Adultos: 2', 'Crianças: 2 (idades: 5, 8)', 'E-mail: maria@exemplo.com'
    ]) {
      assert.ok(nota.includes(trecho), `faltou "${trecho}" em: ${nota}`);
    }
    assert.doesNotMatch(nota, /\n/);
  });

  it('pedido explícito: diz que o cliente pediu e marca o que ficou sem informação', () => {
    const nota = resumoNota({ campos: { nome: 'Maria' }, motivo: 'pedido_explicito', conversation_id: 9 });
    for (const trecho of [
      'pediu atendimento humano', 'Conversa #9', 'Destinos: não informado', 'Viagem: não informada',
      'Adultos: não informado', 'Crianças: não informado', 'E-mail: não informado'
    ]) {
      assert.ok(nota.includes(trecho), `faltou "${trecho}" em: ${nota}`);
    }
  });

  it('datas completas aparecem no formato brasileiro', () => {
    const nota = resumoNota({
      campos: { data_chegada: '2027-03-10', data_partida: '2027-03-15' },
      motivo: 'triagem_completa',
      conversation_id: 1
    });
    assert.ok(nota.includes('Viagem: 10/03/2027 a 15/03/2027'), nota);
  });

  it('sem crianças: "Crianças: 0"', () => {
    const nota = resumoNota({ campos: { num_criancas: 0, idades_criancas: [] }, motivo: 'triagem_completa', conversation_id: 1 });
    assert.ok(nota.includes('Crianças: 0'), nota);
    assert.ok(!nota.includes('idades'), nota);
  });

  it('sem conversation_id válido omite o número da conversa', () => {
    for (const conversation_id of [undefined, null, 'abc', 0, -1]) {
      assert.doesNotMatch(resumoNota({ campos: {}, motivo: 'triagem_completa', conversation_id }), /Conversa #/);
    }
  });

  it('motivo desconhecido ou ausente não quebra', () => {
    assert.ok(resumoNota({ campos: {}, motivo: 'outro', conversation_id: 1 }).includes('encaminhado para atendimento humano'));
    assert.ok(resumoNota({ campos: {} }).includes('encaminhado para atendimento humano'));
    assert.ok(resumoNota().includes('encaminhado para atendimento humano'));
  });

  it('cabe numa query string: no máximo 1000 caracteres, mesmo com nome e e-mail enormes', () => {
    const nota = resumoNota({
      campos: { nome: 'N'.repeat(200), email: `${'e'.repeat(240)}@x.com`, destinos: ['Atacama', 'Uyuni', 'Santiago'], idades_criancas: Array(40).fill(10), num_criancas: 40 },
      motivo: 'triagem_completa',
      conversation_id: 123
    });
    assert.ok(nota.length <= 1000, String(nota.length));
  });

  it('nunca cita preço', () => {
    assert.doesNotMatch(resumoNota({ campos: CAMPOS_NOTA, motivo: 'triagem_completa', conversation_id: 1 }), /R\$|US\$/);
  });
});

describe('contrato entre os módulos: entrada → triagem → decisão', () => {
  const HOJE = '2026-11-11';

  // Reproduz o encadeamento previsto para o nó "06 Decidir ação" do workflow.
  function rodar({ payload, extraido = {}, camposCrm = {} }) {
    const normalizada = entrada.normalizarEntrada(payload);
    const pedido = entrada.detectarPedidoHumano(normalizada.conversa.mensagem);
    const antes = triagem.normalizarCampos(camposCrm, HOJE).campos;
    const novos = triagem.normalizarCampos(extraido, HOJE).campos;
    const depois = triagem.normalizarCampos(triagem.mesclarCampos(antes, novos), HOJE).campos;
    const faltantes = triagem.camposFaltantes(depois);
    const decisaoFinal = decidirAcao({
      campos: depois,
      faltantes,
      naFilaHumana: normalizada.conversa.na_fila_humana,
      pedidoHumano: pedido
    });
    return { normalizada, pedido, antes, depois, faltantes, decisao: decisaoFinal };
  }

  const PAYLOAD = {
    conversation_id: 123,
    lead_id: 77,
    whatsapp: '5511999999999',
    nome: '5511999999999', // o Conversas usa o telefone quando não conhece o nome
    mensagem: 'Oi! Quero conhecer o Atacama em março de 2027',
    historico: [],
    na_fila_humana: false
  };

  const EXTRACAO_COMPLETA = {
    nome: 'Maria Souza',
    destinos: 'Atacama e Uyuni',
    periodo_viagem: 'março de 2027',
    total_dias: '5',
    num_viajantes: '2',
    num_criancas: 2,
    idades_criancas: '5, 8',
    email: 'maria@exemplo.com'
  };

  it('primeiro contato com dados parciais → coleta o nome e grava só o que veio', () => {
    const r = rodar({ payload: PAYLOAD, extraido: { destinos: 'Atacama', periodo_viagem: 'março de 2027', nome: '5511999999999' } });
    assert.deepEqual(r.faltantes, ['nome', 'total_dias', 'num_viajantes', 'num_criancas', 'email']);
    assert.deepEqual(r.decisao, { acao: 'coletar', motivo: 'triagem_incompleta', proximo_campo: 'nome' });
    assert.deepEqual(camposAlterados(r.antes, r.depois), ['destinos', 'periodo_viagem']);
    assert.deepEqual(corpoAtualizacaoLead(r.depois), { destinos: 'Atacama' });
  });

  it('triagem completa fora da fila → handoff, com corpo, tags e nota coerentes', () => {
    const r = rodar({ payload: PAYLOAD, extraido: EXTRACAO_COMPLETA });
    assert.deepEqual(r.faltantes, []);
    assert.deepEqual(r.decisao, { acao: 'handoff', motivo: 'triagem_completa', proximo_campo: null });
    assert.deepEqual(corpoAtualizacaoLead(r.depois), {
      nome: 'Maria Souza',
      email: 'maria@exemplo.com',
      destinos: 'Atacama, Uyuni',
      total_dias: 5,
      num_viajantes: 2,
      num_criancas: 2,
      idades_criancas: '5,8'
    });
    assert.deepEqual(tagsDesejadas({ destinos: r.depois.destinos, handoff: true }), [
      'Atacama', 'Uyuni', 'WhatsApp', 'Atendimento Humano', 'Lead quente'
    ]);
    const nota = resumoNota({ campos: r.depois, motivo: r.decisao.motivo, conversation_id: r.normalizada.conversa.conversation_id });
    assert.ok(nota.includes('março de 2027') && nota.includes('Conversa #123'), nota);
  });

  it('F14: cliente que já está na fila e completa a triagem de novo → pos_fila, sem novo handoff', () => {
    const r = rodar({ payload: { ...PAYLOAD, na_fila_humana: true }, extraido: EXTRACAO_COMPLETA });
    assert.deepEqual(r.faltantes, []);
    assert.deepEqual(r.decisao, { acao: 'pos_fila', motivo: 'na_fila', proximo_campo: null });
  });

  it('F16: pedido explícito com a triagem incompleta → handoff/pedido_explicito', () => {
    const r = rodar({ payload: { ...PAYLOAD, mensagem: 'Prefiro falar com um atendente' }, extraido: { destinos: 'Atacama' } });
    assert.equal(r.pedido.explicito, true);
    assert.deepEqual(r.decisao, { acao: 'handoff', motivo: 'pedido_explicito', proximo_campo: null });
  });

  it('o objeto de detectarPedidoHumano passado direto não dispara handoff quando não houve pedido', () => {
    const r = rodar({ payload: { ...PAYLOAD, mensagem: 'Julia' }, extraido: { destinos: 'Atacama' } });
    assert.deepEqual(r.pedido, { explicito: false, evidencia: '' });
    assert.equal(r.decisao.acao, 'coletar');
  });

  it('dados vencidos do CRM (viagem antiga) não fecham a triagem: pede período e dias de novo', () => {
    const r = rodar({
      payload: PAYLOAD,
      camposCrm: { ...EXTRACAO_COMPLETA, periodo_viagem: undefined, total_dias: undefined, data_chegada: '2025-06-10', data_partida: '2025-06-15', destinos: ['Atacama'], idades_criancas: [5, 8] },
      extraido: {}
    });
    assert.deepEqual(r.faltantes, ['periodo_viagem', 'total_dias']);
    assert.equal(r.decisao.proximo_campo, 'periodo_viagem');
  });

  it('o extrator trocando o tipo dos números (RC2) não muda a decisão', () => {
    const comTexto = rodar({ payload: PAYLOAD, extraido: EXTRACAO_COMPLETA });
    const comNumero = rodar({ payload: PAYLOAD, extraido: { ...EXTRACAO_COMPLETA, total_dias: 5, num_viajantes: 2, num_criancas: '2' } });
    assert.deepEqual(comNumero.depois, comTexto.depois);
    assert.deepEqual(comNumero.decisao, comTexto.decisao);
  });
});

registrarTestesDeCompatibilidade({
  arquivo: 'decisao.js',
  api: ['decidirAcao', 'camposAlterados', 'corpoAtualizacaoLead', 'tagsDesejadas', 'resumoNota'],
  amostras: [
    (api) => api.decidirAcao({ campos: {}, faltantes: ['email'], naFilaHumana: false, pedidoHumano: { explicito: false, evidencia: '' } }),
    (api) => api.decidirAcao({ campos: {}, faltantes: [], naFilaHumana: true, pedidoHumano: true }),
    (api) => api.camposAlterados({ nome: 'Ana' }, { nome: 'Ana', num_viajantes: '2', destinos: ['Uyuni'] }),
    (api) => api.corpoAtualizacaoLead({ destinos: ['Atacama', 'Uyuni'], idades_criancas: [5, 8], num_criancas: 2, periodo_viagem: '2027-03' }),
    (api) => api.tagsDesejadas({ destinos: 'atacama, Uyuni', handoff: true }),
    (api) => api.resumoNota({ campos: { nome: 'Ana', periodo_viagem: '2027-03' }, motivo: 'pedido_explicito', conversation_id: 4 })
  ]
});

registrarTesteSemCaracteresInvisiveis('decisao.js');
