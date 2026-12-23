// ============================================================
//  Tab Cache Cleaner v1.8 — Lógica del popup
//  (v1.7: Administrador de pestañas + modo oscuro automático)
//  (v1.8: casilla «limpiar caché antes de cada recarga»)
//  (v1.9.5: el Administrador embebido hereda «⏸ Pausar sitio»,
//   subtotales honestos y rollback de la marca — ver tabs-manager.js)
// ============================================================

const $ = (sel) => document.querySelector(sel);

const PREFS_KEY = 'tcc_prefs';
const SETTINGS_KEY = 'tcc_settings';
const AUTO_KEY = 'tcc_auto';
const HISTORY_KEY = 'tcc_history';
const PRESETS_KEY = 'tcc_presets';

const OPT_IDS = {
  cache: '#opt-cache',
  cacheStorage: '#opt-cacheStorage',
  cookies: '#opt-cookies',
  localData: '#opt-localData',
  serviceWorkers: '#opt-serviceWorkers',
  hardReload: '#opt-hardReload'
};
const DEFAULTS = {
  cache: true,
  cacheStorage: true,
  cookies: false,
  localData: false,
  serviceWorkers: false,
  hardReload: true
};

// Ajustes globales (menú de Configuración del Centro de control)
const DEFAULT_SETTINGS = {
  theme: 'multi', //         multi | chicle | lavanda | menta | cielo
  mode: 'auto', //           modo de color: auto (según sistema) | claro | oscuro
  confirmReloadAll: false, // pedir confirmación antes de refrescar todo
  badge: true, //             badge "OK" al limpiar
  historyEnabled: true, //    registrar limpiezas
  historyMax: 20, //          entradas máximas del historial
  defaultInterval: 10000, //  intervalo inicial del auto-refresh
  autoCleanBeforeReload: false // v1.8: purga de caché pre-recarga (HMR)
};

let currentTab = null;
let settings = { ...DEFAULT_SETTINGS };

// ------------------------------------------------------------
// Modo de color: auto (según el sistema) / claro / oscuro (v1.7)
// ------------------------------------------------------------

function applyMode() {
  const mode = settings.mode || 'auto';
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const dark = mode === 'oscuro' || (mode === 'auto' && mq.matches);
  document.body.classList.toggle('dark', dark);
}

function setupModeWatcher() {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = () => {
    if ((settings.mode || 'auto') === 'auto') applyMode();
  };
  if (mq.addEventListener) mq.addEventListener('change', onChange);
  else if (mq.addListener) mq.addListener(onChange); // compatibilidad antigua
}

// ------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------

function normalizeOrigin(raw) {
  if (!raw) return null;
  let s = String(raw).trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'http://' + s;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** ¿Es un patrón con comodín? (p. ej. "localhost:*" o "*.midominio.com") */
function isPattern(raw) {
  return typeof raw === 'string' && raw.trim().includes('*');
}

/** Origen exacto o patrón tal cual, listo para enviar al service worker */
function cleanTarget(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  return isPattern(s) ? s : normalizeOrigin(s);
}

function toast(msg, kind = 'ok') {
  const el = $('#toast');
  el.textContent = T(msg);
  el.className = 'toast ' + kind;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 2800);
}

function showNote(text) {
  const el = $('#site-note');
  el.textContent = T(text);
  el.classList.remove('hidden');
}

async function loadSettings() {
  const stored = await chrome.storage.sync.get(SETTINGS_KEY);
  settings = { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };
  // Tema de color elegido en Ajustes
  if (settings.theme && settings.theme !== 'multi') {
    document.body.dataset.theme = settings.theme;
  }
  // Modo de color (claro/oscuro/auto) — v1.7
  applyMode();
  setupModeWatcher();
  // Intervalo sugerido del auto-refresh (si no hay uno activo ya)
  const intervalSel = $('#auto-interval');
  if (intervalSel.querySelector('option[value="' + settings.defaultInterval + '"]')) {
    intervalSel.value = String(settings.defaultInterval);
  }
  // v1.8: casilla «limpiar al guardar»
  const ac = $('#auto-clean-chk');
  if (ac) ac.checked = !!settings.autoCleanBeforeReload;
}

