// BIA-RESILIENCIA-01 — testes de n8n/bia_v4/code/triagem.js
// Rodar: node --test n8n/bia_v4/tests/triagem.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import triagem from '../code/triagem.js';
import { registrarTestesDeCompatibilidade, registrarTesteSemCaracteresInvisiveis } from './_compat_n8n.mjs';

const { CAMPOS, PERGUNTAS_GUIA, normalizarCampos, mesclarCampos, camposFaltantes } = triagem;

// "Hoje" fixo (America/Sao_Paulo) para os testes não dependerem do relógio.
const HOJE = '2026-11-11';
const normalizar = (bruto) => normalizarCampos(bruto, HOJE);

const COMPLETO_COM_DATAS = Object.freeze({
  nome: 'Maria Souza',
  destinos: ['Atacama'],
  data_chegada: '2027-03-10',
  data_partida: '2027-03-15',
  num_viajantes: 2,
  num_criancas: 0,
  email: 'maria@exemplo.com'
});

const COMPLETO_COM_PERIODO = Object.freeze({
  nome: 'Maria Souza',
  destinos: ['Atacama', 'Uyuni'],
  periodo_viagem: '2027-03',
  total_dias: 5,
  num_viajantes: 2,
  num_criancas: 0,
  email: 'maria@exemplo.com'
});

describe('CAMPOS', () => {
  it('lista as 10 chaves da triagem na ordem canônica', () => {
    assert.deepEqual([...CAMPOS], [
      'nome', 'destinos', 'periodo_viagem', 'data_chegada', 'data_partida',
      'total_dias', 'num_viajantes', 'num_criancas', 'idades_criancas', 'email'
    ]);
  });
});

describe('normalizarCampos: números como texto ou número (regressão RC2)', () => {
  for (const campo of ['num_viajantes', 'total_dias']) {
    for (const [entrada, esperado] of [['2', 2], [2, 2], [' 3 ', 3], ['10', 10]]) {
      it(`${campo}: ${JSON.stringify(entrada)} → ${esperado}`, () => {
        const r = normalizar({ [campo]: entrada });
        assert.strictEqual(r.campos[campo], esperado);
        assert.deepEqual(r.descartados, []);
      });
    }
  }

  for (const [entrada, esperado] of [['0', 0], [0, 0], ['2', 2], [2, 2]]) {
    it(`num_criancas: ${JSON.stringify(entrada)} → ${esperado}`, () => {
      const r = normalizar({ num_criancas: entrada });
      assert.strictEqual(r.campos.num_criancas, esperado);
      assert.deepEqual(r.descartados, []);
    });
  }

  const invalidos = [
    ['num_viajantes', 'dois', 'numero_invalido'],
    ['num_viajantes', 2.5, 'numero_invalido'],
    ['num_viajantes', -1, 'numero_invalido'],
    ['num_viajantes', 0, 'fora_da_faixa'], // pelo menos 1 adulto
    ['num_viajantes', 5000, 'fora_da_faixa'],
    ['num_criancas', -1, 'numero_invalido'],
    ['num_criancas', '1.5', 'numero_invalido'],
    ['total_dias', 0, 'fora_da_faixa'],
    ['total_dias', '5 dias', 'numero_invalido']
  ];
  for (const [campo, entrada, motivo] of invalidos) {
    it(`${campo}: ${JSON.stringify(entrada)} é descartado (${motivo})`, () => {
      const r = normalizar({ [campo]: entrada });
      assert.equal(r.campos[campo], undefined);
      assert.deepEqual(r.descartados, [{ campo, motivo }]);
    });
  }
});

describe('normalizarCampos: ausência não é erro', () => {
  it('nulo, vazio, espaços e lista vazia ficam de fora sem entrar em descartados', () => {
    const r = normalizar({
      nome: null, destinos: '', email: undefined, num_viajantes: '', total_dias: '  ',
      idades_criancas: [], periodo_viagem: null, data_chegada: '', data_partida: null
    });
    assert.deepEqual(r.campos, {});
    assert.deepEqual(r.descartados, []);
  });

  it('"não informado", "N/A", "null" e similares (o LLM preenchendo no lugar de null) valem como ausência', () => {
    const r = normalizar({ nome: 'não informado', email: 'N/A', destinos: 'null', periodo_viagem: 'Desconhecido', idades_criancas: 'unknown' });
    assert.deepEqual(r.campos, {});
    assert.deepEqual(r.descartados, []);
  });

  it('entrada que não é objeto → resultado vazio', () => {
    for (const bruto of [null, undefined, 'texto', 7, [], true]) {
      assert.deepEqual(normalizar(bruto), { campos: {}, descartados: [] });
    }
  });

  it('chaves que não são da triagem (quer_humano, intencao, whatsapp…) são ignoradas', () => {
    const r = normalizar({ quer_humano: true, intencao: 'duvida', whatsapp: '5511999999999', num_viajantes: 2 });
    assert.deepEqual(r.campos, { num_viajantes: 2 });
    assert.deepEqual(r.descartados, []);
  });
});

