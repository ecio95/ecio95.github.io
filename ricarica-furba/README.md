# Ricarica Furba – prezzi delle colonnine

File usati dall'app Android **Ricarica Furba** (app personale di Alessio):

- `tariffs.json`: prezzi indicativi delle reti di ricarica italiane, delle app (EVDC, Electroverse…) e dei piani in abbonamento. L'app lo scarica da sola ogni 12 ore e lo usa quando la data `updated` è più recente della sua.
- `status.json`: esito dell'ultimo controllo automatico, fonte per fonte.
- `promos.json`: promozioni, codici sconto e incentivi in corso (ognuno con fonte, link e, se c'è, scadenza). È fatto da `promos-curated.json` (scritte a mano dopo averle controllate su siti ufficiali o comunicati) più i codici letti ogni giorno dalla pagina ufficiale di Electra; le scadute spariscono da sole. L'app lo scarica ogni 12 ore.

Ogni giorno l'attività `.github/workflows/ricarica-furba-prezzi.yml` rilegge le pagine pubbliche dei siti ufficiali (Enel On Your Way, valida anche per Ewiva, il PDF Enel con i prezzi sulle colonnine degli altri operatori e i prezzi IONITY per l'Italia da ionity.eu) e aggiorna il file solo se un prezzo è cambiato davvero. Gli altri prezzi vengono dalle pagine ufficiali degli operatori e dall'osservatorio prezzi Adiconsum/TariffEV.

Prezzi IVA inclusa e solo indicativi: il prezzo reale va sempre controllato nell'app dell'operatore prima di ricaricare.

Non rinominare né spostare questi file: l'app li cerca a questo indirizzo.
