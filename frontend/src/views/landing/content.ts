import type { Locale } from "../../types";

export type LandingCopy = {
  nav: { product: string; dashboard: string; maturity: string; sommelier: string; insights: string; pricing: string; guides: string; blog: string; news: string };
  conversion: {
    benefits: string; planTitle: string; planBody: string; faqTitle: string;
    stepsTitle: string; steps: Array<{ title: string; body: string }>;
    trustTitle: string; trustBody: string; trustContact: string;
    /** Payment, cancellation and data lines shown next to the CTA and the plans. */
    safety: string; dataNote: string;
    pricingLink: string; currencyNote: string;
    faq: Array<{ question: string; answer: string }>;
  };
  news: {
    eyebrow: string; title: string; body: string; order: string; action: string; note: string;
    entries: Array<{
      id: string; date: string; dateLabel: string; label: string; title: string; tab: string;
      body: string; availability: string; featured: boolean;
      action: string;
      /** The button for signed-in users, who go straight to the feature. */
      memberAction: string;
    }>;
  };
  dashboard: {
    eyebrow: string; title: string; body: string; action: string; note: string;
    steps: Array<{ title: string; body: string }>;
    preview: string; name: string; welcome: string; ready: string; memories: string; memory: string; caption: string;
  };
  header: { login: string; register: string; demo: string; menu: string; close: string; language: string; tagline: string };
  hero: {
    eyebrow: string;
    title: string;
    lead: string;
    primary: string;
    secondary: string;
    demo: string;
    demoNote: string;
    previewCaption: string;
    previewAlt: string;
    signal: string;
    web: string;
    safety: string;
  };
  value: Array<{ title: string; body: string }>;
  origin: {
    eyebrow: string;
    title: string;
    body: string;
    signature: string;
    demoLabel: string;
    desktopCaption: string;
    mobileCaption: string;
    desktopAlt: string;
    mobileAlt: string;
  };
  journey: {
    eyebrow: string;
    title: string;
    body: string;
    steps: Array<{ title: string; body: string }>;
    capture: string;
    recognised: string;
    enriched: string;
  };
  maturity: {
    eyebrow: string;
    title: string;
    body: string;
    stages: [string, string, string, string];
    bottle: string;
    ideal: string;
    peak: string;
    risk: string;
    note: string;
  };
  sommelier: {
    eyebrow: string;
    title: string;
    body: string;
    question: string;
    answer: string;
    cellarLabel: string;
    ready: string;
    alternative: string;
  };
  insights: {
    eyebrow: string;
    title: string;
    body: string;
    bottles: string;
    value: string;
    ready: string;
    regions: string;
    deliveries: string;
    growth: string;
    regionNames: [string, string, string];
  };
  restaurant: {
    eyebrow: string;
    title: string;
    body: string;
    availability: string;
    initialFee: string;
    contact: string;
    dashboardAlt: string;
  };
  features: {
    eyebrow: string;
    title: string;
    items: Array<{ title: string; body: string; stat: string }>;
  };
  closing: {
    eyebrow: string;
    title: string;
    body: string;
    primary: string;
    demo: string;
    tiers: Array<{ label: string; name: string; price: string; period: string; altPrice: string; badge: string; body: string; note: string }>;
    aiNote: string;
    /** Every difference between the plans; true/false render as included / not included. */
    compare: { title: string; columns: [string, string, string]; included: string; excluded: string; rows: Array<[string, string | boolean, string | boolean]> };
  };
  footer: { statement: string; guides: string; blog: string; pricing: string; features: string; about: string; contact: string; privacy: string; cookies: string; terms: string; login: string };
  meta: { title: string; description: string };
};

