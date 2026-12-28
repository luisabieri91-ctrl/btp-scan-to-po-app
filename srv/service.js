'use strict';
const cds = require('@sap/cds');
const doxMock = require('./mock-dox');
const poMock = require('./mock-po');
const mailMock = require('./mock-mail');
const masterdata = require('./mock-masterdata');

// --- Demo-Benutzer & Funktionstrennung (Segregation of Duties) ---------------
// Die App laeuft mit Mocked Auth, es gibt also keine echten SAP-Benutzer.
// Stattdessen waehlt das UI einen von vier Demo-Benutzern; seine ID wird als
// Aktions-Parameter `userId` mitgegeben und hier serverseitig gegen die Rolle
// geprueft. Ablauf (Vier-Augen-Prinzip): Erfassen -> Pruefen -> Freigeben,
// jeder dieser Schritte durch eine andere Rolle/Person. Die Freigabe ist
// das kontrollierte Gate der Kette: danach darf JEDER Demo-Benutzer die
// Bestellung anlegen (keine Einkäufer-Exklusivität) – poCreatedBy
// protokolliert, wer es war.
const DEMO_USERS = {
  USER01: { name: 'Anna Erfasser', role: 'Erfasser' },
  USER02: { name: 'Peter Prüfer', role: 'Pruefer' },
  USER03: { name: 'Laura Freigeber', role: 'Freigeber' },
  USER04: { name: 'Karl Einkäufer', role: 'Einkaeufer' },
};

function resolveUser(userId) {
  const u = DEMO_USERS[userId];
  return u ? { id: userId, name: u.name, role: u.role } : null;
}

// Prueft Benutzer + Rolle. Bei Verletzung: req.reject wirft sofort (anders
// als req.error, das Fehler nur sammelt und die Ausfuehrung weiterlaufen
// liesse) – so wird garantiert, dass kein Schritt "aus Versehen" durchlaeuft.
function requireRole(req, userId, role, stepLabel) {
  const user = resolveUser(userId);
  if (!user) {
    req.reject(403, `Unbekannter Demo-Benutzer "${userId || ''}". Bitte im UI einen Demo-Benutzer wählen (USER01–USER04).`);
  }
  if (user.role !== role) {
    req.reject(403, `Funktionstrennung: Nur ein Benutzer mit der Rolle "${role}" darf den Schritt "${stepLabel}" ausführen. ` +
      `Aktuell angemeldet: ${user.name} (${user.id}, Rolle ${user.role}).`);
  }
  return user;
}