describe('normalizarCampos: período da viagem', () => {
  const validos = [
    ['março de 2027', '2027-03'],
    ['Março/2027', '2027-03'],
    ['marco 2027', '2027-03'],
    ['2027-03', '2027-03'],
    ['2027-03-15', '2027-03'],
    ['03/2027', '2027-03'],
    ['3/2027', '2027-03'],
    ['dezembro de 2026', '2026-12'],
    ['2026-11', '2026-11'] // o mês atual vale: período ≥ mês atual
  ];
  for (const [entrada, esperado] of validos) {
    it(`${JSON.stringify(entrada)} → "${esperado}"`, () => {
      const r = normalizar({ periodo_viagem: entrada });
      assert.equal(r.campos.periodo_viagem, esperado);
      assert.deepEqual(r.descartados, []);
    });
  }

  const ruins = [
    ['2026-10', 'periodo_passado'],
    ['outubro de 2026', 'periodo_passado'],
    ['2027-13', 'periodo_invalido'],
    ['sei lá', 'periodo_invalido'],
    ['março', 'periodo_invalido'], // sem ano
    ['2027', 'periodo_invalido'] // sem mês
  ];
  for (const [entrada, motivo] of ruins) {
    it(`${JSON.stringify(entrada)} é descartado (${motivo})`, () => {
      const r = normalizar({ periodo_viagem: entrada });
      assert.equal(r.campos.periodo_viagem, undefined);
      assert.deepEqual(r.descartados, [{ campo: 'periodo_viagem', motivo }]);
    });
  }
});

describe('normalizarCampos: destinos', () => {
  const validos = [
    ['Salar de Uyuni', ['Uyuni']],
    ['Atacama', ['Atacama']],
    ['atacama e uyuni', ['Atacama', 'Uyuni']],
    ['Uyuni, Atacama', ['Uyuni', 'Atacama']], // ordem em que o cliente citou
    ['San Pedro de Atacama', ['Atacama']],
    ['Santiago do Chile', ['Santiago']],
    ['Atacama, Uyuni e Santiago', ['Atacama', 'Uyuni', 'Santiago']],
    [['atacama', 'Santiago do Chile', 'ATACAMA'], ['Atacama', 'Santiago']], // sem repetir
    ['Atacama, Peru', ['Atacama']] // o que não é destino da operação é ignorado
  ];
  for (const [entrada, esperado] of validos) {
    it(`${JSON.stringify(entrada)} → ${JSON.stringify(esperado)}`, () => {
      const r = normalizar({ destinos: entrada });
      assert.deepEqual(r.campos.destinos, esperado);
      assert.deepEqual(r.descartados, []);
    });
  }

  for (const entrada of ['Peru', 'Chile', ['Peru', 'Bolívia'], 'Machu Picchu']) {
    it(`${JSON.stringify(entrada)} → nenhum destino reconhecido, descartado`, () => {
      const r = normalizar({ destinos: entrada });
      assert.equal(r.campos.destinos, undefined);
      assert.deepEqual(r.descartados, [{ campo: 'destinos', motivo: 'destino_desconhecido' }]);
    });
  }
});

