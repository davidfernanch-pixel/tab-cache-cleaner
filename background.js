// ============================================================
//  Tab Cache Cleaner — Service Worker (Manifest V3)
//  Lógica central: limpieza por origen, atajos, menú contextual,
//  auto-refresh, registro de historial y, desde la v1.7, gestión
//  de pestañas: pausa (discard), pausa automática y atajos Alt+T/Alt+P.
//  v1.8: estadísticas por sitio, panel en DevTools (mismo mensaje
//  'clean') y «limpiar al guardar» (purga antes de cada auto-recarga).
//  v1.9: «Pausar pestaña» en el clic derecho de la barra de pestañas
//  (contexto «tab», Chrome 150+) con fallback al menú de la página,
//  y pausa masiva de inactivas desde el icono de la extensión.
//  v1.9.1: pausa individual refinada — la pestaña ACTIVA también se puede
//  pausar (antes Chrome la rechazaba en silencio: ahora se pasa a la
//  vecina y se descarta la nuestra), reanudar = activación nativa
//  (conserva el punto de lectura, a diferencia del reload), Alt+P y el
//  menú del icono pausan TODAS las no exentas (los minutos son solo de
//  la pausa automática) y siempre hay badge de resultado (Zz / 0 / !).
//  v1.9.2: TODOS los badges (Zz/OK/!/0/AR) respetan ya el ajuste
//  «Badge de confirmación» de Configuración (antes Zz y AR se saltaban
//  el interruptor), y el badge de la pausa masiva usa el mismo helper
//  global que el resto de acciones.
//  v1.9.3: menú de pausa HONESTO — «Pausar pestaña» y «Reanudar pestaña
//  en pausa» son opciones SEPARADAS (antes era un interruptor oculto:
//  sobre una pestaña ya en reposo —descargada por el Ahorro de memoria
//  de Chrome o por nuestra pausa— «Pausar» la REANUDABA y te metía
//  dentro de la página, justo lo contrario de lo que pedía el menú).
//  Además: la pausa se VERIFICA de verdad (Chrome puede resolver el
//  discard sin pausar), si hubo que pasar a la vecina y al final no se
//  pudo pausar se DEVUELVE al usuario a su pestaña, «Pausar esta
//  pestaña» vive ya SIEMPRE en el menú de la página (no solo en
//  Chrome<150) y toda pestaña pausada queda marcada con «⏸ » en la
//  barra (markTitlePaused, compartido con las páginas de la extensión).
//  v1.9.4: la marca ⏸ se VERIFICA (re-lectura del título) y se reintenta
//  si se perdió; «Pausar»/«Reanudar» sobre una pestaña que YA está en ese
//  estado avisa con el badge «YA» (antes salía el mismo «Zz» que al pausar
//  bien: era imposible distinguir «ya estaba en reposo» de «la acabo de
//  pausar»), y el resultado de la pausa lleva `marked` para que el gestor
//  avise si no se pudo poner la marca visual.
//  v1.9.5 — ahorro de RAM honesto: si el descarte NO se confirma, se QUITA
//  la marca «⏸ » (unmarkTitlePaused) en TODAS las vías — antes la pestaña
//  quedaba «pareciendo» pausada mientras seguía corriendo y consumiendo
//  RAM (la barra mentía y en el Administrador de tareas no se veía ahorro
//  alguno). Además la alarma de pausa automática se rearma en onStartup.
//  v1.9.6: pestañas con auto-refresh exentas de la pausa masiva y
//  automática; pausa masiva unificada en TCC_PAUSE.pauseBatch (marca en
//  paralelo); «Refrescar todas» por tandas de 6; perfiles saneados y con
//  aviso claro al llenar los 8 KB de chrome.storage.sync.
// ============================================================

importScripts('i18n.js'); // idiomas (v1.11): menús y aviso en la página
importScripts('pause-core.js'); // lógica compartida de pausa (sin DOM)

const HISTORY_KEY = 'tcc_history'; // chrome.storage.local
const STATS_KEY = 'tcc_stats'; //    chrome.storage.local -> { total }
const PREFS_KEY = 'tcc_prefs'; //    chrome.storage.sync
const SETTINGS_KEY = 'tcc_settings'; // chrome.storage.sync -> ajustes globales
const PRESETS_KEY = 'tcc_presets'; // chrome.storage.sync -> { [origin]: { types, t } }
const AUTO_KEY = 'tcc_auto'; //      chrome.storage.session -> { [tabId]: intervalMs }
const PAUSE_LAST_KEY = 'tcc_pause_last'; // chrome.storage.session -> resultado del último Alt+P
const SITE_STATS_KEY = 'tcc_site_stats'; // chrome.storage.local -> { [origen]: { n, last } } (v1.8)

const DEFAULT_PREFS = {
  cache: true, //         caché HTTP del origen
  cacheStorage: true, //  Cache API del origen
  cookies: false,
  localData: false, //    localStorage + IndexedDB
  serviceWorkers: false,
  hardReload: true,
  // Comportamiento de los atajos y del menú contextual (pestaña Atajos)
  shortcutSmart: true, //   modo inteligente: Alt+C borra la combinación segura
  shortcutTypes: { //        tipos usados cuando shortcutSmart = false
    cache: true,
    cacheStorage: true,
    cookies: false,
    localData: false,
    serviceWorkers: false
  },
  shortcutHardReload: true, //     recarga en duro tras Alt+C
  shortcutReloadScope: 'all', //   alcance de Alt+R: 'all' | 'window'
  // Administrador de pestañas y pausa (v1.7) — valores completos en pause-core.js
  tabManager: TCC_PAUSE.DEFAULT_TM
};

const DEFAULT_SETTINGS = {
  theme: 'multi',
  confirmReloadAll: false,
  badge: true,
  historyEnabled: true,
  historyMax: 20,
  defaultInterval: 10000,
  autoCleanBeforeReload: false // v1.8: limpiar al guardar (purga antes de cada auto-recarga)
};

// ------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------

/** Normaliza un origen introducido a mano ("localhost:3000" -> "http://localhost:3000") */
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

