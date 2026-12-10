// spa-fallback.mjs — makes every path answer with the app on GitHub Pages.
//
// The site has one document and path-based routes: /research, /docs/<slug>,
// /learn/<lesson>. GitHub Pages serves a file for a file path and answers
// anything else with 404.html. Copying the built index.html there means a deep
// link or a reload boots the app at the address it asked for instead of
// showing GitHub's 404 page. Vite's dev server already does this itself.

// -------- Imports --------
import { copyFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

// -------- Paths --------
const dist = resolve(import.meta.dirname, '..', 'dist');
const index = join(dist, 'index.html');
const fallback = join(dist, '404.html');

if (!existsSync(index)) {
  console.error('dist/index.html is missing; run the build first.');
  process.exit(1);
}

copyFileSync(index, fallback);
console.log('wrote dist/404.html (the app answers every path)');
