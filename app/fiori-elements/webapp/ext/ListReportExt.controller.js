sap.ui.define([
  "sap/ui/core/mvc/ControllerExtension",
  "sap/ui/core/Fragment",
  "sap/ui/core/Item",
  "sap/m/MessageBox",
  "sap/m/MessageToast"
], function (ControllerExtension, Fragment, Item, MessageBox, MessageToast) {
  "use strict";

  // Custom Action "E-Mail senden" im List Report (Manifest:
  // controlConfiguration > LineItem > actions). Oeffnet denselben
  // Rueckfragen-Dialog wie die Freestyle-Detailansicht und nutzt
  // dieselben Server-Aktionen (prepareInquiry / sendInquiry,
  // Demo-Postausgang SentEmails) – hier kommt nur die FE-Aussenschale
  // dazu. Unterschiede zur Freestyle-Version:
  //  - Standard-Empfaenger ist die eigene Adresse der Benutzerin
  //    (freier Empfaenger, serverseitig als extraRecipients validiert);
  //    Demo-Benutzer und Lieferant bleiben zusaetzlich waehlbar, weitere
  //    Adressen koennen frei eingetippt werden.
  //  - Die FE-App hat keinen Demo-Benutzer-Umschalter; als Absender
  //    laeuft die Rueckfrage wie die anderen FE-Aktionen unter USER01.
  var SELF_NAME = "Luisa Bieri";
  var SELF_EMAIL = "luisa.bieri91@gmail.com";
  var SENDER_USER_ID = "USER01";
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function fnErrorText(e) {
    var sMsg = (e && e.message) || String(e || "Unbekannter Fehler");
    try {
      var oBody = JSON.parse(sMsg);
      if (oBody && oBody.error && oBody.error.message) { return oBody.error.message; }
    } catch (ignore) { /* keine JSON-Antwort */ }
    return sMsg;
  }

  return ControllerExtension.extend("scan2po.fiorielements.ext.ListReportExt", {

    // Ausgewaehlte Zeilen des List Reports (ExtensionAPI des Templates).
    _selectedContexts: function () {
      var oExtAPI = this.base && this.base.getExtensionAPI && this.base.getExtensionAPI();
      if (oExtAPI && typeof oExtAPI.getSelectedContexts === "function") {
        return Promise.resolve(oExtAPI.getSelectedContexts() || []);
      }
      return Promise.resolve([]);
    },

    // Custom Action "E-Mail senden" (Manifest-Press-Referenz).
    onEmailSend: function () {
      var that = this;
      this._selectedContexts().then(function (aContexts) {
        if (!aContexts.length) {
          MessageBox.information("Bitte zuerst einen Antrag in der Liste auswählen.");
          return;
        }
        var sRequestID = aContexts[0].getProperty("ID");
        if (!sRequestID) {
          MessageBox.error("Der ausgewählte Antrag hat keine ID.");
          return;
        }
        that._prepareAndOpen(sRequestID);
      }).catch(function (e) { MessageBox.error(fnErrorText(e)); });
    },

    // Entwurf vom Server holen (Betreff + vorbe fuellter Text mit den
    // getroffenen Pruefungen + Empfaengerliste) und Dialog oeffnen.
    _prepareAndOpen: function (sRequestID) {
      var that = this;
      var oView = this.base.getView();
      var oAction = oView.getModel().bindContext("/prepareInquiry(...)");
      oAction.setParameter("requestID", sRequestID);
      oAction.setParameter("userId", SENDER_USER_ID);
      oAction.execute().then(function () {
        var oDraft = {};
        try { oDraft = oAction.getBoundContext().getObject() || {}; } catch (e) { /* Entwurf optional */ }
        that._openDialog(oDraft, sRequestID);
      }).catch(function (e) { MessageBox.error(fnErrorText(e)); });
    },

    _openDialog: function (oDraft, sRequestID) {
      var that = this;
      var oView = this.base.getView();
      Fragment.load({
        id: oView.getId(),
        name: "scan2po.fiorielements.ext.EmailDialog",
        type: "XML"
      }).then(function (oDialog) {
        var sPrefix = oView.getId();
        var oMCB = Fragment.byId(sPrefix, "feEmailRecipients");
        var oExtra = Fragment.byId(sPrefix, "feEmailExtra");
        var oSubject = Fragment.byId(sPrefix, "feEmailSubject");
        var oBody = Fragment.byId(sPrefix, "feEmailBody");
        var oChkPdf = Fragment.byId(sPrefix, "feEmailAttachPdf");
        var oChkExcel = Fragment.byId(sPrefix, "feEmailAttachExcel");
        var oSendBtn = Fragment.byId(sPrefix, "feEmailSend");
        var oCancelBtn = Fragment.byId(sPrefix, "feEmailCancel");

        // Standard-Empfaengerin zuerst und vorausgewaehlt (freier
        // Empfaenger, Key = Adresse), danach die Server-Liste
        // (Demo-Benutzer + Lieferant) wie in der Freestyle-Version.
        oMCB.addItem(new Item({ key: SELF_EMAIL, text: SELF_NAME + " <" + SELF_EMAIL + ">" }));
        (oDraft.recipients || []).forEach(function (r) {
          oMCB.addItem(new Item({ key: r.recipientKey, text: r.name + " <" + r.email + ">" }));
        });
        oMCB.setSelectedKeys([SELF_EMAIL]);
        oSubject.setValue(oDraft.subject || "");
        oBody.setValue(oDraft.body || "");

        var fnValidate = function () {
          oSendBtn.setEnabled((oMCB.getSelectedKeys().length > 0 || !!oExtra.getValue().trim()) &&
            !!oSubject.getValue().trim() && !!oBody.getValue().trim());
        };
        oMCB.attachSelectionChange(fnValidate);
        oExtra.attachLiveChange(fnValidate);
        oSubject.attachLiveChange(fnValidate);
        oBody.attachLiveChange(fnValidate);
        fnValidate();

        oCancelBtn.attachPress(function () { oDialog.close(); });
        oDialog.attachAfterClose(function () { oDialog.destroy(); });
        oSendBtn.attachPress(function () {
          that._send(oDialog, {
            requestID: sRequestID,
            mcb: oMCB, extra: oExtra, subject: oSubject, body: oBody,
            chkPdf: oChkPdf, chkExcel: oChkExcel, sendBtn: oSendBtn
          });
        });

        oView.addDependent(oDialog);
        oDialog.open();
      }).catch(function (e) { MessageBox.error(fnErrorText(e)); });
    },

    // Ausgewaehlte Schluessel aufteilen: Wertelisten-Schluessel gehen
    // als recipientKeys, die eigene Adresse und frei eingetippte
    // Adressen als extraRecipients an den Server.
    _send: function (oDialog, oUi) {
      var aKeys = oUi.mcb.getSelectedKeys();
      var aRecipientKeys = aKeys.filter(function (k) { return k !== SELF_EMAIL; });
      var aExtras = [];
      if (aKeys.indexOf(SELF_EMAIL) >= 0) {
        aExtras.push({ name: SELF_NAME, email: SELF_EMAIL });
      }
      var sExtra = oUi.extra.getValue().trim();
      if (sExtra) {
        var aTyped = sExtra.split(/[,;]/).map(function (s) { return s.trim(); }).filter(Boolean);
        for (var i = 0; i < aTyped.length; i++) {
          if (!EMAIL_RE.test(aTyped[i])) {
            MessageBox.error("Ungültige E-Mail-Adresse: " + aTyped[i]);
            return;
          }
          if (aTyped[i] !== SELF_EMAIL) { aExtras.push({ name: "", email: aTyped[i] }); }
        }
      }

      var oView = this.base.getView();
      var oAction = oView.getModel().bindContext("/sendInquiry(...)");
      oAction.setParameter("requestID", oUi.requestID);
      oAction.setParameter("userId", SENDER_USER_ID);
      oAction.setParameter("recipientKeys", aRecipientKeys);
      oAction.setParameter("extraRecipients", aExtras);
      oAction.setParameter("subject", oUi.subject.getValue());
      oAction.setParameter("body", oUi.body.getValue());
      oAction.setParameter("attachPdf", oUi.chkPdf.getSelected());
      oAction.setParameter("attachExcel", oUi.chkExcel.getSelected());
      oUi.sendBtn.setEnabled(false);
      oAction.execute().then(function () {
        var vResult = null;
        try { vResult = oAction.getBoundContext().getObject(); } catch (e) { /* Ergebnis optional */ }
        MessageToast.show(typeof vResult === "string" && vResult ? vResult : "E-Mail gesendet (Demo-Postausgang)");
        oDialog.close();
      }).catch(function (e) {
        oUi.sendBtn.setEnabled(true);
        MessageBox.error(fnErrorText(e));
      });
    }
  });
});
