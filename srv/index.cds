// Modell-Einstieg fuer `cds serve` / `cds watch` (npm start):
// cds.load('*') liest nur die *.cds-Dateien, die DIREKT in db/, srv/
// bzw. app/ liegen. Die Fiori-Elements-Annotierungen liegen eine Ebene
// tiefer (app/fiori-elements/annotations.cds) und wuerden sonst nicht
// ins servierte Modell (und damit nicht ins $metadata) gelangen.
// Dieser Index zieht Service-Definition und FE-Annotierungen in ein
// gemeinsames Modell. Die Freestyle-App liest keine Annotierungen und
// bleibt davon unberuehrt.
using from './service';
using from '../app/fiori-elements/annotations';
using from '../app/analytics/annotations';
