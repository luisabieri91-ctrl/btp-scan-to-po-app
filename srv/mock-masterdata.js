'use strict';
/**
 * Mock-Stammdaten fuer die Ausnahme-Pruefungen bei der Bestellanlage
 * (siehe mock-po.js). In Produktion: Werk-/Materialstamm, Listung,
 * Kontraktpreise und Lieferantenstamm aus dem S/4-System lesen.
 * Alles Beispieldaten.
 *
 * Werke = Filialen (1000 Zürich HB, 1100 Zürich Oerlikon, 1200 Genève,
 * 2000 Winterthur geschlossen, 3000 Bern Welle, 4000 Luzern, 5000 Basel,
 * 6000 St. Gallen, 7000 Lausanne, 8000 Lugano, 9000 Aarau – die Werke
 * 1100–9000 kamen mit der Seed-Erweiterung in LOCAL_RUN Abschnitt 15
 * dazu, damit der Visual Filter mehr Saeulen zeigt). 21 Materialien in fuenf Kategorien
 * (Filialbedarf, IT/POS, Dienstleistungen, Lebensmittel, Saison) mit
 * Listung pro Werk und Vertragspreis. Lieferanten mit eigenen Merkmalen
 * (gesperrt, EUR, Mindestbestellwert, Liefertage, Branche).
 */
const PLANTS = {
  '1000': { name: 'Filiale Zürich HB (Beispiel)', open: true, budgetRemaining: 8000.0 },
  '1100': { name: 'Filiale Zürich Oerlikon (Beispiel)', open: true, budgetRemaining: 6000.0 },
  '1200': { name: 'Filiale Genève (Beispiel)', open: true, budgetRemaining: 6000.0 },
  '2000': { name: 'Filiale Winterthur (Beispiel)', open: false, budgetRemaining: 8000.0 },
  '3000': { name: 'Filiale Bern Welle (Beispiel)', open: true, budgetRemaining: 5000.0 },
  '4000': { name: 'Filiale Luzern (Beispiel)', open: true, budgetRemaining: 3000.0 },
  '5000': { name: 'Filiale Basel (Beispiel)', open: true, budgetRemaining: 6000.0 },
  '6000': { name: 'Filiale St. Gallen (Beispiel)', open: true, budgetRemaining: 5000.0 },
  '7000': { name: 'Filiale Lausanne (Beispiel)', open: true, budgetRemaining: 5000.0 },
  '8000': { name: 'Filiale Lugano (Beispiel)', open: true, budgetRemaining: 4000.0 },
  '9000': { name: 'Filiale Aarau (Beispiel)', open: true, budgetRemaining: 4000.0 },
};

const SUPPLIER_TERMS = {
  minOrderValue: 150.0, // globaler Mindestbestellwert (CHF), lieferantenspezifisch ueberschreibbar
};

const APPROVAL_LIMIT = 10000.0; // Freigabe-Limit: darueber keine Anlage (CHF)

/**
 * Beispiel-Mapping Zahlungsbedingung (Freitext des Angebots) -> Code
 * PMNTTRMS, wie ihn BAPI_PO_CREATE1 im POHEADER erwartet. Die Codes sind
 * Demo-Werte im SAP-Stil (ZBxx = eigene Zahlungsbedingungen); in
 * Produktion kommt der Code aus der Kondition/dem Lieferantenstamm.
 * Reihenfolge zaehlt: erster Treffer gewinnt (Skonto-Variante vor der
 * reinen Netto-Variante), sonst Fallback 'ZB30'.
 */
const PAYMENT_TERMS_CODES = [
  { pattern: /skonto/i, code: 'ZB32' }, // z. B. "30 Tage netto, 2 % Skonto innert 10 Tagen"
  { pattern: /30\s*tage\s*netto/i, code: 'ZB30' }, // "30 Tage netto"
];

function paymentTermsCode(paymentTermsText) {
  const text = paymentTermsText || '';
  for (const entry of PAYMENT_TERMS_CODES) {
    if (entry.pattern.test(text)) return entry.code;
  }
  return 'ZB30'; // Fallback: 30 Tage netto
}

