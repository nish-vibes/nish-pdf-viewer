// Copies pdf.js and pdf-lib into src/vendor so the app runs fully offline.
// Usage: node scripts/vendor.mjs            (uses ./node_modules)
//        VENDOR_FROM=/path/to/node_modules node scripts/vendor.mjs
import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const from = process.env.VENDOR_FROM || join(root, 'node_modules');
const out = join(root, 'src', 'vendor');

const pdfjs = join(from, 'pdfjs-dist');
const pdflib = join(from, 'pdf-lib');
for (const p of [pdfjs, pdflib]) {
  if (!existsSync(p)) {
    console.error(`Missing ${p}. Run "npm install" first.`);
    process.exit(1);
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'pdfjs'), { recursive: true });

const copy = (src, dst) => cpSync(src, dst, { recursive: true });
copy(join(pdfjs, 'build', 'pdf.min.mjs'), join(out, 'pdfjs', 'pdf.min.mjs'));
copy(join(pdfjs, 'build', 'pdf.worker.min.mjs'), join(out, 'pdfjs', 'pdf.worker.min.mjs'));
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  if (existsSync(join(pdfjs, dir))) copy(join(pdfjs, dir), join(out, 'pdfjs', dir));
}
copy(join(pdfjs, 'LICENSE'), join(out, 'pdfjs', 'LICENSE'));
copy(join(pdflib, 'dist', 'pdf-lib.min.js'), join(out, 'pdf-lib.min.js'));
copy(join(pdflib, 'LICENSE.md'), join(out, 'PDF-LIB-LICENSE.md'));
console.log('Vendored pdf.js and pdf-lib into src/vendor');
