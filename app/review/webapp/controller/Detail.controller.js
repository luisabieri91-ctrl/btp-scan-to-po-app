sap.ui.define(["sap/ui/core/mvc/Controller", "sap/m/MessageToast"], function (Controller, MessageToast) {
  "use strict";
  // PLATZHALTER-Controller: ruft die CAP-Actions des Review-Flows auf.
  return Controller.extend("scan2po.review.controller.Detail", {
    onNavBack: function () { history.back(); },
    _callAction: function (name) {
      var oContext = this.getView().getBindingContext();
      var oAction = oContext.getModel().bindContext(name + "(...)", oContext);
      oAction.setParameter("requestID", oContext.getProperty("ID"));
      return oAction.execute().then(function () {
        MessageToast.show(name + " ausgefuehrt");
        oContext.refresh();
      }).catch(function (e) { MessageToast.show("Fehler: " + e.message); });
    },
    onMarkReviewed: function () { this._callAction("/markReviewed"); },
    onRelease: function () { this._callAction("/release"); },
    onCreatePO: function () { this._callAction("/createPurchaseOrder"); }
  });
});
