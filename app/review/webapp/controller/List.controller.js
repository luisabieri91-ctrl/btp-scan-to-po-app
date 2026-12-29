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
  // Listenansicht nach der SmartTable-Migration (LOCAL_RUN Abschnitt 13).
  //
  // Modell-Split: Die SmartTable + SmartFilterBar arbeiten mit dem
  // OData-V2-Endpunkt (/odata/v2/scan-to-po) – Smart Controls brauchen
  // ein V2-Modell als UNBENANNTES Modell. Darum setzt onInit das
  // V2-Modell als Default-Modell dieser View (und zusaetzlich direkt
  // auf den beiden Smart Controls); das V4-Modell der Komponente
  // bleibt unter dem Namen "v4" erreichbar und bedient weiterhin:
  // Upload-/Workflow-Aktionen, die Chart-Aggregation und – ueber die
  // eigene View – die Detailansicht (dort gilt weiter das
  // Komponenten-Default-Modell V4).
  //
  // Die Eingaenge (F1 PDF-Upload / F1a Foto-Aufnahme / integrierte
  // Beispiel-Angebote) erzeugen je einen neuen Antrag und rufen danach
  // dieselbe CAP-Action uploadAndExtract auf. Unterschied ist nur
  // sourceType + pageCount (Foto: Anzahl der Bilder, die serverseitig in
  // Aufnahmereihenfolge zu einer PDF gemerged werden, F1c).
  // Bei jeder Action wird die ID des aktiven Demo-Benutzers (Session-Modell)
  // als userId mitgegeben – der Server prueft die Rolle (Funktionstrennung).
  // Die Seite ist als Analytical List Page gestaltet: der Visual Filter
  // (ColumnMicroChart, Betrag nach Filiale) wird per serverseitiger
  // $apply-Aggregation (V4) aus ALLEN Antraegen berechnet; sein
  // Filial-Filter wird in onBeforeRebindTable als zusaetzlicher Filter
  // an die SmartTable-Bindung gegeben.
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
      var oComponent = this.getOwnerComponent();
      var oView = this.getView();
      var oV2 = oComponent.getModel("v2");
      // V2 als Default-Modell dieser View (SmartTable/SmartFilterBar
      // lesen ihr OData-Modell unbenannt) und zusaetzlich direkt auf
      // den Smart Controls gesetzt, damit sie nie das V4-Modell sehen.
      // V4 bleibt als benanntes Modell "v4" fuer Aktionen/Chart.
      oView.setModel(oV2);
      oView.setModel(oComponent.getModel(), "v4");
      this.byId("smartTable").setModel(oV2);
      this.byId("smartFilterBar").setModel(oV2);
      // Aktiver Filial-Filter des Visual Filters (Werksnummer oder "")
      this._sPlantFilter = "";
      // Ausgewaehlte Zeilen der Grid Table als reine Datenobjekte
      // (aus den V2-Kontexten); die Workflow-Aktionen laufen ueber V4.
      this._aSelectedRows = [];
      // View-Modell fuer die Listen-Aktions-Buttons: aktiv nur mit Auswahl
      oView.setModel(new JSONModel({ hasSelection: false }), "view");
      // Aktive Saeule nach jedem Rendering markieren (die Saeulen werden
      // bei jedem Refresh neu aufgebaut, die Markierung muss nachziehen)
      var oChart = this.byId("plantChart");
      if (oChart) {
        var that = this;
        oChart.addEventDelegate({
          onAfterRendering: function () { that._markActiveColumn(); }
        });
      }
      this._refreshAnalytics();
    },

    // --- SmartTable: Rebind-Hook + Aktualisierung ---------------------------

    // Vor jedem (Re-)Bind der SmartTable: den Filial-Filter des Visual
    // Filters als zusaetzlichen Filter an die Bindung geben (wird mit
    // den SmartFilterBar-Filtern UND-verknuepft) und den Chart auf den
    // aktuellen Datenstand ziehen.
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

    // Spaltenbreiten der Grid Table (LOCAL_RUN Abschnitt 15): Die
    // SmartTable-Standardbreiten schnitten die Nummern-Spalten ab
    // ("10…" statt 100001) und liessen gleichzeitig grosse Luecken
    // (v. a. in der Lieferanten-Spalte). Hier bekommt jede Spalte
    // eine Breite nach ihrem laengsten Inhalt: Nummern
    // (Lieferantennr./Filialnr.) knapp und vollstaendig sichtbar,
    // Namen so breit wie ihr laengster Wert (die Eingabefelder
    // teilen sich die Zelle mit einem Value-Help- bzw. Kalender-
    // Icon, das ist eingerechnet), der Rest nach Textlaenge.
    // Die Zuordnung laeuft ueber die Sortier-/Filter-Property der
    // Spalte (von der SmartTable aus den LineItem-Annotationen
    // gesetzt), nicht ueber die Position – so ueberlebt sie auch
    // eine Personalisierungs-Sortierung der Spalten.
    _columnWidths: {
      quoteNumber: "10rem",     // Antragsnummer "ANG-2026-1301"
      supplierId: "7.5rem",     // Lieferantennr. "100001"
      supplierName: "17rem",    // Lieferant ("Druckerei PrintPlus
                                // AG (Beispiel)" inkl. Icon)
      plant: "6.5rem",          // Filialnr. "1000"
      storeName: "15rem",       // Filiale ("Filiale Zürich
                                // Oerlikon (Beispiel)")
      totalAmount: "9.5rem",    // Betrag (Zahl + Waehrungskuerzel;
                                // die Kuerzel-Breite selbst regelt
                                // eine CSS-Regel in style.css)
      statusText: "10rem",      // Status ("Bestellung angelegt")
      sourceType: "6rem",       // Quelle
      poNumber: "7.5rem",       // PO-Nummer "4500000101"
      paymentTerms: "13rem",    // Zahlungsbedingung
      quoteDate: "10rem"        // Angebotsdatum (Datumsfeld inkl.
                                // Kalender-Icon)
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

    // Nur-Lesen-Spalten der Liste (LOCAL_RUN Abschnitt 24): Diese
    // Felder werden NICHT per Zellen-Editierung gepflegt, sondern sind
    // systemgeneriert (Antragsnummer, PO-Nummer), Stammdaten
    // (Lieferant/Filiale: Nummer + Name), prozessgesteuert (Status –
    // Aenderung nur ueber die Workflow-Buttons Als geprueft markieren /
    // Freigeben / Bestellung anlegen) oder ein Herkunftsvermerk
    // (Quelle). Die SmartTable wuerde fuer sie sonst wie fuer alle
    // LineItem-Felder Eingabefelder rendern; hier wird ihr Spalten-
    // Template durch ein reines Anzeige-Template (sap.m.Text mit
    // derselben Bindung) ersetzt. Editierbar bleiben die
    // Zahlungsbedingung, das Angebotsdatum und – seit Abschnitt 27
    // auf ausdruecklichen Wunsch der Anwenderin – wieder der Betrag.
    _readOnlyProps: {
      quoteNumber: true,   // Antragsnummer (systemgeneriert)
      supplierId: true,    // Lieferantennr. (Stammdaten)
      supplierName: true,  // Lieferant (Stammdaten)
      plant: true,         // Filialnr. (Stammdaten)
      storeName: true,     // Filiale (Stammdaten)
      // totalAmount (Betrag) ist seit Abschnitt 27 wieder editierbar
      // (Vorgabe der Anwenderin) und steht darum NICHT in dieser Liste.
      statusText: true,    // Status (nur ueber Workflow-Buttons)
      sourceType: true,    // Quelle (Herkunftsvermerk des Eingangs)
      poNumber: true       // PO-Nummer (vom Bestell-Service vergeben)
    },

    // Anzeige-Template aus dem bisherigen Eingabe-Template ableiten:
    // Die Wert-Bindung (Pfad/Parts inkl. OData-Typ und Formatierung)
    // wird 1:1 uebernommen, damit die Anzeige exakt dem bisherigen
    // Feldinhalt entspricht. Hat das Eingabefeld eine Description-
    // Bindung (Betrag: Waehrungskuerzel "CHF"), wird sie als zweiter
    // Bindungs-Part angehaengt und per Formatter hinter den formatierten
    // Wert gesetzt ("1,312.00 CHF" wie in der Eingabe-Anzeige).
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
              // Die Part-Werte liefert das Composite-Binding bereits
              // durch ihre OData-Typen formatiert (z. B. "1,312.00") –
              // hier nur noch mit dem Kuerzel zusammenfuegen.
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

    // In allen Nur-Lesen-Spalten das Eingabe-Template durch das
    // Anzeige-Template ersetzen. Laeuft bei jedem Rebind/Rendering
    // erneut mit (die SmartTable kann Spalten neu aufbauen); bereits
    // ersetzte Spalten (Template ist schon ein Text) bleiben unveraendert.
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

    // --- Zellen-Bearbeitung (OData V2, direkt auf aktive Instanzen) ---------

    // Die SmartTable laesst die Zellen direkt bearbeiten (editable=true);
    // die Aenderungen sammelt das OData-V2-Modell und schickt sie erst
    // mit submitChanges() als $batch-Changeset an den Server. Grundlage
    // ist das direkte MERGE auf AKTIVE Instanzen, das der Service per
    // @odata.draft.bypass erlaubt – es wird KEIN Draft durchlaufen
    // (keine Draft-Isolation, keine Aktivierung; Aenderungen sind
    // sofort aktiv). Uebernommen aus der SmartTable-Versuchsseite.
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
                } catch (e) { /* Rohmeldung reicht */ }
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
            // Betraege koennen sich geaendert haben -> Chart nachziehen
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

    // --- Analytical-Teil: Saeulen-Chart --------------------------------------

    // Kurzes Format fuer die Chart-Werte: ganze Franken ohne Dezimalen
    // ("CHF 5'588").
    _fmtCHF: function (v) {
      return "CHF " + Number(v || 0).toLocaleString("de-CH",
        { minimumFractionDigits: 0, maximumFractionDigits: 0 });
    },

    _refreshAnalytics: function () {
      return this._refreshPlantChart();
    },

    // Chart-Daten per serverseitiger Aggregation ueber das V4-Modell:
    // $apply mit groupby((plant, storeName), aggregate(totalAmount
    // with sum)) – der Server rechnet, die Saeulen zeigen also immer
    // den aktuellen Gesamtbetrag pro Filiale (keine hartcodierten Werte).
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
    // bei einer Donut-Legende wird nichts abgeschnitten.
    // Bewusst nur EIN Visual Filter: Betrag nach Filiale.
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
    // Filter. Klick auf eine inaktive Saeule setzt den Filial-Filter;
    // erneuter Klick auf die aktive Saeule hebt den Filter auf.
    // Wirksam wird er ueber onBeforeRebindTable beim naechsten Rebind.
    onPlantColumnPress: function (oEvent) {
      var oCol = oEvent.getSource();
      var sPlant = oCol.data("plant");
      this._sPlantFilter = this._sPlantFilter === sPlant ? "" : sPlant;
      this._refreshTable();
      this._markActiveColumn();
    },

    // "Alle anzeigen" am Visual Filter: Filial-Filter zuruecksetzen
    onResetPlantFilter: function () {
      this._sPlantFilter = "";
      this._refreshTable();
      this._refreshAnalytics();
      this._markActiveColumn();
    },

    // --- Navigation in die Detailansicht ------------------------------------

    // Navigations-Row-Action (Pfeil am Zeilenende) der Grid Table:
    // fuehrt in die bestehende Detailansicht (OData V4, Route mit
    // ID + IsActiveEntity wie bisher). Ein einfacher Klick in eine
    // Zelle navigiert bewusst NICHT – er soll bearbeiten.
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
      // Draft-faehige Entitaet: der Schluessel besteht aus ID + IsActiveEntity,
      // beide Werte muessen in die Route, damit die Detailansicht exakt die
      // angeklickte (aktive oder Draft-)Instanz binden kann.
      this.getOwnerComponent().getRouter().navTo("detail", {
        ID: oReq.ID,
        IsActiveEntity: String(oReq.IsActiveEntity === true)
      });
    },

    // --- Auswahl + Workflow-Aktionen auf der Auswahl -------------------------

    // Auswahl in der Grid Table -> Datenobjekte merken (fuer die
    // Workflow-Aktionen) und Aktions-Buttons aktivieren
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

    // Generischer Ablauf fuer die Workflow-Aktionen auf der Auswahl:
    // pro Antrag Status-Vorpruefung (Ueberspringen mit Grund), sonst die
    // CAP-Action ueber das V4-Modell mit der aktuellen Demo-Benutzer-ID
    // aufrufen (ungebundene Action, requestID als Parameter – wie der
    // E-Mail-Import in der Inbox). Der Server erzwingt Rollen +
    // Vier-Augen-Regeln; Ablehnungen werden mit der Server-Meldung im
    // Ergebnis-Dialog ausgewiesen.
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
        that._clearSelection();
        that._refreshTable();
        that._refreshAnalytics();
      });
    },

    // --- Eingaenge (Upload / Foto / Beispiele) --------------------------------

    onAfterRendering: function () {
      var that = this;
      // Spaltenbreiten auch nach dem Rendering sicher anwenden
      // (falls die Spalten beim ersten Rebind noch nicht standen)
      this._applyColumnWidths();
      this._applyReadOnlyColumns();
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
        // SmartTable + Chart auf den neuen Datenstand ziehen
        that._refreshTable();
        that._refreshAnalytics();
      }).catch(function (e) {
        MessageToast.show("Fehler: " + fnErrorText(e));
      });
    }
  });
});
