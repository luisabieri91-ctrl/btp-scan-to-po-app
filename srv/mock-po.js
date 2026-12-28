'use strict';
/**
 * Mock fuer S/4HANA API_PURCHASEORDER_PROCESS_SRV (OData V2).
 * Payload-Struktur entspricht dem echten API-Vertrag.
 * Umstieg auf echt: diese Datei durch einen Aufruf an den
 * BTP Destination "S4_PO_API" ersetzen – Aufrufer bleibt gleich.
 */

function buildPayload(request, items) {
  return {
    PurchaseOrderType: 'NB',
    Supplier: request.supplierId || 'FREITEXT', // ohne Stammdaten Dummy
    CompanyCode: '1000',                        // Dummy, echt aus Customizing
    PurchasingOrganization: '1000',
    PurchasingGroup: '001',
    Currency: request.currency || 'CHF',
    to_PurchaseOrderItem: items.map((it, idx) => ({
      PurchaseOrderItem: String((idx + 1) * 10),
      Plant: '1000',
      Material: it.materialNumber || '',        // leer = Freitextposition
      PurchaseOrderItemText: it.materialText,
      MaterialGroup: it.materialGroup || 'BUEROMAT',
      OrderQuantity: Number(it.quantity),
      PurchaseOrderQuantityUnit: it.unit || 'ST',
      NetPriceAmount: Number(it.unitPrice),
      PriceUnit: 1,
      DocumentCurrency: request.currency || 'CHF',
    })),
  };
}

let counter = 4500000123; // laeuft nur im Prozess – Mock

function create(request, items) {
  const payload = buildPayload(request, items);
  // Simulierte Fehlerfaelle wie im echten API (Return-Tabelle):
  if (/gesperrt/i.test(request.supplierName || '')) {
    return { ok: false, payload, error: 'Lieferant gesperrt (Mock-Return: BAPI 06 212)' };
  }
  const total = items.reduce((s, i) => s + Number(i.quantity) * Number(i.unitPrice), 0);
  if (total > 10000) {
    return { ok: false, payload, error: 'Betrag ueber Mock-Limit 10000 (Mock-Return)' };
  }
  return { ok: true, payload, poNumber: String(counter++) };
}

module.exports = { buildPayload, create };
