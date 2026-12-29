'use strict';
/**
 * Mock fuer die Bestellanlage per BAPI_PO_CREATE1 (S/4HANA).
 * Der Mock baut die Payload in der vollen Struktur des echten BAPI
 * (POHEADER/POHEADERX, POITEM/POITEMX, POSCHEDULE) und liefert – wie
 * das echte BAPI – eine RETURN-Tabelle in voller BAPIRET2-Struktur.
 * Vor der Anlage
 * laeuft ein datengetriebener Ausnahmen-Katalog (Stammdaten in
 * mock-masterdata.js): alle zutreffenden Pruefungen werden gesammelt,
 * nicht nur die erste. RETURN-Typ 'E' blockiert die Anlage (keine PO,
 * Status bleibt "Freigegeben", Antrag kann korrigiert und erneut
 * angelegt werden); Typ 'W' warnt nur, die Bestellung wird angelegt.
 *
 * Retail-Szenario: Werk = Filiale (1000 Zürich HB offen, 2000 Winterthur
 * geschlossen, 3000 Bern Welle, 4000 Luzern), Lagerort 0001,
 * Einkaeufergruppe F01 (Filialbedarf).
 */
const md = require('./mock-masterdata');

// BAPI_PO_CREATE1-Payload in der vollen Struktur des echten BAPI
// aufbauen: POHEADER + POHEADERX, POITEM + POITEMX, POSCHEDULE.
// Alle Werte stammen aus Antrag/Positionen/Stammdaten; die einzigen
// festen Werte sind die Beispiel-Mappings in mock-masterdata.js
// (PMNTTRMS-Code aus dem Zahlungsbedingungs-Text, TAX_CODE aus dem
// MwSt-Satz). opts.actor = handelnder Demo-Benutzer (CREATED_BY /
// PREQ_NAME), opts.docDate ueberschreibt das Belegdatum (Seed-Backfill).
function buildBapiPayload(request, items, opts = {}) {
  const actor = opts.actor || request.poCreatedBy || request.uploadedBy || 'USER01';
  const docDate = opts.docDate || new Date().toISOString().slice(0, 10);
  const poItemNo = (idx) => String((idx + 1) * 10).padStart(5, '0'); // 00010, 00020, ...
  const poItems = items.map((it, idx) => ({
    PO_ITEM: poItemNo(idx),
    SHORT_TEXT: it.materialText,
    MATERIAL: it.materialNumber || '',              // leer = Freitextposition
    MATL_GROUP: it.materialGroup || 'FILIALBEDARF',
    PLANT: request.plant || '1000',                 // Filiale (Werk)
    STGE_LOC: '0001',                               // Lagerort der Filiale
    QUANTITY: Number(it.quantity),
    ORDER_UNIT: it.unit || 'ST',
    NET_PRICE: Number(it.unitPrice),
    GR_PRICE: Number(it.unitPrice),                 // Bruttopreis = Nettopreis (keine Konditionen im Mock)
    PRICE_UNIT: 1,
    TAX_CODE: md.taxCodeFor(it.vatRate),            // Eingangssteuer-Kennzeichen aus dem MwSt-Satz
    ITEM_CAT: '0',                                  // Normale Position
    ACCTASSCAT: '',                                 // leer = Bestandsfuehrung (keine Kontierung)
    PREQ_NAME: actor,                               // Anforderer = handelnder Benutzer
  }));
  return {
    POHEADER: {
      COMP_CODE: '1000',                              // Buchungskreis (Dummy)
      DOC_TYPE: 'NB',                                 // Normalbestellung
      VENDOR: request.supplierId || '100099',         // ohne Stammdaten: Demo-Kreditor
      PURCH_ORG: '1000',                              // Einkaufsorganisation
      PUR_GROUP: 'F01',                               // Einkaeufergruppe Filialbedarf
      CURRENCY: request.currency || 'CHF',
      DOC_DATE: docDate,                              // Belegdatum = Anlage-Datum
      LANGU: 'DE',                                    // Belegsprache
      PMNTTRMS: md.paymentTermsCode(request.paymentTerms), // Zahlungsbedingungs-Code
      CREATED_BY: actor,                              // Erfasser der Bestellung
    },
    // X-Struktur: 'X' fuer jedes gesetzte Feld (das echte BAPI uebernimmt
    // nur so markierte Felder).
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
      TAX_CODE: p.TAX_CODE ? 'X' : '',                // nur markiert, wenn ein Kennzeichen gesetzt ist
      ITEM_CAT: 'X', PREQ_NAME: 'X',
      // ACCTASSCAT bleibt leer (Bestandsposition) -> kein 'X'
    })),
    // Einteilung je Position: eine Zeile (0001) mit dem Liefertermin
    // des Antrags und der vollen Positionsmenge.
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
 * Eine RETURN-Zeile in voller BAPIRET2-Struktur. LOG_MSG_NO wird erst
 * in finalizeReturn() vergeben (laufende Nummer ueber die ganze
 * Tabelle); MESSAGE_V1..V4 bleiben bei Pruef-Meldungen leer (das echte
 * BAPI fuellt sie nur bei Meldungen mit Platzhaltern, z. B. der
 * Erfolgsmeldung mit der Bestellnummer in V1).
 */
