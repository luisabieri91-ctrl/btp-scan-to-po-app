'use strict';
/**
 * Excel export of a request (real .xlsx file, exceljs): sheet
 * "Antrag" with a header block (request data) and the items table
 * (item, material, description, quantity, unit, unit price,
 * total price, VAT %). Used as an attachment to the e-mail inquiry
 * (option "Attach Excel file").
 * In production: export e.g. as an SAP list printout; here the
 * machine-readable variant for further processing in purchasing.
 */
const ExcelJS = require('exceljs');
const { fmtDate, STATUS_TEXT } = require('./pdf-dossier');

async function buildRequestXlsx({ request, items }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Scan-to-PO (Demo)';
  const ws = wb.addWorksheet('Antrag');

  ws.columns = [
    { width: 8 },   // Item
    { width: 16 },  // Material
    { width: 44 },  // Description
    { width: 12 },  // Quantity
    { width: 10 },  // Unit
    { width: 15 },  // Unit price
    { width: 15 },  // Total price
    { width: 10 },  // VAT %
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
