// Copies browser builds of runtime dependencies into site/vendor.
// Run after `npm install` when bumping versions: `npm run vendor`.
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('site/vendor', { recursive: true });
copyFileSync('node_modules/jszip/dist/jszip.min.js', 'site/vendor/jszip.min.js');
copyFileSync('node_modules/jszip/LICENSE.markdown', 'site/vendor/jszip-LICENSE.md');
console.log('Vendored jszip into site/vendor');
