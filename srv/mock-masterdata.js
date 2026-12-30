'use strict';
/**
 * Mock master data for the exception checks at purchase order creation
 * (see mock-po.js). In production: read the plant/material master, listing,
 * contract prices and supplier master from the S/4 system.
 * All sample data.
 *
 * Plants = stores (1000 Zürich HB, 1100 Zürich Oerlikon, 1200 Genève,
 * 2000 Winterthur closed, 3000 Bern Welle, 4000 Luzern, 5000 Basel,
 * 6000 St. Gallen, 7000 Lausanne, 8000 Lugano, 9000 Aarau – plants
 * 1100–9000 were added with the seed extension in LOCAL_RUN section 15
 * so that the Visual Filter shows more columns). 21 materials in five categories
 * (store supplies, IT/POS, services, food, seasonal) with
 * listing per plant and contract price. Suppliers with their own attributes
 * (blocked, EUR, minimum order value, delivery days, industry).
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
  minOrderValue: 150.0, // global minimum order value (CHF), can be overridden per supplier
};

const APPROVAL_LIMIT = 10000.0; // Approval limit: no creation above this (CHF)

/**
 * Sample mapping payment term (free text of the quote) -> code
 * PMNTTRMS, as BAPI_PO_CREATE1 expects it in POHEADER. The codes are
 * demo values in SAP style (ZBxx = custom payment terms); in
 * production the code comes from the condition/supplier master.
 * Order matters: first match wins (cash-discount variant before the
 * pure net variant), otherwise fallback 'ZB30'.
 */
const PAYMENT_TERMS_CODES = [
  { pattern: /skonto/i, code: 'ZB32' }, // e.g. "30 days net, 2 % cash discount within 10 days"
  { pattern: /30\s*tage\s*netto/i, code: 'ZB30' }, // "30 days net"
];

function paymentTermsCode(paymentTermsText) {
  const text = paymentTermsText || '';
  for (const entry of PAYMENT_TERMS_CODES) {
    if (entry.pattern.test(text)) return entry.code;
  }
  return 'ZB30'; // Fallback: 30 days net
}

/**
 * Sample mapping VAT rate (%) -> tax code TAX_CODE of the
 * BAPI item (input tax CH). Demo values in SAP style: 'A' +
 * rate x 10, two digits (8.1 % -> 'A81', 2.6 % -> 'A26'). In
 * production the code is stored in the material/purchasing info record.
 */
const TAX_CODES = { '8.1': 'A81', '2.6': 'A26', '0.0': 'A00' };

function taxCodeFor(vatRate) {
  if (vatRate === null || vatRate === undefined || vatRate === '') return '';
  const key = Number(vatRate).toFixed(1);
  if (TAX_CODES[key]) return TAX_CODES[key];
  return 'A' + String(Math.round(Number(vatRate) * 10)).padStart(2, '0');
}

/**
 * Supplier master (mock). Attributes control individual checks in
 * mock-po.js: blocked -> E 212, minOrderValue -> E 215,
 * deliveryDays (UTC weekdays, 1=Mon … 5=Fri) -> W 224.
 * Unknown suppliers fall back to the heuristics in supplierInfo()
 * (name search "gesperrt" / "Bäckerei"), so that the examples
 * react the same way even without an exact master record.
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

/** Supplier number (vendor no.) for the supplier name, otherwise null. */
function supplierIdFor(name) {
  const info = name && SUPPLIERS[name];
  return info && info.id ? info.id : null;
}

