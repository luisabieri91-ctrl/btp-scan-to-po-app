sap.ui.define(["sap/ui/core/mvc/Controller", "sap/m/MessageToast"], function (Controller, MessageToast) {
  "use strict";
  // Die zwei Eingänge (F1 PDF-Upload / F1a Foto-Aufnahme) erzeugen je einen
  // neuen Antrag und rufen danach dieselbe CAP-Action uploadAndExtract auf.
  // Unterschied ist nur sourceType + pageCount (Foto: Anzahl der Bilder,
  // die serverseitig in Aufnahmereihenfolge zu einer PDF gemerged werden, F1c).
  return Controller.extend("scan2po.review.controller.List", {

    onAfterRendering: function () {
      var that = this;
      [["scan2poPhotoInput", "Photo"], ["scan2poPdfInput", "PDF"]].forEach(function (pair) {
        var el = document.getElementById(pair[0]);
        if (el && !el._scan2poBound) {
          el._scan2poBound = true;
          el.addEventListener("change", function () {
            that._onFilesSelected(el.files, pair[1]);
            el.value = ""; // gleiche Datei danach erneut wählbar machen
          });
        }
      });
    },

    // capture="environment" im Input öffnet auf dem Handy direkt die Kamera
    onPhotoPress: function () { document.getElementById("scan2poPhotoInput").click(); },
    onPdfPress: function () { document.getElementById("scan2poPdfInput").click(); },

    _onFilesSelected: function (files, sourceType) {
      if (!files || !files.length) { return; }
      var aFiles = Array.prototype.slice.call(files);
      // Bei mehreren Fotos nur den ersten Namen anzeigen, Rest als "+n"
      var sName = aFiles.length > 1 ? aFiles[0].name + " (+" + (aFiles.length - 1) + ")" : aFiles[0].name;
      var oModel = this.getView().getModel();
      var oList = oModel.bindList("/PurchaseRequests");
      var oCtx = oList.create({
        sourceFileName: sName,
        sourceType: sourceType,
        pageCount: aFiles.length,
        status: "Entwurf"
      });
      oCtx.created().then(function () {
        var oAction = oModel.bindContext("/uploadAndExtract(...)", oCtx);
        oAction.setParameter("requestID", oCtx.getProperty("ID"));
        oAction.setParameter("fileName", sName);
        oAction.setParameter("sourceType", sourceType);
        oAction.setParameter("pageCount", aFiles.length);
        return oAction.execute();
      }).then(function () {
        MessageToast.show(sourceType === "Photo"
          ? aFiles.length + " Foto(s) übernommen – zu PDF gemerged, Extraktion (Mock) abgeschlossen"
          : "PDF übernommen – Extraktion (Mock) abgeschlossen");
        oList.refresh();
      }).catch(function (e) {
        MessageToast.show("Fehler: " + e.message);
      });
    }
  });
});
