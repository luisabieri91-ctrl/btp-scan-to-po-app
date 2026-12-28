sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/m/MessageToast",
  "sap/m/MessageBox",
  "sap/m/MessageStrip"
], function (Controller, MessageToast, MessageBox, MessageStrip) {
  "use strict";
  // Review-Flow mit Funktionstrennung: jede CAP-Action bekommt die ID des
  // aktiven Demo-Benutzers (Session-Modell) als userId; der Server prueft
  // Rolle + Vier-Augen-Regeln und liefert verstaendliche Fehlermeldungen,
  // die hier per MessageBox angezeigt werden.
  var USERS = {
    USER01: "Anna Erfasser (USER01)",
    USER02: "Peter Prüfer (USER02)",
    USER03: "Laura Freigeber (USER03)",
    USER04: "Karl Einkäufer (USER04)"
  };
  var ROLES = { USER01: "Erfasser", USER02: "Pruefer", USER03: "Freigeber", USER04: "Einkaeufer" };

  return Controller.extend("scan2po.review.controller.Detail", {

    // Route "detail" (request/{ID}/{IsActiveEntity}): die View wird hier
    // explizit an die gewaehlte PurchaseRequest-Instanz gebunden. Ohne
    // diese Bindung bleibt die Detailansicht leer und die Aktions-Buttons
    // haben keinen Binding-Context.
    onInit: function () {
      this.getOwnerComponent().getRouter().getRoute("detail")
        .attachPatternMatched(this._onPatternMatched, this);
    },

    _onPatternMatched: function (oEvent) {
      var oArgs = oEvent.getParameter("arguments") || {};
      var sPath = "/PurchaseRequests(ID=" + oArgs.ID +
        ",IsActiveEntity=" + (oArgs.IsActiveEntity === "true") + ")";
      this.getView().bindElement(sPath);
      var oBox = this.byId("bapiMessages");
      if (oBox) { oBox.destroyItems(); }
    },

    // --- Formatter fuer die Ablauf-/Historie-Anzeige -----------------------
    fmtUser: function (sId) { return sId ? (USERS[sId] || sId) : "–"; },
    fmtDateTime: function (v) {
      if (!v) { return ""; }
      var d = (v instanceof Date) ? v : new Date(v);
      return isNaN(d.getTime()) ? String(v) : d.toLocaleString("de-CH");
    },

    onNavBack: function () { history.back(); },

    onUserChange: function (oEvent) {
      var sId = oEvent.getParameter("selectedItem").getKey();
      var oSession = this.getOwnerComponent().getModel("session");
      oSession.setProperty("/currentUserId", sId);
      oSession.setProperty("/currentRole", ROLES[sId]);
    },

    _userId: function () {
      return this.getOwnerComponent().getModel("session").getProperty("/currentUserId");
    },

    // Menge/Einzelpreis geaendert -> Positionssumme sofort nachrechnen,
    // damit Kopf- und Positionssummen konsistent bleiben (Server validiert).
    onItemFieldChange: function (oEvent) {
      var oCtx = oEvent.getSource().getBindingContext();
      var fQty = parseFloat(oCtx.getProperty("quantity"));
      var fPrice = parseFloat(oCtx.getProperty("unitPrice"));
      if (!isNaN(fQty) && !isNaN(fPrice)) {
        oCtx.setProperty("totalPrice", Math.round(fQty * fPrice * 100) / 100);
        oCtx.setProperty("changedByUser", true);
      }
    },

    _callAction: function (name, mParams) {
      var oContext = this.getView().getBindingContext();
      if (!oContext) { MessageBox.error("Kein Antrag geladen."); return Promise.resolve(); }
      var oAction = oContext.getModel().bindContext(name + "(...)", oContext);
      oAction.setParameter("requestID", oContext.getProperty("ID"));
      oAction.setParameter("userId", this._userId());
      Object.keys(mParams || {}).forEach(function (k) { oAction.setParameter(k, mParams[k]); });
      return oAction.execute().then(function () {
        MessageToast.show(name + " ausgefuehrt");
        oContext.refresh();
        return oAction;
      }).catch(function (e) { MessageBox.error(e.message); });
    },

    onMarkReviewed: function () { this._callAction("/markReviewed"); },
    onRelease: function () { this._callAction("/release"); },

    // Pflicht-Bestaetigung einer Position mit Confidence < 0.80 (nur Pruefer)
    onConfirmItem: function (oEvent) {
      var oItemCtx = oEvent.getSource().getBindingContext();
      this._callAction("/confirmItem", { itemID: oItemCtx.getProperty("ID") });
    },

    // Bestellung anlegen: danach die BAPI-RETURN-Tabelle als MessageStrips
    // anzeigen (Erfolg und Fehler gleichermassen).
    onCreatePO: function () {
      var oContext = this.getView().getBindingContext();
      if (!oContext) { MessageBox.error("Kein Antrag geladen."); return; }
      var oAction = oContext.getModel().bindContext("/createPurchaseOrder(...)", oContext);
      oAction.setParameter("requestID", oContext.getProperty("ID"));
      oAction.setParameter("userId", this._userId());
      var that = this;
      oAction.execute().then(function () {
        var oResult = {};
        try { oResult = oAction.getBoundContext().getObject() || {}; } catch (e) { /* Ergebnis optional */ }
        that._showBapiReturn(oResult.bapiReturn);
        if (oResult.poNumber) {
          MessageToast.show("Bestellung " + oResult.poNumber + " angelegt");
        }
        oContext.refresh();
      }).catch(function (e) { MessageBox.error(e.message); });
    },

    _showBapiReturn: function (aReturn) {
      var oBox = this.byId("bapiMessages");
      oBox.destroyItems();
      (aReturn || []).forEach(function (r) {
        var sType = { S: "Success", E: "Error", W: "Warning", I: "Information" }[r.TYPE] || "Information";
        oBox.addItem(new MessageStrip({
          text: "[" + r.TYPE + "] " + r.ID + " " + r.NUMBER + ": " + r.MESSAGE,
          type: sType,
          showIcon: true
        }));
      });
    }
  });
});
