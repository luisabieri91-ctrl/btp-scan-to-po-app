'use strict';
/**
 * Mock fuer das Einkaufs-Postfach (E-Mail-Eingang als dritter Intake-Kanal
 * neben PDF-Upload und Foto). In Produktion: Postfach per Graph/IMAP oder
 * SAP Cloud Integration abrufen, Anhang an die DOX-Pipeline uebergeben.
 * Hier: drei Fixture-Mails, davon zwei mit Angebot (importierbar) und eine
 * irrelevante Werbemail (nicht importierbar – Filter-Demo).
 *
 * Der Import-Status (welche Mail bereits importiert wurde, auf welchen
 * Antrag) wird prozesslokal in einer Map gehalten – Mock-Verhalten:
 * nach einem Server-Neustart sind alle Mails wieder "nicht importiert".
 */
const MAILS = [
  {
    ID: 'MAIL-001',
    sender: 'Retail Bedarf AG (Beispiel)',
    subject: 'Angebot ANG-2026-1247 — Filialbedarf Filiale Zürich HB',
    receivedAt: '2026-12-28T08:15:00Z',
    attachmentName: 'Angebot_RetailBedarf_AG.pdf',
    hasQuote: true,
    variant: 'retail', // Extraktion identisch zum PDF-Pfad
  },
  {
    ID: 'MAIL-002',
    sender: 'Bäckerei Muster AG (Beispiel)',
    subject: 'Angebot Wochenlieferung Filiale Zürich HB',
    receivedAt: '2026-12-28T07:02:00Z',
    attachmentName: 'Angebot_BaeckereiMuster.pdf',
    hasQuote: true,
    variant: 'bakery', // kleineres Angebot, eine Position < 0.80
  },
  {
    ID: 'MAIL-003',
    sender: 'Büromaterial-Newsletter (Beispiel)',
    subject: 'Newsletter: Winteraktionen und Rabatte',
    receivedAt: '2026-12-27T18:40:00Z',
    attachmentName: null,
    hasQuote: false, // kein Angebot -> Import wird serverseitig abgelehnt
    variant: null,
  },
];

const importedRequests = new Map(); // emailId -> requestID (prozesslokal)

module.exports = {
  list() {
    return MAILS.map((m) => ({
      ...m,
      imported: importedRequests.has(m.ID),
      importedRequestID: importedRequests.get(m.ID) || null,
    }));
  },
  get(id) {
    return MAILS.find((m) => m.ID === id) || null;
  },
  isImported(id) {
    return importedRequests.has(id);
  },
  importedRequestID(id) {
    return importedRequests.get(id) || null;
  },
  markImported(id, requestID) {
    importedRequests.set(id, requestID);
  },
};
