// ============================================================
//  Tab Cache Cleaner v1.7 — tabs-manager.js
//  Administrador de pestañas compartido por el popup (compacto)
//  y el Centro de control (pestaña «Pestañas»).
//
//  v1.9.1 — pausa individual unificada: el botón de cada fila y el menú
//  contextual usan la MISMA lógica (mensaje 'pause-one' al service
//  worker), así que la pestaña ACTIVA también se pausa (se pasa a la
//  vecina), ancladas/sonoras/lista blanca se pausan si lo pides a mano,
//  y reanudar = activación nativa (conserva el punto de lectura).
//
//  v1.9.2 — pulido: el orden «Más tiempo sin usar» estaba INVERTIDO
//  (ponía primero las recién usadas), «Cerrar duplicadas» podía cerrar
//  la pestaña que estabas viendo (ahora la activa se conserva), el toast
//  de Alt+P distinguía mal la fuente y reanudar tiene reintento directo
//  si el service worker no responde. NUEVO: botón «Reanudar todas» que
//  despierta de golpe todas las pausadas (restauración nativa).
//
//  v1.9.3 — «Pausar las que no uso» marca cada pestaña con «⏸ » en la
//  barra (TCC_PAUSE.markTitlePaused, antes del descarte) y VERIFICA la
//  pausa de verdad (re-lectura de tab.discarded): Chrome puede resolver
//  el discard sin pausar, y ahora eso no cuenta como pausada ni suma
//  RAM «liberada» que no se liberó.
//
//  v1.9.4 — RAM honesta: una pestaña pausada (descartada) NO tiene
//  proceso propio, así que ya no se le muestra «≈ 10 MB» (hacía creer
//  que seguía consumiendo: el Administrador de tareas de Chrome apenas
//  la lista) sino «en reposo», con barra a 0 y sin sumar al total; el
//  resumen añade «· N en pausa». La marca ⏸ ahora se VERIFICA y se
//  reintenta (pause-core), y el toast avisa si no se pudo poner.
//
//  v1.9.5 — ahorro REAL y visible: (1) NUEVO botón «Pausar sitio» en la
//  vista agrupada por dominio: Chrome suele compartir UN proceso entre
//  las pestañas de un mismo sitio, así que pausar 1 de 3 no libera nada
//  en el Administrador de tareas — el proceso (y su RAM) solo se va al
//  pausarlas TODAS; el botón lo hace de un clic (mensaje 'pause-tabs').
//  (2) El subtotal por dominio ya no cuenta 10 MB «de mentira» por cada
//  pausada (cuentan 0, como en el total). (3) La marca ⏸ se QUITA si la
//  pausa falla (unmarkTitlePaused): una pestaña que parece pausada pero
//  sigue viva es la razón nº 1 de «no se ahorra RAM». (4) Toasts y nota
//  ahora explican que las cifras son estimadas y dónde mirar el ahorro
//  real (fila del sitio en el Administrador de tareas, no el total).
//  Además la sonda de RAM deja de pinchar TODAS las pestañas cada 5 s
//  (cada inyección despierta su renderer y retrasa el congelado / Ahorro
//  de memoria del navegador): se re-sondea cada pestaña como máximo cada
//  30 s, al montar la vista, al pulsar ↻ o al cambiar su estado pausa↔viva.
//
//  API: TCCManager.ensure(rootEl, { toast }) · TCCManager.destroy()
//
//  Cómo se mide la RAM (detección de funcionalidad, sin inventar APIs):
//  1) Si chrome.processes existe (solo canal Dev) se usa su memoria
//     privada de procesos renderer y se marca como "real".
//  2) En Chrome estable NO se puede leer la RAM exacta por pestaña:
//     se inyecta una sonda (chrome.scripting) que lee
//     performance.memory.usedJSHeapSize y se combina con heurísticas
//     (tipo de sitio, audio). SIEMPRE se muestra como aproximada.
//  3) El Administrador de tareas de Chrome (Mayús+Esc) da el dato real.
//
//  La actualización periódica SOLO está activa mientras el componente
//  está montado (popup abierto / pestaña «Pestañas» visible): el
//  intervalo se crea en ensure() y se destruye en destroy().
// ============================================================

