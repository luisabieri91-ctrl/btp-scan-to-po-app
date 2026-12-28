namespace scan2po;

using { cuid, managed } from '@sap/cds/common';

type Status : String enum {
  Entwurf;
  Geprueft;
  Freigegeben;
  BestellungAngelegt;
  Fehler;
}

/**
 * Die vier Demo-Benutzer der Funktionstrennung (feste Werteliste fuer
 * den userId-Parameter der gebundenen Aktionen, siehe service.cds):
 * Fiori Elements rendert den Parameter damit als Auswahlliste mit
 * festen Werten statt als Freitextfeld – ein unbekannter Benutzer
 * (z. B. "luisa") ist gar nicht erst eingebbar.
 */
entity DemoUsers {
  key userId   : String(10);   // USER01..USER04
      userName : String(80);   // Anzeigename, z. B. "Anna Erfasser"
      role     : String(20);   // Erfasser | Pruefer | Freigeber | Einkaeufer
}

/** Kopf der Einkaufsanforderung aus einem PDF */
entity PurchaseRequests : cuid, managed {
  status         : Status default 'Entwurf';
  plant          : String(4) default '1000'; // Werk = Filiale (1000 Zürich HB, 2000 Winterthur)
  storeName      : String(120);           // Filiale (Werk 1000 = Filiale Zürich HB, Beispiel)
  supplierName   : String(120);
  supplierId     : String(10);            // Business Partner Nr., optional (Master Data spaeter)
  quoteNumber    : String(35);
  quoteDate      : Date;
  quoteValidTo   : Date;                  // "Gültig bis" des Angebots
  currency       : String(3) default 'CHF';
  totalAmount    : Decimal(15,2);
  deliveryDate   : Date;
  paymentTerms   : String(60);
  confirmedBy    : String(80);
  // Funktionstrennung (Vier-Augen): wer hat welchen Schritt ausgefuehrt?
  // Demo-Benutzer-IDs (USER01..USER04), serverseitig gegen Rollen geprueft.
  uploadedBy     : String(10);            // Erfasser: Upload + Extraktion
  uploadedAt     : DateTime;
  reviewedBy     : String(10);            // Pruefer: Bestaetigungen + "als geprueft markiert"
  reviewedAt     : DateTime;
  releasedBy     : String(10);            // Freigeber: Freigabe
  releasedAt     : DateTime;
  poCreatedBy    : String(10);            // Einkaeufer: Bestellung angelegt
  poCreatedAt    : DateTime;
  poNumber       : String(10);            // nach Mock-/Echtanlage zurueckgeschrieben
  poError        : String(500);           // Return-Nachricht des PO-Service
  isNew          : Boolean default false; // NEU-Markierung in der Liste: wird bei
                                          // Anlage ueber einen Eingangskanal (Upload,
                                          // Foto, E-Mail-Import) gesetzt und beim
                                          // Oeffnen der Detailansicht geloescht
  sourceFileName : String(200);           // Original-PDF bzw. erstes Foto (Anhang spaeter als Media)
  sourceType     : String(10) enum { PDF; Photo; Email; Manuell }; // Eingangskanal (F1 / F1a / E-Mail / manuell in der FE-App erfasst)
  pageCount      : Integer;               // PDF-Seiten bzw. Anzahl Fotos vor dem Merge (F1b/F2a)
  extractionRaw  : LargeString;           // DOX-JSON im Original (Audit)
  items          : Composition of many PurchaseRequestItems
                     on items.parent = $self;
}

/**
 * Original-Beleg zum Antrag (Task D): Die beim Upload uebermittelten
 * Bytes (eigenes PDF/Foto) werden 1:1 hier abgelegt und ueber die
 * Media-URL des Service wieder ausgeliefert (Detailkarte "Original-
 * Beleg"). Bewusst eigene Entitaet ausserhalb der Draft-Komposition:
 * Der Beleg entsteht erst bei der Extraktion und gehoert zur AKTIVEN
 * Instanz. Nur lokale Demo-Persistenz (SQLite) – produktiv gehoert
 * der Beleg in einen Object Store / ein DMS, mit Malware-Scanning
 * VOR der Ablage (siehe LOCAL_RUN.md, Produktiv-Architektur).
 */
entity SourceDocuments {
  key requestID : UUID;              // ID der (aktiven) PurchaseRequest
  fileName      : String(200);
  mimeType      : String(100);       // aus den Magic Bytes bestimmt, nicht aus der Endung
  fileSize      : Integer;           // Bytes
  content       : LargeBinary @Core.MediaType: mimeType;
}

/**
 * Simuliertes Einkaufs-Postfach (E-Mail-Eingang). Nicht persistent:
 * die Zeilen kommen aus srv/mock-mail.js (Fixtures + Import-Status),
 * der Service beantwortet READ-Anfragen per eigenem Handler.
 */
@cds.persistence.skip
entity EmailInbox {
  key ID              : String(20);
  sender              : String(120);
  subject             : String(200);
  receivedAt          : DateTime;
  attachmentName      : String(200);
  hasQuote            : Boolean;   // false = kein Angebot (z. B. Newsletter), nicht importierbar
  imported            : Boolean;
  importedRequestID   : UUID;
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
  vatRate        : Decimal(3,1);          // MwSt-Satz in % (CH: 2.6 Lebensmittel / 8.1 uebrige)
  confidence     : Decimal(4,3);          // DOX-Konfidenz 0..1, < 0.80 wird gelb markiert
  changedByUser  : Boolean default false; // Feld wurde im Review korrigiert
  confirmed      : Boolean default false; // Pflicht-Bestaetigung durch den Pruefer, wenn confidence < 0.80
}
