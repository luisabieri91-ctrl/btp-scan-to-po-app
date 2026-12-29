sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/m/MessageToast",
  "sap/m/MessageBox",
  "sap/m/MessageStrip",
  "sap/m/Dialog",
  "sap/m/Button",
  "sap/m/Label",
  "sap/m/Input",
  "sap/m/TextArea",
  "sap/m/MultiComboBox",
  "sap/m/CheckBox",
  "sap/m/VBox",
  "sap/ui/core/Item",
  "sap/ui/model/Filter",
  "sap/ui/model/FilterOperator",
  "sap/ui/model/Sorter",
  "sap/ui/model/json/JSONModel"
], function (Controller, MessageToast, MessageBox, MessageStrip, Dialog, Button, Label,
  Input, TextArea, MultiComboBox, CheckBox, VBox, Item, Filter, FilterOperator, Sorter, JSONModel) {
  "use strict";
  // Review-Flow mit Funktionstrennung: jede CAP-Action bekommt die ID des
  // aktiven Demo-Benutzers (Session-Modell) als userId; der Server prueft
  // Rolle + Vier-Augen-Regeln und liefert verstaendliche Fehlermeldungen,
  // die hier per MessageBox angezeigt werden.
  var USERS = {
    USER01: "Anna Erfasser (USER01)",
    USER02: "Peter Prüfer (USER02)",
    USER03: "Laura Freigeber (USER03)",
    USER04: "Karl Einkäufer (USER04)"
  };
  var ROLES = { USER01: "Erfasser", USER02: "Pruefer", USER03: "Freigeber", USER04: "Einkaeufer" };

  // Verstaendlichen Fehlertext aus einem OData-V4-Rejection-Fehler
  // holen: Bei Aktionsfehlern im $batch traegt e.message oft nur das
  // generische "Error" (so sah die Benutzerin einen leeren Error-
  // Dialog), waehrend die echte deutsche Server-Meldung in
  // e.error.message bzw. e.error.details[] steckt. Reihenfolge:
  // Details -> error.message -> e.message; ein generisches "Error"
  // wird nie allein angezeigt.
  function fnErrorText(e) {
    if (!e) { return "Unbekannter Fehler."; }
    var oErr = e.error || {};
    var aDetails = oErr.details || e.details || [];
    var aMsgs = [];
    aDetails.forEach(function (d) {
      var s = d && (typeof d.message === "string" ? d.message : (d.message && d.message.value));
      if (s) { aMsgs.push(s); }
    });
    if (aMsgs.length) { return aMsgs.join("\n"); }
    var sMsg = "";
    if (typeof oErr.message === "string" && oErr.message) { sMsg = oErr.message; }
    else if (oErr.message && oErr.message.value) { sMsg = oErr.message.value; }
    else if (e.message) { sMsg = e.message; }
    if (!sMsg || sMsg === "Error" || /^HTTP request failed/i.test(sMsg)) {
      return "Die Aktion wurde vom Server abgelehnt (Status " +
        (e.status || oErr.code || "?") + ").";
    }
    return sMsg;
  }

  return Controller.extend("scan2po.review.controller.Detail", {

    // Route "detail" (request/{ID}/{IsActiveEntity}): die View wird hier
    // explizit an die gewaehlte PurchaseRequest-Instanz gebunden. Ohne
    // diese Bindung bleibt die Detailansicht leer und die Aktions-Buttons
    // haben keinen Binding-Context.
    onInit: function () {
      this.getOwnerComponent().getRouter().getRoute("detail")
        .attachPatternMatched(this._onPatternMatched, this);
      // Anzeige-Modell fuer die Summenzeile der Positionen-Tabelle und
      // die Original-Beleg-Karte (welcher der drei Zustaende gilt,
      // entscheidet _loadDocInfo pro Antrag). itemsEditable steuert die
      // Inline-Editierung der Positionen (Eingabefelder nur im Status
      // Entwurf, sonst Text), hasUnsavedItemChanges die Sichtbarkeit
      // des Speichern-Buttons.
      this.getView().setModel(new JSONModel({
        itemsTotalText: "",
        hasDoc: false, docUrl: "", isSample: false, noDoc: false,
        itemsEditable: false, hasUnsavedItemChanges: false,
        sentEmails: [], sentEmailsEmpty: true
      }), "detail");
      // IDs der per Inline-Editierung geaenderten Positionen (Dirty-
      // Markierung + Speichern-Button), pro Antrag frisch.
      this._dirtyItemIds = new Set();
      this.byId("itemsTable").attachUpdateFinished(this._updateItemsTotal, this);
      // Bestell-Abschnitt (BAPI_PO_CREATE1): Die Bindings auf die
      // purchaseOrder-Navigation starten ausgesetzt. Ohne angelegte
      // Bestellung wuerden die Tabellen sonst GET-Requests auf
      // .../purchaseOrder/items bzw. .../returnLines absetzen, die der
      // Server (OData-konform) mit 404 beantwortet – sichtbar als
      // generischer „Not Found"-Fehlerdialog des V4-Modells, obwohl der
      // Abschnitt per visible-Binding gar nicht angezeigt wird.
      // _syncPoBindings gibt die Bindings erst frei, wenn zum Antrag
      // eine Bestellung existiert (poNumber gesetzt).
      this._setPoBindingsSuspended(true);
    },

    // Summe der Positions-Gesamtpreise fuer die Summenzeile der Tabelle;
    // wird bei jedem Tabellen-Update und nach Feld-Aenderungen neu
    // berechnet (Anzeige only, der Server validiert die Summen selbst).
    _updateItemsTotal: function () {
      var oTable = this.byId("itemsTable");
      if (!oTable) { return; }
      var fSum = 0;
      oTable.getItems().forEach(function (oRow) {
        var oCtx = oRow.getBindingContext();
        if (oCtx) { fSum += Number(oCtx.getProperty("totalPrice") || 0); }
      });
      var oReqCtx = this.getView().getBindingContext();
      var sCur = oReqCtx ? (oReqCtx.getProperty("currency") || "CHF") : "CHF";
      var sText = fSum.toLocaleString("de-CH",
        { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " " + sCur;
      this.getView().getModel("detail").setProperty("/itemsTotalText", sText);
    },

    // --- Inline-Editierung der Positionen --------------------------------
    // Editierbar sind Menge/Einzelpreis (und wie bisher der Material-
    // text) NUR im Status Entwurf; die View zeigt dafuer Eingabefelder
    // statt Text (detail>/itemsEditable). Alle Aenderungen sammeln sich
    // lokal in der Update-Gruppe "itemChanges" der Tabellen-Bindung
    // (kein Auto-Submit) und gehen erst per "Änderungen speichern" an
    // den Server – als Aktion correctItems, nicht als Positions-PATCH:
    // Das OData-V4-Modell submittet keine Aenderungen an Kind-Entitaeten
    // eines aktiven Draft-Wurzelknotens (submitBatch bleibt haengen).
    // Die drei Bindings des Bestell-Abschnitts (Formular-Element-
    // Bindung auf purchaseOrder, Positionen- und RETURN-Tabelle).
    _poBindings: function () {
      if (!this._aPoBindings) {
        var a = [];
        var oForm = this.byId("poForm");
        if (oForm && oForm.getElementBinding()) { a.push(oForm.getElementBinding()); }
        ["poItemsTable", "poReturnTable"].forEach(function (sId) {
          var oTable = this.byId(sId);
          var oBinding = oTable && oTable.getBinding("items");
          if (oBinding) { a.push(oBinding); }
        }, this);
        this._aPoBindings = a;
      }
      return this._aPoBindings;
    },

    _setPoBindingsSuspended: function (bSuspend) {
      this._poBindings().forEach(function (oBinding) {
        if (bSuspend && !oBinding.isSuspended()) { oBinding.suspend(); }
        if (!bSuspend && oBinding.isSuspended()) { oBinding.resume(); }
      });
    },

    // Bindings des Bestell-Abschnitts nur freigeben, wenn zum Antrag
    // eine Bestellung existiert; sonst ausgesetzt lassen (siehe onInit).
    _syncPoBindings: function () {
      var oCtx = this.getView().getBindingContext();
      if (!oCtx) { this._setPoBindingsSuspended(true); return; }
      var sPo = oCtx.getProperty("poNumber");
      if (sPo == null && oCtx.requestObject) {
        // Kontext gesetzt, Daten noch nicht geladen: nach dem Laden
        // erneut synchronisieren (gleiches Muster wie _syncItemsEditable).
        var that = this;
        oCtx.requestObject().then(function () {
          that._setPoBindingsSuspended(!oCtx.getProperty("poNumber"));
        }).catch(function () { /* Bindings bleiben ausgesetzt */ });
        return;
      }
      this._setPoBindingsSuspended(!sPo);
    },

    _syncItemsEditable: function () {
      var oCtx = this.getView().getBindingContext();
      var sStatus = oCtx ? oCtx.getProperty("status") : null;
      var oDetail = this.getView().getModel("detail");
      if (sStatus == null && oCtx && oCtx.requestObject) {
        // Kontext gesetzt, Daten aber noch nicht geladen (das Change-
        // Event der Element-Bindung kann vor dem Anhaengen des Listeners
        // feuern): Sobald das Objekt da ist, erneut synchronisieren.
        var that = this;
        oCtx.requestObject().then(function () {
          oDetail.setProperty("/itemsEditable",
            oCtx.getProperty("status") === "Entwurf");
        }).catch(function () { /* Status bleibt nicht-editierbar */ });
        return;
      }
      oDetail.setProperty("/itemsEditable", sStatus === "Entwurf");
    },

    _updateSaveState: function () {
      var bDirty = !!this._dirtyItemIds && this._dirtyItemIds.size > 0;
      this.getView().getModel("detail")
        .setProperty("/hasUnsavedItemChanges", bDirty);
    },

    _clearRowHighlights: function () {
      var oTable = this.byId("itemsTable");
      if (!oTable) { return; }
      oTable.getItems().forEach(function (oRow) { oRow.setHighlight("None"); });
    },

    // Alle offenen Positions-Aenderungen speichern (eine Aktion). Der
    // Server rechnet Summen nach und validiert; Erfolg -> Kopf- und
    // Tabellen-Refresh (Gesamtbetrag, Summenzeile und Ausnahmen kommen
    // frisch vom Server). Ablehnung -> echte deutsche Server-Meldung
    // im Dialog und alle Zellen auf den zuletzt gespeicherten Stand
    // zurueck (resetChanges der Gruppe), DB bleibt unveraendert.
    onSaveItems: function () {
      var oModel = this.getView().getModel();
      var oReqCtx = this.getView().getBindingContext();
      var oTable = this.byId("itemsTable");
      var that = this;
      if (!oReqCtx || !oTable) { return; }
      // Korrekturen aus den Zeilen-Kontexten der geaenderten Positionen
      // zusammenstellen; die Werte stehen als offene Aenderungen in der
      // Update-Gruppe "itemChanges" auf den Kontexten.
      var aCorrections = [];
      oTable.getItems().forEach(function (oRow) {
        var oCtx = oRow.getBindingContext();
        if (oCtx && that._dirtyItemIds.has(oCtx.getProperty("ID"))) {
          aCorrections.push({
            itemID: oCtx.getProperty("ID"),
            quantity: Number(oCtx.getProperty("quantity")),
            unitPrice: Number(oCtx.getProperty("unitPrice")),
            materialText: oCtx.getProperty("materialText")
          });
        }
      });
      if (!aCorrections.length) { return; }
      var oAction = oModel.bindContext("/correctItems(...)", oReqCtx);
      oAction.setParameter("requestID", oReqCtx.getProperty("ID"));
      oAction.setParameter("corrections", aCorrections);
      // Offene Modell-Aenderungen verwerfen und den Kopf-Kontext neu
      // laden – sein Refresh zieht die Kind-Bindungen (Positionen,
      // Ausnahmen) mit; ein direktes refresh() auf der relativen
      // Items-Bindung lehnt das V4-Modell ab ("Refresh on this binding
      // is not supported").
      var fnRevert = function () {
        if (oModel.resetChanges) { oModel.resetChanges("itemChanges"); }
        that._dirtyItemIds.clear();
        that._clearRowHighlights();
        that._updateSaveState();
        if (oReqCtx) { oReqCtx.refresh(); }
      };
      oAction.execute().then(function () {
        fnRevert();
        MessageToast.show("Änderungen gespeichert");
      }).catch(function (e) {
        MessageBox.error(fnErrorText(e));
        fnRevert();
        that._updateItemsTotal();
      });
    },

    _onPatternMatched: function (oEvent) {
      var oArgs = oEvent.getParameter("arguments") || {};
      var sPath = "/PurchaseRequests(ID=" + oArgs.ID +
        ",IsActiveEntity=" + (oArgs.IsActiveEntity === "true") + ")";
      // Vor dem Binden erneut aussetzen: Beim Wechsel von einem Antrag
      // mit Bestellung zu einem ohne duerfen die Bestell-Bindings nicht
      // mit dem neuen Kontext feuern, bevor _syncPoBindings sie prueft.
      this._setPoBindingsSuspended(true);
      this.getView().bindElement(sPath);
      // Inline-Editierung pro Antrag zuruecksetzen und die Editier-
      // barkeit an den Antrags-Status koppeln: Das Change-Event der
      // Element-Bindung feuert bei jedem (Neu-)Laden und nach jedem
      // Refresh (z. B. Statuswechsel durch eine Aktion).
      this._dirtyItemIds.clear();
      this._updateSaveState();
      var oEB = this.getView().getElementBinding();
      if (oEB && !oEB._inlineEditHooked) {
        oEB._inlineEditHooked = true;
        oEB.attachChange(this._syncItemsEditable, this);
        oEB.attachChange(this._syncPoBindings, this);
      }
      this._syncItemsEditable();
      this._syncPoBindings();
      var oBox = this.byId("bapiMessages");
      if (oBox) { oBox.destroyItems(); }
      // NEU-Markierung loeschen: der Antrag gilt ab dem Oeffnen der
      // Detailansicht als gesehen; die Liste zeigt das Badge danach
      // nicht mehr (Server setzt isNew zurueck, idempotent).
      if (oArgs.ID) {
        var oSeen = this.getView().getModel().bindContext("/markSeen(...)");
        oSeen.setParameter("requestID", oArgs.ID);
        oSeen.execute().catch(function () { /* Markierung ist Anzeige, kein Blocker */ });
        this._loadDocInfo(oArgs.ID, sPath);
        this._loadSentEmails(oArgs.ID);
      }
    },

    // Original-Beleg-Karte: drei Zustaende –
    // 1) Eigener Upload: Der Beleg liegt als SourceDocument vor -> Link
    //    auf die Media-URL des Service (liefert die Original-Bytes).
    // 2) Integriertes Beispiel (Dateiname beispielrechnung.pdf): Link
    //    auf das hinterlegte Beispiel-PDF der App.
    // 3) Sonst (Seed-Daten, E-Mail-Mock): ehrlicher Hinweis, dass kein
    //    Beleg gespeichert ist.
    // Beide Nachschlage-Requests laufen mit $$groupId "$direct"
    // (eigene Einzel-Requests, kein $batch): Das erwartete 404 der
    // SourceDocuments-Abfrage (kein Beleg vorhanden) kann so keine
    // Batch-Requests der View mitreissen, und die Requests haengen
    // nicht in einer deferred Gruppe (eine eigene $$groupId wuerde
    // erst per submitBatch abgeschickt – requestObject liefe nie auf).
    _loadDocInfo: function (sID, sPath) {
      var oModel = this.getView().getModel();
      var oDetail = this.getView().getModel("detail");
      oDetail.setProperty("/hasDoc", false);
      oDetail.setProperty("/isSample", false);
      oDetail.setProperty("/noDoc", false);
      oDetail.setProperty("/docUrl", "");
      var mGroup = { $$groupId: "$direct" };
      var pDoc = oModel.bindContext("/SourceDocuments(" + sID + ")", null, mGroup)
        .requestObject().catch(function () { return null; });
      var pReq = oModel.bindContext(sPath, null, mGroup)
        .requestObject().catch(function () { return null; });
      Promise.all([pDoc, pReq]).then(function (a) {
        var oDoc = a[0], oReq = a[1];
        if (oDoc && oDoc.requestID) {
          oDetail.setProperty("/docUrl",
            "/odata/v4/scan-to-po/SourceDocuments(" + sID + ")/content");
          oDetail.setProperty("/hasDoc", true);
        } else if (oReq && oReq.sourceFileName === "beispielrechnung.pdf") {
          oDetail.setProperty("/isSample", true);
        } else {
          oDetail.setProperty("/noDoc", true);
        }
      });
    },

    // --- Formatter fuer die Ablauf-/Historie-Anzeige -----------------------
    fmtUser: function (sId) { return sId ? (USERS[sId] || sId) : "–"; },
    // Betrag: Schweizer Zahlenformat (1'312.00); Waehrung steht separat
    fmtAmount: function (v) {
      if (v === null || v === undefined || v === "") { return "–"; }
      return Number(v).toLocaleString("de-CH",
        { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    },
    // Menge in der Nur-Lese-Anzeige (Inline-Editierung ausserhalb des
    // Entwurfs): Schweizer Gruppierung, bis zu 3 Dezimalstellen.
    fmtQuantity: function (v) {
      if (v === null || v === undefined || v === "") { return "–"; }
      return Number(v).toLocaleString("de-CH", { maximumFractionDigits: 3 });
    },
    // Confidence als Prozentwert ("93 %") statt roher Dezimalzahl
    // ("0.930") – die Farbe (Warning/Success) setzt die View per
    // Expression Binding auf denselben Rohwert.
    fmtConfidence: function (v) {
      if (v === null || v === undefined || v === "") { return "–"; }
      return Math.round(Number(v) * 100) + " %";
    },
    // Sichtbarkeit des "Bestätigen"-Buttons als Formatter statt als
    // zusammengesetzter Expression Binding: Die Expression
    // ${confidence} < 0.8 && ${confirmed} !== true wertete in der
    // real gerenderten App fuer confidence 0.93 faelschlich true aus
    // (Button trotz hoher Confidence sichtbar – per Headless-Render
    // nachgemessen, Gleichheits-Expressions daneben arbeiten korrekt).
    // Der Formatter erhaelt per targetType 'any' die Rohwerte und
    // entscheidet exakt: Button nur, wenn die Position bestaetigt
    // werden MUSS (Confidence < 0.80) und noch nicht bestaetigt ist.
    fmtConfirmVisible: function (fConfidence, bConfirmed) {
      return Number(fConfidence) < 0.8 && bConfirmed !== true;
    },
    fmtDate: function (v) {
      if (!v) { return "–"; }
      var d = (v instanceof Date) ? v : new Date(v);
      return isNaN(d.getTime()) ? String(v) : d.toLocaleDateString("de-CH");
    },
    fmtDash: function (v) { return v ? String(v) : "–"; },
    fmtDateTime: function (v) {
      if (!v) { return ""; }
      var d = (v instanceof Date) ? v : new Date(v);
      return isNaN(d.getTime()) ? String(v) : d.toLocaleString("de-CH");
    },

    onNavBack: function () { history.back(); },

    onUserChange: function (oEvent) {
      var sId = oEvent.getParameter("selectedItem").getKey();
      var oSession = this.getOwnerComponent().getModel("session");
      oSession.setProperty("/currentUserId", sId);
      oSession.setProperty("/currentRole", ROLES[sId]);
    },

    _userId: function () {
      return this.getOwnerComponent().getModel("session").getProperty("/currentUserId");
    },

    // Menge/Einzelpreis geaendert -> Positionssumme sofort nachrechnen,
    // damit Kopf- und Positionssummen konsistent bleiben (Server validiert).
    // Die Aenderung geht NICHT sofort an den Server: Sie sammelt sich in
    // der Update-Gruppe "itemChanges" und wird erst per "Änderungen
    // speichern" abgeschickt (onSaveItems). Die Zeile wird als geaendert
    // markiert (Highlight-Balken) und der Speichern-Button eingeblendet.
    onItemFieldChange: function (oEvent) {
      var oCtx = oEvent.getSource().getBindingContext();
      var fQty = parseFloat(oCtx.getProperty("quantity"));
      var fPrice = parseFloat(oCtx.getProperty("unitPrice"));
      if (!isNaN(fQty) && !isNaN(fPrice)) {
        oCtx.setProperty("totalPrice", Math.round(fQty * fPrice * 100) / 100);
        oCtx.setProperty("changedByUser", true);
        this._updateItemsTotal();
      }
      var sItemId = oCtx ? oCtx.getProperty("ID") : null;
      if (sItemId) { this._dirtyItemIds.add(sItemId); }
      var oCtrl = oEvent.getSource();
      while (oCtrl && !(oCtrl.isA && oCtrl.isA("sap.m.ColumnListItem"))) {
        oCtrl = oCtrl.getParent();
      }
      if (oCtrl) { oCtrl.setHighlight("Information"); }
      this._updateSaveState();
    },

    _callAction: function (name, mParams) {
      var oContext = this.getView().getBindingContext();
      if (!oContext) { MessageBox.error("Kein Antrag geladen."); return Promise.resolve(); }
      var oAction = oContext.getModel().bindContext(name + "(...)", oContext);
      oAction.setParameter("requestID", oContext.getProperty("ID"));
      oAction.setParameter("userId", this._userId());
      Object.keys(mParams || {}).forEach(function (k) { oAction.setParameter(k, mParams[k]); });
      return oAction.execute().then(function () {
        MessageToast.show(name + " ausgefuehrt");
        oContext.refresh();
        return oAction;
      }).catch(function (e) { MessageBox.error(fnErrorText(e)); });
    },

    onMarkReviewed: function () { this._callAction("/markReviewed"); },
    onRelease: function () { this._callAction("/release"); },

    // Pflicht-Bestaetigung einer Position mit Confidence < 0.80 (nur Pruefer)
    onConfirmItem: function (oEvent) {
      var oItemCtx = oEvent.getSource().getBindingContext();
      this._callAction("/confirmItem", { itemID: oItemCtx.getProperty("ID") });
    },

    // Bestellung anlegen: danach die BAPI-RETURN-Tabelle als MessageStrips
    // anzeigen (Erfolg und Fehler gleichermassen).
    onCreatePO: function () {
      var oContext = this.getView().getBindingContext();
      if (!oContext) { MessageBox.error("Kein Antrag geladen."); return; }
      var oAction = oContext.getModel().bindContext("/createPurchaseOrder(...)", oContext);
      oAction.setParameter("requestID", oContext.getProperty("ID"));
      oAction.setParameter("userId", this._userId());
      var that = this;
      oAction.execute().then(function () {
        var oResult = {};
        try { oResult = oAction.getBoundContext().getObject() || {}; } catch (e) { /* Ergebnis optional */ }
        that._showBapiReturn(oResult.bapiReturn);
        if (oResult.poNumber) {
          MessageToast.show("Bestellung " + oResult.poNumber + " angelegt");
        }
        oContext.refresh();
      }).catch(function (e) { MessageBox.error(fnErrorText(e)); });
    },

    // --- E-Mail-Rueckfrage (Demo-Postausgang) ------------------------------
    // Gesendete Rueckfragen zum Antrag laden (eigene Entitaet SentEmails,
    // Filter auf request_ID, Anhaenge per $expand). Anzeige ueber das
    // detail-JSON-Modell – gleiche Lade-Technik wie _loadDocInfo
    // ($$groupId "$direct", damit ein Fehler hier keine Batch-Requests
    // der View mitreisst).
    _loadSentEmails: function (sID) {
      var oDetail = this.getView().getModel("detail");
      oDetail.setProperty("/sentEmails", []);
      oDetail.setProperty("/sentEmailsEmpty", true);
      if (!sID) { return; }
      var that = this;
      var oList = this.getView().getModel().bindList("/SentEmails", null,
        [new Sorter("sentAt", true)],
        [new Filter("request_ID", FilterOperator.EQ, sID)],
        { $$groupId: "$direct", $expand: "attachments" });
      oList.requestContexts(0, 100).then(function (aCtx) {
        var aRows = aCtx.map(function (oCtx) {
          var o = oCtx.getObject() || {};
          return {
            sentAtText: that.fmtDateTime(o.sentAt),
            senderName: o.senderName || "",
            recipients: o.recipients || "",
            subject: o.subject || "",
            attachments: (o.attachments || []).map(function (a) {
              return { ID: a.ID, fileName: a.fileName };
            })
          };
        });
        oDetail.setProperty("/sentEmails", aRows);
        oDetail.setProperty("/sentEmailsEmpty", aRows.length === 0);
      }).catch(function () { /* Liste bleibt leer, kein Blocker */ });
    },

    // Anhang aus dem Postausgang herunterladen: Media-URL des Service
    // liefert die beim Senden generierten Original-Bytes.
    onAttachmentPress: function (oEvent) {
      var oCtx = oEvent.getSource().getBindingContext("detail");
      var oAtt = oCtx && oCtx.getObject();
      if (!oAtt || !oAtt.ID) { return; }
      window.open("/odata/v4/scan-to-po/SentEmailAttachments(" + oAtt.ID + ")/content", "_blank");
    },

    // Dialog oeffnen: Der Server liefert Betreff + vorbe fuellten Text
    // (Antragsdaten + getroffene Pruefungen) und die Empfaengerliste.
    onEmailInquiry: function () {
      var oReqCtx = this.getView().getBindingContext();
      if (!oReqCtx) { MessageBox.error("Kein Antrag geladen."); return; }
      var that = this;
      var oAction = this.getView().getModel().bindContext("/prepareInquiry(...)");
      oAction.setParameter("requestID", oReqCtx.getProperty("ID"));
      oAction.setParameter("userId", this._userId());
      oAction.execute().then(function () {
        var oDraft = {};
        try { oDraft = oAction.getBoundContext().getObject() || {}; } catch (e) { /* Entwurf optional */ }
        that._openInquiryDialog(oDraft, oReqCtx.getProperty("ID"));
      }).catch(function (e) { MessageBox.error(fnErrorText(e)); });
    },

    _openInquiryDialog: function (oDraft, sRequestID) {
      var that = this;
      var oMCB = new MultiComboBox({ width: "100%", placeholder: "Empfänger wählen …" });
      (oDraft.recipients || []).forEach(function (r) {
        oMCB.addItem(new Item({ key: r.recipientKey, text: r.name + " <" + r.email + ">" }));
      });
      var oSubject = new Input({ value: oDraft.subject || "", width: "100%" });
      var oBody = new TextArea({ value: oDraft.body || "", rows: 12, width: "100%" });
      var oChkPdf = new CheckBox({ text: "PDF-Dossier anhängen", selected: true });
      var oChkExcel = new CheckBox({ text: "Excel-Datei anhängen", selected: false });
      var oSendBtn = new Button({
        text: "Senden", icon: "sap-icon://email", type: "Emphasized", enabled: false
      });
      var fnValidate = function () {
        oSendBtn.setEnabled(oMCB.getSelectedKeys().length > 0 &&
          !!oSubject.getValue().trim() && !!oBody.getValue().trim());
      };
      oMCB.attachSelectionChange(fnValidate);
      oSubject.attachLiveChange(fnValidate);
      oBody.attachLiveChange(fnValidate);

      var oDialog = new Dialog({
        title: "E-Mail-Rückfrage",
        contentWidth: "44rem",
        content: [new VBox({
          items: [
            new Label({ text: "Empfänger" }), oMCB,
            new Label({ text: "Betreff" }).addStyleClass("sapUiSmallMarginTop"), oSubject,
            new Label({ text: "Nachricht" }).addStyleClass("sapUiSmallMarginTop"), oBody,
            new Label({ text: "Anhang" }).addStyleClass("sapUiSmallMarginTop"),
            new VBox({ items: [oChkPdf, oChkExcel] })
          ]
        }).addStyleClass("sapUiSmallMargin")],
        buttons: [
          oSendBtn,
          new Button({ text: "Abbrechen", press: function () { oDialog.close(); } })
        ],
        afterClose: function () { oDialog.destroy(); }
      });
      oSendBtn.attachPress(function () {
        var oAction = that.getView().getModel().bindContext("/sendInquiry(...)");
        oAction.setParameter("requestID", sRequestID);
        oAction.setParameter("userId", that._userId());
        oAction.setParameter("recipientKeys", oMCB.getSelectedKeys());
        oAction.setParameter("subject", oSubject.getValue());
        oAction.setParameter("body", oBody.getValue());
        oAction.setParameter("attachPdf", oChkPdf.getSelected());
        oAction.setParameter("attachExcel", oChkExcel.getSelected());
        oSendBtn.setEnabled(false);
        oAction.execute().then(function () {
          MessageToast.show("E-Mail gesendet (Demo-Postausgang)");
          oDialog.close();
          that._loadSentEmails(sRequestID);
        }).catch(function (e) {
          oSendBtn.setEnabled(true);
          MessageBox.error(fnErrorText(e));
        });
      });
      this.getView().addDependent(oDialog);
      oDialog.open();
    },

    // Antragsdossier als PDF herunterladen (dieselbe serverseitige
    // Erzeugung wie der Mail-Anhang; Ergebnis kommt als Base64).
    onExportPdf: function () {
      var oReqCtx = this.getView().getBindingContext();
      if (!oReqCtx) { MessageBox.error("Kein Antrag geladen."); return; }
      var oAction = this.getView().getModel().bindContext("/exportRequestPdf(...)");
      oAction.setParameter("requestID", oReqCtx.getProperty("ID"));
      oAction.execute().then(function () {
        var oRes = {};
        try { oRes = oAction.getBoundContext().getObject() || {}; } catch (e) { /* Ergebnis pruefen */ }
        if (!oRes.base64) { MessageBox.error("Der Server hat kein PDF geliefert."); return; }
        var sBin = atob(oRes.base64);
        var aBytes = new Uint8Array(sBin.length);
        for (var i = 0; i < sBin.length; i++) { aBytes[i] = sBin.charCodeAt(i); }
        var oBlob = new Blob([aBytes], { type: oRes.contentType || "application/pdf" });
        var sUrl = URL.createObjectURL(oBlob);
        var oA = document.createElement("a");
        oA.href = sUrl;
        oA.download = oRes.fileName || "Antragsdossier.pdf";
        document.body.appendChild(oA);
        oA.click();
        oA.remove();
        setTimeout(function () { URL.revokeObjectURL(sUrl); }, 4000);
        MessageToast.show("PDF-Dossier heruntergeladen");
      }).catch(function (e) { MessageBox.error(fnErrorText(e)); });
    },

    _showBapiReturn: function (aReturn) {
      var oBox = this.byId("bapiMessages");
      oBox.destroyItems();
      (aReturn || []).forEach(function (r) {
        var sType = { S: "Success", E: "Error", W: "Warning", I: "Information" }[r.TYPE] || "Information";
        oBox.addItem(new MessageStrip({
          text: "[" + r.TYPE + "] " + r.ID + " " + r.NUMBER + ": " + r.MESSAGE,
          type: sType,
          showIcon: true
        }));
      });
    }
  });
});
