// ============================================================
//  Tab Cache Cleaner v1.8 — Centro de control (options page)
//  (v1.7: pestaña «Pestañas» — administrador + pausa + lista blanca;
//   modo de color claro/oscuro/auto)
//  (v1.8: estadísticas por sitio + «limpiar al guardar»)
//  (v1.9.1: los selectores de pausa muestran el valor guardado real
//   aunque no esté entre las opciones fijas —antes «mentían»—)
// ============================================================

const $ = (sel) => document.querySelector(sel);

const PREFS_KEY = 'tcc_prefs';
const SETTINGS_KEY = 'tcc_settings';
const AUTO_KEY = 'tcc_auto';
const HISTORY_KEY = 'tcc_history';
const PRESETS_KEY = 'tcc_presets';
const STATS_KEY = 'tcc_stats';
const SITE_STATS_KEY = 'tcc_site_stats'; // v1.8: recuento por origen

// Ajustes globales (pestaña Configuración)
const DEFAULT_SETTINGS = {
  theme: 'multi',
  mode: 'auto', //     claro | oscuro | auto (según el sistema)
  confirmReloadAll: false,
  badge: true,
  historyEnabled: true,
  historyMax: 20,
  defaultInterval: 10000,
  autoCleanBeforeReload: false // v1.8: purga de caché pre-recarga (HMR)
};
let settings = { ...DEFAULT_SETTINGS };

const THEMES = ['multi', 'chicle', 'lavanda', 'menta', 'cielo'];
const TAB_NAMES = ['panel', 'configuracion', 'atajos', 'pestanas'];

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

// Mapa tabId -> Tab con las pestañas web abiertas
const tabMap = new Map();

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

/**
 * Acepta un origen exacto o un patrón con comodín tal cual.
 * Devuelve el string que se envía al service worker (o null si vacío).
 */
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
  toast._t = setTimeout(() => el.classList.add('hidden'), 3000);
}

function getTargetTab() {
  const id = parseInt($('#target-tab').value, 10);
  return tabMap.get(id) || null;
}

// ------------------------------------------------------------
// Pestañas (Panel / Configuración / Atajos / Pestañas)
// ------------------------------------------------------------

function switchTab(name) {
  if (!TAB_NAMES.includes(name)) name = 'panel';
  for (const t of TAB_NAMES) {
    const pane = $('#tab-' + t);
    if (pane) pane.classList.toggle('hidden', t !== name);
  }
  document.querySelectorAll('.tab').forEach((btn) => {
    const on = btn.dataset.tab === name;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  history.replaceState(null, '', '#' + name);
  // El administrador de pestañas SOLO consulta mientras su pestaña
  // es visible: montar al entrar, destruir (para el intervalo) al salir.
  if (globalThis.TCCManager) {
    if (name === 'pestanas') {
      TCCManager.ensure($('#tabman-mount'), { toast });
    } else {
      TCCManager.destroy();
    }
  }
}

function setupTabs() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  // Si cambia el hash con la página ya abierta (p. ej. el popup reabre
  // options.html#configuracion), cambiamos de pestaña sin recargar.
  window.addEventListener('hashchange', () => {
    switchTab((location.hash || '').replace('#', ''));
  });
  const hash = (location.hash || '').replace('#', '');
  switchTab(hash);
}

// ------------------------------------------------------------
// Ajustes globales
// ------------------------------------------------------------

async function loadSettings() {
  const stored = await chrome.storage.sync.get(SETTINGS_KEY);
  settings = { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };
  applyTheme();

  // Reflejar valores en los controles (si existen en esta página)
  const si = $('#set-default-interval');
  if (si) si.value = String(settings.defaultInterval);
  const sc = $('#set-confirm-all');
  if (sc) sc.checked = !!settings.confirmReloadAll;
  const sb = $('#set-badge');
  if (sb) sb.checked = !!settings.badge;
  const sh = $('#set-history-enabled');
  if (sh) sh.checked = !!settings.historyEnabled;
  const sm = $('#set-history-max');
  if (sm) sm.value = String(settings.historyMax);
  const md = $('#set-mode');
  if (md) md.value = settings.mode || 'auto';
  // v1.8: casilla «limpiar al guardar»
  const ac = $('#auto-clean-chk');
  if (ac) ac.checked = !!settings.autoCleanBeforeReload;
  // Modo de color (v1.7)
  applyMode();
  setupModeWatcher();
}

async function saveSettings() {
  await chrome.storage.sync.set({ [SETTINGS_KEY]: settings });
}

function applyTheme() {
  if (settings.theme && settings.theme !== 'multi') {
    document.body.dataset.theme = settings.theme;
  } else {
    delete document.body.dataset.theme;
  }
}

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

function renderSwatchActive() {
  document.querySelectorAll('#theme-swatches .swatch').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.theme === settings.theme);
  });
}

// ------------------------------------------------------------
// Copia de seguridad
// ------------------------------------------------------------

async function doExport() {
  const stored = await chrome.storage.sync.get([PREFS_KEY, PRESETS_KEY, SETTINGS_KEY]);
  const payload = {
    app: 'tab-cache-cleaner',
    version: chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
    prefs: stored[PREFS_KEY] || {},
    presets: stored[PRESETS_KEY] || {},
    settings: settings
  };
  const d = new Date();
  const stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') +
    String(d.getDate()).padStart(2, '0');
  downloadFile(JSON.stringify(payload, null, 2), 'application/json',
    'tab-cache-cleaner-ajustes-' + stamp + '.json');
  toast('Ajustes y perfiles exportados', 'ok');
}

