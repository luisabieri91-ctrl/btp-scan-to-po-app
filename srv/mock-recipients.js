'use strict';
/**
 * Empfaenger-Adressen fuer die E-Mail-Rueckfragen (Demo-Postausgang).
 * Die vier Demo-Benutzer tragen ihre Adresse in der DemoUsers-Tabelle
 * (Spalte email); steht dort nichts (Alt-DB ohne Redeploy), wird sie
 * hier aus dem Namen abgeleitet ("Anna Erfasser" ->
 * anna.erfasser@beispiel.ch). Fuer den Lieferanten des Antrags wird
 * eine sprechende Demo-Adresse aus dem Lieferantennamen gebildet
 * ("Bäckerei Muster AG (Beispiel)" -> einkauf@baeckerei-muster-ag.beispiel.ch).
 * In Produktion kaemen die Adressen aus dem Benutzer-/Lieferantenstamm.
 */

/** Umlaute/ Sonderzeichen in einen E-Mail-tauglichen Slug uebersetzen. */
function slugify(text) {
  return String(text || '')
    .replace(/\(.*?\)/g, ' ') // Klammerzusätze wie "(Beispiel)" / "(gesperrt)" entfernen
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Fallback-Adresse eines Demo-Benutzers aus seinem Anzeigenamen. */
function userEmail(userId, userName) {
  const local = slugify(userName).replace(/-/g, '.');
  return `${local || String(userId || 'user').toLowerCase()}@beispiel.ch`;
}

/** Demo-Adresse des Lieferanten eines Antrags. */
function supplierEmail(supplierName) {
  const slug = slugify(supplierName) || 'lieferant';
  return `einkauf@${slug}.beispiel.ch`;
}

/** Anzeigename des Lieferanten als Empfaenger (ohne Klammerzusatz). */
function supplierDisplayName(supplierName) {
  return String(supplierName || 'Lieferant').replace(/\s*\(Beispiel\)\s*/g, '').trim() || 'Lieferant';
}

module.exports = { slugify, userEmail, supplierEmail, supplierDisplayName };
