using ScanToPoService from '../../srv/service';

/*
 * Fiori-Elements-Annotierungen fuer die generierte Oberflaeche
 * (List Report + Object Page auf PurchaseRequests).
 * Diese Datei gehoert zur FE-App; die Freestyle-App (app/review)
 * liest keine Annotierungen und bleibt unveraendert.
 */

// ---------------------------------------------------------------------------
// Feld-Labels und Suchhilfen (Value Helps)
// ---------------------------------------------------------------------------
annotate ScanToPoService.PurchaseRequests with {
  supplierName @(
    Common.Label   : 'Lieferant',
    Common.ValueList: {
      $Type          : 'Common.ValueListType',
      CollectionPath : 'Suppliers',
      Parameters     : [{
        $Type             : 'Common.ValueListParameterInOut',
        LocalDataProperty : supplierName,
        ValueListProperty : 'supplierName'
      }]
    }
  );
  plant @(
    Common.Label   : 'Filiale (Werk)',
    Common.ValueList: {
      $Type          : 'Common.ValueListType',
      CollectionPath : 'Plants',
      Parameters     : [
        {
          $Type             : 'Common.ValueListParameterInOut',
          LocalDataProperty : plant,
          ValueListProperty : 'plant'
        },
        {
          $Type             : 'Common.ValueListParameterDisplayOnly',
          ValueListProperty : 'storeName'
        }
      ]
    }
  );
  storeName   @Common.Label: 'Filiale';
  quoteNumber @Common.Label: 'Angebotsnummer';
  quoteDate   @Common.Label: 'Angebotsdatum';
  totalAmount @(
    Common.Label       : 'Betrag',
    Measures.ISOCurrency: currency
  );
  status      @Common.Label: 'Status';
  statusText  @Common.Label: 'Status';
  sourceType  @Common.Label: 'Quelle';
  poNumber    @Common.Label: 'PO-Nummer';
};

// ---------------------------------------------------------------------------
// List Report: Kopf, Filter, Tabelle, Aktionen, Donut-Chart
// ---------------------------------------------------------------------------
annotate ScanToPoService.PurchaseRequests with @(
  UI.HeaderInfo: {
    $Type          : 'UI.HeaderInfoType',
    TypeName       : 'Antrag',
    TypeNamePlural : 'Anträge',
    Title          : {
      $Type : 'UI.DataField',
      Value : quoteNumber
    },
    Description    : {
      $Type : 'UI.DataField',
      Value : supplierName
    }
  },
  UI.SelectionFields : [
    supplierName,
    status,
    plant,
    sourceType
  ],
  UI.LineItem : [
    {
      $Type : 'UI.DataField',
      Value : supplierName
    },
    {
      $Type : 'UI.DataField',
      Value : quoteNumber
    },
    {
      $Type : 'UI.DataField',
      Value : storeName
    },
    {
      $Type : 'UI.DataField',
      Value : totalAmount
    },
    {
      $Type                     : 'UI.DataField',
      Value                     : statusText,
      Criticality               : statusCriticality,
      CriticalityRepresentation : #WithIcon
    },
    {
      $Type : 'UI.DataField',
      Value : sourceType
    },
    {
      $Type : 'UI.DataField',
      Value : poNumber
    },
    {
      $Type  : 'UI.DataFieldForAction',
      Action : 'ScanToPoService.markReviewedBound',
      Label  : 'Als geprüft markieren'
    },
    {
      $Type  : 'UI.DataFieldForAction',
      Action : 'ScanToPoService.releaseBound',
      Label  : 'Freigeben'
    },
    {
      $Type  : 'UI.DataFieldForAction',
      Action : 'ScanToPoService.createPurchaseOrderBound',
      Label  : 'Bestellung anlegen'
    }
  ],
  // Dieselben Aktionen im Kopf der Object Page
  UI.Identification : [
    {
      $Type  : 'UI.DataFieldForAction',
      Action : 'ScanToPoService.markReviewedBound',
      Label  : 'Als geprüft markieren'
    },
    {
      $Type  : 'UI.DataFieldForAction',
      Action : 'ScanToPoService.releaseBound',
      Label  : 'Freigeben'
    },
    {
      $Type  : 'UI.DataFieldForAction',
      Action : 'ScanToPoService.createPurchaseOrderBound',
      Label  : 'Bestellung anlegen'
    }
  ],
  // Donut wie in der Freestyle-ALP: Betrag (Measure) nach Status (Dimension).
  // Ob die Aggregation tatsaechlich Daten liefert, haengt vom $apply-Support
  // des OData-Adapters ab (im Round-Test per Query geprueft).
  UI.Chart : {
    $Type           : 'UI.ChartDefinitionType',
    Title           : 'Betrag nach Status',
    ChartType       : #DONUT,
    Dimensions      : [status],
    Measures        : [totalAmount],
    DimensionAttributes: [{
      $Type     : 'UI.ChartDimensionAttributeType',
      Dimension : status,
      Role      : #CATEGORY
    }],
    MeasureAttributes: [{
      $Type   : 'UI.ChartMeasureAttributeType',
      Measure : totalAmount,
      Role    : #AXIS_1
    }]
  },
  UI.PresentationVariant: {
    $Type         : 'UI.PresentationVariantType',
    Visualizations: [
      '@UI.Chart',
      '@UI.LineItem'
    ]
  },
  Aggregation.ApplySupported: {
    $Type              : 'Aggregation.ApplySupportedType',
    Transformations    : [
      'aggregate',
      'groupby',
      'filter'
    ],
    GroupableProperties: [
      status,
      supplierName,
      plant,
      sourceType
    ],
    AggregatableProperties: [{
      $Type    : 'Aggregation.AggregatablePropertyType',
      Property : totalAmount
    }]
  }
);

