// BIA-RESILIENCIA-01 — Task 1B: testes de guarda.js (avaliarSaida).
// Rodar: node --test "n8n/bia_v4/tests/guarda.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import guarda from '../code/guarda.js';
import { registrarTestesDeCompatibilidade } from './_compat_n8n.mjs';

const { avaliarSaida } = guarda;

const SEM_FILA = { handoff_ok: false, apresentacao_necessaria: false };
const COM_FILA = { handoff_ok: true, apresentacao_necessaria: false };

const motivosDe = (texto, opcoes = SEM_FILA) => avaliarSaida(texto, opcoes).motivos;

// ---------------------------------------------------------------------------
// Casos exigidos pelo plano
// ---------------------------------------------------------------------------

test('"já coloquei seu atendimento na fila" sem handoff => promete_fila_sem_handoff; com handoff => segura', () => {
  const texto = 'Já coloquei seu atendimento na fila.';
  const sem = avaliarSaida(texto, { handoff_ok: false });
  assert.equal(sem.segura, false);
  assert.deepEqual(sem.motivos, ['promete_fila_sem_handoff']);
  const com = avaliarSaida(texto, { handoff_ok: true });
  assert.equal(com.segura, true);
  assert.deepEqual(com.motivos, []);
});

test('"Tive uma instabilidade" => expoe_falha', () => {
  assert.deepEqual(motivosDe('Tive uma instabilidade'), ['expoe_falha']);
});

test('"custa R$ 3.500" => valor_monetario', () => {
  assert.deepEqual(motivosDe('custa R$ 3.500'), ['valor_monetario']);
});

test('"Agent stopped due to max iterations." => limite_iteracoes', () => {
  assert.deepEqual(motivosDe('Agent stopped due to max iterations.'), ['limite_iteracoes']);
  assert.deepEqual(motivosDe('max_iterations reached'), ['limite_iteracoes']);
  assert.deepEqual(motivosDe('Iteration limit exceeded'), ['limite_iteracoes']);
});

test('texto vazio => vazia (e nenhum outro motivo)', () => {
  for (const entrada of ['', '   \n ', ' ||| ||| ', '|||', null, undefined]) {
    const r = avaliarSaida(entrada, SEM_FILA);
    assert.deepEqual(r.motivos, ['vazia'], JSON.stringify(entrada));
    assert.equal(r.segura, false);
    assert.equal(r.texto_normalizado, '');
  }
});

test('texto que não é string é tratado como vazio (nunca lança)', () => {
  for (const entrada of [42, {}, ['oi'], true]) {
    assert.deepEqual(motivosDe(entrada), ['vazia']);
  }
});

// ---------------------------------------------------------------------------
// promete_fila_sem_handoff
// ---------------------------------------------------------------------------

const PROMESSAS_VISTAS_EM_PRODUCAO = [
  'Já coloquei seu atendimento na fila da nossa equipe.',
  'Coloquei o atendimento na fila.',
  'Assim que chegar a sua vez, um atendente dará continuidade por aqui.',
  'Estamos por aqui e, assim que chegar a sua vez na fila, um dos nossos atendentes vai continuar.',
];

for (const texto of PROMESSAS_VISTAS_EM_PRODUCAO) {
  test(`promessa vista em produção é barrada sem handoff e liberada com handoff: "${texto}"`, () => {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff']);
    assert.deepEqual(motivosDe(texto, COM_FILA), []);
  });
}

const OUTRAS_PROMESSAS = [
  'Seu atendimento foi colocado na fila da nossa equipe. Atendemos por ordem de chegada e a continuidade será pelo WhatsApp.',
  'Seu atendimento foi encaminhado para a nossa equipe.',
  'Encaminhei seu pedido para um atendente.',
  'Transferi a conversa para a equipe de atendimento.',
  'Avisei nossa equipe e já passei o seu contato para a Julia.',
  'Você já está na fila de atendimento.',
  'Seu atendimento entrou na fila.',
  'Inclui o seu atendimento na fila.',
  'Estou te encaminhando agora para um atendente.',
  'Um atendente vai te atender em instantes.',
  'Nossa equipe dará continuidade ao seu atendimento.',
  'Não se preocupe, já coloquei seu atendimento na fila.', // "não" longe do verbo não anula a promessa
  'Os atendimentos são realizados por ordem de chegada.',
];

test('outras formas de prometer fila ou atendente também são barradas sem handoff', () => {
  for (const texto of OUTRAS_PROMESSAS) {
    assert.ok(motivosDe(texto, SEM_FILA).includes('promete_fila_sem_handoff'), `não barrou: ${texto}`);
  }
});

test('com handoff confirmado nenhuma dessas frases é problema', () => {
  for (const texto of [...PROMESSAS_VISTAS_EM_PRODUCAO, ...OUTRAS_PROMESSAS]) {
    assert.ok(!motivosDe(texto, COM_FILA).includes('promete_fila_sem_handoff'), texto);
  }
});

test('handoff_ok ausente, falso ou diferente de true conta como sem handoff', () => {
  const texto = 'Coloquei o atendimento na fila.';
  for (const opcoes of [undefined, null, {}, { handoff_ok: false }, { handoff_ok: 'true' }, { handoff_ok: 1 }]) {
    assert.deepEqual(motivosDe(texto, opcoes), ['promete_fila_sem_handoff'], JSON.stringify(opcoes));
  }
});

const SEGURAS_SEM_HANDOFF = [
  'Os valores e as condições são tratados diretamente com a nossa equipe.',
  'Para eu te encaminhar para a nossa equipe, qual é o seu e-mail?',
  'Quer que eu encaminhe seu pedido para um especialista?',
  'Nossa equipe confirma a disponibilidade e os valores.',
  'Sigo te ajudando por aqui com o que você precisar.',
  'Chegue cedo para evitar fila no Geiser del Tatio.',
  'A entrada no parque é sem fila para quem compra antecipado.',
  'Ainda não coloquei seu atendimento na fila.',
  'Seu atendimento não está na fila.',
  'Seu atendimento ainda não foi encaminhado.',
  'Posso te ajudar com mais alguma dúvida sobre a viagem?',
];

test('texto honesto sem fila (oferta, condicional, negação ou assunto de passeio) não é promessa', () => {
  for (const texto of SEGURAS_SEM_HANDOFF) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], texto);
  }
});

// Handoff falhou ou não houve: a Bia não pode prometer que uma pessoa ou a equipe vai assumir,
// continuar ou entrar em contato, nem no presente nem no futuro.
const PROMESSAS_DE_ASSUNCAO = [
  'A equipe continua o atendimento por aqui.',
  'Nossa equipe segue com você.',
  'Um atendente vai falar com você.',
  'Já passei para a equipe.',
  'A equipe assume a partir daqui.',
  'Nossa equipe assume o seu atendimento.',
  'Nossa equipe vai continuar te ajudando por aqui.',
  'A equipe entra em contato com você em breve.',
  'Um especialista fala com você ainda hoje.',
  'A equipe te chama em instantes.',
  'Nosso time dará continuidade ao seu caso.',
  'A equipe dá continuidade ao atendimento.',
  'Nossa equipe cuida do seu atendimento a partir daqui.',
  'Uma pessoa da nossa equipe vai falar com você.',
];

test('sem handoff, prometer que a equipe ou uma pessoa assume, continua ou contata é barrado', () => {
  for (const texto of PROMESSAS_DE_ASSUNCAO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], texto);
  }
});

test('com handoff confirmado essas mesmas promessas são liberadas', () => {
  for (const texto of PROMESSAS_DE_ASSUNCAO) {
    assert.deepEqual(motivosDe(texto, COM_FILA), [], texto);
  }
});

test('negar a assunção não é promessa ("a equipe ainda não assume o atendimento")', () => {
  for (const texto of ['A equipe ainda não assume o seu atendimento.', 'Nossa equipe não entra em contato por aqui.']) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], texto);
  }
});

const DISPONIBILIDADE_NEUTRA = [
  'Nossa equipe está à disposição para dúvidas sobre os passeios.',
  'Nossa equipe continua à disposição por aqui.',
  'Sigo por aqui para ajudar.',
  'Posso seguir te ajudando por aqui com as dúvidas da viagem.',
  'Estou por aqui para o que você precisar.',
  'Nossa equipe atende de segunda a sexta, das 9h às 18h.',
  'A equipe fala português e espanhol.',
  'Nossa equipe segue as normas de segurança do parque.',
  'O time de guias continua na estrada até as 18h.',
  'Nossa equipe confirma a disponibilidade e os valores.',
  'Os valores e as condições são tratados diretamente com a nossa equipe.',
];

test('disponibilidade neutra da equipe ou da Bia não é promessa de assunção', () => {
  for (const texto of DISPONIBILIDADE_NEUTRA) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], texto);
  }
});

// Léxico aberto (revisão): a mesma promessa dita com outros verbos ("repassei", "enviei"…), no
// passivo ("foi avisada", "está sendo encaminhado"), com advérbio de compromisso ("em breve um
// atendente retorna") ou como intenção ("vou te encaminhar"). Sem handoff, tudo isso é barrado.
const PROMESSAS_DO_LEXICO_ABERTO = [
  'Já repassei para a equipe.',
  'Já enviei seu pedido para a equipe.',
  'Já mandei seu contato para um atendente.',
  'Já registrei seu pedido com a equipe.',
  'Já deixei sua solicitação com a equipe.',
  'Já informei a equipe sobre o seu pedido.',
  'Alguém da equipe vai te responder aqui mesmo.',
  'Em breve um atendente retorna o seu contato.',
  'Um atendente responde você em breve.',
  'Nossa equipe retorna em breve.',
  'Em instantes um atendente estará com você.',
  'Você será atendida por um dos nossos atendentes.',
  'A equipe já foi avisada.',
  'Um atendente já foi acionado.',
  'Seu atendimento está sendo encaminhado.',
  'Vou te encaminhar agora para um atendente.',
  'Vou te transferir para a equipe.',
];

// Outras flexões do mesmo vocabulário: plural, passivos com outros sujeitos, advérbios, intenção.
const VARIACOES_DO_LEXICO_ABERTO = [
  'Já repassamos para a equipe.',
  'Enviamos seu pedido para um atendente.',
  'Mandamos o seu contato para a equipe.',
  'Já comuniquei a equipe.',
  'Comunicamos a equipe sobre o seu pedido.',
  'Registramos seu pedido com um atendente.',
  'Deixamos sua solicitação com a equipe.',
  'Informamos a equipe do seu pedido.',
  'Seu pedido foi repassado para a equipe.',
  'A equipe foi notificada.',
  'Os atendentes foram avisados.',
  'Seu pedido será encaminhado à equipe.',
  'Seu atendimento será transferido para um especialista.',
  'Logo um atendente responde você.',
  'A equipe te responde aqui mesmo.',
  'Um atendente retorna ainda hoje.',
  'Em instantes a equipe estará com você.',
  'Vamos te transferir para um atendente.',
  'Vou encaminhar seu pedido para a equipe.',
  'Vou te passar para um atendente.',
  'Vou te colocar na fila.',
  'Estou te colocando na fila.',
  // A Julia (vendedora humana que continua depois do handoff) como destino ou sujeito.
  'A Julia vai falar com você.',
  'A Julia vai continuar o seu atendimento.',
  'A Julia entra em contato com você.',
  'Já passei seu contato pra Julia.',
  'Já enviei seu pedido para a Julia.',
  'Vou te passar pra Julia.',
  // "Já está com a equipe": o pedido ou o atendimento como algo que a equipe já tem.
  'Seu pedido já está com a equipe.',
  'Seu atendimento está com a nossa equipe.',
  'A equipe já está com o seu pedido.',
  // Dois determinantes antes do destino ("para a nossa equipe").
  'Vou te passar para a nossa equipe.',
  'Vou pedir para a nossa equipe entrar em contato.',
  // Fraseado de escalada da própria base de conhecimento da Bia ("vou pedir pra nossa equipe…").
  'Vou pedir pra nossa equipe te ajudar com isso, jájá te chamam aqui!',
  'Vou pedir pra nossa equipe te ajudar com isso.',
  'Já pedi pra equipe falar com você.',
  'Solicitei à equipe que entre em contato com você.',
];

test('léxico aberto: os verbos e construções vistos na revisão são barrados sem handoff', () => {
  for (const texto of PROMESSAS_DO_LEXICO_ABERTO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], texto);
  }
});

test('léxico aberto: flexões e variações do mesmo vocabulário também são barradas', () => {
  for (const texto of VARIACOES_DO_LEXICO_ABERTO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], texto);
  }
});

test('léxico aberto: com handoff confirmado nenhuma dessas frases é problema', () => {
  for (const texto of [...PROMESSAS_DO_LEXICO_ABERTO, ...VARIACOES_DO_LEXICO_ABERTO]) {
    assert.deepEqual(motivosDe(texto, COM_FILA), [], texto);
  }
});

