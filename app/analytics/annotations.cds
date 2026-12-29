using ScanToPoService from '../../srv/service';

/*
 * Analytical List Page (ALP): drittes Frontend auf demselben Service.
 * Haupt-Chart = Saeulen "Betrag pro Filiale" (plant / Summe totalAmount,
 * gleiche Auswertung wie das Visual-Filter-Chart der Freestyle-App),
 * darunter die Antrags-Tabelle; Klick auf eine Saeule filtert die
 * Tabelle. Dazu drei Visual Filter in der Filterleiste: "Betrag pro
 * Status", "Betrag pro Lieferant" und "Betrag pro Quelle" (§23) –
 * die ALP ist die Controlling-Übersicht: mehrere Aggregations-
 * Perspektiven mit Summen, Klick auf jeden Visual Filter und jede
 * Säule filtert Haupt-Chart und Tabelle gemeinsam.
 *
 * Alle Annotationen hier tragen Qualifier, damit sie die (qualifier-losen)
 * Annotationen der List-Report-App in app/fiori-elements/annotations.cds
 * nicht veraendern; beide Apps teilen sich Entitaet und LineItem.
 *
 * Warum hier Charts funktionieren, in der FE-List-Report-App aber nicht:
 * Die FE-Makros laden fuer Charts die Bibliothek sap.chart. Das
 * oeffentliche UI5-CDN liefert sap.chart fuer 1.120.0 nicht aus (404 auf
 * die Einzeldateien -> ModuleError -> weisse Seite, s. LOCAL_RUN.md §9).
 * Diese App startet deshalb mit UI5 1.120.54, wo das CDN die
 * sap.chart-Dateien ausliefert (per HTTP-Check verifiziert).
 *
 * OData V4 braucht fuer FE-Charts eine dynamische Measure:
 * Analytics.AggregatedProperty + DynamicMeasure im Chart (statt einer
 * festen Measure). Die Aggregation selbst laeuft serverseitig per
 * $apply (groupby plant, aggregate totalAmount with sum).
 */

annotate ScanToPoService.PurchaseRequests with @(
  Analytics.AggregatedProperty #TotalAmountSum: {
    $Type               : 'Analytics.AggregatedPropertyType',
    AggregatableProperty: totalAmount,
    AggregationMethod   : 'sum',
    Name                : 'TotalAmountSum',
    ![@Common.Label]    : 'Betrag (Summe)'
  },

  // Haupt-Chart: Saeulen pro Filiale (Werk)
  UI.Chart #ByPlant: {
    $Type              : 'UI.ChartDefinitionType',
    Title              : 'Betrag pro Filiale',
    ChartType          : #Column,
    Dimensions         : [plant],
    DimensionAttributes: [{
      $Type    : 'UI.ChartDimensionAttributeType',
      Dimension: plant,
      Role     : #Category
    }],
    DynamicMeasures    : ['@Analytics.AggregatedProperty#TotalAmountSum'],
    MeasureAttributes  : [{
      $Type         : 'UI.ChartMeasureAttributeType',
      DynamicMeasure: '@Analytics.AggregatedProperty#TotalAmountSum',
      Role          : #Axis1
    }]
  },

  // Praesentation der ALP: primaer das Chart, sekundaer die Tabelle
  // (beide views-Pfade im Manifest zeigen auf diese Variante; die
  // Tabelle zieht ihre Spalten aus dem qualifier-losen @UI.LineItem).
  UI.PresentationVariant #AlpMain: {
    $Type         : 'UI.PresentationVariantType',
    Text          : 'Filiale',
    Visualizations: ['@UI.Chart#ByPlant', '@UI.LineItem']
  },

  // Visual Filter: Balken pro Status (Dimension = Filterfeld status)
  UI.Chart #ByStatus: {
    $Type              : 'UI.ChartDefinitionType',
    Title              : 'Betrag pro Status',
    ChartType          : #Bar,
    Dimensions         : [status],
    DimensionAttributes: [{
      $Type    : 'UI.ChartDimensionAttributeType',
      Dimension: status,
      Role     : #Category
    }],
    DynamicMeasures    : ['@Analytics.AggregatedProperty#TotalAmountSum'],
    MeasureAttributes  : [{
      $Type         : 'UI.ChartMeasureAttributeType',
      DynamicMeasure: '@Analytics.AggregatedProperty#TotalAmountSum',
      Role          : #Axis1
    }]
  },
  UI.PresentationVariant #ByStatus: {
    $Type         : 'UI.PresentationVariantType',
    Visualizations: ['@UI.Chart#ByStatus']
  },

  // ------------------------------------------------------------------
  // Weitere Analyse-Perspektiven als VISUAL FILTER in der Filterleiste
  // (§23): Die ALP ist die Controlling-/Übersichtsebene. Mehrere Views
  // (Tabs) über Manifest-views.paths unterstützt die ALP-Variante des
  // List Report in UI5 1.120 nicht ohne Verlust der Tabelle – der
  // kanonische ALP-Weg für weitere Perspektiven sind zusätzliche
  // Visual Filter: je ein Mini-Chart mit Summen pro Dimension, Klick
  // auf einen Balken/ ein Segment filtert Haupt-Chart UND Tabelle
  // (gleiches Verhalten wie der Status-Visual-Filter aus §19).
  // ------------------------------------------------------------------

  // Visual Filter "Lieferant": Balken-Chart in der Filterleiste
  // (parallel zum Status-Visual-Filter) – Balken anklicken filtert die
  // ganze Seite auf diesen Lieferanten. Zeigt die Top-Lieferanten nach
  // Betrag (Spitzenreiter Retail Bedarf AG mit CHF 9'054).
  UI.Chart #BySupplierFilter: {
    $Type              : 'UI.ChartDefinitionType',
    Title              : 'Betrag pro Lieferant',
    ChartType          : #Bar,
    Dimensions         : [supplierName],
    DimensionAttributes: [{
      $Type    : 'UI.ChartDimensionAttributeType',
      Dimension: supplierName,
      Role     : #Category
    }],
    DynamicMeasures    : ['@Analytics.AggregatedProperty#TotalAmountSum'],
    MeasureAttributes  : [{
      $Type         : 'UI.ChartMeasureAttributeType',
      DynamicMeasure: '@Analytics.AggregatedProperty#TotalAmountSum',
      Role          : #Axis1
    }]
  },
  UI.PresentationVariant #BySupplierFilter: {
    $Type         : 'UI.PresentationVariantType',
    Visualizations: ['@UI.Chart#BySupplierFilter']
  },

  // Visual Filter "Quelle": Balken Betrag pro Eingangskanal
  // (PDF CHF 11'229 / Email CHF 5'436 / Photo CHF 2'410) – Balken
  // anklicken filtert die ganze Seite auf diesen Kanal.
  // Hinweis: Donut ist als Visual-Filter-Chart NICHT erlaubt (FE
  // meldet "Chart type is not supported for visual filters. Use a
  // line chart or a bar chart.") – deshalb hier #Bar wie bei den
  // anderen beiden Visual Filtern.
  UI.Chart #BySourceFilter: {
    $Type              : 'UI.ChartDefinitionType',
    Title              : 'Betrag pro Quelle',
    ChartType          : #Bar,
    Dimensions         : [sourceType],
    DimensionAttributes: [{
      $Type    : 'UI.ChartDimensionAttributeType',
      Dimension: sourceType,
      Role     : #Category
    }],
    DynamicMeasures    : ['@Analytics.AggregatedProperty#TotalAmountSum'],
    MeasureAttributes  : [{
      $Type         : 'UI.ChartMeasureAttributeType',
      DynamicMeasure: '@Analytics.AggregatedProperty#TotalAmountSum',
      Role          : #Axis1
    }]
  },
  UI.PresentationVariant #BySourceFilter: {
    $Type         : 'UI.PresentationVariantType',
    Visualizations: ['@UI.Chart#BySourceFilter']
  }
);

