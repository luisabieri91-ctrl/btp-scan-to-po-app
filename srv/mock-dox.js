'use strict';
/**
 * Mock fuer SAP Document Information Extraction (DOX).
 * In Produktion: DOX-Job per REST anlegen, Polling, Ergebnis-JSON parsen.
 * Hier: deterministische Dummy-Extraktion von Beispiel-Angeboten aus dem
 * Retail-Szenario (Filialbedarf einer Schweizer Detailhandelskette).
 * Keine echten Firmendaten – alles Beispieldaten.
 *
 * Varianten:
 *  - 'retail' : Angebot der Retail Bedarf AG (8 Positionen, CHF 7'640.00) –
 *               identisch fuer PDF-Upload, Foto und E-Mail-Import (MAIL-001).
 *  - 'bakery' : kleineres Angebot der Baeckerei Muster AG (3 Positionen,
 *               CHF 464.00) – nur per E-Mail-Import (MAIL-002).
 *
 * Foto-Eingang (F1a/F1c): Bilder werden in Aufnahmereihenfolge zu einer PDF
 * gemerged und laufen durch dieselbe Pipeline; die Konfidenzen sind
 * realistisch etwas tiefer als bei nativer PDF (-0.06), damit die
 * < 0.80-Bestaetigungslogik oefter greift (F3).
 *
 * Konfidenzen stehen nur auf Positionsebene zur Verfuegung (der DOX-Mock
 * liefert keine feldbezogenen Konfidenzen fuer die Kopfdaten). In der
 * Retail-Variante liegen drei der acht Positionen unter 0.80 und muessen
 * vom Pruefer einzeln bestaetigt werden.
 */