module.exports = cds.service.impl(async function () {
  const { PurchaseRequests, PurchaseRequestItems, EmailInbox } = this.entities;

  // --- Draft-aware Lookup ---------------------------------------------------
  // PurchaseRequests ist @odata.draft.enabled: per POST neu angelegte Saetze
  // liegen bis zur Aktivierung in der Draft-Tabelle, nicht in der aktiven.
  // Die Custom Actions muessen daher zuerst in der aktiven Entitaet suchen
  // und auf die Drafts-Entitaet zurueckfallen — und Reads/Updates gegen die
  // Tabelle ausfuehren, in der der Satz tatsaechlich liegt (Kopf + Positionen).
  const findRequest = async (requestID) => {
    const active = await SELECT.one.from(PurchaseRequests, requestID);
    if (active) return { request: active, header: PurchaseRequests, items: PurchaseRequestItems, draftUUID: null };
    const draft = await SELECT.one.from(PurchaseRequests.drafts, requestID);
    if (draft) return {
      request: draft, header: PurchaseRequests.drafts, items: PurchaseRequestItems.drafts,
      // Draft-Positionen brauchen die DraftUUID der DraftAdministrativeData des Kopfs
      draftUUID: draft.DraftAdministrativeData_DraftUUID,
    };
    return { request: null, header: PurchaseRequests, items: PurchaseRequestItems, draftUUID: null };
  };

  // --- Gemeinsame Extraktions-Pipeline aller drei Eingangskanaele ----------
  // PDF-Upload, Foto (clientseitig aufgenommen, hier zu PDF gemerged, F1c)
  // und E-Mail-Import schreiben ueber dieselbe Funktion in Kopf + Positionen.
  // channel: 'PDF' | 'Photo' | 'Email'; variant: 'retail' | 'bakery'.
  const doExtract = async (requestID, { fileName, channel, pageCount, variant }, user) => {
    const result = doxMock.extract(fileName, {
      variant, photo: channel === 'Photo', pageCount,
    });
    // Zahlen-Disziplin: Alle Betraege/Mengen/Konfidenzen werden hier
    // zentral auf echte Zahlen normalisiert, BEVOR sie persistiert
    // werden (Absicherung fuer alle Eingangskanaele; die Mock-Werte
    // sind bereits numerisch). Der tatsaechliche NaN-Fehler der Anzeige
    // lag NICHT hier, sondern im UI: Ohne targetType 'any' formatiert
    // das OData-V4-Modell Decimal-Werte vor dem Custom-Formatter im
    // Anzeige-Locale vor ("1,312.00"), woran Number() scheitert –
    // behoben in den Views (siehe List.view.xml). Faellt eine
    // Positionssumme aus (kein endlicher Wert), wird sie hier aus
    // Menge x Einzelpreis nachgerechnet.
    const numOr = (v, fallback) => {
      if (v === null || v === undefined || v === '') return fallback;
      const n = Number(v);
      return Number.isFinite(n) ? n : fallback;
    };
    result.header.totalAmount = numOr(result.header.totalAmount, 0);
    for (const item of result.items) {
      item.quantity = numOr(item.quantity, 0);
      item.unitPrice = numOr(item.unitPrice, 0);
      item.totalPrice = numOr(item.totalPrice,
        Math.round(item.quantity * item.unitPrice * 100) / 100);
      item.confidence = numOr(item.confidence, null);
    }
    const { header, items: itemsEntity, draftUUID } = await findRequest(requestID);
    await UPDATE(header, requestID).with({
      ...result.header,
      // Lieferantennummer aus dem (Mock-)Lieferantenstamm ergaenzen,
      // wenn die Extraktion keine liefert (DOX kennt nur den Namen).
      supplierId: result.header.supplierId || masterdata.supplierIdFor(result.header.supplierName),
      sourceFileName: fileName,
      sourceType: channel,
      pageCount: result.pages,
      extractionRaw: JSON.stringify(result.raw),
      status: 'Entwurf',
      // NEU-Markierung: jeder Antrag, der ueber einen Eingangskanal
      // (Upload/Foto/E-Mail-Import) entsteht, wird in der Liste als NEU
      // gezeigt, bis er in der Detailansicht geoeffnet wird (markSeen).
      isNew: true,
      // Workflow zuruecksetzen: neue Extraktion = neuer Durchlauf der Kette
      uploadedBy: user.id, uploadedAt: new Date().toISOString(),
      reviewedBy: null, reviewedAt: null,
      releasedBy: null, releasedAt: null,
      poCreatedBy: null, poCreatedAt: null,
      poNumber: null, poError: null,
    });
    await DELETE.from(itemsEntity).where({ parent_ID: requestID });
    for (const item of result.items) {
      await INSERT.into(itemsEntity).entries({
        ...item, parent_ID: requestID, confirmed: false,
        ...(draftUUID ? { DraftAdministrativeData_DraftUUID: draftUUID } : {}),
      });
    }
    const avg = result.items.reduce((s, i) => s + i.confidence, 0) / result.items.length;
    return {
      extractedFields: Object.keys(result.header).length + result.items.length,
      avgConfidence: Number(avg.toFixed(3)),
      sourceType: channel,
      pages: result.pages,
      message: channel === 'Photo'
        ? `Mock-Extraktion abgeschlossen (${result.pages} Foto(s) zu PDF gemerged). Positionen mit Confidence < 0.80 muss der Prüfer einzeln bestätigen.`
        : 'Mock-Extraktion abgeschlossen. Positionen mit Confidence < 0.80 muss der Prüfer einzeln bestätigen.',
    };
  };

  // --- F1/F1a: Upload (PDF oder Foto) + Extraktion --------------------------
  // Nur Rolle Erfasser. Ohne userId gilt USER01 (Anna Erfasser).
  this.on('uploadAndExtract', async (req) => {
    const { requestID, fileName, sourceType, pageCount, userId, variant } = req.data;
    const user = requireRole(req, userId || 'USER01', 'Erfasser', 'Upload / Extraktion');
    const channel = sourceType === 'Photo' ? 'Photo' : 'PDF';
    // variant waehlt das Beispiel-Szenario des Mock-DOX ('retail' = Standard)
    const v = ['retail', 'problems', 'expired', 'opening', 'bakery'].includes(variant) ? variant : 'retail';
    const result = await doExtract(requestID, { fileName, channel, pageCount, variant: v }, user);
    // Draft-Aktivierung (Fix "Antrag nach Uebernehmen unsichtbar"):
    // Das UI legt den Antrag per POST auf der draft-faehigen Entitaet an
    // -> er liegt als DRAFT (IsActiveEntity=false) in der Draft-Tabelle.
    // Die Listen-Query liefert aber nur AKTIVE Instanzen; ohne
    // Aktivierung blieb der extrahierte Antrag unsichtbar (Erfolgs-
    // meldung im UI, aber keine neue Zeile). Nach abgeschlossener
    // Extraktion wird der Draft daher hier aktiviert ('SAVE' ist die
    // programmatische Draft-Aktivierung von CAP). Erkennungsmerkmal
    // Draft: findRequest liefert eine draftUUID (bei aktiven Instanzen
    // null) – die programmatische READ-Antwort enthaelt IsActiveEntity
    // nicht als Feld. Der E-Mail-Import braucht die Aktivierung nicht:
    // er INSERTet programmatisch und landet direkt in der aktiven
    // Tabelle.
    const found = await findRequest(requestID);
    if (found.request && found.draftUUID) {
      await this.tx(req).send('SAVE', PurchaseRequests, { ID: requestID, IsActiveEntity: false });
    }
    return result;
  });

  // --- E-Mail-Eingang: Postfach lesen + Angebot importieren -----------------
  this.on('READ', EmailInbox, () => mailMock.list());

  // Nur Rolle Erfasser. Legt einen neuen Antrag an und laesst den Anhang
  // durch dieselbe Pipeline laufen (Quelle = Email). Kein Doppelimport.
  this.on('importEmail', async (req) => {
    const { emailId, userId } = req.data;
    const user = requireRole(req, userId || 'USER01', 'Erfasser', 'E-Mail importieren');
    const mail = mailMock.get(emailId);
    if (!mail) return req.error(404, `E-Mail ${emailId} nicht im Postfach gefunden`);
    if (!mail.hasQuote)
      return req.error(400, `Die E-Mail "${mail.subject}" enthält kein Angebot und kann nicht importiert werden.`);
    if (mailMock.isImported(emailId))
      return req.error(409, `Diese E-Mail wurde bereits importiert (Antrag ${mailMock.importedRequestID(emailId)}). Es wird kein Duplikat angelegt.`);
    const requestID = cds.utils.uuid();
    await INSERT.into(PurchaseRequests).entries({ ID: requestID, status: 'Entwurf' });
    await doExtract(requestID, {
      fileName: mail.attachmentName, channel: 'Email', pageCount: 1, variant: mail.variant,
    }, user);
    mailMock.markImported(emailId, requestID);
    return {
      requestID,
      message: `Angebot aus E-Mail importiert (Quelle: E-Mail, Anhang: ${mail.attachmentName}). Extraktion (Mock) abgeschlossen.`,
    };
  });

  // --- Pflicht-Bestaetigung einer Position mit Confidence < 0.80 -----------
  // Nur Rolle Pruefer.
  this.on('confirmItem', async (req) => {
    const { requestID, itemID, userId } = req.data;
    requireRole(req, userId, 'Pruefer', 'Position bestätigen');
    const { request, items: itemsEntity } = await findRequest(requestID);
    if (!request) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    const item = await SELECT.one.from(itemsEntity).where({ ID: itemID, parent_ID: requestID });
    if (!item) return req.error(404, `Position ${itemID} nicht gefunden`);
    await UPDATE(itemsEntity).set({ confirmed: true }).where({ ID: itemID, parent_ID: requestID });
    return 'Bestaetigt';
  });

  // --- F7: Validierung + Status -------------------------------------------
  // Nur Rolle Pruefer; Erfasser != Pruefer (Vier-Augen). Blockiert, solange
  // Positionen mit Confidence < 0.80 nicht einzeln bestaetigt sind oder die
  // Summen (Positionen vs. Kopf) nicht uebereinstimmen.
  // Die Logik liegt in doMarkReviewed, damit die ungebundene Aktion und der
  // gebundene Fiori-Elements-Wrapper exakt denselben Code ausfuehren.
  const doMarkReviewed = async (req, requestID, userId) => {
    const user = requireRole(req, userId, 'Pruefer', 'Als geprüft markieren');
    const { request, header, items: itemsEntity } = await findRequest(requestID);
    if (!request) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    if (request.uploadedBy && request.uploadedBy === user.id)
      req.reject(403, `Vier-Augen-Prinzip: ${user.name} (${user.id}) hat den Antrag erfasst und darf ihn nicht selbst prüfen.`);
    if (request.status !== 'Entwurf')
      return req.error(400, `Nur Anträge im Status "Entwurf" können als geprüft markiert werden (aktueller Status: ${request.status}).`);
    const items = await SELECT.from(itemsEntity).where({ parent_ID: requestID });
    const errors = [];
    if (!request.supplierName) errors.push('Lieferant fehlt');
    if (!items.length) errors.push('Keine Positionen');
    for (const it of items) {
      if (!(it.quantity > 0)) errors.push(`Menge <= 0 bei "${it.materialText}"`);
      if (it.unitPrice < 0) errors.push(`Negativer Preis bei "${it.materialText}"`);
      const calc = Number(it.quantity) * Number(it.unitPrice);
      if (Math.abs(calc - Number(it.totalPrice)) > 0.05)
        errors.push(`Positionssumme abweichend bei "${it.materialText}": Menge × Einzelpreis = ${calc.toFixed(2)}, Positionssumme = ${Number(it.totalPrice).toFixed(2)}`);
    }
    const unconfirmed = items.filter((i) => i.confidence != null && Number(i.confidence) < 0.8 && !i.confirmed);
    if (unconfirmed.length)
      errors.push(`Nicht bestätigte Positionen mit Confidence < 0.80: ${unconfirmed.map((i) => `"${i.materialText}" (${Number(i.confidence).toFixed(2)})`).join(', ')}. ` +
        'Bitte jede dieser Positionen einzeln bestätigen (Rolle Prüfer).');
    if (items.length && request.totalAmount != null) {
      const sum = items.reduce((s, i) => s + Number(i.totalPrice), 0);
      if (Math.abs(sum - Number(request.totalAmount)) > 0.05)
        errors.push(`Positionssumme CHF ${sum.toFixed(2)} stimmt nicht mit dem Gesamtbetrag CHF ${Number(request.totalAmount).toFixed(2)} überein. Bitte Werte korrigieren.`);
    }
    if (request.deliveryDate && new Date(request.deliveryDate) < new Date(new Date().toDateString()))
      errors.push('Lieferdatum in der Vergangenheit');
    if (errors.length) return req.error(400, errors.join('; '));
    await UPDATE(header, requestID).with({
      status: 'Geprueft', reviewedBy: user.id, reviewedAt: new Date().toISOString(),
    });
    return 'Geprueft';
  };

  this.on('markReviewed', async (req) => doMarkReviewed(req, req.data.requestID, req.data.userId));

  // Gebundener Wrapper fuer Fiori Elements (gleiche Logik, ID aus dem Pfad).
  this.on('markReviewedBound', 'PurchaseRequests', async (req) =>
    doMarkReviewed(req, req.params[0].ID, req.data.userId));

  // Nur Rolle Freigeber; Pruefer != Freigeber (Vier-Augen).
  const doRelease = async (req, requestID, userId) => {
    const user = requireRole(req, userId, 'Freigeber', 'Freigeben');
    const { request, header } = await findRequest(requestID);
    if (!request) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    if (request.reviewedBy && request.reviewedBy === user.id)
      req.reject(403, `Vier-Augen-Prinzip: ${user.name} (${user.id}) hat den Antrag geprüft und darf ihn nicht selbst freigeben.`);
    if (request.status !== 'Geprueft') return req.error(400, 'Nur gepruefte Antraege freigeben');
    await UPDATE(header, requestID).with({
      status: 'Freigegeben',
      releasedBy: user.id, releasedAt: new Date().toISOString(),
      confirmedBy: user.id,
    });
    return 'Freigegeben';
  };

  this.on('release', async (req) => doRelease(req, req.data.requestID, req.data.userId));

  // Gebundener Wrapper fuer Fiori Elements (gleiche Logik, ID aus dem Pfad).
  this.on('releaseBound', 'PurchaseRequests', async (req) =>
    doRelease(req, req.params[0].ID, req.data.userId));

  // --- F9/F10/F11: PO anlegen per BAPI_PO_CREATE1 (Mock, idempotent) --------
  // Einzige Vorbedingung: Status "Freigegeben". Die Freigabe ist das
  // kontrollierte Gate; danach darf jeder Demo-Benutzer die Bestellung
  // anlegen (keine Rollenprüfung mehr) – aufgezeichnet wird poCreatedBy.
  // Antwort enthaelt die komplette BAPI-RETURN-Tabelle (auch im Fehlerfall,
  // Status bleibt dann "Freigegeben").
  const doCreatePurchaseOrder = async (req, requestID, userId) => {
    const user = resolveUser(userId);
    if (!user) {
      req.reject(403, `Unbekannter Demo-Benutzer "${userId || ''}". Bitte im UI einen Demo-Benutzer wählen (USER01–USER04).`);
    }
    const { request, header, items: itemsEntity } = await findRequest(requestID);
    if (!request) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    if (request.poNumber) // F11 Idempotenz
      return {
        poNumber: request.poNumber, status: request.status,
        message: 'Bereits angelegt – keine Doppelanlage',
        bapiReturn: [{
          TYPE: 'S', ID: 'BAPI', NUMBER: '002',
          MESSAGE: `Bestellung ${request.poNumber} war bereits angelegt – keine Doppelanlage (Idempotenz)`,
        }],
      };
    if (request.status !== 'Freigegeben')
      return req.error(400, `Bestellung kann erst nach der Freigabe angelegt werden (aktueller Status: ${request.status}). ` +
        'Ablauf: Erfassen → Prüfen → Freigeben → Bestellung anlegen (ab Freigegeben durch jeden Benutzer).');
    const items = await SELECT.from(itemsEntity).where({ parent_ID: requestID });
    const result = poMock.create(request, items);
    if (!result.ok) {
      // Mindestens eine RETURN-Zeile Typ 'E': keine Anlage. Der Status bleibt
      // bewusst "Freigegeben", damit der Antrag korrigiert (Positionen sind
      // auch im Status Freigegeben editierbar) und die Anlage wiederholt
      // werden kann. poError zeigt die erste E-Meldung.
      await UPDATE(header, requestID).with({ poError: result.error });
      return { poNumber: null, status: request.status, message: result.error, bapiReturn: result.returnTable };
    }
    await UPDATE(header, requestID).with({
      status: 'BestellungAngelegt', poNumber: result.poNumber, poError: null,
      poCreatedBy: user.id, poCreatedAt: new Date().toISOString(),
    });
    return {
      poNumber: result.poNumber, status: 'BestellungAngelegt',
      message: result.returnTable[0].MESSAGE, bapiReturn: result.returnTable,
    };
  };

  this.on('createPurchaseOrder', async (req) => doCreatePurchaseOrder(req, req.data.requestID, req.data.userId));

  // Gebundener Wrapper fuer Fiori Elements (gleiche Logik, ID aus dem Pfad).
  this.on('createPurchaseOrderBound', 'PurchaseRequests', async (req) =>
    doCreatePurchaseOrder(req, req.params[0].ID, req.data.userId));

  // --- NEU-Markierung loeschen (Detailansicht wurde geoeffnet) -------------
  // Keine Rollenpruefung: reine Lesebestaetigung. Idempotent.
  this.on('markSeen', async (req) => {
    const { requestID } = req.data;
    const { request, header } = await findRequest(requestID);
    if (!request) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    if (request.isNew) {
      await UPDATE(header, requestID).with({ isNew: false });
    }
    return 'OK';
  });
});