/** Devuelve el origen http(s) de una pestaña, o null si no aplica */
function tabOrigin(tab) {
  try {
    const u = new URL(tab.url);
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
 * Convierte un patrón de dominio en una función que decide si una URL
 * coincide. Formatos admitidos (el esquema y el puerto son opcionales):
 *   localhost:*          → host localhost, cualquier puerto
 *   *.midominio.com      → midominio.com y cualquier subdominio, cualquier puerto
 *   http://localhost:*   → esquema fijado a http
 * El "*" del host coincide con un grupo de caracteres válido de dominio.
 */
function patternMatcher(raw) {
  let s = String(raw).trim().toLowerCase();
  let scheme = null;
  const m = /^([a-z][a-z0-9+.-]*):\/\//.exec(s);
  if (m) {
    scheme = m[1];
    if (scheme !== 'http' && scheme !== 'https') return null;
    s = s.slice(m[0].length);
  }
  s = s.split('/')[0]; // ignora rutas

  let host = s;
  let port = null; // null = cualquier puerto
  const c = s.lastIndexOf(':');
  if (c !== -1) {
    host = s.slice(0, c);
    const p = s.slice(c + 1);
    if (p !== '*') {
      if (!/^\d+$/.test(p)) return null;
      port = p;
    }
  }
  if (!host || host === '*') return null; // exigimos un dominio mínimo

  const esc = (part) => {
    if (part === '*') return '[a-z0-9-]+';
    return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  };
  let body;
  if (host.startsWith('*.')) {
    // "*.midominio.com": cualquier número de niveles de subdominio
    // (api.midominio.com, a.b.midominio.com…) — la raíz se admite aparte
    body = '(?:[a-z0-9-]+(?:\\.[a-z0-9-]+)*)?\\.' +
      host.slice(2).split('.').map(esc).join('\\.');
  } else {
    body = host.split('.').map(esc).join('\\.');
  }
  let hostRe;
  try {
    hostRe = new RegExp('^' + body + '$');
  } catch {
    return null;
  }
  const root = host.startsWith('*.') ? host.slice(2) : null;

  return {
    match(url) {
      try {
        const u = new URL(url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        if (scheme && u.protocol !== scheme + ':') return null;
        if (port != null && u.port !== port) return null;
        const h = u.hostname.toLowerCase();
        if (!hostRe.test(h) && !(root && h === root)) return null;
        return u.origin;
      } catch {
        return null;
      }
    }
  };
}

/**
 * Resuelve un patrón con comodín a orígenes reales mirando las pestañas
 * abiertas ahora mismo (así nunca se limpia más de la cuenta).
 */
async function expandPattern(raw) {
  const matcher = patternMatcher(raw);
  if (!matcher) {
    return { ok: false, error: 'Patrón no válido. Ej: localhost:* o *.midominio.com' };
  }
  const tabs = await chrome.tabs.query({});
  const found = new Set();
  for (const tab of tabs) {
    const url = tab.url || tab.pendingUrl || '';
    const o = matcher.match(url);
    if (o) found.add(o);
  }
  return { ok: true, origins: [...found] };
}

async function getPrefs() {
  const stored = await chrome.storage.sync.get(PREFS_KEY);
  const prefs = { ...DEFAULT_PREFS, ...(stored[PREFS_KEY] || {}) };
  // Mezcla profunda del bloque de pausa de pestañas (v1.7)
  prefs.tabManager = TCC_PAUSE.mergeTabManager(prefs.tabManager);
  // v1.9.6: dato de ejecución (no se guarda): las pestañas con auto-refresh
  // quedan exentas de las pausas masivas y de la automática
  prefs.tabManager.autoRefreshIds = await TCC_PAUSE.loadAutoRefreshIds();
  return prefs;
}

async function getSettings() {
  const stored = await chrome.storage.sync.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };
}

/**
 * Tipos que usan las "limpiezas rápidas" (Alt+C y menú contextual):
 * - Modo inteligente ON → combinación segura (sin cookies ni localData).
 * - Modo inteligente OFF → las casillas configuradas en la pestaña Atajos.
 * Devuelve también si toca recarga en duro.
 */
async function getQuickCleanPrefs() {
  const prefs = await getPrefs();
  const types = prefs.shortcutSmart
    ? { cache: true, cacheStorage: true, serviceWorkers: true, cookies: false, localData: false }
    : { ...(prefs.shortcutTypes || {}) };
  return {
    types,
    hardReload: !!prefs.shortcutHardReload,
    smart: !!prefs.shortcutSmart
  };
}

// ---------------- Perfiles por origen ----------------
async function getPresets() {
  const stored = await chrome.storage.sync.get(PRESETS_KEY);
  return stored[PRESETS_KEY] || {};
}

async function savePreset(origin, types) {
  if (isPattern(origin)) {
    return { ok: false, error: 'Los perfiles guardan orígenes exactos; los comodines se aplican al limpiar sin guardarse' };
  }
  const originURL = normalizeOrigin(origin);
  if (!originURL) return { ok: false, error: 'Origen no válido' };
  // v1.9.6: solo booleanos de las casillas conocidas (menos bytes y nada raro)
  const clean = {};
  for (const k of ['cache', 'cacheStorage', 'cookies', 'localData', 'serviceWorkers']) {
    if (types && typeof types[k] === 'boolean') clean[k] = types[k];
  }
  if (!Object.keys(clean).length) return { ok: false, error: 'El perfil no tiene ningún tipo de datos' };
  const presets = await getPresets();
  presets[originURL] = { types: clean, t: Date.now() };
  // Todos los perfiles viven en UNA clave de chrome.storage.sync, que admite
  // 8 KB (≈ 70-90 perfiles). Antes, al pasarse, el error salía en inglés.
  const bytes = new TextEncoder().encode(PRESETS_KEY + JSON.stringify(presets)).length;
  if (bytes > 8000) {
    return {
      ok: false,
      error: 'No caben más perfiles (' + Object.keys(presets).length +
        '): la sincronización de Chrome admite 8 KB. Borra algunos perfiles antiguos y vuelve a intentarlo.'
    };
  }
  try {
    await chrome.storage.sync.set({ [PRESETS_KEY]: presets });
  } catch (e) {
    return { ok: false, error: 'Chrome no pudo guardar el perfil: ' + (e && e.message ? e.message : e) };
  }
  return { ok: true, origin: originURL };
}

async function deletePreset(origin) {
  const presets = await getPresets();
  delete presets[origin];
  await chrome.storage.sync.set({ [PRESETS_KEY]: presets });
  return { ok: true };
}

async function pushHistory(entry) {
  const settings = await getSettings();
  if (!settings.historyEnabled) return; // Configuración → Historial
  const stored = await chrome.storage.local.get([HISTORY_KEY, STATS_KEY]);
  const hist = Array.isArray(stored[HISTORY_KEY]) ? stored[HISTORY_KEY] : [];
  hist.unshift(entry);
  const max = Number(settings.historyMax) > 0 ? Number(settings.historyMax) : 20;
  const prev = stored[STATS_KEY];
  const stats = { total: (prev && typeof prev.total === 'number' ? prev.total : 0) + 1 };
  await chrome.storage.local.set({ [HISTORY_KEY]: hist.slice(0, max), [STATS_KEY]: stats });
}

// ---------------- Estadísticas por sitio (v1.8) ----------------

async function getSiteStats() {
  const stored = await chrome.storage.local.get(SITE_STATS_KEY);
  return stored[SITE_STATS_KEY] || {};
}

/**
 * Suma una limpieza a cada origen del recuento por sitio
 * («Estadísticas por sitio» del Panel). Solo cuentan las limpiezas
 * lanzadas por el usuario; los ciclos automáticos del auto-refresh
 * no suman para no llenar el recuento de purgas repetidas.
 */
async function bumpSiteStats(origins) {
  const list = (Array.isArray(origins) ? origins : [origins]).filter(Boolean);
  if (!list.length) return;
  const stats = await getSiteStats();
  for (const o of list) {
    const cur = stats[o] || { n: 0, last: 0 };
    stats[o] = { n: cur.n + 1, last: Date.now() };
  }
  await chrome.storage.local.set({ [SITE_STATS_KEY]: stats });
}

/** Muestra un mini-badge de confirmación en el icono de esa pestaña */
async function flashBadge(tabId, text = 'OK', color = '#22c55e', ms = 1800) {
  if (tabId == null) return;
  const settings = await getSettings();
  if (!settings.badge) return; // Configuración → Comportamiento
  try {
    chrome.action.setBadgeBackgroundColor({ tabId, color });
    chrome.action.setBadgeText({ tabId, text });
    setTimeout(() => {
      chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    }, ms);
  } catch {
    /* la pestaña pudo cerrarse */
  }
}

/** Pausa corta: deja que Chrome asiente el cambio de pestaña activa */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Badge GLOBAL sobre el icono (visible siempre, no solo cuando esa
 * pestaña está activa). v1.9.1: las acciones de pausa avisan aquí,
 * porque el badge por pestaña era invisible al pausar en 2º plano.
 */
async function flashGlobalBadge(text = 'Zz', color = '#8b5cf6', ms = 2500) {
  const settings = await getSettings();
  if (!settings.badge) return; // Configuración → Comportamiento
  try {
    chrome.action.setBadgeBackgroundColor({ color });
    chrome.action.setBadgeText({ text });
    setTimeout(() => {
      chrome.action.setBadgeText({ text: '' }).catch(() => {});
    }, ms);
  } catch {
    /* sin icono disponible */
  }
}

// ------------------------------------------------------------
// Limpieza por origen
// ------------------------------------------------------------

/**
 * Limpia los tipos de datos seleccionados SOLO del origen indicado
 * usando chrome.browsingData.remove({ origins: [...] }, ...).
 * Opcionalmente recarga la pestaña en duro (bypass de caché HTTP).
 */
async function cleanSite({ origin, types = {}, tabId = null, source = 'popup' }) {
  const prefs = await getPrefs();
  const pattern = isPattern(origin);
  const originURL = pattern ? null : normalizeOrigin(origin);
  let matchedOrigins = null;

  if (pattern) {
    // Comodín: se resuelve contra las pestañas abiertas ahora mismo
    const ex = await expandPattern(origin);
    if (!ex.ok) return ex;
    if (!ex.origins.length) {
      return { ok: false, error: 'Ninguna pestaña abierta coincide con «' + String(origin).trim() + '». Abre alguna y vuelve a intentarlo.' };
    }
    matchedOrigins = ex.origins;
  } else if (!originURL) {
    return { ok: false, error: 'Origen no válido. Ejemplo: http://localhost:3000' };
  }

  // Sin tipos explícitos (atajo/menú contextual) se usan las preferencias
  // guardadas; si existe un perfil para ese origen, el perfil manda.
  // (Los comodines no tienen perfil: se guardan solo orígenes exactos.)
  const presets = await getPresets();
  const preset = pattern ? undefined : presets[originURL];
  const t = Object.keys(types || {}).length
    ? { ...prefs, ...types }
    : { ...prefs, ...(preset ? preset.types : {}) };

  const data = {};
  const cleared = [];

  // Nota (docs oficiales): RemovalOptions.origins es compatible con
  // cookies, cache, cacheStorage, localStorage, indexedDB, fileSystems,
  // serviceWorkers y webSQL. No pasamos tipos en desuso (appcache, webSQL,
  // passwords, pluginData) porque Chrome los ignora o avisa.
  if (t.cache) { data.cache = true; cleared.push('caché HTTP'); }
  if (t.cacheStorage) { data.cacheStorage = true; cleared.push('Cache Storage'); }
  if (t.cookies) { data.cookies = true; cleared.push('cookies'); }
  if (t.localData) {
    data.localStorage = true;
    data.indexedDB = true;
    cleared.push('localStorage + IndexedDB');
  }
  if (t.serviceWorkers) { data.serviceWorkers = true; cleared.push('service workers'); }

  if (Object.keys(data).length === 0) {
    return { ok: false, error: 'No hay ningún tipo de datos seleccionado.' };
  }

  try {
    const opts = pattern ? { origins: matchedOrigins } : { origins: [originURL] };
    await chrome.browsingData.remove(opts, data);
  } catch (e) {
    return { ok: false, error: 'Chrome rechazó la limpieza: ' + (e && e.message ? e.message : e) };
  }

  const entry = { t: Date.now(), o: pattern ? String(origin).trim() : originURL, k: cleared, s: source };
  if (pattern) entry.n = matchedOrigins.length;
  await pushHistory(entry);
  await bumpSiteStats(pattern ? matchedOrigins : [originURL]); // v1.8

  let reloaded = false;
  if (t.hardReload && tabId != null) {
    try {
      await chrome.tabs.reload(tabId, { bypassCache: true });
      reloaded = true;
    } catch {
      /* la pestaña pudo cerrarse mientras se limpiaba */
    }
  }

  await flashBadge(tabId, 'OK');
  if (pattern) {
    return { ok: true, origin: String(origin).trim(), origins: matchedOrigins, cleared, reloaded };
  }
  return { ok: true, origin: originURL, cleared, reloaded };
}

// ------------------------------------------------------------
// Refresco de pestañas
// ------------------------------------------------------------

const RELOAD_BATCH_GAP_MS = 400; // respiro entre tandas de recarga (v1.9.6)

async function reloadAllTabs(scope = 'all') {
  const query = scope === 'window' ? { currentWindow: true } : {};
  const tabs = await chrome.tabs.query(query);

  let count = 0;
  let skipped = 0;

  // No recargamos páginas de extensiones ni pestañas en suspenso
  const targets = [];
  for (const tab of tabs) {
    const url = tab.url || tab.pendingUrl || '';
    if (url.startsWith('chrome-extension://') || url.startsWith('devtools://') || tab.discarded) skipped++;
    else targets.push(tab);
  }
  // v1.9.6: por TANDAS (antes todas a la vez con Promise.all: con 60+
  // pestañas el pico de CPU y RAM congelaba el navegador). La pestaña
  // activa de cada ventana va primero, que es la que el usuario mira.
  targets.sort((a, b) => (b.active === true) - (a.active === true));
  const BATCH = 6;
  for (let i = 0; i < targets.length; i += BATCH) {
    const batch = targets.slice(i, i + BATCH);
    await Promise.all(batch.map(async (tab) => {
      try {
        await chrome.tabs.reload(tab.id, { bypassCache: false });
        count++;
      } catch {
        skipped++;
      }
    }));
    if (i + BATCH < targets.length) await sleep(RELOAD_BATCH_GAP_MS);
  }

  return { ok: true, count, skipped };
}

// ------------------------------------------------------------
// Auto-refresh (por pestaña, mediante script inyectado)
// ------------------------------------------------------------

async function getAutoConfig() {
  const stored = await chrome.storage.session.get(AUTO_KEY);
  return stored[AUTO_KEY] || {};
}

/** Lista de auto-refresh activos con datos de la pestaña (para el centro de control) */
async function getAutoList() {
  const cfg = await getAutoConfig();
  const ids = Object.keys(cfg).map(Number);
  if (!ids.length) return { ok: true, list: [] };
  const tabs = await chrome.tabs.query({});
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const list = [];
  for (const id of ids) {
    const tab = byId.get(id);
    if (!tab) continue;
    let host = tab.url || '';
    try {
      host = new URL(tab.url).origin;
    } catch {
      /* noop */
    }
    list.push({ tabId: id, url: host, title: tab.title || '', intervalMs: cfg[id] });
  }
  return { ok: true, list };
}

async function injectAutoTimer(tabId, intervalMs, origin) {
  // v1.8: si «limpiar al guardar» está activo, el script de la página
  // pide al service worker que purgue la caché justo antes de recargar.
  const settings = await getSettings();
  const cleanFirst = !!settings.autoCleanBeforeReload;
  const noteText = T('Auto-refresh · esta página se recarga sola · próxima en ' + Math.round(intervalMs / 1000) + ' s' +
    (cleanFirst ? ' · caché purgada antes' : ''));
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (ms, org, cleanFirst, noteText) => {
      if (window.__tccAutoTimer) clearTimeout(window.__tccAutoTimer);
      window.__tccAutoTimer = setTimeout(async () => {
        // «Limpiar al guardar» (v1.8): purga de caché pre-recarga.
        // El mensaje se envía desde el mundo aislado, con runtime disponible.
        if (cleanFirst && org) {
          try { await chrome.runtime.sendMessage({ type: 'auto-clean', origin: org }); } catch (e) {}
        }
        location.reload();
      }, ms);
      // Mini aviso flotante: la página avisa de que se recarga sola
      try {
        if (window.__tccAutoNote && window.__tccAutoNote.remove) window.__tccAutoNote.remove();
        const note = document.createElement('div');
        note.textContent = noteText;
        note.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483647;' +
          'background:#0f172a;color:#f1f5f9;font:12px/1.4 system-ui,sans-serif;' +
          'padding:8px 12px;border-radius:10px;border:1px solid #0ea5e9;' +
          'box-shadow:0 6px 20px rgba(0,0,0,.25);opacity:.95;transition:opacity .4s';
        (document.body || document.documentElement).appendChild(note);
        window.__tccAutoNote = note;
        setTimeout(() => {
          note.style.opacity = '0';
          setTimeout(() => { if (note.remove) note.remove(); }, 500);
        }, 2400);
      } catch (e) {
        /* sin body aún: no pasa nada, el temporizador ya está armado */
      }
    },
    args: [intervalMs, origin || '', cleanFirst, noteText]
  });
}

