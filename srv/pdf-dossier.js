'use strict';
/**
 * Request dossier as PDF (one to a few pages, A4): server-side
 * generation with pdfkit, German labels, structured like an SAP
 * document printout (header data, items, check results, process flow,
 * optionally the purchase order with a BAPI RETURN summary).
 *
 * Used in two places:
 *  1) Attachment to the e-mail inquiry (sendInquiry, option "PDF dossier")
 *  2) Standalone export in the detail view ("Export as PDF")
 * In production: form output via SAP Forms / Adobe Document
 * Services; here deliberately a lean, low-dependency printout.
 */
const PDFDocument = require('pdfkit');

/** CHF amount in Swiss format: 1'312.00 */
function chf(v) {
  if (v === null || v === undefined || v === '') return '–';
  return Number(v).toLocaleString('de-CH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function qty(v) {
  if (v === null || v === undefined || v === '') return '–';
  return Number(v).toLocaleString('de-CH', { maximumFractionDigits: 3 });
}

/** '2026-12-23' -> '23.12.2026' (without time-zone arithmetic). */
function fmtDate(v) {
  if (!v) return '–';
  const s = String(v).slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : s;
}

function fmtDateTime(v) {
  if (!v) return '–';
  const d = new Date(v);
  return isNaN(d.getTime()) ? String(v) : d.toLocaleString('de-CH');
}

const STATUS_TEXT = {
  Entwurf: 'Entwurf', Geprueft: 'Geprüft', Freigegeben: 'Freigegeben',
  BestellungAngelegt: 'Bestellung angelegt', Fehler: 'Fehler',
};

/**
 * Builds the dossier PDF and returns a buffer.
 * @param {object} data
 * @param {object} data.request  Header of the request (DB row)
 * @param {Array}  data.items    Items (DB rows)
 * @param {Array}  data.checks   RETURN lines of the checks (E/W) from mock-po.runChecks
 * @param {object} [data.po]     Persisted purchase order incl. returnLines (optional)
 */
function buildDossierPdf({ request, items, checks, po }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width - 100; // usable width
    const X = 50;

    // --- Header -------------------------------------------------------------
    doc.font('Helvetica-Bold').fontSize(16).text('Antragsdossier', X);
    doc.font('Helvetica').fontSize(9).fillColor('#666666')
      .text('Scan-to-PO · Demo-Ausdruck (kein produktives Dokument) · Erstellt am ' + fmtDateTime(new Date().toISOString()));
    doc.fillColor('#000000').moveDown(0.4);
    doc.moveTo(X, doc.y).lineTo(X + W, doc.y).strokeColor('#54455E').lineWidth(1.2).stroke();
    doc.strokeColor('#000000').lineWidth(1).moveDown(0.6);

    const section = (title) => {
      doc.moveDown(0.7).font('Helvetica-Bold').fontSize(11.5).fillColor('#3D1745').text(title);
      doc.fillColor('#000000').moveDown(0.25);
    };
    const field = (label, value) => {
      const y = doc.y;
      doc.font('Helvetica').fontSize(9.5).fillColor('#555555').text(label, X, y, { width: 150 });
      doc.fillColor('#000000').font('Helvetica').fontSize(9.5)
        .text(value === null || value === undefined || value === '' ? '–' : String(value), X + 155, y, { width: W - 155 });
      doc.y = Math.max(doc.y, y + 13);
    };

    // --- Header data ----------------------------------------------------------
    section('Antragsdaten');
    field('Antragsnummer', request.quoteNumber || request.ID);
    field('Lieferant', request.supplierName);
    field('Filiale / Werk', `${request.plant || ''} – ${request.storeName || ''}`);
    field('Betrag', `${request.currency || 'CHF'} ${chf(request.totalAmount)}`);
    field('Status', STATUS_TEXT[request.status] || request.status);
    field('Angebotsdatum', fmtDate(request.quoteDate));
    field('Gültig bis', fmtDate(request.quoteValidTo));
    field('Liefertermin', fmtDate(request.deliveryDate));
    field('Zahlungsbedingung', request.paymentTerms);
    field('Quelle', request.sourceType === 'Photo' ? 'Foto-Aufnahme'
      : request.sourceType === 'Email' ? 'E-Mail-Eingang'
      : request.sourceType === 'Manuell' ? 'Manuelle Erfassung' : 'PDF-Upload');

    // --- Items ---------------------------------------------------------
    section('Positionen');
    const cols = [
      { label: 'Pos', w: 30, align: 'left' },
      { label: 'Material', w: 70, align: 'left' },
      { label: 'Bezeichnung', w: 165, align: 'left' },
      { label: 'Menge', w: 55, align: 'right' },
      { label: 'Einheit', w: 40, align: 'left' },
      { label: 'Einzelpreis', w: 65, align: 'right' },
      { label: 'Gesamtpreis', w: 70, align: 'right' },
    ];
    const row = (cells, bold) => {
      const y = doc.y;
      let cx = X;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
      cells.forEach((c, i) => {
        doc.text(c, cx, y, { width: cols[i].w, align: cols[i].align });
        cx += cols[i].w;
      });
      doc.y = y + 13;
    };
    row(cols.map((c) => c.label), true);
    doc.moveTo(X, doc.y).lineTo(X + W, doc.y).strokeColor('#999999').lineWidth(0.5).stroke();
    doc.strokeColor('#000000').lineWidth(1);
    doc.y += 3;
    (items || []).forEach((it, idx) => {
      row([
        String((idx + 1) * 10),
        it.materialNumber || '(Freitext)',
        it.materialText || '',
        qty(it.quantity),
        it.unit || '',
        chf(it.unitPrice),
        chf(it.totalPrice),
      ], false);
    });
    doc.moveTo(X, doc.y).lineTo(X + W, doc.y).strokeColor('#999999').lineWidth(0.5).stroke();
    doc.strokeColor('#000000').lineWidth(1);
    doc.y += 3;
    const total = (items || []).reduce((s, i) => s + Number(i.totalPrice || 0), 0);
    const y = doc.y;
    doc.font('Helvetica-Bold').fontSize(9.5).text('Gesamt', X, y, { width: 360 });
    doc.text(`${request.currency || 'CHF'} ${chf(total)}`, X + 360, y, { width: 135, align: 'right' });
    doc.y = y + 14;

    // --- Check results --------------------------------------------------
    section('Prüfungsergebnisse (Ausnahmen-Katalog)');
    const lines = (checks || []).filter((l) => l.TYPE === 'E' || l.TYPE === 'W');
    if (!lines.length) {
      doc.font('Helvetica').fontSize(9.5).text('Keine Auffälligkeiten: Alle Prüfungen ohne Fehler oder Warnung durchlaufen.');
    } else {
      lines.forEach((l) => {
        const tag = l.TYPE === 'E' ? `[Fehler ${l.NUMBER}]` : `[Warnung ${l.NUMBER}]`;
        doc.font('Helvetica').fontSize(9.5).text(`${tag} ${l.MESSAGE}`, X, doc.y, { width: W });
        doc.moveDown(0.15);
      });
    }

    // --- Process flow ---------------------------------------------------------------
    section('Ablauf / Historie');
    const step = (label, by, at) => {
      if (!by && !at) return;
      field(label, `${by || ''}${at ? ' · ' + fmtDateTime(at) : ''}`);
    };
    step('Erfasst', request.uploadedBy, request.uploadedAt);
    step('Geprüft', request.reviewedBy, request.reviewedAt);
    step('Freigegeben', request.releasedBy, request.releasedAt);
    step('Bestellung angelegt', request.poCreatedBy, request.poCreatedAt);

    // --- Purchase order (if present) ------------------------------------------
    if (po && po.poNumber) {
      section('Bestellung (BAPI_PO_CREATE1)');
      field('Bestellnummer', po.poNumber);
      const rl = po.returnLines || [];
      const cnt = (t) => rl.filter((l) => l.msgType === t).length;
      field('RETURN-Tabelle (BAPIRET2)',
        `${rl.length} Zeile(n) – Erfolg: ${cnt('S')}, Fehler: ${cnt('E')}, Warnungen: ${cnt('W')}`);
      rl.filter((l) => l.msgType === 'S' || l.msgType === 'E').slice(0, 5).forEach((l) => {
        doc.font('Helvetica').fontSize(9.5)
          .text(`[${l.msgType}] ${l.msgId} ${l.msgNumber}: ${l.message}`, X, doc.y, { width: W });
        doc.moveDown(0.15);
      });
    }

    doc.end();
  });
}

module.exports = { buildDossierPdf, chf, qty, fmtDate, fmtDateTime, STATUS_TEXT };