/** Descarga un texto como fichero (usado por exportar ajustes e historial) */
function downloadFile(content, mime, name) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Exporta el historial completo (no solo lo visible) a CSV o JSON */
async function exportHistory(fmt) {
  const stored = await chrome.storage.local.get([HISTORY_KEY, STATS_KEY]);
  const hist = Array.isArray(stored[HISTORY_KEY]) ? stored[HISTORY_KEY] : [];
  const stats = stored[STATS_KEY] || { total: 0 };
  if (!hist.length) {
    toast('El historial está vacío: nada que exportar', 'err');
    return;
  }
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  if (fmt === 'json') {
    const payload = {
      app: 'tab-cache-cleaner',
      type: 'historial',
      version: chrome.runtime.getManifest().version,
      exportedAt: new Date().toISOString(),
      total: stats.total || hist.length,
      history: hist
    };
    downloadFile(JSON.stringify(payload, null, 2), 'application/json',
      'tcc-historial-' + stamp + '.json');
  } else {
    const rows = [TCC_I18N.lang === 'es'
      ? ['fecha', 'origen', 'datos_limpiados', 'veces']
      : ['date', 'origin', 'data_cleared', 'times']];
    for (const h of hist) {
      rows.push([
        new Date(h.t).toISOString(),
        h.o || '',
        (h.k || []).map(T).join(' | '),
        h.n != null ? String(h.n) : ''
      ]);
    }
    const csv = rows
      .map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(';'))
      .join('\r\n');
    // BOM para que Excel respete los acentos al abrirlo
    downloadFile('\uFEFF' + csv, 'text/csv;charset=utf-8', 'tcc-historial-' + stamp + '.csv');
  }
  toast('Historial exportado (' + hist.length + ' entrada' + (hist.length === 1 ? '' : 's') + ')', 'ok');
}

function doImportClick() {
  $('#import-file').click();
}

async function doImportFile(ev) {
  const file = ev.target.files && ev.target.files[0];
  ev.target.value = ''; // permite reimportar el mismo archivo
  if (!file) return;
  let data = null;
  try {
    data = JSON.parse(await file.text());
  } catch {
    toast('El archivo no es un JSON válido', 'err');
    return;
  }
  if (!data || typeof data !== 'object' ||
      (!data.prefs && !data.presets && !data.settings)) {
    toast('No parece un archivo de ajustes de Tab Cache Cleaner', 'err');
    return;
  }
  // v1.9.6: cada bloque se VALIDA antes de guardarse (antes prefs y
  // presets se escribían tal cual) y los fallos de cuota de
  // chrome.storage.sync se avisan en lugar de perderse en silencio.
  let droppedPresets = 0;
  try {
    if (data.prefs && typeof data.prefs === 'object') {
      const stored = await chrome.storage.sync.get(PREFS_KEY);
      const clean = sanitizeImportedPrefs(data.prefs);
      await chrome.storage.sync.set({ [PREFS_KEY]: { ...(stored[PREFS_KEY] || {}), ...clean } });
    }
    if (data.presets && typeof data.presets === 'object') {
      const r = sanitizeImportedPresets(data.presets);
      droppedPresets = r.dropped;
      await chrome.storage.sync.set({ [PRESETS_KEY]: r.presets });
    }
    if (data.settings && typeof data.settings === 'object') {
      const clean = {};
      for (const k of Object.keys(DEFAULT_SETTINGS)) {
        if (typeof data.settings[k] === typeof DEFAULT_SETTINGS[k]) clean[k] = data.settings[k];
      }
      settings = { ...DEFAULT_SETTINGS, ...clean };
      await saveSettings();
    }
  } catch (e) {
    toast('No se pudieron guardar los ajustes importados: ' + syncErrorText(e), 'err');
    return;
  }
  applyTheme();
  await loadSettings();
  await loadPrefs();
  await renderPresets();
  renderSwatchActive();
  toast(droppedPresets
    ? 'Ajustes importados · ' + droppedPresets + ' perfil(es) descartado(s) por no ser válidos o no caber'
    : 'Ajustes importados correctamente', droppedPresets ? 'err' : 'ok');
}

// ---------------- Validación de la importación (v1.9.6) ----------------

const CLEAN_TYPE_KEYS = ['cache', 'cacheStorage', 'cookies', 'localData', 'serviceWorkers'];
const PREF_BOOL_KEYS = CLEAN_TYPE_KEYS.concat(['hardReload', 'shortcutSmart', 'shortcutHardReload']);
const SYNC_ITEM_MAX = 8000; // chrome.storage.sync.QUOTA_BYTES_PER_ITEM es 8192 (clave incluida)

function syncBytes(key, value) {
  return new TextEncoder().encode(key + JSON.stringify(value)).length;
}

/** Mensaje en castellano para los errores de chrome.storage.sync */
function syncErrorText(e) {
  const m = String((e && e.message) || e || '');
  if (/QUOTA_BYTES_PER_ITEM/i.test(m)) return 'un bloque supera los 8 KB que admite la sincronización de Chrome';
  if (/QUOTA_BYTES/i.test(m)) return 'se ha llenado el espacio de sincronización de Chrome (~100 KB)';
  if (/MAX_WRITE_OPERATIONS/i.test(m)) return 'demasiadas escrituras seguidas; espera un minuto y repite';
  return m || 'error desconocido';
}

/** Solo booleanos de las casillas conocidas */
function cleanTypes(src) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const k of CLEAN_TYPE_KEYS) if (typeof src[k] === 'boolean') out[k] = src[k];
  return out;
}

/** Prefs importadas: solo claves conocidas y con el tipo correcto */
function sanitizeImportedPrefs(src) {
  const out = {};
  for (const k of PREF_BOOL_KEYS) if (typeof src[k] === 'boolean') out[k] = src[k];
  if (src.shortcutTypes && typeof src.shortcutTypes === 'object') out.shortcutTypes = cleanTypes(src.shortcutTypes);
  if (src.shortcutReloadScope === 'all' || src.shortcutReloadScope === 'window') {
    out.shortcutReloadScope = src.shortcutReloadScope;
  }
  if (src.tabManager && typeof src.tabManager === 'object') {
    const tm = TCC_PAUSE.mergeTabManager(src.tabManager);
    // lista blanca: dominios con pinta de dominio, sin duplicados, máx. 200
    tm.whitelist = Array.from(new Set(tm.whitelist
      .filter((d) => d === 'localhost' ||
        (d.length <= 253 && /^[a-z0-9.-]+$/.test(d) && d.includes('.')))))
      .slice(0, 200);
    out.tabManager = tm;
  }
  return out;
}