async function removeAutoTimer(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        if (window.__tccAutoTimer) {
          clearTimeout(window.__tccAutoTimer);
          window.__tccAutoTimer = null;
        }
      }
    });
  } catch {
    /* página no inyectable */
  }
}

async function startAutoRefresh(tabId, intervalMs) {
  const cfg = await getAutoConfig();
  cfg[tabId] = intervalMs;
  await chrome.storage.session.set({ [AUTO_KEY]: cfg });
  try {
    let origin = null;
    try { origin = tabOrigin(await chrome.tabs.get(tabId)); } catch { /* pestaña sin URL útil */ }
    await injectAutoTimer(tabId, intervalMs, origin);
  } catch {
    delete cfg[tabId];
    await chrome.storage.session.set({ [AUTO_KEY]: cfg });
    return { ok: false, error: 'No se pudo inyectar el auto-refresh aquí (¿página interna del navegador?)' };
  }
  // v1.9.2: el badge AR también respeta el ajuste de badges
  try {
    const settings = await getSettings();
    if (settings.badge) {
      chrome.action.setBadgeBackgroundColor({ tabId, color: '#0ea5e9' });
      chrome.action.setBadgeText({ tabId, text: 'AR' });
    }
  } catch {}
  return { ok: true, intervalMs };
}

