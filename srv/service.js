'use strict';
const cds = require('@sap/cds');
const doxMock = require('./mock-dox');
const poMock = require('./mock-po');
const mailMock = require('./mock-mail');
const masterdata = require('./mock-masterdata');
const recipientsMock = require('./mock-recipients');
const dossierPdf = require('./pdf-dossier');
const xlsxExport = require('./xlsx-export');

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

// --- Produktion (BTP): Identitaet aus dem JWT statt Demo-Parameter -----------
// AUSSCHLIESSLICH im production-Profil aktiv (package.json: cds.requires
// [production] mit auth kind "xsuaa"). Dort zaehlt nur der eingeloggte
// BTP-Benutzer: ID = Login (req.user.id), Rolle = die ihm per Role
// Collection zugeordnete Geschaeftsrolle (Role Templates in
// xs-security.json: Erfasser/Pruefer/Freigeber/Einkaeufer). Der
// userId-Parameter der Aktionen ist im production-Profil wirkungslos.
// Die Vier-Augen-Vergleiche laufen dann ueber die echte Benutzer-ID
// (uploadedBy/reviewedBy speichern sie wie bisher als String).
// Lokal (jedes andere Profil) bleibt der Demo-Flow exakt wie bisher:
// userId-Parameter + DEMO_USERS. Die endgueltige Zuordnung realer
// Benutzer zu Role Collections passiert im BTP-Cockpit (Account-Tag,
// siehe LOCAL_RUN.md Abschnitt "BTP-Deployment") und ist hier bewusst
// NICHT vorgetaeuscht.
const IS_PRODUCTION = (cds.env.profiles || []).includes('production');
const BUSINESS_ROLES = ['Erfasser', 'Pruefer', 'Freigeber', 'Einkaeufer'];