/**
 * Perfiles importados: orígenes normalizados, tipos booleanos y, si no
 * caben en un ítem de sync (8 KB), se quedan los más recientes.
 * Devuelve { presets, dropped }.
 */
function sanitizeImportedPresets(src) {
  const list = [];
  let dropped = 0;
  for (const [rawOrigin, val] of Object.entries(src)) {
    const origin = isPattern(rawOrigin) ? null : normalizeOrigin(rawOrigin);
    const types = val && typeof val === 'object' ? cleanTypes(val.types) : {};
    if (!origin || !Object.keys(types).length) { dropped++; continue; }
    const t = Number(val.t);
    list.push([origin, { types, t: Number.isFinite(t) && t > 0 ? t : Date.now() }]);
  }
  list.sort((a, b) => b[1].t - a[1].t); // más recientes primero
  const presets = {};
  for (const [origin, p] of list) {
    presets[origin] = p;
    if (syncBytes(PRESETS_KEY, presets) > SYNC_ITEM_MAX) {
      delete presets[origin];
      dropped++;
    }
  }
  return { presets, dropped };
}

async function doFactoryReset() {
  const sure = window.confirm(
    T('Esto borra ajustes, perfiles, preferencias e historial, y deja la extensión como recién instalada. ¿Seguro?')
  );
  if (!sure) return;
  const res = await chrome.runtime.sendMessage({ type: 'factory-reset' });
  if (res && res.ok) {
    toast('Todo restablecido. Recargando…', 'ok');
    setTimeout(() => location.reload(), 900);
  } else {
    toast((res && res.error) || 'No se pudo restablecer', 'err');
  }
}

// ------------------------------------------------------------
// Pestaña objetivo
// ------------------------------------------------------------

async function loadTargetTabs() {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  // La más usada recientemente primero
  tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));

  tabMap.clear();
  const sel = $('#target-tab');
  sel.textContent = '';

  if (!tabs.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = T('No hay pestañas web abiertas (abre alguna web y vuelve)');
    sel.appendChild(opt);
    sel.disabled = true;
    return;
  }

  sel.disabled = false;
  for (const tab of tabs) {
    tabMap.set(tab.id, tab);
    let origin = tab.url;
    try {
      origin = new URL(tab.url).origin;
    } catch {
      /* noop */
    }
    const opt = document.createElement('option');
    opt.value = String(tab.id);
    opt.textContent = origin + '  —  ' + (tab.title || T('sin título')).slice(0, 60);
    sel.appendChild(opt);
  }

  await onTargetChange();
}

async function onTargetChange() {
  const tab = getTargetTab();

  // Origen pre-rellenado + perfil si existe
  if (tab) {
    try {
      const u = new URL(tab.url);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        $('#origin').value = u.origin;
      }
    } catch {
      /* noop */
    }
  }
  await applyPresetIfAny();

  // Estado del auto-refresh para esa pestaña
  const stored = await chrome.storage.session.get(AUTO_KEY);
  const cfg = stored[AUTO_KEY] || {};
  if (tab && cfg[tab.id] != null) {
    $('#auto-toggle').checked = true;
    $('#auto-opts').classList.remove('hidden');
    const ms = String(cfg[tab.id]);
    if ($('#auto-interval').querySelector('option[value="' + ms + '"]')) {
      $('#auto-interval').value = ms;
      $('#auto-custom').classList.add('hidden');
    } else {
      // intervalo libre guardado: mostrarlo en el campo numérico
      $('#auto-interval').value = 'custom';
      $('#auto-custom').classList.remove('hidden');
      $('#auto-custom').value = String(Math.round(cfg[tab.id] / 1000));
    }
  } else {
    $('#auto-toggle').checked = false;
    $('#auto-opts').classList.add('hidden');
  }
  $('#auto-target-label').textContent = T(tab
    ? 'Se recargará: ' + safeOrigin(tab.url)
    : 'Elige una pestaña objetivo arriba');
}

function safeOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return url || '';
  }
}

// ------------------------------------------------------------
// Perfiles por origen
// ------------------------------------------------------------

async function loadPrefs() {
  const stored = await chrome.storage.sync.get(PREFS_KEY);
  const prefs = { ...DEFAULTS, ...(stored[PREFS_KEY] || {}) };
  for (const key of Object.keys(OPT_IDS)) {
    $(OPT_IDS[key]).checked = prefs[key];
  }
}

async function savePrefs() {
  // read-modify-write: NO pisar las preferencias de atajos que viven
  // en la misma clave (tcc_prefs) — bug corregido en v1.5.0
  const stored = await chrome.storage.sync.get(PREFS_KEY);
  const prefs = { ...(stored[PREFS_KEY] || {}) };
  for (const key of Object.keys(OPT_IDS)) {
    prefs[key] = $(OPT_IDS[key]).checked;
  }
  await chrome.storage.sync.set({ [PREFS_KEY]: prefs });
}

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

async function currentTypes() {
  const types = {};
  for (const key of Object.keys(OPT_IDS)) {
    types[key] = $(OPT_IDS[key]).checked;
  }
  return types;
}