// ---------------------------------------------------------------------------
// Object Page: Kopf-Feldgruppe + Positionen als Tabelle
// ---------------------------------------------------------------------------
annotate ScanToPoService.PurchaseRequests with @(
  UI.FieldGroup #Header: {
    $Type : 'UI.FieldGroupType',
    Data  : [
      {
        $Type : 'UI.DataField',
        Value : totalAmount
      },
      {
        $Type : 'UI.DataField',
        Value : storeName
      },
      {
        $Type : 'UI.DataField',
        Value : plant
      },
      {
        $Type : 'UI.DataField',
        Value : sourceType
      },
      {
        $Type : 'UI.DataField',
        Value : quoteDate
      },
      {
        $Type : 'UI.DataField',
        Value : poNumber
      },
      {
        $Type                     : 'UI.DataField',
        Value                     : statusText,
        Criticality               : statusCriticality,
        CriticalityRepresentation : #WithIcon
      }
    ]
  },
  UI.Facets : [
    {
      $Type  : 'UI.ReferenceFacet',
      ID     : 'HeaderData',
      Label  : 'Antragsdaten',
      Target : '@UI.FieldGroup#Header'
    },
    {
      $Type  : 'UI.ReferenceFacet',
      ID     : 'ItemsTable',
      Label  : 'Positionen',
      Target : 'items/@UI.LineItem'
    }
  ]
);

annotate ScanToPoService.PurchaseRequestItems with @(
  UI.LineItem: [
    {
      $Type : 'UI.DataField',
      Value : materialNumber,
      Label : 'Material'
    },
    {
      $Type : 'UI.DataField',
      Value : materialText,
      Label : 'Bezeichnung'
    },
    {
      $Type : 'UI.DataField',
      Value : quantity,
      Label : 'Menge'
    },
    {
      $Type : 'UI.DataField',
      Value : unit,
      Label : 'ME'
    },
    {
      $Type : 'UI.DataField',
      Value : unitPrice,
      Label : 'Einzelpreis'
    },
    {
      $Type : 'UI.DataField',
      Value : totalPrice,
      Label : 'Positionssumme'
    },
    {
      $Type : 'UI.DataField',
      Value : vatRate,
      Label : 'MwSt %'
    },
    {
      $Type : 'UI.DataField',
      Value : confidence,
      Label : 'Confidence'
    },
    {
      $Type : 'UI.DataField',
      Value : confirmed,
      Label : 'Bestätigt'
    }
  ]
);
