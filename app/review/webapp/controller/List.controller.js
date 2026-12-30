sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/m/MessageToast",
  "sap/m/MessageBox",
  "sap/m/Text",
  "sap/ui/model/json/JSONModel",
  "sap/ui/model/Filter",
  "sap/ui/model/FilterOperator",
  "sap/suite/ui/microchart/ColumnMicroChartData"
], function (Controller, MessageToast, MessageBox, Text, JSONModel, Filter, FilterOperator, ColumnMicroChartData) {
  "use strict";
  // List view after the SmartTable migration (LOCAL_RUN section 13).
  //
  // Model split: the SmartTable + SmartFilterBar work with the
  // OData V2 endpoint (/odata/v2/scan-to-po) – Smart Controls need
  // a V2 model as the UNNAMED model. Therefore onInit sets the
  // V2 model as the default model of this view (and additionally directly
  // on the two Smart Controls); the V4 model of the component
  // remains accessible under the name "v4" and continues to serve:
  // upload/workflow actions, the chart aggregation and – via its
  // own view – the detail view (there the component default
  // model V4 continues to apply).
  //
  // The intake channels (F1 PDF upload / F1a photo capture / built-in
  // example quotes) each create a new request and afterwards call
  // the same CAP action uploadAndExtract. The only difference is
  // sourceType + pageCount (photo: number of images that are merged server-side
  // in capture order into one PDF, F1c).
  // With every action, the ID of the active demo user (session model)
  // is passed as userId – the server checks the role (segregation of duties).
  // The page is designed as an Analytical List Page: the visual filter
  // (ColumnMicroChart, amount by store) is calculated from ALL requests
  // via server-side $apply aggregation (V4); its
  // store filter is passed in onBeforeRebindTable as an additional filter
  // to the SmartTable binding.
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

  return Controller.extend("scan2po.review.controller.List", {

    onInit: function () {
      var oComponent = this.getOwnerComponent();
      var oView = this.getView();
      var oV2 = oComponent.getModel("v2");
      // V2 as the default model of this view (SmartTable/SmartFilterBar
      // read their OData model unnamed) and additionally set directly on
      // the Smart Controls, so that they never see the V4 model.
      // V4 remains as the named model "v4" for actions/chart.
      oView.setModel(oV2);
      oView.setModel(oComponent.getModel(), "v4");
      this.byId("smartTable").setModel(oV2);
      this.byId("smartFilterBar").setModel(oV2);
      // Active store filter of the visual filter (plant number or "")
      this._sPlantFilter = "";
      // Selected rows of the Grid Table as plain data objects
      // (from the V2 contexts); the workflow actions run via V4.
      this._aSelectedRows = [];
      // View model for the list action buttons: active only with a selection
      oView.setModel(new JSONModel({ hasSelection: false }), "view");
      // Mark the active column after every rendering (the columns are
      // rebuilt on every refresh, the marker must follow)
      var oChart = this.byId("plantChart");
      if (oChart) {
        var that = this;
        oChart.addEventDelegate({
          onAfterRendering: function () { that._markActiveColumn(); }
        });
      }
      this._refreshAnalytics();
    },

    // --- SmartTable: rebind hook + refresh ---------------------------

    // Before every (re)bind of the SmartTable: pass the store filter of the visual
    // filter as an additional filter to the binding (is AND-combined with
    // the SmartFilterBar filters) and pull the chart to the
    // current data state.
    onBeforeRebindTable: function (oEvent) {
      var mParams = oEvent.getParameter("bindingParams");
      if (mParams && this._sPlantFilter) {
        if (!mParams.filters) { mParams.filters = []; }
        mParams.filters.push(new Filter("plant", FilterOperator.EQ, this._sPlantFilter));
      }
      this._applyColumnWidths();
      this._applyReadOnlyColumns();
      this._refreshPlantChart();
    },

    // Column widths of the Grid Table (LOCAL_RUN section 15): the
    // SmartTable default widths cut off the number columns
    // ("10…" instead of 100001) and at the same time left large gaps
    // (esp. in the supplier column). Here each column gets
    // a width according to its longest content: numbers
    // (supplier no./store no.) tight and fully visible,
    // names as wide as their longest value (the input fields
    // share the cell with a value help or calendar
    // icon, that is factored in), the rest by text length.
    // The mapping runs via the sort/filter property of the
    // column (set by the SmartTable from the LineItem annotations),
    // not via the position – so it also survives
    // a personalisation sorting of the columns.
    _columnWidths: {
      quoteNumber: "10rem",     // Request number "ANG-2026-1301"
      supplierId: "7.5rem",     // Supplier no. "100001"
      supplierName: "17rem",    // Supplier ("Druckerei PrintPlus
                                // AG (Beispiel)" incl. icon)
      plant: "6.5rem",          // Store no. "1000"
      storeName: "15rem",       // Store ("Filiale Zürich
                                // Oerlikon (Beispiel)")
      totalAmount: "9.5rem",    // Amount (number + currency code;
                                // the code width itself is governed by
                                // a CSS rule in style.css)
      statusText: "10rem",      // Status ("Bestellung angelegt")
      sourceType: "6rem",       // Source
      poNumber: "7.5rem",       // PO number "4500000101"
      paymentTerms: "13rem",    // Payment terms
      quoteDate: "10rem"        // Quote date (date field incl.
                                // calendar icon)
    },

    _applyColumnWidths: function () {
      var oTable = this.byId("innerTable");
      if (!oTable) { return; }
      var mWidths = this._columnWidths;
      oTable.getColumns().forEach(function (oCol) {
        var sProp = oCol.getSortProperty() || oCol.getFilterProperty() || "";
        var sWidth = mWidths[sProp];
        if (sWidth && oCol.getWidth() !== sWidth) {
          oCol.setWidth(sWidth);
        }
      });
    },

    // Read-only columns of the list (LOCAL_RUN section 24): these
    // fields are NOT maintained via cell editing, but are
    // system-generated (request number, PO number), master data
    // (supplier/store: number + name), process-controlled (status –
    // change only via the workflow buttons Mark as reviewed /
    // Release / Create purchase order) or an origin note
    // (source). The SmartTable would otherwise render input fields
    // for them as for all LineItem fields; here their column
    // template is replaced by a pure display template (sap.m.Text with
    // the same binding). Editable remain the
    // payment terms, the quote date and – since section 27,
    // at the express request of the user – the amount again.
    _readOnlyProps: {
      quoteNumber: true,   // Request number (system-generated)
      supplierId: true,    // Supplier no. (master data)
      supplierName: true,  // Supplier (master data)
      plant: true,         // Store no. (master data)
      storeName: true,     // Store (master data)
      // totalAmount (amount) has been editable again since section 27
      // (requirement of the user) and is therefore NOT in this list.
      statusText: true,    // Status (only via workflow buttons)
      sourceType: true,    // Source (origin note of the intake)
      poNumber: true       // PO number (assigned by the PO service)
    },

    // Derive the display template from the previous input template:
    // The value binding (path/parts incl. OData type and formatting)
    // is adopted 1:1, so that the display corresponds exactly to the previous
    // field content. If the input field has a description
    // binding (amount: currency code "CHF"), it is appended as a second
    // binding part and placed by the formatter behind the formatted
    // value ("1,312.00 CHF" as in the input display).
    _makeReadOnlyTemplate: function (oTpl) {
      var oValue = oTpl.getBindingInfo("value");
      if (!oValue) { return null; }
      var oDesc = oTpl.getBindingInfo("description");
      if (oDesc) {
        var fnPart = function (oBI) {
          return (oBI.parts && oBI.parts.length)
            ? oBI.parts[0]
            : { path: oBI.path, type: oBI.type, formatOptions: oBI.formatOptions };
        };
        var oAmtPart = fnPart(oValue);
        var oUnitPart = fnPart(oDesc);
        return new Text({
          wrapping: false,
          text: {
            parts: [oAmtPart, oUnitPart],
            formatter: function (vAmount, sUnit) {
              // The composite binding already delivers the part values
              // formatted by their OData types (e.g. "1,312.00") –
              // here only join them with the code.
              var sAmt = vAmount == null ? "" : String(vAmount);
              return sUnit ? sAmt + " " + sUnit : sAmt;
            }
          }
        });
      }
      var oBI = {};
      Object.keys(oValue).forEach(function (sKey) { oBI[sKey] = oValue[sKey]; });
      return new Text({ wrapping: false, text: oBI });
    },

    // In all read-only columns, replace the input template with the
    // display template. Runs again on every rebind/rendering
    // (the SmartTable can rebuild columns); columns already
    // replaced (template is already a Text) remain unchanged.
    _applyReadOnlyColumns: function () {
      var oTable = this.byId("innerTable");
      if (!oTable) { return; }
      var mReadOnly = this._readOnlyProps;
      var that = this;
      oTable.getColumns().forEach(function (oCol) {
        var sProp = oCol.getSortProperty() || oCol.getFilterProperty() || "";
        if (!mReadOnly[sProp]) { return; }
        var oTpl = oCol.getTemplate();
        if (!oTpl || oTpl.isA("sap.m.Text")) { return; }
        var oText = that._makeReadOnlyTemplate(oTpl);
        if (oText) { oCol.setTemplate(oText); }
      });
    },

    _refreshTable: function () {
      this.byId("smartTable").rebindTable(true);
    },

    // --- Cell editing (OData V2, directly on active instances) ---------

    // The SmartTable lets the cells be edited directly (editable=true);
    // the OData V2 model collects the changes and only sends them
    // with submitChanges() as a $batch changeset to the server. The basis
    // is the direct MERGE on ACTIVE instances, which the service allows
    // via @odata.draft.bypass – NO draft is run through
    // (no draft isolation, no activation; changes are
    // active immediately). Adopted from the SmartTable test page.
    onSaveChanges: function () {
      var oModel = this.getView().getModel("v2");
      if (!oModel.hasPendingChanges()) {
        MessageToast.show("Keine Änderungen vorhanden.");
        return;
      }
      var that = this;
      oModel.submitChanges({
        success: function (oData) {
          var aErrors = [];
          var aResponses = (oData && oData.__batchResponses) || [];
          aResponses.forEach(function (oResponse) {
            var aChangeResponses = oResponse.__changeResponses || [];
            aChangeResponses.forEach(function (oChange) {
              var iStatus = parseInt(oChange.statusCode || oChange.response && oChange.response.statusCode, 10);
              if (iStatus >= 400) {
                var sMsg = "HTTP " + iStatus;
                try {
                  var oBody = JSON.parse(oChange.response.body);
                  sMsg += ": " + ((oBody.error && oBody.error.message && oBody.error.message.value) || "");
                } catch (e) { /* Raw message is enough */ }
                aErrors.push(sMsg);
              }
            });
            if (oResponse.response && parseInt(oResponse.response.statusCode, 10) >= 400 && !oResponse.__changeResponses) {
              aErrors.push("HTTP " + oResponse.response.statusCode);
            }
          });
          if (aErrors.length) {
            MessageBox.error("Speichern fehlgeschlagen:\n" + aErrors.join("\n"));
          } else {
            MessageToast.show("Änderungen gespeichert.");
            // Amounts may have changed -> refresh the chart
            that._refreshPlantChart();
          }
        },
        error: function (oError) {
          var sMsg = (oError && oError.responseText) || "Unbekannter Fehler";
          MessageBox.error("Speichern fehlgeschlagen:\n" + sMsg);
        }
      });
    },

    onResetChanges: function () {
      var oModel = this.getView().getModel("v2");
      oModel.resetChanges();
      MessageToast.show("Änderungen verworfen.");
    },

    // --- Analytical part: column chart --------------------------------------

    // Short format for the chart values: whole francs without decimals
    // ("CHF 5'588").
    _fmtCHF: function (v) {
      return "CHF " + Number(v || 0).toLocaleString("de-CH",
        { minimumFractionDigits: 0, maximumFractionDigits: 0 });
    },

    _refreshAnalytics: function () {
      return this._refreshPlantChart();
    },

    // Chart data via server-side aggregation over the V4 model:
    // $apply with groupby((plant, storeName), aggregate(totalAmount
    // with sum)) – the server calculates, so the columns always show
    // the current total amount per store (no hard-coded values).
    _refreshPlantChart: function () {
      var oModel = this.getView().getModel("v4");
      if (!oModel) { return Promise.resolve(); }
      var that = this;
      var oLB = oModel.bindList("/PurchaseRequests", null, null, null, {
        $$aggregation: {
          aggregate: { totalAmount: { with: "sum" } },
          group: { plant: {}, storeName: {} }
        }
      });
      return oLB.requestContexts(0, 100).then(function (aCtx) {
        var aRows = aCtx.map(function (c) {
          var o = c.getObject() || {};
          return {
            plant: o.plant || "",
            storeName: o.storeName || "",
            total: Number(o.totalAmount || 0)
          };
        });
        that._renderPlantChart(aRows);
      }).catch(function () { /* Chart is display only, not a blocker */ });
    },

    // Display name of a store for the column label: "Filiale
    // Zürich HB (Beispiel)" -> "Zürich HB" (the plant comes before it).
    _plantShortName: function (oRow) {
      var s = (oRow.storeName || "")
        .replace(/^Filiale\s+/i, "")
        .replace(/\s*\(Beispiel\)\s*$/i, "");
      return s || oRow.plant;
    },

    // Visual filter as a real UI5 control (ColumnMicroChart):
    // one vertical column per store with amount > 0, height
    // proportional to the store total. The full amount stands
    // as displayValue above the column ("CHF 5'588") – unlike
    // with a donut legend, nothing is cut off.
    // Deliberately only ONE visual filter: amount by store.
    _renderPlantChart: function (aRows) {
      var oChart = this.byId("plantChart");
      var oEmpty = this.byId("plantEmpty");
      if (!oChart) { return; }
      var aPlants = (aRows || [])
        .filter(function (r) { return r.plant && r.total > 0; })
        .sort(function (a, b) { return String(a.plant).localeCompare(String(b.plant)); });
      oChart.destroyColumns();
      if (!aPlants.length) {
        oChart.setVisible(false);
        if (oEmpty) { oEmpty.setVisible(true); }
        return;
      }
      oChart.setVisible(true);
      if (oEmpty) { oEmpty.setVisible(false); }
      aPlants.forEach(function (r) {
        var oCol = new ColumnMicroChartData({
          label: r.plant + " " + this._plantShortName(r),
          value: Math.round(r.total * 100) / 100,
          displayValue: this._fmtCHF(r.total),
          color: "Neutral",
          press: [this.onPlantColumnPress, this]
        });
        // Remember plant + store name on the column (for press handler
        // and the active marker)
        oCol.data("plant", r.plant);
        oCol.data("storeName", r.storeName || "");
        oChart.addColumn(oCol);
      }, this);
      this._markActiveColumn();
    },

    // The column of the active store filter is marked via a CSS class on
    // its DOM element (ColumnMicroChartData has no
    // own selected state). Runs after every chart rendering
    // (event delegate in onInit) and after every filter change.
    _markActiveColumn: function () {
      var oChart = this.byId("plantChart");
      if (!oChart) { return; }
      var sActive = this._sPlantFilter || "";
      oChart.getColumns().forEach(function (oCol) {
        var $col = oCol.$();
        if ($col && $col.length) {
          $col.toggleClass("alpColActive", !!sActive && oCol.data("plant") === sActive);
        }
      });
    },

    // Column clicked: the visual filter is a single-store
    // filter. Clicking an inactive column sets the store filter;
    // clicking the active column again removes the filter.
    // It takes effect via onBeforeRebindTable at the next rebind.
    onPlantColumnPress: function (oEvent) {
      var oCol = oEvent.getSource();
      var sPlant = oCol.data("plant");
      this._sPlantFilter = this._sPlantFilter === sPlant ? "" : sPlant;
      this._refreshTable();
      this._markActiveColumn();
    },

    // "Show all" on the visual filter: reset the store filter
    onResetPlantFilter: function () {
      this._sPlantFilter = "";
      this._refreshTable();
      this._refreshAnalytics();
      this._markActiveColumn();
    },

    // --- Navigation to the detail view ------------------------------------

    // Navigation row action (arrow at the end of the row) of the Grid Table:
    // leads to the existing detail view (OData V4, route with
    // ID + IsActiveEntity as before). A simple click into a
    // cell deliberately does NOT navigate – it is meant to edit.
    onNavPress: function (oEvent) {
      var oCtx = null;
      var oRow = oEvent.getParameter("row");
      if (oRow && oRow.getBindingContext) {
        oCtx = oRow.getBindingContext();
      }
      if (!oCtx) {
        var iIndex = oEvent.getParameter("rowIndex");
        if (iIndex !== undefined && iIndex !== null) {
          oCtx = this.byId("innerTable").getContextByIndex(iIndex);
        }
      }
      if (oCtx) { this._navToDetail(oCtx.getObject()); }
    },

    _navToDetail: function (oReq) {
      if (!oReq || !oReq.ID) { return; }
      // Draft-enabled entity: the key consists of ID + IsActiveEntity,
      // both values must go into the route so that the detail view can bind exactly the
      // clicked (active or draft) instance.
      this.getOwnerComponent().getRouter().navTo("detail", {
        ID: oReq.ID,
        IsActiveEntity: String(oReq.IsActiveEntity === true)
      });
    },

    // --- Selection + workflow actions on the selection -------------------------

    // Selection in the Grid Table -> remember data objects (for the
    // workflow actions) and activate the action buttons
    onRowSelectionChange: function () {
      var oTable = this.byId("innerTable");
      var aRows = [];
      oTable.getSelectedIndices().forEach(function (iIndex) {
        var oCtx = oTable.getContextByIndex(iIndex);
        if (oCtx) { aRows.push(oCtx.getObject() || {}); }
      });
      this._aSelectedRows = aRows;
      this.getView().getModel("view").setProperty("/hasSelection", aRows.length > 0);
    },

    _clearSelection: function () {
      this.byId("innerTable").clearSelection();
      this._aSelectedRows = [];
      this.getView().getModel("view").setProperty("/hasSelection", false);
    },

    // Generic flow for the workflow actions on the selection:
    // per request a status pre-check (skip with reason), otherwise call
    // the CAP action via the V4 model with the current demo user ID
    // (unbound action, requestID as parameter – like the
    // email import in the inbox). The server enforces roles +
    // four-eyes rules; rejections are shown with the server message in the
    // result dialog.
    _runBulkAction: function (oCfg) {
      var aRows = (this._aSelectedRows || []).slice();
      if (!aRows.length) { return; }
      var oModel = this.getView().getModel("v4");
      var sUserId = this._userId();
      var aLines = [];
      var pChain = Promise.resolve();
      aRows.forEach(function (oReq) {
        var sLabel = (oReq.supplierName || "Antrag") + " (" + (oReq.quoteNumber || oReq.ID) + ")";
        if (oCfg.expectStatus && oReq.status !== oCfg.expectStatus) {
          aLines.push("• " + sLabel + ": übersprungen – " + oCfg.skipReason + " (Status: " + oReq.status + ")");
          return;
        }
        pChain = pChain.then(function () {
          var oAction = oModel.bindContext(oCfg.action + "(...)");
          oAction.setParameter("requestID", oReq.ID);
          oAction.setParameter("userId", sUserId);
          return oAction.execute().then(function () {
            aLines.push("• " + sLabel + ": " + oCfg.doneText);
          }).catch(function (e) {
            aLines.push("• " + sLabel + ": abgelehnt – " + fnErrorText(e));
          });
        });
      });
      var that = this;
      pChain.then(function () {
        MessageBox.information(aLines.join("\n"), { title: oCfg.title + " – Ergebnis" });
        that._clearSelection();
        that._refreshTable();
        that._refreshAnalytics();
      });
    },

    // List action "Review": status Entwurf -> Geprueft (reviewer only,
    // creator != reviewer; items < 0.80 must be confirmed beforehand)
    onReviewSelected: function () {
      this._runBulkAction({
        title: "Prüfen",
        action: "/markReviewed",
        expectStatus: "Entwurf",
        skipReason: "nur Entwürfe können geprüft werden",
        doneText: "als geprüft markiert"
      });
    },

    // List action "Approve": status Geprueft -> Freigegeben
    // (approver only, reviewer != approver)
    onReleaseSelected: function () {
      this._runBulkAction({
        title: "Genehmigen",
        action: "/release",
        expectStatus: "Geprueft",
        skipReason: "nur geprüfte Anträge können genehmigt werden",
        doneText: "freigegeben"
      });
    },

    // List action: for each selected request in status
    // "Freigegeben" create the purchase order (from approval onwards any
    // user may do this; poCreatedBy = currently selected demo user). Other
    // statuses are skipped. At the end a result list appears
    // per request: PO number or blocking reason.
    onCreatePoForSelected: function () {
      var aRows = (this._aSelectedRows || []).slice();
      if (!aRows.length) { return; }
      var oModel = this.getView().getModel("v4");
      var sUserId = this._userId();
      var aLines = [];
      var pChain = Promise.resolve();
      aRows.forEach(function (oReq) {
        var sLabel = (oReq.supplierName || "Antrag") + " (" + (oReq.quoteNumber || oReq.ID) + ")";
        if (oReq.status !== "Freigegeben") {
          aLines.push("• " + sLabel + ": übersprungen – nicht freigegeben (Status: " + oReq.status + ")");
          return;
        }
        pChain = pChain.then(function () {
          var oAction = oModel.bindContext("/createPurchaseOrder(...)");
          oAction.setParameter("requestID", oReq.ID);
          oAction.setParameter("userId", sUserId);
          return oAction.execute().then(function () {
            var oRes = {};
            try { oRes = oAction.getBoundContext().getObject() || {}; } catch (e) { /* Result optional */ }
            if (oRes.poNumber) {
              aLines.push("• " + sLabel + ": Bestellung " + oRes.poNumber + " angelegt");
            } else {
              // The server delivers the RETURN table also in the error case:
              // show the first E message as the blocking reason.
              aLines.push("• " + sLabel + ": nicht angelegt – " + (oRes.message || "Fehler bei der Anlage"));
            }
          }).catch(function (e) {
            aLines.push("• " + sLabel + ": Fehler – " + fnErrorText(e));
          });
        });
      });
      var that = this;
      pChain.then(function () {
        MessageBox.information(aLines.join("\n"), { title: "Bestellung anlegen – Ergebnis" });
        that._clearSelection();
        that._refreshTable();
        that._refreshAnalytics();
      });
    },

    // --- Intake channels (upload / photo / examples) --------------------------------

    onAfterRendering: function () {
      var that = this;
      // Apply the column widths safely also after rendering
      // (in case the columns were not there yet at the first rebind)
      this._applyColumnWidths();
      this._applyReadOnlyColumns();
      [["scan2poPhotoInput", "Photo"], ["scan2poPdfInput", "PDF"]].forEach(function (pair) {
        var el = document.getElementById(pair[0]);
        if (el && !el._scan2poBound) {
          el._scan2poBound = true;
          el.addEventListener("change", function () {
            that._onFilesSelected(el.files, pair[1]);
            el.value = ""; // make the same file selectable again afterwards
          });
        }
      });
    },

    // Switch demo user: keep the role in the session model in sync
    onUserChange: function (oEvent) {
      var sId = oEvent.getParameter("selectedItem").getKey();
      var oSession = this.getOwnerComponent().getModel("session");
      oSession.setProperty("/currentUserId", sId);
      oSession.setProperty("/currentRole", ROLES[sId]);
    },

    _userId: function () {
      return this.getOwnerComponent().getModel("session").getProperty("/currentUserId");
    },

    onInboxPress: function () {
      this.getOwnerComponent().getRouter().navTo("inbox");
    },

    // capture="environment" in the input opens the camera directly on the phone
    onPhotoPress: function () { document.getElementById("scan2poPhotoInput").click(); },
    onPdfPress: function () { document.getElementById("scan2poPdfInput").click(); },

    // Built-in example quotes: no file access needed, the scenarios
    // run through the same pipeline (extraction is a mock, the variant selects
    // the scenario):
    //  A = standard quote (happy path), B = quote with problems
    //  (exceptions at PO creation), C = expired / plant closed.
    onSampleA: function () {
      this._createAndExtract({ fileName: "beispielrechnung.pdf", sourceType: "PDF", pageCount: 1, sample: true, variant: "retail", label: "Beispiel A (Standard-Angebot)" });
    },
    onSampleB: function () {
      this._createAndExtract({ fileName: "beispiel-angebot-probleme.pdf", sourceType: "PDF", pageCount: 1, sample: true, variant: "problems", label: "Beispiel B (Angebot mit Problemen)" });
    },
    onSampleC: function () {
      this._createAndExtract({ fileName: "beispiel-angebot-abgelaufen.pdf", sourceType: "PDF", pageCount: 1, sample: true, variant: "expired", label: "Beispiel C (Abgelaufen / Betrieb geschlossen)" });
    },
    onSampleD: function () {
      this._createAndExtract({ fileName: "beispiel-neueroeffnung.pdf", sourceType: "PDF", pageCount: 1, sample: true, variant: "opening", label: "Beispiel D (Neueröffnung Filiale)" });
    },
    onSampleE: function () {
      this._createAndExtract({ fileName: "beispiel-baeckerei.pdf", sourceType: "PDF", pageCount: 1, sample: true, variant: "bakery", label: "Beispiel E (Lokaler Direktlieferant)" });
    },

    _onFilesSelected: function (files, sourceType) {
      if (!files || !files.length) { return; }
      var aFiles = Array.prototype.slice.call(files);
      var oFile = aFiles[0];
      var that = this;
      // With several photos show only the first name, the rest as "+n"
      var sName = aFiles.length > 1 ? oFile.name + " (+" + (aFiles.length - 1) + ")" : oFile.name;
      // File guard + read the bytes of the FIRST file: the guard runs
      // here BEFORE any request creation (on rejection no request
      // is created at all) and the server checks again on takeover. Only
      // the first file is stored as the original document (with
      // several photos the first one counts – documented demo limit).
      oFile.arrayBuffer().then(function (buf) {
        var sError = that._checkUploadBytes(buf);
        if (sError) { MessageBox.error(sError); return; }
        that._createAndExtract({
          fileName: sName,
          sourceType: sourceType,
          pageCount: aFiles.length,
          sample: false,
          variant: "retail",
          fileContent: that._toBase64(buf),
          fileMimeType: oFile.type || ""
        });
      }).catch(function () {
        MessageBox.error("Die Datei konnte nicht gelesen werden.");
      });
    },

    // Client-side file guard (mirror of the server check in
    // srv/service.js): whitelist PDF/JPG/PNG via the magic bytes –
    // a renamed text file is detected – plus 10 MB limit.
    // Type/size sanity guard, NOT a virus scan.
    _checkUploadBytes: function (buf) {
      if (buf.byteLength > 10 * 1024 * 1024) {
        return "Datei zu gross: Maximal 10 MB sind erlaubt.";
      }
      var a = new Uint8Array(buf.slice(0, 5));
      var bPdf = a[0] === 0x25 && a[1] === 0x50 && a[2] === 0x44 && a[3] === 0x46 && a[4] === 0x2D; // %PDF-
      var bJpg = a[0] === 0xFF && a[1] === 0xD8 && a[2] === 0xFF;
      var bPng = a[0] === 0x89 && a[1] === 0x50 && a[2] === 0x4E && a[3] === 0x47;
      if (!bPdf && !bJpg && !bPng) {
        return "Dateityp nicht erlaubt: Es werden nur PDF, JPG und PNG akzeptiert. Geprüft wird die Datei-Signatur (Magic Bytes), nicht nur die Endung.";
      }
      return null;
    },

    _toBase64: function (buf) {
      var aBytes = new Uint8Array(buf);
      var sBin = "";
      for (var i = 0; i < aBytes.length; i += 0x8000) {
        sBin += String.fromCharCode.apply(null, aBytes.subarray(i, i + 0x8000));
      }
      return btoa(sBin);
    },

    _createAndExtract: function (oInfo) {
      var oModel = this.getView().getModel("v4");
      var oList = oModel.bindList("/PurchaseRequests");
      var oCtx = oList.create({
        sourceFileName: oInfo.fileName,
        sourceType: oInfo.sourceType,
        pageCount: oInfo.pageCount,
        status: "Entwurf"
      });
      var that = this;
      oCtx.created().then(function () {
        var oAction = oModel.bindContext("/uploadAndExtract(...)", oCtx);
        oAction.setParameter("requestID", oCtx.getProperty("ID"));
        oAction.setParameter("fileName", oInfo.fileName);
        oAction.setParameter("sourceType", oInfo.sourceType);
        oAction.setParameter("pageCount", oInfo.pageCount);
        oAction.setParameter("userId", that._userId());
        oAction.setParameter("variant", oInfo.variant || "retail");
        // Original document (only real uploads): bytes go to the server,
        // which stores them as a SourceDocument after the file guard.
        if (oInfo.fileContent) {
          oAction.setParameter("fileContent", oInfo.fileContent);
          oAction.setParameter("fileMimeType", oInfo.fileMimeType || "");
        }
        return oAction.execute();
      }).then(function () {
        MessageToast.show(oInfo.sample
          ? (oInfo.label || "Beispiel-Angebot") + " übernommen – Extraktion (Mock) abgeschlossen"
          : (oInfo.sourceType === "Photo"
            ? oInfo.pageCount + " Foto(s) übernommen – zu PDF gemerged, Extraktion (Mock) abgeschlossen"
            : "PDF übernommen – Extraktion (Mock) abgeschlossen"));
        // Pull SmartTable + chart to the new data state
        that._refreshTable();
        that._refreshAnalytics();
      }).catch(function (e) {
        MessageToast.show("Fehler: " + fnErrorText(e));
      });
    }
  });
});
