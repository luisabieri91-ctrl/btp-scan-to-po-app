'use strict';
const cds = require('@sap/cds');
const doxMock = require('./mock-dox');
const poMock = require('./mock-po');
const mailMock = require('./mock-mail');
const masterdata = require('./mock-masterdata');
const recipientsMock = require('./mock-recipients');
const dossierPdf = require('./pdf-dossier');
const xlsxExport = require('./xlsx-export');

// --- Demo users & segregation of duties ---------------------------------------
// The app runs with mocked auth, so there are no real SAP users.
// Instead, the UI selects one of four demo users; its ID is passed as
// action parameter `userId` and checked here server-side against the role.
// Process (four-eyes principle): Capture -> Review -> Release,
// each of these steps by a different role/person. The release is
// the controlled gate of the chain: after that, EVERY demo user may
// create the purchase order (no buyer exclusivity) – poCreatedBy
// records who it was.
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

// --- Production (BTP): identity from the JWT instead of demo parameter --------
// ONLY active in the production profile (package.json: cds.requires
// [production] with auth kind "xsuaa"). There, only the logged-in
// BTP user counts: ID = login (req.user.id), role = the business role assigned
// to them via role collection (role templates in
// xs-security.json: Erfasser/Pruefer/Freigeber/Einkaeufer). The
// userId parameter of the actions has no effect in the production profile.
// The four-eyes comparisons then run on the real user ID
// (uploadedBy/reviewedBy store it as a string, as before).
// Locally (any other profile), the demo flow stays exactly as before:
// userId parameter + DEMO_USERS. The final assignment of real
// users to role collections happens in the BTP cockpit (account tag,
// see LOCAL_RUN.md section "BTP-Deployment") and is deliberately
// NOT faked here.
const IS_PRODUCTION = (cds.env.profiles || []).includes('production');
const BUSINESS_ROLES = ['Erfasser', 'Pruefer', 'Freigeber', 'Einkaeufer'];

function actorFromJwt(req) {
  const u = req && req.user;
  if (!u || !u.id || u.id === 'anonymous') return null;
  let role = null;
  for (const r of BUSINESS_ROLES) {
    try { if (u.is(r)) { role = r; break; } } catch { /* Role cannot be checked -> no role */ }
  }
  if (!role) return null;
  return { id: String(u.id), name: String(u.id), role };
}

function resolveActor(req, userId) {
  return IS_PRODUCTION ? actorFromJwt(req) : resolveUser(userId);
}

function unknownActorMessage(userId) {
  return IS_PRODUCTION
    ? 'Dem BTP-Login ist keine der vier Geschaeftsrollen (Erfasser/Pruefer/Freigeber/Einkaeufer) zugeordnet. Bitte im BTP-Cockpit eine passende Role Collection zuweisen.'
    : `Unbekannter Demo-Benutzer "${userId || ''}". Bitte im UI einen Demo-Benutzer wählen (USER01–USER04).`;
}

// Checks user + role. On violation: req.reject throws immediately (unlike
// req.error, which only collects errors and would let execution continue
// ) – this guarantees that no step runs through "by accident".
function requireRole(req, userId, role, stepLabel) {
  const user = resolveActor(req, userId);
  if (!user) {
    req.reject(403, unknownActorMessage(userId));
  }
  if (user.role !== role) {
    req.reject(403, `Funktionstrennung: Nur ein Benutzer mit der Rolle "${role}" darf den Schritt "${stepLabel}" ausführen. ` +
      `Aktuell angemeldet: ${user.name} (${user.id}, Rolle ${user.role}).`);
  }
  return user;
}

