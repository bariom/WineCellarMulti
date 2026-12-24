import type { Locale } from "../types";

export type HelpGuide = {
  eyebrow: string;
  title: string;
  intro: string;
  sections: Array<{ title: string; body: string; bullets: string[] }>;
};

export const helpGuideContentV2: Record<Locale, HelpGuide> = {
  en: {
    eyebrow: "Guide",
    title: "How to use Vinaris",
    intro:
      "This guide is designed as a practical operating manual for collectors. Start with setup, then use the later sections as a working reference for cellar routines, buying decisions, AI, and shared workflows.",
    sections: [
      {
        title: "1. Start with your cellar",
        body: "The Cellar view is where your real collection lives. Add delivered bottles first, then ordered bottles, future deliveries, and shared positions.",
        bullets: [
          "Use Add to register producer, vintage, quantity, bottle format, status, and purchase price.",
          "[AI] After photo recognition, check the wine and vintage, then use Save and complete with AI to add verified grapes, cellar notes, drinking window, and market value in one analysis.",
          "Vintage supports classic years plus NV or MV for non-vintage cuvees.",
          "For shared bottles, define ownership and percentages directly in the wine record.",
          "If you already have structured data, import it from Settings > Data.",
        ],
      },
      {
        title: "2. Use the dashboard to decide what matters now",
        body: "Home is not just a summary. It is your operational screen for drinking decisions, upcoming deliveries, and data cleanup.",
        bullets: [
          "Start from the focus bar at the top: Collector focus, Drink well today, and Balanced cellar reorganize the summary and the cards around your current goal.",
          "Timeline helps you track futures and expected arrivals over time.",
          "Value and data views help you spot concentration, missing fields, and stale pricing faster.",
        ],
      },
      {
        title: "3. Build a buying workflow with Wishlist",
        body: "Save a wine to remember or try, evaluate an offer, or plan purchases across a list. Start with the three choices at the top of Wishlist.",
        bullets: [
          "Create multiple wishlist lists when you want to separate themes such as reds, Champagne, restaurant buys, or short-term opportunities.",
          "Add target prices, priority, purpose, merchant notes, and optional AI context notes.",
          "[AI] Use AI suggestions, if configured, to refine buying strategy, purpose, and live market price.",
          "Open a wine and choose I tasted it to save an experience without adding bottles. Record purchase adds the purchased quantity to your cellar.",
          "Plan your purchases opens the strategy and its taste-profile option; generate the AI advice when you are ready. Manage lists and summary contains list creation, renaming, deletion and totals.",
        ],
      },
      {
        title: "4. Use wine details as your decision screen",
        body: "Open any wine to see the full card with value, drinking window, notes, ownership, grapes, scores, and value history.",
        bullets: [
          "[AI] The drinking window shows young, ideal, and past-window periods with the current year marker when AI window data has been generated.",
          "[AI] Market price checks can enrich the wine card with AI-assisted live pricing and source-backed value context.",
          "Value evolution tracks the historical pricing points you record over time.",
          "Edit mode is the place to update scores, tags, grapes, quantities, format, and delivery state.",
        ],
      },
      {
        title: "5. Record consumption and preserve tasting memory",
        body: "When a bottle is consumed, Vinaris reduces the cellar quantity and stores the tasting information in your Journal.",
        bullets: [
          "Use Bottle consumed from the wine detail to register date, note, occasion, pairing, companions, and tasting rating.",
          "Once the last bottle is gone, the wine moves out of the active cellar and remains available in your Journal.",
          "History is your long-term tasting archive, not just a deleted-bottles list.",
          "Consumed entries can be edited later if you want to add details you forgot during the first tasting registration.",
        ],
      },
      {
        title: "6. Activate AI only if you want it",
        body: "Vinaris works without AI. Free-tier accounts activate AI with an AI Pack; subscribers may also connect a personal OpenAI key.",
        bullets: [
          "AI can help with tasting notes, drinking windows, price checks, grapes, wishlist strategy, pairings, and direct wine comparisons.",
          "On the free tier, buy an AI Pack directly in the app and let Vinaris handle AI usage.",
          "Your own token is encrypted and stored securely, while AI Pack usage is tracked inside your account budget.",
          "All AI settings live in Settings > AI and remain under your control.",
        ],
      },
      {
        title: "7. Use the sommelier and comparison tools",
        body: "Vinaris is not only a cellar ledger. It also helps you decide what to open, what to buy, and how two bottles differ.",
        bullets: [
          "[AI] Pairing lets you enter a dish and ask the AI sommelier for the best matches from your cellar or from the market.",
          "Write a wish for a single pairing, such as \"only red wine\": it is respected without saving it. Save your tastes to use them every time, or ignore them for one request.",
          "Set a max pairing budget when you want a good match under a price ceiling, not necessarily the best bottle in the cellar.",
          "Wine comparison helps you place two wines side by side before opening or buying.",
          "[AI] AI comparison works best on two wines and returns style, readiness, occasion, and cellar-value judgment.",
        ],
      },
      {
        title: "8. Manage cellars, access, and shared workflows",
        body: "Vinaris supports multiple cellars per user, cellar invitations, and mirrored shared positions between collectors.",
        bullets: [
          "Use Settings > Cellars to rename the active cellar, create a new one, or switch between existing cellars.",
          "Anyone you invite to a cellar must already have their own Vinaris account.",
          "For shared wines, first grant visibility to shared bottles, then send the shared position so it appears in the other collector's cellar too.",
        ],
      },
      {
        title: "9. Follow notifications and data quality",
        body: "Notifications and data-quality views help you keep the cellar operational instead of slowly drifting out of date.",
        bullets: [
          "Notifications help you track invites, redeem codes, approvals, expiring access, incoming shared positions, future deliveries, and wines waiting to be collected.",
          "Data Quality highlights missing value, drink window, grapes, and scores so you know what to complete next.",
          "Wines without a usable vintage such as NV or MV are excluded from drink-window missing-data checks where appropriate.",
        ],
      },
      {
        title: "10. Import, export, and move data safely",
        body: "Vinaris supports structured export and import so each cellar can be backed up or restored with intent.",
        bullets: [
          "For a real backup use Settings > Data > Complete backup: one ZIP file with wines, tastings, bottle photos, purchase documents, goals and taste profile. API keys, account and subscription are not included.",
          "To restore it, upload the ZIP under Restore a backup: Vinaris shows what the file contains before anything is written. The cellar must be empty first.",
          "The custom JSON export is still available when you only need some blocks.",
          "Vinaris JSON import is meant for Vinaris exports and can restore more than wines alone depending on the selected blocks.",
          "Be careful when importing shared data such as members, invites, and ownership because those blocks can grant access to other accounts.",
          "Offline backup loading appears when you are without network, or after a failed login caused by missing connectivity, so you can still browse a cellar snapshot in read-only mode.",
        ],
      },
    ],
  },
  it: {
    eyebrow: "Guida",
    title: "Come usare Vinaris",
    intro:
      "Questa guida è pensata come manuale operativo per il collezionista. Parti dalla configurazione iniziale e poi usa le sezioni successive come riferimento pratico per routine di cantina, acquisti, AI e condivisioni.",
    sections: [
      {
        title: "1. Parti dalla tua cantina",
        body: "La vista Cantina è il luogo dove vive la collezione reale. Inserisci prima i vini già in cantina, poi ordini, consegne future e posizioni condivise.",
        bullets: [
          "Usa Aggiungi per registrare produttore, annata, quantità, formato bottiglia, stato e prezzo di acquisto.",
          "[AI] Dopo il riconoscimento da foto, controlla vino e annata e usa Salva e completa con AI per aggiungere uve verificate, note di cantina, finestra di beva e valore di mercato con un’unica analisi.",
          "L'annata supporta gli anni classici ma anche NV o MV per cuvée non millesimate.",
          "Per le bottiglie condivise, definisci proprietà e percentuali direttamente nella scheda vino.",
          "Se hai già dati strutturati, importali da Impostazioni > Data.",
        ],
      },
      {
        title: "2. Usa la dashboard per capire cosa conta adesso",
        body: "La Home non è solo un riepilogo. È la schermata operativa per decidere cosa bere, cosa arriverà e quali dati completare.",
        bullets: [
          "Parti dalla barra dei focus in alto: Focus collezionista, Bere bene oggi e Cantina equilibrata riorganizzano il riepilogo e le schede in base al tuo obiettivo del momento.",
          "Timeline ti aiuta a seguire futures ed arrivi attesi nel tempo.",
          "Le viste valore e qualità dati ti aiutano a vedere più rapidamente concentrazione, campi mancanti e prezzi da aggiornare.",
        ],
      },
      {
        title: "3. Costruisci il flusso acquisti con la Wishlist",
        body: "Salva un vino da ricordare o provare, valuta un’offerta oppure pianifica gli acquisti di una lista. Parti dalle tre scelte in cima alla Wishlist.",
        bullets: [
          "Crea più liste wishlist quando vuoi separare temi diversi, come rossi, Champagne, acquisti da ristorante o opportunità di breve periodo.",
          "Aggiungi prezzi target, priorità, scopo, note merchant e, se utile, una nota contesto AI.",
          "[AI] Usa i suggerimenti AI, se configurati, per affinare strategia di acquisto, scopo e prezzo di mercato live.",
          "Apri un vino e scegli Ho assaggiato per salvare un’esperienza senza aggiungere bottiglie. Registra acquisto aggiunge alla cantina la quantità acquistata.",
          "Pianifica gli acquisti apre la strategia e l’opzione del profilo gusto; genera il consiglio AI quando sei pronto. Gestisci liste e riepilogo raccoglie creazione, rinomina, eliminazione e totali.",
        ],
      },
      {
        title: "4. Usa il dettaglio vino come schermo decisionale",
        body: "Apri un vino per vedere la scheda completa con valore, finestra di beva, note, proprietà, uve, punteggi e storico del valore.",
        bullets: [
          "[AI] La finestra di beva evidenzia il periodo giovane, ideale e oltre finestra con l'indicatore dell'anno corrente quando hai generato i dati AI della finestra.",
          "[AI] I controlli di prezzo possono arricchire la scheda vino con valore di mercato live assistito da AI e fonti verificate.",
          "L'evoluzione valore tiene traccia dei punti prezzo che registri nel tempo.",
          "La modalità modifica è il posto giusto per aggiornare punteggi, tag, uve, quantità, formato e stato consegna.",
        ],
      },
      {
        title: "5. Registra il consumo e conserva la memoria degustativa",
        body: "Quando una bottiglia viene bevuta, Vinaris scala la quantità in cantina e salva i dati della degustazione nel Diario.",
        bullets: [
          "Usa Bevuta 1 dal dettaglio vino per registrare data, nota, occasione, abbinamento, compagni e voto degustativo.",
          "Quando finisce l'ultima bottiglia, il vino esce dalla cantina attiva ma resta consultabile nel Diario.",
          "Il Diario è il tuo archivio degustativo di lungo periodo, non solo una lista di bottiglie eliminate.",
          "Le bevute registrate possono essere modificate in un secondo momento se vuoi completare note o dettagli dimenticati.",
        ],
      },
      {
        title: "6. Attiva l'AI solo se ti serve",
        body: "Vinaris funziona anche senza AI. Nel piano gratuito l'AI si attiva con un AI Pack; gli abbonati possono anche collegare una chiave OpenAI personale.",
        bullets: [
          "L'AI può aiutarti con note degustative, finestre di beva, controlli di valore, uvaggi, strategia wishlist, abbinamenti e confronti diretti tra vini.",
          "Nel piano gratuito acquista un AI Pack direttamente nell'app e lascia a Vinaris la gestione dell'uso AI.",
          "Il tuo token personale viene criptato e archiviato in modo sicuro, mentre l'AI Pack usa il budget interno del tuo account.",
          "Tutte le impostazioni AI vivono in Impostazioni > AI e restano sotto il tuo controllo.",
        ],
      },
      {
        title: "7. Usa sommelier AI e confronto vini",
        body: "Vinaris non è solo un registro di cantina. Ti aiuta anche a decidere cosa aprire, cosa comprare e come due bottiglie si differenziano.",
        bullets: [
          "[AI] Abbinamento ti permette di inserire un piatto e chiedere al sommelier AI i match migliori dalla tua cantina o dal mercato.",
          "Scrivi un desiderio per un solo abbinamento, per esempio «solo vino rosso»: viene rispettato anche senza salvarlo. Salva i tuoi gusti per usarli sempre, oppure ignorali per una singola richiesta.",
          "Puoi fissare un budget massimo per ottenere un abbinamento buono entro una certa soglia di prezzo, non per forza la bottiglia migliore in assoluto.",
          "Confronto vini ti aiuta a mettere due fino a quattro bottiglie fianco a fianco prima di aprirle o comprarle.",
          "[AI] Il confronto AI funziona al meglio su due vini e restituisce stile, prontezza, occasione ideale e giudizio cantina/valore.",
        ],
      },
      {
        title: "8. Gestisci cantine, accessi e flussi condivisi",
        body: "Vinaris supporta più cantine per utente, inviti in cantina e rispecchiamento delle posizioni condivise tra collezionisti.",
        bullets: [
          "Usa Impostazioni > Cantine per rinominare la cantina attiva, crearne una nuova o passare da una cantina all'altra.",
          "Chi inviti in una cantina deve comunque essere già titolare di un account Vinaris.",
          "Per i vini condivisi, prima concedi visibilità alle sole bottiglie condivise e poi invia la posizione così comparirà anche nella cantina dell'altro collezionista.",
        ],
      },
      {
        title: "9. Segui notifiche e qualità dati",
        body: "Notifiche e controlli qualità dati servono a mantenere la cantina operativa, non semplicemente popolata.",
        bullets: [
          "Le notifiche ti aiutano a seguire inviti, codici redeem, approvazioni, accessi in scadenza, posizioni condivise in arrivo, consegne future e vini da ritirare.",
          "Qualità dati evidenzia valori mancanti, finestre di beva assenti, uve mancanti e punteggi non ancora censiti.",
          "I vini senza annata utile, come NV o MV, vengono esclusi dai controlli sulla finestra di beva quando non è sensato richiederla.",
        ],
      },
      {
        title: "10. Importa, esporta e sposta i dati con criterio",
        body: "Vinaris supporta export e import strutturati così ogni cantina può essere salvata o ripristinata in modo intenzionale.",
        bullets: [
          "Per un vero backup usa Impostazioni > Dati > Backup completo: un unico file ZIP con vini, bevute, foto delle bottiglie, documenti d'acquisto, obiettivi e profilo gustativo. Chiavi API, account e abbonamento non sono inclusi.",
          "Per ripristinarlo carica lo ZIP in Ripristina un backup: Vinaris mostra cosa contiene il file prima di scrivere qualsiasi cosa. La cantina deve prima essere vuota.",
          "L'esportazione JSON personalizzata resta disponibile quando ti servono solo alcuni blocchi.",
          "L'import JSON Vinaris è pensato per gli export Vinaris e può ripristinare più elementi dei soli vini, a seconda dei blocchi selezionati.",
          "Fai attenzione ai dati condivisi come membri, inviti e proprietà perché quei blocchi possono dare accesso anche ad altri account.",
          "Il backup offline compare quando sei senza rete, oppure dopo un login fallito per assenza di connessione, così puoi comunque consultare uno snapshot in sola lettura.",
        ],
      },
    ],
  },
};
