// ============================================================
//  Tab Cache Cleaner v1.8 — Registro del panel en DevTools
//  Crea la pestaña «Cache Cleaner» dentro del inspector.
//  APIs usadas (documentadas y estables):
//   - chrome.devtools.panels.create(titulo, icono, pagina)
// ============================================================

chrome.devtools.panels.create(
  'Cache Cleaner',
  // rutas desde la RAÍZ de la extensión, no desde devtools/ (v1.11.1)
  'icons/icon32.png',
  'devtools/panel.html'
);
