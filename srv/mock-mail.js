'use strict';
/**
 * Mock for the purchasing mailbox (e-mail intake as the third intake channel
 * alongside PDF upload and photo). In production: fetch the mailbox via Graph/IMAP or
 * SAP Cloud Integration, pass the attachment to the DOX pipeline.
 * Here: three fixture e-mails, two of them with a quote (importable) and one
 * irrelevant advertising e-mail (not importable – filter demo).
 *
 * The import status (which e-mail has already been imported, into which
 * request) is kept process-locally in a map – mock behaviour:
 * after a server restart, all e-mails are "not imported" again.
 */
const MAILS = [
  {
    ID: 'MAIL-001',
    sender: 'Retail Bedarf AG (Beispiel)',
    subject: 'Angebot ANG-2026-1247 — Filialbedarf Filiale Zürich HB',
    receivedAt: '2026-12-28T08:15:00Z',
    attachmentName: 'Angebot_RetailBedarf_AG.pdf',
    hasQuote: true,
    variant: 'retail', // Extraction identical to the PDF path
  },
  {
    ID: 'MAIL-002',
    sender: 'Bäckerei Muster AG (Beispiel)',
    subject: 'Angebot Wochenlieferung Filiale Zürich HB',
    receivedAt: '2026-12-28T07:02:00Z',
    attachmentName: 'Angebot_BaeckereiMuster.pdf',
    hasQuote: true,
    variant: 'bakery', // smaller quote, one item < 0.80
  },
  {
    ID: 'MAIL-003',
    sender: 'Büromaterial-Newsletter (Beispiel)',
    subject: 'Newsletter: Winteraktionen und Rabatte',
    receivedAt: '2026-12-27T18:40:00Z',
    attachmentName: null,
    hasQuote: false, // no quote -> import is rejected server-side
    variant: null,
  },
];

const importedRequests = new Map(); // emailId -> requestID (process-local)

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