function actorFromJwt(req) {
  const u = req && req.user;
  if (!u || !u.id || u.id === 'anonymous') return null;
  let role = null;
  for (const r of BUSINESS_ROLES) {
    try { if (u.is(r)) { role = r; break; } } catch { /* Rolle nicht pruefbar -> keine Rolle */ }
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

// Prueft Benutzer + Rolle. Bei Verletzung: req.reject wirft sofort (anders
// als req.error, das Fehler nur sammelt und die Ausfuehrung weiterlaufen
// liesse) – so wird garantiert, dass kein Schritt "aus Versehen" durchlaeuft.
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

  // --- FE-Object-Page: leere Bestell-Tabellen statt 404 ---------------------
  // Die FE-Object-Page bindet die Tabellen der Bestell-Facets ueber die
  // Pfade PurchaseRequests(...)/purchaseOrder/items und .../returnLines –
  // auch dann, wenn der Bestell-Abschnitt per @UI.Hidden (poFacetHidden)
  // ausgeblendet ist: @UI.Hidden steuert in UI5 1.120 nur die Sichtbarkeit,
  // die Tabellen-Bindings laden trotzdem (per Browser-Trace verifiziert;
  // @UI.Hidden auf dem CollectionFacet wie auch auf den einzelnen
  // ReferenceFacets verhindert die Requests nicht).
  // Existiert zum Antrag keine Bestellung, antwortet der generische
  // Handler auf diese Collection-Reads ueber die leere 1:1-Navigation mit
  // 404 (der Read auf .../purchaseOrder selbst liefert 204, $expand
  // liefert 200 mit null) – und das V4-Modell zeigt dafuer den
  // Fehlerdialog "Not Found".
  // (Im Draft-Kontext lautet req.path entsprechend
  // "...PurchaseRequests.drafts/purchaseOrder/..." – die Regex deckt
  // beide Varianten ab.)
  // Darum wird hier VOR dem generischen Handler geprueft: Laeuft der Read
  // ueber die Bestell-Navigation UND hat der adressierte Antrag
  // nachweislich keine Bestellung (aktive Instanz ohne poNumber, oder ein
  // noch nie aktivierter Draft – der kann keine persistierte Bestellung
  // haben), ist die korrekte Collection-Antwort die leere Menge.
  // Alle anderen Reads (Bestellung vorhanden, Direktzugriff auf die
  // Entitaetsmenge, unbekannte ID auf der aktiven Entitaet) laufen
  // unveraendert in den generischen Handler – inkl. seines 404 fuer
  // wirklich nicht existierende Saetze. (Ein reaktives Abfangen des 404
  // per try/catch um next() funktioniert nicht: Nach dem Reject des
  // generischen Handlers liefert die Lookup-Query im selben Request-
  // Kontext kein Ergebnis mehr – darum die Vorab-Pruefung.)
  this.on('READ', ['PurchaseOrderItems', 'PurchaseOrderReturnLines'], async (req, next) => {
    const viaPoNavigation = /^ScanToPoService\.PurchaseRequests(\.drafts)?\/purchaseOrder\/(items|returnLines)$/.test(req.path || '');
    const key = req.params && req.params[0];
    if (viaPoNavigation && key && key.ID) {
      const active = await SELECT.one.from(PurchaseRequests, key.ID);
      if (active ? !active.poNumber : key.IsActiveEntity === false) return [];
    }
    return next();
  });

  // --- Default-Werte fuer neu angelegte Antraege (v. a. FE "New Object") -----
  // Die Fiori-Elements-Anlage startet mit fast leeren Feldern; ohne Defaults
  // landet der Antrag ohne Nummer/Datum/Quelle in der Liste. Darum fuellt der
  // Server leere Felder beim Anlegen (NEW = Draft-Anlage, CREATE = direkte
  // Anlage) und sicherheitshalber noch einmal bei der Aktivierung (SAVE).
  // Es werden NUR leere Felder gefuellt – Benutzereingaben und die Werte der
  // Extraktions-Pipeline (Upload/Foto/E-Mail) gewinnen immer, weil sie nach
  // der Anlage per UPDATE ueberschrieben werden bzw. schon im Payload stehen.
  const STORE_BY_PLANT = {
    '1000': 'Filiale Zürich HB (Beispiel)',
    '2000': 'Filiale Winterthur (Beispiel)',
    '3000': 'Filiale Bern Welle (Beispiel)',
    '4000': 'Filiale Luzern (Beispiel)'
  };

  // Naechste freie Angebotsnummer im Format ANG-<Jahr>-<NNNN>: Maximum der
  // laufenden Nummern des Jahres ueber aktive Antraege UND Drafts + 1.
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

  // Hinweis aus der Verifikation: Die Events feuern bei der Draft-Anlage
  // auf der DRAFT-Entitaet (PurchaseRequests.drafts), bei direkten Anlagen
  // und der Aktivierung auf der aktiven Entitaet – darum wird der Handler
  // fuer beide Ziele registriert. Er ist idempotent (fuellt nur Leeres),
  // Mehrfachaufrufe (NEW + CREATE bei der Draft-Anlage) sind harmlos.
  this.before(['NEW', 'CREATE', 'SAVE'], 'PurchaseRequests', async (req) => {
    await applyCreateDefaults(req.data);
  });
  this.before(['NEW', 'CREATE', 'SAVE'], PurchaseRequests.drafts, async (req) => {
    await applyCreateDefaults(req.data);
  });

  // --- Positions-PATCH: Server bleibt Autoritaet (Inline-Editierung) -------
  // Das Freestyle-UI speichert Mengen-/Preis-Korrekturen per PATCH auf den
  // Positionen (Update-Gruppe "itemChanges", Submit per Button "Änderungen
  // speichern"). Damit der Server – nicht das UI – die Wahrheit besitzt:
  //  1) Die Positionssumme wird bei jeder Mengen-/Preis-Aenderung hier neu
  //     aus Menge x Einzelpreis berechnet (ein vom Client mitgeschickter
  //     totalPrice-Wert wird ueberschrieben).
  //  2) Bei einer Mengen-Aenderung wird die Verpackungseinheit aus dem
  //     Materialstamm geprueft – exakt die Katalog-Regel 221 des BAPI-Mock
  //     (mock-po.js, gleiche Meldung). Verstoßt die neue Menge dagegen,
  //     wird der PATCH mit 400 abgelehnt; im $batch-Changeset des UI
  //     rollt damit die ganze Speicherung zurueck (DB unveraendert), das
  //     UI zeigt die deutsche Meldung und verwirft die Eingaben.
  //  3) Nach jedem Positions-UPDATE wird der Gesamtbetrag des Kopfs aus
  //     den Positionen neu summiert (Kopf-Summe kommt vom Server, nicht
  //     aus dem UI).
  // Registriert fuer die aktive Entitaet UND ihre Draft-Variante wie bei
  // den Default-Werten oben (FE-App editiert ueber Drafts). Andere
  // Feld-Aenderungen (z. B. confirmed per confirmItem-UPDATE) laufen
  // unveraendert durch: Ohne quantity/unitPrice im Payload greift weder
  // Nachrechnen noch die Verpackungs-Pruefung.
  const itemIdOf = (req) => {
    if (req.data && req.data.ID) return req.data.ID;
    const params = Array.isArray(req.params) ? req.params : [];
    const last = params[params.length - 1];
    return last && last.ID ? last.ID : null;
  };
  // Verpackungseinheit (Katalog-Regel 221) als reine Funktion – geteilt
  // vom PATCH-Pfad (checkItemUpdate) und von der Aktion correctItems.
  // Liefert die deutsche Fehlermeldung oder null.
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
  // After-Handler erhalten (data, req) – data ist hier nur die Anzahl
  // betroffener Zeilen; die eigentliche Request steckt im 2. Argument.
  this.after('UPDATE', PurchaseRequestItems, (data, req) => recalcRequestTotal(req, PurchaseRequestItems, PurchaseRequests));
  this.after('UPDATE', PurchaseRequestItems.drafts, (data, req) => recalcRequestTotal(req, PurchaseRequestItems.drafts, PurchaseRequests.drafts));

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

  // --- Datei-Guard + Original-Beleg (Task D) --------------------------------
  // Sanity-Guard fuer Uploads mit echten Bytes (PDF/Foto): Whitelist
  // PDF/JPG/PNG ueber die Magic Bytes (NICHT ueber die Endung – eine
  // umbenannte Textdatei wird erkannt) und Groessenlimit 10 MB. Das ist
  // eine Typ-/Groessen-Pruefung, KEIN Virenscan; produktiv gehoert der
  // SAP Malware Scanning Service vor die Ablage (LOCAL_RUN.md §7).
  // Beispiele und E-Mail-Mock senden keine Bytes und sind ausgenommen
  // (vertrauenswuerdige Demo-Assets).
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
  // Draft eines abgelehnten Uploads entsorgen, damit KEIN Antrag
  // zurueckbleibt. Laeuft NACH der Antwort in eigenem Kontext
  // (cds.spawn) als Roh-SQL direkt auf der DB-Schicht (cds.db), jede
  // Anweisung einzeln committet. Warum so umstaendlich (alles per
  // Headless-/API-Tests nachgemessen):
  //  - Loeschen in der Request-Transaktion wuerde das req.reject per
  //    Rollback rueckgaengig machen.
  //  - Ein verschachteltes this.tx() INNERHALB der Request-Transaktion
  //    blockiert auf SQLite (DELETE hing).
  //  - Auch ein Service-Tx nach der Antwort hing an der ZWEITEN
  //    Schreibanweisung; die DB-Schicht mit Einzel-Commits laeuft.
  // Positionen/Admin-Daten der Extraktion existieren zu diesem
  // Zeitpunkt noch nicht (Guard laeuft vor der Extraktion); geloescht
  // werden Draft-Kopf, evtl. Draft-Positionen und die Admin-Zeile.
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

  // --- F1/F1a: Upload (PDF oder Foto) + Extraktion --------------------------
  // Nur Rolle Erfasser. Ohne userId gilt USER01 (Anna Erfasser).
  this.on('uploadAndExtract', async (req) => {
    const { requestID, fileName, sourceType, pageCount, userId, variant, fileContent } = req.data;
    const user = requireRole(req, userId || 'USER01', 'Erfasser', 'Upload / Extraktion');
    // Datei-Guard VOR der Extraktion: Bei Ablehnung wird der (vom UI
    // bereits angelegte) Draft verworfen – es bleibt kein Antrag zurueck.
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
    // Original-Beleg zur (jetzt aktiven) Anforderung ablegen (Task D):
    // Die Detailansicht verlinkt ihn ueber die Media-URL des Service.
    if (upload) {
      await UPSERT.into(SourceDocuments).entries({
        requestID, fileName, mimeType: upload.mime,
        fileSize: upload.buf.length, content: upload.buf,
      });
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

  // --- Inline-Korrektur der Positionen (Freestyle-Detail) ------------------
  // Speichern der Inline-Editierung als Aktion statt Positions-PATCH
  // (Begruendung im CDS-Kommentar zu correctItems). Der Server bleibt die
  // Autoritaet: Status-Gate (nur Entwurf), Zugehoerigkeit der Positionen,
  // Verpackungseinheit (Regel 221, dieselbe Meldung wie im PATCH-Pfad),
  // Positionssummen und Kopfsumme werden hier neu berechnet. Alle
  // UPDATEs laufen in der Request-Transaktion – ein req.reject rollt
  // die gesamte Korrektur zurueck (DB unveraendert).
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
  // Erfolgsmeldung per req.info: CAP liefert sie im sap-messages-Header
  // aus und Fiori Elements zeigt sie als Meldung an – ohne sie bleibt ein
  // erfolgreicher Aktionsklick in der FE-App stumm (nur Refresh).
  this.on('markReviewedBound', 'PurchaseRequests', async (req) => {
    const res = await doMarkReviewed(req, req.params[0].ID, req.data.userId);
    req.info(200, 'Antrag wurde als geprüft markiert.');
    return res;
  });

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
  // Erfolgsmeldung per req.info (sap-messages) – siehe markReviewedBound.
  this.on('releaseBound', 'PurchaseRequests', async (req) => {
    const res = await doRelease(req, req.params[0].ID, req.data.userId);
    req.info(200, 'Antrag wurde freigegeben.');
    return res;
  });

  // --- F9/F10/F11: PO anlegen per BAPI_PO_CREATE1 (Mock, idempotent) --------
  // Einzige Vorbedingung: Status "Freigegeben". Die Freigabe ist das
  // kontrollierte Gate; danach darf jeder Demo-Benutzer die Bestellung
  // anlegen (keine Rollenprüfung mehr) – aufgezeichnet wird poCreatedBy.
  // Antwort enthaelt die komplette BAPI-RETURN-Tabelle (auch im Fehlerfall,
  // Status bleibt dann "Freigegeben").
  // Angelegte Bestellung persistieren (Kopf + Positionen + RETURN), damit
  // beide UIs die komplette BAPI-Sicht jederzeit ueber die Navigation
  // PurchaseRequests/purchaseOrder lesen koennen – nicht nur im
  // Aktions-Ergebnis. Der Liefertermin der Position kommt aus der
  // POSCHEDULE-Zeile; die X-Strukturen werden nicht persistiert (reine
  // Uebergabe-Flags). Schreibt direkt auf das Persistenz-Modell
  // (scan2po.*), unabhaengig von Draft-/Aktiv-Tabellen des Antrags.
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
    if (request.poNumber) // F11 Idempotenz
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
      // Mindestens eine RETURN-Zeile Typ 'E': keine Anlage. Der Status bleibt
      // bewusst "Freigegeben", damit der Antrag korrigiert (Positionen sind
      // auch im Status Freigegeben editierbar) und die Anlage wiederholt
      // werden kann. poError zeigt die erste E-Meldung.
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

  // Gebundener Wrapper fuer Fiori Elements (gleiche Logik, ID aus dem Pfad).
  // Erfolgsmeldung mit der echten Bestellnummer per req.info
  // (sap-messages). Der blockierte Fall (RETURN-Tabelle mit E-Meldungen)
  // kommt aus doCreatePurchaseOrder als normales Ergebnis mit
  // poNumber = null zurueck; fuer die FE-App wird daraus hier ein echter
  // Fehler mit der ersten Blockier-Meldung, damit FE einen verstaendlichen
  // Fehlerdialog zeigt statt stumm zu bleiben. (Die Freestyle-App nutzt
  // weiter die ungebundene Aktion mit der weichen RETURN-Antwort.)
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

  // --- E-Mail-Rueckfrage (Demo-Postausgang) --------------------------------
  // Aus der Freestyle-Detailansicht: Pruefer & Co. stellen eine Rueckfrage
  // zum Antrag, ohne die App zu verlassen. Kein echter Versand – die Mail
  // wird im Postausgang (SentEmails) persistiert und ist in der
  // Detailansicht unter "Gesendete Rückfragen" sichtbar; Anhaenge
  // (PDF-Dossier / Excel) werden beim Senden echt generiert und mit den
  // Bytes abgelegt. In Produktion: Versand ueber Mail-Service/Destination.

  // Waehlbare Empfaenger: die vier Demo-Benutzer (Adresse aus der
  // DemoUsers-Tabelle, Fallback aus dem Namen) + Lieferant des Antrags.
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

  // Alles, was Dossier-PDF und Rueckfragen-Text brauchen: Kopf,
  // Positionen, getroffene Pruefungen (Ausnahmen-Katalog, nur E/W) und
  // – falls vorhanden – die persistierte Bestellung inkl. RETURN.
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

  // Entwurf fuer den Dialog: Betreff + vorbe fuellter Text mit den
  // Antragsdaten und den getroffenen Fehlern/Warnungen; der Benutzer
  // ergaenzt seine Frage im Dialog.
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

  // Senden = validieren, Anhaenge erzeugen, Mail im Postausgang ablegen.
  // Keine Rollenpruefung (eine Rueckfrage ist kein Workflow-Schritt),
  // aber der Absender muss ein bekannter Demo-Benutzer sein.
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
    // Frei eingegebene Zusatz-Empfaenger (Fiori-Elements-Dialog):
    // Name optional, E-Mail Pflicht + einfaches Format-Check. Kein
    // echter Versand – die Mail landet wie alle anderen im Postausgang.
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

    // Anhaenge echt generieren (gleiche Erzeugung wie der Export-Button).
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

  // Standalone-Export derselben Dossier-Erzeugung (Button in der
  // Detailansicht): PDF als Base64, der Browser loest den Download aus.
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