const MATERIALS = {
  // --- Store supplies ---------------------------------------------------------
  '100001': { text: 'Einkaufswagen 145 L (Beispiel)', category: 'Filialbedarf', contractPrice: 189.0, listedIn: ['1000', '1100', '1200', '2000', '3000', '4000', '5000', '6000', '7000', '8000', '9000'], packSize: null },
  '100002': { text: 'Regalelement Metall 90 cm (Beispiel)', category: 'Filialbedarf', contractPrice: 145.0, listedIn: ['1000', '3000'], packSize: null },
  '100004': { text: 'Preisschilder-Set (Beispiel)', category: 'Filialbedarf', contractPrice: 6.4, listedIn: ['1000', '1100', '2000', '3000', '4000', '5000'], packSize: null },
  // Only orderable in packaging units of 100
  '100005': { text: 'Tragetaschen Papier gross (Beispiel)', category: 'Filialbedarf', contractPrice: 0.85, listedIn: ['1000', '3000'], packSize: 100 },
  '100006': { text: 'Anlieferung Filiale (Beispiel)', category: 'Filialbedarf', contractPrice: 85.0, listedIn: ['1000', '1200', '3000', '4000'], packSize: null },
  '100011': { text: 'Einkaufskorb Kunststoff (Beispiel)', category: 'Filialbedarf', contractPrice: 12.5, listedIn: ['1000', '2000', '3000', '4000', '5000'], packSize: null },
  '100012': { text: 'Warenschild-Halter A4 (Beispiel)', category: 'Filialbedarf', contractPrice: 1.9, listedIn: ['1000', '1100', '3000', '4000', '9000'], packSize: null },
  // Exists in the material master, but is not listed at all (demo "not listed")
  '100008': { text: 'Gartenmöbel-Set (Beispiel)', category: 'Filialbedarf', contractPrice: 349.0, listedIn: [], packSize: null },
  // --- IT / POS -------------------------------------------------------------
  // Contract price 920.00 vs. quote 1'150.00 -> +25 % price deviation (warning)
  '100003': { text: 'Kassensystem POS Terminal (Beispiel)', category: 'IT/POS', contractPrice: 920.0, listedIn: ['1000', '3000'], packSize: null },
  // --- Equipment / New store opening ----------------------------------------------
  '100009': { text: 'Kühlregal Theke (Beispiel)', category: 'Geräte', contractPrice: 4850.0, listedIn: ['1000'], packSize: null },
  '100010': { text: 'Warensicherungssystem EAS (Beispiel)', category: 'Geräte', contractPrice: 4500.0, listedIn: ['1000'], packSize: null },
  '100018': { text: 'Tiefkühltruhe 400 L (Beispiel)', category: 'Geräte', contractPrice: 2350.0, listedIn: ['1000', '3000'], packSize: null },
  // --- Seasonal ---------------------------------------------------------------
  // Seasonally listed: only 01.11.–31.12. for plant 1000 (check against delivery date)
  '100007': { text: 'Weihnachtsbaum Echt (Beispiel)', category: 'Saison', contractPrice: 49.0, listedIn: [], seasonal: { plants: ['1000'] }, packSize: null },
  // --- Services -------------------------------------------------------
  '100013': { text: 'Reinigung Monatsservice Filiale (Beispiel)', category: 'Dienstleistungen', contractPrice: 480.0, listedIn: ['1000', '1200', '3000', '4000', '6000'], packSize: null },
  '100016': { text: 'Notbeleuchtung Wartung (Beispiel)', category: 'Dienstleistungen', contractPrice: 220.0, listedIn: ['1000', '4000', '7000'], packSize: null },
  // --- Print ------------------------------------------------------------------
  // Only orderable in packaging units of 500 (printed sheets)
  '100014': { text: 'Prospektdruck A5 Aktion (Beispiel)', category: 'Druck', contractPrice: 0.12, listedIn: ['1000', '3000', '9000'], packSize: 500 },
  // --- Electrical / Trades -----------------------------------------------------
  '100015': { text: 'LED-Panel Deckenleuchte (Beispiel)', category: 'Elektro', contractPrice: 65.0, listedIn: ['1000', '4000', '7000'], packSize: null },
  // --- Food (VAT 2.6 %) ----------------------------------------------
  '100017': { text: 'Kaffeebohnen Gastro 1 kg (Beispiel)', category: 'Lebensmittel', contractPrice: 18.9, listedIn: ['1000', '3000'], packSize: null, food: true },
  '200001': { text: 'Gipfeli (Beispiel)', category: 'Lebensmittel', contractPrice: 1.1, listedIn: ['1000', '4000', '8000'], packSize: null, food: true },
  '200002': { text: 'Zopf 500 g (Beispiel)', category: 'Lebensmittel', contractPrice: 4.6, listedIn: ['1000', '4000', '8000'], packSize: null, food: true },
  '200003': { text: 'Sandwich-Platten gemischt (Beispiel)', category: 'Lebensmittel', contractPrice: 18.5, listedIn: ['1000'], packSize: null, food: true },
};

module.exports = { PLANTS, SUPPLIER_TERMS, APPROVAL_LIMIT, MATERIALS, SUPPLIERS, supplierInfo, supplierIdFor, PAYMENT_TERMS_CODES, paymentTermsCode, TAX_CODES, taxCodeFor };