module.exports = {
  extract(fileName = 'beispielrechnung.pdf', opts = {}) {
    const variant = ['retail', 'bakery', 'problems', 'expired', 'opening'].includes(opts.variant)
      ? opts.variant : 'retail';
    const isPhoto = !!opts.photo;
    const pages = Number.isInteger(opts.pageCount) && opts.pageCount > 0 ? opts.pageCount : 1;
    // Foto-Aufnahmen sind schwerer lesbar -> pauschal -0.06 auf jede Konfidenz
    const conf = (pdfConf) => (isPhoto ? Math.max(0.3, Number((pdfConf - 0.06).toFixed(2))) : pdfConf);
    const item = (materialNumber, materialText, materialGroup, quantity, unitPrice, confidence, vatRate = 8.1) => ({
      materialNumber, materialText, materialGroup,
      quantity, unit: 'ST', unitPrice,
      totalPrice: Math.round(quantity * unitPrice * 100) / 100,
      confidence: conf(confidence), vatRate,
    });

    if (variant === 'bakery') {
      // Beispiel E "Lokaler Direktlieferant" (= E-Mail MAIL-002): Liefertermin
      // ist ein Dienstag (Baeckerei liefert nur Mo/Mi/Fr -> Warnung) und die
      // Sandwich-Platten tragen faelschlich 8.1 % statt 2.6 % MwSt (Warnung).
      return {
        header: {
          plant: '1000',
          storeName: 'Filiale Zürich HB (Beispiel)',
          supplierName: 'Bäckerei Muster AG (Beispiel)',
          supplierId: null,
          quoteNumber: 'ANG-2026-0912',
          quoteDate: '2026-12-27',
          quoteValidTo: '2027-01-20',
          currency: 'CHF',
          deliveryDate: '2027-01-05', // Dienstag
          paymentTerms: '30 Tage netto',
          totalAmount: 381.0,
        },
        items: [
          item('200001', 'Gipfeli (Beispiel)', 'FRISCHWARE', 120, 1.1, 0.95, 2.6),
          item('200002', 'Zopf 500 g (Beispiel)', 'FRISCHWARE', 30, 4.6, 0.91, 2.6),
          item('200003', 'Sandwich-Platten gemischt (Beispiel)', 'FRISCHWARE', 6, 18.5, 0.68, 8.1), // < 0.80, MwSt falsch
        ],
        pages,
        raw: { mock: true, source: fileName, engine: 'DOX-Mock v2 (Retail)', variant, inputFormat: isPhoto ? 'image' : 'pdf' },
      };
    }

    if (variant === 'opening') {
      // Beispiel D "Neueröffnung Filiale": Projektbestellung CHF 24'500 –
      // laeuft sauber durch die Kette, scheitert bei der Anlage nur am
      // Freigabe-Limit (Kompetenzordnung) und am Filial-Budget.
      return {
        header: {
          plant: '1000',
          storeName: 'Filiale Zürich HB (Beispiel)',
          supplierName: 'Retail Bedarf AG (Beispiel)',
          supplierId: null,
          quoteNumber: 'ANG-2026-1251',
          quoteDate: '2026-12-21',
          quoteValidTo: '2027-02-28',
          currency: 'CHF',
          deliveryDate: '2027-02-15',
          paymentTerms: '30 Tage netto, 2 % Skonto innert 10 Tagen',
          totalAmount: 24500.0,
        },
        items: [
          item('100002', 'Regalelement Metall 90 cm (Beispiel)', 'FILIALBEDARF', 40, 145.0, 0.96),
          item('100001', 'Einkaufswagen 145 L (Beispiel)', 'FILIALBEDARF', 30, 189.0, 0.97),
          item('100003', 'Kassensystem POS Terminal (Beispiel)', 'FILIALBEDARF', 4, 920.0, 0.94),
          item('100009', 'Kühlregal Theke (Beispiel)', 'FILIALBEDARF', 1, 4850.0, 0.91),
          item('100010', 'Warensicherungssystem EAS (Beispiel)', 'FILIALBEDARF', 1, 4500.0, 0.89),
        ],
        pages,
        raw: { mock: true, source: fileName, engine: 'DOX-Mock v2 (Retail)', variant, inputFormat: isPhoto ? 'image' : 'pdf' },
      };
    }

    if (variant === 'problems') {
      // Beispiel B "Angebot mit Problemen": loest bei der Bestellanlage
      // mehrere Ausnahmen aus (nicht gelistet, Freitext, Verpackungseinheit,
      // Preisabweichung + EUR-Waehrung als Warnungen). Angebot in EUR.
      // Details: mock-masterdata.js / mock-po.js.
      return {
        header: {
          plant: '1000',
          storeName: 'Filiale Zürich HB (Beispiel)',
          supplierName: 'Retail Bedarf AG (Beispiel)',
          supplierId: null,
          quoteNumber: 'ANG-2026-1248',
          quoteDate: '2026-12-21',
          quoteValidTo: '2027-01-20',
          currency: 'EUR',
          deliveryDate: '2027-01-15',
          paymentTerms: '30 Tage netto, 2 % Skonto innert 10 Tagen',
          totalAmount: 5813.45,
        },
        items: [
          item('100001', 'Einkaufswagen 145 L (Beispiel)', 'FILIALBEDARF', 10, 189.0, 0.97), // sauber
          item('100008', 'Gartenmöbel-Set (Beispiel)', 'FILIALBEDARF', 3, 349.0, 0.90), // nicht gelistet -> E
          item(null, 'Dekoration nach Absprache (Beispiel)', 'FILIALBEDARF', 1, 120.0, 0.85), // Freitext ohne Materialnummer -> E
          item('100003', 'Kassensystem POS Terminal (Beispiel)', 'FILIALBEDARF', 2, 1150.0, 0.93), // +25 % ueber Vertragspreis -> W
          item('100005', 'Tragetaschen Papier gross (Beispiel)', 'FILIALBEDARF', 537, 0.85, 0.74), // keine 100er-Einheit -> E, < 0.80
        ],
        pages,
        raw: { mock: true, source: fileName, engine: 'DOX-Mock v2 (Retail)', variant, inputFormat: isPhoto ? 'image' : 'pdf' },
      };
    }

    if (variant === 'expired') {
      // Beispiel C "Abgelaufen / Betrieb geschlossen": Filiale Winterthur
      // (Werk 2000, geschlossen) + Angebotsgueltigkeit in der Vergangenheit.
      return {
        header: {
          plant: '2000',
          storeName: 'Filiale Winterthur (Beispiel)',
          supplierName: 'Retail Bedarf AG (Beispiel)',
          supplierId: null,
          quoteNumber: 'ANG-2026-1250',
          quoteDate: '2026-11-30',
          quoteValidTo: '2026-12-15',
          currency: 'CHF',
          deliveryDate: '2027-01-15',
          paymentTerms: '30 Tage netto, 2 % Skonto innert 10 Tagen',
          totalAmount: 756.0,
        },
        items: [
          item('100001', 'Einkaufswagen 145 L (Beispiel)', 'FILIALBEDARF', 4, 189.0, 0.95),
        ],
        pages,
        raw: { mock: true, source: fileName, engine: 'DOX-Mock v2 (Retail)', variant, inputFormat: isPhoto ? 'image' : 'pdf' },
      };
    }

    // Beispiel A "Standard-Angebot" (Happy Path)
    return {
      header: {
        plant: '1000',
        storeName: 'Filiale Zürich HB (Beispiel)',
        supplierName: 'Retail Bedarf AG (Beispiel)',
        supplierId: null, // ohne Stammdaten nicht matchbar
        quoteNumber: 'ANG-2026-1247',
        quoteDate: '2026-12-21',
        quoteValidTo: '2027-01-20',
        currency: 'CHF',
        deliveryDate: '2027-01-15',
        paymentTerms: '30 Tage netto, 2 % Skonto innert 10 Tagen',
        totalAmount: 7640.0,
      },
      items: [
        item('100001', 'Einkaufswagen 145 L (Beispiel)', 'FILIALBEDARF', 10, 189.0, 0.97),
        item('100002', 'Regalelement Metall 90 cm (Beispiel)', 'FILIALBEDARF', 12, 145.0, 0.88),
        item('100003', 'Kassensystem POS Terminal (Beispiel)', 'FILIALBEDARF', 2, 1150.0, 0.93),
        item('100004', 'Preisschilder-Set (Beispiel)', 'FILIALBEDARF', 50, 6.4, 0.66), // < 0.80
        item('100005', 'Tragetaschen Papier gross (Beispiel)', 'FILIALBEDARF', 500, 0.85, 0.74), // < 0.80
        item('100011', 'Einkaufskorb Kunststoff (Beispiel)', 'FILIALBEDARF', 40, 12.5, 0.92),
        item('100012', 'Warenschild-Halter A4 (Beispiel)', 'FILIALBEDARF', 200, 1.9, 0.84),
        item('100006', 'Anlieferung Filiale (Beispiel)', 'FILIALBEDARF', 1, 85.0, 0.59), // < 0.80
      ],
      pages,
      raw: {
        mock: true,
        source: fileName,
        engine: 'DOX-Mock v2 (Retail)',
        variant,
        // Foto-Pfad A: Merge-Schritt wird im Audit-JSON sichtbar (F1c)
        ...(isPhoto ? {
          inputFormat: 'image',
          mergedToPdf: true,
          mergeOrder: 'Aufnahmereihenfolge',
          mergedFileName: 'Foto-Upload_merged.pdf',
        } : { inputFormat: 'pdf' }),
      },
    };
  },
};