describe('normalizarCampos: datas da viagem', () => {
  it('aceita hoje e datas futuras, em ISO e no formato brasileiro', () => {
    const r = normalizar({ data_chegada: '2026-11-11', data_partida: '10/03/2027' });
    assert.equal(r.campos.data_chegada, '2026-11-11');
    assert.equal(r.campos.data_partida, '2027-03-10');
    assert.deepEqual(r.descartados, []);
  });

  it('data com horário mantém só a data', () => {
    assert.equal(normalizar({ data_chegada: '2027-03-10T00:00:00Z' }).campos.data_chegada, '2027-03-10');
  });

  it('data passada vai para descartados', () => {
    const r = normalizar({ data_chegada: '2026-11-10' });
    assert.equal(r.campos.data_chegada, undefined);
    assert.deepEqual(r.descartados, [{ campo: 'data_chegada', motivo: 'data_passada' }]);
  });

  for (const entrada of ['2027-02-30', '2027-13-01', 'amanhã', '31/02/2027', '2027/03/10']) {
    it(`${JSON.stringify(entrada)} é data inválida`, () => {
      const r = normalizar({ data_partida: entrada });
      assert.equal(r.campos.data_partida, undefined);
      assert.deepEqual(r.descartados, [{ campo: 'data_partida', motivo: 'data_invalida' }]);
    });
  }

  it('partida antes da chegada descarta as duas datas', () => {
    const r = normalizar({ data_chegada: '2027-03-15', data_partida: '2027-03-10' });
    assert.equal(r.campos.data_chegada, undefined);
    assert.equal(r.campos.data_partida, undefined);
    assert.deepEqual(r.descartados, [
      { campo: 'data_chegada', motivo: 'datas_inconsistentes' },
      { campo: 'data_partida', motivo: 'datas_inconsistentes' }
    ]);
  });

  it('partida no mesmo dia da chegada é aceita', () => {
    const r = normalizar({ data_chegada: '2027-03-10', data_partida: '2027-03-10' });
    assert.equal(r.campos.data_partida, '2027-03-10');
  });
});

describe('normalizarCampos: e-mail e nome', () => {
  it('"x@y" é descartado', () => {
    const r = normalizar({ email: 'x@y' });
    assert.equal(r.campos.email, undefined);
    assert.deepEqual(r.descartados, [{ campo: 'email', motivo: 'email_invalido' }]);
  });

  it('e-mail válido é mantido sem espaços nas pontas', () => {
    assert.equal(normalizar({ email: '  maria@exemplo.com ' }).campos.email, 'maria@exemplo.com');
  });

  for (const entrada of ['maria exemplo.com', 'a b@c.com', '@c.com', 'maria@', `${'a'.repeat(250)}@c.com`]) {
    it(`e-mail ${JSON.stringify(entrada.slice(0, 30))} é descartado`, () => {
      assert.deepEqual(normalizar({ email: entrada }).descartados, [{ campo: 'email', motivo: 'email_invalido' }]);
    });
  }

  it('nome é aparado e tem espaços internos reduzidos; aceita acentos', () => {
    assert.equal(normalizar({ nome: '  João   da  Silva ' }).campos.nome, 'João da Silva');
  });

  it('nome sem nenhuma letra (o Conversas usa o telefone quando não há nome) é descartado', () => {
    for (const nome of ['5511999999999', '+55 11 99999-9999', '---']) {
      assert.deepEqual(normalizar({ nome }).descartados, [{ campo: 'nome', motivo: 'nome_invalido' }], nome);
    }
  });

  it('nome com mais de 200 caracteres (limite da coluna do CRM) é descartado', () => {
    assert.deepEqual(normalizar({ nome: 'a'.repeat(201) }).descartados, [{ campo: 'nome', motivo: 'nome_invalido' }]);
    assert.equal(normalizar({ nome: 'a'.repeat(200) }).campos.nome.length, 200);
  });
});

describe('normalizarCampos: idades das crianças', () => {
  const validos = [
    [[5, 8], [5, 8]],
    ['5,8', [5, 8]],
    ['5, 8', [5, 8]],
    [['5', '8'], [5, 8]],
    ['1.5, 8', [1.5, 8]],
    [[0], [0]]
  ];
  for (const [entrada, esperado] of validos) {
    it(`${JSON.stringify(entrada)} → ${JSON.stringify(esperado)}`, () => {
      const r = normalizar({ idades_criancas: entrada });
      assert.deepEqual(r.campos.idades_criancas, esperado);
      assert.deepEqual(r.descartados, []);
    });
  }

  for (const entrada of ['5, oito', [5, 40], [-1], '5 e 8', [5, '']]) {
    it(`${JSON.stringify(entrada)} é descartado por inteiro`, () => {
      const r = normalizar({ idades_criancas: entrada });
      assert.equal(r.campos.idades_criancas, undefined);
      assert.deepEqual(r.descartados, [{ campo: 'idades_criancas', motivo: 'idades_invalidas' }]);
    });
  }

  it('sem crianças (num_criancas = 0) não há idades, mesmo que o extrator mande alguma', () => {
    const r = normalizar({ num_criancas: 0, idades_criancas: [5] });
    assert.deepEqual(r.campos, { num_criancas: 0, idades_criancas: [] });
    assert.deepEqual(r.descartados, []);
  });
});