(function (global) {
  'use strict';

  const P = global.TCC_PAUSE;
  if (!P) {
    if (global.console && global.console.error) {
      global.console.error('tabs-manager: falta pause-core.js (cárgalo antes)');
    }
    return;
  }

  const PREFS_KEY = 'tcc_prefs';
  const PAUSE_LAST_KEY = 'tcc_pause_last';

  // ------------------------------------------------------------
  // Estado: una única instancia montada a la vez
  // ------------------------------------------------------------
  let inst = null;

  const SORTS = [
    ['ram-desc', 'Más RAM'],
    ['ram-asc', 'Menos RAM'],
    ['idle-desc', 'Más tiempo sin usar'],
    ['domain', 'Dominio (A\u2013Z)'],
    ['title', 'Título (A\u2013Z)']
  ];

  // ------------------------------------------------------------
  // Datos: pestañas + estimación de RAM
  // ------------------------------------------------------------

  // v1.9.4 — sondas con caducidad: { tabId -> { t, bytes, discarded } }.
  // Ver collect(): evita re-pinchar cada pestaña en cada ciclo.
  const heapCache = new Map();
  const HEAP_TTL_MS = 30000;

  async function loadTabManagerPrefs() {
    const stored = await chrome.storage.sync.get(PREFS_KEY);
    const raw = (stored[PREFS_KEY] || {}).tabManager;
    const tm = P.mergeTabManager(raw);
    // v1.9.6: las de auto-refresh no cuentan como pausables (dato de ejecución)
    tm.autoRefreshIds = await P.loadAutoRefreshIds();
    return tm;
  }

  /** ¿Canal Dev con chrome.processes? (Chrome estable no lo tiene) */
  function processesAvailable() {
    return typeof chrome !== 'undefined' && !!chrome.processes &&
      typeof chrome.processes.getProcessInfo === 'function';
  }

  /**
   * RAM real por pestaña vía chrome.processes (solo Dev).
   * Devuelve { [tabId]: MB } o null si no está disponible / no se puede mapear.
   */
  async function processRAMByTab() {
    try {
      const procs = await chrome.processes.getProcessInfo([], false);
      const map = {};
      for (const p of Object.values(procs || {})) {
        if (p && p.type === 'renderer' && Array.isArray(p.tabs)) {
          const mb = typeof p.privateMemory === 'number'
            ? Math.max(1, Math.round(p.privateMemory / 1048576))
            : null;
          for (const tid of p.tabs) if (map[tid] == null) map[tid] = mb;
        }
      }
      return Object.keys(map).length ? map : null;
    } catch {
      return null;
    }
  }

  /**
   * Sonda de estimación: lee performance.memory.usedJSHeapSize en cada
   * pestaña web (no funciona ni hace falta en pausadas/páginas internas).
   * Devuelve { [tabId]: bytes | null }.
   */
  async function probeHeaps(tabIds) {
    const out = {};
    await Promise.all(tabIds.map(async (id) => {
      try {
        const res = await chrome.scripting.executeScript({
          target: { tabId: id },
          func: () => {
            try {
              return (window.performance && window.performance.memory &&
                window.performance.memory.usedJSHeapSize) || null;
            } catch (e) {
              return null;
            }
          }
        });
        const v = res && res[0] && res[0].result;
        out[id] = typeof v === 'number' && v > 0 ? v : null;
      } catch {
        out[id] = null; // chrome://, Web Store, file:// sin permiso…
      }
    }));
    return out;
  }

  // Heurísticas por tipo de sitio (se suman a la base)
  const RE_VIDEO = /(^|\.)(youtube|twitch|netflix|primevideo|disneyplus|vimeo|dailymotion|rtve)\.(com|es|it)$/;
  const RE_APPS = /(^|\.)(docs\.google|notion|figma|miro|office|slack)\.(com|so)$|(^|\.)teams\.microsoft\.com$/;
  const RE_SOCIAL = /(^|\.)(twitter|x|facebook|instagram|linkedin|reddit)\.com$/;

  /**
   * Estimación de memoria de una pestaña en MB (valores aproximados).
   * heapBytes: usedJSHeapSize de la sonda (puede ser null).
   */
  function estimateMB(tab, heapBytes) {
    // v1.9.5: una pausada no tiene proceso → 0 en TODOS los sumatorios
    // (total, subtotales por dominio, orden por RAM). Hasta v1.9.4
    // devolvía 10 y el subtotal agrupado las sumaba: un sitio con todas
    // sus pestañas en reposo seguía mostrando «≈ 20 MB».
    if (tab.discarded) return 0;
    let mb = 55; //                base del navegador por pestaña
    if (typeof heapBytes === 'number' && heapBytes > 0) {
      mb += (heapBytes / 1048576) * 2.2; // heap JS + overhead del renderer
    } else {
      mb += 35; // sin dato de sonda: pestaña típica
    }
    const host = P.hostOf(tab.url);
    if (RE_VIDEO.test(host)) mb += 90; //      vídeo: buffers grandes
    else if (RE_APPS.test(host)) mb += 55; //  apps: docs, diseño, ofimática
    else if (RE_SOCIAL.test(host)) mb += 40; // social: feeds infinitos
    if (tab.audible) mb += 30; //              audio activo
    return Math.max(25, Math.min(2500, Math.round(mb)));
  }

  /** Reúne pestañas de todas las ventanas + RAM + prefs de tabManager */
  async function collect(force = false) {
    const [tabs, tm] = await Promise.all([
      chrome.tabs.query({}),
      loadTabManagerPrefs()
    ]);

    let exact = false;
    let procMap = null;
    if (processesAvailable()) {
      procMap = await processRAMByTab();
      exact = !!procMap;
    }

    // v1.9.4 — caché de sondas: la RAM estimada se re-sondea como mucho
    // cada 30 s por pestaña (y siempre al montar la vista, al pulsar ↻ o
    // cuando pasa de pausada a viva). Antes se pinchaban TODAS las webs
    // en cada ciclo de 5 s: cada inyección despierta el renderer de su
    // pestaña y retrasa el congelado / Ahorro de memoria del propio
    // navegador — justo lo contrario de lo que quiere esta extensión.
    const heaps = {};
    const probeIds = [];
    if (!exact) {
      const now = Date.now();
      for (const t of tabs) {
        if (!P.isWeb(t)) continue;
        const c = heapCache.get(t.id);
        if (t.discarded) {
          if (c) c.discarded = true; // al reanudarla se re-sondará
          continue;
        }
        if (force || !c || now - c.t >= HEAP_TTL_MS || c.discarded) {
          probeIds.push(t.id);
        } else {
          heaps[t.id] = c.bytes;
        }
      }
      const fresh = await probeHeaps(probeIds);
      const stamp = Date.now();
      for (const id of probeIds) {
        heaps[id] = fresh[id];
        heapCache.set(id, { t: stamp, bytes: fresh[id], discarded: false });
      }
      // poda la caché de pestañas ya cerradas
      const alive = new Set(tabs.map((t) => t.id));
      for (const id of heapCache.keys()) {
        if (!alive.has(id)) heapCache.delete(id);
      }
    }

    const ramMap = new Map();
    for (const t of tabs) {
      if (exact) {
        const real = procMap[t.id];
        ramMap.set(t.id, typeof real === 'number' ? real : estimateMB(t, null));
      } else {
        ramMap.set(t.id, estimateMB(t, heaps[t.id]));
      }
    }
    return { tabs, ramMap, exact, tm };
  }

  // ------------------------------------------------------------
  // Utilidades de formato
  // ------------------------------------------------------------

  function fmtMB(mb) {
    if (mb >= 1024) return (mb / 1024).toFixed(1).replace('.', TCC_I18N.lang === 'es' ? ',' : '.') + ' GB';
    return String(Math.round(mb)) + ' MB';
  }

  function fmtIdle(ms) {
    if (!ms || ms < 60000) return 'ahora';
    const min = Math.floor(ms / 60000);
    if (min < 60) return 'hace ' + min + ' min';
    const h = Math.floor(min / 60);
    if (h < 24) return 'hace ' + h + ' h';
    return 'hace ' + Math.floor(h / 24) + ' d';
  }

  function hostOf2(url) { return P.hostOf(url) || (url || '').slice(0, 40); }

  // ------------------------------------------------------------
  // Construcción del UI (una vez) + re-render por partes
  // ------------------------------------------------------------

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = T(text); // v1.11: idioma
    return n;
  }

  /** Como el(), pero para datos ajenos (títulos, dominios): sin traducir */
  function elRaw(tag, cls, text) {
    const n = el(tag, cls);
    n.textContent = text;
    return n;
  }

  function buildSkeleton() {
    const root = inst.root;
    root.textContent = '';

    // Resumen
    const sum = el('div', 'tm-summary');
    inst.uiSumTabs = el('div', 'tm-stat');
    inst.uiSumRam = el('div', 'tm-stat');
    inst.uiSumFree = el('div', 'tm-stat free');
    sum.append(inst.uiSumTabs, inst.uiSumRam, inst.uiSumFree);

    // Herramientas: buscador + orden
    const t1 = el('div', 'tm-tools-row');
    inst.uiSearch = el('input', 'tm-search');
    inst.uiSearch.type = 'search';
    inst.uiSearch.placeholder = T('Buscar por título, dominio o URL…');
    inst.uiSort = el('select', 'tm-sort');
    for (const [val, label] of SORTS) {
      const opt = el('option', null, label);
      opt.value = val;
      inst.uiSort.appendChild(opt);
    }
    t1.append(inst.uiSearch, inst.uiSort);

    // Filtros rápidos + agrupar + refrescar
    const t2 = el('div', 'tm-tools-row');
    inst.uiChAudio = el('button', 'tm-chip', 'Con audio');
    inst.uiChPaused = el('button', 'tm-chip', 'Pausadas');
    inst.uiChDup = el('button', 'tm-chip', 'Duplicadas');
    inst.uiChGroup = el('button', 'tm-chip', 'Agrupar por dominio');
    for (const b of [inst.uiChAudio, inst.uiChPaused, inst.uiChDup, inst.uiChGroup]) {
      b.type = 'button';
      b.addEventListener('click', () => {
        b.classList.toggle('on');
        renderList();
      });
    }
    inst.uiRefresh = el('button', 'tm-chip ghost', '\u21bb Actualizar');
    inst.uiRefresh.type = 'button';
    inst.uiRefresh.title = T('Vuelve a preguntar la RAM de cada pestaña (sonda completa, ignora la caché de 30 s)');
    inst.uiRefresh.addEventListener('click', () => refresh(true));
    t2.append(inst.uiChAudio, inst.uiChPaused, inst.uiChDup, inst.uiChGroup, inst.uiRefresh);

    // Acciones generales
    const t3 = el('div', 'tm-actions');
    inst.uiBtnPauseAll = el('button', 'tm-btn primary', 'Pausar las que no uso');
    inst.uiBtnPauseAll.type = 'button';
    inst.uiBtnPauseAll.title = T('Pausa (discard) todas las pestañas pausables: nunca la activa, ' +
      'las con audio, las ancladas ni las de la lista blanca');
    inst.uiBtnPauseAll.addEventListener('click', () => pauseUnused());
    // v1.9.2: reanudar de golpe TODAS las pausadas (complemento de Alt+P
    // y de «Pausar las que no uso»: sin esto, toca despertarlas de una en una)
    inst.uiBtnResumeAll = el('button', 'tm-btn', 'Reanudar todas');
    inst.uiBtnResumeAll.type = 'button';
    inst.uiBtnResumeAll.title = T('Despierta todas las pestañas pausadas tal como estaban ' +
      '(restauración nativa, conserva el punto de lectura)');
    inst.uiBtnResumeAll.addEventListener('click', () => resumeAll());
    inst.uiBtnDupes = el('button', 'tm-btn', 'Cerrar duplicadas');
    inst.uiBtnDupes.type = 'button';
    inst.uiBtnDupes.addEventListener('click', () => closeDupes());
    inst.uiFmt = el('select', 'tm-fmt');
    const oTxt = el('option', null, '.txt');
    oTxt.value = 'txt';
    const oMd = el('option', null, '.md');
    oMd.value = 'md';
    inst.uiFmt.append(oTxt, oMd);
    inst.uiBtnCopy = el('button', 'tm-btn small', 'Copiar lista');
    inst.uiBtnCopy.type = 'button';
    inst.uiBtnCopy.addEventListener('click', () => exportList('copy'));
    inst.uiBtnDl = el('button', 'tm-btn small', 'Descargar');
    inst.uiBtnDl.type = 'button';
    inst.uiBtnDl.addEventListener('click', () => exportList('download'));
    t3.append(inst.uiBtnPauseAll, inst.uiBtnResumeAll, inst.uiBtnDupes, inst.uiFmt, inst.uiBtnCopy, inst.uiBtnDl);

    // Lista
    inst.uiList = el('ul', 'tm-list');

    // Nota de aproximación (SIEMPRE visible; Shift+Esc = dato real)
    inst.uiNote = el('div', 'tm-note');

    const searchTimer = { t: null };
    inst.uiSearch.addEventListener('input', () => {
      clearTimeout(searchTimer.t);
      searchTimer.t = setTimeout(() => {
        if (inst) {
          inst.query = inst.uiSearch.value.trim().toLowerCase();
          renderList();
        }
      }, 140);
    });
    inst.uiSort.value = inst.sort;
    inst.uiSort.addEventListener('change', () => {
      if (inst) {
        inst.sort = inst.uiSort.value;
        renderList();
      }
    });

    root.append(sum, t1, t2, t3, inst.uiList, inst.uiNote);
  }

  // ------------------------------------------------------------
  // Render: resumen, acciones y lista
  // ------------------------------------------------------------

  function visibleTabs() {
    const now = Date.now();
    const dupSet = inst.dupSet || new Set();
    const q = inst.query;
    const fAudio = inst.uiChAudio.classList.contains('on');
    const fPaused = inst.uiChPaused.classList.contains('on');
    const fDup = inst.uiChDup.classList.contains('on');

    let list = inst.tabs.filter((t) => {
      if (fAudio && !t.audible) return false;
      if (fPaused && !t.discarded) return false;
      if (fDup && !dupSet.has(t.id)) return false;
      if (!q) return true;
      const hay = ((t.title || '') + ' ' + (t.url || '')).toLowerCase();
      return hay.includes(q);
    });

    const cmp = {
      'ram-desc': (a, b) => (inst.ramMap.get(b.id) || 0) - (inst.ramMap.get(a.id) || 0),
      'ram-asc': (a, b) => (inst.ramMap.get(a.id) || 0) - (inst.ramMap.get(b.id) || 0),
      // v1.9.2: antes restaba al revés y «Más tiempo sin usar» ponía
      // PRIMERO las recién usadas — ahora las más viejas van arriba
      // (lastAccessed menor = más tiempo sin usar; empate: la más reciente primero).
      'idle-desc': (a, b) => (a.lastAccessed || 0) - (b.lastAccessed || 0),
      'domain': (a, b) => hostOf2(a.url).localeCompare(hostOf2(b.url)) ||
        (a.title || '').localeCompare(b.title || ''),
      'title': (a, b) => (a.title || '').localeCompare(b.title || '')
    }[inst.sort] || (() => 0);

    list = list.slice().sort(cmp);
    return { list, now };
  }

  function computeDupSet() {
    const byUrl = new Map();
    for (const t of inst.tabs) {
      const u = (t.url || '').trim();
      if (!u || !P.isWeb(t)) continue;
      if (!byUrl.has(u)) byUrl.set(u, []);
      byUrl.get(u).push(t);
    }
    const dupIds = new Set();
    let groups = 0;
    for (const arr of byUrl.values()) {
      if (arr.length > 1) {
        groups++;
        for (const t of arr) dupIds.add(t.id);
      }
    }
    inst.dupSet = dupIds;
    inst.dupGroups = groups;
    // pestañas que se cerrarían: todas menos la más reciente de cada grupo
    let closable = 0;
    for (const arr of byUrl.values()) {
      if (arr.length > 1) {
        arr.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
        closable += arr.length - 1;
      }
    }
    inst.dupClosable = closable;
  }

  function renderSummary() {
    const now = Date.now();
    // v1.9.4: las pausadas no tienen proceso propio — cuentan 0 en el
    // total. Antes sumaban 10 MB «de mentira» y daba la impresión de que
    // seguían consumiendo RAM (el Administrador de tareas de Chrome ni
    // las lista: eso era exactamente lo que veía el usuario).
    const total = inst.tabs.reduce((s, t) =>
      s + (t.discarded ? 0 : (inst.ramMap.get(t.id) || 0)), 0);
    const dec = P.decide(inst.tabs, inst.tm);
    const freeable = dec.pausable.reduce((s, t) => s + (inst.ramMap.get(t.id) || 0), 0);
    const pausedCount = inst.tabs.filter((t) => t.discarded).length;

    inst.uiSumTabs.textContent = '';
    inst.uiSumRam.textContent = '';
    inst.uiSumFree.textContent = '';
    inst.uiSumTabs.append(
      el('b', null, String(inst.tabs.length)),
      // v1.9.4: el recuento de pausadas, a la vista de un vistazo
      el('span', null, 'pestañas' + (pausedCount ? ' \u00b7 ' + pausedCount + ' en pausa' : ''))
    );
    inst.uiSumRam.append(
      el('b', null, (inst.exact ? '' : '\u2248 ') + fmtMB(total)),
      el('span', null, inst.exact ? 'en RAM (real)' : 'en RAM (estimada)')
    );
    inst.uiSumFree.append(
      el('b', null, '\u2248 ' + fmtMB(freeable)),
      el('span', null, 'liberables al pausar')
    );
    // v1.9.5: el «liberable» es la cifra que más confunde si se compara
    // con el Administrador de tareas — el tooltip explica la realidad de
    // los procesos compartidos y dónde mirar el ahorro de verdad.
    inst.uiSumFree.title = T('Estimaci\u00f3n al pausar todas las pausables. OJO: Chrome suele compartir ' +
      'UN proceso entre las pesta\u00f1as de un mismo sitio, y la RAM de ese proceso ' +
      'solo se libera al pausarlas TODAS (\u00abPausar sitio\u00bb en la vista agrupada). ' +
      'Mira la fila del sitio en el Administrador de tareas (May\u00fas+Esc), no el total.');

    inst.uiBtnPauseAll.textContent = T('Pausar las que no uso (' + dec.pausable.length + ')');
    inst.uiBtnPauseAll.disabled = !dec.pausable.length;
    // v1.9.2: el botón «Reanudar todas» refleja cuántas hay pausadas
    inst.uiBtnResumeAll.textContent = T('Reanudar todas (' + pausedCount + ')');
    inst.uiBtnResumeAll.disabled = !pausedCount;
    inst.uiBtnDupes.textContent = T(inst.dupClosable
      ? 'Cerrar duplicadas (' + inst.dupClosable + ')'
      : 'Cerrar duplicadas');
    inst.uiBtnDupes.disabled = !inst.dupClosable;

    // Nota de aproximación con aviso del dato real
    inst.uiNote.textContent = '';
    const strong = el('b', null, inst.exact
      ? 'Memoria real por proceso (chrome.processes, canal Dev).'
      : 'Memoria estimada: Chrome estable no permite leer la RAM exacta por pestaña.');
    inst.uiNote.append(
      strong,
      el('span', null,
        ' Las pausadas figuran \u00aben reposo\u00bb: sin proceso propio, cuentan 0 en el total. ' +
        'Dato real: abre el Administrador de tareas de Chrome con May\u00fas+Esc. ' +
        // v1.9.5: la clave del «no se ahorra RAM» — procesos compartidos
        'Chrome suele compartir UN proceso entre las pesta\u00f1as de un mismo sitio: ' +
        'su RAM solo se libera al pausarlas todas (\u00abPausar sitio\u00bb en la vista agrupada) ' +
        'y conviene mirar la fila del sitio, no el total. ' +
        'La lista se refresca cada ' + inst.tm.refreshSec + ' s y la RAM de cada pestaña ' +
        'se re-sondea como m\u00e1ximo cada 30 s (as\u00ed el gestor no despierta las pesta\u00f1as ' +
        'que est\u00e1n dormidas) mientras esta vista est\u00e1 abierta.')
    );
  }

  function buildBadges(tab) {
    const wrap = el('span', 'tm-badges');
    if (tab.active) wrap.append(el('i', 'tm-badge b-active', 'activa'));
    if (tab.audible) wrap.append(el('i', 'tm-badge b-audio', 'audio'));
    if (tab.pinned) wrap.append(el('i', 'tm-badge b-pin', 'anclada'));
    if (tab.discarded) wrap.append(el('i', 'tm-badge b-paused', 'pausada'));
    if (inst.dupSet && inst.dupSet.has(tab.id)) {
      wrap.append(el('i', 'tm-badge b-dup', 'duplicada'));
    }
    return wrap.childNodes.length ? wrap : null;
  }

  function buildRow(tab, now) {
    const li = el('li', 'tm-row' + (tab.discarded ? ' is-paused' : '') +
      (tab.active ? ' is-active' : ''));

    // Favicon con fallback de letra
    const fav = el('span', 'tm-fav' + (tab.discarded ? ' dim' : ''));
    if (tab.favIconUrl) {
      const img = el('img');
      img.src = tab.favIconUrl;
      img.alt = '';
      img.addEventListener('error', () => {
        fav.textContent = (hostOf2(tab.url)[0] || '?').toUpperCase();
        fav.classList.add('letter');
      });
      fav.appendChild(img);
    } else {
      fav.textContent = (hostOf2(tab.url)[0] || '?').toUpperCase();
      fav.classList.add('letter');
    }

    // Título + dominio + estado
    const main = el('div', 'tm-main');
    const title = elRaw('span', 'tm-title', (tab.title || tab.url || T('Sin título')).slice(0, 72));
    if (tab.discarded) title.classList.add('dim');
    const sub = el('span', 'tm-sub');
    const host = elRaw('span', 'tm-host', hostOf2(tab.url));
    sub.appendChild(host);
    const badges = buildBadges(tab);
    if (badges) sub.appendChild(badges);
    const idle = el('span', 'tm-idle', fmtIdle(now - (tab.lastAccessed || 0)));
    sub.appendChild(idle);
    main.append(title, sub);

    // RAM + barra de proporción
    const mb = inst.ramMap.get(tab.id) || 0;
    const pct = Math.max(4, Math.min(100, Math.round((mb / (inst.maxMb || 1)) * 100)));
    const ram = el('span', 'tm-ram');
    const mbEl = el('span', 'tm-mb');
    const bar = el('span', 'tm-bar');
    const fill = el('span', 'tm-bar-fill');
    if (tab.discarded) {
      // v1.9.4 — «en reposo»: una pestaña descartada no tiene proceso
      // propio y el Administrador de tareas de Chrome apenas la lista.
      // Mostrarle «≈ 10 MB» (como hasta v1.9.3) hacía creer que seguía
      // consumiendo RAM cuando en realidad está descargada del todo.
      mbEl.textContent = T('en reposo');
      mbEl.classList.add('rest');
      fill.style.width = '0%';
      fill.classList.add('low');
      ram.title = T('En pausa: sin proceso propio, apenas ocupa RAM ' +
        '(no aparece en el Administrador de tareas de Chrome, May\u00fas+Esc)');
    } else {
      mbEl.textContent = (inst.exact ? '' : '\u2248 ') + fmtMB(mb);
      fill.style.width = pct + '%';
    }
    bar.appendChild(fill);
    ram.append(mbEl, bar);
    // v1.9.4: tooltip de fila con RAM y estado (antes solo URL + tiempo)
    main.title = (tab.url || '') + ' — ' +
      (tab.discarded
        ? T('en pausa (sin proceso propio)')
        : (inst.exact ? '' : '\u2248 ') + fmtMB(mb) + T(' en RAM')) +
      ' — ' + T(fmtIdle(now - (tab.lastAccessed || 0))) + (TCC_I18N.lang === 'es' ? ' sin usar' : '');

    // Acciones: pausar/reanudar + cerrar
    const acts = el('span', 'tm-acts');
    const bPause = el('button', 'tm-row-btn');
    bPause.type = 'button';
    if (tab.discarded) {
      bPause.textContent = '\u25B6';
      bPause.title = T('Reanudar: abre la pestaña y la recupera tal como estaba (conserva el punto de lectura)');
      bPause.classList.add('resume');
      bPause.addEventListener('click', (ev) => {
        ev.stopPropagation();
        resumeTab(tab.id);
      });
    } else {
      const reason = pauseBlockReason(tab);
      bPause.textContent = '\u23F8';
      bPause.title = T(reason || pauseHint(tab));
      bPause.classList.add('pause');
      // v1.9.1: solo las no-webs quedan bloqueadas de verdad; lo demás
      // (activa, audio, anclada, lista blanca) es pausa explícita
      if (reason) bPause.disabled = true;
      bPause.addEventListener('click', (ev) => {
        ev.stopPropagation();
        pauseTab(tab.id);
      });
    }
    const bClose = el('button', 'tm-row-btn close', '\u2715');
    bClose.type = 'button';
    bClose.title = T('Cerrar esta pestaña');
    bClose.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeTab(tab.id);
    });
    acts.append(bPause, bClose);

    li.append(fav, main, ram, acts);
    li.addEventListener('click', () => activateTab(tab.id));
    return li;
  }

  /**
   * ¿Por qué no se puede pausar esta fila? (null = se puede).
   * v1.9.1: la pausa de una fila es EXPLÍCITA, como la del menú
   * contextual, así que ancladas, con audio, en lista blanca e incluso
   * la ACTIVA se pueden pausar (la activa pasa solita a la vecina).
   * Solo las páginas internas (chrome://…) no se pueden pausar jamás.
   */
  function pauseBlockReason(tab) {
    if (tab.discarded) return 'Ya está pausada'; // (el botón ya muestra ▶)
    if (!P.isWeb(tab)) return 'No es una web (página interna del navegador)';
    return null;
  }

  /** Nota informativa del botón ⏸ (no bloquea nada) */
  function pauseHint(tab) {
    if (tab.active) {
      return 'Pausar: es la pestaña activa, así que se pasará a la vecina automáticamente';
    }
    if (tab.audible) return 'Pausar: está reproduciendo audio y se quedará en silencio';
    if (tab.pinned) return 'Pausar aunque esté anclada (acción explícita)';
    if (P.whitelistMatch(P.hostOf(tab.url), inst.tm.whitelist)) {
      return 'Pausar aunque esté en la lista blanca (acción explícita)';
    }
    return 'Pausar: descarga la pestaña de la RAM, sigue en la barra';
  }

  function renderList() {
    const { list, now } = visibleTabs();
    inst.maxMb = Math.max(60, ...list.map((t) => inst.ramMap.get(t.id) || 0));

    inst.uiList.textContent = '';
    if (!list.length) {
      const li = el('li', 'tm-empty',
        'Ninguna pestaña coincide con el buscador o los filtros activos.');
      inst.uiList.appendChild(li);
      return;
    }

    const groupOn = inst.uiChGroup.classList.contains('on');
    if (!groupOn) {
      for (const t of list) inst.uiList.appendChild(buildRow(t, now));
      return;
    }

    // Agrupado por dominio (con subtotal)
    const groups = new Map();
    for (const t of list) {
      const h = hostOf2(t.url) || T('(sin dominio)');
      if (!groups.has(h)) groups.set(h, []);
      groups.get(h).push(t);
    }
    const sorted = [...groups.entries()].sort((a, b) =>
      a[0].localeCompare(b[0]));
    for (const [host, tabs] of sorted) {
      // v1.9.5: las pausadas no tienen proceso → 0 en el subtotal (hasta
      // v1.9.4 sumaban 10 MB «de mentira» cada una: un sitio con todo en
      // reposo seguía mostrando «≈ 20 MB»)
      const pausedHere = tabs.filter((t) => t.discarded).length;
      const sub = tabs.reduce((s, t) => s + (t.discarded ? 0 : (inst.ramMap.get(t.id) || 0)), 0);
      const head = el('li', 'tm-group-head');
      head.append(
        elRaw('b', null, host),
        el('span', null, tabs.length + (tabs.length === 1 ? ' pestaña' : ' pestañas') +
          (pausedHere ? ' (' + pausedHere + ' en pausa)' : '') + ' · ' +
          (inst.exact ? '' : '\u2248 ') + fmtMB(sub))
      );
      // v1.9.5 — «Pausar sitio»: Chrome suele compartir UN proceso entre
      // las pestañas de un mismo sitio; pausarlas TODAS de un clic es la
      // única forma de que el Administrador de tareas muestre el ahorro
      // real del sitio (pausar 1 de 3 no libera el proceso compartido).
      const decG = P.decide(tabs, inst.tm);
      if (decG.pausable.length) {
        const btn = el('button', 'tm-group-btn',
          '\u23F8 Pausar sitio (' + decG.pausable.length + ')');
        btn.type = 'button';
        btn.title = T('Pausa las ' + decG.pausable.length +
          ' pestañas pausables de este dominio: las de un mismo sitio suelen ' +
          'compartir proceso en Chrome y su RAM solo se libera al pausarlas TODAS. ' +
          'Nunca toca la activa, las con audio, las ancladas ni la lista blanca.');
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          pauseSite(host, tabs);
        });
        head.append(btn);
      }
      inst.uiList.appendChild(head);
      for (const t of tabs) inst.uiList.appendChild(buildRow(t, now));
    }
  }

  // ------------------------------------------------------------
  // Acciones
  // ------------------------------------------------------------

  async function activateTab(tabId) {
    try {
      const tab = await chrome.tabs.get(tabId);
      await chrome.tabs.update(tabId, { active: true });
      if (tab && tab.windowId != null) {
        await chrome.windows.update(tab.windowId, { focused: true });
      }
    } catch {
      if (inst && inst.opts.toast) inst.opts.toast('No se pudo ir a esa pestaña', 'err');
    }
  }

  async function closeTab(tabId) {
    try {
      await chrome.tabs.remove(tabId);
      await refresh();
    } catch {
      /* la pestaña pudo cerrarse ya */
      await refresh();
    }
  }

  /** Texto de error amable según el código del service worker */
  function pauseErrText(code) {
    switch (code) {
      case 'closed': return 'La pestaña ya no existe';
      case 'nonweb': return 'No es una web: no se puede pausar';
      case 'solitaria': return 'Es la única pestaña viva de su ventana: no se puede pausar';
      case 'switch': return 'No se pudo pasar a la pestaña vecina';
      case 'resume': return 'No se pudo reanudar la pestaña';
      default: return 'Chrome no permitió pausar esa pestaña';
    }
  }

  /**
   * Pausa UNA pestaña (acción explícita). La lógica vive en el service
   * worker (pauseTabExplicit, mensaje 'pause-one') para que este botón
   * y el menú contextual se comporten IGUAL (v1.9.1): la activa se
   * pausa pasando a la vecina, y ancladas/sonoras/lista blanca sí se
   * pausan si lo pides a mano.
   */
  async function pauseTab(tabId) {
    const mb = inst ? (inst.ramMap.get(tabId) || 0) : 0;
    try {
      const res = await chrome.runtime.sendMessage({ type: 'pause-one', tabId });
      if (inst && inst.opts.toast) {
        if (res && res.ok && res.paused) {
          inst.opts.toast('Pausada \u00b7 \u2248 ' + fmtMB(mb) + ' (estimado)' +
            (res.marked === false ? ' \u00b7 sin marca \u23F8 (p\u00e1gina protegida)' : ''), 'ok');
        } else if (res && res.ok && res.resumed) {
          inst.opts.toast('Pesta\u00f1a reanudada', 'ok');
        } else {
          inst.opts.toast('No se pausa: ' + pauseErrText(res && res.error), 'err');
        }
      }
    } catch {
      if (inst && inst.opts.toast) {
        inst.opts.toast('Error de comunicaci\u00f3n con el service worker', 'err');
      }
    }
    await refresh();
  }

  /**
   * Reanuda una pestaña pausada ACTIVÁNDDOLA (v1.9.1): es la
   * restauración nativa de Chrome, que recupera la página tal como
   * estaba —punto de lectura y formularios incluidos—, a diferencia
   * del reload en frío que se usaba antes.
   */
  async function resumeTab(tabId) {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'pause-one', tabId });
      if (res && res.ok && res.resumed) {
        if (inst && inst.opts.toast) inst.opts.toast('Pesta\u00f1a reanudada tal como estaba', 'ok');
        setTimeout(() => { if (inst) refresh(); }, 800);
        return;
      }
      if (res && inst && inst.opts.toast) {
        inst.opts.toast('No se pudo reanudar: ' + pauseErrText(res.error), 'err');
        return;
      }
      throw new Error('sin respuesta');
    } catch {
      // v1.9.2: plan B — activación DIRECTA desde esta página. Hace lo
      // mismo (restauración nativa) sin depender del service worker;
      // antes un fallo del mensaje se tragaba y no pasaba nada.
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab && tab.discarded) {
          await chrome.tabs.update(tabId, { active: true });
          if (tab.windowId != null) {
            try { await chrome.windows.update(tab.windowId, { focused: true }); } catch { /* extra */ }
          }
          if (inst && inst.opts.toast) inst.opts.toast('Pesta\u00f1a reanudada', 'ok');
        } else if (inst && inst.opts.toast) {
          inst.opts.toast('La pesta\u00f1a ya no est\u00e1 pausada', 'ok');
        }
      } catch {
        if (inst && inst.opts.toast) {
          inst.opts.toast('No se pudo reanudar: la pesta\u00f1a ya no existe', 'err');
        }
      }
      setTimeout(() => { if (inst) refresh(); }, 800);
    }
  }

  /** Pausa corta entre activaciones al reanudar en bloque */
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * v1.9.2 — NUEVO: reanuda TODAS las pestañas pausadas de golpe.
   * Cada una se despierta ACTIVÁNDOLA (restauración nativa, nunca reload
   * en frío) y se re-chequea justo antes por si el estado cambió. Se van
   * despertando de la más vieja a la más reciente, así la que queda
   * activa al final es la última que estabas usando.
   */
  async function resumeAll() {
    if (!inst) return;
    const paused = inst.tabs.filter((t) => t.discarded)
      .sort((a, b) => (a.lastAccessed || 0) - (b.lastAccessed || 0));
    if (!paused.length) {
      if (inst.opts.toast) inst.opts.toast('No hay pestañas pausadas', 'err');
      return;
    }
    let done = 0;
    for (const t of paused) {
      try {
        const fresh = await chrome.tabs.get(t.id);
        if (!fresh.discarded) continue; // ya despierta (p. ej. clicaste antes)
        await chrome.tabs.update(t.id, { active: true });
        done++;
        await sleepMs(120); // deja que Chrome asiente la restauración
      } catch {
        /* esta no se pudo despertar (cerrada, etc.) */
      }
    }
    if (inst.opts.toast) {
      inst.opts.toast(done
        ? 'Reanudadas ' + done + ' pesta\u00f1a' + (done === 1 ? '' : 's') + ' tal como estaban'
        : 'Ninguna pestaña se pudo reanudar', done ? 'ok' : 'err');
    }
    await refresh();
  }

  /** Botón general: pausa todas las pausables (nunca exentas) */
  async function pauseUnused() {
    const dec = P.decide(inst.tabs, inst.tm);
    if (!dec.pausable.length) {
      if (inst && inst.opts.toast) inst.opts.toast('No hay pestañas pausables ahora mismo', 'err');
      return;
    }
    // v1.9.6: la pausa la hace el service worker con la vía común
    // (pauseBatch: re-chequeo de exenciones, marca «⏸ » en paralelo y
    // descarte verificado). Así sigue aunque el popup se cierre a medias.
    const ramBefore = inst.ramMap;
    let res = null;
    try {
      res = await chrome.runtime.sendMessage({
        type: 'pause-tabs',
        tabIds: dec.pausable.map((t) => t.id)
      });
    } catch {
      res = null;
    }
    const pausedIds = (res && res.ok && Array.isArray(res.pausedIds)) ? res.pausedIds : [];
    const done = pausedIds.length;
    const freed = pausedIds.reduce((s, id) => s + (ramBefore.get(id) || 0), 0);
    if (!inst) return; // vista cerrada mientras se pausaba
    if (inst.opts.toast) {
      inst.opts.toast(done
        ? 'Pausadas ' + done + ' pesta\u00f1a' + (done === 1 ? '' : 's') +
          ' \u00b7 \u2248 ' + fmtMB(freed) + ' (estimado: el proceso compartido ' +
          'del sitio se libera al pausarlas todas)'
        : 'Ninguna pestaña se pudo pausar', done ? 'ok' : 'err');
    }
    await refresh();
  }

  /**
   * v1.9.5 — NUEVO: pausa TODAS las pestañas pausables de un dominio
   * (botón «Pausar sitio» de la vista agrupada). Por qué existe: Chrome
   * suele compartir UN proceso entre las pestañas de un mismo sitio, así
   * que pausar 1 de 3 apenas mueve nada en el Administrador de tareas —
   * el proceso (y su RAM) solo se libera al pausarlas TODAS. Reutiliza el
   * mensaje 'pause-tabs' (misma vía que el resto de pausas por ids: el
   * service worker re-chequea las exenciones justo antes de cada descarte
   * y, si alguna falla, quita la marca «⏸ » para no dejar pausas falsas).
   */
  async function pauseSite(host, tabs) {
    if (!inst) return;
    const dec = P.decide(tabs, inst.tm);
    if (!dec.pausable.length) {
      if (inst.opts.toast) inst.opts.toast('Nada pausable de ' + host + ' ahora mismo', 'err');
      return;
    }
    const total = dec.pausable.length;
    let res = null;
    try {
      res = await chrome.runtime.sendMessage({
        type: 'pause-tabs',
        tabIds: dec.pausable.map((t) => t.id)
      });
    } catch {
      if (inst.opts.toast) {
        inst.opts.toast('Error de comunicación con el service worker', 'err');
      }
      await refresh();
      return;
    }
    const n = res && res.ok ? (res.count || 0) : 0;

    // RAM que dejaron de ocupar DE VERDAD: la que tenían antes las que el
    // service worker confirma como pausadas (v1.11: por pausedIds, porque
    // Chrome puede cambiar el ID de la pestaña al descartarla).
    const gone = new Set((res && res.pausedIds) || []);
    const freed = dec.pausable.reduce((s, t) =>
      s + (gone.has(t.id) ? (inst.ramMap.get(t.id) || 0) : 0), 0);

    if (inst.opts.toast) {
      if (n > 0) {
        inst.opts.toast('Sitio pausado: ' + n + ' de ' + total + ' · ≈ ' +
          fmtMB(freed) + ' (estimado)' +
          (n === total
            ? ' · proceso del sitio liberado'
            : ' · quedan ' + (total - n) + ' protegidas: el proceso no se libera del todo'),
          'ok');
      } else {
        inst.opts.toast('No se pudo pausar ninguna de ' + host, 'err');
      }
    }
    await refresh();
  }

  /** Cierra las duplicadas conservando la más reciente (o la ACTIVA) */
  async function closeDupes() {
    // v1.9.2: se decide con datos FRESCOS (inst.tabs puede tener hasta
    // refreshSec segundos de edad: la pestaña activa pudo cambiar sin
    // que la lista se enterara todavía).
    let tabs = inst.tabs;
    try { tabs = await chrome.tabs.query({}); } catch { /* seguimos con las conocidas */ }
    const byUrl = new Map();
    for (const t of tabs) {
      const u = (t.url || '').trim();
      if (!u || !P.isWeb(t)) continue;
      if (!byUrl.has(u)) byUrl.set(u, []);
      byUrl.get(u).push(t);
    }
    const toClose = [];
    let keptActive = false;
    for (const arr of byUrl.values()) {
      if (arr.length > 1) {
        // v1.9.2: se conserva la ACTIVA si está en el grupo (cerrar la
        // pestaña que estás viendo era un salto brusco); si no, la más
        // reciente por lastAccessed, como hasta ahora.
        const keeper = arr.find((t) => t.active) ||
          arr.slice().sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
        if (keeper.active) keptActive = true;
        for (const t of arr) if (t.id !== keeper.id) toClose.push(t.id);
      }
    }
    if (!toClose.length) {
      if (inst && inst.opts.toast) inst.opts.toast('No hay pestañas duplicadas', 'err');
      return;
    }
    try {
      await chrome.tabs.remove(toClose);
    } catch {
      /* alguna pudo cerrarse ya */
    }
    if (inst && inst.opts.toast) {
      inst.opts.toast('Cerradas ' + toClose.length + ' duplicada' +
        (toClose.length === 1 ? '' : 's') +
        (keptActive ? ' (se conserva la que estabas viendo)' : ' (se conserva la más reciente)'), 'ok');
    }
    await refresh();
  }

  /** Copia al portapapeles o descarga la lista (.txt / .md) */
  async function exportList(how) {
    const fmt = inst.uiFmt.value;
    const d = new Date();
    const stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') +
      String(d.getDate()).padStart(2, '0') + '-' +
      String(d.getHours()).padStart(2, '0') +
      String(d.getMinutes()).padStart(2, '0');
    const { list } = visibleTabs();
    const lines = [];
    if (fmt === 'md') {
      lines.push('# ' + T('Pestañas abiertas (' + list.length + ')') + ' · ' + d.toLocaleString(TCC_I18N.lang));
      for (const t of list) {
        lines.push('- [' + (t.title || T('Sin título')).replace(/([\[\]])/g, '\\$1') + '](' + (t.url || '') + ')');
      }
    } else {
      lines.push(T('Pestañas abiertas (' + list.length + ')') + ' · ' + d.toLocaleString(TCC_I18N.lang));
      lines.push('');
      for (const t of list) {
        lines.push((t.title || T('Sin título')));
        lines.push('  ' + (t.url || ''));
      }
    }
    const text = lines.join('\n');

    if (how === 'copy') {
      try {
        await navigator.clipboard.writeText(text);
        if (inst && inst.opts.toast) {
          inst.opts.toast('Lista copiada (' + list.length + ' pesta\u00f1as)', 'ok');
        }
      } catch {
        // Fallback clásico (documentos con permiso de portapapeles restringido)
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (inst && inst.opts.toast) {
          inst.opts.toast(ok ? 'Lista copiada' : 'No se pudo copiar', ok ? 'ok' : 'err');
        }
      }
      return;
    }

    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = (TCC_I18N.lang === 'es' ? 'pestanas-' : 'tabs-') + stamp + '.' + fmt;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    if (inst && inst.opts.toast) inst.opts.toast('Lista descargada como .' + fmt, 'ok');
  }

  // ------------------------------------------------------------
  // Ciclo de vida
  // ------------------------------------------------------------

  function schedule(sec) {
    if (inst.timer) clearInterval(inst.timer);
    inst.timerMs = sec * 1000;
    inst.timer = setInterval(() => {
      if (inst && !document.hidden) refresh().catch(() => {});
    }, inst.timerMs);
  }

  /** Muestra (una vez) el resultado reciente de Alt+P o de la pausa masiva */
  async function maybeShowPauseLast() {
    try {
      const stored = await chrome.storage.session.get(PAUSE_LAST_KEY);
      const rec = stored[PAUSE_LAST_KEY];
      if (rec && rec.t && Date.now() - rec.t < 20000) {
        await chrome.storage.session.remove(PAUSE_LAST_KEY);
        if (inst && inst.opts.toast) {
          const who = rec.source === 'atajo' ? 'Alt+P'
            : rec.source === 'menú contextual' ? 'El menú del icono'
            : 'Pausa masiva'; // v1.9.2: el menú del icono ya no sale como «Pausa masiva»
          if (rec.count > 0) {
            inst.opts.toast(who + ': pausadas ' + rec.count +
              ' pesta\u00f1a' + (rec.count === 1 ? '' : 's') + ' inactivas', 'ok');
          } else {
            // v1.9.1: antes, si no había nada pausable, no se decía nada
            inst.opts.toast(who + ': no hab\u00eda nada pausable ' +
              '(la activa, el audio, las ancladas y la lista blanca est\u00e1n protegidas)', 'err');
          }
        }
      }
    } catch {
      /* sin registro previo */
    }
  }

  async function refresh(force = false) {
    if (!inst || inst.building) return;
    inst.building = true;
    try {
      const data = await collect(!!force);
      if (!inst) return; // destruido mientras se recogían datos
      inst.tabs = data.tabs;
      inst.ramMap = data.ramMap;
      inst.exact = data.exact;
      inst.tm = data.tm;
      computeDupSet();
      renderSummary();
      renderList();
      const want = Math.max(3, Math.min(60, inst.tm.refreshSec));
      if (inst.timerMs !== want * 1000) schedule(want);
    } finally {
      if (inst) inst.building = false;
    }
  }

  function ensure(root, opts) {
    if (!root) return;
    if (inst && inst.root === root) {
      refresh().catch(() => {});
      return;
    }
    destroy();
    inst = {
      root,
      opts: opts || {},
      sort: 'ram-desc',
      query: '',
      timer: null,
      timerMs: 0,
      tabs: [],
      ramMap: new Map(),
      exact: false,
      tm: P.mergeTabManager(null),
      dupSet: new Set(),
      dupGroups: 0,
      dupClosable: 0,
      building: false,
      uiSearch: null,
      uiSumTabs: null,
      uiSumRam: null,
      uiSumFree: null,
      uiList: null,
      uiNote: null,
      uiBtnResumeAll: null,
      maxMb: 60
    };
    buildSkeleton();
    refresh().catch(() => {});
    maybeShowPauseLast();
  }

  function destroy() {
    if (!inst) return;
    if (inst.timer) clearInterval(inst.timer);
    inst = null;
    // v1.9.4: al desmontar se tira la caché de sondas — al volver a abrir
    // el gestor se medirá fresco (y mientras esté cerrado no se pincha nada)
    heapCache.clear();
  }

  global.TCCManager = { ensure, destroy, refresh };
})(typeof globalThis !== 'undefined' ? globalThis : self);