/** Guarda los ajustes globales (compartidos con el Centro de control) */
async function saveSettings() {
  await chrome.storage.sync.set({ [SETTINGS_KEY]: settings });
}

// ------------------------------------------------------------
// Preferencias (checkboxes) en chrome.storage.sync
// ------------------------------------------------------------

async function loadPrefs() {
  const stored = await chrome.storage.sync.get(PREFS_KEY);
  const prefs = { ...DEFAULTS, ...(stored[PREFS_KEY] || {}) };
  for (const key of Object.keys(OPT_IDS)) {
    $(OPT_IDS[key]).checked = prefs[key];
  }
}

async function savePrefs() {
  // read-modify-write: no pisar las prefs de atajos (tcc_prefs) — fix v1.5.0
  const stored = await chrome.storage.sync.get(PREFS_KEY);
  const prefs = { ...(stored[PREFS_KEY] || {}) };
  for (const key of Object.keys(OPT_IDS)) {
    prefs[key] = $(OPT_IDS[key]).checked;
  }
  await chrome.storage.sync.set({ [PREFS_KEY]: prefs });
}

// ------------------------------------------------------------
// Perfiles por origen: si existe uno para el origen escrito,
// sus casillas se aplican solas (y se avisa con un chip).
// ------------------------------------------------------------

async function applyPresetIfAny() {
  const origin = normalizeOrigin($('#origin').value);
  const chip = $('#preset-chip');
  if (!origin) {
    chip.classList.add('hidden');
    return;
  }
  const stored = await chrome.storage.sync.get(PRESETS_KEY);
  const presets = stored[PRESETS_KEY] || {};
  const preset = presets[origin];
  if (preset && preset.types) {
    for (const key of Object.keys(OPT_IDS)) {
      if (typeof preset.types[key] === 'boolean') {
        $(OPT_IDS[key]).checked = preset.types[key];
      }
    }
    chip.classList.remove('hidden');
  } else {
    chip.classList.add('hidden');
  }
}

// ------------------------------------------------------------
// Acciones
// ------------------------------------------------------------

async function doClean() {
  const origin = cleanTarget($('#origin').value);
  if (!origin) {
    toast('Origen no válido. Ej: http://localhost:3000 o localhost:*', 'err');
    return;
  }

  const types = {};
  for (const key of Object.keys(OPT_IDS)) types[key] = $(OPT_IDS[key]).checked;

  const btn = $('#btn-clean');
  btn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'clean',
      origin,
      types,
      tabId: currentTab ? currentTab.id : null
    });
    if (res && res.ok) {
      const where = res.origins
        ? origin + ' (' + res.origins.length + (res.origins.length === 1 ? ' origen' : ' or\u00edgenes') + ')'
        : origin;
      toast('Limpiado ' + where + ' → ' + res.cleared.join(', ') +
        (res.reloaded ? ' · pestaña recargada' : ''), 'ok');
    } else {
      toast((res && res.error) || 'Error al limpiar', 'err');
    }
  } catch (e) {
    toast('Error de comunicación con el service worker', 'err');
  } finally {
    btn.disabled = false;
  }
}

/** Aviso en vivo mientras se escribe un comodín en el campo de origen */
function updatePatternHint() {
  const note = $('#site-note');
  const isOwn = note.textContent === T('Comodín activo: se limpiarán los orígenes de las pestañas abiertas ahora mismo que coincidan (p. ej. todos los puertos de localhost).');
  if (isPattern($('#origin').value)) {
    note.textContent = T('Comodín activo: se limpiarán los orígenes de las pestañas abiertas ahora mismo que coincidan (p. ej. todos los puertos de localhost).');
    note.classList.remove('hidden');
  } else if (isOwn) {
    note.classList.add('hidden');
    note.textContent = '';
  }
}

async function doHardReload() {
  if (!currentTab) return;
  try {
    await chrome.tabs.reload(currentTab.id, { bypassCache: true });
    toast('Hard reload: recargada ignorando la caché HTTP', 'ok');
  } catch {
    toast('No se pudo recargar esta pestaña', 'err');
  }
}