async function stopAutoRefresh(tabId) {
  const cfg = await getAutoConfig();
  if (cfg[tabId] == null) {
    try { chrome.action.setBadgeText({ tabId, text: '' }); } catch {}
    return { ok: true, wasActive: false };
  }
  delete cfg[tabId];
  await chrome.storage.session.set({ [AUTO_KEY]: cfg });
  await removeAutoTimer(tabId);
  try { chrome.action.setBadgeText({ tabId, text: '' }); } catch {}
  return { ok: true, wasActive: true };
}

// Al terminar de cargar una pestaña con auto-refresh activo,
// re-inyectamos el temporizador (el reload "resetea" el script).
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status !== 'complete') return;
  const cfg = await getAutoConfig();
  const ms = cfg[tabId];
  if (!ms) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (/^https?:/i.test(tab.url || '')) await injectAutoTimer(tabId, ms, tabOrigin(tab));
  } catch {
    /* pestaña cerrada o no inyectable */
  }
});

// Si la pestaña se cierra, quitamos su configuración de auto-refresh
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const cfg = await getAutoConfig();
  if (cfg[tabId] != null) {
    delete cfg[tabId];
    await chrome.storage.session.set({ [AUTO_KEY]: cfg });
  }
});

// ------------------------------------------------------------
// Pausa de pestañas (v1.7): discard para liberar RAM
// ------------------------------------------------------------

