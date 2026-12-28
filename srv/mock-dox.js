'use strict';
/**
 * Mock fuer SAP Document Information Extraction (DOX).
 * In Produktion: DOX-Job per REST anlegen, Polling, Ergebnis-JSON parsen.
 * Hier: deterministische Dummy-Extraktion aus einer Beispiel-Quote.
 * Keine echten Firmendaten – alles Beispieldaten.
 *
 * Zwei Eingaenge (F1/F1a/F1c):
 *  - 'PDF'   : manuell hochgeladene PDF, geht unveraendert in die Extraktion.
 *  - 'Photo' : ein oder mehrere Kamera-Bilder. Pfad A (Default): Bilder werden
 *              in Aufnahmereihenfolge zu einer mehrseitigen PDF gemerged und
 *              laufen dann durch dieselbe Pipeline wie eine Upload-PDF.
 *              (Pfad B – Bilder direkt an DOX, das JPG/PNG/TIFF kann – waere
 *              nur ein anderer Adapter-Aufruf, kein Business-Logic-Umbau.)
 *              Foto-Konfidenzen sind realistisch etwas tiefer als bei
 *              nativer PDF -> die < 0.80-Warnlogik im UI greift oefter (F3).
 */
module.exports = {
  extract(fileName = 'Angebot_LieferantA.pdf', opts = {}) {
    const sourceType = opts.sourceType === 'Photo' ? 'Photo' : 'PDF';
    const pages = Number.isInteger(opts.pageCount) && opts.pageCount > 0
      ? opts.pageCount
      : (sourceType === 'Photo' ? 1 : 2);
    const isPhoto = sourceType === 'Photo';

    const result = {
      header: {
        supplierName: 'Lieferant A AG (Beispiel)',
        supplierId: null, // ohne Stammdaten nicht matchbar
        quoteNumber: 'ANG-2026-0815',
        quoteDate: '2026-12-20',
        currency: 'CHF',
        deliveryDate: '2027-01-15',
        paymentTerms: '30 Tage netto',
        totalAmount: 1240.0,
      },
      items: [
        {
          materialNumber: null,
          materialText: 'Buerostuhl ergonomisch (Beispiel)',
          materialGroup: 'BUEROMAT',
          quantity: 4, unit: 'ST', unitPrice: 260.0, totalPrice: 1040.0,
          confidence: isPhoto ? 0.91 : 0.97,
        },
        {
          materialNumber: null,
          materialText: 'Monitorhalterung (Beispiel)',
          materialGroup: 'BUEROMAT',
          quantity: 4, unit: 'ST', unitPrice: 50.0, totalPrice: 200.0,
          confidence: isPhoto ? 0.64 : 0.72, // < 0.80 -> im UI gelb, Pflicht-Review
        },
      ],
      raw: {
        mock: true,
        source: fileName,
        engine: 'DOX-Mock v1',
        sourceType,
        pages,
        // Foto-Pfad A: Merge-Schritt wird im Audit-JSON sichtbar (F1c)
        ...(isPhoto ? {
          inputFormat: 'image',
          mergedToPdf: true,
          mergeOrder: 'Aufnahmereihenfolge',
          mergedFileName: 'Foto-Upload_merged.pdf',
        } : { inputFormat: 'pdf' }),
      },
    };
    result.sourceType = sourceType;
    result.pages = pages;
    return result;
  },
};
