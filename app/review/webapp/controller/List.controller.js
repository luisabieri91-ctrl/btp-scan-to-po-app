sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/m/MessageToast",
  "sap/m/MessageBox",
  "sap/ui/model/json/JSONModel"
], function (Controller, MessageToast, MessageBox, JSONModel) {
  "use strict";
  // Die Eingaenge (F1 PDF-Upload / F1a Foto-Aufnahme / integriertes
  // Beispiel-Angebot) erzeugen je einen neuen Antrag und rufen danach
  // dieselbe CAP-Action uploadAndExtract auf. Unterschied ist nur
  // sourceType + pageCount (Foto: Anzahl der Bilder, die serverseitig in
  // Aufnahmereihenfolge zu einer PDF gemerged werden, F1c).
  // Bei jeder Action wird die ID des aktiven Demo-Benutzers (Session-Modell)
  // als userId mitgegeben – der Server prueft die Rolle (Funktionstrennung).
  var ROLES = { USER01: "Erfasser", USER02: "Pruefer", USER03: "Freigeber", USER04: "Einkaeufer" };

  return Controller.extend("scan2po.review.controller.List", {

    onInit: function () {
      // View-Modell fuer den Listen-Aktions-Button: aktiv nur mit Auswahl
      this.getView().setModel(new JSONModel({ hasSelection: false }), "view");
    },

    // Zeile anklicken (ausserhalb der Checkbox) -> Detailansicht oeffnen.
    // In der Tabelle ist dafuer das itemPress-Event verdrahtet; der
    // "Oeffnen"-Button in der letzten Zelle ruft denselben Handler.
    onItemPress: function (oEvent) {
      this._navToDetail(oEvent.getParameter("listItem").getBindingContext());
    },

    onOpenPress: function (oEvent) {
      this._navToDetail(oEvent.getSource().getBindingContext());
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

    // Auswahl in der Tabelle -> Button "Bestellung anlegen" aktivieren
    onSelectionChange: function () {
      var oTable = this.byId("requestsTable");
      this.getView().getModel("view").setProperty(
        "/hasSelection", oTable.getSelectedItems().length > 0);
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
      }).catch(function (e) {
        MessageToast.show("Fehler: " + e.message);
      });
    }
  });
});