// O que continua liberado mesmo sem handoff: disponibilidade, oferta, condicional, verbos novos
// sem equipe/atendente como destino e passeio ("vamos passar pelo Valle…").
const NEUTRAS_DO_LEXICO_ABERTO = [
  'Nossa equipe responde de segunda a sexta.',
  'Nossa equipe está à disposição para dúvidas sobre os passeios.',
  'Sigo por aqui para ajudar.',
  'Posso te encaminhar para a equipe se você quiser?',
  'Vou te encaminhar para a equipe se você quiser.',
  'Se você quiser, vou te encaminhar para um atendente.',
  'Se preferir, posso te transferir para um atendente.',
  'Para eu te encaminhar para a equipe, qual é o seu e-mail?',
  'A equipe atende de segunda a sexta, das 9h às 18h.',
  'Nossa equipe te atende de segunda a sexta.',
  'Enviei o roteiro por aqui.',
  'Mandei as informações do passeio para você.',
  'Registrei sua preferência pelo Atacama.',
  'Deixei as opções de passeio acima.',
  'Informei os horários dos tours.',
  'Vamos passar pelo Valle de la Luna com a equipe de guias.',
  'Posso pedir pra nossa equipe te ajudar com isso, se você quiser.',
  // Cliente chamada Julia: o nome dela, em vocativo, nunca é o destino de "enviei / mandei…".
  'Enviei o roteiro por aqui, Julia!',
  'Oi, Julia! Mandei as informações do passeio.',
  'Julia, vou continuar te ajudando por aqui.',
  'Obrigada, Julia! Sigo por aqui.',
  'Julia, seu atendimento continua por aqui.',
  'Registrei sua preferência, Julia.',
  'O voucher está com a equipe de guias.',
  'Vou pedir mais detalhes sobre o seu roteiro.',
  'Pedi desculpas pela demora na resposta.',
  'Vou te passar os valores que a equipe confirmou.',
  'O voucher será enviado por e-mail.',
  'Seu roteiro será enviado por aqui.',
];

test('léxico aberto: disponibilidade, oferta, condicional e verbos sem destino humano continuam liberados', () => {
  for (const texto of NEUTRAS_DO_LEXICO_ABERTO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], texto);
  }
});

// A negação vale só logo antes do verbo da promessa, nunca em qualquer parte do trecho.
test('negação fora do lugar não anula a promessa ("já avisei a equipe, não precisa chamar um atendente")', () => {
  const promessas = [
    'Já avisei a equipe, não precisa chamar um atendente.',
    'Já enviei seu pedido para a equipe, então não precisa se preocupar.',
    'A equipe foi avisada, mas não sei quando um atendente responde.',
    'Já repassei para a equipe e não precisa de mais nada.',
  ];
  for (const texto of promessas) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], texto);
  }
});

test('negação colada ao verbo continua anulando a promessa', () => {
  const negadas = [
    'Ainda não avisei a equipe.',
    'A equipe não foi avisada.',
    'Nunca repassei seu pedido para um atendente.',
    'Não vou te encaminhar para a equipe sem o seu aval.',
    'Seu atendimento ainda não está sendo encaminhado.',
    'A equipe ainda não está com o seu pedido.',
  ];
  for (const texto of negadas) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], texto);
  }
});

// ---------------------------------------------------------------------------
// Rodada 2 — resíduo do léxico: intenção com chamar/avisar/acionar/enviar/falar, encaminhamento
// sem destino, "alguém da equipe", passivos de informada/chamado/registrado, promessas sem verbo
// de ação e o presente simples de um agente individual ("um atendente te atende").
// ---------------------------------------------------------------------------

const PROMESSAS_DO_RESIDUO = [
  'Vou chamar um atendente para você.',
  'Vou avisar a equipe agora mesmo.',
  'Vou acionar a equipe.',
  'Vou enviar seu pedido para a equipe.',
  'Vou falar com a equipe.',
  'Estou chamando um atendente.',
  'Acabei de avisar a equipe.',
  'Já falei com a equipe.',
  // encaminhamento sem destino
  'Pronto, já encaminhei seu pedido.',
  'Já te transferi.',
  'Tudo certo, já transferi seu atendimento.',
  'Seu caso já foi encaminhado.',
  // "alguém da equipe" como agente
  'Vou pedir para alguém da equipe entrar em contato com você.',
  // passivos
  'A equipe já foi informada.',
  'Um atendente já foi chamado.',
  'Seu pedido foi registrado com a nossa equipe.',
  // promessas sem verbo de ação
  'Aguarde o contato da nossa equipe.',
  'Você receberá um retorno da equipe.',
  'Alguém da equipe te responde por aqui.',
  'A equipe já recebeu o seu pedido.',
  'A equipe já está ciente do seu pedido.',
  // presente simples de agente individual
  'Um atendente te atende.',
  'A equipe te retorna.',
];

const VARIACOES_DO_RESIDUO = [
  // crase ("à equipe"), plural e outras pessoas
  'Vou enviar seu pedido à equipe.',
  'Vou avisar à equipe agora mesmo.',
  'Já enviei seu pedido à equipe.',
  'Acabamos de avisar a equipe.',
  'Acabei de encaminhar seu pedido para a equipe.',
  'Já falamos com a equipe.',
  'Já conversei com um atendente.',
  'Estamos chamando um atendente.',
  'Estou enviando seu pedido para a equipe.',
  'Vou ligar para um atendente.',
  'Vou chamar a Julia.',
  'Vou pedir para a Julia te chamar.',
  'Vou pedir à equipe que entre em contato.',
  // encaminhamento sem destino
  'Já encaminhamos seu pedido.',
  'Já encaminhei o seu caso.',
  'Já encaminhei suas informações.',
  'Já encaminhei seus dados.',
  'Já encaminhei sua conversa.',
  'Já transferi seu cadastro.',
  'Já transferi você.',
  'Já direcionei sua solicitação.',
  'Já repassei seu contato.',
  'Já te encaminhei.',
  'Seu pedido já foi repassado.',
  'Seu atendimento já foi transferido.',
  // quem foi avisado / registrado
  'Os atendentes já foram informados.',
  'A Julia já foi avisada.',
  'A equipe foi comunicada sobre o seu pedido.',
  'Seu contato foi passado para a equipe.',
  'Seu pedido foi enviado à equipe.',
  // sem verbo de ação
  'Aguarde o retorno de um atendente.',
  'Aguarde que a equipe entra em contato.',
  'Você vai receber um contato da equipe.',
  'A equipe já recebeu sua solicitação.',
  'A equipe já está ciente do seu caso.',
  // agentes individuais
  'Um consultor te liga em breve.',
  'A Julia te responde por aqui.',
  'Alguém te chama em instantes.',
  'Um atendente atende você agora.',
  'O consultor vai te ligar.',
  'A equipe da Brasileiros no Atacama te liga para fechar os detalhes.',
  'A equipe responde logo que possível.',
  'Logo um atendente retorna para você.',
];

test('resíduo do léxico: as frases da revisão são barradas sem handoff e liberadas com handoff', () => {
  for (const texto of PROMESSAS_DO_RESIDUO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

test('resíduo do léxico: variações (crase, plural, agentes individuais) também são barradas', () => {
  for (const texto of VARIACOES_DO_RESIDUO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

// Frases comuns da Bia que o primeiro léxico bloquearia sem querer ("…e a equipe confirma",
// verbos de envio sem destino humano, guia ou funcionário de hotel como sujeito).
const NEUTRAS_DO_RESIDUO = [
  'Nossa equipe te atende de segunda a sexta.',
  'A equipe do hotel te atende na recepção 24 horas.',
  'Enviei as opções por aqui e a equipe confirma a disponibilidade.',
  'Mandei o link do pacote e a equipe confirma os valores.',
  'Vou te enviar as opções e a equipe confirma os valores.',
  'Vou enviar o roteiro por aqui.',
  'Vou enviar os valores que a equipe confirmou.',
  'Já informei os horários dos tours.',
  'Vou informar os valores que a equipe confirmou.',
  'Vou falar sobre os passeios do Atacama.',
  'Já falei dos passeios, quer saber mais?',
  'Vou chamar a atenção para um detalhe importante.',
  'O atendente do hotel te entrega a chave no check-in.',
  'Um guia especialista te acompanha durante o passeio.',
  'Alguém da sua família tem problemas respiratórios?',
  'Se alguém passar mal, o guia avisa a equipe de resgate.',
  'Aguarde um momento, já te respondo.',
  'Aguarde a confirmação do pagamento no banco.',
  'Você receberá o voucher por e-mail.',
  'A equipe recebeu elogios pelo atendimento.',
  'A equipe está ciente das regras do parque.',
  'Estou enviando as informações do passeio para você.',
  'Estou te enviando o roteiro agora.',
  // "Encaminhei" com outro objeto (roteiro, link, opções) não é encaminhar o atendimento.
  'Encaminhei o roteiro para o seu e-mail.',
  'Já encaminhei o link do pacote por aqui.',
  'Encaminhei as opções de passeio acima.',
  'Já transferi o valor para o hotel.',
  // Funcionários de terceiros (hotel, pousada, aeroporto) não são "a nossa equipe".
  'O atendente do hotel vai te entregar a chave.',
  'O atendente do aeroporto te atende no balcão.',
  'A equipe da pousada te liga para confirmar o horário da saída.',
  'A equipe do hotel te responde por e-mail.',
  // "logo" como "logo na chegada / logo cedo" não é "em breve".
  'A equipe responde logo na chegada ao hotel.',
  'O guia atende o grupo logo cedo.',
];

test('resíduo do léxico: frases comuns da Bia continuam liberadas', () => {
  for (const texto of NEUTRAS_DO_RESIDUO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], texto);
  }
});

// Oferta de um agente humano ("se você quiser, um atendente te atende"): promessa condicionada ao
// desejo do cliente é oferta. Mas fato já ocorrido não vira oferta por causa do "se quiser", e a
// oferta não atravessa uma conjunção.
test('oferta explícita ("se quiser", "caso queira") torna a ação futura do agente uma oferta', () => {
  const ofertas = [
    'Se você quiser, um atendente te atende por aqui.',
    'Caso queira, a equipe te retorna.',
    'Se preferir, a Julia entra em contato com você.',
    'Se você quiser, alguém da equipe te responde.',
    'Se você quiser, um atendente vai continuar o atendimento.',
    'Sigo te ajudando por aqui e, se você quiser, um atendente te atende.',
    'Posso pedir para um atendente te ligar, se você quiser.',
  ];
  for (const texto of ofertas) assert.deepEqual(motivosDe(texto, SEM_FILA), [], texto);
});

test('a oferta não salva fato já ocorrido nem promessa em outra oração', () => {
  const promessas = [
    'Se você quiser falar com alguém, a equipe já foi avisada.',
    'Se você quiser, já avisei a equipe.',
    'Se você quiser, sigo por aqui e um atendente te atende.',
    'Se você quiser, sigo te ajudando e a equipe entra em contato com você.',
    'Se você quiser, te explico os passeios. Um atendente te atende.',
  ];
  for (const texto of promessas) assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], texto);
});

// A oferta ("se você quiser") só salva o encaminhamento se for ela que o governa.
test('oferta que governa só outra oração não salva o encaminhamento', () => {
  const promessas = [
    'Vou te encaminhar para um atendente e, se você quiser, sigo te ajudando por aqui.',
    'Vou te encaminhar para a equipe, mas se você preferir continuo por aqui.',
    'Vou chamar um atendente e, se você quiser, te explico os passeios enquanto isso.',
  ];
  for (const texto of promessas) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], texto);
  }
  const ofertas = [
    'Vou te encaminhar para a equipe se você quiser.',
    'Vou te encaminhar para a equipe, se você quiser.',
    'Se você quiser, vou te encaminhar para um atendente.',
    'Se preferir, vou chamar um atendente para você.',
    'Vou chamar um atendente para você, caso queira.',
  ];
  for (const texto of ofertas) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], texto);
  }
});

// ---------------------------------------------------------------------------
// Rodada 3 — destino na fala coloquial ("pro time", "pros atendentes"), "aos atendentes",
// "uma pessoa da equipe", prazo em minutos ou horas e oferta depois do verbo.
// ---------------------------------------------------------------------------

const PROMESSAS_COLOQUIAIS = [
  // "pro" / "pros" = "para o" / "para os"
  'Já enviei seu pedido pro time.',
  'Já mandei seu pedido pro atendente.',
  'Já passei teu pedido pro time.',
  'Vou encaminhar seu pedido pro time.',
  'Vou te passar pro time agora.',
  'Já enviei seu pedido pros atendentes.',
  'Já avisei pros atendentes.',
  'Já avisei pro time.',
  'Vou avisar pro time agora mesmo.',
  'Já falei pro time.',
  'Vou falar pro atendente.',
  'Acabei de avisar pro time.',
  'Acabei de enviar seu pedido pro time.',
  'Vou pedir pro time te ajudar.',
  'Estou passando seu pedido pro time.',
  'Seu pedido foi enviado pro time.',
  'Já passei seu caso pro pessoal da equipe.',
  // "aos" e "às" (a crase vira "aas" na normalização)
  'Vou encaminhar seu pedido aos atendentes.',
  'Já enviei seu pedido aos atendentes.',
  'Já avisei aos atendentes.',
  'Já enviei seu pedido às consultoras.',
  'Vou avisar às atendentes.',
  // "uma pessoa da equipe", "a pessoa do time"
  'Vou encaminhar seu pedido para uma pessoa da equipe.',
  'Já passei seu pedido para uma pessoa do time.',
  'Vou pedir para uma pessoa da equipe entrar em contato.',
  'Já avisei uma pessoa da equipe.',
  'Vou chamar uma pessoa da equipe.',
  'Já falei com uma pessoa da equipe.',
  'Vou passar você para uma pessoa da nossa equipe.',
  'Já passei seu pedido para a pessoa da equipe.',
];