async function renderPresets() {
  const stored = await chrome.storage.sync.get(PRESETS_KEY);
  const presets = stored[PRESETS_KEY] || {};
  const ul = $('#preset-list');
  ul.textContent = '';

  const origins = Object.keys(presets);
  $('#stat-presets').textContent = String(origins.length);

  if (!origins.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = T('Sin perfiles. Configura las casillas y pulsa «Guardar como perfil».');
    ul.appendChild(li);
    return;
  }

  for (const origin of origins) {
    const p = presets[origin];
    const li = document.createElement('li');
    li.className = 'row-item';

    const main = document.createElement('div');
    main.className = 'ri-main';
    const o = document.createElement('span');
    o.className = 'ri-origin';
    o.textContent = origin;
    const sub = document.createElement('span');
    sub.className = 'ri-sub';
    // fix v1.4: antes mostraba "casillas: " vacío por un "||" mal aplicado
    const names = Object.keys(p.types || {})
      .filter((k) => p.types[k])
      .map((k) => LABELS[k] || k);
    sub.textContent = T(names.length ? 'casillas: ' + names.join(', ') : 'sin casillas marcadas');
    main.append(o, sub);

    const applyBtn = document.createElement('button');
    applyBtn.className = 'ri-action go';
    applyBtn.textContent = T('aplicar');
    applyBtn.addEventListener('click', async () => {
      for (const key of Object.keys(OPT_IDS)) {
        if (typeof p.types[key] === 'boolean') $(OPT_IDS[key]).checked = p.types[key];
      }
      $('#origin').value = origin;
      await savePrefs();
      await applyPresetIfAny();
      toast('Perfil aplicado: ' + origin, 'ok');
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'ri-action';
    delBtn.textContent = T('borrar');
    delBtn.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'delete-preset', origin });
      await renderPresets();
      await applyPresetIfAny();
      toast('Perfil eliminado: ' + origin, 'ok');
    });

    li.append(main, applyBtn, delBtn);
    ul.appendChild(li);
  }
}

const LABELS = {
  cache: 'caché HTTP',
  cacheStorage: 'Cache Storage',
  cookies: 'cookies',
  localData: 'localStorage+IDB',
  serviceWorkers: 'SW',
  hardReload: 'recarga dura'
};

// ------------------------------------------------------------
// Atajos (pestaña Atajos): modo inteligente + comportamiento
// Viven en tcc_prefs junto a las casillas del panel.
// ------------------------------------------------------------

const SC_TYPE_IDS = {
  cache: '#sc-opt-cache',
  cacheStorage: '#sc-opt-cacheStorage',
  cookies: '#sc-opt-cookies',
  localData: '#sc-opt-localData',
  serviceWorkers: '#sc-opt-serviceWorkers'
};
const SC_DEFAULTS = {
  shortcutSmart: true,
  shortcutTypes: {
    cache: true,
    cacheStorage: true,
    cookies: false,
    localData: false,
    serviceWorkers: false
  },
  shortcutHardReload: true,
  shortcutReloadScope: 'all'
};
let scPrefs = JSON.parse(JSON.stringify(SC_DEFAULTS));

const SC_SMART_HINT_ON =
  'Modo inteligente activo: las casillas del modo manual quedan bloqueadas. Alt+C borra ' +
  'siempre lo seguro (caché HTTP + Cache Storage + Service Workers) sin tocar cookies ni tu sesión.';
const SC_SMART_HINT_OFF =
  'Modo manual: Alt+C borra exactamente las casillas marcadas aquí abajo. Pulsa el botón ' +
  'de info de cada una para ver qué incluye.';

function syncSmartLock() {
  const smart = $('#sc-smart').checked;
  // Bloqueo REAL: disabled en los inputs (nadie puede clicarlos ni
  // tabular hasta ellos) + clase .locked para el visual. Los botones
  // ⓘ quedan fuera del bloqueo a propósito: la ayuda sigue accesible.
  document.querySelectorAll('#tab-atajos .sc-type-line').forEach((line) => {
    line.classList.toggle('locked', smart);
    const input = line.querySelector('input[type="checkbox"]');
    if (input) input.disabled = smart;
  });
  const hint = $('#sc-smart-hint');
  if (hint) {
    hint.textContent = T(smart ? SC_SMART_HINT_ON : SC_SMART_HINT_OFF);
    hint.classList.toggle('amber', smart);
  }
}

function renderShortcutSummary() {
  const sumClean = $('#sc-sum-clean');
  if (sumClean) {
    if ($('#sc-smart').checked) {
      sumClean.textContent = T('modo inteligente');
      sumClean.className = 'sc-state';
    } else {
      const names = Object.keys(SC_TYPE_IDS)
        .filter((k) => $(SC_TYPE_IDS[k]).checked)
        .map((k) => LABELS[k] || k);
      sumClean.textContent = names.length ? names.map(T).join(' + ') : T('nada (marca algo)');
      sumClean.className = 'sc-state' + (names.length ? '' : ' warn');
    }
  }
  const sumReload = $('#sc-sum-reload');
  if (sumReload) {
    sumReload.textContent = T($('#sc-reload-scope').value === 'window' ? 'solo esta ventana' : 'todas las ventanas');
    sumReload.className = 'sc-state sky';
  }
}

async function loadShortcutPrefs() {
  const stored = await chrome.storage.sync.get(PREFS_KEY);
  const raw = stored[PREFS_KEY] || {};
  scPrefs = {
    shortcutSmart: typeof raw.shortcutSmart === 'boolean'
      ? raw.shortcutSmart
      : SC_DEFAULTS.shortcutSmart,
    shortcutTypes: { ...SC_DEFAULTS.shortcutTypes, ...(raw.shortcutTypes || {}) },
    shortcutHardReload: typeof raw.shortcutHardReload === 'boolean'
      ? raw.shortcutHardReload
      : SC_DEFAULTS.shortcutHardReload,
    shortcutReloadScope: raw.shortcutReloadScope === 'window' ? 'window' : 'all'
  };
  $('#sc-smart').checked = scPrefs.shortcutSmart;
  for (const key of Object.keys(SC_TYPE_IDS)) {
    $(SC_TYPE_IDS[key]).checked = scPrefs.shortcutTypes[key];
  }
  $('#sc-hard-reload').checked = scPrefs.shortcutHardReload;
  $('#sc-reload-scope').value = scPrefs.shortcutReloadScope;
  syncSmartLock();
}