export const landingCopy: Record<Locale, LandingCopy> = {
  it: {
    nav: { product: "Come funziona", dashboard: "La tua dashboard", maturity: "Finestra di beva", sommelier: "Sommelier", insights: "Analisi", pricing: "Prezzi", guides: "Guide", blog: "Blog", news: "Novità" },
    conversion: {
      benefits: "Più piacere di scegliere. Meno cose da ricordare.",
      stepsTitle: "La tua cantina prende forma in tre passi.",
      steps: [
        { title: "Crea il tuo account", body: "Registrati gratis e conferma il tuo indirizzo email." },
        { title: "Aggiungi il primo vino", body: "Cerca un vino o inseriscilo a mano. Per gli acquisti più grandi, scopri la scansione di fatture e scontrini." },
        { title: "Fai spazio alla tua collezione", body: "Ritrova le bottiglie, segui gli acquisti e conserva le tue degustazioni." },
      ],
      planTitle: "Inizia gratis. Cresci con la tua cantina.",
      planBody: "Parti dalle tue prime etichette e scegli le funzioni aggiuntive quando ti servono.",
      pricingLink: "Confronta i piani",
      currencyNote: "Prezzi in franchi svizzeri (CHF).",
      safety: "Pagamenti con Stripe: Vinaris non vede mai i dati della tua carta. Gestisci o disdici l’abbonamento dal portale di fatturazione nell’app.",
      dataNote: "La tua cantina è visibile solo a te e alle persone che inviti. Puoi esportare i dati o cancellare l’account dall’app in qualsiasi momento.",
      faqTitle: "Prima di iniziare",
      trustTitle: "Creato da chi il vino lo colleziona.",
      trustBody: "Vinaris nasce dalla mia cantina e dal desiderio di seguire ogni bottiglia, dall’acquisto al brindisi. Lo uso ogni giorno e continuo a migliorarlo.",
      trustContact: "Scrivimi",
      faq: [
        { question: "Che cos’è Vinaris?", answer: "È una web app per la tua cantina privata: organizzi i vini che possiedi, segui acquisti e degustazioni e trovi le bottiglie da aprire." },
        { question: "Che cosa comprende l’account gratuito?", answer: "Il piano Degustazione permette di gestire fino a 15 etichette attive. Le funzioni Premium richiedono un abbonamento; il credito AI è disponibile anche per il piano gratuito." },
        { question: "Perché 15 etichette e non bottiglie illimitate?", answer: "Il limite conta le etichette, non le bottiglie: sei bottiglie dello stesso Barolo 2016 sono un’etichetta sola, e i vini che hai finito di bere non contano più. Per molte cantine agli inizi 15 etichette bastano; quando la collezione cresce, Riserva costa CHF 6 al mese o CHF 60 all’anno e non ha limiti di etichette." },
        { question: "Da dove vengono le stime di valore?", answer: "Quando chiedi una stima, Vinaris cerca sul web i prezzi attuali della bottiglia presso le enoteche del mercato che hai scelto, per esempio la Svizzera, e ti mostra il link a ogni fonte. Il valore si aggiorna quando richiedi una nuova stima. Il Sommelier usa modelli di OpenAI e propone solo bottiglie presenti nella tua cantina." },
        { question: "Posso disdire l’abbonamento?", answer: "Sì. Gestisci o disdici l’abbonamento dal portale di fatturazione nell’app. I pagamenti passano da Stripe: Vinaris non vede né conserva i dati della tua carta." },
        { question: "Vinaris fa per me?", answer: "Sì, se vuoi seguire i vini che possiedi: dove sono, quando aprirli, quanto valgono. Se cerchi soprattutto un’app per votare i vini bevuti fuori casa o per scoprire etichette nuove, senza una cantina da gestire, un’app di degustazione ti servirà meglio." },
        { question: "Devo installare un’app?", answer: "Puoi usare Vinaris direttamente dal browser, sia sul computer sia sul telefono." },
        { question: "Che cos’è un AI Pack?", answer: "È un pacchetto di credito prepagato per usare le funzioni di intelligenza artificiale di Vinaris, come analisi dei vini e suggerimenti di abbinamento. Lo acquisti nell’app e il costo delle operazioni AI viene scalato dal credito disponibile. Puoi usarlo anche con il piano gratuito, senza configurare servizi esterni. L’AI Pack non sostituisce l’abbonamento per le funzioni Premium, come i ricordi fotografici." },
        { question: "Come funzionano scansione e credito AI?", answer: "La scansione di fatture e scontrini è disponibile con un abbonamento o credito AI. L’AI propone i dati: li verifichi e confermi prima di aggiungere i vini." },
        { question: "Posso provarlo prima di registrarmi?", answer: "Sì. La demo ti permette di esplorare una cantina già popolata senza creare un account. Quando vuoi organizzare i tuoi vini, crea il tuo account personale." },
      ],
    },
    news: {
      eyebrow: "Novità in Vinaris",
      title: "Meno gestione. Più piacere di collezionare.",
      body: "Sei novità per vivere la tua cantina, a modo tuo.",
      order: "Le ultime novità, dalla più recente",
      action: "Registrati gratis",
      note: "Inizia gratis con fino a 15 etichette. Scegli poi le funzioni che fanno per te.",
      entries: [
        {
          id: "spreadsheet-import", date: "2026-11-10", dateLabel: "Novembre 2026", label: "Import da Excel", tab: "Import da Excel", featured: false,
          title: "Il tuo Excel, così com’è.",
          body: "Carica il foglio con cui hai sempre seguito la cantina, anche .xls, .ods o CSV: Vinaris riconosce fogli e colonne, divide produttore, vino e annata, e porta con sé wishlist, degustazioni e bevute. Prima vedi l’anteprima.",
          availability: "Per tutti, anche nel piano gratuito.",
          action: "Crea il tuo account gratis",
          memberAction: "Importa il tuo Excel",
        },
        {
          id: "bottle-photo", date: "2026-10-23", dateLabel: "Ottobre 2026", label: "La grande novità · Inserimento veloce", tab: "Inserimento veloce", featured: true,
          title: "Una foto. Tutta la cantina dentro.",
          body: "Metti le bottiglie sul tavolo e scatta: Vinaris riconosce i vini, conta le bottiglie uguali e li compila dal catalogo. Tu controlli annata e quantità, poi aggiungi tutto in un tocco.",
          availability: "Inserimento veloce per tutti, con credito AI.",
          action: "Crea il tuo account gratis",
          memberAction: "Prova l'inserimento veloce",
        },
        {
          id: "shelf-scan", date: "2026-10-19", dateLabel: "Ottobre 2026", label: "Scaffale AI", tab: "Scaffale AI", featured: false,
          title: "Davanti allo scaffale. Quale compro?",
          body: "Fotografa la parete dell'enoteca: Vinaris legge le etichette, le mette in classifica per il tuo gusto, il budget e la tua cantina, e ti indica sulla foto la prima, la seconda e la terza scelta.",
          availability: "Scaffale AI riservato agli abbonati Vinaris Riserva.",
          action: "Crea il tuo account gratis",
          memberAction: "Apri lo Scaffale AI",
        },
        {
          id: "purchase-scan", date: "2026-10", dateLabel: "Ottobre 2026", label: "Scansione acquisti", tab: "Scansione acquisti", featured: false,
          title: "Dalla fattura alla cantina. In pochi tocchi.",
          body: "Fotografa una fattura o uno scontrino, oppure carica un PDF: Vinaris prepara vini, annate, quantità e prezzi. Tu verifichi e confermi.",
          availability: "Scansione acquisti con abbonamento o credito AI.",
          action: "Crea il tuo account gratis",
          memberAction: "Scansiona un acquisto",
        },
        {
          id: "photo-memories", date: "2026-10", dateLabel: "Ottobre 2026", label: "Ricordi fotografici", tab: "Ricordi fotografici", featured: false,
          title: "Certi vini meritano più di una nota.",
          body: "Aggiungi una foto alla bevuta e ritrova i tuoi brindisi in un album di ricordi. Il vino finisce. La serata resta.",
          availability: "Ricordi fotografici disponibili con abbonamento.",
          action: "Crea il tuo account gratis",
          memberAction: "Apri i ricordi",
        },
        {
          id: "personal-dashboard", date: "2026-10", dateLabel: "Ottobre 2026", label: "Dashboard personalizzabile", tab: "La tua dashboard", featured: false,
          title: "La tua cantina. Le tue priorità.",
          body: "Vini da aprire, valore della collezione o ricordi: scegli i riquadri che ti interessano, spostali e ridimensionali. Ritrova ciò che conta per te, appena entri in Vinaris.",
          availability: "Scegli, disponi e salva la tua dashboard personale.",
          action: "Crea il tuo account gratis",
          memberAction: "Personalizza la dashboard",
        },
      ],
    },
    dashboard: {
      eyebrow: "La dashboard personalizzabile",
      title: "La tua cantina, a modo tuo.",
      body: "C’è chi parte dalle bottiglie da aprire, chi dal valore della collezione, chi dai ricordi di una bella serata. Dai spazio a ciò che conta per te.",
      action: "Provala nella demo",
      note: "Nella demo apri «La mia dashboard» e scegli Personalizza. Le modifiche durano fino al ricaricamento della pagina.",
      steps: [
        { title: "Scegli cosa vedere", body: "Aggiungi i riquadri che ti interessano e rimuovi gli altri." },
        { title: "Trova il tuo ordine", body: "Sposta i riquadri e scegli la loro larghezza, per dare risalto alle tue priorità." },
        { title: "Sentiti a casa", body: "Salva la composizione e impostala come vista iniziale della tua cantina." },
      ],
      preview: "Esempio di composizione", name: "La mia dashboard", welcome: "Una collezione, una passione.",
      ready: "Da bere adesso", memories: "Ultime degustazioni", memory: "Una cena, un vino, una bella storia.",
      caption: "Vini pronti, panoramica e ricordi: uno dei tanti modi di comporre la tua dashboard.",
    },
    header: { login: "Accedi", register: "Registrati gratis", demo: "Prova la demo", menu: "Apri menu", close: "Chiudi menu", language: "Lingua", tagline: "Cantina digitale per collezionisti" },
    hero: {
      eyebrow: "L’app per i vini che possiedi",
      title: "La tua cantina digitale. Ogni bottiglia, al momento giusto.",
      lead: "Vinaris è la web app per organizzare i vini che possiedi, seguire i tuoi acquisti e scegliere cosa aprire. Dal computer o dal telefono.",
      primary: "Crea il tuo account gratis",
      secondary: "Scopri come funziona",
      demo: "Esplora la demo",
      demoNote: "Demo senza registrazione",
      previewCaption: "Dalla demo: i vini da bere oggi",
      previewAlt: "Schermata reale della demo Vinaris: selezione di vini pronti da bere con finestre di beva",
      signal: "Gratis fino a 15 etichette attive. Funzioni Premium e AI secondo il piano scelto.",
      web: "Dal browser, anche sul telefono",
      safety: "Pagamenti con Stripe · disdici dall’app",
    },
    value: [
      { title: "Ritrova ogni bottiglia", body: "Sai cosa hai, dove si trova e quanto hai speso. Filtri e dashboard ti aiutano a tenere tutto in ordine." },
      { title: "Scegli cosa aprire", body: "Le finestre di beva orientano la scelta. Il Sommelier AI suggerisce abbinamenti a partire dai vini che possiedi." },
      { title: "Conserva ogni brindisi", body: "Acquisti, note e degustazioni restano insieme. Con i ricordi fotografici, anche le persone e le occasioni speciali." },
    ],
    origin: {
      eyebrow: "Nato da una cantina reale",
      title: "Nato in cantina, non in un brief.",
      body: "Ho costruito Vinaris perché fogli di calcolo e app generiche non bastavano più a seguire acquisti, attese, finestre di beva e memoria della mia collezione. Oggi lo uso ogni giorno e continuo a progettarlo per cantine da 20 a oltre 1.000 bottiglie.",
      signature: "Il collezionista dietro Vinaris, partendo dalla propria cantina.",
      demoLabel: "Interfaccia reale",
      desktopCaption: "Cantina demo · vista desktop",
      mobileCaption: "La stessa cantina, su mobile",
      desktopAlt: "Dashboard desktop reale della cantina demo Vinaris",
      mobileAlt: "Dashboard mobile reale della cantina demo Vinaris",
    },
    journey: {
      eyebrow: "Dalle bottiglie alle decisioni",
      title: "Inserisci una bottiglia. Vinaris costruisce il contesto.",
      body: "Ogni dato serve a una decisione concreta: trovare, aspettare, aprire, acquistare o ricordare.",
      steps: [
        { title: "Aggiungi o riconosci", body: "Parti dall’etichetta, da una ricerca o dall’inserimento manuale." },
        { title: "Organizza i dati", body: "Produttore, annata, formato, stato, proprietà e fotografie restano collegati." },
        { title: "Segui ciò che cambia", body: "Maturità, valore, consegne e qualità dei dati diventano segnali operativi." },
        { title: "Decidi sulla tua cantina", body: "Filtri e suggerimenti usano la collezione reale, non un catalogo astratto." },
      ],
      capture: "Riconoscimento etichetta",
      recognised: "Bottiglia riconosciuta",
      enriched: "Scheda pronta da verificare",
    },
    maturity: {
      eyebrow: "La finestra di beva",
      title: "Non dimenticare una bottiglia in fondo alla cantina.",
      body: "Vinaris trasforma la maturità in una timeline leggibile: sai quando aspettare, quando il vino entra nella fase ideale e quando è il momento di agire.",
      stages: ["Troppo giovane", "Pronta", "Al picco", "Da bere presto"],
      bottle: "Barbaresco Basarin · 2023",
      ideal: "Finestra ideale",
      peak: "Picco 2030–2036",
      risk: "Valore da proteggere",
      note: "Le finestre sono indicazioni gestionali: conservazione e condizioni della singola bottiglia restano determinanti.",
    },
    sommelier: {
      eyebrow: "Sommelier AI",
      title: "Un consiglio costruito sui vini che hai già.",
      body: "Descrivi il piatto o l’occasione. Il Sommelier considera stile, maturità e preferenze per proporti bottiglie presenti nella tua cantina.",
      question: "Cosa apro con un risotto ai funghi?",
      answer: "Nella tua cantina, queste bottiglie sono oggi nella finestra ideale e hanno struttura e freschezza adatte al piatto.",
      cellarLabel: "Dalla tua cantina",
      ready: "Pronta ora",
      alternative: "Alternativa più evoluta",
    },
    insights: {
      eyebrow: "Controllo della collezione",
      title: "La cantina, letta come un insieme.",
      body: "Dalla singola bottiglia alla distribuzione del capitale: una dashboard per vedere priorità, concentrazioni e movimenti senza perdere il dettaglio.",
      bottles: "Bottiglie",
      value: "Valore totale",
      ready: "Da bere ora",
      regions: "Regioni principali",
      deliveries: "Consegne attese",
      growth: "Evoluzione collezione",
      regionNames: ["Toscana", "Bordeaux", "Piemonte"],
    },
    restaurant: {
      eyebrow: "Per il servizio del vino",
      title: "Vinaris anche per il ristorante.",
      body: "Gestisci carta vini, giacenze, mescite, vendite, ricavi e margini in un unico spazio operativo.",
      availability: "La modalità ristorante è disponibile solo su richiesta.",
      initialFee: "Configurazione, condizioni e disponibilità vengono definite direttamente con Vinaris.",
      contact: "Contatta Vinaris per informazioni",
      dashboardAlt: "Anteprima della dashboard operativa Vinaris per ristoranti",
    },
    features: {
      eyebrow: "Il resto, nello stesso sistema",
      title: "Dall’acquisto alla memoria della bottiglia.",
      items: [
        { title: "Wishlist", body: "Prezzi obiettivo, priorità e strategia prima dell’acquisto.", stat: "Acquista con metodo" },
        { title: "Consegne e futures", body: "Ordini, en primeur, ritiri e capitale impegnato su una timeline.", stat: "4 in arrivo" },
        { title: "Storico degustativo", body: "Note, occasioni, voti e abbinamenti restano nella memoria della cantina.", stat: "Ricorda ciò che hai bevuto" },
        { title: "Valore", body: "Prezzo pagato, stima corrente e storico per vino e collezione.", stat: "CHF 9’312" },
        { title: "Filtri avanzati", body: "Trova subito per regione, stato, maturità, valore, formato o proprietario.", stat: "Una cantina leggibile" },
        { title: "Statistiche", body: "Distribuzione, qualità dei dati e rischio oltre finestra in una vista operativa.", stat: "Decisioni, non grafici vuoti" },
      ],
    },
    closing: {
      eyebrow: "La tua storia di cantina",
      title: "La tua prossima bottiglia ha già un posto.",
      body: "Crea il tuo account, conferma l’email e aggiungi il tuo primo vino.",
      primary: "Crea il tuo account gratis",
      demo: "Esplora la demo",
      tiers: [
        { label: "Piano gratuito", name: "Degustazione", price: "Gratis", period: "", altPrice: "Nessuna carta richiesta", badge: "", body: "Gestisci fino a 15 etichette attive. Le funzioni Premium richiedono un abbonamento.", note: "Le funzioni AI si usano con un AI Pack." },
        { label: "Per collezionisti", name: "Riserva", price: "CHF 6", period: "/ mese", altPrice: "oppure CHF 60 / anno: risparmi il 17%", badge: "Consigliato", body: "Gestisci oltre 15 etichette attive e accedi alle funzioni Premium, inclusi i ricordi fotografici.", note: "Consulta le opzioni AI disponibili per il tuo account." },
      ],
      aiNote: "AI Pack è disponibile quando vuoi, anche con Degustazione.",
      compare: {
        title: "Tutte le differenze tra Degustazione e Riserva",
        columns: ["Funzione", "Degustazione", "Riserva"],
        included: "Incluso",
        excluded: "Non incluso",
        rows: [
          ["Prezzo", "Gratis", "CHF 6 / mese o CHF 60 / anno"],
          ["Etichette attive", "Fino a 15", "Senza limiti"],
          ["Cantine", "Una", "Più cantine, anche condivise"],
          ["Inventario, posizioni e finestre di beva", true, true],
          ["Valore, wishlist, consegne e degustazioni", true, true],
          ["Rack visivo del frigo, slot per slot", false, true],
          ["Ricordi fotografici", false, true],
          ["Assistente AI di cantina", false, true],
          ["Scaffale AI in enoteca", false, true],
          ["Ricerca vini con AI", "Con un AI Pack", "Inclusa"],
          ["Import di fatture e scontrini", "Con un AI Pack", "Incluso"],
          ["Chiave OpenAI personale", false, true],
          ["AI Pack", "Disponibile", "Disponibile, a tariffa ridotta"],
        ],
      },
    },
    footer: { statement: "La cantina digitale per collezionisti di vino.", guides: "Guide", blog: "Blog", pricing: "Prezzi", features: "Funzioni", about: "Chi siamo", contact: "Contatti", privacy: "Privacy", cookies: "Cookie", terms: "Condizioni d’uso", login: "Accesso" },
    meta: { title: "Vinaris | Cantina digitale e sommelier AI per collezionisti", description: "Gestisci bottiglie, finestre di beva, valore, consegne, wishlist e memoria degustativa in una cantina privata e intelligente." },
  },
  en: {
    nav: { product: "How it works", dashboard: "Your dashboard", maturity: "Drinking window", sommelier: "Sommelier", insights: "Insights", pricing: "Pricing", guides: "Guides", blog: "Blog", news: "What’s new" },
    conversion: {
      benefits: "More joy in choosing. Less to keep track of.",
      stepsTitle: "Your cellar takes shape in three steps.",
      steps: [
        { title: "Create your account", body: "Sign up for free and confirm your email address." },
        { title: "Add your first wine", body: "Search for a wine or enter it yourself. For larger purchases, explore invoice and receipt scanning." },
        { title: "Make room for your collection", body: "Find your bottles, follow your purchases and keep your tasting memories." },
      ],
      planTitle: "Start free. Grow with your cellar.",
      planBody: "Start with your first labels and choose extra features when you need them.",
      pricingLink: "Compare plans",
      currencyNote: "Prices in Swiss francs (CHF).",
      safety: "Payments handled by Stripe: Vinaris never sees your card details. Manage or cancel your subscription from the billing portal in the app.",
      dataNote: "Your cellar is visible only to you and the people you invite. You can export your data or delete your account from the app at any time.",
      faqTitle: "Before you start",
      trustTitle: "Created by a wine collector.",
      trustBody: "Vinaris grew out of my own cellar and the wish to follow every bottle, from purchase to toast. I use it every day and keep improving it.",
      trustContact: "Write to me",
      faq: [
        { question: "What is Vinaris?", answer: "A web app for your private wine cellar: organise the wines you own, keep track of purchases and tastings, and find bottles to open." },
        { question: "What does the free account include?", answer: "The Tasting plan lets you manage up to 15 active labels. Premium features require a subscription; AI credit is also available on the free plan." },
        { question: "Why 15 labels and not unlimited bottles?", answer: "The limit counts labels, not bottles: six bottles of the same Barolo 2016 are one label, and wines you have finished no longer count. For many cellars that are just starting, 15 labels are enough; when the collection grows, Reserve costs CHF 6 a month or CHF 60 a year and has no label limit." },
        { question: "Where do the value estimates come from?", answer: "When you ask for an estimate, Vinaris searches the web for the bottle’s current prices at wine shops in the market you choose, for example Switzerland, and shows a link to each source. The value updates when you request a new estimate. The Sommelier runs on OpenAI models and only suggests bottles that are in your cellar." },
        { question: "Can I cancel my subscription?", answer: "Yes. Manage or cancel your subscription from the billing portal in the app. Payments go through Stripe: Vinaris never sees or stores your card details." },
        { question: "Is Vinaris for me?", answer: "Yes, if you want to keep track of the wines you own: where they are, when to open them, what they are worth. If you mostly want to rate wines you drink out or discover new labels, with no cellar to manage, a tasting app will suit you better." },
        { question: "Do I need to install an app?", answer: "You can use Vinaris directly in your browser, on your computer or phone." },
        { question: "What is an AI Pack?", answer: "It is a prepaid credit pack for Vinaris AI features, such as wine analysis and pairing suggestions. You buy it in the app, and the cost of AI operations is deducted from your available credit. You can use it on the free plan too, without setting up external services. An AI Pack does not replace the subscription required for Premium features such as photo memories." },
        { question: "How do scanning and AI credit work?", answer: "Invoice and receipt scanning is available with a subscription or AI credit. AI suggests the details: you review and confirm them before adding your wines." },
        { question: "Can I try it before signing up?", answer: "Yes. The demo lets you explore a populated cellar without an account. Create your own account when you are ready to organise your wines." },
      ],
    },
    news: {
      eyebrow: "What’s new in Vinaris",
      title: "Less admin. More joy in collecting.",
      body: "Six new ways to enjoy your cellar, your way.",
      order: "Latest additions first",
      action: "Sign up for free",
      note: "Start free with up to 15 labels. Then choose the features that suit you.",
      entries: [
        {
          id: "spreadsheet-import", date: "2026-11-10", dateLabel: "November 2026", label: "Spreadsheet import", tab: "Spreadsheet import", featured: false,
          title: "Your spreadsheet, just as it is.",
          body: "Upload the sheet you have always kept your cellar in, including .xls, .ods or CSV: Vinaris recognises sheets and columns, splits producer, wine and vintage, and brings along your wishlist, tastings and bottles drunk. You see a preview first.",
          availability: "For everyone, including the free plan.",
          action: "Create your free account",
          memberAction: "Import your spreadsheet",
        },
        {
          id: "bottle-photo", date: "2026-10-23", dateLabel: "October 2026", label: "Our big new arrival · Quick add", tab: "Quick add", featured: true,
          title: "One photo. Your whole cellar in.",
          body: "Put the bottles on the table and take a picture: Vinaris recognises the wines, counts identical bottles and fills them in from the catalog. You check vintage and quantity, then add everything in one tap.",
          availability: "Quick add for everyone, with AI credit.",
          action: "Create your free account",
          memberAction: "Try quick add",
        },
        {
          id: "shelf-scan", date: "2026-10-19", dateLabel: "October 2026", label: "Shelf scanner", tab: "Shelf scanner", featured: false,
          title: "In front of the shelf. Which one to buy?",
          body: "Photograph the wall of the wine shop: Vinaris reads the labels, ranks them for your taste, budget and cellar, and marks your first, second and third choice on the photo.",
          availability: "Shelf scanner reserved for Vinaris Riserva subscribers.",
          action: "Create your free account",
          memberAction: "Open the shelf scanner",
        },
        {
          id: "purchase-scan", date: "2026-10", dateLabel: "October 2026", label: "Purchase scanning", tab: "Purchase scanning", featured: false,
          title: "From invoice to cellar. In a few taps.",
          body: "Photograph an invoice or receipt, or upload a PDF: Vinaris prepares wines, vintages, quantities and prices. You review and confirm.",
          availability: "Purchase scanning with a subscription or AI credit.",
          action: "Create your free account",
          memberAction: "Scan a purchase",
        },
        {
          id: "photo-memories", date: "2026-10", dateLabel: "October 2026", label: "Photo memories", tab: "Photo memories", featured: false,
          title: "Some wines deserve more than a tasting note.",
          body: "Add a photo to your tasting and revisit your toasts in a memory album. The wine is finished. The evening stays.",
          availability: "Photo memories available with a subscription.",
          action: "Create your free account",
          memberAction: "Open your memories",
        },
        {
          id: "personal-dashboard", date: "2026-10", dateLabel: "October 2026", label: "Customisable dashboard", tab: "Your dashboard", featured: false,
          title: "Your cellar. Your priorities.",
          body: "Wines to open, collection value or memories: choose the widgets you care about, move and resize them. Find what matters to you as soon as you open Vinaris.",
          availability: "Choose, arrange and save your personal dashboard.",
          action: "Create your free account",
          memberAction: "Customise your dashboard",
        },
      ],
    },
    dashboard: {
      eyebrow: "The customisable dashboard",
      title: "Your cellar. Your way.",
      body: "Some start with bottles to open, others with the value of their collection or memories of a wonderful evening. Make room for what matters to you.",
      action: "Try it in the demo",
      note: "In the demo, open “My dashboard” and choose Customize. Changes last until you reload the page.",
      steps: [
        { title: "Choose what you see", body: "Add the widgets you care about and remove the others." },
        { title: "Find your own order", body: "Move widgets and choose their width to give your priorities more room." },
        { title: "Make yourself at home", body: "Save your layout and make it the starting view for your cellar." },
      ],
      preview: "Illustrative layout", name: "My dashboard", welcome: "A collection, a passion.",
      ready: "Drink now", memories: "Latest tastings", memory: "A dinner, a wine, a story to remember.",
      caption: "Ready wines, an overview and memories: one of many ways to arrange your dashboard.",
    },
    header: { login: "Log in", register: "Sign up free", demo: "Try the demo", menu: "Open menu", close: "Close menu", language: "Language", tagline: "Digital cellar for collectors" },
    hero: {
      eyebrow: "The app for the wines you own",
      title: "Your digital wine cellar. Every bottle, at the right time.",
      lead: "Vinaris is the web app to organise the wines you own, follow your purchases and choose what to open. On your computer or phone.",
      primary: "Create your free account",
      secondary: "See how it works",
      demo: "Explore the demo",
      demoNote: "Demo without registration",
      previewCaption: "From the demo: wines to drink today",
      previewAlt: "Real Vinaris demo screenshot: wines ready to drink with their drinking windows",
      signal: "Free for up to 15 active labels. Premium and AI features depend on your plan.",
      web: "In your browser, on your phone too",
      safety: "Payments by Stripe · cancel from the app",
    },
    value: [
      { title: "Find every bottle", body: "Know what you own, where it is and what you paid. Filters and dashboards help you keep it all organised." },
      { title: "Choose what to open", body: "Drinking windows guide your choice. The AI Sommelier suggests pairings using wines you already own." },
      { title: "Keep every toast", body: "Purchases, notes and tastings stay together. Photo memories also preserve the people and special occasions." },
    ],
    origin: {
      eyebrow: "Built from a real cellar",
      title: "Born in a cellar, not in a brief.",
      body: "I built Vinaris because spreadsheets and generic apps were no longer enough to follow purchases, waiting periods, drinking windows, and the memory of my collection. I now use it every day and keep designing it for cellars ranging from 20 to more than 1,000 bottles.",
      signature: "The collector behind Vinaris, starting from a real working cellar.",
      demoLabel: "Real interface",
      desktopCaption: "Demo cellar · desktop view",
      mobileCaption: "The same cellar, on mobile",
      desktopAlt: "Real desktop dashboard of the Vinaris demo cellar",
      mobileAlt: "Real mobile dashboard of the Vinaris demo cellar",
    },
    journey: {
      eyebrow: "From bottles to intelligence",
      title: "Add a bottle. Vinaris builds the context.",
      body: "Every field supports a concrete decision: find, hold, open, buy, or remember.",
      steps: [
        { title: "Add or recognise", body: "Start from a label, a search, or a manual cellar record." },
        { title: "Organise the data", body: "Producer, vintage, format, status, ownership, and photographs stay connected." },
        { title: "Follow what changes", body: "Maturity, value, deliveries, and data quality become operational signals." },
        { title: "Decide from your cellar", body: "Filters and recommendations use your real collection, not an abstract catalogue." },
      ],
      capture: "Label recognition",
      recognised: "Bottle recognised",
      enriched: "Record ready to review",
    },
    maturity: {
      eyebrow: "The drinking window",
      title: "Never forget a bottle at the back of your cellar.",
      body: "Vinaris turns maturity into a readable timeline: know when to wait, when a wine enters its ideal phase, and when it is time to act.",
      stages: ["Too young", "Ready", "At peak", "Drink soon"],
      bottle: "Barbaresco Basarin · 2023",
      ideal: "Ideal window",
      peak: "Peak 2030–2036",
      risk: "Value to protect",
      note: "Windows are management guidance: storage and the condition of each bottle remain decisive.",
    },
    sommelier: {
      eyebrow: "AI Sommelier",
      title: "Advice built around bottles you already own.",
      body: "Describe the dish or occasion. The Sommelier considers style, maturity, and preferences to recommend bottles from your cellar.",
      question: "What should I open with mushroom risotto?",
      answer: "Based on your cellar, these bottles are currently in their ideal window and have the structure and freshness for the dish.",
      cellarLabel: "From your cellar",
      ready: "Ready now",
      alternative: "More evolved alternative",
    },
    insights: {
      eyebrow: "Collection control",
      title: "Your cellar, understood as a whole.",
      body: "From one bottle to capital allocation: a dashboard for priorities, concentrations, and movement without losing the detail.",
      bottles: "Bottles",
      value: "Total value",
      ready: "Drink now",
      regions: "Leading regions",
      deliveries: "Expected deliveries",
      growth: "Collection evolution",
      regionNames: ["Tuscany", "Bordeaux", "Piedmont"],
    },
    restaurant: {
      eyebrow: "For wine service",
      title: "Vinaris for restaurants, too.",
      body: "Manage your wine list, stock, by-the-glass service, sales, revenue, and margins in one operational space.",
      availability: "Restaurant mode is available by request only.",
      initialFee: "Configuration, terms and availability are defined directly with Vinaris.",
      contact: "Contact Vinaris for information",
      dashboardAlt: "Preview of the Vinaris restaurant operations dashboard",
    },
    features: {
      eyebrow: "Everything else, connected",
      title: "From purchase intent to bottle memory.",
      items: [
        { title: "Wishlist", body: "Target prices, priorities, and strategy before you buy.", stat: "Buy with intent" },
        { title: "Deliveries and futures", body: "Orders, en primeur, collections, and committed capital on one timeline.", stat: "4 incoming" },
        { title: "Tasting history", body: "Notes, occasions, ratings, and pairings remain in cellar memory.", stat: "Remember what you drank" },
        { title: "Valuation", body: "Purchase price, current estimate, and history for each wine and the full collection.", stat: "CHF 9’312" },
        { title: "Advanced filters", body: "Find by region, status, maturity, value, format, or owner without friction.", stat: "A readable cellar" },
        { title: "Cellar statistics", body: "Distribution, data quality, and past-window risk in an operational view.", stat: "Decisions, not empty charts" },
      ],
    },
    closing: {
      eyebrow: "Your cellar story",
      title: "Your next bottle already has a home.",
      body: "Create your account, confirm your email and add your first wine.",
      primary: "Create your free account",
      demo: "Explore the demo",
      tiers: [
        { label: "Free plan", name: "Tasting", price: "Free", period: "", altPrice: "No card needed", badge: "", body: "Manage up to 15 active labels. Premium features require a subscription.", note: "AI features use an AI Pack." },
        { label: "For collectors", name: "Reserve", price: "CHF 6", period: "/ month", altPrice: "or CHF 60 / year: save 17%", badge: "Recommended", body: "Manage more than 15 active labels and access Premium features, including photo memories.", note: "See the AI options available for your account." },
      ],
      aiNote: "An AI Pack is available whenever you need it, including with Tasting.",
      compare: {
        title: "Every difference between Tasting and Reserve",
        columns: ["Feature", "Tasting", "Reserve"],
        included: "Included",
        excluded: "Not included",
        rows: [
          ["Price", "Free", "CHF 6 / month or CHF 60 / year"],
          ["Active labels", "Up to 15", "Unlimited"],
          ["Cellars", "One", "Several, shared ones too"],
          ["Inventory, locations and drinking windows", true, true],
          ["Value, wishlist, deliveries and tastings", true, true],
          ["Visual fridge rack, slot by slot", false, true],
          ["Photo memories", false, true],
          ["AI cellar assistant", false, true],
          ["AI shelf scanner in the wine shop", false, true],
          ["AI wine search", "With an AI Pack", "Included"],
          ["Invoice and receipt import", "With an AI Pack", "Included"],
          ["Personal OpenAI key", false, true],
          ["AI Pack", "Available", "Available, at a reduced rate"],
        ],
      },
    },
    footer: { statement: "The digital wine cellar for collectors.", guides: "Guides", blog: "Blog", pricing: "Pricing", features: "Features", about: "About", contact: "Contact", privacy: "Privacy", cookies: "Cookies", terms: "Terms", login: "Log in" },
    meta: { title: "Vinaris | Digital wine cellar management and AI sommelier", description: "Vinaris is the private digital wine cellar for collectors: track bottles, drinking windows, value and an AI sommelier in your browser." },
  },
};
