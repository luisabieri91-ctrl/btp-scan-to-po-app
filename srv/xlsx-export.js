'use strict';
/**
 * Excel-Export eines Antrags (echte .xlsx-Datei, exceljs): Blatt
 * "Antrag" mit Kopfblock (Antragsdaten) und der Positionen-Tabelle
 * (Pos, Material, Bezeichnung, Menge, Einheit, Einzelpreis,
 * Gesamtpreis, MwSt %). Wird als Anhang der E-Mail-Rueckfrage
 * verwendet (Option "Excel-Datei anhängen").
 * In Produktion: Export z. B. als SAP-Listenausdruck; hier die
 * maschinenlesbare Variante zum Weiterbearbeiten im Einkauf.
 */
const ExcelJS = require('exceljs');
const { fmtDate, STATUS_TEXT } = require('./pdf-dossier');

async function buildRequestXlsx({ request, items }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Scan-to-PO (Demo)';
  const ws = wb.addWorksheet('Antrag');

  ws.columns = [
    { width: 8 },   // Pos
    { width: 16 },  // Material
    { width: 44 },  // Bezeichnung
    { width: 12 },  // Menge
    { width: 10 },  // Einheit
    { width: 15 },  // Einzelpreis
    { width: 15 },  // Gesamtpreis
    { width: 10 },  // MwSt %
  ];

  const bold = { bold: true };
  ws.addRow(['Antragsdossier (Excel-Export)']).font = { bold: true, size: 14 };
  ws.addRow([]);

  const kopf = [
    ['Antragsnummer', request.quoteNumber || request.ID],
    ['Lieferant', request.supplierName || ''],
    ['Lieferantennummer', request.supplierId || ''],
    ['Filiale / Werk', `${request.plant || ''} – ${request.storeName || ''}`],
    ['Betrag', Number(request.totalAmount || 0)],
    ['Währung', request.currency || 'CHF'],
    ['Status', STATUS_TEXT[request.status] || request.status || ''],
    ['Angebotsdatum', fmtDate(request.quoteDate)],
    ['Gültig bis', fmtDate(request.quoteValidTo)],
    ['Liefertermin', fmtDate(request.deliveryDate)],
    ['Zahlungsbedingung', request.paymentTerms || ''],
  ];
  kopf.forEach(([label, value]) => {
    const r = ws.addRow([label, value]);
    r.getCell(1).font = bold;
    if (label === 'Betrag') r.getCell(2).numFmt = '#,##0.00';
  });
  ws.addRow([]);

  const header = ws.addRow(['Pos', 'Material', 'Bezeichnung', 'Menge', 'Einheit', 'Einzelpreis', 'Gesamtpreis', 'MwSt %']);
  header.font = bold;
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE3D8EA' } };

  (items || []).forEach((it, idx) => {
    const r = ws.addRow([
      (idx + 1) * 10,
      it.materialNumber || '',
      it.materialText || '',
      Number(it.quantity || 0),
      it.unit || '',
      Number(it.unitPrice || 0),
      Number(it.totalPrice || 0),
      it.vatRate === null || it.vatRate === undefined ? null : Number(it.vatRate),
    ]);
    r.getCell(4).numFmt = '#,##0.000';
    r.getCell(6).numFmt = '#,##0.00';
    r.getCell(7).numFmt = '#,##0.00';
    r.getCell(8).numFmt = '0.0';
  });

  const total = (items || []).reduce((s, i) => s + Number(i.totalPrice || 0), 0);
  const sumRow = ws.addRow(['', '', 'Gesamt', '', '', '', Math.round(total * 100) / 100, '']);
  sumRow.font = bold;
  sumRow.getCell(7).numFmt = '#,##0.00';

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

module.exports = { buildRequestXlsx };
