sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/m/MessageToast",
  "sap/m/MessageBox"
], function (Controller, MessageToast, MessageBox) {
  "use strict";

  return Controller.extend("scan2po.smarttabletest.controller.Main", {

    // SmartTable laesst die Zellen direkt bearbeiten (editable=true);
    // die Aenderungen sammelt das OData-V2-Modell und schickt sie erst
    // mit submitChanges() als $batch-Changeset an den Server.
    onSave: function () {
      var oModel = this.getView().getModel();
      if (!oModel.hasPendingChanges()) {
        MessageToast.show("Keine Änderungen vorhanden.");
        return;
      }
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
                } catch (e) { /* Rohmeldung reicht fuer die Versuchsseite */ }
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
          }
        },
        error: function (oError) {
          var sMsg = (oError && oError.responseText) || "Unbekannter Fehler";
          MessageBox.error("Speichern fehlgeschlagen:\n" + sMsg);
        }
      });
    },

    onReset: function () {
      var oModel = this.getView().getModel();
      oModel.resetChanges();
      MessageToast.show("Änderungen verworfen.");
    }
  });
});