async function doReloadAll(scope) {
  // Confirmación opcional (Ajustes → Comportamiento)
  if (settings.confirmReloadAll && scope === 'all') {
    const okToGo = window.confirm(T('¿Refrescar TODAS las pestañas de todas las ventanas?'));
    if (!okToGo) return;
  }
  try {
    const res = await chrome.runtime.sendMessage({ type: 'reload-all', scope });
    if (res && res.ok) {
      const msg = res.count + ' pestaña' + (res.count === 1 ? '' : 's') + ' refrescada' +
        (res.count === 1 ? '' : 's');
      const extra = res.skipped ? ' (' + res.skipped + ' omitidas)' : '';
      $('#reload-info').textContent = T('ok: ' + msg);
      toast(msg + extra, 'ok');
    }
  } catch {
    toast('Error al refrescar las pestañas', 'err');
  }
}

// ------------------------------------------------------------
// Auto-refresh
// ------------------------------------------------------------

async function startAuto() {
  if (!currentTab) return;
  $('#auto-opts').classList.remove('hidden');

  // Intervalo: predefinido del select o libre (1–600 s)
  let ms;
  if ($('#auto-interval').value === 'custom') {
    const sec = parseInt($('#auto-custom').value, 10);
    if (!sec || sec < 1 || sec > 600) {
      $('#auto-custom').classList.remove('hidden');
      $('#auto-custom').focus();
      toast('Escribe un intervalo libre de 1 a 600 segundos', 'err');
      return;
    }
    ms = sec * 1000;
  } else {
    ms = parseInt($('#auto-interval').value, 10);
  }

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'auto-start',
      tabId: currentTab.id,
      intervalMs: ms
    });
    if (res && res.ok) {
      toast('Auto-refresh activo: recarga cada ' + ms / 1000 + ' s', 'ok');
    } else {
      $('#auto-toggle').checked = false;
      $('#auto-opts').classList.add('hidden');
      toast((res && res.error) || 'No se pudo activar el auto-refresh', 'err');
    }
  } catch {
    $('#auto-toggle').checked = false;
    $('#auto-opts').classList.add('hidden');
  }
}

async function stopAuto() {
  if (!currentTab) return;
  $('#auto-opts').classList.add('hidden');
  try {
    await chrome.runtime.sendMessage({ type: 'auto-stop', tabId: currentTab.id });
    toast('Auto-refresh desactivado', 'ok');
  } catch {
    /* noop */
  }
}

// ------------------------------------------------------------
// Vista: Administrador de pestañas (v1.7)
// El componente TCCManager solo consulta mientras está montado;
// al volver a la vista principal se destruye y para el intervalo.
// ------------------------------------------------------------

function showManagerView() {
  $('#view-main').classList.add('hidden');
  $('#view-manager').classList.remove('hidden');
  if (globalThis.TCCManager) {
    TCCManager.ensure($('#tabman-mount'), { toast });
  }
}

function showMainView() {
  if (globalThis.TCCManager) TCCManager.destroy();
  $('#view-manager').classList.add('hidden');
  $('#view-main').classList.remove('hidden');
}