function retLine(type, number, message, parameter = 'POHEADER', row = 0) {
  return {
    TYPE: type, ID: 'ME', NUMBER: number, MESSAGE: message,
    LOG_NO: '', LOG_MSG_NO: '',
    MESSAGE_V1: '', MESSAGE_V2: '', MESSAGE_V3: '', MESSAGE_V4: '',
    PARAMETER: parameter, ROW: row, FIELD: '',
  };
}

/** Laufende LOG_MSG_NO (000001, 000002, ...) ueber alle Zeilen vergeben. */
function finalizeReturn(lines) {
  lines.forEach((l, i) => { l.LOG_MSG_NO = String(i + 1).padStart(6, '0'); });
  return lines;
}

/**
 * Erfolgsmeldung des echten BAPI_PO_CREATE1: Nachricht 311 der Klasse
 * 06 („Normalbestellung unter der Nummer & angelegt"), Bestellnummer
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
 * Ausnahmen-Katalog: gibt alle zutreffenden RETURN-Zeilen zurueck
 * (Kopf-Pruefungen zuerst, dann Positionen). Nummern sind Mock-Werte.
 * Kopf-Zeilen tragen PARAMETER 'POHEADER' / ROW 0, Positions-Zeilen
 * PARAMETER 'POITEM' / ROW = Positionsnummer (10, 20, ...).
 */
