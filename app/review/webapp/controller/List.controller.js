sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/m/MessageToast",
  "sap/m/MessageBox",
  "sap/ui/model/json/JSONModel",
  "sap/ui/model/Filter",
  "sap/ui/model/FilterOperator",
  "sap/ui/model/Sorter",
  "sap/ui/core/Item",
  "sap/suite/ui/microchart/InteractiveDonutChartSegment"
], function (Controller, MessageToast, MessageBox, JSONModel, Filter, FilterOperator, Sorter, Item, InteractiveDonutChartSegment) {
  "use strict";
  // Die Eingaenge (F1 PDF-Upload / F1a Foto-Aufnahme / integriertes
  // Beispiel-Angebot) erzeugen je einen neuen Antrag und rufen danach
  // dieselbe CAP-Action uploadAndExtract auf. Unterschied ist nur
  // sourceType + pageCount (Foto: Anzahl der Bilder, die serverseitig in
  // Aufnahmereihenfolge zu einer PDF gemerged werden, F1c).
  // Bei jeder Action wird die ID des aktiven Demo-Benutzers (Session-Modell)
  // als userId mitgegeben – der Server prueft die Rolle (Funktionstrennung).
  // Die Seite ist als Analytical List Page gestaltet: KPI-Karten und der
  // Visual Filter (InteractiveDonutChart) werden aus ALLEN Antraegen
  // berechnet (eigene, ungefilterte List-Bindung), die Filterleiste
  // wirkt nur auf die Tabelle.
  var ROLES = { USER01: "Erfasser", USER02: "Pruefer", USER03: "Freigeber", USER04: "Einkaeufer" };
  var STATUS_LABEL = {
    Entwurf: "Entwurf", Geprueft: "Geprüft", Freigegeben: "Freigegeben",
    BestellungAngelegt: "Bestellung angelegt", Fehler: "Fehler"
  };
  // Semantische Farbe (sap.m.ValueColor) der Donut-Segmente: die Segmente
  // selbst zeichnet das Chart-Control in der qualitativen Chart-Palette,
  // die ValueColor erscheint als Farbmarker in der Legende des Controls.
  var STATUS_VALUE_COLOR = {
    Entwurf: "Neutral", Geprueft: "Good", Freigegeben: "Good",
    BestellungAngelegt: "Neutral", Fehler: "Error"
  };
  var STATUS_ORDER = ["Entwurf", "Geprueft", "Freigegeben", "BestellungAngelegt", "Fehler"];

  return Controller.extend("scan2po.review.controller.List", {

    onInit: function () {
      // View-Modell fuer die Listen-Aktions-Buttons: aktiv nur mit Auswahl
      this.getView().setModel(new JSONModel({ hasSelection: false }), "view");
      // KPI-Karten + Donut aktualisieren, sobald die Tabelle neue Daten hat
      this.byId("requestsTable").attachUpdateFinished(function () {
        this._refreshAnalytics();
      }, this);
      this._applySort();
    },

    // --- Analytical-Teil: KPIs, Donut, Filter-Optionen ---------------------

    _fmtCHF: function (v) {
      return "CHF " + Number(v || 0).toLocaleString("de-CH",
        { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    },

    _refreshAnalytics: function () {
      var oModel = this.getView().getModel();
      if (!oModel) { return; }
      var oLB = oModel.bindList("/PurchaseRequests");
      var that = this;
      oLB.requestContexts(0, 500).then(function (aCtx) {
        var aData = aCtx.map(function (c) { return c.getObject() || {}; });
        that._updateKpis(aData);
        that._renderDonut(aData);
        that._fillFilterOptions(aData);
      }).catch(function () { /* Analytics sind Anzeige, kein Blocker */ });
    },

    _statsByStatus: function (aData) {
      var m = {};
      STATUS_ORDER.forEach(function (s) { m[s] = { count: 0, sum: 0 }; });
      var total = { count: 0, sum: 0 };
      aData.forEach(function (r) {
        var fAmt = Number(r.totalAmount || 0);
        total.count += 1; total.sum += fAmt;
        if (m[r.status]) { m[r.status].count += 1; m[r.status].sum += fAmt; }
      });
      return { byStatus: m, total: total };
    },

    _updateKpis: function (aData) {
      var st = this._statsByStatus(aData);
      var set = function (id, txt) {
        var o = this.byId(id); if (o) { o.setText(txt); }
      }.bind(this);
      set("kpiTotalCount", String(st.total.count));
      set("kpiTotalSum", this._fmtCHF(st.total.sum));
      set("kpiEntwurfCount", String(st.byStatus.Entwurf.count));
      set("kpiEntwurfSum", this._fmtCHF(st.byStatus.Entwurf.sum));
      set("kpiGeprueftCount", String(st.byStatus.Geprueft.count));
      set("kpiGeprueftSum", this._fmtCHF(st.byStatus.Geprueft.sum));
      set("kpiFreigegebenCount", String(st.byStatus.Freigegeben.count));
      set("kpiFreigegebenSum", this._fmtCHF(st.byStatus.Freigegeben.sum));
      set("kpiBestelltCount", String(st.byStatus.BestellungAngelegt.count));
      set("kpiBestelltSum", this._fmtCHF(st.byStatus.BestellungAngelegt.sum));
    },

    // Visual Filter als echtes UI5-Control (InteractiveDonutChart):
    // ein Segment pro Status mit Betrag > 0. Die Legende des Controls
    // zeigt Label + displayedValue (% · CHF · Anzahl). Das Segment des
    // aktuell gesetzten Status-Filters wird als ausgewaehlt markiert.
    _renderDonut: function (aData) {
      var st = this._statsByStatus(aData);
      var oChart = this.byId("statusDonut");
      var oEmpty = this.byId("donutEmpty");
      if (!oChart) { return; }
      var sActive = this.byId("filterStatus").getSelectedKey();
      var aSeg = STATUS_ORDER.filter(function (s) { return st.byStatus[s].sum > 0; });
      oChart.destroySegments();
      if (!st.total.sum || !aSeg.length) {
        oChart.setVisible(false);
        if (oEmpty) { oEmpty.setVisible(true); }
        return;
      }
      oChart.setVisible(true);
      if (oEmpty) { oEmpty.setVisible(false); }
      oChart.setDisplayedSegments(aSeg.length);
      aSeg.forEach(function (s) {
        var oS = st.byStatus[s];
        var iPct = Math.round(oS.sum / st.total.sum * 100);
        var oSeg = new InteractiveDonutChartSegment({
          label: STATUS_LABEL[s],
          value: Math.round(oS.sum * 100) / 100,
          displayedValue: iPct + "% · " + this._fmtCHF(oS.sum) + " · " +
            oS.count + (oS.count === 1 ? " Beleg" : " Belege"),
          color: STATUS_VALUE_COLOR[s],
          selected: sActive === s
        });
        // Status-Schluessel am Segment merken (fuer selectionChanged);
        // Fallback ist der Abgleich ueber das (eindeutige) Label.
        oSeg.data("status", s);
        oChart.addSegment(oSeg);
      }, this);
    },

    // Segment im Donut angeklickt: der Visual Filter ist ein
    // Einzel-Status-Filter. Neu ausgewaehltes Segment -> Filter auf
    // diesen Status (andere Segmente abwaehlen); Abwahl des aktiven
    // Segments -> Filter zuruecksetzen. Das Control erlaubt Mehrfach-
    // auswahl, daher die anderen Segmente programmatisch abwaehlen
    // (_bDonutSync verhindert Rekursion ueber selectionChanged).
    onDonutSelectionChanged: function (oEvent) {
      if (this._bDonutSync) { return; }
      var oSegment = oEvent.getParameter("segment");
      if (!oSegment) { return; }
      var bSelected = oEvent.getParameter("selected");
      var sStatus = oSegment.data("status");
      if (!sStatus) {
        STATUS_ORDER.forEach(function (s) {
          if (STATUS_LABEL[s] === oSegment.getLabel()) { sStatus = s; }
        });
      }
      if (!sStatus) { return; }
      var oSel = this.byId("filterStatus");
      if (bSelected) {
        this._bDonutSync = true;
        this.byId("statusDonut").getSegments().forEach(function (oSeg) {
          if (oSeg !== oSegment && oSeg.getSelected()) { oSeg.setSelected(false); }
        });
        this._bDonutSync = false;
        oSel.setSelectedKey(sStatus);
      } else if (oSel.getSelectedKey() === sStatus) {
        oSel.setSelectedKey("");
      } else {
        return; // Abwahl eines nicht aktiven Segments: Filter unveraendert
      }
      this._applyFilters();
    },

    _fillFilterOptions: function (aData) {
      var fill = function (oSelect, aKeys, fnText) {
        if (!oSelect) { return; }
        var sCurrent = oSelect.getSelectedKey();
        var aItems = oSelect.getItems();
        var aExisting = aItems.map(function (i) { return i.getKey(); });
        var bSame = aExisting.length === aKeys.length + 1 &&
          aKeys.every(function (k) { return aExisting.indexOf(k) >= 0; });
        if (bSame) { return; }
        // Erstes Item ("Alle", key="") bleibt stehen, Rest neu aufbauen
        while (oSelect.getItems().length > 1) { oSelect.removeItem(1); }
        aKeys.forEach(function (k) {
          oSelect.addItem(new Item({ key: k, text: fnText(k) }));
        });
        oSelect.setSelectedKey(aExisting.indexOf(sCurrent) >= 0 || sCurrent === "" ? sCurrent : "");
      };
      var mSup = {}, mPlant = {};
      aData.forEach(function (r) {
        if (r.supplierName) { mSup[r.supplierName] = true; }
        if (r.plant) { mPlant[r.plant] = r.storeName || r.plant; }
      });
      fill(this.byId("filterSupplier"), Object.keys(mSup).sort(),
        function (k) { return k; });
      fill(this.byId("filterPlant"), Object.keys(mPlant).sort(),
        function (k) { return k + " – " + mPlant[k]; });
    },

    // --- Filter / Sortierung ------------------------------------------------

    onResetStatusFilter: function () {
      this.byId("filterStatus").setSelectedKey("");
      this._applyFilters();
      this._refreshAnalytics();
    },

    onFilterChange: function () { this._applyFilters(); },
    onSearchLive: function () { this._applyFilters(); },

    _applyFilters: function () {
      var aFilters = [];
      var sStatus = this.byId("filterStatus").getSelectedKey();
      if (sStatus) {
        aFilters.push(new Filter("status", FilterOperator.EQ, sStatus));
      }
      var sSup = this.byId("filterSupplier").getSelectedKey();
      if (sSup) {
        aFilters.push(new Filter("supplierName", FilterOperator.EQ, sSup));
      }
      var sPlant = this.byId("filterPlant").getSelectedKey();
      if (sPlant) {
        aFilters.push(new Filter("plant", FilterOperator.EQ, sPlant));
      }
      var sSrc = this.byId("filterSource").getSelectedKey();
      if (sSrc === "PDF") {
        // Echte Uploads: PDF-Kanal ohne die integrierten Beispiele
        aFilters.push(new Filter({ filters: [
          new Filter("sourceType", FilterOperator.EQ, "PDF"),
          new Filter("sourceFileName", FilterOperator.NotStartsWith, "beispiel")
        ], and: true }));
      } else if (sSrc === "Beispiel") {
        aFilters.push(new Filter({ filters: [
          new Filter("sourceType", FilterOperator.EQ, "PDF"),
          new Filter("sourceFileName", FilterOperator.StartsWith, "beispiel")
        ], and: true }));
      } else if (sSrc) {
        aFilters.push(new Filter("sourceType", FilterOperator.EQ, sSrc));
      }
      var sQ = (this.byId("searchField").getValue() || "").trim();
      if (sQ) {
        aFilters.push(new Filter({ filters: [
          new Filter("quoteNumber", FilterOperator.Contains, sQ),
          new Filter("supplierName", FilterOperator.Contains, sQ)
        ], and: false }));
      }
      this.byId("requestsTable").getBinding("items").filter(aFilters);
    },

    onSortChange: function () { this._applySort(); },

    _applySort: function () {
      var oSel = this.byId("sortSelect");
      var sKey = oSel ? oSel.getSelectedKey() : "created";
      var oSorter = sKey === "total" ? new Sorter("totalAmount", true)
        : sKey === "status" ? new Sorter("status", false)
        : new Sorter("createdAt", true);
      var oBinding = this.byId("requestsTable").getBinding("items");
      if (oBinding) { oBinding.sort(oSorter); }
    },

    // --- Navigation in die Detailansicht ------------------------------------

    // Zeile anklicken (ausserhalb der Checkbox) -> Detailansicht oeffnen.
    // In der Tabelle ist dafuer das itemPress-Event verdrahtet.
    onItemPress: function (oEvent) {
      this._navToDetail(oEvent.getParameter("listItem").getBindingContext());
    },

    _navToDetail: function (oContext) {
      if (!oContext) { return; }
      // Draft-faehige Entitaet: der Schluessel besteht aus ID + IsActiveEntity,
      // beide Werte muessen in die Route, damit die Detailansicht exakt die
      // angeklickte (aktive oder Draft-)Instanz binden kann.
      this.getOwnerComponent().getRouter().navTo("detail", {
        ID: oContext.getProperty("ID"),
        IsActiveEntity: String(oContext.getProperty("IsActiveEntity") === true)
      });
    },

    // --- Auswahl + Workflow-Aktionen auf der Auswahl -------------------------

    // Auswahl in der Tabelle -> Aktions-Buttons aktivieren
    onSelectionChange: function () {
      var oTable = this.byId("requestsTable");
      this.getView().getModel("view").setProperty(
        "/hasSelection", oTable.getSelectedItems().length > 0);
    },

    // Generischer Ablauf fuer die Workflow-Aktionen auf der Auswahl:
    // pro Antrag Status-Vorpruefung (Ueberspringen mit Grund), sonst die
    // CAP-Action mit der aktuellen Demo-Benutzer-ID aufrufen. Der Server
    // erzwingt Rollen + Vier-Augen-Regeln; Ablehnungen werden mit der
    // Server-Meldung im Ergebnis-Dialog ausgewiesen.
    _runBulkAction: function (oCfg) {
      var oTable = this.byId("requestsTable");
      var aContexts = oTable.getSelectedContexts();
      if (!aContexts.length) { return; }
      var oModel = this.getView().getModel();
      var sUserId = this._userId();
      var aLines = [];
      var pChain = Promise.resolve();
      aContexts.forEach(function (oCtx) {
        var oReq = oCtx.getObject() || {};
        var sLabel = (oReq.supplierName || "Antrag") + " (" + (oReq.quoteNumber || oReq.ID) + ")";
        if (oCfg.expectStatus && oReq.status !== oCfg.expectStatus) {
          aLines.push("• " + sLabel + ": übersprungen – " + oCfg.skipReason + " (Status: " + oReq.status + ")");
          return;
        }
        pChain = pChain.then(function () {
          var oAction = oModel.bindContext(oCfg.action + "(...)", oCtx);
          oAction.setParameter("requestID", oReq.ID);
          oAction.setParameter("userId", sUserId);
          return oAction.execute().then(function () {
            aLines.push("• " + sLabel + ": " + oCfg.doneText);
          }).catch(function (e) {
            aLines.push("• " + sLabel + ": abgelehnt – " + e.message);
          });
        });
      });
      var that = this;
      pChain.then(function () {
        MessageBox.information(aLines.join("\n"), { title: oCfg.title + " – Ergebnis" });
        oTable.removeSelections(true);
        that.getView().getModel("view").setProperty("/hasSelection", false);
        oTable.getBinding("items").refresh();
      });
    },

    // Listen-Aktion "Pruefen": Status Entwurf -> Geprueft (nur Pruefer,
    // Erfasser != Pruefer; Positionen < 0.80 muessen vorher bestaetigt sein)
    onReviewSelected: function () {
      this._runBulkAction({
        title: "Prüfen",
        action: "/markReviewed",
        expectStatus: "Entwurf",
        skipReason: "nur Entwürfe können geprüft werden",
        doneText: "als geprüft markiert"
      });
    },

    // Listen-Aktion "Genehmigen": Status Geprueft -> Freigegeben
    // (nur Freigeber, Pruefer != Freigeber)
    onReleaseSelected: function () {
      this._runBulkAction({
        title: "Genehmigen",
        action: "/release",
        expectStatus: "Geprueft",
        skipReason: "nur geprüfte Anträge können genehmigt werden",
        doneText: "freigegeben"
      });
    },

    // Listen-Aktion: fuer jeden ausgewaehlten Antrag im Status
    // "Freigegeben" die Bestellung anlegen (ab Freigabe darf das jeder
    // Benutzer; poCreatedBy = aktuell gewaehlter Demo-Benutzer). Andere
    // Status werden uebersprungen. Am Ende erscheint eine Ergebnisliste
    // pro Antrag: Bestellnummer oder Blockier-Grund.
    onCreatePoForSelected: function () {
      var oTable = this.byId("requestsTable");
      var aContexts = oTable.getSelectedContexts();
      if (!aContexts.length) { return; }
      var oModel = this.getView().getModel();
      var sUserId = this._userId();
      var aLines = [];
      var pChain = Promise.resolve();
      aContexts.forEach(function (oCtx) {
        var oReq = oCtx.getObject() || {};
        var sLabel = (oReq.supplierName || "Antrag") + " (" + (oReq.quoteNumber || oReq.ID) + ")";
        if (oReq.status !== "Freigegeben") {
          aLines.push("• " + sLabel + ": übersprungen – nicht freigegeben (Status: " + oReq.status + ")");
          return;
        }
        pChain = pChain.then(function () {
          var oAction = oModel.bindContext("/createPurchaseOrder(...)", oCtx);
          oAction.setParameter("requestID", oReq.ID);
          oAction.setParameter("userId", sUserId);
          return oAction.execute().then(function () {
            var oRes = {};
            try { oRes = oAction.getBoundContext().getObject() || {}; } catch (e) { /* Ergebnis optional */ }
            if (oRes.poNumber) {
              aLines.push("• " + sLabel + ": Bestellung " + oRes.poNumber + " angelegt");
            } else {
              // Server liefert die RETURN-Tabelle auch im Fehlerfall:
              // erste E-Meldung als Blockier-Grund anzeigen.
              aLines.push("• " + sLabel + ": nicht angelegt – " + (oRes.message || "Fehler bei der Anlage"));
            }
          }).catch(function (e) {
            aLines.push("• " + sLabel + ": Fehler – " + e.message);
          });
        });
      });
      var that = this;
      pChain.then(function () {
        MessageBox.information(aLines.join("\n"), { title: "Bestellung anlegen – Ergebnis" });
        oTable.removeSelections(true);
        that.getView().getModel("view").setProperty("/hasSelection", false);
        oTable.getBinding("items").refresh();
      });
    },

    // --- Eingaenge (Upload / Foto / Beispiele) --------------------------------

    onAfterRendering: function () {
      var that = this;
      [["scan2poPhotoInput", "Photo"], ["scan2poPdfInput", "PDF"]].forEach(function (pair) {
        var el = document.getElementById(pair[0]);
        if (el && !el._scan2poBound) {
          el._scan2poBound = true;
          el.addEventListener("change", function () {
            that._onFilesSelected(el.files, pair[1]);
            el.value = ""; // gleiche Datei danach erneut waehlbar machen
          });
        }
      });
    },

    // Demo-Benutzer wechseln: Rolle im Session-Modell synchron halten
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

    // capture="environment" im Input oeffnet auf dem Handy direkt die Kamera
    onPhotoPress: function () { document.getElementById("scan2poPhotoInput").click(); },
    onPdfPress: function () { document.getElementById("scan2poPdfInput").click(); },

    // Integrierte Beispiel-Angebote: kein Dateizugriff noetig, die Szenarien
    // laufen durch dieselbe Pipeline (Extraktion ist Mock, Variante waehlt
    // das Szenario):
    //  A = Standard-Angebot (Happy Path), B = Angebot mit Problemen
    //  (Ausnahmen bei der Bestellanlage), C = Abgelaufen / Betrieb geschlossen.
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
      // Bei mehreren Fotos nur den ersten Namen anzeigen, Rest als "+n"
      var sName = aFiles.length > 1 ? aFiles[0].name + " (+" + (aFiles.length - 1) + ")" : aFiles[0].name;
      this._createAndExtract({
        fileName: sName,
        sourceType: sourceType,
        pageCount: aFiles.length,
        sample: false,
        variant: "retail"
      });
    },

    _createAndExtract: function (oInfo) {
      var oModel = this.getView().getModel();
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
        return oAction.execute();
      }).then(function () {
        MessageToast.show(oInfo.sample
          ? (oInfo.label || "Beispiel-Angebot") + " übernommen – Extraktion (Mock) abgeschlossen"
          : (oInfo.sourceType === "Photo"
            ? oInfo.pageCount + " Foto(s) übernommen – zu PDF gemerged, Extraktion (Mock) abgeschlossen"
            : "PDF übernommen – Extraktion (Mock) abgeschlossen"));
        oList.refresh();
        // Tabelle + Analytics ziehen ueber updateFinished nach
        that.byId("requestsTable").getBinding("items").refresh();
      }).catch(function (e) {
        MessageToast.show("Fehler: " + e.message);
      });
    }
  });
});
