// Model entry point for `cds serve` / `cds watch` (npm start):
// cds.load('*') only reads the *.cds files located DIRECTLY in db/, srv/
// or app/. The Fiori Elements annotations are one level
// deeper (app/fiori-elements/annotations.cds) and would otherwise not
// reach the served model (and thus not the $metadata).
// This index pulls the service definition and FE annotations into a
// shared model. The Freestyle app reads no annotations and
// is unaffected by this.
using from './service';
using from '../app/fiori-elements/annotations';
using from '../app/analytics/annotations';