function runChecks(request, items) {
  const lines = [];
  const E = (number, message, parameter, row) => lines.push(retLine('E', number, message, parameter, row));
  const W = (number, message, parameter, row) => lines.push(retLine('W', number, message, parameter, row));

  const plant = request.plant || '1000';
  const plantInfo = md.PLANTS[plant];
  const supplier = md.supplierInfo(request.supplierName);
  const total = items.reduce((s, i) => s + Number(i.quantity) * Number(i.unitPrice), 0);

  // --- Kopf-Pruefungen ------------------------------------------------------
  // 1) Betrieb geschlossen
  if (plantInfo && !plantInfo.open)
    E('213', `Betrieb ${plant} (${shortName(plantInfo.name)}) ist geschlossen — keine Bestellung möglich`);
  // 2) Angebot abgelaufen ("Gültig bis" in der Vergangenheit)
  if (request.quoteValidTo && new Date(request.quoteValidTo) < new Date(new Date().toDateString()))
    E('214', `Angebot abgelaufen (gültig bis ${fmtDate(request.quoteValidTo)}) — neues Angebot anfordern`);
  // 3) Lieferant gesperrt (Stammsatz-Merkmal oder Namens-Heuristik)
  if (supplier.blocked)
    E('212', 'Lieferant ist gesperrt – Bestellung kann nicht angelegt werden (Mock-Prüfung)');
  // 4) Freigabe-Limit ueberschritten (Kompetenzordnung)
  if (total > md.APPROVAL_LIMIT)
    E('898', `Gesamtbetrag ${chf(total)} überschreitet das Freigabe-Limit von ${chf(md.APPROVAL_LIMIT)} — Freigabe durch Leiter Einkauf erforderlich (Kompetenzordnung)`);
  // 5) Mindestbestellwert nicht erreicht (lieferantenspezifisch, sonst global)
  const minOrder = supplier.minOrderValue != null ? supplier.minOrderValue : md.SUPPLIER_TERMS.minOrderValue;
  if (total < minOrder)
    E('215', `Mindestbestellwert des Lieferanten nicht erreicht (Mindestbestellwert ${chf(minOrder)}, Gesamtbetrag ${chf(total)})`);
  // 6) Filial-Budget ueberschritten
  if (plantInfo && total > plantInfo.budgetRemaining)
    E('216', `Budget der Filiale überschritten (Restbudget ${chf(plantInfo.budgetRemaining)}, Bestellbetrag ${chf(total)})`);
  // 15) Fremdwaehrung: Angebot nicht in CHF -> nur Warnung
  if (request.currency && request.currency !== 'CHF')
    W('223', `Angebot in ${request.currency} — Bestellung erfolgt in CHF, Kurs prüfen`);
  // 13) Liefertage des Lieferanten (Stammsatz, z. B. Baeckerei: nur Mo/Mi/Fr) -> Warnung
  if (supplier.deliveryDays && request.deliveryDate) {
    const wd = new Date(request.deliveryDate).getUTCDay(); // 1=Mo, 3=Mi, 5=Fr
    if (!supplier.deliveryDays.includes(wd)) {
      const dayNames = { 1: 'Mo', 2: 'Di', 3: 'Mi', 4: 'Do', 5: 'Fr', 6: 'Sa', 0: 'So' };
      const daysText = supplier.deliveryDays.map((d) => dayNames[d]).join('/');
      W('224', `Lieferant liefert nur ${daysText} — Liefertermin prüfen`);
    }
  }

  // --- Positions-Pruefungen -------------------------------------------------
  items.forEach((it, idx) => {
    const pos = (idx + 1) * 10;
    const nr = it.materialNumber;
    // 7) Freitextposition ohne Materialnummer
    if (!nr) {
      E('217', `Position ${pos} ohne Materialnummer ("${it.materialText}") — Materialstamm prüfen (Freitextposition)`, 'POITEM', pos);
      return;
    }
    const mat = md.MATERIALS[nr];
    // 8) Material nicht im Materialstamm
    if (!mat) {
      E('218', `Material ${nr} ("${it.materialText}") nicht im Materialstamm gefunden`, 'POITEM', pos);
      return;
    }
    // 9) Material fuer die Filiale nicht gelistet
    // 12) Saisonale Listung (z. B. Weihnachtsbaum nur 01.11.–31.12.):
    //     geprueft wird gegen den Liefertermin des Antrags.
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
      // innerhalb der Saison: Listung ok, weitere Pruefungen laufen weiter
    } else if (!mat.listedIn.includes(plant)) {
      E('219', `Material ${nr} ("${it.materialText}") für Filiale ${plant} (${shortName(plantInfo ? plantInfo.name : '')}) nicht gelistet`, 'POITEM', pos);
      return;
    }
    // 10) Preisabweichung gegenueber Vertragspreis > 10 % -> nur Warnung
    if (mat.contractPrice > 0) {
      const dev = ((Number(it.unitPrice) - mat.contractPrice) / mat.contractPrice) * 100;
      if (dev > 10)
        W('220', `Preisabweichung bei "${it.materialText}": Angebotspreis ${chf(it.unitPrice)} liegt ${dev.toFixed(0)} % über Vertragspreis ${chf(mat.contractPrice)}`, 'POITEM', pos);
    }
    // 14) MwSt-Satz: Lebensmittel in der Schweiz 2.6 % (statt 8.1 %) -> Warnung
    if (mat.food && it.vatRate != null && Math.abs(Number(it.vatRate) - 2.6) > 0.01)
      W('225', `MwSt-Satz prüfen: Lebensmittel 2.6 % erwartet (Position "${it.materialText}" mit ${Number(it.vatRate).toFixed(1)} % erfasst)`, 'POITEM', pos);
    // 11) Verpackungseinheit verletzt
    if (mat.packSize && Number(it.quantity) % mat.packSize !== 0)
      E('221', `Material ${nr} ("${it.materialText}") nur in Verpackungseinheiten zu ${mat.packSize} bestellbar (Menge ${Number(it.quantity)})`, 'POITEM', pos);
  });

  return lines;
}

let counter = 4500000123; // laeuft nur im Prozess – Mock-Nummernkreis

function create(request, items, actor) {
  const payload = buildBapiPayload(request, items, { actor });
  const checkLines = runChecks(request, items);
  const firstError = checkLines.find((l) => l.TYPE === 'E');
  if (firstError) {
    // Keine Anlage. Der Aufrufer laesst den Status auf "Freigegeben",
    // damit der Antrag korrigiert und die Anlage wiederholt werden kann.
    return { ok: false, payload, returnTable: finalizeReturn(checkLines), error: firstError.MESSAGE };
  }
  const poNumber = String(counter++);
  const returnTable = finalizeReturn([...checkLines, successLine(poNumber)]);
  // EXPURCHASEORDER = Export-Parameter des echten BAPI mit der neuen Nummer.
  return { ok: true, payload, poNumber, expurchaseorder: poNumber, returnTable };
}

module.exports = { buildBapiPayload, buildPayload: buildBapiPayload, create, runChecks, successLine, finalizeReturn };