module.exports = cds.service.impl(async function () {
  const { PurchaseRequests, PurchaseRequestItems, EmailInbox, SourceDocuments, DemoUsers } = this.entities;

  // --- Draft-aware lookup ---------------------------------------------------
  // PurchaseRequests is @odata.draft.enabled: records newly created via POST
  // lie in the draft table until activation, not in the active one.
  // The custom actions must therefore search first in the active entity
  // and fall back to the drafts entity — and execute reads/updates against the
  // table in which the record actually lies (header + items).
  const findRequest = async (requestID) => {
    const active = await SELECT.one.from(PurchaseRequests, requestID);
    if (active) return { request: active, header: PurchaseRequests, items: PurchaseRequestItems, draftUUID: null };
    const draft = await SELECT.one.from(PurchaseRequests.drafts, requestID);
    if (draft) return {
      request: draft, header: PurchaseRequests.drafts, items: PurchaseRequestItems.drafts,
      // Draft items need the DraftUUID of the DraftAdministrativeData of the header
      draftUUID: draft.DraftAdministrativeData_DraftUUID,
    };
    return { request: null, header: PurchaseRequests, items: PurchaseRequestItems, draftUUID: null };
  };

  // --- FE object page: empty purchase order tables instead of 404 -------------
  // The FE object page binds the tables of the purchase order facets via the
  // paths PurchaseRequests(...)/purchaseOrder/items and .../returnLines –
  // even when the purchase order section is hidden via @UI.Hidden (poFacetHidden)
  // : @UI.Hidden in UI5 1.120 only controls visibility,
  // the table bindings load anyway (verified via browser trace;
  // @UI.Hidden on the CollectionFacet as well as on the individual
  // ReferenceFacets does not prevent the requests).
  // If no purchase order exists for the request, the generic
  // handler answers these collection reads via the empty 1:1 navigation with
  // 404 (the read on .../purchaseOrder itself returns 204, $expand
  // returns 200 with null) – and the V4 model shows the
  // error dialog "Not Found" for that.
  // (In the draft context, req.path is accordingly
  // "...PurchaseRequests.drafts/purchaseOrder/..." – the regex covers
  // both variants.)
  // Therefore, a check is made here BEFORE the generic handler: if the read runs
  // via the purchase order navigation AND the addressed request
  // provably has no purchase order (active instance without poNumber, or a
  // draft never yet activated – which cannot have a persisted purchase order
  // ), the correct collection response is the empty set.
  // All other reads (purchase order present, direct access to the
  // entity set, unknown ID on the active entity) run
  // unchanged into the generic handler – incl. its 404 for
  // records that really do not exist. (Reactively catching the 404
  // via try/catch around next() does not work: after the reject of the
  // generic handler, the lookup query in the same request
  // context returns no result anymore – hence the pre-check.)
  this.on('READ', ['PurchaseOrderItems', 'PurchaseOrderReturnLines'], async (req, next) => {
    const viaPoNavigation = /^ScanToPoService\.PurchaseRequests(\.drafts)?\/purchaseOrder\/(items|returnLines)$/.test(req.path || '');
    const key = req.params && req.params[0];
    if (viaPoNavigation && key && key.ID) {
      const active = await SELECT.one.from(PurchaseRequests, key.ID);
      if (active ? !active.poNumber : key.IsActiveEntity === false) return [];
    }
    return next();
  });

  // --- Default values for newly created requests (esp. FE "New Object") -----
  // The Fiori Elements creation starts with almost empty fields; without defaults
  // the request would land in the list without number/date/source. Therefore the
  // server fills empty fields at creation (NEW = draft creation, CREATE = direct
  // creation) and, to be safe, once again at activation (SAVE).
  // ONLY empty fields are filled – user input and the values of the
  // extraction pipeline (upload/photo/e-mail) always win, because they are overwritten
  // after creation via UPDATE or are already in the payload.
  const STORE_BY_PLANT = {
    '1000': 'Filiale Zürich HB (Beispiel)',
    '2000': 'Filiale Winterthur (Beispiel)',
    '3000': 'Filiale Bern Welle (Beispiel)',
    '4000': 'Filiale Luzern (Beispiel)'
  };

  // Next free quote number in format ANG-<year>-<NNNN>: maximum of
  // the current numbers of the year across active requests AND drafts + 1.
  const nextQuoteNumber = async () => {
    const year = new Date().getFullYear();
    const prefix = `ANG-${year}-`;
    let max = 0;
    for (const src of [PurchaseRequests, PurchaseRequests.drafts]) {
      const rows = await SELECT.from(src).columns('quoteNumber')
        .where({ quoteNumber: { like: prefix + '%' } });
      for (const r of rows) {
        const n = parseInt(String(r.quoteNumber).slice(prefix.length), 10);
        if (!isNaN(n) && n > max) max = n;
      }
    }
    return prefix + String(max + 1).padStart(4, '0');
  };

  const applyCreateDefaults = async (data) => {
    if (!data) return;
    if (!data.plant) data.plant = '1000';
    if (!data.storeName && STORE_BY_PLANT[data.plant]) {
      data.storeName = STORE_BY_PLANT[data.plant];
    }
    if (!data.quoteDate) data.quoteDate = new Date().toISOString().slice(0, 10);
    if (!data.sourceType) data.sourceType = 'Manuell';
    if (!data.status) data.status = 'Entwurf';
    if (!data.currency) data.currency = 'CHF';
    if (!data.quoteNumber) data.quoteNumber = await nextQuoteNumber();
  };

  // Note from verification: the events fire at draft creation
  // on the DRAFT entity (PurchaseRequests.drafts), at direct creations
  // and activation on the active entity – therefore the handler is
  // registered for both targets. It is idempotent (only fills empty fields),
  // multiple calls (NEW + CREATE at draft creation) are harmless.
  this.before(['NEW', 'CREATE', 'SAVE'], 'PurchaseRequests', async (req) => {
    await applyCreateDefaults(req.data);
  });
  this.before(['NEW', 'CREATE', 'SAVE'], PurchaseRequests.drafts, async (req) => {
    await applyCreateDefaults(req.data);
  });

  // --- Item PATCH: server remains the authority (inline editing) -------
  // The Freestyle UI saves quantity/price corrections via PATCH on the
  // items (update group "itemChanges", submit via button "Save changes"
  // ). So that the server – not the UI – owns the truth:
  //  1) The item total is recalculated here on every quantity/price change
  //     from quantity x unit price (a totalPrice value sent by the client
  //     is overwritten).
  //  2) On a quantity change, the packaging unit from the
  //     material master is checked – exactly catalogue rule 221 of the BAPI mock
  //     (mock-po.js, same message). If the new quantity violates it,
  //     the PATCH is rejected with 400; in the $batch changeset of the UI
  //     the whole save is thereby rolled back (DB unchanged), the
  //     UI shows the German message and discards the entries.
  //  3) After every item UPDATE, the total amount of the header is
  //     re-summed from the items (header total comes from the server, not
  //     from the UI).
  // Registered for the active entity AND its draft variant, as with
  // the default values above (FE app edits via drafts). Other
  // field changes (e.g. confirmed via confirmItem UPDATE) run
  // through unchanged: without quantity/unitPrice in the payload, neither
  // recalculation nor the packaging check applies.
  const itemIdOf = (req) => {
    if (req.data && req.data.ID) return req.data.ID;
    const params = Array.isArray(req.params) ? req.params : [];
    const last = params[params.length - 1];
    return last && last.ID ? last.ID : null;
  };
  // Packaging unit (catalogue rule 221) as a pure function – shared
  // by the PATCH path (checkItemUpdate) and by the action correctItems.
  // Returns the German error message or null.
  const packSizeError = (item, qty) => {
    if (!item || !item.materialNumber || !Number.isFinite(qty)) return null;
    const mat = masterdata.MATERIALS[item.materialNumber];
    if (mat && mat.packSize && qty % mat.packSize !== 0) {
      return `Material ${item.materialNumber} ("${item.materialText}") nur in Verpackungseinheiten zu ${mat.packSize} bestellbar (Menge ${qty})`;
    }
    return null;
  };
  const checkItemUpdate = async (req, itemsEntity) => {
    if (req.data.quantity === undefined && req.data.unitPrice === undefined) return;
    const itemId = itemIdOf(req);
    const current = itemId
      ? await SELECT.one.from(itemsEntity).where({ ID: itemId })
      : null;
    if (!current) return;
    const qty = req.data.quantity !== undefined ? Number(req.data.quantity) : Number(current.quantity);
    const price = req.data.unitPrice !== undefined ? Number(req.data.unitPrice) : Number(current.unitPrice);
    if (req.data.quantity !== undefined) {
      const err = packSizeError(current, qty);
      if (err) req.reject(400, err);
    }
    if (Number.isFinite(qty) && Number.isFinite(price)) {
      req.data.totalPrice = Math.round(qty * price * 100) / 100;
    }
  };
  const recalcRequestTotal = async (req, itemsEntity, headerEntity) => {
    const itemId = itemIdOf(req);
    const item = itemId
      ? await SELECT.one.from(itemsEntity).where({ ID: itemId })
      : null;
    if (!item || !item.parent_ID) return;
    const rows = await SELECT.from(itemsEntity).where({ parent_ID: item.parent_ID });
    const sum = rows.reduce((s, r) => s + Number(r.totalPrice || 0), 0);
    await UPDATE(headerEntity, item.parent_ID).with({
      totalAmount: Math.round(sum * 100) / 100,
    });
  };
  this.before('UPDATE', PurchaseRequestItems, (req) => checkItemUpdate(req, PurchaseRequestItems));
  this.before('UPDATE', PurchaseRequestItems.drafts, (req) => checkItemUpdate(req, PurchaseRequestItems.drafts));
  // After handlers receive (data, req) – data here is only the number
  // of affected rows; the actual request is in the 2nd argument.
  this.after('UPDATE', PurchaseRequestItems, (data, req) => recalcRequestTotal(req, PurchaseRequestItems, PurchaseRequests));
  this.after('UPDATE', PurchaseRequestItems.drafts, (data, req) => recalcRequestTotal(req, PurchaseRequestItems.drafts, PurchaseRequests.drafts));

  // --- Shared extraction pipeline of all three intake channels ----------
  // PDF upload, photo (captured client-side, merged here into a PDF, F1c)
  // and e-mail import write via the same function into header + items.
  // channel: 'PDF' | 'Photo' | 'Email'; variant: 'retail' | 'bakery'.
  const doExtract = async (requestID, { fileName, channel, pageCount, variant }, user) => {
    const result = doxMock.extract(fileName, {
      variant, photo: channel === 'Photo', pageCount,
    });
    // Number discipline: all amounts/quantities/confidence values are
    // normalised centrally here to real numbers BEFORE they are persisted
    // (safeguard for all intake channels; the mock values
    // are already numeric). The actual NaN error of the display
    // was NOT here, but in the UI: without targetType 'any', the
    // OData V4 model pre-formats decimal values before the custom formatter in the
    // display locale ("1,312.00"), on which Number() fails –
    // fixed in the views (see List.view.xml). If an
    // item total is missing (not a finite value), it is recalculated here from
    // quantity x unit price.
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
      // Supplement the supplier number from the (mock) supplier master,
      // if the extraction provides none (DOX only knows the name).
      supplierId: result.header.supplierId || masterdata.supplierIdFor(result.header.supplierName),
      sourceFileName: fileName,
      sourceType: channel,
      pageCount: result.pages,
      extractionRaw: JSON.stringify(result.raw),
      status: 'Entwurf',
      // NEW flag: every request that arises via an intake channel
      // (upload/photo/e-mail import) is shown in the list as NEW
      // until it is opened in the detail view (markSeen).
      isNew: true,
      // Reset workflow: new extraction = new run through the chain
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

  // --- File guard + original document (Task D) --------------------------------
  // Sanity guard for uploads with real bytes (PDF/photo): whitelist
  // PDF/JPG/PNG via the magic bytes (NOT via the extension – a
  // renamed text file is detected) and size limit 10 MB. This is
  // a type/size check, NOT a virus scan; in production the
  // SAP Malware Scanning Service belongs in front of storage (LOCAL_RUN.md §7).
  // Examples and the e-mail mock send no bytes and are exempt
  // (trusted demo assets).
  const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
  const detectUploadType = (buf) => {
    if (buf.length >= 5 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 && buf[4] === 0x2D) return 'application/pdf'; // %PDF-
    if (buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'image/jpeg'; // FFD8FF
    if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image/png'; // 89504E47
    return null;
  };
  const checkUpload = (fileContent) => {
    let buf;
    try { buf = Buffer.from(fileContent, 'base64'); } catch { buf = Buffer.alloc(0); }
    if (!buf.length) return { ok: false, message: 'Die hochgeladene Datei ist leer oder konnte nicht gelesen werden.' };
    if (buf.length > MAX_UPLOAD_BYTES) {
      return { ok: false, message: `Datei zu gross: Maximal 10 MB sind erlaubt (diese Datei: ${(buf.length / 1024 / 1024).toFixed(1)} MB).` };
    }
    const mime = detectUploadType(buf);
    if (!mime) {
      return { ok: false, message: 'Dateityp nicht erlaubt: Es werden nur PDF, JPG und PNG akzeptiert. Geprüft wird die Datei-Signatur (Magic Bytes), nicht nur die Endung.' };
    }
    return { ok: true, buf, mime };
  };
  // Discard the draft of a rejected upload, so that NO request
  // remains. Runs AFTER the response in its own context
  // (cds.spawn) as raw SQL directly on the DB layer (cds.db), each
  // statement committed individually. Why so cumbersome (all measured via
  // headless/API tests):
  //  - Deleting in the request transaction would undo the req.reject via
  //    rollback.
  //  - A nested this.tx() INSIDE the request transaction
  //    blocks on SQLite (DELETE hung).
  //  - A service tx after the response also hung on the SECOND
  //    write statement; the DB layer with individual commits works.
  // Items/admin data of the extraction do not exist at this
  // point yet (guard runs before extraction); deleted
  // are the draft header, any draft items and the admin row.
  const discardDraft = (requestID, draftUUID) => {
    const attempt = async (n) => {
      try {
        await cds.spawn(async () => {
          await cds.db.run('DELETE FROM ScanToPoService_PurchaseRequestItems_drafts WHERE parent_ID = ?', [requestID]);
          await cds.db.run('DELETE FROM ScanToPoService_PurchaseRequests_drafts WHERE ID = ?', [requestID]);
          if (draftUUID) {
            await cds.db.run('DELETE FROM DRAFT_DraftAdministrativeData WHERE DraftUUID = ?', [draftUUID]);
          }
        });
      } catch (e) {
        if (n < 10) setTimeout(() => { attempt(n + 1); }, 300);
      }
    };
    setTimeout(() => { attempt(0); }, 250);
  };

  // --- F1/F1a: Upload (PDF or photo) + extraction --------------------------
  // Role Erfasser only. Without userId, USER01 (Anna Erfasser) applies.
  this.on('uploadAndExtract', async (req) => {
    const { requestID, fileName, sourceType, pageCount, userId, variant, fileContent } = req.data;
    const user = requireRole(req, userId || 'USER01', 'Erfasser', 'Upload / Extraktion');
    // File guard BEFORE extraction: on rejection, the draft (already
    // created by the UI) is discarded – no request remains.
    let upload = null;
    if (fileContent) {
      upload = checkUpload(fileContent);
      if (!upload.ok) {
        const { draftUUID } = await findRequest(requestID);
        discardDraft(requestID, draftUUID);
        return req.reject(400, upload.message);
      }
    }
    const channel = sourceType === 'Photo' ? 'Photo' : 'PDF';
    // variant selects the sample scenario of the mock DOX ('retail' = default)
    const v = ['retail', 'problems', 'expired', 'opening', 'bakery'].includes(variant) ? variant : 'retail';
    const result = await doExtract(requestID, { fileName, channel, pageCount, variant: v }, user);
    // Draft activation (fix "Request invisible after applying"):
    // The UI creates the request via POST on the draft-enabled entity
    // -> it lies as a DRAFT (IsActiveEntity=false) in the draft table.
    // The list query, however, only returns ACTIVE instances; without
    // activation the extracted request stayed invisible (success
    // message in the UI, but no new row). After completed
    // extraction, the draft is therefore activated here ('SAVE' is the
    // programmatic draft activation of CAP). Identifying feature
    // draft: findRequest returns a draftUUID (for active instances
    // null) – the programmatic READ response does not contain IsActiveEntity
    // as a field. The e-mail import does not need the activation:
    // it INSERTs programmatically and lands directly in the active
    // table.
    const found = await findRequest(requestID);
    if (found.request && found.draftUUID) {
      await this.tx(req).send('SAVE', PurchaseRequests, { ID: requestID, IsActiveEntity: false });
    }
    // Store the original document for the (now active) request (Task D):
    // The detail view links it via the media URL of the service.
    if (upload) {
      await UPSERT.into(SourceDocuments).entries({
        requestID, fileName, mimeType: upload.mime,
        fileSize: upload.buf.length, content: upload.buf,
      });
    }
    return result;
  });

  // --- E-mail intake: read mailbox + import quote -----------------
  this.on('READ', EmailInbox, () => mailMock.list());

  // Role Erfasser only. Creates a new request and runs the attachment
  // through the same pipeline (source = Email). No double import.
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

  // --- Mandatory confirmation of an item with confidence < 0.80 -----------
  // Role Pruefer only.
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

  // --- Inline correction of the items (Freestyle detail) ------------------
  // Saving the inline editing as an action instead of an item PATCH
  // (rationale in the CDS comment on correctItems). The server remains the
  // authority: status gate (only Entwurf), belonging of the items,
  // packaging unit (rule 221, same message as in the PATCH path),
  // item totals and header total are recalculated here. All
  // UPDATEs run in the request transaction – a req.reject rolls
  // the entire correction back (DB unchanged).
  this.on('correctItems', async (req) => {
    const { requestID, corrections } = req.data;
    const { request, header, items: itemsEntity } = await findRequest(requestID);
    if (!request) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    if (request.status !== 'Entwurf')
      return req.error(400, `Positionen können nur im Status "Entwurf" korrigiert werden (aktueller Status: ${request.status}).`);
    const list = Array.isArray(corrections) ? corrections : [];
    for (const c of list) {
      const item = await SELECT.one.from(itemsEntity).where({ ID: c.itemID, parent_ID: requestID });
      if (!item) return req.error(400, `Position ${c.itemID} gehört nicht zu diesem Antrag.`);
      const qty = c.quantity !== undefined && c.quantity !== null ? Number(c.quantity) : Number(item.quantity);
      const price = c.unitPrice !== undefined && c.unitPrice !== null ? Number(c.unitPrice) : Number(item.unitPrice);
      const err = packSizeError(item, qty);
      if (err) return req.reject(400, err);
      const patch = {
        quantity: qty,
        unitPrice: price,
        totalPrice: Math.round(qty * price * 100) / 100,
      };
      if (c.materialText) patch.materialText = String(c.materialText);
      await UPDATE(itemsEntity).set(patch).where({ ID: item.ID, parent_ID: requestID });
    }
    const rows = await SELECT.from(itemsEntity).where({ parent_ID: requestID });
    const sum = rows.reduce((s, r) => s + Number(r.totalPrice || 0), 0);
    const total = Math.round(sum * 100) / 100;
    await UPDATE(header).set({ totalAmount: total }).where({ ID: requestID });
    return `Positionen korrigiert – neuer Gesamtbetrag CHF ${total}`;
  });

  // --- F7: Validation + status -------------------------------------------
  // Role Pruefer only; Erfasser != Pruefer (four-eyes). Blocks as long as
  // items with confidence < 0.80 are not individually confirmed or the
  // totals (items vs. header) do not match.
  // The logic lies in doMarkReviewed, so that the unbound action and the
  // bound Fiori Elements wrapper execute exactly the same code.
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

  // Bound wrapper for Fiori Elements (same logic, ID from the path).
  // Success message via req.info: CAP delivers it in the sap-messages header
  // and Fiori Elements shows it as a message – without it, a
  // successful action click in the FE app stays silent (only refresh).
  this.on('markReviewedBound', 'PurchaseRequests', async (req) => {
    const res = await doMarkReviewed(req, req.params[0].ID, req.data.userId);
    req.info(200, 'Antrag wurde als geprüft markiert.');
    return res;
  });

  // Role Freigeber only; Pruefer != Freigeber (four-eyes).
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

  // Bound wrapper for Fiori Elements (same logic, ID from the path).
  // Success message via req.info (sap-messages) – see markReviewedBound.
  this.on('releaseBound', 'PurchaseRequests', async (req) => {
    const res = await doRelease(req, req.params[0].ID, req.data.userId);
    req.info(200, 'Antrag wurde freigegeben.');
    return res;
  });

  // --- F9/F10/F11: Create PO via BAPI_PO_CREATE1 (mock, idempotent) --------
  // Only precondition: status "Freigegeben". The release is the
  // controlled gate; after that, any demo user may create the purchase order
  // (no more role check) – poCreatedBy is recorded.
  // Response contains the complete BAPI RETURN table (also in the error case,
  // status then stays "Freigegeben").
  // Persist the created purchase order (header + items + RETURN), so that
  // both UIs can read the complete BAPI view at any time via the navigation
  // PurchaseRequests/purchaseOrder – not only in the
  // action result. The delivery date of the item comes from the
  // POSCHEDULE line; the X structures are not persisted (pure
  // transfer flags). Writes directly to the persistence model
  // (scan2po.*), independently of the draft/active tables of the request.
  const persistPurchaseOrder = async (requestID, result, actorId) => {
    const db = cds.entities('scan2po');
    const h = result.payload.POHEADER;
    const schedByItem = {};
    for (const s of result.payload.POSCHEDULE) schedByItem[s.PO_ITEM] = s;
    const poId = cds.utils.uuid();
    await INSERT.into(db.PurchaseOrders).entries({
      ID: poId, request_ID: requestID, poNumber: result.poNumber,
      compCode: h.COMP_CODE, docType: h.DOC_TYPE, vendor: h.VENDOR,
      purchOrg: h.PURCH_ORG, purchGroup: h.PUR_GROUP, pmnttrms: h.PMNTTRMS,
      currency: h.CURRENCY, docDate: h.DOC_DATE, langu: h.LANGU,
      createdBy: h.CREATED_BY || actorId,
    });
    await INSERT.into(db.PurchaseOrderItems).entries(result.payload.POITEM.map((p) => ({
      ID: cds.utils.uuid(), parent_ID: poId,
      poItem: p.PO_ITEM, material: p.MATERIAL, shortText: p.SHORT_TEXT,
      matlGroup: p.MATL_GROUP, plant: p.PLANT, stgeLoc: p.STGE_LOC,
      quantity: p.QUANTITY, orderUnit: p.ORDER_UNIT, netPrice: p.NET_PRICE,
      grPrice: p.GR_PRICE, priceUnit: p.PRICE_UNIT, taxCode: p.TAX_CODE,
      itemCat: p.ITEM_CAT, acctAsscat: p.ACCTASSCAT, preqName: p.PREQ_NAME,
      deliveryDate: (schedByItem[p.PO_ITEM] && schedByItem[p.PO_ITEM].DELIVERY_DATE) || null,
    })));
    await INSERT.into(db.PurchaseOrderReturnLines).entries(result.returnTable.map((l) => ({
      ID: cds.utils.uuid(), parent_ID: poId,
      msgType: l.TYPE, msgId: l.ID, msgNumber: l.NUMBER, message: l.MESSAGE,
      logNo: l.LOG_NO, logMsgNo: l.LOG_MSG_NO,
      messageV1: l.MESSAGE_V1, messageV2: l.MESSAGE_V2,
      messageV3: l.MESSAGE_V3, messageV4: l.MESSAGE_V4,
      parameter: l.PARAMETER, rowNo: l.ROW, fieldName: l.FIELD,
    })));
  };

  const doCreatePurchaseOrder = async (req, requestID, userId) => {
    const user = resolveActor(req, userId);
    if (!user) {
      req.reject(403, unknownActorMessage(userId));
    }
    const { request, header, items: itemsEntity } = await findRequest(requestID);
    if (!request) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    if (request.poNumber) // F11 idempotency
      return {
        poNumber: request.poNumber, EXPURCHASEORDER: request.poNumber,
        status: request.status,
        message: 'Bereits angelegt – keine Doppelanlage',
        payload: null,
        bapiReturn: [{
          TYPE: 'S', ID: 'BAPI', NUMBER: '002',
          MESSAGE: `Bestellung ${request.poNumber} war bereits angelegt – keine Doppelanlage (Idempotenz)`,
          LOG_NO: '', LOG_MSG_NO: '000001',
          MESSAGE_V1: request.poNumber, MESSAGE_V2: '', MESSAGE_V3: '', MESSAGE_V4: '',
          PARAMETER: '', ROW: 0, FIELD: '',
        }],
      };
    if (request.status !== 'Freigegeben')
      return req.error(400, `Bestellung kann erst nach der Freigabe angelegt werden (aktueller Status: ${request.status}). ` +
        'Ablauf: Erfassen → Prüfen → Freigeben → Bestellung anlegen (ab Freigegeben durch jeden Benutzer).');
    const items = await SELECT.from(itemsEntity).where({ parent_ID: requestID });
    const result = poMock.create(request, items, user.id);
    if (!result.ok) {
      // At least one RETURN line of type 'E': no creation. The status deliberately
      // stays "Freigegeben", so that the request can be corrected (items are
      // editable also in status Freigegeben) and creation can be repeated
      // . poError shows the first E message.
      await UPDATE(header, requestID).with({ poError: result.error });
      return {
        poNumber: null, EXPURCHASEORDER: null, status: request.status,
        message: result.error, payload: result.payload, bapiReturn: result.returnTable,
      };
    }
    await UPDATE(header, requestID).with({
      status: 'BestellungAngelegt', poNumber: result.poNumber, poError: null,
      poCreatedBy: user.id, poCreatedAt: new Date().toISOString(),
    });
    await persistPurchaseOrder(requestID, result, user.id);
    const success = result.returnTable.find((l) => l.TYPE === 'S' && l.ID === '06');
    return {
      poNumber: result.poNumber, EXPURCHASEORDER: result.expurchaseorder,
      status: 'BestellungAngelegt',
      message: success ? success.MESSAGE : `Bestellung ${result.poNumber} wurde angelegt.`,
      payload: result.payload, bapiReturn: result.returnTable,
    };
  };

  this.on('createPurchaseOrder', async (req) => doCreatePurchaseOrder(req, req.data.requestID, req.data.userId));

  // Bound wrapper for Fiori Elements (same logic, ID from the path).
  // Success message with the real purchase order number via req.info
  // (sap-messages). The blocked case (RETURN table with E messages)
  // comes back from doCreatePurchaseOrder as a normal result with
  // poNumber = null; for the FE app, this becomes a real
  // error here with the first blocking message, so FE shows an understandable
  // error dialog instead of staying silent. (The Freestyle app continues
  // to use the unbound action with the soft RETURN response.)
  this.on('createPurchaseOrderBound', 'PurchaseRequests', async (req) => {
    const res = await doCreatePurchaseOrder(req, req.params[0].ID, req.data.userId);
    if (res && res.poNumber) {
      req.info(200, res.message && res.message.includes('Bereits angelegt')
        ? res.message
        : `Bestellung ${res.poNumber} wurde angelegt.`);
    } else if (res && res.message) {
      return req.error(400, res.message);
    }
    return res;
  });

  // --- Clear NEW flag (detail view was opened) -------------
  // No role check: pure read confirmation. Idempotent.
  this.on('markSeen', async (req) => {
    const { requestID } = req.data;
    const { request, header } = await findRequest(requestID);
    if (!request) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    if (request.isNew) {
      await UPDATE(header, requestID).with({ isNew: false });
    }
    return 'OK';
  });

  // --- E-mail inquiry (demo outbox) --------------------------------
  // From the Freestyle detail view: reviewer & co. ask an inquiry
  // about the request without leaving the app. No real dispatch – the mail
  // is persisted in the outbox (SentEmails) and is visible in the
  // detail view under "Sent inquiries"; attachments
  // (PDF dossier / Excel) are genuinely generated at send time and stored with the
  // bytes. In production: dispatch via mail service/destination.

  // Selectable recipients: the four demo users (address from the
  // DemoUsers table, fallback from the name) + supplier of the request.
  const buildRecipientOptions = async (request) => {
    const options = [];
    const users = await SELECT.from(DemoUsers).orderBy('userId');
    for (const u of users) {
      options.push({
        recipientKey: u.userId,
        name: u.userName,
        email: u.email || recipientsMock.userEmail(u.userId, u.userName),
      });
    }
    options.push({
      recipientKey: 'SUPPLIER',
      name: recipientsMock.supplierDisplayName(request.supplierName),
      email: recipientsMock.supplierEmail(request.supplierName),
    });
    return options;
  };

  // Everything the dossier PDF and inquiry text need: header,
  // items, triggered checks (exception catalogue, only E/W) and
  // – if present – the persisted purchase order incl. RETURN.
  const loadDossierData = async (requestID) => {
    const { request, items: itemsEntity } = await findRequest(requestID);
    if (!request) return null;
    const items = await SELECT.from(itemsEntity).where({ parent_ID: requestID });
    const checks = poMock.runChecks(request, items)
      .filter((l) => l.TYPE === 'E' || l.TYPE === 'W');
    let po = null;
    if (request.poNumber) {
      const db = cds.entities('scan2po');
      const poRow = await SELECT.one.from(db.PurchaseOrders).where({ request_ID: requestID });
      if (poRow) {
        const returnLines = await SELECT.from(db.PurchaseOrderReturnLines)
          .where({ parent_ID: poRow.ID });
        po = { ...poRow, returnLines };
      }
    }
    return { request, items, checks, po };
  };

  const safeFilePart = (request) =>
    String(request.quoteNumber || request.ID).replace(/[^A-Za-z0-9_-]+/g, '_');

  // Draft for the dialog: subject + pre-filled text with the
  // request data and the triggered errors/warnings; the user
  // adds their question in the dialog.
  this.on('prepareInquiry', async (req) => {
    const { requestID, userId } = req.data;
    const data = await loadDossierData(requestID);
    if (!data) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    const { request, checks } = data;
    const sender = resolveActor(req, userId);
    const subject = `Rückfrage zu Antrag ${request.quoteNumber || requestID} – ${request.supplierName || ''}`;
    const lines = [
      'Guten Tag',
      '',
      'ich habe eine Rückfrage zum folgenden Antrag:',
      '',
      `Antragsnummer: ${request.quoteNumber || requestID}`,
      `Lieferant: ${request.supplierName || '–'}`,
      `Filiale: ${request.plant || ''} – ${request.storeName || ''}`,
      `Betrag: ${request.currency || 'CHF'} ${dossierPdf.chf(request.totalAmount)}`,
      `Status: ${dossierPdf.STATUS_TEXT[request.status] || request.status || '–'}`,
      `Angebotsdatum: ${dossierPdf.fmtDate(request.quoteDate)}`,
    ];
    if (checks.length) {
      lines.push('', 'Bei der Prüfung sind folgende Punkte aufgefallen:');
      for (const l of checks) {
        lines.push(`- [${l.TYPE === 'E' ? 'Fehler' : 'Warnung'} ${l.NUMBER}] ${l.MESSAGE}`);
      }
    }
    lines.push('', 'Meine Frage dazu:', '', '');
    if (sender) lines.push('Mit freundlichen Grüssen', sender.name);
    return {
      subject,
      body: lines.join('\n'),
      recipients: await buildRecipientOptions(request),
    };
  });

  // Send = validate, create attachments, store mail in the outbox.
  // No role check (an inquiry is not a workflow step),
  // but the sender must be a known demo user.
  this.on('sendInquiry', async (req) => {
    const { requestID, userId, recipientKeys, extraRecipients, subject, body, attachPdf, attachExcel } = req.data;
    const sender = resolveActor(req, userId);
    if (!sender) req.reject(403, unknownActorMessage(userId));
    const data = await loadDossierData(requestID);
    if (!data) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    const { request } = data;
    const keys = Array.isArray(recipientKeys) ? recipientKeys : [];
    const extrasRaw = Array.isArray(extraRecipients) ? extraRecipients : [];
    if (!keys.length && !extrasRaw.length)
      return req.error(400, 'Bitte mindestens einen Empfänger wählen.');
    if (!subject || !String(subject).trim())
      return req.error(400, 'Bitte einen Betreff angeben.');
    if (!body || !String(body).trim())
      return req.error(400, 'Die Nachricht darf nicht leer sein.');
    const options = await buildRecipientOptions(request);
    const chosen = options.filter((o) => keys.includes(o.recipientKey))
      .map((o) => ({ display: `${o.name} <${o.email}>` }));
    // Freely entered additional recipients (Fiori Elements dialog):
    // Name optional, e-mail mandatory + simple format check. No
    // real dispatch – the mail lands in the outbox like all others.
    const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
    for (const e of extrasRaw) {
      const email = String((e && e.email) || '').trim();
      if (!EMAIL_RE.test(email))
        return req.error(400, `Ungültige E-Mail-Adresse: ${email || '(leer)'}.`);
      const name = String((e && e.name) || '').trim();
      chosen.push({ display: name ? `${name} <${email}>` : email });
    }
    if (!chosen.length)
      return req.error(400, 'Kein gültiger Empfänger gewählt.');

    // Genuinely generate attachments (same generation as the export button).
    const attachments = [];
    if (attachPdf) {
      const buf = await dossierPdf.buildDossierPdf(data);
      attachments.push({
        fileName: `Antragsdossier_${safeFilePart(request)}.pdf`,
        mimeType: 'application/pdf', content: buf,
      });
    }
    if (attachExcel) {
      const buf = await xlsxExport.buildRequestXlsx(data);
      attachments.push({
        fileName: `Antrag_${safeFilePart(request)}.xlsx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        content: buf,
      });
    }

    const db = cds.entities('scan2po');
    const sentId = cds.utils.uuid();
    await INSERT.into(db.SentEmails).entries({
      ID: sentId,
      request_ID: requestID,
      recipients: chosen.map((o) => o.display).join(', '),
      subject: String(subject).trim(),
      body: String(body),
      senderId: sender.id,
      senderName: sender.name,
      sentAt: new Date().toISOString(),
      attachmentNames: attachments.map((a) => a.fileName).join(', ') || null,
    });
    for (const a of attachments) {
      await INSERT.into(db.SentEmailAttachments).entries({
        ID: cds.utils.uuid(), email_ID: sentId,
        fileName: a.fileName, mimeType: a.mimeType,
        fileSize: a.content.length, content: a.content,
      });
    }
    return `E-Mail an ${chosen.length} Empfänger gesendet (Demo-Postausgang)` +
      (attachments.length ? `, mit ${attachments.length} Anhang/Anhängen.` : '.');
  });

  // Standalone export of the same dossier generation (button in the
  // detail view): PDF as Base64, the browser triggers the download.
  this.on('exportRequestPdf', async (req) => {
    const { requestID } = req.data;
    const data = await loadDossierData(requestID);
    if (!data) return req.error(404, `PurchaseRequest ${requestID} nicht gefunden`);
    const buf = await dossierPdf.buildDossierPdf(data);
    return {
      fileName: `Antragsdossier_${safeFilePart(data.request)}.pdf`,
      contentType: 'application/pdf',
      base64: buf.toString('base64'),
    };
  });
});
