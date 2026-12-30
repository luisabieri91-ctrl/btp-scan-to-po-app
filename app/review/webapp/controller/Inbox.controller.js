sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/m/MessageToast",
  "sap/m/MessageBox"
], function (Controller, MessageToast, MessageBox) {
  "use strict";
  // Email inbox: importing a quote email creates a request and
  // runs the attachment through the same extraction pipeline as an
  // upload PDF (source = email). Afterwards it goes directly to the detail view
  // of the new request. Double imports and mails without a quote are rejected
  // by the server (error message via MessageBox).
  var ROLES = { USER01: "Erfasser", USER02: "Pruefer", USER03: "Freigeber", USER04: "Einkaeufer" };

  // Get an understandable error text from an OData V4 rejection error:
  // For action errors in the $batch, e.message often carries only the
  // generic "Error", the real server message is in
  // e.error.message or e.error.details[] (see Detail controller).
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
        try { oResult = oAction.getBoundContext().getObject() || {}; } catch (e) { /* Result optional */ }
        MessageToast.show("Angebot importiert – Extraktion (Mock) abgeschlossen");
        oMailCtx.refresh();
        if (oResult.requestID) {
          // The server creates imported requests as active (no draft)
          that.getOwnerComponent().getRouter().navTo("detail", {
            ID: oResult.requestID, IsActiveEntity: "true"
          });
        }
      }).catch(function (e) { MessageBox.error(fnErrorText(e)); });
    }
  });
});