/**
 * Pausa las pestañas inactivas: respeta SIEMPRE las exenciones de
 * pause-core (activa, audio, ancladas, ya pausadas, no webs, lista
 * blanca) y, si se indica min (SOLO la pausa automática lo hace),
 * además el tiempo sin usar (lastAccessed). v1.9.1: Alt+P y el menú
 * del icono NO ponen min: pausan todas las no exentas al momento,
 * igual que el botón «Pausar las que no uso» del administrador.
 * Devuelve el número de pestañas pausadas.
 */
async function pauseInactiveTabs({ min = null, source = 'manual' } = {}) {
  const prefs = await getPrefs();
  const tm = prefs.tabManager;
  const tabs = await chrome.tabs.query({});
  const dec = TCC_PAUSE.decide(tabs, tm);
  const now = Date.now();
  const ids = dec.pausable
    .filter((tab) => {
      if (min == null) return true;
      // Sin lastAccessed (Chrome antiguo) no podemos juzgar la edad: skip
      if (!tab.lastAccessed) return false;
      return now - tab.lastAccessed >= min * 60000;
    })
    .map((tab) => tab.id);
  // v1.9.6: vía común (re-chequeo de exenciones, marca «⏸ » en paralelo,
  // descarte VERIFICADO y marca retirada si falla)
  const { done } = await TCC_PAUSE.pauseBatch(ids, tm);

  if (done > 0 || source !== 'auto') {
    // v1.9.1: el registro se escribe SIEMPRE en las pausas manuales:
    // antes, si no había nada pausable, Alt+P no daba ninguna señal y el
    // administrador no podía avisar al abrirse.
    try {
      await chrome.storage.session.set({
        [PAUSE_LAST_KEY]: { t: Date.now(), count: done, source }
      });
    } catch {}
  }
  if (done > 0) {
    // v1.9.2: flashGlobalBadge respeta el ajuste «Badge de confirmación»
    // (antes este badge se pintaba a mano y se saltaba el interruptor).
    await flashGlobalBadge('Zz', '#8b5cf6', 2500);
  } else if (source !== 'auto') {
    // "0" gris: el comando SÍ se ejecutó, pero no había nada pausable
    await flashGlobalBadge('0', '#64748b', 1800);
  }
  return done;
}

// ------------------------------------------------------------
// Pausa individual desde el menú contextual (v1.9)
// ------------------------------------------------------------

/**
 * v1.9.3 — Descarta una pestaña y lo VERIFICA: chrome.tabs.discard puede
 * resolver la promesa sin haber pausado nada (p. ej. pestañas que Chrome
 * mantiene despiertas porque actualizan título o favicon en 2º plano,
 * típico de apps de mensajería/correo). Se relee la pestaña y se exige
 * tab.discarded === true antes de dar la pausa por buena.
 */
function discardVerified(tabId) {
  return TCC_PAUSE.discardVerified(tabId); // v1.9.6: compartida en pause-core
}

/**
 * Pausa (o reanuda) UNA pestaña concreta a petición explícita del
 * usuario: menú contextual («Pausar» o «Reanudar», v1.9.3) o botón ⏸/▶
 * de una fila del Administrador (mensaje 'pause-one'). Es la MISMA
 * lógica para las dos vías, así que siempre se comportan igual.
 *
 * v1.9.3 — «intent» (qué pide el usuario, para no adivinar):
 * - 'pause'  → SOLO pausar. Si ya está en reposo se deja como está
 *   ({already:true}) y JAMÁS se reactiva: «Pausar pestaña» sobre una
 *   pestaña descargada por el Ahorro de memoria de Chrome ya no te
 *   mete dentro de la página (el fallo v1.9.1: el interruptor oculto
 *   reanudaba justo lo contrario de lo pedido).
 * - 'resume' → SOLO reanudar. Si está viva, no se toca ({already:true})
 *   y tampoco se mueve al usuario de pestaña.
 * - 'auto'   → interruptor (defecto, compatibilidad): pausada →
 *   reanudar, viva → pausar. Lo usan los botones del Administrador,
 *   donde el estado SÍ se ve (⏸/▶) y el conmutador tiene sentido.
 *
 * Detalles importantes (comportamiento documentado de tabs.discard):
 * - Chrome NUNCA descarta la pestaña ACTIVA. Como aquí el usuario lo
 *   pide expresamente, antes pasamos a la vecina viva más cercana de
 *   esa misma ventana y después descartamos la nuestra. Si no hay
 *   vecina (es la única viva de su ventana), no se puede: error
 *   'solitaria'. v1.9.3: si tras los reintentos la pausa no se
 *   confirma, se DEVUELVE al usuario a su pestaña (antes se quedaba
 *   «metido» en la vecina sin haber pausado nada).
 * - Una pestaña ya pausada se REANUDA activándola (intent 'resume' o
 *   'auto'): es la restauración nativa de Chrome, que conserva el punto
 *   de lectura y los datos del formulario (mejor que un reload en frío,
 *   que los pierde). Con intent 'pause' no se toca: ya está en reposo.
 * - Las páginas internas (chrome://…) no se pueden pausar: 'nonweb'.
 * - Ser anclada, estar sonando o estar en la lista blanca NO impide la
 *   pausa individual explícita (las exenciones protegen la pausa
 *   masiva Alt+P y la automática; aquí decide el usuario, igual que
 *   en la v1.9 del menú).
 * - Antes del descarte se marca el título con «⏸ » (v1.9.3): la pausa
 *   se VE en la barra y al reanudar desaparece sola.
 * Devuelve { ok:true, paused?|resumed?|already? } o { ok:false, error }
 * con error ∈ closed|nonweb|solitaria|switch|resume|discard.
 */