/**
 * Beispiel-Mapping MwSt-Satz (%) -> Steuerkennzeichen TAX_CODE der
 * BAPI-Position (Eingangssteuer CH). Demo-Werte im SAP-Stil: 'A' +
 * Satz x 10, zweistellig (8.1 % -> 'A81', 2.6 % -> 'A26'). In
 * Produktion steht das Kennzeichen im Material-/Infosatz.
 */
const TAX_CODES = { '8.1': 'A81', '2.6': 'A26', '0.0': 'A00' };

function taxCodeFor(vatRate) {
  if (vatRate === null || vatRate === undefined || vatRate === '') return '';
  const key = Number(vatRate).toFixed(1);
  if (TAX_CODES[key]) return TAX_CODES[key];
  return 'A' + String(Math.round(Number(vatRate) * 10)).padStart(2, '0');
}

/**
 * Lieferantenstamm (Mock). Merkmale steuern einzelne Pruefungen in
 * mock-po.js: blocked -> E 212, minOrderValue -> E 215,
 * deliveryDays (UTC-Wochentage, 1=Mo … 5=Fr) -> W 224.
 * Unbekannte Lieferanten fallen auf die Heuristiken in supplierInfo()
 * zurueck (Namens-Suche "gesperrt" / "Bäckerei"), damit die Beispiele
 * auch ohne exakten Stammsatz gleich reagieren.
 */
const SUPPLIERS = {
  'Retail Bedarf AG (Beispiel)': { id: '100001', category: 'Filialbedarf', currency: 'CHF' },
  'Bäckerei Muster AG (Beispiel)': { id: '100002', category: 'Lebensmittel / Direktlieferant', deliveryDays: [1, 3, 5] },
  'Reinigung Sauber AG (Beispiel)': { id: '100003', category: 'Dienstleistung (Reinigung)' },
  'Druckerei PrintPlus AG (Beispiel)': { id: '100004', category: 'Dienstleistung (Druck)' },
  'Elektro Steiner AG (Beispiel)': { id: '100005', category: 'Handwerk (Elektro / Reparatur)' },
  'Euro Office Supplies GmbH (Beispiel)': { id: '100006', category: 'Bürobedarf (EU)', currency: 'EUR' },
  'Kleinbedarf Mini AG (Beispiel)': { id: '100007', category: 'Filialbedarf', minOrderValue: 500.0 },
  'Alte Handels GmbH (gesperrt) (Beispiel)': { id: '100008', category: '—', blocked: true },
};

function supplierInfo(name) {
  if (name && SUPPLIERS[name]) return SUPPLIERS[name];
  const info = {};
  if (/gesperrt/i.test(name || '')) info.blocked = true;
  if (/Bäckerei/i.test(name || '')) info.deliveryDays = [1, 3, 5];
  return info;
}

/** Lieferantennummer (Kreditor-Nr.) zum Lieferantennamen, sonst null. */
function supplierIdFor(name) {
  const info = name && SUPPLIERS[name];
  return info && info.id ? info.id : null;
}

