using { scan2po } from '../db/schema';

service ScanToPoService {

  // @odata.draft.bypass: The Freestyle app edits ACTIVE instances
  // directly via PATCH (header form and inline editing of the
  // items) – without the bypass, CAP rejects such direct changes to
  // the draft-enabled entity with 501. The draft flow of the
  // Fiori Elements app (creating/editing via drafts) is unaffected
  // by this; both paths share the same active table.
  @odata.draft.enabled
  @odata.draft.bypass
  @cds.redirection.target
  entity PurchaseRequests as projection on scan2po.PurchaseRequests {
    *,
    // Calculated fields only for the Fiori Elements UI (additive, not
    // persisted): criticality for the status display (0 = neutral,
    // 5 = information, 3 = success/positive, 1 = negative) and a
    // display text for the status (enum value 'Geprueft' -> 'Geprüft').
    case status
      when 'Entwurf'            then 0
      when 'Geprueft'           then 5
      when 'Freigegeben'        then 3
      when 'BestellungAngelegt' then 3
      when 'Fehler'             then 1
      else 0
    end as statusCriticality : Integer,
    case status
      when 'Entwurf'            then 'Entwurf'
      when 'Geprueft'           then 'Geprüft'
      when 'Freigegeben'        then 'Freigegeben'
      when 'BestellungAngelegt' then 'Bestellung angelegt'
      when 'Fehler'             then 'Fehler'
      else status
    end as statusText : String(30),
    // Visibility of the purchase order section on the FE object page:
    // the facets for the purchase order are hidden via @UI.Hidden
    // as long as no purchase order has been created.
    case when poNumber is null then true else false
    end as poFacetHidden : Boolean
  } actions {
    // Bound wrappers for Fiori Elements: @UI.DataFieldForAction needs
    // bound actions. The wrappers delegate 1:1 to the same logic as
    // the unbound actions below (incl. segregation of duties and
    // BAPI RETURN result). The acting demo user comes – as in the
    // Freestyle UI – as parameter userId (USER01..USER04); Fiori Elements
    // automatically shows a parameter dialog for it.
    // The userId parameter has a value list with fixed values
    // (entity DemoUsers): Fiori Elements renders it in the
    // action dialog as a selection list instead of a free-text field – an
    // unknown user cannot be entered.
    action markReviewedBound(userId : String @(
      Common.ValueList : {
        $Type          : 'Common.ValueListType',
        CollectionPath : 'DemoUsers',
        Parameters     : [
          {
            $Type             : 'Common.ValueListParameterInOut',
            LocalDataProperty : userId,
            ValueListProperty : 'userId'
          },
          {
            $Type             : 'Common.ValueListParameterDisplayOnly',
            ValueListProperty : 'userName'
          },
          {
            $Type             : 'Common.ValueListParameterDisplayOnly',
            ValueListProperty : 'role'
          }
        ]
      },
      Common.ValueListWithFixedValues : true
    )) returns String;
    action releaseBound(userId : String @(
      Common.ValueList : {
        $Type          : 'Common.ValueListType',
        CollectionPath : 'DemoUsers',
        Parameters     : [
          {
            $Type             : 'Common.ValueListParameterInOut',
            LocalDataProperty : userId,
            ValueListProperty : 'userId'
          },
          {
            $Type             : 'Common.ValueListParameterDisplayOnly',
            ValueListProperty : 'userName'
          },
          {
            $Type             : 'Common.ValueListParameterDisplayOnly',
            ValueListProperty : 'role'
          }
        ]
      },
      Common.ValueListWithFixedValues : true
    )) returns String;
    action createPurchaseOrderBound(userId : String @(
      Common.ValueList : {
        $Type          : 'Common.ValueListType',
        CollectionPath : 'DemoUsers',
        Parameters     : [
          {
            $Type             : 'Common.ValueListParameterInOut',
            LocalDataProperty : userId,
            ValueListProperty : 'userId'
          },
          {
            $Type             : 'Common.ValueListParameterDisplayOnly',
            ValueListProperty : 'userName'
          },
          {
            $Type             : 'Common.ValueListParameterDisplayOnly',
            ValueListProperty : 'role'
          }
        ]
      },
      Common.ValueListWithFixedValues : true
    )) returns PoCreateResult;
  };

  // Bypass also on the items: item PATCHes of the Freestyle
  // app address this entity directly (req.target), the check in
  // CAP looks at the target entity of the request.
  @odata.draft.bypass
  entity PurchaseRequestItems as projection on scan2po.PurchaseRequestItems;

  /**
   * Created purchase orders (result of BAPI_PO_CREATE1, mock):
   * persisted header data + items + RETURN table, 1:1 with the
   * request (navigation purchaseOrder from PurchaseRequests). Read-only;
   * written exclusively server-side on successful
   * creation in createPurchaseOrder.
   */
  @readonly
  entity PurchaseOrders as projection on scan2po.PurchaseOrders;

  @readonly
  entity PurchaseOrderItems as projection on scan2po.PurchaseOrderItems;

  @readonly
  entity PurchaseOrderReturnLines as projection on scan2po.PurchaseOrderReturnLines {
    *,
    // Criticality for the type display in Fiori Elements
    // (1 = negative/E, 2 = critical/W, 3 = positive/S, 5 = info)
    case msgType
      when 'S' then 3
      when 'E' then 1
      when 'W' then 2
      when 'I' then 5
      when 'A' then 1
      else 0
    end as msgTypeCriticality : Integer
  };

  /**
   * Original documents (Task D): bytes of the uploaded files, per
   * request exactly one document. Media access via
   * GET /SourceDocuments(<requestID>)/content (content type from
   * mimeType). Exposed read-only; written exclusively
   * server-side in uploadAndExtract after the file guard has passed.
   */
  @readonly
  entity SourceDocuments as projection on scan2po.SourceDocuments;

  /** The four demo users (value list of the userId action parameter). */
  @readonly
  entity DemoUsers as projection on scan2po.DemoUsers;

  /** Value list of the existing suppliers (search help in the FE filter). */
  @readonly
  entity Suppliers as select from scan2po.PurchaseRequests {
    key supplierName
  } group by supplierName;

  /** Value list of the existing stores/plants (search help in the FE filter). */
  @readonly
  entity Plants as select from scan2po.PurchaseRequests {
    key plant,
        storeName
  } group by plant, storeName;

  /**
   * Value list of the existing status values (search help in the FE filter):
   * code + display text as in the calculated column statusText of the
   * PurchaseRequests projection, so the FE filter shows a real
   * selection list with readable texts instead of a code free-text field.
   */
  @readonly
  entity Statuses as select from scan2po.PurchaseRequests {
    key status,
    case status
      when 'Entwurf'            then 'Entwurf'
      when 'Geprueft'           then 'Geprüft'
      when 'Freigegeben'        then 'Freigegeben'
      when 'BestellungAngelegt' then 'Bestellung angelegt'
      when 'Fehler'             then 'Fehler'
      else status
    end as statusText : String(30)
  } group by status;

  /** Value list of the existing sources (search help in the FE filter). */
  @readonly
  entity Sources as select from scan2po.PurchaseRequests {
    key sourceType
  } group by sourceType;

  /** Simulated purchasing mailbox, read-only (data from srv/mock-mail.js). */
  @readonly
  entity EmailInbox as projection on scan2po.EmailInbox;

  /**
   * Demo outbox: sent e-mail inquiries for the request. Exposed
   * read-only; written exclusively server-side in
   * the action sendInquiry (no direct POST from the UI).
   */
  @readonly
  entity SentEmails as projection on scan2po.SentEmails;

  /**
   * Attachments of the inquiries (PDF dossier / Excel), genuinely
   * generated and persisted at send time. Retrieval of the bytes via the media URL
   * GET /SentEmailAttachments(<ID>)/content – same pattern as for
   * the original documents (SourceDocuments).
   */
  @readonly
  entity SentEmailAttachments as projection on scan2po.SentEmailAttachments;

  /** A selectable recipient of the e-mail inquiry. */
  type InquiryRecipient {
    recipientKey : String(20);   // USER01..USER04 or 'SUPPLIER'
    name         : String(120);
    email        : String(120);
  }

  /** Pre-filled draft of the e-mail inquiry (dialog of the detail view). */
  type InquiryDraft {
    subject    : String(300);
    body       : LargeString;
    recipients : many InquiryRecipient;
  }

  /**
   * Freely entered additional recipient of the inquiry (e.g. one's own
   * e-mail address in the Fiori Elements app): name optional, e-mail
   * mandatory, format is checked server-side. Goes, in addition to the
   * recipients from the value list (recipientKeys), into the same
   * demo outbox – no real SMTP dispatch.
   */
  type FreeRecipient {
    name  : String(120);
    email : String(120);
  }

  /** Result of the standalone PDF export (Base64, download in the browser). */
  type PdfExport {
    fileName    : String(200);
    contentType : String(100);
    base64      : LargeString;
  }

  /**
   * Prepare the e-mail inquiry: returns subject + pre-filled
   * text (request data + triggered errors/warnings of the exception
   * catalogue) and the selectable recipients (four demo users +
   * supplier of the request) for the dialog of the detail view.
   */
  action prepareInquiry(requestID : UUID, userId : String) returns InquiryDraft;

  /**
   * "Send" the e-mail inquiry: validates recipients (at least one),
   * subject and text, on request creates the attachments (PDF dossier
   * and/or Excel, genuinely generated server-side) and stores the mail
   * including attachments in the demo outbox (SentEmails). No real
   * dispatch – in production, mail service/destination.
   */
  action sendInquiry(requestID : UUID, userId : String, recipientKeys : array of String, extraRecipients : array of FreeRecipient, subject : String, body : LargeString, attachPdf : Boolean, attachExcel : Boolean) returns String;

  /**
   * Generate the request dossier as PDF (same generation as the
   * mail attachment) and return it as a Base64 result; the detail view
   * uses it to trigger the browser download ("Export as PDF").
   */
  action exportRequestPdf(requestID : UUID) returns PdfExport;

  /** One item correction of the inline editing (Freestyle detail). */
  type ItemCorrection {
    itemID       : UUID;
    quantity     : Decimal(13, 3);
    unitPrice    : Decimal(13, 2);
    materialText : String(120);
  };

  /** Result of an e-mail import. */
  type ImportResult {
    requestID : UUID;
    message   : String;
  };

  /**
   * Import e-mail: creates a request and runs the attachment through
   * the same extraction pipeline as an upload PDF (source = Email).
   * Role Erfasser only. E-mails without a quote are rejected; a second
   * import of the same e-mail is also rejected (no duplicate).
   */
  action importEmail(emailId : String, userId : String) returns ImportResult;

  /** One line of the BAPI RETURN table (BAPI_PO_CREATE1) in full
      BAPIRET2 structure. */
  type BapiReturn {
    TYPE       : String(1);   // S = success, E = error, W = warning, I = info
    ID         : String(20);  // Message class, e.g. 'ME' or '06'
    NUMBER     : String(3);   // Message number
    MESSAGE    : String(220); // Message text
    LOG_NO     : String(20);  // Application log: number
    LOG_MSG_NO : String(6);   // Application log: sequential message number
    MESSAGE_V1 : String(50);  // Message variable 1 (on success: purchase order number)
    MESSAGE_V2 : String(50);  // Message variable 2
    MESSAGE_V3 : String(50);  // Message variable 3
    MESSAGE_V4 : String(50);  // Message variable 4
    PARAMETER  : String(32);  // Affected BAPI structure ('POHEADER'/'POITEM')
    ROW        : Integer;     // Line in the structure (0 = header, otherwise item no.)
    FIELD      : String(30);  // Affected field
  };

  /** POHEADER of BAPI_PO_CREATE1 (header data of the purchase order). */
  type BapiPoHeader {
    COMP_CODE : String(4);
    DOC_TYPE  : String(4);
    VENDOR    : String(10);
    PURCH_ORG : String(4);
    PUR_GROUP : String(3);
    CURRENCY  : String(3);
    DOC_DATE  : String(10);
    LANGU     : String(2);
    PMNTTRMS  : String(4);
    CREATED_BY : String(12);
  };

  /** POHEADERX: 'X' flags for the populated header fields. */
  type BapiPoHeaderX {
    COMP_CODE : String(1);
    DOC_TYPE  : String(1);
    VENDOR    : String(1);
    PURCH_ORG : String(1);
    PUR_GROUP : String(1);
    CURRENCY  : String(1);
    DOC_DATE  : String(1);
    LANGU     : String(1);
    PMNTTRMS  : String(1);
    CREATED_BY : String(1);
  };

  /** One POITEM line of BAPI_PO_CREATE1. */
  type BapiPoItem {
    PO_ITEM    : String(5);
    MATERIAL   : String(40);
    SHORT_TEXT : String(120);
    MATL_GROUP : String(20);
    PLANT      : String(4);
    STGE_LOC   : String(4);
    QUANTITY   : Decimal(13,3);
    ORDER_UNIT : String(3);
    NET_PRICE  : Decimal(15,2);
    GR_PRICE   : Decimal(15,2);
    PRICE_UNIT : Integer;
    TAX_CODE   : String(4);
    ITEM_CAT   : String(1);
    ACCTASSCAT : String(1);
    PREQ_NAME  : String(12);
  };

  /** POITEMX line: 'X' flags for the populated item fields. */
  type BapiPoItemX {
    PO_ITEM    : String(5);
    MATERIAL   : String(1);
    SHORT_TEXT : String(1);
    MATL_GROUP : String(1);
    PLANT      : String(1);
    STGE_LOC   : String(1);
    QUANTITY   : String(1);
    ORDER_UNIT : String(1);
    NET_PRICE  : String(1);
    GR_PRICE   : String(1);
    PRICE_UNIT : String(1);
    TAX_CODE   : String(1);
    ITEM_CAT   : String(1);
    PREQ_NAME  : String(1);
  };

  /** One POSCHEDULE line (schedule line) of BAPI_PO_CREATE1. */
  type BapiPoSchedule {
    PO_ITEM       : String(5);
    SCHED_LINE    : String(4);
    DELIVERY_DATE : String(10);
    QUANTITY      : Decimal(13,3);
  };

  /** Complete transfer payload to BAPI_PO_CREATE1. */
  type BapiPayload {
    POHEADER   : BapiPoHeader;
    POHEADERX  : BapiPoHeaderX;
    POITEM     : many BapiPoItem;
    POITEMX    : many BapiPoItemX;
    POSCHEDULE : many BapiPoSchedule;
  };

  /** Result of purchase order creation incl. payload and complete
      RETURN table. EXPURCHASEORDER = export parameter of the BAPI. */
  type PoCreateResult {
    poNumber        : String;
    EXPURCHASEORDER : String;
    status          : String;
    message         : String;
    payload         : BapiPayload;
    bapiReturn      : many BapiReturn;
  };

  /**
   * Upload document + extraction (mock DOX). In production: call the DOX service.
   * Two inputs (F1/F1a): sourceType = 'PDF' (manual upload) or
   * 'Photo' (camera, possibly several images -> merged server-side into a PDF, F1c).
   * pageCount: PDF pages or number of photos.
   * Segregation of duties: role Erfasser only; userId = demo user (USER01..USER04),
   * if omitted, USER01 applies.
   * fileContent/fileMimeType (optional, Task D + file guard): Base64 bytes
   * of the uploaded file. If bytes are supplied, the server checks the signature
   * (magic bytes: only PDF/JPG/PNG) and size (max. 10 MB); on rejection
   * the draft is discarded – no request remains. Valid
   * files are stored as a SourceDocument for the request and can be retrieved again in
   * the detail view. Examples and the e-mail mock send
   * no bytes (trusted demo assets, no guard).
   */
  action uploadAndExtract(requestID : UUID, fileName : String, sourceType : String, pageCount : Integer, userId : String, variant : String, fileContent : LargeString, fileMimeType : String) returns {
    extractedFields : Integer;   // Number of extracted fields
    avgConfidence   : Decimal(4,3);
    sourceType      : String;    // Intake channel actually processed
    pages           : Integer;   // Processed pages (after merge)
    message         : String;
  };

  /**
   * Mandatory confirmation of an individual item with confidence < 0.80.
   * Role Pruefer only. Only once all such items are confirmed
   * can the request be marked as reviewed.
   */
  action confirmItem(requestID : UUID, itemID : UUID, userId : String) returns String;

  /**
   * Inline correction of the items (quantity/unit price/material text)
   * from the Freestyle detail page, only in status Entwurf. Runs as
   * an action instead of an item PATCH, because the OData V4 model of UI5
   * does not submit changes to child entities of an ACTIVE draft root node
   * (submitBatch hangs or reports "can only
   * be modified via its root entity") – the server-side
   * @odata.draft.bypass alone is not sufficient for the model. The
   * handler validates server-side (among other things packaging unit, rule
   * 221) and recalculates item and header totals; a rejection
   * rolls back the entire correction.
   */
  action correctItems(requestID : UUID, corrections : array of ItemCorrection) returns String;

  /** Status Entwurf -> Geprueft. Role Pruefer only, Erfasser != Pruefer (four-eyes). */
  action markReviewed(requestID : UUID, userId : String) returns String;

  /** Status Geprueft -> Freigegeben. Role Freigeber only, Pruefer != Freigeber. */
  action release(requestID : UUID, userId : String) returns String;

  /** Create purchase order (mock against BAPI_PO_CREATE1). The only precondition
      is status Freigegeben – the release is the controlled gate,
      after that any demo user may create it (poCreatedBy records
      who it was). Idempotent. Returns the BAPI RETURN table as well. */
  action createPurchaseOrder(requestID : UUID, userId : String) returns PoCreateResult;

  /**
   * Clear the NEW flag: the detail view calls this action when
   * opening a request; afterwards the list no longer shows the NEW badge for
   * this request. No role check (pure read confirmation).
   */
  action markSeen(requestID : UUID) returns String;
}
