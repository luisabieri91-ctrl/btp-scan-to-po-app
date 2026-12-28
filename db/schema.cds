namespace scan2po;

using { cuid, managed } from '@sap/cds/common';

type Status : String enum {
  Entwurf;
  Geprueft;
  Freigegeben;
  BestellungAngelegt;
  Fehler;
}

/** Kopf der Einkaufsanforderung aus einem PDF */
entity PurchaseRequests : cuid, managed {
  status         : Status default 'Entwurf';
  supplierName   : String(120);
  supplierId     : String(10);            // Business Partner Nr., optional (Master Data spaeter)
  quoteNumber    : String(35);
  quoteDate      : Date;
  currency       : String(3) default 'CHF';
  totalAmount    : Decimal(15,2);
  deliveryDate   : Date;
  paymentTerms   : String(60);
  confirmedBy    : String(80);
  poNumber       : String(10);            // nach Mock-/Echtanlage zurueckgeschrieben
  poError        : String(500);           // Return-Nachricht des PO-Service
  sourceFileName : String(200);           // Original-PDF bzw. erstes Foto (Anhang spaeter als Media)
  sourceType     : String(10) enum { PDF; Photo }; // Eingangskanal (F1 / F1a)
  pageCount      : Integer;               // PDF-Seiten bzw. Anzahl Fotos vor dem Merge (F1b/F2a)
  extractionRaw  : LargeString;           // DOX-JSON im Original (Audit)
  items          : Composition of many PurchaseRequestItems
                     on items.parent = $self;
}

/** Positionen der Anforderung */
entity PurchaseRequestItems : cuid {
  parent         : Association to PurchaseRequests;
  materialNumber : String(40);            // optional, Freitext wenn keine Stammdaten
  materialText   : String(120);
  materialGroup  : String(20);            // z.B. BUEROMAT (Freitext-Kategorie)
  quantity       : Decimal(13,3);
  unit           : String(3) default 'ST';
  unitPrice      : Decimal(15,2);
  totalPrice     : Decimal(15,2);
  confidence     : Decimal(4,3);          // DOX-Konfidenz 0..1, < 0.80 wird gelb markiert
  changedByUser  : Boolean default false; // Feld wurde im Review korrigiert
}