async function saveShortcutPrefs() {
  // Guarda leyendo el estado actual de los controles. Con el modo
  // inteligente activo, las casillas están disabled y conservan su
  // último valor: no se puede guardar un estado raro por accidente.
  scPrefs.shortcutSmart = $('#sc-smart').checked;
  scPrefs.shortcutTypes = {};
  for (const key of Object.keys(SC_TYPE_IDS)) {
    scPrefs.shortcutTypes[key] = $(SC_TYPE_IDS[key]).checked;
  }
  scPrefs.shortcutHardReload = $('#sc-hard-reload').checked;
  scPrefs.shortcutReloadScope = $('#sc-reload-scope').value;
  // read-modify-write para no pisar las casillas del panel
  const stored = await chrome.storage.sync.get(PREFS_KEY);
  const merged = { ...(stored[PREFS_KEY] || {}), ...scPrefs };
  await chrome.storage.sync.set({ [PREFS_KEY]: merged });
  renderShortcutSummary();
}

// ------------------------------------------------------------
// Historial y estadísticas
// ------------------------------------------------------------

async function renderHistory() {
  const stored = await chrome.storage.local.get([HISTORY_KEY, STATS_KEY]);
  const hist = Array.isArray(stored[HISTORY_KEY]) ? stored[HISTORY_KEY] : [];
  const stats = stored[STATS_KEY] || { total: 0 };

  $('#stat-clean').textContent = String(stats.total || hist.length);

  const ul = $('#history');
  ul.textContent = '';
  if (!hist.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = T('Aún no hay limpiezas registradas.');
    ul.appendChild(li);
    return;
  }
  for (const h of hist.slice(0, settings.historyMax || 20)) {
    const li = document.createElement('li');

    const time = document.createElement('span');
    time.className = 'h-time';
    const d = new Date(h.t);
    time.textContent =
      d.toLocaleDateString(TCC_I18N.lang, { day: '2-digit', month: 'short' }) +
      ' ' +
      d.toLocaleTimeString(TCC_I18N.lang, { hour: '2-digit', minute: '2-digit' });

    const origin = document.createElement('span');
    origin.className = 'h-origin';
    origin.textContent = h.o + (h.n ? '  (' + h.n + ' orig.)' : '');
    origin.title = h.o + ' · ' + T('vía ' + (h.s || 'popup'));

    const keys = document.createElement('span');
    keys.className = 'h-keys';
    keys.textContent = (h.k || []).map(T).join(' · ');

    li.append(time, origin, keys);
    ul.appendChild(li);
  }
}

// ------------------------------------------------------------
// Estadísticas por sitio (v1.8): recuento de limpiezas por origen
// ------------------------------------------------------------

/** Fecha relativa corta: «hace un momento», «hace 4 min», «hace 2 d»… */
function relLast(ts) {
  if (!ts) return '—';
  const s = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return 'hace un momento';
  const m = Math.round(s / 60);
  if (m < 60) return 'hace ' + m + ' min';
  const h = Math.round(m / 60);
  if (h < 24) return 'hace ' + h + ' h';
  const d = Math.round(h / 24);
  return 'hace ' + d + ' d';
}

async function renderSiteStats() {
  const ul = $('#site-stats');
  if (!ul) return;
  const stored = await chrome.storage.local.get(SITE_STATS_KEY);
  const stats = stored[SITE_STATS_KEY] || {};
  const rows = Object.keys(stats)
    .map((o) => ({ o, n: (stats[o] && stats[o].n) || 0, last: (stats[o] && stats[o].last) || 0 }))
    .sort((a, b) => b.n - a.n || b.last - a.last);
  const max = rows.length ? rows[0].n : 0;

  ul.textContent = '';
  if (!rows.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = T('Aún no hay limpiezas: cuando lances alguna, cada origen aparecerá aquí con su recuento.');
    ul.appendChild(li);
    return;
  }

  for (const r of rows.slice(0, 6)) {
    const li = document.createElement('li');
    li.className = 'ss-row';

    const top = document.createElement('div');
    top.className = 'ss-top';
    const o = document.createElement('span');
    o.className = 'ss-origin';
    o.textContent = r.o;
    o.title = r.o + ' · ' + T('última limpieza ' + relLast(r.last));
    const n = document.createElement('span');
    n.className = 'ss-n';
    n.innerHTML = '<b>' + r.n + '</b> ' + T(r.n === 1 ? 'limpieza' : 'limpiezas');
    top.append(o, n);

    const bar = document.createElement('div');
    bar.className = 'ss-bar';
    const fill = document.createElement('div');
    fill.className = 'ss-fill';
    fill.style.width = (max ? Math.max(6, Math.round((r.n / max) * 100)) : 6) + '%';
    bar.appendChild(fill);

    const last = document.createElement('div');
    last.className = 'ss-last';
    last.textContent = T(relLast(r.last));

    li.append(top, bar, last);
    ul.appendChild(li);
  }

  if (rows.length > 6) {
    const more = document.createElement('li');
    more.className = 'ss-more';
    more.textContent = T('+' + (rows.length - 6) + ' origen' + (rows.length - 6 === 1 ? '' : 'es') + ' más (los menos limpiados)');
    ul.appendChild(more);
  }
}

async function resetSiteStats() {
  const sure = window.confirm(T('¿Reiniciar el recuento de limpiezas por sitio? (No borra el historial)'));
  if (!sure) return;
  await chrome.runtime.sendMessage({ type: 'reset-site-stats' });
  await renderSiteStats();
  toast('Estadísticas por sitio reiniciadas', 'ok');
}

