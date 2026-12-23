// ============================================================
//  Tab Cache Cleaner v1.7 — pause-core.js
//  Lógica pura de pausa de pestañas (chrome.tabs.discard).
//  Compartida por el service worker (importScripts) y por las
//  páginas (popup / centro de control) vía <script>. Sin DOM.
//
//  NUNCA se pausan: la pestaña activa, las que reproducen audio,
//  las ancladas, las ya pausadas (discarded), las que no son webs
//  (chrome://, extensiones…) y los dominios de la lista blanca.
//
//  v1.9.3 — markTitlePaused(): marca «⏸ » el título de la pestaña
//  justo antes de pausarla. Chrome apenas distingue una pestaña en
//  reposo (favicon algo atenuado, mismo título), así que el usuario
//  no VE que se pausó; con la marca se reconoce de un vistazo y al
//  reanudar (la página se recarga) el título vuelve al original.
//
//  v1.9.4 — markTitlePaused() ahora VERIFICA que la marca llegó de
//  verdad (re-lectura del título) y reintenta una vez si se perdió
//  (página cargando, congelada, protegida o que reescribe su título).
//  Devuelve true/false; las pestañas descartadas por el Ahorro de
//  memoria del propio Chrome no admiten inyección y no se pueden
//  marcar (sin proceso no hay dónde escribir el título).
//
//  v1.9.5 — NUEVO unmarkTitlePaused(): QUITA la marca «⏸ » cuando la
//  pausa NO llegó a confirmarse. Hasta ahora la marca se ponía ANTES
//  del descarte y, si Chrome rechazaba el descarte (verificación en
//  falso), la pestaña se quedaba con «⏸ » en la barra mientras seguía
//  corriendo y consumiendo RAM: parecía pausada sin estarlo — justo lo
//  que veía el usuario («parece que sí estaba pausada, pero no se
//  ahorra RAM»). Ahora toda vía de pausa llama a unmarkTitlePaused()
//  en su camino de fracaso y la barra nunca miente.
//
//  v1.9.6 — las pestañas con AUTO-REFRESH activo quedan exentas de las
//  pausas masivas y automáticas (tm.autoRefreshIds, dato de ejecución
//  que NO se guarda en las prefs): antes la pausa automática las
//  descartaba y el temporizador moría en silencio con el badge «AR».
//  NUEVO pauseBatch(): ÚNICA vía de pausa masiva (Alt+P, automática,
//  menú del icono, «Pausar las que no uso», «Pausar sitio»). Marca los
//  títulos EN PARALELO y luego descarta y verifica: con 40 pestañas
//  pasa de ~10 s a ~1 s.
// ============================================================

