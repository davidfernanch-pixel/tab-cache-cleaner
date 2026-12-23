// ============================================================
//  Tab Cache Cleaner v1.8 — Lógica del panel de DevTools
//  APIs reales de chrome.devtools (documentadas):
//   - inspectedWindow.tabId / inspectedWindow.eval()
//   - network.onNavigated   - panels.themeName
//  La limpieza en sí la hace el service worker de siempre
//  (mismo mensaje { type: 'clean' } que el popup), así que
//  historial, perfiles y estadísticas siguen funcionando igual.
// ============================================================

const $ = (sel) => document.querySelector(sel);

let origin = null;

/** Pinta el origen y habilita/deshabilita el botón */
function setOrigin(o) {
  origin = o;
  const el = $('#dv-origin');
  const btn = $('#btn-dv-clean');
  if (o) {
    el.textContent = o;
    el.classList.remove('bad');
    btn.disabled = false;
  } else {
    el.textContent = T('esta pesta\u00f1a no es una web (p\u00e1gina interna del navegador)');
    el.classList.add('bad');
    btn.disabled = true;
  }
}

/** Lee el origen real de la pestaña inspeccionada */
function refreshOrigin() {
  try {
    chrome.devtools.inspectedWindow.eval('location.origin', (res) => {
      const ok = typeof res === 'string' && /^https?:\/\//.test(res);
      setOrigin(ok ? res : null);
    });
  } catch {
    setOrigin(null);
  }
}

/** Limpia con las casillas del panel (mismo mensaje que el popup) */
async function doClean() {
  if (!origin) return;
  const btn = $('#btn-dv-clean');
  const out = $('#dv-result');
  btn.disabled = true;
  out.className = 'dv-result';
  out.style.display = 'none';

  const types = {
    cache: $('#dv-cache').checked,
    cacheStorage: $('#dv-cs').checked,
    cookies: $('#dv-cookies').checked,
    localData: false,
    serviceWorkers: false,
    hardReload: $('#dv-hard').checked
  };

  let res = null;
  try {
    res = await chrome.runtime.sendMessage({
      type: 'clean',
      origin,
      types,
      tabId: chrome.devtools.inspectedWindow.tabId,
      source: 'devtools'
    });
  } catch {
    res = null;
  }
  btn.disabled = !origin;

  if (res && res.ok) {
    out.textContent = T('\u2714 Limpiado ' + res.origin + ': ' + (res.cleared || []).join(', ') +
      (res.reloaded ? ' \u00b7 pesta\u00f1a recargada en duro' : ''));
    out.classList.add('ok');
  } else {
    out.textContent = T('\u2716 ' + ((res && res.error) || 'Error de comunicaci\u00f3n con la extensi\u00f3n'));
    out.classList.add('err');
  }
  out.style.display = 'block';
}

// ------------------------------------------------------------
// Init
// ------------------------------------------------------------

function init() {
  // Tema del inspector (documentado: 'default' | 'dark')
  try {
    if (chrome.devtools.panels && chrome.devtools.panels.themeName === 'dark') {
      document.body.classList.add('dark');
    }
  } catch { /* tema por defecto */ }

  refreshOrigin();

  // Navegación dentro de la pestaña inspeccionada → actualizar origen
  try {
    chrome.devtools.network.onNavigated.addListener((url) => {
      try {
        const u = new URL(url);
        setOrigin(/^https?:$/.test(u.protocol) ? u.origin : null);
      } catch {
        setOrigin(null);
      }
    });
  } catch { /* contexto sin red (no debería pasar en DevTools) */ }

  $('#btn-dv-clean').addEventListener('click', doClean);
}

document.addEventListener('DOMContentLoaded', init);