async function pauseTabExplicit(tabId, intent = 'auto') {
  if (typeof tabId !== 'number' || Number.isNaN(tabId) || tabId < 0) {
    return { ok: false, error: 'id' };
  }
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return { ok: false, error: 'closed' }; // se cerró mientras se abría el menú
  }

  // Ya pausada → «pausar» la deja como está (v1.9.3, sin mover al
  // usuario); reanudar o interruptor la activa (restauración nativa)
  if (tab.discarded) {
    if (intent === 'pause') return { ok: true, already: true };
    try {
      await chrome.tabs.update(tabId, { active: true });
      try {
        if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
      } catch { /* enfocar es un extra: si falla, la pestaña ya está activa */ }
      flashGlobalBadge('OK', '#22c55e');
      return { ok: true, resumed: true };
    } catch {
      return { ok: false, error: 'resume' };
    }
  }

  // Viva y pide «reanudar» → nada que hacer: NO se activa la pestaña
  // (v1.9.3: «Reanudar pestaña en pausa» sobre una despierta no te mueve)
  if (intent === 'resume') return { ok: true, already: true };

  // Página interna (chrome://, about:…): no hay nada que descargar
  if (!TCC_PAUSE.isWeb(tab)) return { ok: false, error: 'nonweb' };

  // Pestaña activa: Chrome la rechaza. Pasamos a la vecina viva más
  // cercana (mismo índice de vecindad) y luego pausamos la nuestra.
  const wasActive = !!tab.active;
  if (wasActive) {
    let siblings;
    try {
      siblings = await chrome.tabs.query({ windowId: tab.windowId });
    } catch {
      return { ok: false, error: 'switch' };
    }
    const alive = siblings.filter((t) => t.id !== tabId && !t.discarded);
    if (!alive.length) return { ok: false, error: 'solitaria' };
    alive.sort((a, b) => Math.abs(a.index - tab.index) - Math.abs(b.index - tab.index));
    try {
      await chrome.tabs.update(alive[0].id, { active: true });
    } catch {
      return { ok: false, error: 'switch' };
    }
    await sleep(200); // deja que Chrome asiente el cambio de activa
  }

  // v1.9.3: marca «⏸ » en el título ANTES de pausar (la pestaña pausada
  // se VE pausada en la barra; al reanudar, la recarga la quita sola).
  // v1.9.4: markTitlePaused VERIFICA la marca y reintenta; devuelve false
  // si no se pudo confirmar (página protegida/cargando) — la pausa sigue
  // siendo válida, solo que sin señal visual en la barra.
  const marked = await TCC_PAUSE.markTitlePaused(tabId);

  // v1.9.3: descartes con VERIFICACIÓN real y reintentos escalonados
  const delays = wasActive ? [0, 300, 600] : [0, 300];
  for (let i = 0; i < delays.length; i++) {
    if (delays[i]) await sleep(delays[i]);
    if (await discardVerified(tabId)) {
      flashGlobalBadge('Zz', '#8b5cf6');
      return { ok: true, paused: true, marked };
    }
  }

  // v1.9.5: la pausa NO se confirmó tras los reintentos — se quita la
  // marca «⏸ » antes de devolver el error: sin esto la pestaña seguía
  // viva (y consumiendo RAM) pero CON la marca de pausada en la barra
  // (fallo reportado: «parece que sí estaba pausada, pero no se ahorra
  // RAM»). Si no se pudo poner la marca, esto no hace nada.
  await TCC_PAUSE.unmarkTitlePaused(tabId);

  // No se pudo pausar. Si cambiamos a la vecina para intentarlo,
  // DEVOLVEMOS al usuario a su pestaña (v1.9.3: antes se quedaba
  // «metido» en la vecina sin haber pausado nada).
  if (wasActive) {
    try { await chrome.tabs.update(tabId, { active: true }); } catch { /* ya no existe */ }
  }
  return { ok: false, error: 'discard' };
}

/**
 * Clic derecho sobre una pestaña de la barra (o sobre la página) →
 * «Pausar pestaña» / «Reanudar pestaña en pausa». Delega en
 * pauseTabExplicit con el intent EXPLÍCITO de la opción pulsada
 * (v1.9.3: cada opción hace solo lo que dice, nunca lo contrario);
 * los errores se avisan con badge GLOBAL para que se vean siempre.
 */
async function pauseTabFromMenu(tab, intent = 'pause') {
  if (!tab || typeof tab.id !== 'number' || tab.id < 0) return;
  const res = await pauseTabExplicit(tab.id, intent);
  if (!res.ok) {
    flashGlobalBadge('!', '#ef4444', 1800);
    return;
  }
  if (res.already) {
    // Ya estaba en el estado pedido: se avisa con el badge «YA» (v1.9.4:
    // antes salía «Zz»/«0» y era imposible distinguir «ya estaba en reposo»
    // — p. ej. descargada por el Ahorro de memoria de Chrome, que NO lleva
    // marca ⏸ porque no se puede inyectar en una pestaña sin proceso — de
    // «la acabo de pausar yo»). NO se mueve al usuario de pestaña (v1.9.3:
    // «Pausar» ya no reanuda la pausada — el origen del fallo «no pausa y
    // me mete en ella»).
    flashGlobalBadge('YA', '#f59e0b', 1800);
    return;
  }
  if (res.resumed) {
    flashGlobalBadge('OK', '#22c55e');
    return;
  }
  flashGlobalBadge('Zz', '#8b5cf6');
}

