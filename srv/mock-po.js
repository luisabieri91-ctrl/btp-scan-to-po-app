'use strict';
/**
 * Mock for purchase order creation via BAPI_PO_CREATE1 (S/4HANA).
 * The mock builds the payload in the full structure of the real BAPI
 * (POHEADER/POHEADERX, POITEM/POITEMX, POSCHEDULE) and returns – like
 * the real BAPI – a RETURN table in full BAPIRET2 structure.
 * Before creation,
 * a data-driven exception catalogue runs (master data in
 * mock-masterdata.js): all applicable checks are collected,
 * not just the first one. RETURN type 'E' blocks creation (no PO,
 * status stays "Freigegeben", the request can be corrected and created
 * again); type 'W' only warns, the purchase order is created.
 *
 * Retail scenario: plant = store (1000 Zürich HB open, 2000 Winterthur
 * closed, 3000 Bern Welle, 4000 Luzern), storage location 0001,
 * purchasing group F01 (store supplies).
 */
const md = require('./mock-masterdata');

// Build the BAPI_PO_CREATE1 payload in the full structure of the real BAPI:
 // POHEADER + POHEADERX, POITEM + POITEMX, POSCHEDULE.
// All values come from the request/items/master data; the only
// fixed values are the sample mappings in mock-masterdata.js
// (PMNTTRMS code from the payment-terms text, TAX_CODE from the
// VAT rate). opts.actor = acting demo user (CREATED_BY /
// PREQ_NAME), opts.docDate overrides the document date (seed backfill).
function buildBapiPayload(request, items, opts = {}) {
  const actor = opts.actor || request.poCreatedBy || request.uploadedBy || 'USER01';
  const docDate = opts.docDate || new Date().toISOString().slice(0, 10);
  const poItemNo = (idx) => String((idx + 1) * 10).padStart(5, '0'); // 00010, 00020, ...
  const poItems = items.map((it, idx) => ({
    PO_ITEM: poItemNo(idx),
    SHORT_TEXT: it.materialText,
    MATERIAL: it.materialNumber || '',              // empty = free-text item
    MATL_GROUP: it.materialGroup || 'FILIALBEDARF',
    PLANT: request.plant || '1000',                 // Store (plant)
    STGE_LOC: '0001',                               // Storage location of the store
    QUANTITY: Number(it.quantity),
    ORDER_UNIT: it.unit || 'ST',
    NET_PRICE: Number(it.unitPrice),
    GR_PRICE: Number(it.unitPrice),                 // Gross price = net price (no conditions in the mock)
    PRICE_UNIT: 1,
    TAX_CODE: md.taxCodeFor(it.vatRate),            // Input tax code from the VAT rate
    ITEM_CAT: '0',                                  // Normal item
    ACCTASSCAT: '',                                 // empty = stock management (no account assignment)
    PREQ_NAME: actor,                               // Requisitioner = acting user
  }));
  return {
    POHEADER: {
      COMP_CODE: '1000',                              // Company code (dummy)
      DOC_TYPE: 'NB',                                 // Standard purchase order
      VENDOR: request.supplierId || '100099',         // without master data: demo vendor
      PURCH_ORG: '1000',                              // Purchasing organisation
      PUR_GROUP: 'F01',                               // Purchasing group store supplies
      CURRENCY: request.currency || 'CHF',
      DOC_DATE: docDate,                              // Document date = creation date
      LANGU: 'DE',                                    // Document language
      PMNTTRMS: md.paymentTermsCode(request.paymentTerms), // Payment terms code
      CREATED_BY: actor,                              // Creator of the purchase order
    },
    // X structure: 'X' for every populated field (the real BAPI only adopts
    // fields marked this way).
    POHEADERX: {
      COMP_CODE: 'X', DOC_TYPE: 'X', VENDOR: 'X', PURCH_ORG: 'X',
      PUR_GROUP: 'X', CURRENCY: 'X', DOC_DATE: 'X', LANGU: 'X',
      PMNTTRMS: 'X', CREATED_BY: 'X',
    },
    POITEM: poItems,
    POITEMX: poItems.map((p) => ({
      PO_ITEM: p.PO_ITEM,
      MATERIAL: 'X', SHORT_TEXT: 'X', MATL_GROUP: 'X', PLANT: 'X',
      STGE_LOC: 'X', QUANTITY: 'X', ORDER_UNIT: 'X', NET_PRICE: 'X',
      GR_PRICE: 'X', PRICE_UNIT: 'X',
      TAX_CODE: p.TAX_CODE ? 'X' : '',                // only marked if a code is set
      ITEM_CAT: 'X', PREQ_NAME: 'X',
      // ACCTASSCAT stays empty (stock item) -> no 'X'
    })),
    // Schedule line per item: one line (0001) with the delivery date
    // of the request and the full item quantity.
    POSCHEDULE: poItems.map((p) => ({
      PO_ITEM: p.PO_ITEM,
      SCHED_LINE: '0001',
      DELIVERY_DATE: request.deliveryDate || '',
      QUANTITY: p.QUANTITY,
    })),
  };
}

