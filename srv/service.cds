using { scan2po } from '../db/schema';

service ScanToPoService {

  @odata.draft.enabled
  entity PurchaseRequests as projection on scan2po.PurchaseRequests;

  entity PurchaseRequestItems as projection on scan2po.PurchaseRequestItems;

  /**
   * Beleg hochladen + Extraktion (Mock-DOX). In Produktion: DOX-Service aufrufen.
   * Zwei Eingaenge (F1/F1a): sourceType = 'PDF' (manueller Upload) oder
   * 'Photo' (Kamera, ggf. mehrere Bilder -> serverseitig zu PDF gemerged, F1c).
   * pageCount: PDF-Seiten bzw. Anzahl der Fotos.
   */
  action uploadAndExtract(requestID : UUID, fileName : String, sourceType : String, pageCount : Integer) returns {
    extractedFields : Integer;   // Anzahl extrahierter Felder
    avgConfidence   : Decimal(4,3);
    sourceType      : String;    // tatsaechlich verarbeiteter Eingangskanal
    pages           : Integer;   // verarbeitete Seiten (nach Merge)
    message         : String;
  };

  /** Status Entwurf -> Geprueft (Validierung laeuft serverseitig) */
  action markReviewed(requestID : UUID) returns String;

  /** Status Geprueft -> Freigegeben */
  action release(requestID : UUID) returns String;

  /** Bestellung anlegen (Mock gegen API_PURCHASEORDER_PROCESS_SRV). Idempotent. */
  action createPurchaseOrder(requestID : UUID) returns {
    poNumber : String;
    status   : String;
    message  : String;
  };
}