describe('normalizarCampos: propriedades gerais', () => {
  const BRUTO = Object.freeze({
    nome: 'Maria Souza',
    destinos: 'Atacama e Uyuni',
    periodo_viagem: 'março de 2027',
    total_dias: '5',
    num_viajantes: '2',
    num_criancas: '2',
    idades_criancas: '5, 8',
    email: 'maria@exemplo.com',
    data_chegada: '10/03/2027',
    data_partida: '2027-03-15'
  });
  const CANONICO = {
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
  };

  it('converte uma extração completa para a forma canônica', () => {
    assert.deepEqual(normalizar(BRUTO), { campos: CANONICO, descartados: [] });
  });

  it('é idempotente: normalizar a saída devolve a mesma saída (serve também para dados vindos do CRM)', () => {
    assert.deepEqual(normalizar(CANONICO), { campos: CANONICO, descartados: [] });
  });

  it('descarta dados vencidos que vieram do CRM (datas de uma viagem antiga)', () => {
    const r = normalizar({ ...CANONICO, data_chegada: '2025-06-10', data_partida: '2025-06-15' });
    assert.equal(r.campos.data_chegada, undefined);
    assert.equal(r.campos.data_partida, undefined);
    assert.deepEqual(r.descartados.map((d) => d.motivo), ['data_passada', 'data_passada']);
  });

  it('não altera a entrada', () => {
    const copia = JSON.parse(JSON.stringify({ ...BRUTO, destinos: ['atacama'], idades_criancas: [5, 8] }));
    const antes = JSON.stringify(copia);
    normalizar(copia);
    assert.equal(JSON.stringify(copia), antes);
  });

  it('exige hojeISO válido (AAAA-MM-DD) em vez de aceitar data vencida em silêncio', () => {
    for (const hoje of [undefined, null, '', '2026-13-01', '11/11/2026', '2026-11-11T10:00:00Z', 20261111]) {
      assert.throws(() => normalizarCampos({ nome: 'Ana' }, hoje), TypeError, String(hoje));
    }
  });
});

describe('mesclarCampos', () => {
  it('valores novos substituem os antigos; o que não veio continua como estava', () => {
    const base = { nome: 'Maria', destinos: ['Atacama'], num_viajantes: 2, email: 'a@b.com' };
    const novos = { destinos: ['Uyuni'], total_dias: 5 };
    assert.deepEqual(mesclarCampos(base, novos), {
      nome: 'Maria', destinos: ['Uyuni'], total_dias: 5, num_viajantes: 2, email: 'a@b.com'
    });
  });

  it('zero é um valor: num_criancas 0 substitui 2 e zera as idades', () => {
    const r = mesclarCampos({ num_criancas: 2, idades_criancas: [5, 8] }, { num_criancas: 0 });
    assert.deepEqual(r, { num_criancas: 0, idades_criancas: [] });
  });

  it('nulo, vazio e lista vazia nos novos não apagam o que já se sabe', () => {
    const base = { nome: 'Maria', email: 'a@b.com', num_criancas: 1, idades_criancas: [5] };
    const r = mesclarCampos(base, { nome: null, email: '', idades_criancas: [], num_criancas: undefined });
    assert.deepEqual(r, base);
  });

  it('placeholder do extrator ("N/A", "não informado", "null") não apaga o que já se sabe', () => {
    assert.deepEqual(mesclarCampos({ nome: 'Maria' }, { nome: 'N/A' }), { nome: 'Maria' });
    const base = { nome: 'Maria', email: 'maria@exemplo.com', destinos: ['Atacama'], num_viajantes: 2 };
    const r = mesclarCampos(base, { nome: 'Desconhecido', email: 'não informado', destinos: ['null'], num_viajantes: 'unknown' });
    assert.deepEqual(r, base);
  });

  it('placeholder que já veio na base (dado sujo do CRM) não é propagado', () => {
    assert.deepEqual(mesclarCampos({ nome: 'N/A', email: 'a@b.com' }, {}), { email: 'a@b.com' });
  });

  it('valor novo de verdade continua substituindo, mesmo ao lado de placeholders', () => {
    assert.deepEqual(mesclarCampos({ nome: 'Maria' }, { nome: 'Ana', email: 'N/A' }), { nome: 'Ana' });
  });

  it('o que não é texto nem número (booleano, objeto) não conta como valor', () => {
    assert.deepEqual(mesclarCampos({ nome: 'Ana' }, { nome: true, email: {} }), { nome: 'Ana' });
  });

  it('se depois de mesclar a partida ficar antes da chegada, descarta as duas datas', () => {
    const r = mesclarCampos(
      { data_chegada: '2027-03-10', data_partida: '2027-03-15' },
      { data_partida: '2027-03-08' }
    );
    assert.equal(r.data_chegada, undefined);
    assert.equal(r.data_partida, undefined);
  });

  it('aceita base ou novos ausentes', () => {
    assert.deepEqual(mesclarCampos(null, undefined), {});
    assert.deepEqual(mesclarCampos(undefined, { nome: 'Ana' }), { nome: 'Ana' });
    assert.deepEqual(mesclarCampos({ nome: 'Ana' }, null), { nome: 'Ana' });
  });

  it('ignora chaves fora da triagem', () => {
    assert.deepEqual(mesclarCampos({ lixo: 1 }, { outro: 2, nome: 'Ana' }), { nome: 'Ana' });
  });

  it('não altera os argumentos e devolve listas novas', () => {
    const base = Object.freeze({ destinos: Object.freeze(['Atacama']) });
    const r = mesclarCampos(base, {});
    r.destinos.push('Uyuni');
    assert.deepEqual(base.destinos, ['Atacama']);
  });
});