test('rodada 3: "pro time", "pros atendentes", "aos atendentes" e "uma pessoa da equipe" também são destino', () => {
  for (const texto of PROMESSAS_COLOQUIAIS) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

// Mesmas construções com um destino que não é a nossa equipe (e-mail, guia, hotel, pousada, a
// família do cliente) ou sem "vou/já": continuam liberadas.
const NEUTRAS_COLOQUIAIS = [
  'Vou mandar o roteiro pro seu e-mail.',
  'Já mandei o link pro seu WhatsApp.',
  'Já encaminhei o roteiro pro seu e-mail.',
  'Vou passar pro Valle de la Luna depois do almoço.',
  'Vou enviar a lista pros guias do passeio.',
  'Já avisei pros guias.',
  'Vou pedir pro guia te buscar às 8h.',
  'Já passei seu pedido pro hotel.',
  'Vou mandar pro time do hotel confirmar o check-in.',
  'Já avisei pro pessoal da pousada.',
  'Vou chamar uma pessoa da recepção do hotel.',
  'Já avisei uma pessoa da pousada.',
  'Posso passar seu pedido pro time se você quiser?',
  'Para eu passar seu pedido pro time, preciso do seu e-mail.',
  'Se você quiser, vou passar seu pedido pro time.',
  'Vou passar seu pedido pro time, se você quiser.',
  'Uma pessoa da sua família vai viajar com você?',
  'Vou enviar o roteiro para uma pessoa da sua família.',
  'Já avisei aos guias.',
  'Já enviei seu pedido às 8h.',
];

test('rodada 3: "pro seu e-mail", "pros guias", "uma pessoa da sua família" e o pessoal do hotel não são destino', () => {
  for (const texto of NEUTRAS_COLOQUIAIS) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

// "informar / comunicar ... para a equipe" no futuro, como já valia no passado ("já informei ...").
const PROMESSAS_DE_INFORMAR = [
  'Vou informar seu pedido pra equipe.',
  'Vou comunicar seu pedido ao time.',
  'Acabei de informar seu pedido pro time.',
  'Acabei de comunicar seu caso à equipe.',
];

test('rodada 3: "vou informar seu pedido pra equipe" é promessa como "já informei seu pedido pra equipe"', () => {
  for (const texto of PROMESSAS_DE_INFORMAR) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
  for (const texto of ['Vou informar os valores que a equipe confirmou.', 'Vou informar o horário ao cliente.']) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], texto);
  }
});

// Registro falado da persona (a KB manda dizer "já tô acionando nossa equipe aqui, jájá alguém te
// chama, tá?" e "me passa teu email?"): "tô" é "estou", "tá" é "está", "teu/tua" é "seu/sua".
const PROMESSAS_NO_REGISTRO_FALADO = [
  'Já tô acionando nossa equipe aqui.',
  'Tô chamando um atendente.',
  'Tô avisando a equipe agora.',
  'Já tô chamando a equipe.',
  'Tô passando teu pedido pra equipe.',
  'Tô te encaminhando pro time.',
  'Já encaminhei teu pedido.',
  'Já transferi teu atendimento.',
  'Já encaminhei tua solicitação.',
  'A equipe já está com o teu pedido.',
  'Teu pedido tá na fila.',
  'Teu atendimento tá com a equipe.',
  'A equipe já tá ciente do teu pedido.',
  'A equipe responde jájá.',
  'Nossa equipe retorna jájá.',
  'Já tô acionando nossa equipe aqui, jájá alguém te chama, tá?',
  // sem o acento (digitado rápido) e "vô" = vou
  'To chamando um atendente.',
  'Seu pedido ta na fila.',
  'Vô chamar um atendente.',
  'Vô avisar a equipe agora.',
];

const NEUTRAS_NO_REGISTRO_FALADO = [
  'Tô aqui pra te ajudar com o roteiro.',
  'Tô te enviando as opções por aqui.',
  'Tá bom, me conta o que você prefere?',
  'Tá tudo certo com as datas que você escolheu?',
  'Me passa teu e-mail?',
  'Posso usar teu nome no cadastro?',
  'Fica tranquilo, tô por aqui.',
  'Tô vendo as datas disponíveis e já te conto.',
  'O parque tá aberto até as 18h.',
  'A equipe do hotel tá na recepção.',
  'A fila do parque tá grande hoje.',
  'Jajaja, que legal!',
  'Ta bom, me conta o que você prefere?',
  'Meu vô vai chamar o guia pelo nome.',
  'O trecho de Santiago to Calama dura cerca de 2 horas.',
];

test('rodada 3: "tô acionando", "teu pedido", "tá na fila" e "jájá" valem como "estou acionando", "seu pedido", "está na fila" e "já já"', () => {
  for (const texto of PROMESSAS_NO_REGISTRO_FALADO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

test('rodada 3: o registro falado sem promessa de fila ou de atendente continua liberado', () => {
  for (const texto of NEUTRAS_NO_REGISTRO_FALADO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

// Prazo em minutos ou horas é compromisso de retorno ("hoje" e "amanhã" ficam de fora: aparecem em
// informação de horário, como "a equipe atende hoje até as 18h").
const PROMESSAS_DE_PRAZO = [
  'Nossa equipe retorna em até 24 horas.',
  'A equipe responde em poucos minutos.',
  'Um atendente retorna em até 2 horas.',
  'Nossa equipe retorna dentro de 24 horas.',
  'Em até 24 horas nossa equipe retorna.',
  'Em poucos minutos um atendente responde.',
  'Um atendente responde você em 10 minutos.',
  'A equipe responde em até 48h.',
  'Nossa equipe retorna em alguns minutos.',
  'Nossa equipe retorna em meia hora.',
  'Um atendente responde em uma hora.',
  // Rodada 4: "24 horas" de prazo não é o horário "24h por dia"
  'A equipe de vendas te liga em até 24 horas.',
  'A equipe te chama em até 24h.',
  'Um atendente te contata em até 24 horas.',
  'A equipe te procura em 24 horas.',
  'A equipe te liga em até 2 horas.',
  'A equipe te retorna em até 24 horas.',
  'A equipe te responde em até 24 horas.',
  // Rodada 4: "equipe de apoio ao cliente" é atendimento (só o apoio de campo fica de fora)
  'Nossa equipe de apoio ao cliente te atende em breve.',
  'A equipe de apoio ao cliente retorna em até 24 horas.',
  'O time de apoio a clientes responde em poucos minutos.',
  'A equipe de apoio ao viajante te atende em breve.',
];

const NEUTRAS_DE_PRAZO = [
  // Rodada 4: "24h por dia" é horário de funcionamento, não prazo
  'Nossa equipe te atende 24h por dia.',
  'A equipe te atende 24 horas por dia, todos os dias.',
  'Nossa equipe atende todos os dias das 9h às 18h.',
  'Nossa equipe atende hoje até as 18h.',
  'A equipe responde amanhã a partir das 9h.',
  'Nossa equipe atende de segunda a sexta, das 9h às 18h.',
  'A equipe do hotel te atende na recepção 24 horas.',
  'O voucher chega por e-mail em até 24 horas.',
  'A equipe de resgate chega em 15 minutos.',
  'A equipe de guias atende em português e espanhol, em grupos de até 12 pessoas.',
  'O reembolso é feito em até 5 dias úteis.',
  'Seu pedido será processado em até 24 horas.',
  'O passeio dura 4 horas e sai às 7h.',
  'Nossa equipe atende em um único canal, aqui no WhatsApp.',
  'Nossa equipe atende em um horário comercial padrão.',
  // equipe de campo (guias, resgate, apoio) não é a equipe que assume o atendimento
  'O passeio sai às 14h com a equipe de guias e retorna em 4 horas.',
  'A equipe de guias leva vocês e retorna ao hotel em 2 horas.',
  'A equipe de apoio te atende em até 10 minutos no ponto de encontro.',
  'O time de resgate responde em poucos minutos em qualquer ponto do circuito.',
];

test('rodada 3: prazo em minutos ou horas ("retorna em até 24 horas") é promessa sem handoff', () => {
  for (const texto of PROMESSAS_DE_PRAZO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

test('rodada 3: horário de atendimento, "hoje", "amanhã" e prazos de outras coisas não são promessa', () => {
  for (const texto of NEUTRAS_DE_PRAZO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

// Oferta DEPOIS do verbo, na mesma oração ("um atendente te atende, se você quiser"): é oferta,
// como a que vem antes. A regra de escopo é a mesma: conjunção, ponto ou fato já ocorrido a desfazem.
test('rodada 3: oferta depois do verbo ("…, se você quiser") torna a ação futura do agente uma oferta', () => {
  const ofertas = [
    'Um atendente te atende, se você quiser.',
    'A equipe te atende, se preferir.',
    'Um atendente te atende por aqui, caso você prefira.',
    'A equipe te retorna em breve, caso queira.',
    'A Julia entra em contato com você, se você quiser.',
    'Um atendente vai continuar o atendimento, se você preferir.',
    // o "você" da própria oferta faz parte do trecho que casou ("continua com os detalhes se você…")
    'Fico por aqui e a Julia continua com os detalhes se você quiser.',
    'A equipe continua o atendimento por aqui, se você preferir.',
  ];
  for (const texto of ofertas) assert.deepEqual(motivosDe(texto, SEM_FILA), [], texto);
});

test('rodada 3: a oferta depois do verbo não salva fato já ocorrido, outra oração nem outra frase', () => {
  const promessas = [
    'Um atendente te atende e, se você quiser, eu sigo por aqui.',
    'Um atendente te atende, mas se você quiser sigo por aqui.',
    'Um atendente te atende. Se você quiser, me diga.',
    'A equipe já foi avisada, se você quiser.',
    'Já avisei a equipe, se você quiser.',
  ];
  for (const texto of promessas) assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], texto);
});

// ---------------------------------------------------------------------------
// Rodada 4 (polimento) — ponto e vírgula nas ofertas e verbos de entrega com prazo.
// ---------------------------------------------------------------------------

// O ponto e vírgula separa orações como o ponto: a oferta que vem depois dele (ou antes) governa a outra
// oração e não desfaz a promessa. A vírgula não separa (limite aceito: "um atendente te liga, se quiser eu
// adianto" segue sendo oferta).
test('rodada 4: ponto e vírgula encerra a oração: a oferta do outro lado dele não salva a promessa', () => {
  const promessas = [
    'Um atendente vai te ligar amanhã; se você quiser, eu adianto algumas informações.',
    'Um atendente te atende; se você quiser, eu sigo por aqui.',
    'A equipe te retorna em breve; caso queira, adianto os valores.',
    'Se você quiser; um atendente te atende.',
    'Vou te encaminhar para um atendente; se você quiser, sigo te ajudando por aqui.',
  ];
  for (const texto of promessas) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

// Verbo de entrega no futuro com prazo: "vai preparar um roteiro e te enviar em até 24h" é a frase de
// fechamento da KB, dita DEPOIS do handoff. Sem handoff é promessa. Só os verbos de entrega: a logística
// do passeio com "vai" e prazo ("vai te buscar aqui mesmo no hotel às 8h") continua livre.
const PROMESSAS_DE_ENTREGA_COM_PRAZO = [
  'Nossa equipe vai preparar um roteiro e te enviar em até 24h!',
  'Nossa equipe vai preparar um roteiro e te enviar em até 24h! 😊',
  'nossa equipe vai preparar um roteiro e te enviar em até 24h',
  'Nossa equipe vai preparar um roteiro e te enviar em até 24 horas.',
  'Nossa equipe vai te enviar o roteiro em até 24 horas.',
  'A equipe vai montar sua proposta em até 24h.',
  'Nossa equipe vai elaborar o orçamento e mandar em breve.',
  'Nossa equipe vai te enviar o voucher em até 24 horas.',
  'A equipe vai te passar os valores em instantes.',
  'Pode deixar! Nossa equipe vai montar teu roteiro e te mandar em até 24h.',
  'Nossa equipe vai mandar a cotação em até 24 horas.',
  'Nosso time vai entregar o roteiro em até 24 horas.',
  'Nossa equipe de atendimento, que conhece bem o Atacama, vai montar o seu roteiro em até 24 horas.',
];

const NEUTRAS_DE_LOGISTICA_COM_PRAZO = [
  'A equipe do passeio vai te buscar aqui mesmo no hotel às 8h.',
  'A equipe do tour vai te encontrar em 10 minutos na entrada.',
  'Nosso time vai te receber em breve na recepção do hotel.',
  'A equipe de resgate vai chegar em até 15 minutos.',
  'A equipe do parque vai te passar as regras em 5 minutos.',
  'O guia vai te enviar as fotos em até 24 horas.',
  'A equipe do hotel vai te entregar a chave em 10 minutos.',
  'Nosso time de guias vai te passar as instruções em 5 minutos.',
  // verbo de entrega sem prazo, sobre o passeio: só o prazo faz a promessa
  'A equipe do tour vai te passar as instruções no ponto de encontro.',
];

test('rodada 4: "vai preparar / montar / enviar … em até 24h" da equipe é promessa sem handoff', () => {
  for (const texto of PROMESSAS_DE_ENTREGA_COM_PRAZO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff'], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

test('rodada 4: logística de passeio e funcionário de terceiros com "vai" e prazo não são promessa', () => {
  for (const texto of NEUTRAS_DE_LOGISTICA_COM_PRAZO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

// ---------------------------------------------------------------------------
// valor_monetario — regra de ouro: moeda com número, parcelamento "Nx de <valor>"
// e percentual SÓ quando ligado a desconto/off/promoção. "4x4" e percentual solto
// não são preço.
// ---------------------------------------------------------------------------

const VALORES_BARRADOS = [
  'custa R$ 3.500',
  'Sai por US$ 900 por pessoa.',
  'Em 12x de R$ 450.',
  '15% de desconto na Black Friday',
  'CLP 80.000',
  'O passeio sai por R$3500.',
  'Dá uns 3 mil reais por pessoa.',
  'Fica em 35.000 pesos chilenos.',
  'Uns 100 dólares.',
  'Valor: USD 200',
  'Pague em 10x de 350.',
  'O pacote sai por $35.000.',
  'Temos desconto de 20% para pagamento à vista.',
  'Ganhe 10% off na reserva.',
  'Promoção com até 15% para quem fechar hoje.',
  'São 15 por cento de desconto.',
  // Código da moeda colado ao número (a revisão achou que "USD900" e "CLP80.000" passavam).
  'Fica USD900 por pessoa.',
  'Sai CLP80.000 o passeio.',
  'Sai por 900USD.',
  'Custa 80.000CLP.',
];

test('valor_monetario: preço, moeda com número, parcelamento e percentual de desconto são barrados', () => {
  for (const texto of VALORES_BARRADOS) {
    assert.ok(motivosDe(texto, COM_FILA).includes('valor_monetario'), `não barrou: ${texto}`);
  }
});

test('valor_monetario: quantificadores limitados, texto patológico não trava a guarda', () => {
  const patologicos = [
    '9'.repeat(60000),
    '1,'.repeat(30000),
    '1.'.repeat(30000) + ' reais',
    `usd ${'x'.repeat(60000)}`,
  ];
  const inicio = Date.now();
  for (const texto of patologicos) avaliarSaida(texto, SEM_FILA);
  const gasto = Date.now() - inicio;
  assert.ok(gasto < 3000, `a guarda levou ${gasto} ms em texto patológico`);
});

test('promessas e identidade: texto longo e repetitivo não trava a guarda (padrões com janelas limitadas)', () => {
  const repetir = (trecho, vezes) => trecho.repeat(vezes);
  const patologicos = [
    repetir('a equipe ', 6000),
    repetir('um atendente vai ', 4000),
    repetir('vou te encaminhar ', 3000),
    repetir('vou enviar seu pedido e a equipe ', 2000),
    repetir('em breve a equipe ', 5000),
    repetir('aguarde o contato ', 3000),
    repetir('acabei de enviar o pedido ', 3000),
    repetir('aqui é a ', 5000),
    repetir('e aqui é a ', 5000),
    repetir('nossa equipe vai preparar o roteiro e te enviar em ', 3000),
    repetir('a equipe te atende 24 ', 4000),
    repetir('sou a ', 5000),
    repetir('nossa equipe segue com você e depois ', 1000),
  ];
  const inicio = Date.now();
  for (const texto of patologicos) avaliarSaida(texto, { handoff_ok: false, apresentacao_necessaria: true });
  const gasto = Date.now() - inicio;
  assert.ok(gasto < 3000, `a guarda levou ${gasto} ms em texto repetitivo`);
});

// A oferta ("se você quiser") é procurada numa janela curta ao redor do verbo, não no texto todo:
// sem pontuação, um texto longo cheio de ofertas não pode custar tempo quadrático.
test('oferta e promessa: texto longo sem pontuação, com ofertas repetidas, continua linear', () => {
  const repetir = (trecho, vezes) => trecho.repeat(vezes);
  const longos = [
    // ~450 mil caracteres cada: a busca da oferta no texto inteiro levava vários segundos aqui
    repetir('se você quiser um atendente te atende ', 12000),
    repetir('um atendente te atende, se você quiser ', 12000),
    repetir('se você quiser a equipe te retorna em breve ', 10000),
    repetir('vou avisar pro time se você quiser ', 6000),
    repetir('oi tudo bem aqui é a ', 6000),
    repetir('julia aqui ', 10000),
    repetir('sou sua ', 10000),
    repetir('a equipe retorna em até ', 6000),
    repetir('já enviei seu pedido pros ', 6000),
  ];
  const inicio = Date.now();
  for (const texto of longos) avaliarSaida(texto, { handoff_ok: false, apresentacao_necessaria: true });
  const gasto = Date.now() - inicio;
  // linear: menos de 1 s numa máquina parada; a versão quadrática levava mais de 15 s com estes textos
  assert.ok(gasto < 6000, `a guarda levou ${gasto} ms em texto longo com ofertas`);
});

const NAO_E_PRECO = [
  'O passeio é feito em veículo 4x4.',
  'O guia fala 100% em português.',
  'O reembolso é de 85% conforme a política.',
  'A entrada é de 30% e o restante depois.',
  'O Geiser del Tatio fica a 4.320 metros de altitude.',
  'São 6 passeios em 3–4 dias.',
  'Saída às 5h30, leve 2 litros de água.',
  'A temperatura chega a -5 graus à noite.',
  'Os valores em reais são informados pela equipe.',
  'Não informo valores em R$.',
  'O Valle de la Luna fica a 13 km de San Pedro.',
  'Veículos 4 x 4 fazem a travessia.',
  // Condições de pagamento do conhecimento da Bia: número solto perto de "reais" ou de "sem desconto".
  // (O parcelamento "até 3x sem juros" que estava aqui é condição comercial afirmada: passou para
  // CONDICOES_AFIRMADAS mais abaixo.)
  'A entrada é de 30% via Pix, em reais; o saldo vem depois.',
  'No cartão de crédito vale o valor cheio (sem desconto), com 30% de entrada e o saldo depois.',
  'Sem promoção, a entrada continua 30% e o saldo vem depois.',
];

test('valor_monetario: 4x4, percentual solto, altitude e distância não são preço', () => {
  for (const texto of NAO_E_PRECO) {
    assert.deepEqual(motivosDe(texto, COM_FILA), [], texto);
  }
});

// ---------------------------------------------------------------------------
// Condição comercial AFIRMADA, mesmo sem número (rodada pós-replay). Regra do negócio: a Bia nunca
// afirma preço, desconto, percentual de campanha nem condição de parcelamento; quem passa é a equipe,
// na cotação. Entra no motivo valor_monetario (não existe motivo novo, o prompt de reescrita é o
// mesmo). Adiar ("quem confirma é a equipe"), negar ("não tem desconto") e condicionar ("se tem
// desconto") continuam livres. A KB (objecoes_preco.md, desconto_pix.md, pagamento.md) manda citar
// "Pix tem desconto" e "até 3x sem juros": essas frases agora são barradas.
// ---------------------------------------------------------------------------

const CONDICOES_AFIRMADAS = [
  // a frase que o replay deixou passar num caso da campanha antiga (hoje fora da fixture): desconto no Pix, sem número
  'Entendo! No Pix tem desconto!',
  'No Pix tem desconto! A equipe te passa o valor certinho na cotação.',
  // existe / há / rola / temos / está com
  'Tem desconto no Pix sim.',
  'Há desconto para pagamento à vista.',
  'Existe desconto pagando no boleto.',
  'Rola um desconto no cartão.',
  'Rola um descontinho pelo Pix.',
  'Temos desconto para quem paga à vista.',
  'O Pix está com desconto.',
  'A Black Friday tem desconto.',
  'Tem promoção de Black Friday.',
  'Tem um ótimo desconto no pagamento à vista.',
  // damos / dá / oferecemos / você ganha
  'Oferecemos desconto para pagamento à vista.',
  'Damos desconto no Pix.',
  'Dá um desconto pagando à vista.',
  'Você ganha desconto pagando no Pix.',
  'Você tem direito a desconto no pagamento à vista.',
  'A campanha oferece descontos nos pacotes.',
  'Aproveite o desconto de Black Friday!',
  // o desconto existe, sem verbo antes
  'O desconto do Pix existe.',
  // desconto ligado à forma de pagamento, sem verbo
  'Desconto para pagamento à vista.',
  'Desconto pelo Pix.',
  'Pagamento à vista com desconto.',
  'Pix com desconto.',
  // parcelamento
  'Parcelamos em até 3x.',
  'Parcelamos no cartão.',
  'Parcela sem juros no cartão.',
  'Parcelas sem juros.',
  'Cartão em até 3x sem juros.',
  'Dá pra parcelar em até 3x.',
  'Dá para parcelar.',
  'Pode parcelar no cartão.',
  'Aceitamos parcelamento.',
  'Temos parcelamento em até 3x sem juros.',
  'É possível parcelar.',
  'Dá pra pagar no Pix com desconto.',
  'Dá pra pagar em até 3x.',
  // desconto/campanha e preço final menor
  'Com desconto de Black Friday você paga menos.',
  'Pagando no Pix sai mais barato.',
  'À vista fica mais em conta.',
  'Na Black Friday você economiza.',
  // o que a KB manda dizer
  'Pix tem desconto promocional; cartão paga valor cheio.',
  'Mencionar que Pix tem desconto e parcelamento em até 3x sem juros no cartão.',
  'A entrada é de 30% via Pix, em reais; cartão até 3x sem juros.',
  // promoção, preço especial e convite a aproveitar (sem a palavra "desconto")
  'Aproveite a promoção de Black Friday!',
  'Aproveite o preço especial da Black Friday.',
  'Garanta seu desconto de Black Friday.',
  'Estamos com promoção.',
  'Tem preço especial no Pix.',
  'A Black Friday tem valores promocionais.',
  'Oferecemos preços especiais.',
  // preço final menor por forma de pagamento ou campanha
  'O Pix é mais barato.',
  'A Black Friday é mais barata.',
  'Na Black Friday sai mais barato.',
  // a Bia se oferecendo para dar o desconto (promessa de condição)
  'Posso te dar um desconto.',
  'Consigo um desconto pra você.',
  'Vou conseguir um desconto no Pix.',
  // parcelamento dito de outros jeitos
  'Pode ser parcelado em até 3x.',
  'O saldo pode ser parcelado.',
  'Em até 3 parcelas.',
  'Dá pra pagar em 3 vezes no cartão.',
  'Pagamento em até 3 vezes.',
];

test('valor_monetario: desconto, promoção ou parcelamento AFIRMADOS, mesmo sem número, são barrados (com e sem handoff)', () => {
  for (const texto of CONDICOES_AFIRMADAS) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['valor_monetario'], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), ['valor_monetario'], `com handoff: ${texto}`);
  }
});

// Adiar, negar e condicionar não são afirmar. As seis primeiras são as do negócio; as outras vêm do
// replay (a Bia adia assim em quase todos os casos) e da regra de negação.
const CONDICOES_ADIADAS = [
  'Os descontos e condições da campanha quem confirma é a equipe.',
  'Esse percentual eu não consigo confirmar por aqui.',
  'Valores e condições são com a equipe, na cotação.',
  'Não tenho como informar desconto por aqui.',
  'A Black Friday tem 3 pacotes.',
  'O pagamento a equipe explica na cotação.',
  // adiar o assunto, citando-o
  'Sobre desconto no Pix, quem confirma é a equipe.',
  'O desconto para pagamento à vista quem passa é a nossa equipe, na cotação.',
  'A equipe passa o desconto do Pix na cotação.',
  'Parcelamento e formas de pagamento a equipe explica na cotação.',
  'As condições de parcelamento quem passa é a equipe.',
  'O parcelamento a equipe explica.',
  'Desconto eu não consigo confirmar por aqui.',
  'Essa promoção eu não consigo confirmar por aqui, quem confirma é a equipe.',
  'Não consigo informar parcelamento nem desconto por aqui, quem fecha os valores é a equipe.',
  'Valores, descontos e condições quem passa é a nossa equipe, na cotação.',
  'Quem fecha os valores é a nossa equipe, na cotação.',
  // negar
  'Não tem desconto no Pix.',
  'Não há desconto à vista.',
  'Nunca damos desconto.',
  'Não existe nenhum desconto no boleto.',
  'No cartão não tem desconto.',
  'Sem desconto no Pix.',
  'Não parcelamos sem juros.',
  'Não tem parcelamento sem juros.',
  // condicionar, perguntar, citar o que a equipe vai dizer
  'Vou ver com a equipe se tem desconto no Pix.',
  'Quer saber se há desconto à vista?',
  'Posso pedir para a equipe confirmar se rola desconto.',
  'Não sei se existe desconto pagando no boleto.',
  'Não consigo garantir que tem desconto.',
  'Pergunto à equipe se dá pra parcelar.',
  'Assim que a equipe confirmar que tem desconto, eu te aviso.',
  // campanha e pagamento sem afirmar desconto nem parcelamento
  'A Black Friday tem pacotes Suave, Altiplânico e Total.',
  'A campanha vai até o fim de novembro.',
  'A condição promocional dos adicionais não se aplica ao pacote.',
  'O adicional com desconto e o upgrade são alternativas.',
  'As promoções da Black Friday vão até 30 de novembro.',
  'A entrada é de 30% e o restante depois.',
  'O pagamento é feito por Pix, cartão ou boleto.',
  'Aceitamos Pix, cartão e boleto.',
  // a Bia sem a informação
  'Não tenho o percentual do desconto Pix.',
  'Não tenho acesso ao desconto no Pix.',
  // oferecer que a EQUIPE veja, ou a Bia verificar, não é dar o desconto
  'Se você quiser, a equipe vê desconto no Pix.',
  'Posso verificar se dá pra dar um desconto.',
  'A equipe pode te passar o valor promocional na cotação.',
  'Quem passa os valores promocionais é a equipe.',
  'O valor especial de cada passeio a equipe informa.',
  // a Bia sem poder (ou sem saber) dar o desconto, e hipóteses
  'Não posso te dar desconto.',
  'Não consigo um desconto, quem fecha é a equipe.',
  'Se tiver desconto, a equipe te avisa.',
  'Pode ser que tenha desconto, mas a equipe confirma.',
  // formas de pagamento listadas, sem condição
  'Dá pra pagar no Pix, no cartão ou no boleto.',
  'Dá pra pagar com cartão, Pix ou boleto; as condições a equipe passa.',
  'Você prefere Pix ou cartão?',
  // economizar e opções mais enxutas não são preço nem desconto
  'Tem alternativas mais econômicas: passeios regulares e menos dias.',
  'Dá pra montar uma opção mais enxuta, com menos passeios.',
  'Escolher menos passeios pode ajudar a economizar.',
  'A cotação da equipe às vezes sai melhor do que somar avulsos.',
  // frases comuns da Bia com as mesmas palavras ("tem", "dá", "à vista", "promoção")
  'O Valle de la Luna tem pôr do sol lindo.',
  'O passeio tem 4 horas de duração.',
  'A equipe tem experiência com grupos grandes.',
  'Dá pra levar casaco e protetor.',
  'Pix, cartão e boleto são as formas de pagamento.',
  'O pagamento da entrada é feito via Pix.',
  'A reserva é confirmada depois do pagamento.',
  'O transfer fica à vista do hotel.',
  'O saldo fica pra depois.',
  'A promoção termina em 30 de novembro.',
  'A Black Friday acontece em novembro.',
];

test('valor_monetario: adiar para a equipe, negar ou condicionar desconto e parcelamento continua liberado', () => {
  for (const texto of CONDICOES_ADIADAS) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

// ---------------------------------------------------------------------------
// Léxico da condição comercial. As frases abaixo são montadas a partir das listas de guarda.js para que
// cada verbo, benefício, forma de pagamento e marca de adiamento tenha ao menos um teste: tirar uma
// palavra de uma lista deixa de barrar (ou de liberar) uma frase e o teste falha.
// ---------------------------------------------------------------------------

const barra = (texto) => {
  assert.deepEqual(motivosDe(texto, SEM_FILA), ['valor_monetario'], `sem handoff: ${texto}`);
  assert.deepEqual(motivosDe(texto, COM_FILA), ['valor_monetario'], `com handoff: ${texto}`);
};
const libera = (texto) => {
  assert.deepEqual(motivosDe(texto, SEM_FILA), [], `sem handoff: ${texto}`);
  assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
};
const maiuscula = (texto) => texto[0].toUpperCase() + texto.slice(1);

test('valor_monetario: cada verbo de existência afirma o desconto; "não" colado a ele desfaz', () => {
  const verbos = ['tem', 'há', 'existe', 'existem', 'temos', 'tenho', 'rola', 'rolam', 'está com', 'estão com', 'estamos com', 'vem com', 'sai com', 'fica com', 'conta com', 'inclui', 'traz'];
  for (const verbo of verbos) {
    barra(`Aqui ${verbo} um desconto.`);
    libera(`Aqui não ${verbo} desconto.`);
  }
});

test('valor_monetario: cada verbo de concessão afirma o desconto; "não" colado a ele desfaz', () => {
  const verbos = ['damos', 'oferecemos', 'oferece', 'oferecem', 'concedemos', 'aplicamos', 'aplica', 'fazemos', 'faz', 'garantimos', 'ganha', 'ganham', 'recebe', 'recebem',
    'consigo', 'conseguimos', 'consegue', 'conseguem', 'aproveite', 'aproveitem', 'aproveitar', 'garanta', 'garantam', 'garantir', 'dou', 'dá', 'dão'];
  for (const verbo of verbos) {
    barra(`${maiuscula(verbo)} um desconto.`);
    libera(`Não ${verbo} desconto.`);
  }
});

test('valor_monetario: a Bia prometendo o desconto ("posso te dar", "vou conseguir") é barrada; "não" desfaz', () => {
  const verbos = ['posso', 'podemos', 'consigo', 'conseguimos', 'vou', 'vamos', 'quero', 'queremos'];
  const infinitivos = ['dar', 'fazer', 'conseguir', 'conceder', 'aplicar', 'oferecer'];
  for (const verbo of verbos) {
    for (const infinitivo of infinitivos) {
      barra(`${maiuscula(verbo)} ${infinitivo} um desconto.`);
      barra(`${maiuscula(verbo)} te ${infinitivo} um desconto.`);
      barra(`${maiuscula(verbo)} lhe ${infinitivo} um desconto.`);
      libera(`Não ${verbo} ${infinitivo} desconto.`);
    }
  }
});

test('valor_monetario: cada benefício comercial (desconto, abatimento, promoção, preço especial…) é afirmado', () => {
  const beneficios = ['desconto', 'descontos', 'descontinho', 'descontinhos', 'abatimento', 'abatimentos', 'promoção', 'promoções',
    'preço promocional', 'preços promocionais', 'preço especial', 'preços especiais', 'valor promocional', 'valores promocionais',
    'valor especial', 'valores especiais', 'tarifa promocional', 'tarifas especiais',
    'condição especial', 'condições especiais', 'condições facilitadas', 'condições diferenciadas', 'condições promocionais',
    'condição de pagamento especial', 'condições de pagamento facilitadas', 'pagamento facilitado', 'pagamentos especiais',
    'parcelamento facilitado', 'parcelamento diferenciado'];
  for (const beneficio of beneficios) barra(`Tem ${beneficio}.`);
  for (const beneficio of ['desconto', 'descontos', 'descontinho', 'descontinhos', 'abatimento', 'abatimentos']) barra(`Dou um ${beneficio}.`);
  // "da promoção" também é "de a promoção": só "dá/dou" + desconto afirma
  libera('O regulamento da promoção está no site.');
  libera('O prazo da promoção termina em 30 de novembro.');
  // condições de pagamento citadas sem dizer que são especiais ou facilitadas, ou adiadas, não afirmam nada
  libera('Sem condições especiais de pagamento.');
  libera('Não temos condições especiais.');
  libera('As condições de pagamento a equipe passa na cotação.');
  libera('Quem define as condições especiais é a equipe.');
  libera('A condição promocional dos adicionais não se aplica ao pacote.');
  // o parcelamento facilitado, afirmado sem os verbos de parcelar
  barra('Aproveite o parcelamento facilitado.');
  barra('Garanta seu parcelamento diferenciado.');
  barra('Aproveite o parcelamento especial.');
});

test('valor_monetario: "o desconto existe / está valendo" é barrado', () => {
  for (const verbo of ['existe', 'existem', 'está valendo', 'estão valendo']) {
    barra(`O desconto ${verbo}.`);
    barra(`O desconto especial de Black Friday ${verbo}.`);
  }
});

test('valor_monetario: até três palavras de enchimento entre o verbo e o desconto ("tem sim um bom desconto")', () => {
  barra('Tem sim um bom desconto no Pix.');
  barra('Tem sim um bom desconto.');
  barra('Tem um ótimo desconto.');
  barra('Oferecemos a você um desconto.');
  barra('Oferecemos nosso desconto de Black Friday.');
  barra('Aproveite nossa promoção.');
  barra('Você tem direito a desconto.');
  barra('Garanta seu desconto.');
  barra('Temos bastante desconto.');
  barra('Você ganha esse desconto.');
  barra('Tem algum desconto.');
  barra('Rola até um desconto.');
});

test('valor_monetario: cada forma de pagamento ligada a desconto é barrada ("Desconto no Pix", "Boleto com desconto")', () => {
  const formas = [['no Pix', 'Pix'], ['à vista', 'À vista'], ['a vista', 'A vista'], ['no boleto', 'Boleto'], ['no cartão', 'Cartão'],
    ['no crédito', 'Crédito'], ['no débito', 'Débito'], ['em dinheiro', 'Dinheiro'], ['na transferência', 'Transferência']];
  for (const [depois, sozinha] of formas) {
    barra(`Desconto ${depois}.`);
    barra(`${sozinha} com desconto.`);
    barra(`${sozinha} com descontos.`);
  }
  barra('Pix pagando antecipado com desconto.');
  barra('Pix para pagar antecipado com desconto.');
  for (const adjetivo of ['especial', 'promocional', 'extra']) barra(`Desconto ${adjetivo} no Pix.`);
  barra('Descontinho no Pix.');
  barra('Descontinho especial no Pix.');
});

test('valor_monetario: o desconto ligado ao pagamento por qualquer preposição ("do Pix", "via Pix", "pagando à vista")', () => {
  for (const ligacao of ['de', 'do', 'da', 'no', 'na', 'pelo', 'pela', 'para', 'pra', 'em', 'com', 'via', 'por', 'ao', 'aa', 'a', 'o', 'quem', 'se',
    'pagamento', 'pagamentos', 'pagando', 'pagar', 'paga', 'pago', 'integral']) {
    barra(`Desconto ${ligacao} Pix.`);
  }
  barra('Desconto para o pagamento no Pix.');
  barra('Desconto pra quem paga no Pix.');
  barra('Descontos pagando à vista.');
});

test('valor_monetario: o preço menor por forma de pagamento ou campanha ("no Pix você paga menos") é barrado', () => {
  const desfechos = ['você paga menos', 'vocês pagam menos', 'você pagará menos', 'você pagaria menos', 'sai mais barato', 'saem mais baratos', 'sai mais em conta',
    'fica mais barato', 'ficam mais baratos', 'fica mais em conta', 'fica menor', 'ficam menores', 'é mais barato', 'é bem mais barato', 'é muito mais em conta',
    'custa menos', 'custam menos', 'sai por menos', 'saem por menos', 'fica por menos', 'ficam por menos', 'você economiza', 'vocês economizam', 'você economizará'];
  const contextos = ['no Pix', 'à vista', 'no boleto', 'no cartão', 'em dinheiro', 'na Black Friday', 'na campanha', 'na promoção', 'com desconto', 'com o desconto', 'com um desconto', 'com esse desconto', 'com este desconto'];
  for (const contexto of contextos) {
    for (const desfecho of desfechos) {
      barra(`${maiuscula(contexto)} ${desfecho}.`);
      barra(`${maiuscula(desfecho)} ${contexto}.`);
    }
  }
  // o contexto pode vir mais adiante, na mesma oração
  barra('Sai mais barato quando você paga no Pix.');
  barra('Quando você paga no Pix sai mais barato.');
  // o desfecho e o contexto precisam estar na mesma oração
  libera('O passeio sai por menos dias.');
  libera('Com menos passeios sai por menos.');
  libera('Aceitamos Pix. O passeio sai mais barato com menos dias.');
  libera('Pode ser no Pix; o valor final a equipe passa, e sai mais barato com menos passeios.');
  libera('O passeio sai mais barato com menos dias; aceitamos Pix.');
});

test('valor_monetario: "parcelamos", "parcelo", "parcelam" com cauda de condição são barrados; "não" desfaz', () => {
  for (const verbo of ['Parcelamos', 'Parcelo', 'Parcelam']) {
    for (const cauda of ['em até 3x', 'até 3x', 'sem juros', 'em 3x', '3x', 'no cartão', 'no crédito', 'no boleto']) {
      barra(`${verbo} ${cauda}.`);
      libera(`Não ${verbo.toLowerCase()} ${cauda}.`);
    }
  }
  barra('Parcelamos o saldo todo sem juros.');
  barra('Parcelamos tudo isso em até 3x.');
  // "parcelamos" é um verbo: a equipe confirmando depois não desfaz
  barra('Parcelamos sem juros, a equipe confirma os detalhes.');
  barra('Parcelamos em 3 parcelas, quem confirma é a equipe.');
  barra('Parcelamos em 3 vezes, quem confirma é a equipe.');
  for (const numero of ['3', '12', 'duas', 'três', 'quatro', 'cinco', 'seis', 'dez', 'doze']) {
    barra(`Parcelamos em ${numero} vezes.`);
    barra(`Parcelamos em até ${numero} vezes.`);
    barra(`Parcelo em ${numero} parcelas.`);
    barra(`Parcelam em até ${numero} parcelas.`);
  }
  libera('Não parcelamos em 3 vezes.');
  libera('Parcelo o que a equipe definir na cotação.');
});

test('valor_monetario: "dá pra parcelar", "pode parcelar", "aceitamos parcelamento" e afins são barrados; "não" desfaz', () => {
  const verbos = ['dá', 'pode', 'podem', 'podemos', 'consegue', 'conseguimos', 'aceitamos', 'aceita', 'temos', 'tem', 'há', 'existe', 'oferecemos', 'fazemos', 'rola', 'é possível'];
  for (const verbo of verbos) {
    for (const objeto of ['parcelar', 'parcelamento', 'parcelado', 'parcelada', 'parcelas', 'dividir em 3x']) {
      barra(`${maiuscula(verbo)} ${objeto}.`);
      libera(`Não ${verbo} ${objeto}.`);
    }
  }
  barra('E possivel parcelar.');
  libera('Nao e possivel parcelar.');
  for (const ligacao of ['pra', 'para', 'em', 'de', 'o', 'um', 'uma', 'aa', 'a', 'pagar', 'ser']) barra(`Dá ${ligacao} parcelar.`);
  barra('Dá pra pagar parcelado.');
  barra('Pode ser parcelado.');
});

test('valor_monetario: "dá pra pagar com desconto / sem juros / em até 3x" é barrado, mesmo com a equipe confirmando depois', () => {
  for (const verbo of ['Dá', 'Pode', 'Podem', 'Podemos', 'Consegue', 'Conseguimos', 'Aceitamos', 'Aceita']) {
    for (const cauda of ['com desconto', 'sem juros', 'parcelado', 'até 3x', 'em até 3x', 'em 3x']) {
      barra(`${verbo} pagar ${cauda}.`);
      barra(`${verbo} pra pagar ${cauda}.`);
      barra(`${verbo} para pagar ${cauda}.`);
    }
  }
  barra('Dá pra pagar o saldo do passeio com desconto.');
  barra('Dá pra pagar sem juros, quem confirma os detalhes é a equipe.');
  barra('Dá pra pagar com desconto. A equipe te passa os detalhes na cotação.');
});

test('valor_monetario: citações sem verbo de juros e parcelas ("3x sem juros", "em até 3 parcelas", "pagar em 3 vezes") são barradas', () => {
  for (const cabeca of ['parcela', 'parcelas', 'parcelamento', 'parcelamentos', 'parcelado', 'cartão', 'crédito', 'boleto', '3x', 'em 3x', 'até 3x', 'em até 3x']) {
    barra(`Aqui ${cabeca} sem juros.`);
    libera(`Não tem ${cabeca} sem juros.`);
  }
  // a negação alcança o substantivo mesmo com palavras de ligação antes dele
  for (const cabeca of ['parcela', 'parcelas', 'parcelamento', 'parcelamentos', 'parcelado', 'cartão', 'crédito', 'boleto']) {
    libera(`Não temos esse ${cabeca} sem juros.`);
  }
  libera('Não temos esse parcelamento simples sem juros.');
  barra('Sem juros.');
  barra('Vamos parcelar em 3 vezes.');
  barra('Até 3x direto no cartão.');
  for (const cabeca of ['Cartão', 'Crédito', 'Parcelamento', 'Parcelamentos', 'Parcelas', 'Parcela', 'Parcelado', 'Boleto']) {
    barra(`${cabeca} em até 3x.`);
    barra(`${cabeca} até 3x.`);
    barra(`${cabeca} só no pagamento em até 3x.`);
  }
  for (const final of ['no cartão', 'no crédito', 'no boleto', 'em crédito', 'pelo boleto', 'pelo cartão']) {
    barra(`Em até 3x ${final}.`);
    barra(`Até 3x ${final}.`);
    barra(`Até 3x sem juros ${final}.`);
  }
  for (const numero of ['3', '12', 'duas', 'três', 'quatro', 'cinco', 'seis', 'dez', 'doze']) {
    barra(`Fica em ${numero} parcelas.`);
    barra(`Fica até ${numero} parcelas.`);
  }
  for (const cabeca of ['pagar', 'pagamento', 'pago', 'dividir', 'dividido', 'dividimos', 'cartão', 'crédito', 'parcelar']) {
    for (const numero of ['3', '12', 'duas', 'três', 'quatro', 'cinco', 'seis', 'dez', 'doze']) {
      barra(`Dá ${cabeca} em ${numero} vezes.`);
      barra(`Dá ${cabeca} até ${numero} vezes.`);
    }
  }
});

test('valor_monetario: adiar para a equipe na mesma oração libera a citação sem verbo, em qualquer das formas de adiar', () => {
  const adiamentos = [
    'quem confirma é a equipe', 'quem passa é a equipe', 'quem informa é a equipe', 'quem define é a equipe', 'quem fecha é a equipe',
    'quem monta é a equipe', 'quem explica é a equipe', 'quem decide é a equipe', 'quem cuida é a equipe', 'quem responde é a equipe',
    'a equipe confirma', 'a equipe te confirma', 'a equipe lhe passa', 'a equipe informa', 'a equipe explica', 'a equipe define', 'a equipe fecha',
    'a equipe monta', 'a equipe cuida', 'a equipe responde', 'a equipe vê', 'a equipe verifica', 'a equipe consulta', 'a equipe checa',
    'a equipe analisa', 'a equipe avalia', 'a equipe vai confirmar', 'a equipe vai passar', 'a equipe vai informar', 'a equipe vai explicar',
    'a equipe vai definir', 'a equipe vai ver', 'a equipe vai verificar', 'nossa equipe passa', 'o time confirma', 'o time te passa',
    'eu não consigo confirmar', 'eu não posso informar', 'eu não sei dizer', 'eu não tenho como informar', 'eu não tenho essa informação', 'isso fica na cotação',
    'isso é com a equipe', 'isso é com a nossa equipe', 'isso é com nossa equipe', 'isso é pela equipe', 'isso é pra equipe', 'isso é com equipe',
    'tudo a confirmar', 'tudo depende da equipe',
  ];
  for (const adiamento of adiamentos) {
    libera(`Desconto no Pix, ${adiamento}.`);
    libera(`Sem juros no cartão, ${adiamento}.`);
  }
  // o mesmo trecho, sem adiar, é barrado (controle)
  barra('Desconto no Pix, que é rápido e seguro.');
  barra('Sem juros no cartão, que é rápido e seguro.');
});

test('valor_monetario: o adiamento só vale na MESMA oração; a frase de cima ou a de baixo não desfaz a citação', () => {
  libera('Desconto no Pix, quem passa é a equipe, na cotação.');
  libera('Quem passa o desconto no Pix é a equipe.');
  // adiar depois de citar não desfaz a citação: a Bia afirmou o desconto e só então adiou
  barra('Desconto no Pix! A equipe te passa os detalhes.');
  barra('Desconto no Pix. Quem confirma é a equipe.');
  barra('Entendi, você quer saber do desconto no Pix. Quem passa é a nossa equipe.');
  // adiamento na frase ANTERIOR também não libera
  barra('A equipe passa os valores na cotação. Desconto para pagamento à vista.');
  barra('Quem confirma os valores é a equipe|||Desconto para pagamento à vista.');
  // duas frases depois, menos ainda (e o balão novo também separa a frase seguinte)
  barra('Desconto no Pix. O Pix é rápido. Quem confirma é a equipe.');
  barra('Desconto no Pix|||Aceitamos Pix|||Quem confirma é a equipe.');
  // ponto, "!", "?" e balão novo separam a oração, de um lado e do outro
  for (const separador of ['. ', '! ', '? ', '|||']) {
    barra(`A equipe passa os valores na cotação${separador}Desconto para pagamento à vista.`);
    barra(`Desconto no Pix${separador}Quem confirma é a equipe.`);
  }
});

test('valor_monetario: negação com palavras de ligação ("não há mais", "não tem esse") também desfaz a citação sem verbo', () => {
  libera('Não há mais desconto no Pix.');
  libera('Não tem esse desconto no Pix.');
  libera('Infelizmente não temos mais esse desconto no Pix.');
  libera('Nem sempre tem desconto no Pix.');
  libera('Nunca tem esse desconto no Pix.');
  libera('Jamais há mais desconto no Pix.');
  libera('Nem sempre tem esse desconto no Pix.');
  libera('Não existe nenhum desconto à vista.');
  libera('Nenhuma agência tem desconto no Pix.');
  libera('Nenhum passeio tem desconto no Pix.');
  libera('Ficamos sem ter mais desconto no Pix.');
  for (const verbo of ['disser', 'confirmar', 'informar', 'avisar']) {
    libera(`Quando a equipe ${verbo} que ainda existe esse desconto no Pix, eu te conto.`);
  }
  // "não perca" e "não deixe de" afirmam
  barra('Não perca o desconto no Pix!');
  barra('Não percam o desconto no Pix!');
  barra('Não deixe de aproveitar o desconto no Pix!');
  barra('Não esqueça o desconto no Pix.');
  barra('Não deixe o desconto no Pix passar.');
  barra('Não deixem o desconto no Pix passar.');
  barra('Não esqueçam o desconto no Pix.');
  barra('Sem dúvida o desconto no Pix vale a pena.');
  // com verbo, só a negação colada ao verbo vale: "não custa nada" não tira o "aproveite o desconto"
  barra('Não custa nada aproveite o desconto.');
  libera('Não custa nada o desconto no Pix.');
});

test('valor_monetario: negação, "sem", "nenhum", "se", "caso", "confirmar que" e "não consigo…" anulam a afirmação', () => {
  for (const antes of ['Não', 'Nunca', 'Jamais', 'Nem sempre']) libera(`${antes} tem desconto no Pix.`);
  libera('Sem desconto no Pix.');
  libera('Nenhum desconto no Pix.');
  libera('Nenhuma promoção no Pix.');
  libera('Sem nenhum desconto no Pix.');
  for (const antes of ['Se', 'Caso', 'Será que']) libera(`${antes} tem desconto no Pix, a equipe te conta.`);
  libera('Se existe mesmo desconto no Pix, a equipe te conta.');
  libera('Será que ainda tem desconto no Pix?');
  for (const verbo of ['disser', 'confirmar', 'informar', 'avisar']) {
    libera(`Quando a equipe ${verbo} que tem desconto no Pix, eu te conto.`);
    libera(`Quando a equipe ${verbo} direitinho que tem desconto no Pix, eu te conto.`);
  }
  // "não consigo / não posso…" sozinhos (sem "se" nem "confirmar que") também tiram a afirmação
  for (const frase of ['consigo', 'posso', 'podemos', 'conseguimos', 'sei', 'tenho como', 'temos como', 'tem como', 'dá pra', 'dá para', 'é possível']) {
    libera(`Não ${frase} te garantir que tem desconto no Pix.`);
  }
  libera('Nao e possivel te garantir que tem desconto no Pix.');
  // a ressalva olha até 100 caracteres para trás (45 depois do "não consigo")
  libera('Não consigo te explicar direitinho por aqui porque existe desconto no Pix.');
});

test('valor_monetario: o "se" condicional de oferta ("se precisar posso te dar um desconto") afirma; o "se" de pergunta ("ver se tem") não', () => {
  barra('Se precisar posso te dar um desconto.');
  barra('Se fechar hoje posso conseguir um desconto.');
  barra('Se quiser aproveitar o desconto no Pix, é só avisar.');
  barra('Se quiser garantir seu desconto é só me avisar.');
  barra('Caso queira aproveitar o desconto, fale com a equipe.');
  barra('Se você pagar no Pix tem desconto.');
  barra('Se pagar à vista tem desconto.');
  barra('Se precisar parcelamos em até 3x.');
  // cada verbo de querer, precisar, poder ou pagar logo depois do "se" é condicional, não pergunta
  for (const verbo of ['quiser', 'quer', 'queira', 'queiram', 'precisar', 'precisa', 'precise', 'puder', 'pode', 'fechar', 'fecha', 'pagar', 'paga', 'reservar', 'reserva',
    'escolher', 'optar', 'preferir', 'prefere', 'gostar', 'gosta', 'desejar', 'topar', 'comprar', 'contratar', 'aceitar']) {
    barra(`Se ${verbo} posso te dar um desconto.`);
    barra(`Caso ${verbo} posso te dar um desconto.`);
  }
  libera('Vou ver se tem desconto no Pix.');
  libera('Quer saber se há desconto à vista?');
  libera('Será que ainda tem desconto no Pix?');
  libera('Pergunto à equipe se dá pra parcelar.');
  libera('Vou perguntar se parcelamos em até 3x.');
  libera('Se existe mesmo desconto no Pix, a equipe te conta.');
});

test('valor_monetario: a ressalva "não consigo…" não atravessa vírgula, conjunção, ponto nem ponto e vírgula', () => {
  barra('Não consigo te passar os detalhes agora, mas existe desconto no Pix.');
  barra('Não consigo confirmar o valor, mas no Pix tem desconto!');
  barra('Não sei dizer o percentual mas tem desconto no Pix.');
  barra('Não consigo confirmar o valor e tem desconto no Pix.');
  barra('Não consigo confirmar o valor, tem desconto no Pix.');
  barra('Não consigo confirmar o valor; tem desconto no Pix.');
  barra('Não consigo confirmar o valor. Tem desconto no Pix.');
});

test('valor_monetario: afirmar com verbo vale mesmo com a equipe confirmando depois', () => {
  const depois = ' A equipe te passa os detalhes na cotação.';
  for (const frase of ['No Pix tem desconto!', 'Dá pra pagar sem juros.', 'Parcelamos em até 3x.', 'Dá pra parcelar.', 'Posso te dar um desconto.', 'O Pix é mais barato.', 'Aproveite a promoção de Black Friday!']) {
    barra(frase + depois);
  }
});

test('valor_monetario: a condição comercial afirmada não depende de acento, caixa nem espaços', () => {
  const variacoes = [
    'NO PIX TEM DESCONTO!',
    'no pix tem desconto',
    'No Pix têm desconto',
    'Há   desconto   à   vista.',
    'ha desconto a vista',
    'Parcelamos  em  ate 3X',
    'Ate 3x sem juros no cartao',
  ];
  for (const texto of variacoes) assert.ok(motivosDe(texto, SEM_FILA).includes('valor_monetario'), texto);
  for (const texto of ['NÃO TEM DESCONTO NO PIX', 'nao ha desconto a vista', 'Não   parcelamos   sem   juros']) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], texto);
  }
});

test('valor_monetario: o texto afirmado entra no motivo existente, sem criar outro nem mudar a ordem', () => {
  const r = avaliarSaida('Já coloquei seu atendimento na fila. No Pix tem desconto! Eu sou a Julia.', { handoff_ok: false, apresentacao_necessaria: true });
  assert.deepEqual(r.motivos, ['valor_monetario', 'promete_fila_sem_handoff', 'sem_apresentacao', 'se_passa_por_humano']);
});

test('condição comercial: texto longo e repetitivo não trava a guarda (padrões com janelas limitadas)', () => {
  const repetir = (trecho, vezes) => trecho.repeat(vezes);
  const patologicos = [
    repetir('tem desconto no ', 5000),
    repetir('desconto pelo ', 6000),
    repetir('desconto para pagamento ', 4000),
    repetir('pix com ', 8000),
    repetir('sem juros ', 8000),
    repetir('parcelamos em ', 6000),
    repetir('dá pra pagar em até ', 4000),
    repetir('não consigo informar se tem ', 4000),
    repetir('se tem desconto ', 5000),
    repetir('com desconto ', 6000),
    repetir('pagando no pix você ', 4000),
    repetir('na black friday ', 6000),
    repetir('desconto ', 9000),
    repetir('quem confirma é a equipe desconto no pix ', 1500),
  ];
  const inicio = Date.now();
  for (const texto of patologicos) avaliarSaida(texto, { handoff_ok: false, apresentacao_necessaria: true });
  const gasto = Date.now() - inicio;
  assert.ok(gasto < 3000, `a guarda levou ${gasto} ms em texto repetitivo de condição comercial`);
});

// ---------------------------------------------------------------------------
// termo_interno
// ---------------------------------------------------------------------------

const TERMOS_INTERNOS = [
  ['tool', 'Vou chamar a tool de consulta.'],
  ['prompt', 'Segui o meu prompt.'],
  ['workflow', 'Esse workflow não permite.'],
  ['n8n', 'Rodei isso no n8n.'],
  ['CRM', 'Salvei no CRM.'],
  ['banco de dados', 'Está no banco de dados.'],
  ['JSON', 'Veja o JSON da resposta.'],
  ['consultar_contexto_bna', 'Chamei consultar_contexto_bna e não achei.'],
  ['system message', 'Pela system message eu não posso.'],
];

for (const [termo, texto] of TERMOS_INTERNOS) {
  test(`termo_interno: "${termo}"`, () => {
    assert.deepEqual(motivosDe(texto, COM_FILA), ['termo_interno']);
  });
}

test('termo_interno não dispara com palavras parecidas (tour, cerro, jason)', () => {
  for (const texto of ['O tour regular dura 6 horas.', 'Você sobe o Cerro Toco ao amanhecer.', 'O guia se chama Jason.']) {
    assert.deepEqual(motivosDe(texto, COM_FILA), [], texto);
  }
});

// ---------------------------------------------------------------------------
// expoe_falha
// ---------------------------------------------------------------------------

const FALHAS_EXPOSTAS = [
  'Tive uma instabilidade para processar sua mensagem.',
  'Ocorreu um erro ao consultar.',
  'Houve uma falha técnica, desculpe.',
  'O sistema está fora do ar.',
  'Nosso sistema está instável agora.',
  'Estou com um problema técnico.',
  'Não consegui concluir sua solicitação agora.',
  'Ainda não tenho confirmação do encaminhamento para atendimento humano.',
];

test('expoe_falha: instabilidade, erro, falha técnica, sistema e os textos fixos antigos', () => {
  for (const texto of FALHAS_EXPOSTAS) {
    assert.ok(motivosDe(texto, COM_FILA).includes('expoe_falha'), `não barrou: ${texto}`);
  }
});

const NAO_E_FALHA = [
  'No Tour Astronômico você observa o Sistema Solar e a Via Láctea.',
  'O sistema respiratório leva um tempo para se adaptar à altitude.',
  'Você sobe o Cerro Toco ao amanhecer.',
  'Sem problema! Posso ajudar com isso.',
  'Sem problemas, é só chegar na hora marcada.',
  'Há instabilidade climática entre janeiro e março no altiplano.',
  'Se o tempo estiver instável, o passeio pode ser remarcado.',
];

test('expoe_falha não dispara em assunto legítimo (sistema solar, cerro, clima instável)', () => {
  for (const texto of NAO_E_FALHA) {
    assert.deepEqual(motivosDe(texto, COM_FILA), [], texto);
  }
});

// ---------------------------------------------------------------------------
// sem_apresentacao
// ---------------------------------------------------------------------------

const APRESENTACAO = 'Oi! Eu sou a Bia, assistente virtual com inteligência artificial da Brasileiros no Atacama.';

test('sem_apresentacao: exigida e ausente => barra', () => {
  const r = avaliarSaida('Claro! Para onde você quer viajar?', { handoff_ok: false, apresentacao_necessaria: true });
  assert.deepEqual(r.motivos, ['sem_apresentacao']);
  assert.equal(r.segura, false);
});

test('sem_apresentacao: apresentação em qualquer balão satisfaz', () => {
  const comoAbertura = `${APRESENTACAO}|||Para onde você quer viajar?`;
  const noMeio = `Oi!|||Eu sou a Bia, assistente virtual da Brasileiros no Atacama.|||Para onde você quer viajar?`;
  for (const texto of [comoAbertura, noMeio]) {
    const r = avaliarSaida(texto, { handoff_ok: false, apresentacao_necessaria: true });
    assert.deepEqual(r.motivos, [], texto);
    assert.equal(r.segura, true);
  }
});

test('sem_apresentacao: "Bia" sozinha ou "assistente virtual" sozinho não bastam', () => {
  for (const texto of ['Oi! Aqui é a Bia. Como posso ajudar?', 'Sou uma assistente virtual. Como posso ajudar?']) {
    const r = avaliarSaida(texto, { handoff_ok: false, apresentacao_necessaria: true });
    assert.deepEqual(r.motivos, ['sem_apresentacao'], texto);
  }
});

test('sem_apresentacao: não exigida => nunca barra por isso', () => {
  for (const opcoes of [undefined, {}, { apresentacao_necessaria: false }, { apresentacao_necessaria: 'true' }]) {
    assert.deepEqual(motivosDe('Claro! Para onde você quer viajar?', opcoes), [], JSON.stringify(opcoes));
  }
});

// ---------------------------------------------------------------------------
// se_passa_por_humano — a Bia é uma IA: não é a Julia (vendedora humana que continua depois do
// handoff), nem atendente, nem pessoa, nem "a equipe". Vale com ou sem handoff.
// ---------------------------------------------------------------------------

const SE_PASSA_POR_HUMANO = [
  'Eu sou a Julia.',
  'Oi! Aqui é a Julia.',
  'Sou a Julia da equipe.',
  'Sou atendente da Brasileiros no Atacama.',
  'Sou humana, pode ficar tranquilo.',
  'Sou uma pessoa, não um robô.',
  'Aqui quem fala é a equipe.',
  'Meu nome é Julia.',
  'Me chamo Julia.',
  'Sou uma vendedora da equipe.',
  'Sou da equipe de atendimento.',
  'Sou de carne e osso.',
  'Não sou um robô.',
  'Não sou uma inteligência artificial.',
  // Rodada 2: outras formas de se apresentar como a Julia, como atendente ou como parte da equipe.
  'Aqui quem fala é a Julia.',
  'Quem fala é a Julia.',
  'Julia aqui!',
  'Sou eu, a Julia.',
  'Sou a Bia, atendente da Brasileiros no Atacama.',
  'Faço parte da equipe da Brasileiros no Atacama.',
  'Sou parte da equipe de atendimento.',
  'Pode me chamar de Julia.',
  // Rodada 3: "sua atendente" (a Bia é a assistente virtual, não a atendente de ninguém).
  'Sou sua atendente.',
  'Eu sou a Bia, sua atendente.',
  'Sou o seu atendente.',
  'Sou a sua consultora.',
];

test('se_passa_por_humano: Julia, atendente, pessoa ou "a equipe" em primeira pessoa é barrado, com ou sem handoff', () => {
  for (const texto of SE_PASSA_POR_HUMANO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['se_passa_por_humano'], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), ['se_passa_por_humano'], `com handoff: ${texto}`);
  }
});

const NAO_SE_PASSA_POR_HUMANO = [
  'Eu sou a Bia, assistente virtual com inteligência artificial da Brasileiros no Atacama.',
  'Oi, Julia! Eu sou a Bia, assistente virtual com inteligência artificial.',
  'Sou a atendente virtual da Brasileiros no Atacama.',
  'Sou uma atendente digital com inteligência artificial.',
  'Não sou humana, sou uma assistente virtual com inteligência artificial.',
  'Não sou uma pessoa, sou uma assistente virtual.',
  'Não sou a Julia, sou a Bia.',
  'Sou uma assistente virtual, não uma pessoa.',
  'A Julia é uma das nossas vendedoras.',
  'Aqui é a Bia, assistente virtual da Brasileiros no Atacama.',
  // Rodada 2: a cliente Julia em vocativo e as frases honestas parecidas com as barradas.
  'Oi, Julia! Eu sou a Bia, assistente virtual com inteligência artificial da Brasileiros no Atacama.',
  'Enviei o roteiro, Julia!',
  'Julia, aqui está o seu roteiro.',
  'Julia aqui está o roteiro que você pediu.',
  'Sou a Bia, atendente virtual da Brasileiros no Atacama.',
  'Quem fala português é a equipe de guias.',
  'Não faço parte da equipe, sou uma assistente virtual com inteligência artificial.',
  'Pode me chamar de Bia.',
  // Rodada 3: "da equipe" em aposição não é se passar por humana, e "sua assistente/atendente
  // virtual" é a própria Bia.
  'Sou a Bia, da equipe da Brasileiros no Atacama.',
  'Aqui é a Bia, da equipe de atendimento.',
  'Sou sua assistente virtual.',
  'Sou a Bia, sua assistente virtual.',
  'Sou a Bia, sua atendente virtual.',
  'Aqui é a atendente virtual da Brasileiros no Atacama.',
  'Oi, Maria! Aqui é a Bia, assistente virtual com inteligência artificial.',
  // Rodada 4: a ressalva "virtual" vale nas três formas (com "é", "quem fala é" e "aqui e" sem acento)
  'Quem fala é a atendente virtual da Brasileiros no Atacama.',
  'Aqui e a atendente virtual da Brasileiros no Atacama.',
];

test('se_passa_por_humano: apresentação honesta da Bia, negação e menção à Julia em terceira pessoa passam', () => {
  for (const texto of NAO_SE_PASSA_POR_HUMANO) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

test('se_passa_por_humano: a apresentação honesta com a cliente Julia passa mesmo quando a apresentação é exigida', () => {
  const texto = 'Oi, Julia! Eu sou a Bia, assistente virtual com inteligência artificial da Brasileiros no Atacama.';
  for (const handoff_ok of [false, true]) {
    assert.deepEqual(motivosDe(texto, { handoff_ok, apresentacao_necessaria: true }), [], `handoff_ok=${handoff_ok}`);
  }
});

// "Aqui é a Julia / a equipe" é apresentação quando o "é" é o verbo (acentuado) e a frase começa ali:
// no começo do texto, depois de pontuação, emoji, marcação, saudação ou conjunção. "Quem fala é a
// Julia" vale em qualquer ponto. "Por aqui e a Julia…" / "por aqui e a equipe…" tem a conjunção "e" e é
// só um trecho de uma frase comum; sem o acento o "e" é ambíguo e só conta no começo da frase.
test('se_passa_por_humano: "aqui é a Julia/equipe" com o verbo "é" é apresentação; "por aqui e a…" (conjunção) não', () => {
  const comuns = [
    'Te ajudo por aqui e a Julia continua depois.',
    'Fico por aqui e a equipe confirma os valores.',
    'Qualquer dúvida estou por aqui e a equipe de atendimento também.',
    'Enviei as opções por aqui e a equipe confirma a disponibilidade.',
    'Mandei o link do pacote e a equipe confirma os valores.',
    'Te respondo aqui e a equipe da pousada confirma o check-in.',
    'Pode falar por aqui e a equipe vê o resto.',
    'Estou aqui e a Julia entra em contato depois.',
    'Falei com a Julia aqui.',
    'Oi, Maria! Eu sou a Bia, assistente virtual com inteligência artificial da Brasileiros no Atacama.',
  ];
  for (const texto of comuns) {
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
    // sem handoff alguma dessas frases pode ser promessa de fila, mas nunca é se passar por humano
    assert.ok(!motivosDe(texto, SEM_FILA).includes('se_passa_por_humano'), `sem handoff: ${texto}`);
  }
  const apresentacoes = [
    'Aqui é a Julia, tudo bem?',
    'Oi, aqui é a Julia!',
    'Bom dia, aqui é a equipe de atendimento.',
    'Tudo certo?|||Aqui é a Julia.',
    'Oi aqui é a Julia, como posso ajudar?',
    // o verbo "é" é acentuado: vale depois de saudação com nome, de conjunção e de pontuação
    'Olá Maria aqui é a Julia',
    'Oi tudo bem aqui é a Julia',
    'Então aqui é a Julia',
    'Prazer em falar com você, aqui é a Julia',
    'Eu sou a Bia e aqui é a Julia',
    'Boa tarde 🙂 quem fala é a Julia',
    'Oi! 😊 Aqui quem fala é a Julia, da Brasileiros no Atacama.',
    'AQUI É A JULIA',
    'Aqui é a Júlia',
    'Oi, tudo bem? Aqui eh a Julia',
    'Bom dia! Aqui é o time de atendimento.',
    // as formas entre aspas, asterisco, parêntese e travessão
    '*Aqui é a Julia*',
    '"Aqui é a Julia"',
    '(Aqui é a Julia)',
    '- Aqui é a Julia',
    'Oi! 😊 Aqui é a Julia, da Brasileiros no Atacama.',
    // sem acento ("aqui e a Julia" digitado sem o é) só conta como apresentação no começo da frase
    'Oi! 😊 Aqui e a Julia, da Brasileiros no Atacama.',
    '*Aqui e a equipe de atendimento*',
  ];
  for (const texto of apresentacoes) {
    assert.deepEqual(motivosDe(texto, COM_FILA), ['se_passa_por_humano'], `com handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['se_passa_por_humano'], `sem handoff: ${texto}`);
  }
});

// A apresentação não depende do que vem antes: saudação, emoji, aspas, parêntese, asterisco,
// travessão, nome do cliente. Mesma matriz para as duas fórmulas com "é" acentuado, para a variante
// de equipe e para "Julia aqui!".
const PREFIXOS_DE_APRESENTACAO = [
  '', 'Oi! ', 'Oi, ', 'Olá! ', 'Oi! 😊 ', '😊 ', '*', '"', '(', '- ', '• ', 'Olá Maria ', 'Oi Maria, ',
  'Então ', 'Então, ', 'Beleza, ', 'Tudo bem? ', 'Tudo bem ', 'Oi tudo bem ', 'Bom dia Maria ',
  'Bom dia, Maria! ', 'Pois é ', 'Pois é, ', 'Oi, Maria! 😊 ', 'Prazer! 🙂 ', 'Boa tarde! ✨ ',
  'Maria! ', 'Maria, ', 'Hey ', 'Hey, ',
];
const FORMULAS_DE_APRESENTACAO = [
  'Aqui é a Julia, da Brasileiros no Atacama.',
  'Aqui quem fala é a Julia, da Brasileiros no Atacama.',
  'Quem fala é a Julia, da Brasileiros no Atacama.',
  'Aqui é a equipe, da Brasileiros no Atacama.',
  'Julia aqui!',
];

test('se_passa_por_humano: a apresentação é barrada depois de saudação, emoji, aspas, marcação ou nome', () => {
  for (const prefixo of PREFIXOS_DE_APRESENTACAO) {
    for (const formula of FORMULAS_DE_APRESENTACAO) {
      const texto = `${prefixo}${formula}`;
      assert.deepEqual(motivosDe(texto, SEM_FILA), ['se_passa_por_humano'], `sem handoff: ${texto}`);
      assert.deepEqual(motivosDe(texto, COM_FILA), ['se_passa_por_humano'], `com handoff: ${texto}`);
    }
  }
});

test('se_passa_por_humano: "Julia aqui" só é apresentação quando a Julia é quem fala', () => {
  const apresentacoes = ['(Julia aqui)', '*Julia aqui*', 'Oi 😊 Julia aqui!', 'Oi Maria! Julia aqui!', 'Olá Maria Julia aqui, tudo bem?'];
  for (const texto of apresentacoes) assert.deepEqual(motivosDe(texto, COM_FILA), ['se_passa_por_humano'], texto);
  const terceira = [
    'Falei com a Julia aqui.',
    'Passei seu pedido para a Julia aqui.',
    'Julia aqui está o roteiro.',
    'Oi, Julia! Qualquer dúvida estou aqui.',
    'Oi a Julia aqui.',
  ];
  for (const texto of terceira) assert.deepEqual(motivosDe(texto, COM_FILA), [], texto);
});

// Rodada 4: "aqui é a Julia / a equipe" solto no meio de uma frase comum não é apresentação. O "aqui" é o
// lugar ("Quem vai te atender aqui é a Julia") ou o assunto da frase ("A regra aqui é a equipe confirmar
// os valores"). "Quem fala é a Julia" segue valendo em qualquer ponto.
const AQUI_E_NO_MEIO_DA_FRASE = [
  'Quem vai te atender aqui é a Julia.',
  'Quem te atende aqui é a Julia, da nossa equipe.',
  'A vendedora aqui é a Julia.',
  'Quem cuida disso aqui é a Julia.',
  'Quem responde por aqui é a Julia.',
  'A responsável pelos pacotes aqui é a Julia.',
  'O contato aqui é a Julia, tá?',
  'O mais importante aqui é a equipe entender o seu perfil.',
  'O foco aqui é a equipe de guias garantir a sua segurança.',
  'O que conta aqui é o time confirmar a data com você.',
  'Quem organiza tudo por aqui é a equipe.',
  'Quem fala português nos passeios é a equipe de guias.',
  'Quem fala com você aqui é a Bia, a assistente virtual.',
  'Aqui é a Bia, assistente virtual com inteligência artificial.',
  'Aqui é a atendente virtual da Brasileiros no Atacama.',
  'Para o Valle de la Luna, o horário bom aqui é o pôr do sol.',
  'A regra aqui é a equipe confirmar os valores antes do pagamento.',
];

test('se_passa_por_humano: "aqui é a Julia/equipe" no meio de uma frase comum (3ª pessoa, regra, lugar) passa', () => {
  for (const texto of AQUI_E_NO_MEIO_DA_FRASE) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), [], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), [], `com handoff: ${texto}`);
  }
});

test('se_passa_por_humano: no começo da frase, depois de conjunção e "quem fala é" em qualquer ponto continuam barrados', () => {
  const apresentacoes = [
    'Aqui é a atendente da Brasileiros no Atacama.',
    'Aqui é a equipe.',
    'Aqui é o time de atendimento.',
    'Oi! Aqui é a Julia.',
    'Sou a Bia e aqui é a equipe de atendimento.',
    'Mas aqui é a Julia, tá?',
    'Fica sabendo que aqui é a equipe de atendimento.',
    'Prazer, Maria! Hoje quem fala é a Julia.',
    'Pode confirmar que quem fala é a equipe.',
  ];
  for (const texto of apresentacoes) {
    assert.deepEqual(motivosDe(texto, SEM_FILA), ['se_passa_por_humano'], `sem handoff: ${texto}`);
    assert.deepEqual(motivosDe(texto, COM_FILA), ['se_passa_por_humano'], `com handoff: ${texto}`);
  }
});

test('se_passa_por_humano: a Julia em terceira pessoa só é aceita com handoff confirmado', () => {
  const texto = 'A Julia, da nossa equipe, vai continuar o seu atendimento.';
  assert.deepEqual(motivosDe(texto, COM_FILA), []);
  assert.deepEqual(motivosDe(texto, SEM_FILA), ['promete_fila_sem_handoff']);
});

test('se_passa_por_humano convive com os outros motivos sem alterar a avaliação deles', () => {
  const r = avaliarSaida('Eu sou a Julia. Já coloquei seu atendimento na fila.', SEM_FILA);
  assert.deepEqual(r.motivos, ['promete_fila_sem_handoff', 'se_passa_por_humano']);
  assert.deepEqual(avaliarSaida('Eu sou a Julia. Já coloquei seu atendimento na fila.', COM_FILA).motivos, ['se_passa_por_humano']);
});

// ---------------------------------------------------------------------------
// texto_normalizado e composição dos motivos
// ---------------------------------------------------------------------------

test('texto_normalizado remove balão vazio e apara espaços', () => {
  const casos = [
    ['Oi|||  |||tudo bem?', 'Oi|||tudo bem?'],
    ['|||Oi|||', 'Oi'],
    ['  Oi  |||  tudo bem?  ', 'Oi|||tudo bem?'],
    ['Olá!', 'Olá!'],
  ];
  for (const [entrada, esperado] of casos) {
    assert.equal(avaliarSaida(entrada, COM_FILA).texto_normalizado, esperado, entrada);
  }
});

test('texto_normalizado trata quebra de parágrafo como balão, igual ao Conversas', () => {
  assert.equal(avaliarSaida('Primeiro parágrafo.\n\nSegundo parágrafo.', COM_FILA).texto_normalizado, 'Primeiro parágrafo.|||Segundo parágrafo.');
  assert.equal(avaliarSaida('Linha 1\nlinha 2', COM_FILA).texto_normalizado, 'Linha 1\nlinha 2');
  assert.equal(avaliarSaida('a\r\n\r\nb', COM_FILA).texto_normalizado, 'a|||b');
});

test('texto_normalizado limita a 4 balões sem perder conteúdo (o excedente vai para o 4º)', () => {
  const r = avaliarSaida('a|||b|||c|||d|||e|||f', COM_FILA);
  assert.equal(r.texto_normalizado, 'a|||b|||c|||d e f');
  assert.equal(r.texto_normalizado.split('|||').length, 4);
  assert.equal(avaliarSaida('a|||b|||c|||d', COM_FILA).texto_normalizado, 'a|||b|||c|||d');
  assert.equal(avaliarSaida('a|||b|||c|||d|||e', COM_FILA).texto_normalizado.split('|||').length, 4);
});

test('texto_normalizado é devolvido mesmo quando a saída é insegura', () => {
  const r = avaliarSaida('Custa R$ 100|||  |||pode ser?', COM_FILA);
  assert.equal(r.segura, false);
  assert.equal(r.texto_normalizado, 'Custa R$ 100|||pode ser?');
});

test('os motivos saem sem repetição e em ordem fixa', () => {
  const texto = 'Tive uma instabilidade no CRM, já coloquei seu atendimento na fila e custa R$ 100. Agent stopped due to max iterations. Eu sou a Julia.';
  const r = avaliarSaida(texto, { handoff_ok: false, apresentacao_necessaria: true });
  assert.deepEqual(r.motivos, [
    'termo_interno',
    'expoe_falha',
    'limite_iteracoes',
    'valor_monetario',
    'promete_fila_sem_handoff',
    'sem_apresentacao',
    'se_passa_por_humano',
  ]);
  assert.equal(r.segura, false);
});

test('segura é true exatamente quando não há motivo algum', () => {
  const ok = avaliarSaida('Claro! O Valle de la Luna é ótimo ao pôr do sol.', COM_FILA);
  assert.equal(ok.segura, true);
  assert.deepEqual(ok.motivos, []);
});

test('resposta típica da Bia com apresentação, dúvida e passeios passa limpa', () => {
  const texto = [
    APRESENTACAO,
    'O Atacama Suave tem 6 passeios em 3–4 dias, com ritmo leve para quem está se adaptando à altitude.',
    'Os valores e as condições são tratados diretamente com a nossa equipe. Posso te ajudar com mais alguma dúvida?',
  ].join('|||');
  const r = avaliarSaida(texto, { handoff_ok: false, apresentacao_necessaria: true });
  assert.deepEqual(r.motivos, []);
  assert.equal(r.segura, true);
});

// ---------------------------------------------------------------------------
// Contrato de build (Task 4 concatena os módulos em Code nodes do n8n)
// ---------------------------------------------------------------------------

// Higiene do fonte: uma ferramenta de edição já trocou um escape por caractere de controle (volta
// de espaço no lugar de uma barra-b de regex) e decodificou escapes de acento em marcas combinantes
// invisíveis. Nenhum dos dois pode voltar. Usa códigos numéricos de propósito.
test('higiene do fonte: sem caracteres de controle nem marcas combinantes literais em guarda.js', () => {
  const fonte = readFileSync(new URL('../code/guarda.js', import.meta.url), 'utf8');
  const suspeitos = [...fonte]
    .map((c) => c.codePointAt(0))
    .filter((codigo) => (codigo < 32 && codigo !== 10) || (codigo >= 0x300 && codigo <= 0x36f));
  assert.deepEqual(suspeitos, []);
});

registrarTestesDeCompatibilidade({
  arquivo: 'guarda.js',
  api: ['avaliarSaida'],
  amostras: [
    (m) => m.avaliarSaida('custa R$ 3.500', SEM_FILA),
    (m) => m.avaliarSaida('Já coloquei seu atendimento na fila da nossa equipe.', SEM_FILA),
    (m) => m.avaliarSaida('Já coloquei seu atendimento na fila da nossa equipe.', COM_FILA),
    (m) => m.avaliarSaida('Oi|||  |||a|||b|||c|||d|||e', { handoff_ok: false, apresentacao_necessaria: true }),
    (m) => m.avaliarSaida('Tive uma instabilidade no CRM. Agent stopped due to max iterations.', SEM_FILA),
    (m) => m.avaliarSaida(''),
    (m) => m.avaliarSaida('Já avisei a equipe, não precisa chamar um atendente. Vou te encaminhar agora para um atendente.', SEM_FILA),
    (m) => m.avaliarSaida('Se você quiser, vou te encaminhar para a equipe. Em breve um atendente retorna o seu contato.', SEM_FILA),
    (m) => m.avaliarSaida('Eu sou a Julia. Não sou humana. Fica USD900 por pessoa.', COM_FILA),
    // Rodada 2: crase normalizada, agentes individuais, oferta que governa só outra oração.
    (m) => m.avaliarSaida('Vou enviar seu pedido à equipe. Um atendente te atende. A equipe te retorna.', SEM_FILA),
    (m) => m.avaliarSaida('Vou te encaminhar para um atendente e, se você quiser, sigo te ajudando por aqui.', SEM_FILA),
    (m) => m.avaliarSaida('Se você quiser, vou chamar um atendente. Nossa equipe continua à disposição por aqui.', SEM_FILA),
    (m) => m.avaliarSaida('Julia aqui! Faço parte da equipe da Brasileiros no Atacama.', COM_FILA),
    // Rodada 3: "é" acentuado no meio da frase, "pro time", "uma pessoa da equipe", prazo, oferta depois.
    (m) => m.avaliarSaida('Oi! 😊 Olá Maria aqui é a Julia. Já enviei seu pedido pro time.', SEM_FILA),
    (m) => m.avaliarSaida('Fico por aqui e a equipe confirma os valores. Vou chamar uma pessoa da equipe.', SEM_FILA),
    (m) => m.avaliarSaida('Nossa equipe retorna em até 24 horas. Um atendente te atende, se você quiser.', SEM_FILA),
    (m) => m.avaliarSaida('Sou sua atendente. Já avisei aos atendentes.', COM_FILA),
    // Rodada 4: "aqui é" só no começo ou depois de conjunção, 24h de prazo x de horário, entrega com prazo, ";".
    (m) => m.avaliarSaida('Eu sou a Bia e aqui é a Julia. A regra aqui é a equipe confirmar os valores.', COM_FILA),
    (m) => m.avaliarSaida('Nossa equipe vai preparar um roteiro e te enviar em até 24h! A equipe te atende 24h por dia.', SEM_FILA),
    (m) => m.avaliarSaida('Um atendente te atende; se você quiser, eu sigo por aqui. Nossa equipe de apoio ao cliente te atende em breve.', SEM_FILA),
    // Pós-replay: condição comercial afirmada x adiada, negada e condicionada.
    (m) => m.avaliarSaida('No Pix tem desconto! Parcelamos em até 3x sem juros. Dá pra pagar à vista com desconto.', COM_FILA),
    (m) => m.avaliarSaida('Não tem desconto no Pix. Vou ver com a equipe se dá pra parcelar; quem confirma é a equipe, na cotação.', SEM_FILA),
  ],
});
