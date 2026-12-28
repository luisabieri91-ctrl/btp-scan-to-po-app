'use strict';
const cds = require('@sap/cds');
const doxMock = require('./mock-dox');
const poMock = require('./mock-po');

module.exports = cds.service.impl(async function () {
  const { PurchaseRequests, PurchaseRequestItems } = this.entities;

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

  // --- F1/F1a/F1c/F2/F3: Upload (PDF oder Foto) + Extraktion (Mock-DOX) ----
  this.on('uploadAndExtract', async (req) => {
    const { requestID, fileName, sourceType, pageCount } = req.data;
    // Foto-Eingang: Bilder wurden clientseitig aufgenommen und werden hier
    // (Mock) in Aufnahmereihenfolge zu einer PDF gemerged (F1c Pfad A),
    // danach laeuft exakt dieselbe Extraktion wie bei einer Upload-PDF.
    const result = doxMock.extract(fileName, { sourceType, pageCount });
    const { header, items: itemsEntity, draftUUID } = await findRequest(requestID);
    await UPDATE(header, requestID).with({
      ...result.header,
      sourceFileName: fileName,
      sourceType: result.sourceType,
      pageCount: result.pages,
      extractionRaw: JSON.stringify(result.raw),
      status: 'Entwurf',
    });
    await DELETE.from(itemsEntity).where({ parent_ID: requestID });
    for (const item of result.items) {
      await INSERT.into(itemsEntity).entries({
        ...item, parent_ID: requestID,
        ...(draftUUID ? { DraftAdministrativeData_DraftUUID: draftUUID } : {}),
      });
    }
    const avg = result.items.reduce((s, i) => s + i.confidence, 0) / result.items.length;
    return {
      extractedFields: Object.keys(result.header).length + result.items.length,
      avgConfidence: Number(avg.toFixed(3)),
      sourceType: result.sourceType,
      pages: result.pages,
      message: result.sourceType === 'Photo'
        ? `Mock-Extraktion abgeschlossen (${result.pages} Foto(s) zu PDF gemerged). Felder mit confidence < 0.80 bitte pruefen.`
        : 'Mock-Extraktion abgeschlossen. Felder mit confidence < 0.80 bitte pruefen.',
    };
  });

  // --- F7: Validierung + Status -------------------------------------------
  this.on('markReviewed', async (req) => {
    const { requestID } = req.data;
    const { request, header, items: itemsEntity } = await findRequest(requestID);
    if (!request) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    const items = await SELECT.from(itemsEntity).where({ parent_ID: requestID });
    const errors = [];
    if (!request.supplierName) errors.push('Lieferant fehlt');
    if (!items.length) errors.push('Keine Positionen');
    for (const it of items) {
      if (!(it.quantity > 0)) errors.push(`Menge <= 0 bei "${it.materialText}"`);
      if (it.unitPrice < 0) errors.push(`Negativer Preis bei "${it.materialText}"`);
      const calc = Number(it.quantity) * Number(it.unitPrice);
      if (Math.abs(calc - Number(it.totalPrice)) > 0.05)
        errors.push(`Summe abweichend bei "${it.materialText}": ${calc} != ${it.totalPrice}`);
    }
    if (request.deliveryDate && new Date(request.deliveryDate) < new Date(new Date().toDateString()))
      errors.push('Lieferdatum in der Vergangenheit');
    if (errors.length) return req.error(400, errors.join('; '));
    await UPDATE(header, requestID).with({ status: 'Geprueft' });
    return 'Geprueft';
  });

  this.on('release', async (req) => {
    const { requestID } = req.data;
    const { request, header } = await findRequest(requestID);
    if (!request) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    if (request.status !== 'Geprueft') return req.error(400, 'Nur gepruefte Antraege freigeben');
    await UPDATE(header, requestID).with({
      status: 'Freigegeben',
      confirmedBy: req.user.id || 'employee (mock)',
    });
    return 'Freigegeben';
  });

  // --- F9/F10/F11: PO anlegen (Mock, idempotent) ---------------------------
  this.on('createPurchaseOrder', async (req) => {
    const { requestID } = req.data;
    const { request, header, items: itemsEntity } = await findRequest(requestID);
    if (!request) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    if (request.poNumber) // F11 Idempotenz
      return { poNumber: request.poNumber, status: request.status, message: 'Bereits angelegt – keine Doppelanlage' };
    if (request.status !== 'Freigegeben') return req.error(400, 'Antrag muss freigegeben sein');
    const items = await SELECT.from(itemsEntity).where({ parent_ID: requestID });
    const result = poMock.create(request, items);
    if (!result.ok) {
      await UPDATE(header, requestID).with({ status: 'Fehler', poError: result.error });
      return { poNumber: null, status: 'Fehler', message: result.error };
    }
    await UPDATE(header, requestID).with({
      status: 'BestellungAngelegt', poNumber: result.poNumber, poError: null,
    });
    return { poNumber: result.poNumber, status: 'BestellungAngelegt', message: 'Mock-PO angelegt (kein echtes S/4-System)' };
  });
});