// ------------------------------------------------------------
// Init
// ------------------------------------------------------------

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab || null;

  // Favicon + origen pre-rellenado de la pestaña activa
  if (tab) {
    if (tab.favIconUrl) {
      const fav = $('#favicon');
      fav.src = tab.favIconUrl;
      fav.classList.remove('hidden');
      fav.addEventListener('error', () => fav.classList.add('hidden'));
    }
    let origin = '';
    try {
      const u = new URL(tab.url);
      if (u.protocol === 'http:' || u.protocol === 'https:') origin = u.origin;
    } catch {
      /* url no parseable */
    }
    if (origin) {
      $('#origin').value = origin;
    } else {
      showNote('Esta pestaña no es un sitio web (página interna del navegador). ' +
        'Puedes escribir otro origen manualmente.');
    }
  }

  await loadSettings();
  await loadPrefs();
  await applyPresetIfAny();

  // Estado del auto-refresh para esta pestaña
  if (tab) {
    const stored = await chrome.storage.session.get(AUTO_KEY);
    const cfg = stored[AUTO_KEY] || {};
    if (cfg[tab.id] != null) {
      $('#auto-toggle').checked = true;
      $('#auto-opts').classList.remove('hidden');
      const ms = String(cfg[tab.id]);
      if ($('#auto-interval').querySelector('option[value="' + ms + '"]')) {
        $('#auto-interval').value = ms;
      } else {
        // intervalo libre guardado: mostrarlo en el campo numérico
        $('#auto-interval').value = 'custom';
        $('#auto-custom').classList.remove('hidden');
        $('#auto-custom').value = String(Math.round(cfg[tab.id] / 1000));
      }
    }
  }

  // Listeners
  $('#btn-clean').addEventListener('click', doClean);
  $('#btn-hard').addEventListener('click', doHardReload);
  $('#btn-reload-all').addEventListener('click', () => doReloadAll('all'));
  $('#btn-reload-win').addEventListener('click', () => doReloadAll('window'));
  $('#auto-toggle').addEventListener('change', (e) =>
    e.target.checked ? startAuto() : stopAuto()
  );
  $('#auto-interval').addEventListener('change', () => {
    const custom = $('#auto-interval').value === 'custom';
    $('#auto-custom').classList.toggle('hidden', !custom);
    if (custom) {
      $('#auto-custom').focus();
      return;
    }
    if ($('#auto-toggle').checked) startAuto();
  });
  $('#auto-custom').addEventListener('change', () => {
    const v = parseInt($('#auto-custom').value, 10);
    if (isNaN(v)) return;
    if (v < 1 || v > 600) {
      $('#auto-custom').value = String(Math.min(600, Math.max(1, v)));
      toast('Intervalo limitado a 1–600 segundos', 'err');
    }
    if ($('#auto-toggle').checked) startAuto();
  });
  // v1.8: limpiar al guardar (purga de caché antes de cada auto-recarga)
  $('#auto-clean-chk').addEventListener('change', async (e) => {
    settings.autoCleanBeforeReload = e.target.checked;
    await saveSettings();
    toast(e.target.checked
      ? 'Se purgará la caché del sitio antes de cada recarga automática'
      : 'Las recargas automáticas ya no purgan la caché', 'ok');
  });
  for (const key of Object.keys(OPT_IDS)) {
    $(OPT_IDS[key]).addEventListener('change', savePrefs);
  }
  // Enter en el input también limpia
  $('#origin').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doClean();
  });
  // Aviso de comodín mientras se escribe
  $('#origin').addEventListener('input', updatePatternHint);
  // Al cambiar el origen, se aplica el perfil guardado si existe
  $('#origin').addEventListener('change', applyPresetIfAny);

  // Administrador de pestañas (vista dentro del popup)
  $('#btn-view-tabs').addEventListener('click', showManagerView);
  $('#btn-back-main').addEventListener('click', showMainView);
  $('#tm-open-full').addEventListener('click', () => {
    chrome.tabs.create({
      url: chrome.runtime.getURL('options/options.html#pestanas')
    });
    window.close();
  });

  // Abrir el Centro de control (pestaña completa)
  const openCenter = () => chrome.runtime.openOptionsPage();
  $('#btn-open-options').addEventListener('click', openCenter);
  $('#foot-options').addEventListener('click', openCenter);
  // Abrir directamente la pestaña Atajos del Centro de control
  $('#foot-shortcuts').addEventListener('click', () => {
    chrome.tabs.create({
      url: chrome.runtime.getURL('options/options.html#atajos')
    });
  });
  // Abrir el menú de Configuración (pestaña Ajustes del Centro de control)
  $('#btn-open-settings').addEventListener('click', () => {
    chrome.tabs.create({
      url: chrome.runtime.getURL('options/options.html#configuracion')
    });
  });
}

document.addEventListener('DOMContentLoaded', init);
