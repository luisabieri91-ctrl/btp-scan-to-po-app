'use strict';
/**
 * Mock fuer die Bestellanlage per BAPI_PO_CREATE1 (S/4HANA).
 * Der Mock nimmt eine BAPI-foermige Payload entgegen (POHEADER / POITEM)
 * und liefert – wie das echte BAPI – eine RETURN-Tabelle. Vor der Anlage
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

// BAPI_PO_CREATE1-aehnliche Payload aufbauen
function buildBapiPayload(request, items) {
  return {
    POHEADER: {
      COMP_CODE: '1000',                              // Buchungskreis (Dummy)
      DOC_TYPE: 'NB',                                 // Normalbestellung
      VENDOR: request.supplierId || '100099',         // ohne Stammdaten: Demo-Kreditor
      PURCH_ORG: '1000',                              // Einkaufsorganisation
      PUR_GROUP: 'F01',                               // Einkaeufergruppe Filialbedarf
      CURRENCY: request.currency || 'CHF',
    },
    POITEM: items.map((it, idx) => ({
      PO_ITEM: String((idx + 1) * 10).padStart(5, '0'), // 00010, 00020, ...
      SHORT_TEXT: it.materialText,
      MATERIAL: it.materialNumber || '',              // leer = Freitextposition
      MATL_GROUP: it.materialGroup || 'FILIALBEDARF',
      PLANT: request.plant || '1000',                 // Filiale (Werk)
      STGE_LOC: '0001',                               // Lagerort der Filiale
      QUANTITY: Number(it.quantity),
      ORDER_UNIT: it.unit || 'ST',
      NET_PRICE: Number(it.unitPrice),
      PRICE_UNIT: 1,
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
 * Ausnahmen-Katalog: gibt alle zutreffenden RETURN-Zeilen zurueck
 * (Kopf-Pruefungen zuerst, dann Positionen). Nummern sind Mock-Werte.
 */
function runChecks(request, items) {
  const lines = [];
  const E = (number, message) => lines.push({ TYPE: 'E', ID: 'ME', NUMBER: number, MESSAGE: message });
  const W = (number, message) => lines.push({ TYPE: 'W', ID: 'ME', NUMBER: number, MESSAGE: message });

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
      E('217', `Position ${pos} ohne Materialnummer ("${it.materialText}") — Materialstamm prüfen (Freitextposition)`);
      return;
    }
    const mat = md.MATERIALS[nr];
    // 8) Material nicht im Materialstamm
    if (!mat) {
      E('218', `Material ${nr} ("${it.materialText}") nicht im Materialstamm gefunden`);
      return;
    }
    // 9) Material fuer die Filiale nicht gelistet
    // 12) Saisonale Listung (z. B. Weihnachtsbaum nur 01.11.–31.12.):
    //     geprueft wird gegen den Liefertermin des Antrags.
    if (mat.seasonal) {
      if (!mat.seasonal.plants.includes(plant)) {
        E('219', `Material ${nr} ("${it.materialText}") für Filiale ${plant} (${shortName(plantInfo ? plantInfo.name : '')}) nicht gelistet`);
        return;
      }
      const ref = request.deliveryDate ? new Date(request.deliveryDate) : new Date();
      const mdNum = (ref.getUTCMonth() + 1) * 100 + ref.getUTCDate();
      if (mdNum < 1101 || mdNum > 1231) {
        E('222', `Material ${nr} ("${it.materialText}") nur saisonal gelistet (01.11.–31.12.) — Liefertermin ${fmtDate(request.deliveryDate)} ausserhalb des Listungszeitraums`);
        return;
      }
      // innerhalb der Saison: Listung ok, weitere Pruefungen laufen weiter
    } else if (!mat.listedIn.includes(plant)) {
      E('219', `Material ${nr} ("${it.materialText}") für Filiale ${plant} (${shortName(plantInfo ? plantInfo.name : '')}) nicht gelistet`);
      return;
    }
    // 10) Preisabweichung gegenueber Vertragspreis > 10 % -> nur Warnung
    if (mat.contractPrice > 0) {
      const dev = ((Number(it.unitPrice) - mat.contractPrice) / mat.contractPrice) * 100;
      if (dev > 10)
        W('220', `Preisabweichung bei "${it.materialText}": Angebotspreis ${chf(it.unitPrice)} liegt ${dev.toFixed(0)} % über Vertragspreis ${chf(mat.contractPrice)}`);
    }
    // 14) MwSt-Satz: Lebensmittel in der Schweiz 2.6 % (statt 8.1 %) -> Warnung
    if (mat.food && it.vatRate != null && Math.abs(Number(it.vatRate) - 2.6) > 0.01)
      W('225', `MwSt-Satz prüfen: Lebensmittel 2.6 % erwartet (Position "${it.materialText}" mit ${Number(it.vatRate).toFixed(1)} % erfasst)`);
    // 11) Verpackungseinheit verletzt
    if (mat.packSize && Number(it.quantity) % mat.packSize !== 0)
      E('221', `Material ${nr} ("${it.materialText}") nur in Verpackungseinheiten zu ${mat.packSize} bestellbar (Menge ${Number(it.quantity)})`);
  });

  return lines;
}

let counter = 4500000123; // laeuft nur im Prozess – Mock-Nummernkreis

function create(request, items) {
  const payload = buildBapiPayload(request, items);
  const returnTable = runChecks(request, items);
  const firstError = returnTable.find((l) => l.TYPE === 'E');
  if (firstError) {
    // Keine Anlage. Der Aufrufer laesst den Status auf "Freigegeben",
    // damit der Antrag korrigiert und die Anlage wiederholt werden kann.
    return { ok: false, payload, returnTable, error: firstError.MESSAGE };
  }
  const poNumber = String(counter++);
  returnTable.push({
    TYPE: 'S', ID: 'BAPI', NUMBER: '001',
    MESSAGE: `Bestellung ${poNumber} erfolgreich angelegt (BAPI_PO_CREATE1, Mock)`,
  });
  return { ok: true, payload, poNumber, returnTable };
}

module.exports = { buildBapiPayload, buildPayload: buildBapiPayload, create, runChecks };