const chf = (n) => `CHF ${Number(n).toFixed(2)}`;
const shortName = (name) => (name || '').replace(' (Beispiel)', '');
const fmtDate = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? String(iso) : d.toLocaleDateString('de-CH');
};

/**
 * One RETURN line in full BAPIRET2 structure. LOG_MSG_NO is only assigned
 * in finalizeReturn() (sequential number across the whole
 * table); MESSAGE_V1..V4 stay empty for check messages (the real
 * BAPI only fills them for messages with placeholders, e.g. the
 * success message with the purchase order number in V1).
 */
function retLine(type, number, message, parameter = 'POHEADER', row = 0) {
  return {
    TYPE: type, ID: 'ME', NUMBER: number, MESSAGE: message,
    LOG_NO: '', LOG_MSG_NO: '',
    MESSAGE_V1: '', MESSAGE_V2: '', MESSAGE_V3: '', MESSAGE_V4: '',
    PARAMETER: parameter, ROW: row, FIELD: '',
  };
}

/** Assign sequential LOG_MSG_NO (000001, 000002, ...) across all lines. */
function finalizeReturn(lines) {
  lines.forEach((l, i) => { l.LOG_MSG_NO = String(i + 1).padStart(6, '0'); });
  return lines;
}

/**
 * Success message of the real BAPI_PO_CREATE1: message 311 of class
 * 06 ("Standard purchase order created under number &"), purchase order number
 * in MESSAGE_V1.
 */
function successLine(poNumber) {
  return {
    TYPE: 'S', ID: '06', NUMBER: '311',
    MESSAGE: `Normalbestellung unter der Nummer ${poNumber} angelegt`,
    LOG_NO: '', LOG_MSG_NO: '',
    MESSAGE_V1: String(poNumber), MESSAGE_V2: '', MESSAGE_V3: '', MESSAGE_V4: '',
    PARAMETER: '', ROW: 0, FIELD: '',
  };
}

/**
 * Exception catalogue: returns all applicable RETURN lines
 * (header checks first, then items). Numbers are mock values.
 * Header lines carry PARAMETER 'POHEADER' / ROW 0, item lines
 * PARAMETER 'POITEM' / ROW = item number (10, 20, ...).
 */