// ------------------------------------------------------------
// Auto-refresh: lista activa
// ------------------------------------------------------------

async function renderAutoList() {
  const res = await chrome.runtime.sendMessage({ type: 'get-auto-list' });
  const list = res && res.ok ? res.list : [];
  $('#stat-auto').textContent = String(list.length);

  const ul = $('#auto-list');
  ul.textContent = '';

  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = T('Ningún auto-refresh activo. Actívalo arriba con la pestaña objetivo elegida.');
    ul.appendChild(li);
    return;
  }

  for (const item of list) {
    const li = document.createElement('li');
    li.className = 'row-item';

    const main = document.createElement('div');
    main.className = 'ri-main';
    const o = document.createElement('span');
    o.className = 'ri-origin';
    o.textContent = item.url || T('pestaña #' + item.tabId);
    const sub = document.createElement('span');
    sub.className = 'ri-sub';
    sub.textContent = (item.title || '').slice(0, 70) || T('sin título');
    main.append(o, sub);

    const ms = document.createElement('span');
    ms.className = 'badge-ms';
    ms.textContent = (item.intervalMs / 1000) + ' s';

    const stopBtn = document.createElement('button');
    stopBtn.className = 'ri-action';
    stopBtn.textContent = T('parar');
    stopBtn.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'auto-stop', tabId: item.tabId });
      await renderAutoList();
      await onTargetChange();
      toast('Auto-refresh detenido en ' + (item.url || 'la pestaña'), 'ok');
    });

    li.append(main, ms, stopBtn);
    ul.appendChild(li);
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
  const tab = getTargetTab();
  const types = await currentTypes();

  const btn = $('#btn-clean');
  btn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'clean',
      origin,
      types,
      tabId: tab ? tab.id : null
    });
    if (res && res.ok) {
      const where = res.origins
        ? origin + ' (' + res.origins.length + (res.origins.length === 1 ? ' origen' : ' or\u00edgenes') + ')'
        : origin;
      toast('Limpiado ' + where + ' → ' + res.cleared.join(', ') +
        (res.reloaded ? ' · pestaña recargada' : ''), 'ok');
      await renderHistory();
      await renderSiteStats(); // v1.8: refrescar el recuento por sitio
    } else {
      toast((res && res.error) || 'Error al limpiar', 'err');
    }
  } catch {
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

async function doSavePreset() {
  if (isPattern($('#origin').value)) {
    toast('Los perfiles guardan orígenes exactos: los comodines se aplican al limpiar sin guardarse', 'err');
    return;
  }
  const origin = normalizeOrigin($('#origin').value);
  if (!origin) {
    toast('Escribe un origen válido antes de guardar el perfil', 'err');
    return;
  }
  const types = await currentTypes();
  const res = await chrome.runtime.sendMessage({ type: 'save-preset', origin, types });
  if (res && res.ok) {
    await renderPresets();
    $('#preset-chip').classList.remove('hidden');
    toast('Perfil guardado para ' + origin + ' · el popup lo aplicará solo', 'ok');
  } else {
    toast((res && res.error) || 'No se pudo guardar el perfil', 'err');
  }
}

async function doHardReload() {
  const tab = getTargetTab();
  if (!tab) {
    toast('No hay pestaña objetivo (elige una arriba)', 'err');
    return;
  }
  try {
    await chrome.tabs.reload(tab.id, { bypassCache: true });
    toast('Hard reload en ' + safeOrigin(tab.url), 'ok');
  } catch {
    toast('No se pudo recargar esa pestaña', 'err');
  }
}

async function doReloadAll(scope) {
  // Confirmación opcional (Configuración → Comportamiento)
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
// Auto-refresh: activar/desactivar en objetivo
// ------------------------------------------------------------

async function startAuto() {
  const tab = getTargetTab();
  if (!tab) {
    $('#auto-toggle').checked = false;
    toast('No hay pestaña objetivo (elige una arriba)', 'err');
    return;
  }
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

  const res = await chrome.runtime.sendMessage({
    type: 'auto-start',
    tabId: tab.id,
    intervalMs: ms
  });
  if (res && res.ok) {
    toast('Auto-refresh activo en ' + safeOrigin(tab.url) + ' cada ' + ms / 1000 + ' s', 'ok');
    await renderAutoList();
  } else {
    $('#auto-toggle').checked = false;
    $('#auto-opts').classList.add('hidden');
    toast((res && res.error) || 'No se pudo activar el auto-refresh', 'err');
  }
}

async function stopAuto() {
  const tab = getTargetTab();
  $('#auto-opts').classList.add('hidden');
  if (!tab) return;
  await chrome.runtime.sendMessage({ type: 'auto-stop', tabId: tab.id });
  toast('Auto-refresh desactivado', 'ok');
  await renderAutoList();
}

// ------------------------------------------------------------
// Pestaña «Pestañas» (v1.7): pausa automática, intervalo y
// lista blanca — viven en tcc_prefs.tabManager (read-modify-write,
// igual que las prefs de atajos, para no pisar nada).
// ------------------------------------------------------------

let tmPrefs = null;

async function loadTabPrefs() {
  const stored = await chrome.storage.sync.get(PREFS_KEY);
  const raw = (stored[PREFS_KEY] || {}).tabManager;
  tmPrefs = globalThis.TCC_PAUSE
    ? TCC_PAUSE.mergeTabManager(raw)
    : { autoPause: false, autoPauseMin: 30, refreshSec: 5, whitelist: [] };
  const a = $('#tm-auto');
  if (a) a.checked = !!tmPrefs.autoPause;
  // v1.9.1: el select muestra el valor guardado REAL, aunque no esté
  // entre las opciones fijas (p. ej. 45 min tras importar ajustes):
  // antes enseñaba «10» y luego el comportamiento usaba 45.
  syncSelectValue('#tm-min', tmPrefs.autoPauseMin, 'minutos');
  syncSelectValue('#tm-refresh', tmPrefs.refreshSec, 'segundos');
  renderWhitelist();
}

/**
 * Pone el valor guardado en el <select> aunque no esté entre las
 * opciones fijas: añade una opción dinámica («45 minutos») para que
 * la UI nunca diga otra cosa distinta de lo que hay guardado.
 */
function syncSelectValue(sel, value, unit) {
  const s = $(sel);
  if (!s) return;
  const v = String(value);
  if (s.querySelector('option[value="' + v + '"]')) {
    s.value = v;
    return;
  }
  const opt = document.createElement('option');
  opt.value = v;
  opt.textContent = T(value + ' ' + unit);
  s.appendChild(opt);
  s.value = v;
}

async function saveTabPrefs() {
  if (!tmPrefs) return;
  const a = $('#tm-auto');
  if (a) tmPrefs.autoPause = a.checked;
  const m = $('#tm-min');
  if (m) tmPrefs.autoPauseMin = parseInt(m.value, 10) || 30;
  const r = $('#tm-refresh');
  if (r) tmPrefs.refreshSec = parseInt(r.value, 10) || 5;
  // read-modify-write: tcc_prefs también guarda casillas y atajos
  const stored = await chrome.storage.sync.get(PREFS_KEY);
  const merged = { ...(stored[PREFS_KEY] || {}), tabManager: tmPrefs };
  await chrome.storage.sync.set({ [PREFS_KEY]: merged });
  // El gestor abierto coge el nuevo intervalo en el siguiente refresco
  if (globalThis.TCCManager) TCCManager.refresh().catch(() => {});
}

function renderWhitelist() {
  const ul = $('#tm-whitelist');
  if (!ul || !tmPrefs) return;
  ul.textContent = '';
  if (!tmPrefs.whitelist.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = T('Ningún dominio protegido todavía. Añade el correo, el calendario o lo que no quieras pausar nunca.');
    ul.appendChild(li);
    return;
  }
  for (const domain of tmPrefs.whitelist) {
    const li = document.createElement('li');
    li.className = 'row-item wl-item';
    const main = document.createElement('div');
    main.className = 'ri-main';
    const b = document.createElement('b');
    b.textContent = domain;
    const sub = document.createElement('span');
    sub.className = 'ri-sub';
    sub.textContent = T('incluye sus subdominios');
    main.append(b, sub);
    const del = document.createElement('button');
    del.className = 'ri-action';
    del.textContent = T('quitar');
    del.addEventListener('click', async () => {
      tmPrefs.whitelist = tmPrefs.whitelist.filter((d) => d !== domain);
      await saveTabPrefs();
      renderWhitelist();
      toast('Lista blanca actualizada: ' + domain + ' ya se puede pausar', 'ok');
    });
    li.append(main, del);
    ul.appendChild(li);
  }
}

async function addWhitelistDomain() {
  const input = $('#tm-wl-input');
  const raw = (input.value || '').trim().toLowerCase();
  if (!raw) {
    toast('Escribe un dominio, p. ej. mail.google.com', 'err');
    return;
  }
  // Acepta dominio pelado, con esquema o pegado de una URL
  let host = raw;
  try {
    if (raw.includes('://') || raw.includes('/')) host = new URL(
      raw.includes('://') ? raw : 'http://' + raw
    ).hostname;
  } catch {
    /* se usa tal cual */
  }
  host = host.replace(/^www\./, '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) {
    toast('Ese dominio no parece válido (p. ej. mail.google.com)', 'err');
    return;
  }
  if (tmPrefs.whitelist.includes(host)) {
    toast(host + ' ya está en la lista blanca', 'err');
    return;
  }
  tmPrefs.whitelist.push(host);
  input.value = '';
  await saveTabPrefs();
  renderWhitelist();
  toast('Protegido: ' + host + ' (y subdominios) nunca se pausará', 'ok');
}

// ------------------------------------------------------------
// Init
// ------------------------------------------------------------

async function init() {
  // v1.10: la versión de la cabecera sale del manifest (antes estaba fija
  // en el HTML y se quedaba atrás: mostraba v1.9.5 en la 1.9.6)
  try { $('.ver').textContent = 'v' + chrome.runtime.getManifest().version; } catch { /* sin manifest */ }

  // Favicon del objetivo cuando exista
  $('#favicon').addEventListener('error', () => $('#favicon').classList.add('hidden'));

  await loadSettings();
  await loadPrefs();
  await loadShortcutPrefs();
  await loadTabPrefs();
  renderShortcutSummary();
  await loadTargetTabs();
  await renderPresets();
  await renderHistory();
  await renderSiteStats();
  await renderAutoList();

  // Pestañas (Panel / Configuración / Atajos / Pestañas)
  setupTabs();
  renderSwatchActive();

  // Limpieza
  $('#btn-clean').addEventListener('click', doClean);
  $('#btn-preset-save').addEventListener('click', doSavePreset);
  for (const key of Object.keys(OPT_IDS)) {
    $(OPT_IDS[key]).addEventListener('change', savePrefs);
  }
  $('#origin').addEventListener('change', applyPresetIfAny);
  $('#origin').addEventListener('input', updatePatternHint);
  $('#origin').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doClean();
  });

  // Pestañas objetivo + recargas
  $('#target-tab').addEventListener('change', onTargetChange);
  $('#btn-hard').addEventListener('click', doHardReload);
  $('#btn-reload-all').addEventListener('click', () => doReloadAll('all'));
  $('#btn-reload-win').addEventListener('click', () => doReloadAll('window'));

  // Auto-refresh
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

  // Pestaña Atajos: modo inteligente + comportamiento de Alt+C / Alt+R
  $('#sc-smart').addEventListener('change', async (e) => {
    await saveShortcutPrefs();
    syncSmartLock(); // disabled + visual, tras guardar
    toast(e.target.checked
      ? 'Modo inteligente: Alt+C borra lo seguro sin cerrar tu sesión'
      : 'Modo manual: Alt+C usa las casillas que hayas marcado', 'ok');
  });
  $('#sc-hard-reload').addEventListener('change', async (e) => {
    await saveShortcutPrefs();
    toast(e.target.checked
      ? 'Alt+C recargará en duro después de limpiar'
      : 'Alt+C solo limpiará: tú decides cuándo recargar', 'ok');
  });
  $('#sc-reload-scope').addEventListener('change', async (e) => {
    await saveShortcutPrefs();
    toast(e.target.value === 'window'
      ? 'Alt+R refrescará solo la ventana actual'
      : 'Alt+R refrescará todas las ventanas', 'ok');
  });
  for (const key of Object.keys(SC_TYPE_IDS)) {
    $(SC_TYPE_IDS[key]).addEventListener('change', saveShortcutPrefs);
  }

  // Pestaña «Pestañas» (v1.7): pausa automática, intervalo y lista blanca
  $('#tm-auto').addEventListener('change', async (e) => {
    await saveTabPrefs();
    toast(e.target.checked
      ? 'Pausa automática activada: se pausarán las inactivas cada minuto'
      : 'Pausa automática desactivada', 'ok');
  });
  $('#tm-min').addEventListener('change', async () => {
    await saveTabPrefs();
    // v1.9.2: «1 hora» / «2 horas» en vez de «60 minutos» / «120 minutos»
    const min = parseInt($('#tm-min').value, 10);
    const label = min >= 60 && min % 60 === 0
      ? (min / 60) + ' hora' + (min >= 120 ? 's' : '')
      : min + ' minutos';
    toast('Se pausará tras ' + label + ' sin usar', 'ok');
  });
  $('#tm-refresh').addEventListener('change', async () => {
    await saveTabPrefs();
    toast('El administrador se actualizará cada ' + $('#tm-refresh').value + ' s', 'ok');
  });
  $('#tm-wl-add').addEventListener('click', addWhitelistDomain);
  $('#tm-wl-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addWhitelistDomain();
  });

  // Modo de color (v1.7): claro / oscuro / auto
  $('#set-mode').addEventListener('change', async (e) => {
    settings.mode = e.target.value;
    await saveSettings();
    applyMode();
    toast(e.target.value === 'auto'
      ? 'Modo auto: sigue el tema de tu sistema'
      : e.target.value === 'oscuro' ? 'Modo oscuro aplicado' : 'Modo claro aplicado', 'ok');
  });

  // Historial (panel + configuración)
  $('#btn-clear-history').addEventListener('click', clearHistory);
  const cfgClear = $('#btn-clear-history-cfg');
  if (cfgClear) cfgClear.addEventListener('click', clearHistory);
  // Exportar historial en CSV (Excel) o JSON
  $('#btn-history-csv').addEventListener('click', () => exportHistory('csv'));
  $('#btn-history-json').addEventListener('click', () => exportHistory('json'));

  // v1.8: estadísticas por sitio
  $('#btn-reset-site-stats').addEventListener('click', resetSiteStats);

  // Configuración: temas
  document.querySelectorAll('#theme-swatches .swatch').forEach((btn) => {
    btn.addEventListener('click', async () => {
      settings.theme = btn.dataset.theme;
      await saveSettings();
      applyTheme();
      renderSwatchActive();
      toast('Tema aplicado: ' + btn.querySelector('.sw-name').textContent, 'ok');
    });
  });

  // Configuración: comportamiento e historial
  $('#set-default-interval').addEventListener('change', async (e) => {
    settings.defaultInterval = parseInt(e.target.value, 10);
    await saveSettings();
    toast('Intervalo inicial guardado', 'ok');
  });
  $('#set-confirm-all').addEventListener('change', async (e) => {
    settings.confirmReloadAll = e.target.checked;
    await saveSettings();
    toast(e.target.checked
      ? 'Se pedirá confirmación antes de refrescar todas'
      : 'Confirmación desactivada', 'ok');
  });
  $('#set-badge').addEventListener('change', async (e) => {
    settings.badge = e.target.checked;
    await saveSettings();
    toast(e.target.checked ? 'Badge activado' : 'Badge desactivado', 'ok');
  });
  $('#set-history-enabled').addEventListener('change', async (e) => {
    settings.historyEnabled = e.target.checked;
    await saveSettings();
    toast(e.target.checked ? 'Historial activado' : 'Historial desactivado', 'ok');
  });
  $('#set-history-max').addEventListener('change', async (e) => {
    settings.historyMax = parseInt(e.target.value, 10);
    await saveSettings();
    toast('Historial limitado a ' + settings.historyMax + ' entradas', 'ok');
  });

  // Copia de seguridad
  $('#btn-export').addEventListener('click', doExport);
  $('#btn-import').addEventListener('click', doImportClick);
  $('#import-file').addEventListener('change', doImportFile);
  $('#btn-reset').addEventListener('click', doFactoryReset);

  // Refrescar periódicamente la lista de autos activos — v1.9.2: SOLO
  // mientras la pestaña Panel es visible (antes consultaba cada 10 s
  // aunque estuvieras en otra pestaña, sin necesidad).
  setInterval(() => {
    const pane = $('#tab-panel');
    if (pane && !pane.classList.contains('hidden')) {
      renderAutoList().catch(() => {});
    }
  }, 10000);
}

async function clearHistory() {
  await chrome.runtime.sendMessage({ type: 'clear-history' });
  await renderHistory();
  toast('Historial vaciado', 'ok');
}

document.addEventListener('DOMContentLoaded', init);