// Pausa automática: alarm cada minuto; lee las prefs en cada tic, así
// que apagar el interruptor en Ajustes surte efecto al momento.
const AUTOPAUSE_ALARM = 'tcc-autopause';

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== AUTOPAUSE_ALARM) return;
  const prefs = await getPrefs();
  if (!prefs.tabManager.autoPause) return;
  await pauseInactiveTabs({ min: prefs.tabManager.autoPauseMin, source: 'auto' });
});

// v1.9.5 — robustez: la alarma se crea en onInstalled (instalación y
// actualizaciones), pero si el perfil la pierde (purga de alarmas tras
// un fallo del navegador, extensión desactivada/reactivada…) la pausa
// automática moría en silencio hasta la siguiente actualización.
// Recrearla en cada arranque es idempotente y cuesta nada.
chrome.runtime.onStartup.addListener(() => {
  try {
    chrome.alarms.create(AUTOPAUSE_ALARM, { periodInMinutes: 1 });
  } catch { /* sin alarms: la pausa automática no estará disponible */ }
});

// ------------------------------------------------------------
// Menú contextual (clic derecho)
// ------------------------------------------------------------

chrome.runtime.onInstalled.addListener(() => {
  // Pausa automática: la alarma vive siempre y comprueba el interruptor
  try {
    chrome.alarms.create(AUTOPAUSE_ALARM, { periodInMinutes: 1 });
  } catch {}
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'tcc-clean-site',
      title: T('Tab Cache Cleaner: limpiar caché de este sitio'),
      contexts: ['page']
    });
    chrome.contextMenus.create({
      id: 'tcc-clean-hard',
      title: T('Tab Cache Cleaner: limpiar caché y recargar en duro'),
      contexts: ['page']
    });
    chrome.contextMenus.create({
      id: 'tcc-reload-all',
      title: T('Tab Cache Cleaner: refrescar todas las pestañas'),
      contexts: ['page', 'action']
    });
    // v1.9.3: «Pausar esta pestaña» vive YA SIEMPRE en el menú de la
    // página (hasta v1.9.2 solo existía como fallback de Chrome<150,
    // así que en Chrome 150+ no había forma de pausar desde dentro de
    // la página). Pausa la pestaña ACTIVA (la que estás viendo):
    // como Chrome nunca descarta la activa, se pasa antes a la vecina
    // y, si la pausa no se confirma, se vuelve a la tuya (v1.9.3).
    try {
      chrome.contextMenus.create({
        id: 'tcc-pause-tab-page',
        title: T('Tab Cache Cleaner: pausar esta pestaña (ahorrar RAM)'),
        contexts: ['page']
      });
    } catch { /* Chrome sin contextMenus: no pasa nada */ }
    // v1.9.3: «Pausar» y «Reanudar» POR SEPARADO en el menú de la pestaña
    // (clic derecho sobre la barra, contexto «tab», Chrome 150+). Hasta
    // v1.9.2 había un único interruptor oculto: sobre una pestaña YA en
    // reposo (descargada por el Ahorro de memoria de Chrome/Brave o por
    // nuestra pausa) «Pausar pestaña» la REANUDABA y te metía dentro de
    // la página — justo lo contrario de lo que pedía el menú. Ahora cada
    // opción hace SOLO lo que dice. En Chrome <150 el contexto «tab» no
    // existe y create lanza EXCEPCIÓN de validación (o marca lastError
    // en el callback): lo cubrimos por las dos vías y queda el menú de
    // la página, que ya se creó encima.
    try {
      chrome.contextMenus.create({
        id: 'tcc-pause-tab',
        title: T('Tab Cache Cleaner: pausar pestaña (ahorrar RAM)'),
        contexts: ['tab']
      }, () => { if (chrome.runtime.lastError) { /* sin «tab»: vale el menú de página */ } });
      chrome.contextMenus.create({
        id: 'tcc-resume-tab',
        title: T('Tab Cache Cleaner: reanudar pestaña en pausa'),
        contexts: ['tab']
      }, () => { if (chrome.runtime.lastError) { /* sin «tab»: no hay reanudar aquí */ } });
    } catch {
      /* Chrome <150: sin contexto «tab»; queda el menú de la página */
    }
    // v1.9: pausa masiva de inactivas al clic derecho sobre el icono
    chrome.contextMenus.create({
      id: 'tcc-pause-inactive',
      title: T('Tab Cache Cleaner: pausar pestañas inactivas (ahorrar RAM)'),
      contexts: ['action']
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'tcc-reload-all') {
    await reloadAllTabs('all');
    return;
  }
  // v1.9.3: pausa/reanudación individual con intent EXPLÍCITO — desde
  // la barra (contexto «tab», Chrome 150+) o desde dentro de la página
  // (la activa; Chrome <150 solo tiene esta) — y pausa masiva del icono
  if (info.menuItemId === 'tcc-pause-tab' || info.menuItemId === 'tcc-pause-tab-page') {
    await pauseTabFromMenu(tab, 'pause');
    return;
  }
  if (info.menuItemId === 'tcc-resume-tab') {
    await pauseTabFromMenu(tab, 'resume');
    return;
  }
  if (info.menuItemId === 'tcc-pause-inactive') {
    // v1.9.1: sin umbral de minutos — como Alt+P y el botón del
    // administrador, pausa TODAS las no exentas al momento
    await pauseInactiveTabs({ source: 'menú contextual' });
    return;
  }
  if (!tab) return;
  const origin = tabOrigin(tab);
  if (!origin) {
    flashBadge(tab.id, '!', '#ef4444');
    return;
  }
  if (info.menuItemId === 'tcc-clean-site') {
    // Respeta el modo inteligente / casillas de la pestaña Atajos,
    // pero el clic derecho sin recarga no fuerza el hard reload
    const quick = await getQuickCleanPrefs();
    await cleanSite({
      origin,
      types: { ...quick.types, hardReload: false },
      tabId: tab.id,
      source: 'menú contextual'
    });
  } else if (info.menuItemId === 'tcc-clean-hard') {
    const quick = await getQuickCleanPrefs();
    await cleanSite({
      origin,
      types: { ...quick.types, hardReload: true },
      tabId: tab.id,
      source: 'menú contextual'
    });
  }
});