(function (global) {
  'use strict';

  const DEFAULT_TM = {
    autoPause: false, //  pausa automática de pestañas inactivas ON/OFF
    autoPauseMin: 30, //  minutos de inactividad para pausar automáticamente
    refreshSec: 5, //    intervalo de actualización del administrador (segundos)
    whitelist: [ //      dominios que NUNCA se pausan (incluye subdominios)
      'mail.google.com',
      'calendar.google.com',
      'outlook.live.com',
      'meet.google.com',
      'web.whatsapp.com'
    ]
  };

  /**
   * Mezcla lo guardado en tcc_prefs con los valores por defecto.
   * Siempre devuelve un objeto NUEVO (evita mutar los defaults).
   */
  function mergeTabManager(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const wl = Array.isArray(src.whitelist)
      ? src.whitelist
          .filter((d) => typeof d === 'string' && d.trim())
          .map((d) => d.trim().toLowerCase())
      : DEFAULT_TM.whitelist.slice();
    const min = Number(src.autoPauseMin);
    const sec = Number(src.refreshSec);
    return {
      autoPause: typeof src.autoPause === 'boolean' ? src.autoPause : DEFAULT_TM.autoPause,
      autoPauseMin: min >= 1 && min <= 720 ? Math.round(min) : DEFAULT_TM.autoPauseMin,
      refreshSec: sec >= 3 && sec <= 60 ? Math.round(sec) : DEFAULT_TM.refreshSec,
      whitelist: wl
    };
  }

  /** Hostname en minúsculas de una URL (o '' si no es parseable) */
  function hostOf(url) {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return '';
    }
  }

  /** ¿Es una pestaña web http/https? (chrome://, about:, extensiones → no) */
  function isWeb(tab) {
    return /^https?:/i.test(tab.url || tab.pendingUrl || '');
  }

  /** ¿El host coincide con la lista blanca? (dominio exacto o subdominio) */
  function whitelistMatch(host, whitelist) {
    if (!host) return false;
    return whitelist.some((d) => host === d || host.endsWith('.' + d));
  }

  /**
   * ¿Está exenta esta pestaña de ser pausada?
   * Regla de seguridad duplicada en todos los caminos de pausa:
   * manager, botón general, pausa automática y atajo Alt+P.
   */
  function isExempt(tab, tm) {
    if (!tab || tab.active || tab.audible || tab.pinned || tab.discarded) return true;
    if (!isWeb(tab)) return true;
    if (isAutoRefresh(tab, tm)) return true;
    if (whitelistMatch(hostOf(tab.url), tm.whitelist)) return true;
    return false;
  }

  /** v1.9.6 — ¿Tiene esta pestaña un auto-refresh activo? (tm.autoRefreshIds) */
  function isAutoRefresh(tab, tm) {
    const ids = tm && tm.autoRefreshIds;
    return !!(ids && tab && ids.indexOf(tab.id) !== -1);
  }

  /** v1.9.6 — Ids con auto-refresh activo (chrome.storage.session, clave tcc_auto). */
  async function loadAutoRefreshIds() {
    try {
      const s = await chrome.storage.session.get('tcc_auto');
      return Object.keys(s.tcc_auto || {}).map(Number).filter((n) => !Number.isNaN(n));
    } catch (e) {
      return []; // sin acceso a session: sin exención extra
    }
  }

  /** Descarta y VERIFICA (Chrome puede resolver el discard sin pausar). */
  async function discardVerified(tabId) {
    // v1.11: al descartar, Chrome puede dar un ID NUEVO a la pestaña y el
    // viejo deja de existir: hay que verificar la pestaña que devuelve
    // discard() (antes se preguntaba por la vieja y una pausa correcta se
    // contaba como fallida).
    let id = tabId;
    try {
      const after = await chrome.tabs.discard(tabId);
      if (after && after.discarded) return true;
      if (after && typeof after.id === 'number') id = after.id;
    } catch (e) {
      return false;
    }
    try {
      const fresh = await chrome.tabs.get(id);
      return !!fresh.discarded;
    } catch (e) {
      return false; // se cerró durante la operación
    }
  }

  /**
   * v1.9.6 — Pausa masiva común. Para cada id: re-lee la pestaña y
   * re-chequea las exenciones (el estado pudo cambiar), marca «⏸ » en
   * PARALELO (tandas de 8: cada marca espera 100-400 ms a que el título
   * llegue a la barra, y en serie eso sumaba segundos), descarta con
   * verificación y quita la marca de las que no se pausaron.
   * Devuelve { done, pausedIds }.
   */
  async function pauseBatch(tabIds, tm) {
    const fresh = [];
    for (const id of tabIds) {
      try {
        const t = await chrome.tabs.get(Number(id));
        if (!isExempt(t, tm)) fresh.push(t);
      } catch (e) { /* se cerró */ }
    }
    const CHUNK = 8;
    for (let i = 0; i < fresh.length; i += CHUNK) {
      await Promise.all(fresh.slice(i, i + CHUNK).map((t) => markTitlePaused(t.id)));
    }
    const pausedIds = [];
    const failed = [];
    for (const t of fresh) {
      if (await discardVerified(t.id)) pausedIds.push(t.id);
      else failed.push(t.id);
    }
    // la barra nunca miente: fuera la marca de las que siguen vivas
    await Promise.all(failed.map((id) => unmarkTitlePaused(id)));
    return { done: pausedIds.length, pausedIds };
  }

  /**
   * Clasifica una lista de pestañas: pausables vs exentas (con motivo).
   * Devuelve { pausable: Tab[], exempt: {active, audio, pinned, paused, nonWeb, whitelist} }.
   */
  function decide(tabs, tm) {
    const pausable = [];
    const exempt = { active: 0, audio: 0, pinned: 0, paused: 0, nonWeb: 0, autoRefresh: 0, whitelist: 0 };
    for (const tab of tabs) {
      if (tab.discarded) { exempt.paused++; continue; }
      if (tab.active) { exempt.active++; continue; }
      if (tab.audible) { exempt.audio++; continue; }
      if (tab.pinned) { exempt.pinned++; continue; }
      if (!isWeb(tab)) { exempt.nonWeb++; continue; }
      if (isAutoRefresh(tab, tm)) { exempt.autoRefresh++; continue; }
      if (whitelistMatch(hostOf(tab.url), tm.whitelist)) { exempt.whitelist++; continue; }
      pausable.push(tab);
    }
    return { pausable, exempt };
  }

  /**
   * v1.9.3 — Marca el título de la pestaña con «⏸ » justo antes de
   * pausarla (discard). La marca queda congelada en la barra porque el
   * descarte detiene la página, y desaparece sola al reanudar (la página
   * se recarga y restaura su título). Si la página no admite inyección
   * (interna, Web Store…) se pausa igual, solo que sin marca visual.
   * No toca DOM de la extensión: chrome.scripting serializa la función
   * y la ejecuta en la página objetivo.
   *
   * v1.9.4 — VERIFICADA y con reintento: se relee el título de la
   * pestaña (chrome.tabs.get) y si la marca no llegó (página que aún
   * cargaba, congelada, protegida, o un sitio que reescribe su título
   * justo después) se vuelve a intentar una vez. Hasta v1.9.3 era
   * «dispara y olvida»: la marca se perdía en silencio y la pestaña
   * quedaba pausada SIN señal visible en la barra (era exactamente el
   * «en una 3.ª ya no me salía lo de que está pausada»). Devuelve true
   * si la marca se confirmó (los llamadores antiguos lo ignoran, así
   * que es retrocompatible).
   */
  async function markTitlePaused(tabId) {
    const MARK = '\u23F8 ';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tabId },
          func: () => {
            try {
              const t = document.title || '';
              if (t.indexOf('\u23F8 ') !== 0) document.title = '\u23F8 ' + t;
            } catch (e) { /* sin acceso a title: se queda sin marca */ }
          }
        });
      } catch (e) { /* página no inyectable (interna, protegida…): reintenta por si aún cargaba */ }
      // deja que el título llegue a la barra antes de comprobarlo
      await new Promise((r) => setTimeout(r, attempt === 0 ? 100 : 300));
      try {
        const t = await chrome.tabs.get(tabId);
        if (t && (t.title || '').indexOf(MARK) === 0) return true; // marca visible
        if (t && t.discarded) return false; // ya en reposo: no hay más que hacer
      } catch (e) {
        return false; // la pestaña se cerró mientras tanto
      }
    }
    return false; // no se pudo confirmar la marca (la pausa sigue siendo válida)
  }

  /**
   * v1.9.5 — Quita la marca «⏸ » del título de una pestaña VIVA cuya
   * pausa no llegó a confirmarse (Chrome rechazó el descarte). Es la
   * vuelta atrás de markTitlePaused(): sin ella, una pestaña que no se
   * pudo pausar seguía mostrando «⏸ » en la barra mientras consumía RAM
   * como cualquier pestaña activa (la barra «mentía»). Mejor esfuerzo:
   * si la página no admite inyección tampoco se pudo marcar, así que no
   * hay nada que quitar; devuelve true si la inyección se pudo intentar.
   */
  async function unmarkTitlePaused(tabId) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tabId },
        func: () => {
          try {
            const t = document.title || '';
            if (t.indexOf('\u23F8 ') === 0) document.title = t.slice(2);
          } catch (e) { /* sin acceso a title: no había marca */ }
        }
      });
      return true;
    } catch (e) {
      return false; // página no inyectable: sin marca previa que quitar
    }
  }

  global.TCC_PAUSE = {
    DEFAULT_TM,
    mergeTabManager,
    hostOf,
    isWeb,
    whitelistMatch,
    isExempt,
    decide,
    markTitlePaused,
    unmarkTitlePaused,
    isAutoRefresh,
    loadAutoRefreshIds,
    discardVerified,
    pauseBatch
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
