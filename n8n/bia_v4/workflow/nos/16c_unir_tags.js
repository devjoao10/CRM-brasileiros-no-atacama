// BIA-RESILIENCIA-01 — 16c Unir tags: PUT /api/tags/lead/{id} SUBSTITUI o conjunto, então vai
// a UNIÃO das tags atuais com as desejadas. Tag desejada que não existe no CRM é ignorada.
const nomesDesejados = $('15p Planejar pós-resposta').first().json.plano.tags.nomes;
const todas = $('16a Listar tags CRM').first().json.tags;
const atuais = $('16b Tags atuais do lead').first().json.tags;
if (!Array.isArray(todas) || !Array.isArray(atuais)) {
  return [{ json: { mudou: false, tag_ids: [], motivo: 'resposta de tags fora do formato esperado' } }];
}
const idPorNome = new Map();
for (const tag of todas) {
  if (tag && Number.isSafeInteger(tag.id) && typeof tag.nome === 'string') idPorNome.set(tag.nome.trim().toLowerCase(), tag.id);
}
const idsAtuais = [...new Set(atuais.filter((tag) => tag && Number.isSafeInteger(tag.id)).map((tag) => tag.id))];
const uniao = new Set(idsAtuais);
const ausentesNoCrm = [];
for (const nome of nomesDesejados) {
  const id = idPorNome.get(String(nome).trim().toLowerCase());
  if (id === undefined) ausentesNoCrm.push(nome);
  else uniao.add(id);
}
return [{ json: { mudou: uniao.size > idsAtuais.length, tag_ids: [...uniao], tags_ausentes_no_crm: ausentesNoCrm } }];
// --- seguro ---
// Na dúvida não grava: um PUT com a lista errada apagaria tags do lead.
return [{ json: { mudou: false, tag_ids: [], falha } }];
