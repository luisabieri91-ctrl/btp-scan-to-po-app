sap.ui.define(["sap/ui/core/UIComponent", "sap/ui/model/json/JSONModel"], function (UIComponent, JSONModel) {
  "use strict";
  return UIComponent.extend("scan2po.review.Component", {
    metadata: { manifest: "json" },
    init: function () {
      UIComponent.prototype.init.apply(this, arguments);
      // Session-Modell fuer die Funktionstrennung: aktuell gewaehlter
      // Demo-Benutzer. Die ID wird bei jeder CAP-Action als Parameter
      // `userId` mitgegeben und serverseitig gegen die Rolle geprueft.
      this.setModel(new JSONModel({
        currentUserId: "USER01",
        currentRole: "Erfasser"
      }), "session");
      this.getRouter().initialize();
    }
  });
});
