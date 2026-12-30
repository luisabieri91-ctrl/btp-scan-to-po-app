'use strict';
/**
 * Recipient addresses for the e-mail inquiries (demo outbox).
 * The four demo users carry their address in the DemoUsers table
 * (column email); if nothing is stored there (legacy DB without redeploy), it is
 * derived here from the name ("Anna Erfasser" ->
 * anna.erfasser@beispiel.ch). For the supplier of the request, a
 * descriptive demo address is formed from the supplier name
 * ("Bäckerei Muster AG (Beispiel)" -> einkauf@baeckerei-muster-ag.beispiel.ch).
 * In production, the addresses would come from the user/supplier master data.
 */

/** Convert umlauts/special characters into an e-mail-compatible slug. */
function slugify(text) {
  return String(text || '')
    .replace(/\(.*?\)/g, ' ') // Remove parenthetical suffixes such as "(Beispiel)" / "(gesperrt)"
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Fallback address of a demo user derived from their display name. */
function userEmail(userId, userName) {
  const local = slugify(userName).replace(/-/g, '.');
  return `${local || String(userId || 'user').toLowerCase()}@beispiel.ch`;
}

/** Demo address of the supplier of a request. */
function supplierEmail(supplierName) {
  const slug = slugify(supplierName) || 'lieferant';
  return `einkauf@${slug}.beispiel.ch`;
}

/** Display name of the supplier as recipient (without parenthetical suffix). */
function supplierDisplayName(supplierName) {
  return String(supplierName || 'Lieferant').replace(/\s*\(Beispiel\)\s*/g, '').trim() || 'Lieferant';
}

module.exports = { slugify, userEmail, supplierEmail, supplierDisplayName };
