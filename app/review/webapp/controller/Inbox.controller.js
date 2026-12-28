sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/m/MessageToast",
  "sap/m/MessageBox"
], function (Controller, MessageToast, MessageBox) {
  "use strict";
  // E-Mail-Eingang: Import einer Angebots-Mail legt einen Antrag an und
  // laesst den Anhang durch dieselbe Extraktions-Pipeline laufen wie eine
  // Upload-PDF (Quelle = E-Mail). Danach geht es direkt in die Detailansicht
  // des neuen Antrags. Doppelimport und Mails ohne Angebot lehnt der
  // Server ab (Fehlermeldung per MessageBox).
  var ROLES = { USER01: "Erfasser", USER02: "Pruefer", USER03: "Freigeber", USER04: "Einkaeufer" };

  // Verstaendlichen Fehlertext aus einem OData-V4-Rejection-Fehler
  // holen: Bei Aktionsfehlern im $batch traegt e.message oft nur das
  // generische "Error", die echte Server-Meldung steckt in
  // e.error.message bzw. e.error.details[] (siehe Detail-Controller).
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

  return Controller.extend("scan2po.review.controller.Inbox", {

    onNavBack: function () { history.back(); },

    onUserChange: function (oEvent) {
      var sId = oEvent.getParameter("selectedItem").getKey();
      var oSession = this.getOwnerComponent().getModel("session");
      oSession.setProperty("/currentUserId", sId);
      oSession.setProperty("/currentRole", ROLES[sId]);
    },

    onImport: function (oEvent) {
      var oMailCtx = oEvent.getSource().getBindingContext();
      var oModel = this.getView().getModel();
      var oAction = oModel.bindContext("/importEmail(...)");
      oAction.setParameter("emailId", oMailCtx.getProperty("ID"));
      oAction.setParameter("userId",
        this.getOwnerComponent().getModel("session").getProperty("/currentUserId"));
      var that = this;
      oAction.execute().then(function () {
        var oResult = {};
        try { oResult = oAction.getBoundContext().getObject() || {}; } catch (e) { /* Ergebnis optional */ }
        MessageToast.show("Angebot importiert – Extraktion (Mock) abgeschlossen");
        oMailCtx.refresh();
        if (oResult.requestID) {
          // Importierte Antraege legt der Server aktiv an (kein Draft)
          that.getOwnerComponent().getRouter().navTo("detail", {
            ID: oResult.requestID, IsActiveEntity: "true"
          });
        }
      }).catch(function (e) { MessageBox.error(fnErrorText(e)); });
    }
  });
});