describe('camposFaltantes', () => {
  it('triagem completa com datas → []', () => {
    assert.deepEqual(camposFaltantes(COMPLETO_COM_DATAS), []);
  });

  it('triagem completa com período + total de dias → []', () => {
    assert.deepEqual(camposFaltantes(COMPLETO_COM_PERIODO), []);
  });

  it('2 crianças e só 1 idade → ["idades_criancas"]', () => {
    assert.deepEqual(
      camposFaltantes({ ...COMPLETO_COM_PERIODO, num_criancas: 2, idades_criancas: [5] }),
      ['idades_criancas']
    );
  });

  it('2 crianças e 2 idades → []; idades a mais também não fecham a conta', () => {
    assert.deepEqual(camposFaltantes({ ...COMPLETO_COM_PERIODO, num_criancas: 2, idades_criancas: [5, 8] }), []);
    assert.deepEqual(
      camposFaltantes({ ...COMPLETO_COM_PERIODO, num_criancas: 1, idades_criancas: [5, 8] }),
      ['idades_criancas']
    );
  });

  it('nada informado → tudo, exceto idades (só se pergunta quando há criança)', () => {
    assert.deepEqual(camposFaltantes({}), [
      'nome', 'destinos', 'periodo_viagem', 'total_dias', 'num_viajantes', 'num_criancas', 'email'
    ]);
  });

  it('mantém a ordem nome, destinos, período, dias, adultos, crianças, idades, e-mail', () => {
    assert.deepEqual(camposFaltantes({ num_criancas: 2 }), [
      'nome', 'destinos', 'periodo_viagem', 'total_dias', 'num_viajantes', 'idades_criancas', 'email'
    ]);
  });

  it('entrada nula ou que não é objeto → tudo faltando, sem exceção', () => {
    for (const campos of [null, undefined, 'x', 3, []]) {
      assert.equal(camposFaltantes(campos)[0], 'nome');
    }
  });

  it('datas completas dispensam período e dias; só a falta de e-mail sobra', () => {
    assert.deepEqual(camposFaltantes({ ...COMPLETO_COM_DATAS, email: undefined }), ['email']);
  });

  it('só uma data (chegada) dispensa o período mas ainda pede o total de dias', () => {
    const { periodo_viagem, total_dias, ...semPeriodoEDias } = COMPLETO_COM_PERIODO;
    assert.deepEqual(camposFaltantes({ ...semPeriodoEDias, data_chegada: '2027-03-10' }), ['total_dias']);
    assert.deepEqual(camposFaltantes({ ...semPeriodoEDias, data_chegada: '2027-03-10', total_dias: 5 }), []);
  });

  it('só o período, sem dias → ["total_dias"]', () => {
    const { total_dias, ...semDias } = COMPLETO_COM_PERIODO;
    assert.deepEqual(camposFaltantes(semDias), ['total_dias']);
  });

  it('datas fora de ordem (partida < chegada) não contam como datas completas', () => {
    assert.deepEqual(
      camposFaltantes({ ...COMPLETO_COM_DATAS, data_chegada: '2027-03-15', data_partida: '2027-03-10' }),
      ['total_dias']
    );
  });

  it('e-mail inválido e nome em branco contam como faltando', () => {
    assert.deepEqual(camposFaltantes({ ...COMPLETO_COM_PERIODO, email: 'x@y' }), ['email']);
    assert.deepEqual(camposFaltantes({ ...COMPLETO_COM_PERIODO, nome: '   ' }), ['nome']);
  });

  it('números como texto contam como informados (regressão RC2)', () => {
    assert.deepEqual(
      camposFaltantes({
        nome: 'Maria',
        destinos: 'Atacama, Uyuni',
        periodo_viagem: 'março de 2027',
        total_dias: '5',
        num_viajantes: '2',
        num_criancas: '2',
        idades_criancas: '5,8',
        email: 'maria@exemplo.com'
      }),
      []
    );
    assert.deepEqual(camposFaltantes({ ...COMPLETO_COM_PERIODO, num_viajantes: '0' }), ['num_viajantes']);
  });

  it('não altera a entrada', () => {
    const copia = JSON.parse(JSON.stringify(COMPLETO_COM_PERIODO));
    camposFaltantes(copia);
    assert.deepEqual(copia, JSON.parse(JSON.stringify(COMPLETO_COM_PERIODO)));
  });
});