// Visual Filter haengt an der qualifizierten Werteliste des Filterfelds
// status: CollectionPath = die Entitaet selbst (Distinct-Statuswerte),
// PresentationVariantQualifier verweist auf Chart/PV #ByStatus oben.
// Das Manifest der ALP aktiviert ihn unter SelectionFields.filterFields.
annotate ScanToPoService.PurchaseRequests with {
  status @Common.ValueList #VisualFilter: {
    $Type                       : 'Common.ValueListType',
    CollectionPath              : 'PurchaseRequests',
    PresentationVariantQualifier: 'ByStatus',
    Parameters                  : [{
      $Type            : 'Common.ValueListParameterInOut',
      LocalDataProperty: status,
      ValueListProperty: 'status'
    }]
  };

  // Visual Filter "Lieferant": qualifizierte Werteliste auf demselben
  // Filterfeld; Qualifier #VisualFilter, PV-Qualifier BySupplierFilter.
  // ACHTUNG: Die List-Report-App nutzt fuer supplierName ihre eigene,
  // qualifier-lose Werteliste – diese hier ist nur in der ALP aktiv
  // (Manifest filterFields der ALP zeigt auf #VisualFilter).
  supplierName @Common.ValueList #VisualFilter: {
    $Type                       : 'Common.ValueListType',
    CollectionPath              : 'PurchaseRequests',
    PresentationVariantQualifier: 'BySupplierFilter',
    Parameters                  : [{
      $Type            : 'Common.ValueListParameterInOut',
      LocalDataProperty: supplierName,
      ValueListProperty: 'supplierName'
    }]
  };

  // Visual Filter "Quelle": PV-Qualifier BySourceFilter (Balken oben).
  sourceType @Common.ValueList #VisualFilter: {
    $Type                       : 'Common.ValueListType',
    CollectionPath              : 'PurchaseRequests',
    PresentationVariantQualifier: 'BySourceFilter',
    Parameters                  : [{
      $Type            : 'Common.ValueListParameterInOut',
      LocalDataProperty: sourceType,
      ValueListProperty: 'sourceType'
    }]
  }
};

