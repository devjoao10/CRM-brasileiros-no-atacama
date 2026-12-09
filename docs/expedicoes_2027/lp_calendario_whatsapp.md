# LP Calendário 2027 — abrir o WhatsApp no pré-cadastro (EXP27-01)

Hoje o formulário da LP (`bna-calendario-expedicoes-2027/assets/js/calendar-app.js`) valida,
mostra "Pré-Cadastro Confirmado" e **descarta os dados**. Este trecho faz o envio abrir o
WhatsApp da BNA com um texto pronto que o Conversas reconhece (`pre cadastro vip` +
`expedicoes 2027`) para pôr o lead no funil "Expedições 2027" com a Alessandra.

## Onde colar

Em `setupForm()`, dentro do `form.addEventListener("submit", ...)`, logo **depois** do bloco
`hiddenSummary.value = chosen.map(...)` e **antes** do `try { document.dispatchEvent(...) }`.

```js
      /* EXP27-01: abre o WhatsApp com o pré-cadastro (texto reconhecido pelo Conversas) */
      var waTexto = [
        "Olá! Fiz meu Pré-Cadastro VIP nas Expedições 2027 da BNA.",
        "Nome: " + nameVal,
        "E-mail: " + emailVal,
        "Expedições de interesse:",
      ]
        .concat(
          chosen.map(function (e) {
            return "- " + e.month + " (" + e.dateRange + ") - " + e.title;
          })
        )
        .join("\n");
      var waUrl =
        "https://wa.me/" +
        (global.BNA_WHATSAPP_PHONE || "555192500820") +
        "?text=" +
        encodeURIComponent(waTexto);
      var waJanela = global.open(waUrl, "_blank");
      if (!waJanela) global.location.href = waUrl; // navegador bloqueou a nova aba
```

## Não mude

- A primeira linha (`Pré-Cadastro VIP` e `Expedições 2027`) — é o que o Conversas detecta.
- Os títulos das expedições (`e.title`) — viram as tags `Expedição 2027: …`.

## Conferir depois de publicar

Preencher o formulário com um número de teste e escolher 2 expedições: o WhatsApp abre com o
texto acima; ao enviar, o lead aparece no funil "Expedições 2027", com as tags
`Origem: LP Calendário 2027` e uma `Expedição 2027: …` por expedição, responsável Alessandra.