function runChecks(request, items) {
  const lines = [];
  const E = (number, message, parameter, row) => lines.push(retLine('E', number, message, parameter, row));
  const W = (number, message, parameter, row) => lines.push(retLine('W', number, message, parameter, row));

  const plant = request.plant || '1000';
  const plantInfo = md.PLANTS[plant];
  const supplier = md.supplierInfo(request.supplierName);
  const total = items.reduce((s, i) => s + Number(i.quantity) * Number(i.unitPrice), 0);

  // --- Header checks ------------------------------------------------------
  // 1) Operation closed
  if (plantInfo && !plantInfo.open)
    E('213', `Betrieb ${plant} (${shortName(plantInfo.name)}) ist geschlossen — keine Bestellung möglich`);
  // 2) Quote expired ("valid until" in the past)
  if (request.quoteValidTo && new Date(request.quoteValidTo) < new Date(new Date().toDateString()))
    E('214', `Angebot abgelaufen (gültig bis ${fmtDate(request.quoteValidTo)}) — neues Angebot anfordern`);
  // 3) Supplier blocked (master record attribute or name heuristic)
  if (supplier.blocked)
    E('212', 'Lieferant ist gesperrt – Bestellung kann nicht angelegt werden (Mock-Prüfung)');
  // 4) Approval limit exceeded (authority rules)
  if (total > md.APPROVAL_LIMIT)
    E('898', `Gesamtbetrag ${chf(total)} überschreitet das Freigabe-Limit von ${chf(md.APPROVAL_LIMIT)} — Freigabe durch Leiter Einkauf erforderlich (Kompetenzordnung)`);
  // 5) Minimum order value not reached (supplier-specific, otherwise global)
  const minOrder = supplier.minOrderValue != null ? supplier.minOrderValue : md.SUPPLIER_TERMS.minOrderValue;
  if (total < minOrder)
    E('215', `Mindestbestellwert des Lieferanten nicht erreicht (Mindestbestellwert ${chf(minOrder)}, Gesamtbetrag ${chf(total)})`);
  // 6) Store budget exceeded
  if (plantInfo && total > plantInfo.budgetRemaining)
    E('216', `Budget der Filiale überschritten (Restbudget ${chf(plantInfo.budgetRemaining)}, Bestellbetrag ${chf(total)})`);
  // 15) Foreign currency: quote not in CHF -> warning only
  if (request.currency && request.currency !== 'CHF')
    W('223', `Angebot in ${request.currency} — Bestellung erfolgt in CHF, Kurs prüfen`);
  // 13) Supplier delivery days (master record, e.g. bakery: only Mon/Wed/Fri) -> warning
  if (supplier.deliveryDays && request.deliveryDate) {
    const wd = new Date(request.deliveryDate).getUTCDay(); // 1=Mon, 3=Wed, 5=Fri
    if (!supplier.deliveryDays.includes(wd)) {
      const dayNames = { 1: 'Mo', 2: 'Di', 3: 'Mi', 4: 'Do', 5: 'Fr', 6: 'Sa', 0: 'So' };
      const daysText = supplier.deliveryDays.map((d) => dayNames[d]).join('/');
      W('224', `Lieferant liefert nur ${daysText} — Liefertermin prüfen`);
    }
  }

  // --- Item checks -------------------------------------------------
  items.forEach((it, idx) => {
    const pos = (idx + 1) * 10;
    const nr = it.materialNumber;
    // 7) Free-text item without a material number
    if (!nr) {
      E('217', `Position ${pos} ohne Materialnummer ("${it.materialText}") — Materialstamm prüfen (Freitextposition)`, 'POITEM', pos);
      return;
    }
    const mat = md.MATERIALS[nr];
    // 8) Material not in the material master
    if (!mat) {
      E('218', `Material ${nr} ("${it.materialText}") nicht im Materialstamm gefunden`, 'POITEM', pos);
      return;
    }
    // 9) Material not listed for the store
    // 12) Seasonal listing (e.g. Christmas tree only 01.11.–31.12.):
    //     checked against the delivery date of the request.
    if (mat.seasonal) {
      if (!mat.seasonal.plants.includes(plant)) {
        E('219', `Material ${nr} ("${it.materialText}") für Filiale ${plant} (${shortName(plantInfo ? plantInfo.name : '')}) nicht gelistet`, 'POITEM', pos);
        return;
      }
      const ref = request.deliveryDate ? new Date(request.deliveryDate) : new Date();
      const mdNum = (ref.getUTCMonth() + 1) * 100 + ref.getUTCDate();
      if (mdNum < 1101 || mdNum > 1231) {
        E('222', `Material ${nr} ("${it.materialText}") nur saisonal gelistet (01.11.–31.12.) — Liefertermin ${fmtDate(request.deliveryDate)} ausserhalb des Listungszeitraums`, 'POITEM', pos);
        return;
      }
      // within the season: listing ok, further checks continue
    } else if (!mat.listedIn.includes(plant)) {
      E('219', `Material ${nr} ("${it.materialText}") für Filiale ${plant} (${shortName(plantInfo ? plantInfo.name : '')}) nicht gelistet`, 'POITEM', pos);
      return;
    }
    // 10) Price deviation vs. contract price > 10 % -> warning only
    if (mat.contractPrice > 0) {
      const dev = ((Number(it.unitPrice) - mat.contractPrice) / mat.contractPrice) * 100;
      if (dev > 10)
        W('220', `Preisabweichung bei "${it.materialText}": Angebotspreis ${chf(it.unitPrice)} liegt ${dev.toFixed(0)} % über Vertragspreis ${chf(mat.contractPrice)}`, 'POITEM', pos);
    }
    // 14) VAT rate: food in Switzerland 2.6 % (instead of 8.1 %) -> warning
    if (mat.food && it.vatRate != null && Math.abs(Number(it.vatRate) - 2.6) > 0.01)
      W('225', `MwSt-Satz prüfen: Lebensmittel 2.6 % erwartet (Position "${it.materialText}" mit ${Number(it.vatRate).toFixed(1)} % erfasst)`, 'POITEM', pos);
    // 11) Packaging unit violated
    if (mat.packSize && Number(it.quantity) % mat.packSize !== 0)
      E('221', `Material ${nr} ("${it.materialText}") nur in Verpackungseinheiten zu ${mat.packSize} bestellbar (Menge ${Number(it.quantity)})`, 'POITEM', pos);
  });

  return lines;
}

let counter = 4500000123; // runs only in the process – mock number range

function create(request, items, actor) {
  const payload = buildBapiPayload(request, items, { actor });
  const checkLines = runChecks(request, items);
  const firstError = checkLines.find((l) => l.TYPE === 'E');
  if (firstError) {
    // No creation. The caller leaves the status at "Freigegeben",
    // so the request can be corrected and creation repeated.
    return { ok: false, payload, returnTable: finalizeReturn(checkLines), error: firstError.MESSAGE };
  }
  const poNumber = String(counter++);
  const returnTable = finalizeReturn([...checkLines, successLine(poNumber)]);
  // EXPURCHASEORDER = export parameter of the real BAPI with the new number.
  return { ok: true, payload, poNumber, expurchaseorder: poNumber, returnTable };
}

module.exports = { buildBapiPayload, buildPayload: buildBapiPayload, create, runChecks, successLine, finalizeReturn };
