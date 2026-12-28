sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/m/MessageToast",
  "sap/m/MessageBox",
  "sap/ui/model/json/JSONModel",
  "sap/ui/model/Filter",
  "sap/ui/model/FilterOperator",
  "sap/ui/model/Sorter",
  "sap/m/SelectDialog",
  "sap/m/StandardListItem",
  "sap/suite/ui/microchart/ColumnMicroChartData"
], function (Controller, MessageToast, MessageBox, JSONModel, Filter, FilterOperator, Sorter, SelectDialog, StandardListItem, ColumnMicroChartData) {
  "use strict";
  // Die Eingaenge (F1 PDF-Upload / F1a Foto-Aufnahme / integriertes
  // Beispiel-Angebot) erzeugen je einen neuen Antrag und rufen danach
  // dieselbe CAP-Action uploadAndExtract auf. Unterschied ist nur
  // sourceType + pageCount (Foto: Anzahl der Bilder, die serverseitig in
  // Aufnahmereihenfolge zu einer PDF gemerged werden, F1c).
  // Bei jeder Action wird die ID des aktiven Demo-Benutzers (Session-Modell)
  // als userId mitgegeben – der Server prueft die Rolle (Funktionstrennung).
  // Die Seite ist als Analytical List Page gestaltet: der Visual Filter
  // (ColumnMicroChart, Betrag nach Filiale) wird per serverseitiger
  // $apply-Aggregation aus ALLEN Antraegen berechnet, die Filterleiste
  // wirkt nur auf die Tabelle. Lieferant/Filiale sind Inputs mit Suchhilfe
  // (Value Help) und Vorschlagsliste; die Vorschlagsdaten stehen im
  // "vh"-Modell.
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

  return Controller.extend("scan2po.review.controller.List", {

    onInit: function () {
      // Aktiver Filial-Filter des Visual Filters (Werksnummer oder "")
      this._sPlantFilter = "";
      // View-Modell fuer die Listen-Aktions-Buttons: aktiv nur mit Auswahl
      this.getView().setModel(new JSONModel({ hasSelection: false }), "view");
      // Vorschlags-/Suchhilfe-Daten fuer die Filter-Inputs (Lieferant/Filiale)
      this.getView().setModel(new JSONModel({ suppliers: [], plants: [] }), "vh");
      this._aSuppliers = [];
      this._aPlants = [];
      // Saeulen-Chart aktualisieren, sobald die Tabelle neue Daten hat
      this.byId("requestsTable").attachUpdateFinished(function () {
        this._refreshAnalytics();
      }, this);
      // Aktive Saeule nach jedem Rendering markieren (die Saeulen werden
      // bei jedem Refresh neu aufgebaut, die Markierung muss nachziehen)
      var oChart = this.byId("plantChart");
      if (oChart) {
        var that = this;
        oChart.addEventDelegate({
          onAfterRendering: function () { that._markActiveColumn(); }
        });
      }
      this._applySort();
      // Suchhilfe-Dialoge SOFORT anlegen und als Dependents registrieren.
      // Vorher wurden sie erst im valueHelpRequest-Handler lazy erzeugt und
      // im selben Tick geoeffnet – mit einer Items-Bindung, deren Daten
      // (vh-Modell) zu dem Zeitpunkt oft noch gar nicht geladen waren;
      // der Dialog kam dann leer bzw. gar nicht hoch. Jetzt: Dialoge
      // existieren ab onInit, das vh-Modell wird explizit gesetzt und
      // _openValueHelp wartet bei Bedarf die Daten ab.
      this._vhDialogs = {};
      try {
        this._vhDialogs = {
          supplier: this._createValueHelpDialog("supplier"),
          plant: this._createValueHelpDialog("plant")
        };
        Object.keys(this._vhDialogs).forEach(function (sKind) {
          this.getView().addDependent(this._vhDialogs[sKind]);
        }, this);
      } catch (e) {
        // Die Suchhilfe darf NIE die ganze View mitreissen: Fehler nur
        // loggen; die Dialoge werden beim ersten Oeffnen erneut versucht
        // (siehe _openValueHelp). Genau dieser Fehler trat mit
        // bindItems auf und legte die komplette Listenansicht lahm.
        console.error("Suchhilfe-Dialoge konnten nicht angelegt werden", e);
        this._vhDialogs = {};
      }
    },

    // Betrag in der Tabelle: Schweizer Zahlenformat (1'312.00),
    // die Waehrung kommt als Unit daneben ({currency}).
    fmtAmount: function (v) {
      if (v === null || v === undefined || v === "") { return ""; }
      return Number(v).toLocaleString("de-CH",
        { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    },

    // --- Analytical-Teil: Saeulen-Chart, Filter-Optionen --------------------

    // Kurzes Format fuer die Chart-Werte: ganze Franken ohne Dezimalen
    // ("CHF 5'588").
    _fmtCHF: function (v) {
      return "CHF " + Number(v || 0).toLocaleString("de-CH",
        { minimumFractionDigits: 0, maximumFractionDigits: 0 });
    },

    _refreshAnalytics: function () {
      var oModel = this.getView().getModel();
      if (!oModel) { return Promise.resolve(); }
      var oLB = oModel.bindList("/PurchaseRequests");
      var that = this;
      // Saeulen-Chart separat per $apply-Aggregation laden (Fehler dort
      // duerfen die Wertelisten-Aktualisierung nicht blocken)
      this._refreshPlantChart();
      return oLB.requestContexts(0, 500).then(function (aCtx) {
        var aData = aCtx.map(function (c) { return c.getObject() || {}; });
        that._fillFilterOptions(aData);
      }).catch(function () { /* Analytics sind Anzeige, kein Blocker */ });
    },

    // Chart-Daten per serverseitiger Aggregation: $apply mit
    // groupby((plant, storeName), aggregate(totalAmount with sum)) –
    // der Server rechnet, die Saeulen zeigen also immer den aktuellen
    // Gesamtbetrag pro Filiale (keine hartcodierten Werte). UI5 1.120
    // unterstuetzt dafuer die $$aggregation-Bindung (das Aggregat traegt
    // denselben Namen wie die aggregierte Eigenschaft).
    _refreshPlantChart: function () {
      var oModel = this.getView().getModel();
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
      }).catch(function () { /* Chart ist Anzeige, kein Blocker */ });
    },

    // Anzeigename einer Filiale fuer das Saeulen-Label: "Filiale
    // Zürich HB (Beispiel)" -> "Zürich HB" (das Werk kommt davor).
    _plantShortName: function (oRow) {
      var s = (oRow.storeName || "")
        .replace(/^Filiale\s+/i, "")
        .replace(/\s*\(Beispiel\)\s*$/i, "");
      return s || oRow.plant;
    },

    // Visual Filter als echtes UI5-Control (ColumnMicroChart):
    // eine vertikale Saeule pro Filiale mit Betrag > 0, Hoehe
    // proportional zum Filial-Gesamtbetrag. Der volle Betrag steht
    // als displayValue ueber der Saeule ("CHF 5'588") – anders als
    // bei der frueheren Donut-Legende wird nichts abgeschnitten.
    // Ersetzt das InteractiveBarChart nach Status (Benutzerwahl);
    // bewusst nur EIN Visual Filter: Betrag nach Filiale.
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
        // Werk + Filialname an der Saeule merken (fuer press-Handler
        // und die Aktiv-Markierung)
        oCol.data("plant", r.plant);
        oCol.data("storeName", r.storeName || "");
        oChart.addColumn(oCol);
      }, this);
      this._markActiveColumn();
    },

    // Die Saeule des aktiven Filial-Filters wird per CSS-Klasse auf
    // ihrem DOM-Element markiert (ColumnMicroChartData hat keinen
    // eigenen Selected-Zustand). Laeuft nach jedem Chart-Rendering
    // (Event-Delegate in onInit) und nach jeder Filteraenderung.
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

    // Saeule angeklickt: der Visual Filter ist ein Einzel-Filial-
    // Filter. Klick auf eine inaktive Saeule setzt den Filial-Filter
    // (der Filialname wird – wie bei der Suchhilfe – ins Filiale-Input
    // geschrieben und von _applyFilters auf das Werk aufgeloest);
    // erneuter Klick auf die aktive Saeule hebt den Filter auf.
    onPlantColumnPress: function (oEvent) {
      var oCol = oEvent.getSource();
      var sPlant = oCol.data("plant");
      var oInput = this.byId("filterPlant");
      if (this._sPlantFilter === sPlant) {
        this._sPlantFilter = "";
        oInput.setValue("");
      } else {
        this._sPlantFilter = sPlant;
        oInput.setValue(oCol.data("storeName") || sPlant);
      }
      this._applyFilters();
      this._markActiveColumn();
    },

    // Vorschlags-/Suchhilfe-Daten aus den Antraegen ableiten: distinkte
    // Lieferanten und Filialen (Werk + Filialname) ins "vh"-Modell; die
    // Filter-Inputs bieten sie als Vorschlaege und in der Suchhilfe an.
    // Nur bei Aenderung neu setzen, damit offene Vorschlagslisten und
    // der getippte Text nicht bei jedem Refresh zurueckgesetzt werden.
    _fillFilterOptions: function (aData) {
      var mSup = {}, mPlant = {};
      aData.forEach(function (r) {
        if (r.supplierName) { mSup[r.supplierName] = r.supplierId || ""; }
        if (r.plant) { mPlant[r.plant] = r.storeName || r.plant; }
      });
      // Lieferanten inkl. Lieferantennummer (Kreditor-Nr. aus supplierId),
      // damit Suchhilfe und Vorschlagsliste Nummer + Name zeigen koennen.
      var aSuppliers = Object.keys(mSup).sort().map(function (k) {
        return { id: mSup[k], name: k };
      });
      var aPlants = Object.keys(mPlant).sort().map(function (k) {
        return { plant: k, storeName: mPlant[k] };
      });
      var oVh = this.getView().getModel("vh");
      if (JSON.stringify(oVh.getProperty("/suppliers")) !== JSON.stringify(aSuppliers)) {
        oVh.setProperty("/suppliers", aSuppliers);
        this._aSuppliers = aSuppliers;
      }
      if (JSON.stringify(oVh.getProperty("/plants")) !== JSON.stringify(aPlants)) {
        oVh.setProperty("/plants", aPlants);
        this._aPlants = aPlants;
      }
    },

    // --- Filter / Sortierung ------------------------------------------------

    // "Alle anzeigen" am Visual Filter: Filial-Filter zuruecksetzen
    // (Input leeren, Markierung loeschen, Tabelle wieder ungefiltert)
    onResetPlantFilter: function () {
      this._sPlantFilter = "";
      this.byId("filterPlant").setValue("");
      this._applyFilters();
      this._refreshAnalytics();
      this._markActiveColumn();
    },

    onFilterChange: function () { this._applyFilters(); },
    onSearchLive: function () { this._applyFilters(); },
    // Lieferant-/Filiale-Input: Auswahl aus Vorschlaegen oder getippter
    // Text (change / suggestionItemSelected) -> Filter neu anwenden.
    // Beim Filiale-Input zieht die Saeulen-Markierung mit: zeigt der
    // Text auf ein anderes Werk als der Chart-Filter, gilt der Text.
    onFilterInputChange: function (oEvent) {
      if (oEvent && oEvent.getSource() === this.byId("filterPlant")) {
        var sKey = this._resolvedPlantKey();
        if (sKey !== (this._sPlantFilter || "")) {
          this._sPlantFilter = sKey;
          this._markActiveColumn();
        }
      }
      this._applyFilters();
    },

    // Schluessel einer ComboBox: der gewaehlte Item-Schluessel; wurde der
    // Text von Hand getippt, wird er ueber den Item-Text aufgeloest
    // (z. B. "Geprüft" -> "Geprueft"). Kein Treffer = kein Filter.
    _comboKey: function (sId) {
      var oCb = this.byId(sId);
      var sKey = oCb.getSelectedKey();
      if (sKey) { return sKey; }
      var sVal = (oCb.getValue() || "").trim().toLowerCase();
      if (!sVal) { return ""; }
      var aItems = oCb.getItems();
      for (var i = 0; i < aItems.length; i++) {
        if ((aItems[i].getText() || "").trim().toLowerCase() === sVal) {
          return aItems[i].getKey();
        }
      }
      return "";
    },

    // --- Suchhilfe (Value Help) fuer Lieferant / Filiale --------------------
    // SelectDialog mit eingebautem Suchfeld ueber den distinkten Werten
    // aus den Daten ("vh"-Modell). Die Auswahl schreibt den Anzeigetext
    // ins Input; _applyFilters loest ihn auf den Filter auf.
    // Die Dialoge werden in onInit angelegt (nicht mehr lazy im Handler)
    // und bekommen das vh-Modell explizit gesetzt; geoeffnet wird erst,
    // wenn die Werteliste gefuellt ist (sonst laedt _openValueHelp nach).

    onSupplierValueHelp: function () { this._openValueHelp("supplier"); },
    onPlantValueHelp: function () { this._openValueHelp("plant"); },

    _createValueHelpDialog: function (sKind) {
      var bSupplier = sKind === "supplier";
      var that = this;
      var oDialog = new SelectDialog({
        title: bSupplier ? "Lieferant wählen" : "Filiale wählen",
        noDataText: "Keine Einträge vorhanden",
        confirm: function (oEvent) {
          var oItem = oEvent.getParameter("selectedItem");
          if (oItem) {
            that.byId(bSupplier ? "filterSupplier" : "filterPlant")
              .setValue(oItem.getTitle());
            if (!bSupplier) {
              // Chart-Markierung an die Suchhilfe-Auswahl angleichen
              that._sPlantFilter = that._resolvedPlantKey();
              that._markActiveColumn();
            }
            that._applyFilters();
          }
        }
      });
      oDialog.setModel(this.getView().getModel("vh"), "vh");
      // ACHTUNG: bindAggregation("items", ...) statt bindItems(...).
      // Die items-Aggregation von sap.m.SelectDialog ist eine
      // Forwarding-Aggregation (forwardBinding auf die interne Liste);
      // fuer solche Aggregationen generiert UI5 KEINE Convenience-
      // Methode bindItems() – der Aufruf wirft
      // "oDialog.bindItems is not a function" (Browser-Console des
      // Benutzers, UI5 1.120). In XML-Fragmenten macht der Parser
      // intern dasselbe wie bindAggregation, darum funktioniert die
      // Deklaration dort. Hier in JS ist bindAggregation der korrekte Weg.
      oDialog.bindAggregation("items", {
        path: bSupplier ? "vh>/suppliers" : "vh>/plants",
        template: new StandardListItem({
          title: bSupplier ? "{vh>name}" : "{vh>storeName}",
          description: bSupplier ? "Kreditor {vh>id}" : "Filiale {vh>plant}"
        }),
        templateShareable: false
      });
      return oDialog;
    },

    _openValueHelp: function (sKind) {
      var oDialog = this._vhDialogs && this._vhDialogs[sKind];
      if (!oDialog) {
        // Dialog fehlt (Anlage in onInit ist fehlgeschlagen): hier
        // erneut versuchen, aber nie werfen – die View muss leben.
        try {
          oDialog = this._createValueHelpDialog(sKind);
          this._vhDialogs[sKind] = oDialog;
          this.getView().addDependent(oDialog);
        } catch (e) {
          console.error("Suchhilfe-Dialog konnte nicht angelegt werden", e);
          return;
        }
      }
      var aData = sKind === "supplier" ? this._aSuppliers : this._aPlants;
      if (aData && aData.length) {
        oDialog.open();
      } else {
        // Werteliste noch leer (Daten noch nicht geladen): erst laden,
        // dann oeffnen – statt eines leeren Dialogs.
        this._refreshAnalytics().then(function () { oDialog.open(); });
      }
    },

    // Filiale-Input auf das Werk aufloesen: Anzeigetext (Filialname)
    // oder Werksnummer -> Werksnummer; kein Treffer -> "" (der Aufrufer
    // faellt dann auf einen Contains-Filter ueber den Filialnamen zurueck).
    _resolvedPlantKey: function () {
      var sPlantText = (this.byId("filterPlant").getValue() || "").trim();
      if (!sPlantText) { return ""; }
      var sPlantKey = "";
      this._aPlants.forEach(function (oP) {
        if (oP.plant === sPlantText ||
            oP.storeName.toLowerCase() === sPlantText.toLowerCase()) {
          sPlantKey = oP.plant;
        }
      });
      return sPlantKey;
    },

    _applyFilters: function () {
      var aFilters = [];
      var sStatus = this._comboKey("filterStatus");
      if (sStatus) {
        aFilters.push(new Filter("status", FilterOperator.EQ, sStatus));
      }
      // Lieferant-Input: exakter Treffer auf einen bekannten Lieferanten
      // -> EQ wie bisher; Freitext -> Contains auf dem Lieferantennamen;
      // leeres Input -> kein Filter.
      var sSup = (this.byId("filterSupplier").getValue() || "").trim();
      if (sSup) {
        var sSupExact = null;
        this._aSuppliers.forEach(function (oSup) {
          if (oSup.name.toLowerCase() === sSup.toLowerCase()) { sSupExact = oSup.name; }
        });
        aFilters.push(sSupExact
          ? new Filter("supplierName", FilterOperator.EQ, sSupExact)
          : new Filter("supplierName", FilterOperator.Contains, sSup));
      }
      // Filiale-Input: Anzeigetext ist der Filialname; Aufloesung auf das
      // Werk (EQ) ueber Filialname oder direkt ueber die Werksnummer;
      // Freitext -> Contains auf dem Filialnamen.
      var sPlantText = (this.byId("filterPlant").getValue() || "").trim();
      if (sPlantText) {
        var sPlantKey = this._resolvedPlantKey();
        aFilters.push(sPlantKey
          ? new Filter("plant", FilterOperator.EQ, sPlantKey)
          : new Filter("storeName", FilterOperator.Contains, sPlantText));
      }
      var sSrc = this._comboKey("filterSource");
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
            aLines.push("• " + sLabel + ": abgelehnt – " + fnErrorText(e));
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
            aLines.push("• " + sLabel + ": Fehler – " + fnErrorText(e));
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
      var oFile = aFiles[0];
      var that = this;
      // Bei mehreren Fotos nur den ersten Namen anzeigen, Rest als "+n"
      var sName = aFiles.length > 1 ? oFile.name + " (+" + (aFiles.length - 1) + ")" : oFile.name;
      // Datei-Guard + Bytes der ERSTEN Datei lesen: Der Guard laeuft
      // hier VOR jeder Antrag-Anlage (bei Ablehnung entsteht gar kein
      // Antrag) und der Server prueft bei der Uebernahme erneut. Nur
      // die erste Datei wird als Original-Beleg gespeichert (bei
      // mehreren Fotos zaehlt das erste – dokumentierte Demo-Grenze).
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

    // Clientseitiger Datei-Guard (Spiegel der Server-Pruefung in
    // srv/service.js): Whitelist PDF/JPG/PNG ueber die Magic Bytes –
    // eine umbenannte Textdatei wird erkannt – plus 10-MB-Limit.
    // Typ-/Groessen-Sanity-Guard, KEIN Virenscan.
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
        // Original-Beleg (nur echte Uploads): Bytes gehen an den Server,
        // der sie nach dem Datei-Guard als SourceDocument ablegt.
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
        oList.refresh();
        // Tabelle + Analytics ziehen ueber updateFinished nach
        that.byId("requestsTable").getBinding("items").refresh();
      }).catch(function (e) {
        MessageToast.show("Fehler: " + fnErrorText(e));
      });
    }
  });
});