// ------------------------------------------------------------
// Atajos de teclado (chrome://extensions/shortcuts)
// ------------------------------------------------------------

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'reload-all-tabs') {
    // El alcance (todas las ventanas / solo la actual) se configura
    // en la pestaña Atajos del centro de control
    const prefs = await getPrefs();
    await reloadAllTabs(prefs.shortcutReloadScope === 'window' ? 'window' : 'all');
    return;
  }
  if (command === 'open-manager') {
    // Administrador de pestañas a pantalla completa (pestaña «Pestañas»)
    chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#pestanas') });
    return;
  }
  if (command === 'pause-inactive-tabs') {
    // v1.9.1: Alt+P pausa TODAS las no exentas, igual que el botón
    // «Pausar las que no uso» del administrador. El umbral de minutos
    // de los ajustes es cosa EXCLUSIVA de la pausa automática: antes,
    // con el umbral por defecto (30 min), pulsar Alt+P no pausaba nada
    // y no daba ninguna señal.
    await pauseInactiveTabs({ source: 'atajo' });
    return;
  }
  if (command === 'clean-active-site') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    const origin = tabOrigin(tab);
    if (!origin) {
      flashBadge(tab.id, '!', '#ef4444');
      return;
    }
    // Modo inteligente o casillas manuales (pestaña Atajos)
    const quick = await getQuickCleanPrefs();
    const res = await cleanSite({
      origin,
      types: { ...quick.types, hardReload: quick.hardReload },
      tabId: tab.id,
      source: 'atajo'
    });
    if (!res.ok) flashBadge(tab.id, '!', '#ef4444');
  }
});

// --------------------------------------------------------------
// «Limpiar al guardar» (v1.8): purga pre-recarga del auto-refresh
// --------------------------------------------------------------

/**
 * Purga la caché del origen (HTTP + Cache Storage, nunca cookies ni
 * datos de sesión ni Service Workers) justo antes de que el
 * auto-refresh recargue la página: la pestaña se reconstruye desde
 * cero, como al guardar en el editor (ciclo HMR).
 * No escribe historial ni estadísticas: son ciclos automáticos.
 */
async function autoCleanOrigin(origin) {
  const settings = await getSettings();
  if (!settings.autoCleanBeforeReload) return { ok: true, cleaned: false };
  const originURL = normalizeOrigin(origin);
  if (!originURL) return { ok: false, cleaned: false, error: 'Origen no válido' };
  try {
    await chrome.browsingData.remove(
      { origins: [originURL] },
      { cache: true, cacheStorage: true }
    );
  } catch (e) {
    return { ok: false, cleaned: false, error: 'Chrome rechazó la purga: ' + (e && e.message ? e.message : e) };
  }
  return { ok: true, cleaned: true, origin: originURL };
}

// --------------------------------------------------------------
// Restablecimiento de fábrica (Configuración → Copia de seguridad)
// --------------------------------------------------------------

async function factoryReset() {
  // 1) Parar todos los auto-refresh y limpiar sus badges
  const cfg = await getAutoConfig();
  for (const id of Object.keys(cfg)) {
    await stopAutoRefresh(Number(id));
  }
  // 2) Borrar todo lo guardado
  await chrome.storage.sync.clear();
  await chrome.storage.local.clear();
  await chrome.storage.session.clear();
  return { ok: true };
}

// ------------------------------------------------------------
// Mensajes desde el popup
// ------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      switch (msg && msg.type) {
        case 'clean':
          sendResponse(await cleanSite(msg));
          break;
        case 'reload-all':
          sendResponse(await reloadAllTabs(msg.scope || 'all'));
          break;
        case 'auto-start':
          sendResponse(await startAutoRefresh(msg.tabId, msg.intervalMs));
          break;
        case 'auto-stop':
          sendResponse(await stopAutoRefresh(msg.tabId));
          break;
        case 'get-auto-config':
          sendResponse({ ok: true, config: await getAutoConfig() });
          break;
        case 'get-auto-list':
          sendResponse(await getAutoList());
          break;
        case 'get-presets':
          sendResponse({ ok: true, presets: await getPresets() });
          break;
        case 'save-preset':
          sendResponse(await savePreset(msg.origin, msg.types));
          break;
        case 'delete-preset':
          sendResponse(await deletePreset(msg.origin));
          break;
        case 'clear-history':
          await chrome.storage.local.set({ [HISTORY_KEY]: [] });
          sendResponse({ ok: true });
          break;
        case 'get-site-stats': // v1.8: estadísticas por sitio
          sendResponse({ ok: true, stats: await getSiteStats() });
          break;
        case 'reset-site-stats':
          await chrome.storage.local.remove(SITE_STATS_KEY);
          sendResponse({ ok: true });
          break;
        case 'auto-clean': // v1.8: purga pre-recarga pedida por el script inyectado
          sendResponse(await autoCleanOrigin(msg.origin));
          break;
        case 'factory-reset':
          sendResponse(await factoryReset());
          break;
        case 'pause-tabs': {
          // Pausa explícita desde el Administrador de pestañas (ids concretos)
          const prefs = await getPrefs();
          const ids = (Array.isArray(msg.tabIds) ? msg.tabIds : [])
            .map(Number).filter((n) => Number.isInteger(n) && n >= 0);
          const r = await TCC_PAUSE.pauseBatch(ids, prefs.tabManager); // v1.9.6
          sendResponse({ ok: true, count: r.done, pausedIds: r.pausedIds });
          break;
        }
        case 'pause-one': // v1.9.1: pausa/reanudación explícita de UNA pestaña (botón ⏸ / ▶)
          // v1.9.3: msg.intent opcional ('pause'|'resume'); sin él, el
          // interruptor 'auto' del Administrador (donde el estado se ve)
          sendResponse(await pauseTabExplicit(Number(msg.tabId),
            msg.intent === 'pause' || msg.intent === 'resume' ? msg.intent : 'auto'));
          break;
        case 'get-pause-last': {
          const stored = await chrome.storage.session.get(PAUSE_LAST_KEY);
          sendResponse({ ok: true, last: stored[PAUSE_LAST_KEY] || null });
          break;
        }
        default:
          sendResponse({ ok: false, error: 'Mensaje desconocido' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: String(e) });
    }
  })();
  return true; // respuesta asíncrona
});