describe('PERGUNTAS_GUIA', () => {
  const ESPERADAS = ['nome', 'destinos', 'periodo_viagem', 'total_dias', 'num_viajantes', 'num_criancas', 'idades_criancas', 'email'];

  it('tem uma pergunta de referência para cada campo que pode faltar, e só para eles', () => {
    assert.deepEqual(Object.keys(PERGUNTAS_GUIA).sort(), [...ESPERADAS].sort());
    for (const campo of ESPERADAS) {
      assert.match(PERGUNTAS_GUIA[campo], /\?$/, campo);
    }
  });

  it('cobre tudo o que camposFaltantes pode devolver', () => {
    const possiveis = new Set([
      ...camposFaltantes({}),
      ...camposFaltantes({ num_criancas: 2 }),
      ...camposFaltantes({ ...COMPLETO_COM_PERIODO, num_criancas: 2 })
    ]);
    for (const campo of possiveis) {
      assert.ok(PERGUNTAS_GUIA[campo], `sem pergunta para ${campo}`);
    }
  });

  it('a pergunta do e-mail fala em "e-mail"', () => {
    assert.match(PERGUNTAS_GUIA.email, /e-mail/);
  });

  it('nenhuma pergunta cita preço', () => {
    for (const pergunta of Object.values(PERGUNTAS_GUIA)) {
      assert.doesNotMatch(pergunta, /R\$|US\$|reais|pesos/i);
    }
  });
});

registrarTestesDeCompatibilidade({
  arquivo: 'triagem.js',
  api: ['CAMPOS', 'PERGUNTAS_GUIA', 'normalizarCampos', 'mesclarCampos', 'camposFaltantes'],
  amostras: [
    (api) => api.CAMPOS,
    (api) => api.PERGUNTAS_GUIA,
    (api) => api.normalizarCampos({
      nome: 'Maria', destinos: 'Salar de Uyuni', periodo_viagem: 'março de 2027', total_dias: '5',
      num_viajantes: '2', num_criancas: '1', idades_criancas: '7', email: 'x@y'
    }, HOJE),
    (api) => api.mesclarCampos({ nome: 'Ana', num_criancas: 2, idades_criancas: [1, 2] }, { num_criancas: 0 }),
    (api) => api.camposFaltantes({ ...COMPLETO_COM_PERIODO, num_criancas: 2, idades_criancas: [5] }),
    (api) => api.mesclarCampos({ nome: 'Maria' }, { nome: 'N/A' })
  ]
});

registrarTesteSemCaracteresInvisiveis('triagem.js');
