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
  // Review flow with segregation of duties: every CAP action receives the ID of the
  // active demo user (session model) as userId; the server checks
  // role + four-eyes rules and returns understandable error messages,
  // which are displayed here via MessageBox.
  var USERS = {
    USER01: "Anna Erfasser (USER01)",
    USER02: "Peter Prüfer (USER02)",
    USER03: "Laura Freigeber (USER03)",
    USER04: "Karl Einkäufer (USER04)"
  };
  var ROLES = { USER01: "Erfasser", USER02: "Pruefer", USER03: "Freigeber", USER04: "Einkaeufer" };

  // Get an understandable error text from an OData V4 rejection error:
  // For action errors in the $batch, e.message often carries only the
  // generic "Error" (this is how the user saw an empty error
  // dialog), while the real German server message is in
  // e.error.message or e.error.details[]. Order:
  // details -> error.message -> e.message; a generic "Error"
  // is never displayed on its own.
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

    // Route "detail" (request/{ID}/{IsActiveEntity}): the view is bound here
    // explicitly to the selected PurchaseRequest instance. Without
    // this binding the detail view stays empty and the action buttons
    // have no binding context.
    onInit: function () {
      this.getOwnerComponent().getRouter().getRoute("detail")
        .attachPatternMatched(this._onPatternMatched, this);
      // Display model for the totals row of the items table and
      // the original document card (which of the three states applies
      // is decided by _loadDocInfo per request). itemsEditable controls the
      // inline editing of the items (input fields only in status
      // Entwurf, otherwise text), hasUnsavedItemChanges the visibility
      // of the Save button.
      this.getView().setModel(new JSONModel({
        itemsTotalText: "",
        hasDoc: false, docUrl: "", isSample: false, noDoc: false,
        itemsEditable: false, hasUnsavedItemChanges: false,
        sentEmails: [], sentEmailsEmpty: true
      }), "detail");
      // IDs of the items changed via inline editing (dirty
      // marker + Save button), fresh per request.
      this._dirtyItemIds = new Set();
      this.byId("itemsTable").attachUpdateFinished(this._updateItemsTotal, this);
      // Purchase order section (BAPI_PO_CREATE1): the bindings to the
      // purchaseOrder navigation start suspended. Without a created
      // purchase order the tables would otherwise fire GET requests to
      // .../purchaseOrder/items or .../returnLines, which the
      // server answers (OData-compliant) with 404 – visible as
      // generic "Not Found" error dialog of the V4 model, although the
      // section is not displayed at all via its visible binding.
      // _syncPoBindings only releases the bindings when a purchase order
      // exists for the request (poNumber set).
      this._setPoBindingsSuspended(true);
    },

    // Sum of the item total prices for the totals row of the table;
    // recalculated on every table update and after field changes
    // (display only, the server validates the totals itself).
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

    // --- Inline editing of the items --------------------------------
    // Editable are quantity/unit price (and, as before, the material
    // text) ONLY in status Entwurf; the view shows input fields for this
    // instead of text (detail>/itemsEditable). All changes collect
    // locally in the update group "itemChanges" of the table binding
    // (no auto-submit) and only go to the server via "Save changes"
    // – as action correctItems, not as an item PATCH:
    // The OData V4 model does not submit changes to child entities
    // of an active draft root node (submitBatch hangs).
    // The three bindings of the purchase order section (form element
    // binding on purchaseOrder, items and RETURN table).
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

    // Only release the bindings of the purchase order section when
    // a purchase order exists for the request; otherwise leave suspended (see onInit).
    _syncPoBindings: function () {
      var oCtx = this.getView().getBindingContext();
      if (!oCtx) { this._setPoBindingsSuspended(true); return; }
      var sPo = oCtx.getProperty("poNumber");
      if (sPo == null && oCtx.requestObject) {
        // Context set, data not yet loaded: after loading
        // synchronise again (same pattern as _syncItemsEditable).
        var that = this;
        oCtx.requestObject().then(function () {
          that._setPoBindingsSuspended(!oCtx.getProperty("poNumber"));
        }).catch(function () { /* Bindings remain suspended */ });
        return;
      }
      this._setPoBindingsSuspended(!sPo);
    },

    _syncItemsEditable: function () {
      var oCtx = this.getView().getBindingContext();
      var sStatus = oCtx ? oCtx.getProperty("status") : null;
      var oDetail = this.getView().getModel("detail");
      if (sStatus == null && oCtx && oCtx.requestObject) {
        // Context set, but data not yet loaded (the change
        // event of the element binding can fire before the listener is attached):
        // As soon as the object is there, synchronise again.
        var that = this;
        oCtx.requestObject().then(function () {
          oDetail.setProperty("/itemsEditable",
            oCtx.getProperty("status") === "Entwurf");
        }).catch(function () { /* Status remains non-editable */ });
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

    // Save all open item changes (one action). The
    // server recalculates totals and validates; success -> header and
    // table refresh (total amount, totals row and exceptions come
    // fresh from the server). Rejection -> real German server message
    // in the dialog and all cells back to the last saved state
    // (resetChanges of the group), DB remains unchanged.
    onSaveItems: function () {
      var oModel = this.getView().getModel();
      var oReqCtx = this.getView().getBindingContext();
      var oTable = this.byId("itemsTable");
      var that = this;
      if (!oReqCtx || !oTable) { return; }
      // Collect corrections from the row contexts of the changed items;
      // the values are held as open changes in the
      // update group "itemChanges" on the contexts.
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
      // Discard open model changes and reload the header context
      // – its refresh pulls the child bindings (items,
      // exceptions) along; a direct refresh() on the relative
      // items binding is rejected by the V4 model ("Refresh on this binding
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
      // Suspend again before binding: when switching from a request
      // with a purchase order to one without, the PO bindings must not
      // fire with the new context before _syncPoBindings checks them.
      this._setPoBindingsSuspended(true);
      this.getView().bindElement(sPath);
      // Reset inline editing per request and couple the edit-
      // ability to the request status: the change event of the
      // element binding fires on every (re)load and after every
      // refresh (e.g. status change through an action).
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
      // Clear the NEW marker: the request counts as seen from the opening
      // of the detail view; the list no longer shows the badge afterwards
      // (server resets isNew, idempotent).
      if (oArgs.ID) {
        var oSeen = this.getView().getModel().bindContext("/markSeen(...)");
        oSeen.setParameter("requestID", oArgs.ID);
        oSeen.execute().catch(function () { /* Marker is display only, not a blocker */ });
        this._loadDocInfo(oArgs.ID, sPath);
        this._loadSentEmails(oArgs.ID);
      }
    },

    // Original document card: three states –
    // 1) Own upload: the document exists as a SourceDocument -> link
    //    to the media URL of the service (serves the original bytes).
    // 2) Built-in example (file name beispielrechnung.pdf): link
    //    to the example PDF stored in the app.
    // 3) Otherwise (seed data, email mock): honest note that no
    //    document is stored.
    // Both lookup requests run with $$groupId "$direct"
    // (separate individual requests, no $batch): the expected 404 of the
    // SourceDocuments query (no document present) cannot drag along
    // batch requests of the view this way, and the requests do not hang
    // in a deferred group (a separate $$groupId would only be sent
    // via submitBatch – requestObject would never run).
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

    // --- Formatters for the process/history display -----------------------
    fmtUser: function (sId) { return sId ? (USERS[sId] || sId) : "–"; },
    // Amount: Swiss number format (1'312.00); currency is shown separately
    fmtAmount: function (v) {
      if (v === null || v === undefined || v === "") { return "–"; }
      return Number(v).toLocaleString("de-CH",
        { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    },
    // Quantity in the read-only display (inline editing outside the
    // draft): Swiss grouping, up to 3 decimal places.
    fmtQuantity: function (v) {
      if (v === null || v === undefined || v === "") { return "–"; }
      return Number(v).toLocaleString("de-CH", { maximumFractionDigits: 3 });
    },
    // Confidence as a percentage value ("93 %") instead of the raw decimal
    // ("0.930") – the view sets the colour (Warning/Success) via
    // expression binding on the same raw value.
    fmtConfidence: function (v) {
      if (v === null || v === undefined || v === "") { return "–"; }
      return Math.round(Number(v) * 100) + " %";
    },
    // Visibility of the "Confirm" button as a formatter instead of a
    // composite expression binding: the expression
    // ${confidence} < 0.8 && ${confirmed} !== true evaluated in the
    // real rendered app falsely to true for confidence 0.93
    // (button visible despite high confidence – measured via headless
    // render, equality expressions next to it work correctly).
    // The formatter receives the raw values via targetType 'any' and
    // decides exactly: button only if the item must be confirmed
    // (confidence < 0.80) and is not confirmed yet.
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

    // Quantity/unit price changed -> recalculate the item total immediately,
    // so that header and item totals stay consistent (server validates).
    // The change does NOT go to the server immediately: it collects in
    // the update group "itemChanges" and is only sent via "Save
    // changes" (onSaveItems). The row is marked as changed
    // (highlight bar) and the Save button is shown.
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

    // Mandatory confirmation of an item with confidence < 0.80 (reviewer only)
    onConfirmItem: function (oEvent) {
      var oItemCtx = oEvent.getSource().getBindingContext();
      this._callAction("/confirmItem", { itemID: oItemCtx.getProperty("ID") });
    },

    // Create purchase order: afterwards show the BAPI RETURN table as message strips
    // (success and errors alike).
    onCreatePO: function () {
      var oContext = this.getView().getBindingContext();
      if (!oContext) { MessageBox.error("Kein Antrag geladen."); return; }
      var oAction = oContext.getModel().bindContext("/createPurchaseOrder(...)", oContext);
      oAction.setParameter("requestID", oContext.getProperty("ID"));
      oAction.setParameter("userId", this._userId());
      var that = this;
      oAction.execute().then(function () {
        var oResult = {};
        try { oResult = oAction.getBoundContext().getObject() || {}; } catch (e) { /* Result optional */ }
        that._showBapiReturn(oResult.bapiReturn);
        if (oResult.poNumber) {
          MessageToast.show("Bestellung " + oResult.poNumber + " angelegt");
        }
        oContext.refresh();
      }).catch(function (e) { MessageBox.error(fnErrorText(e)); });
    },

    // --- Email inquiry (demo outbox) ------------------------------
    // Load the sent inquiries for the request (separate entity SentEmails,
    // filter on request_ID, attachments via $expand). Display via the
    // detail JSON model – same loading technique as _loadDocInfo
    // ($$groupId "$direct", so that an error here does not drag along
    // batch requests of the view).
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
      }).catch(function () { /* List stays empty, not a blocker */ });
    },

    // Download an attachment from the outbox: the media URL of the service
    // serves the original bytes generated when sending.
    onAttachmentPress: function (oEvent) {
      var oCtx = oEvent.getSource().getBindingContext("detail");
      var oAtt = oCtx && oCtx.getObject();
      if (!oAtt || !oAtt.ID) { return; }
      window.open("/odata/v4/scan-to-po/SentEmailAttachments(" + oAtt.ID + ")/content", "_blank");
    },

    // Open dialog: the server provides subject + prefilled text
    // (request data + checks performed) and the recipient list.
    onEmailInquiry: function () {
      var oReqCtx = this.getView().getBindingContext();
      if (!oReqCtx) { MessageBox.error("Kein Antrag geladen."); return; }
      var that = this;
      var oAction = this.getView().getModel().bindContext("/prepareInquiry(...)");
      oAction.setParameter("requestID", oReqCtx.getProperty("ID"));
      oAction.setParameter("userId", this._userId());
      oAction.execute().then(function () {
        var oDraft = {};
        try { oDraft = oAction.getBoundContext().getObject() || {}; } catch (e) { /* Draft optional */ }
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

    // Download the request dossier as a PDF (the same server-side
    // generation as the mail attachment; result comes as Base64).
    onExportPdf: function () {
      var oReqCtx = this.getView().getBindingContext();
      if (!oReqCtx) { MessageBox.error("Kein Antrag geladen."); return; }
      var oAction = this.getView().getModel().bindContext("/exportRequestPdf(...)");
      oAction.setParameter("requestID", oReqCtx.getProperty("ID"));
      oAction.execute().then(function () {
        var oRes = {};
        try { oRes = oAction.getBoundContext().getObject() || {}; } catch (e) { /* Check result */ }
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
