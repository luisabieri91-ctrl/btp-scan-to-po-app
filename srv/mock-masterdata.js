'use strict';
/**
 * Mock-Stammdaten fuer die Ausnahme-Pruefungen bei der Bestellanlage
 * (siehe mock-po.js). In Produktion: Werk-/Materialstamm, Listung und
 * Kontraktpreise aus dem S/4-System lesen. Alles Beispieldaten.
 *
 * Werke = Filialen. Materialstämme mit Listung pro Werk und Vertragspreis.
 * Der Weihnachtsbaum existiert im Materialstamm, ist aber fuer kein Werk
 * gelistet (Demo fuer die Listungs-Pruefung).
 */
const PLANTS = {
  '1000': { name: 'Filiale Zürich HB (Beispiel)', open: true, budgetRemaining: 8000.0 },
  '2000': { name: 'Filiale Winterthur (Beispiel)', open: false, budgetRemaining: 8000.0 },
};

const SUPPLIER_TERMS = {
  minOrderValue: 150.0, // Mindestbestellwert des Lieferanten (CHF)
};

const APPROVAL_LIMIT = 10000.0; // Freigabe-Limit: darueber keine Anlage (CHF)

const MATERIALS = {
  // Standard-Filialbedarf, gelistet in Werk 1000 (Einkaufswagen auch in 2000)
  '100001': { text: 'Einkaufswagen 145 L (Beispiel)', contractPrice: 189.0, listedIn: ['1000', '2000'], packSize: null },
  '100002': { text: 'Regalelement Metall 90 cm (Beispiel)', contractPrice: 145.0, listedIn: ['1000'], packSize: null },
  // Vertragspreis 920.00 vs. Angebot 1'150.00 -> +25 % Preisabweichung (Warnung)
  '100003': { text: 'Kassensystem POS Terminal (Beispiel)', contractPrice: 920.0, listedIn: ['1000'], packSize: null },
  '100004': { text: 'Preisschilder-Set (Beispiel)', contractPrice: 6.4, listedIn: ['1000'], packSize: null },
  // Nur in Verpackungseinheiten zu 100 bestellbar
  '100005': { text: 'Tragetaschen Papier gross (Beispiel)', contractPrice: 0.85, listedIn: ['1000'], packSize: 100 },
  '100006': { text: 'Anlieferung Filiale (Beispiel)', contractPrice: 85.0, listedIn: ['1000'], packSize: null },
  // Saisonal gelistet: nur 01.11.–31.12. fuer Werk 1000 (Pruefung gegen Liefertermin)
  '100007': { text: 'Weihnachtsbaum Echt (Beispiel)', contractPrice: 49.0, listedIn: [], seasonal: { plants: ['1000'] }, packSize: null },
  // Existiert im Materialstamm, ist aber gar nicht gelistet (Demo "nicht gelistet")
  '100008': { text: 'Gartenmöbel-Set (Beispiel)', contractPrice: 349.0, listedIn: [], packSize: null },
  // Neueröffnung Filiale (Beispiel D): Grossgeräte, gelistet in Werk 1000
  '100009': { text: 'Kühlregal Theke (Beispiel)', contractPrice: 4850.0, listedIn: ['1000'], packSize: null },
  '100010': { text: 'Warensicherungssystem EAS (Beispiel)', contractPrice: 4500.0, listedIn: ['1000'], packSize: null },
  // Baeckerei-Sortiment (E-Mail-Angebot MAIL-002 / Beispiel E), Lebensmittel (MwSt 2.6 %)
  '200001': { text: 'Gipfeli (Beispiel)', contractPrice: 1.1, listedIn: ['1000'], packSize: null, food: true },
  '200002': { text: 'Zopf 500 g (Beispiel)', contractPrice: 4.6, listedIn: ['1000'], packSize: null, food: true },
  '200003': { text: 'Sandwich-Platten gemischt (Beispiel)', contractPrice: 18.5, listedIn: ['1000'], packSize: null, food: true },
};

module.exports = { PLANTS, SUPPLIER_TERMS, APPROVAL_LIMIT, MATERIALS };
