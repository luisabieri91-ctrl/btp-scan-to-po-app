sap.ui.define(["sap/ui/core/UIComponent", "sap/ui/model/json/JSONModel"], function (UIComponent, JSONModel) {
  "use strict";
  return UIComponent.extend("scan2po.review.Component", {
    metadata: { manifest: "json" },
    init: function () {
      UIComponent.prototype.init.apply(this, arguments);
      // Session model for the segregation of duties: currently selected
      // demo user. The ID is passed with every CAP action as parameter
      // `userId` and checked server-side against the role.
      this.setModel(new JSONModel({
        currentUserId: "USER01",
        currentRole: "Erfasser"
      }), "session");
      this.getRouter().initialize();
    }
  });
});
