# Il blog di Vinaris

Il blog è pubblico: `/it/blog/` e `/en/blog/`, pagine statiche come le guide, lette bene dai motori di ricerca. Ogni articolo è un file di testo nel repository; il generatore delle pagine pubbliche ne fa le pagine, il feed RSS e le voci della sitemap.

Finché nessun articolo è pubblicato in una lingua, il blog di quella lingua non esiste: nessuna pagina e nessun link nel menu.

## Scrivere un articolo

1. Copia `frontend/content/blog/it/modello-articolo.md` (o crea il file in `frontend/content/blog/en/` per l'inglese) con un nome nuovo: parole minuscole unite da trattini, ad esempio `tre-annate-di-barolo.md`. Il nome diventa l'indirizzo: `/it/blog/tre-annate-di-barolo/`.
2. Compila i campi tra i due `---`:

| Campo | Obbligatorio | Cosa contiene |
|---|---|---|
| `title` | sì | Il titolo: con " \| Vinaris" deve stare tra 30 e 60 caratteri |
| `description` | sì | Tra 110 e 160 caratteri: compare sotto il titolo e nei risultati di Google |
| `date` | sì | `AAAA-MM-GG`. Una data futura aspetta il suo giorno: l'articolo esce al primo deploy da quella data |
| `updated` | no | Data dell'ultima revisione importante, non prima di `date` |
| `category` | no | Una parola o due sopra il titolo, ad esempio `Appunti di cantina` |
| `translation` | no | Il nome del file dell'altra lingua (senza `.md`); le due versioni devono nominarsi a vicenda |
| `image` | no | Un'immagine tua per l'anteprima social, in `public/blog/` o `public/og/` |
| `draft` | no | `true` finché è una bozza: non viene pubblicato |

3. Scrivi il testo sotto i campi:
   - un paragrafo d'apertura, poi sezioni che iniziano con `## Titolo della sezione` (e `### Sottotitolo` se serve);
   - `**grassetto**`, `*corsivo*`, `[testo del link](/it/guide/...)` o `[fonte](https://...)`;
   - elenchi con `- ` o `1. `, citazioni con `> `;
   - immagini su una riga da sole, sempre con una descrizione: `![Tre bottiglie sul tavolo](/blog/barolo.jpg)`, con il file in `frontend/public/blog/`.

   L'HTML incollato non viene interpretato: compare come testo.

4. Rileggi tutto, fatti e date compresi. Un articolo con il tuo nome è una tua affermazione.

## Pubblicare

Da `frontend/`, quando l'articolo è pronto e ha `draft: false` (o nessun campo `draft`):

```powershell
npm.cmd run generate:seo-guides     # pagine, RSS e sitemap; ferma tutto se un campo è sbagliato
..\backend\.venv\Scripts\python ..\scripts\generate_og_images.py   # l'anteprima social dal titolo
npm.cmd run dev                     # controlla /it/blog/ e l'articolo nel browser
```

Poi commit e push, e `./update.sh` sul server: il deploy segnala la sitemap cambiata ai motori di ricerca (IndexNow). In Google Search Console puoi chiedere l'indicizzazione dell'indirizzo nuovo.

Il generatore si ferma, spiegando dove, se un titolo o una descrizione sono fuori misura, se manca un campo, se un'immagine non è nella cartella o se due traduzioni non si nominano a vicenda. `npm run test:blog` verifica il generatore stesso.

## Regole sul contenuto

- **Pochi articoli curati, non tanti generati.** Google penalizza i contenuti prodotti in serie senza valore e chiede di verificare a mano i testi scritti con l'AI. Due-quattro articoli al mese, ognuno con qualcosa di tuo: una bottiglia aperta, un'esperienza, un'opinione.
- **Mai dati copiati** da Vivino, Wine-Searcher o CellarTracker (punteggi, prezzi, note), come nel resto dell'app.
- **Wine Pulse non si ripubblica qui:** riassume articoli di altri, va bene dentro l'app ma non in pagine pubbliche.
- **Fonti linkate** quando citi un dato (un disciplinare, un'annata, un prezzo): il link esterno si apre in una nuova scheda.
- **Un invito, non una pubblicità:** ogni articolo finisce già con l'invito a creare la cantina su Vinaris; nel testo basta citare una funzione quando serve davvero (ad esempio un link a una guida).

## Modello di richiesta per una bozza (ChatGPT o Claude)

Compila le parti tra parentesi quadre e incolla tutto:

```text
Scrivi la bozza di un articolo per il blog di Vinaris, una cantina digitale per
collezionisti di vino. L'autore è Omar Bariffi, collezionista in Ticino.

Argomento: [es. tre annate di Barolo aperte la stessa sera]
La mia esperienza da cui partire: [cosa hai aperto, con chi, cosa hai notato]
Lettore: un appassionato che colleziona vino, non un professionista.
Lingua: [italiano / inglese]. Lunghezza: 700-1100 parole.

Regole:
- Tono personale e concreto, in prima persona, senza enfasi pubblicitaria.
- Non inventare fatti, punteggi, prezzi o citazioni. Dove serve un dato che
  non conosci con certezza scrivi [DA VERIFICARE: ...].
- Nessun dato preso da Vivino, Wine-Searcher o CellarTracker.
- Formato Markdown: un paragrafo d'apertura, poi sezioni con "## ", elenchi
  con "- ". Niente titolo principale con "# " e niente HTML.
- Proponi in cima: un titolo di 30-50 caratteri e una descrizione di 110-160
  caratteri.
```

La bozza è un punto di partenza: riscrivi le parti che non suonano tue, verifica ogni `[DA VERIFICARE]` e togli quello che non hai vissuto.