const MATERIALS = {
  // --- Filialbedarf ---------------------------------------------------------
  '100001': { text: 'Einkaufswagen 145 L (Beispiel)', category: 'Filialbedarf', contractPrice: 189.0, listedIn: ['1000', '1100', '1200', '2000', '3000', '4000', '5000', '6000', '7000', '8000', '9000'], packSize: null },
  '100002': { text: 'Regalelement Metall 90 cm (Beispiel)', category: 'Filialbedarf', contractPrice: 145.0, listedIn: ['1000', '3000'], packSize: null },
  '100004': { text: 'Preisschilder-Set (Beispiel)', category: 'Filialbedarf', contractPrice: 6.4, listedIn: ['1000', '1100', '2000', '3000', '4000', '5000'], packSize: null },
  // Nur in Verpackungseinheiten zu 100 bestellbar
  '100005': { text: 'Tragetaschen Papier gross (Beispiel)', category: 'Filialbedarf', contractPrice: 0.85, listedIn: ['1000', '3000'], packSize: 100 },
  '100006': { text: 'Anlieferung Filiale (Beispiel)', category: 'Filialbedarf', contractPrice: 85.0, listedIn: ['1000', '1200', '3000', '4000'], packSize: null },
  '100011': { text: 'Einkaufskorb Kunststoff (Beispiel)', category: 'Filialbedarf', contractPrice: 12.5, listedIn: ['1000', '2000', '3000', '4000', '5000'], packSize: null },
  '100012': { text: 'Warenschild-Halter A4 (Beispiel)', category: 'Filialbedarf', contractPrice: 1.9, listedIn: ['1000', '1100', '3000', '4000', '9000'], packSize: null },
  // Existiert im Materialstamm, ist aber gar nicht gelistet (Demo "nicht gelistet")
  '100008': { text: 'Gartenmöbel-Set (Beispiel)', category: 'Filialbedarf', contractPrice: 349.0, listedIn: [], packSize: null },
  // --- IT / POS -------------------------------------------------------------
  // Vertragspreis 920.00 vs. Angebot 1'150.00 -> +25 % Preisabweichung (Warnung)
  '100003': { text: 'Kassensystem POS Terminal (Beispiel)', category: 'IT/POS', contractPrice: 920.0, listedIn: ['1000', '3000'], packSize: null },
  // --- Geraete / Neueröffnung ----------------------------------------------
  '100009': { text: 'Kühlregal Theke (Beispiel)', category: 'Geräte', contractPrice: 4850.0, listedIn: ['1000'], packSize: null },
  '100010': { text: 'Warensicherungssystem EAS (Beispiel)', category: 'Geräte', contractPrice: 4500.0, listedIn: ['1000'], packSize: null },
  '100018': { text: 'Tiefkühltruhe 400 L (Beispiel)', category: 'Geräte', contractPrice: 2350.0, listedIn: ['1000', '3000'], packSize: null },
  // --- Saison ---------------------------------------------------------------
  // Saisonal gelistet: nur 01.11.–31.12. fuer Werk 1000 (Pruefung gegen Liefertermin)
  '100007': { text: 'Weihnachtsbaum Echt (Beispiel)', category: 'Saison', contractPrice: 49.0, listedIn: [], seasonal: { plants: ['1000'] }, packSize: null },
  // --- Dienstleistungen -------------------------------------------------------
  '100013': { text: 'Reinigung Monatsservice Filiale (Beispiel)', category: 'Dienstleistungen', contractPrice: 480.0, listedIn: ['1000', '1200', '3000', '4000', '6000'], packSize: null },
  '100016': { text: 'Notbeleuchtung Wartung (Beispiel)', category: 'Dienstleistungen', contractPrice: 220.0, listedIn: ['1000', '4000', '7000'], packSize: null },
  // --- Druck ------------------------------------------------------------------
  // Nur in Verpackungseinheiten zu 500 bestellbar (Druckbogen)
  '100014': { text: 'Prospektdruck A5 Aktion (Beispiel)', category: 'Druck', contractPrice: 0.12, listedIn: ['1000', '3000', '9000'], packSize: 500 },
  // --- Elektro / Handwerk -----------------------------------------------------
  '100015': { text: 'LED-Panel Deckenleuchte (Beispiel)', category: 'Elektro', contractPrice: 65.0, listedIn: ['1000', '4000', '7000'], packSize: null },
  // --- Lebensmittel (MwSt 2.6 %) ----------------------------------------------
  '100017': { text: 'Kaffeebohnen Gastro 1 kg (Beispiel)', category: 'Lebensmittel', contractPrice: 18.9, listedIn: ['1000', '3000'], packSize: null, food: true },
  '200001': { text: 'Gipfeli (Beispiel)', category: 'Lebensmittel', contractPrice: 1.1, listedIn: ['1000', '4000', '8000'], packSize: null, food: true },
  '200002': { text: 'Zopf 500 g (Beispiel)', category: 'Lebensmittel', contractPrice: 4.6, listedIn: ['1000', '4000', '8000'], packSize: null, food: true },
  '200003': { text: 'Sandwich-Platten gemischt (Beispiel)', category: 'Lebensmittel', contractPrice: 18.5, listedIn: ['1000'], packSize: null, food: true },
};

module.exports = { PLANTS, SUPPLIER_TERMS, APPROVAL_LIMIT, MATERIALS, SUPPLIERS, supplierInfo, supplierIdFor, PAYMENT_TERMS_CODES, paymentTermsCode, TAX_CODES, taxCodeFor };
