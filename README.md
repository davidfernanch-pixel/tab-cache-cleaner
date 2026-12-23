# Tab Cache Cleaner

Extensión de Chrome (Manifest V3) para desarrolladores: limpia el **caché y los datos de un único sitio o pestaña** —por ejemplo `http://localhost:3000`— sin tocar el resto del navegador, y añade utilidades de refresco que no existen de serie en Chrome.

![version](https://img.shields.io/badge/versi%C3%B3n-1.11.1-0d9488) ![chrome](https://img.shields.io/badge/Chrome-MV3--102%2B-0ea5e9)

## Qué hace

| Función | Descripción |
|---|---|
| **Limpieza por origen** | Borra caché HTTP, Cache Storage, cookies, localStorage + IndexedDB y Service Workers **solo del origen elegido** (`http://localhost:3000`, `https://midominio.com`…), vía `chrome.browsingData.remove({ origins: [...] })` |
| **Origen pre-rellenado y editable** | Detecta el origen de la pestaña activa y lo deja en un campo editable, para limpiar la pestaña actual o cualquier otro sitio sin cambiar de pestaña |
| **Hard reload** | Recarga la pestaña actual ignorando la caché HTTP (`chrome.tabs.reload(id, { bypassCache: true })`), el equivalente programático de `Ctrl+Shift+R` |
| **Refrescar todas las pestañas** | Un botón para recargar todas las pestañas del navegador (todas las ventanas) o solo las de la ventana actual. Omite pestañas en suspenso y páginas de extensiones |
| **Auto-refresh** | Recarga automática de la pestaña cada 5/10/15/30/60 s o intervalo libre de 1–600 s — ideal mientras desarrollas en localhost. Marca el icono con un badge azul `AR` mientras está activo, y con la v1.8 puede **purgar la caché del sitio justo antes de cada recarga** («limpiar al guardar», modo HMR) |
| **Atajos de teclado** | `Alt+C` = limpiar el sitio de la pestaña activa · `Alt+R` = refrescar pestañas · `Alt+T` = abrir el Administrador de pestañas · `Alt+P` = pausar todas las no exentas al momento (editables en `chrome://extensions/shortcuts`; el **comportamiento** se configura en la pestaña *Atajos* del Centro de control) |
| **Administrador de pestañas (v1.7)** | Lista de TODAS las pestañas de todas las ventanas (en el popup y en el Centro de control) con favicon, título, dominio y estado (activa, audio, anclada, pausada, duplicada), consumo de RAM con barra de proporción, orden por más/menos RAM · tiempo sin usar · dominio · título, buscador, filtros rápidos (con audio / pausadas / duplicadas), agrupado por dominio, resumen (nº pestañas, RAM total, RAM liberable al pausar), clic para ir a la pestaña, cerrar desde la lista y exportar la lista a `.txt`/`.md` (copiar o descargar). Se actualiza cada pocos segundos **solo mientras está abierta** |
| **RAM aproximada (importante)** | Chrome estable NO permite leer la memoria exacta por pestaña (`chrome.processes` solo existe en el canal Dev; si se detecta, se usa). Por eso se calcula una **estimación**: una sonda `chrome.scripting` lee `performance.memory.usedJSHeapSize` en cada pestaña web y se combina con heurísticas (tipo de sitio, audio). La interfaz siempre lo indica («≈ estimada») y avisa de que el **Administrador de tareas de Chrome (Mayús+Esc)** da el dato real. **v1.9.4 — RAM honesta:** las pestañas en pausa figuran **«en reposo»** y cuentan **0** en el total (una pestaña descartada no tiene proceso propio y el Administrador de tareas apenas la lista; hasta v1.9.3 se les mostraba «≈ 10 MB» y parecía que seguían consumiendo). Además la sonda ya no se re-inyecta en todas las pestañas cada 5 s (cada inyección despierta su renderer y retrasa el *Ahorro de memoria* del navegador): cada pestaña se re-sondea como máximo cada 30 s, al abrir el gestor, al pulsar ↻ o al cambiar su estado pausa↔viva . **v1.9.5:** los subtotales por dominio tampoco cuentan las pausadas (0 MB, como en el total) — y abajo tienes la sección «¿Por qué a veces no se ve el ahorro de RAM?» |
| **Pausar pestañas (v1.7)** | Botón de pausa en cada fila y botón general «Pausar las que no uso» con `chrome.tabs.discard()`: la pestaña se descarga de la RAM pero sigue en la barra y se recupera al hacer clic. La **pausa masiva** nunca toca la activa, las con audio, las ancladas, las no webs ni los dominios de la **lista blanca** (editable); la **pausa individual** (fila o menú contextual) sí permite pausarlas si lo pides a mano, e incluso la pestaña **activa**: como Chrome no descarta nunca la activa, se pasa antes a la vecina y después se pausa la tuya. Botón ▶ para reanudar (restauración nativa: conserva el punto de lectura) y **«Reanudar todas» (v1.9.2)** para despertar de golpe todas las pausadas, de la más vieja a la más reciente. **Marca ⏸ (v1.9.3)**: toda pestaña pausada por la extensión queda marcada con «⏸ » en la barra —se ve de un vistazo qué está en reposo— y la marca desaparece sola al reanudar. La pausa además se **verifica** de verdad (re-lectura de `tab.discarded`), porque Chrome puede resolver el descarte sin pausar (típico en apps que actualizan título/favicon en segundo plano). Filtro de pausadas y, desde la v1.9.4, recuento «· N en pausa» en el resumen y marca ⏸ verificada con reintento (si la página no admite la marca, el toast del gestor lo dice). **v1.9.5 — pausa que no miente:** si el descarte no se confirma, la marca ⏸ se **quita** (antes la pestaña quedaba «pareciendo» pausada mientras seguía corriendo y consumiendo RAM). **«⏸ Pausar sitio» (v1.9.5):** botón en la vista agrupada por dominio que pausa TODAS las pestañas pausables del sitio de un clic — las de un mismo sitio suelen **compartir proceso** en Chrome, así que su RAM solo se libera al pausarlas todas (ver la nota de abajo) |
| **Pausa automática (v1.7)** | Opcional (apagada por defecto): cada minuto se pausan las pestañas inactivas más de X minutos (10/20/30/60/120) mediante `chrome.alarms`. Respeta siempre las mismas exenciones y la lista blanca. **Los minutos solo los usa la pausa automática**: `Alt+P`, el botón general y el menú del icono pausan al momento todas las no exentas |
| **Cerrar duplicadas (v1.7)** | Detección de pestañas con la misma URL (badge rosa) y botón que las cierra conservando la más reciente — o la **activa** si está en el grupo (v1.9.2: nunca cierra la que estás viendo) |
| **Modo claro / oscuro (v1.7)** | *Auto* sigue al tema del sistema en vivo (`prefers-color-scheme`), o se fija en Claro/Oscuro desde *Configuración → Apariencia*. El oscuro mantiene todos los acentos de color |
| **Modo inteligente (atajos)** | Por defecto, `Alt+C` y el menú contextual borran la combinación segura —caché HTTP + Cache Storage + Service Workers— **sin tocar cookies ni localStorage**, así que no pierdes la sesión. Al activarlo, las casillas del modo manual quedan bloqueadas de verdad (deshabilitadas, no solo atenuadas) |
| **Ayudas ⓘ** | Botones de info junto a los controles clave (popup y Centro de control) que abren un popover con la explicación detallada: qué borra exactamente el modo inteligente, por qué las cookies afectan a todo el dominio, cómo funciona el auto-refresh… Se cierran con clic fuera, `Esc` o scroll |
| **Centro de control (pestaña grande)** | Página completa a la que se abre desde el popup (icono de expandir o «Centro de control →»), organizada en cuatro pestañas: **Panel** (limpieza con explicaciones, perfiles, gestor de auto-refresh, historial, glosario «¿Qué es cada cosa?» y atajos), **Configuración**, **Atajos** (comportamiento de Alt+C/Alt+R y modo inteligente) y **Pestañas** (Administrador a pantalla completa + pausa automática + lista blanca). También está en `chrome://extensions` → *Detalles* → *Opciones de la extensión* |
| **Perfiles por sitio** | Guarda qué casillas quieres limpiar para cada origen («Guardar como perfil»). El popup y el panel las aplican automáticamente al detectar el sitio (chip verde). Los atajos y el menú contextual siguen su propia configuración (pestaña *Atajos*) |
| **Historial y estadísticas** | Registro de las últimas 20 limpiezas (fecha, origen, qué se borró) + contador total de limpiezas en el Centro de control |
| **Panel en DevTools (v1.8)** | Pestaña «Cache Cleaner» dentro de las herramientas de desarrollador (`devtools_page`): detecta el origen de la pestaña inspeccionada, lo limpia con las casillas del panel y lo recarga en duro sin salir del inspector. Se actualiza al navegar y sigue al tema claro/oscuro de DevTools. Usa el mismo motor que el popup (historial, perfiles y estadísticas incluidos) |
| **Estadísticas por sitio (v1.8)** | En el Panel del Centro de control: cuántas limpiezas has lanzado sobre cada origen, con barras proporcionales, última fecha relativa y botón de reinicio. Cuenta popup, Panel, atajos, menú contextual, DevTools y comodines; las purgas automáticas del HMR no cuentan |
| **Limpiar al guardar (v1.8)** | Con el auto-refresh activo, justo antes de cada recarga se purga **caché HTTP + Cache Storage** del origen: la página se reconstruye desde cero en cada ciclo, como al guardar en el editor (HMR). Nunca toca cookies, localStorage ni Service Workers, y no llena el historial ni las estadísticas |
| **Menú contextual** | Clic derecho en cualquier página: limpiar caché de ese sitio, limpiar y recargar en duro, refrescar todas las pestañas o **pausar esta pestaña** (v1.9.3, en todas las versiones de Chrome) |
| **Pausar desde el clic derecho (v1.9)** | Opciones de pausa en el menú del clic derecho, en DOS sitios: sobre una **pestaña de la barra** (contexto «tab», Chrome 150+) y dentro de **cualquier página** (todas las versiones). **v1.9.3 — menú honesto:** «Pausar pestaña (ahorrar RAM)» y «Reanudar pestaña en pausa» son opciones **separadas** que hacen exactamente lo que dicen; hasta v1.9.2 «Pausar» era un interruptor oculto y sobre una pestaña ya en reposo (p. ej. descargada por el *Ahorro de memoria* de Chrome/Brave) hacía justo lo contrario: la reanudaba y te metía dentro de la página. Pausar sobre una ya pausada ahora la deja como está (badge `YA`: «ya estaba en reposo» — incluye las descargadas por el *Ahorro de memoria* de Chrome/Brave, que no llevan marca ⏸ porque sin proceso no hay dónde escribirla), y reanudar sobre una despierta no te mueve de pestaña (también `YA`). Al ser acciones explícitas sí permiten pausar ancladas, sonoras o de la lista blanca, e incluso la activa (pasa a la vecina y pausa la tuya; si la pausa no se confirma, **se vuelve a tu pestaña**). Al clic derecho sobre el **icono** de la extensión: «Pausar pestañas inactivas». Siempre hay respuesta visible en el icono (badge `Zz` al pausar, `OK` al reanudar, `YA` si ya estaba en ese estado, `0` si no había nada que hacer, `!` si no se pudo) |
| **Interfaz «luz y sombra» con temas** | Contraste real en todo el UI: cabecera y barra superior oscuras (slate-900) sobre cuerpo claro, texto gris oscuro de alta legibilidad y acentos **multicolor** — esmeralda para limpiar, cielo para recargas, violeta para pestañas, ámbar para auto-refresh, rosa para avisos. En *Configuración → Apariencia* eliges el acento dominante (Multicolor/Chicle/Lavanda/Menta/Cielo) y se aplica al popup y al centro de control al instante |
| **Menú de Configuración** | Pestaña propia en el Centro de control (también accesible desde el icono de engranaje del popup): temas, historial (activar/tamaño/vaciar), comportamiento (intervalo inicial del auto-refresh, confirmación antes de refrescar todo, badges) y copia de seguridad (exportar/importar ajustes en JSON, restablecimiento de fábrica). El ajuste de badges gobierna TODOS los avisos del icono — `OK`, `Zz`, `YA`, `0`, `!` y `AR` — desde la v1.9.2 |

## ¿Por qué a veces no se «ve» el ahorro de RAM? (v1.9.5)

Pausar una pestaña la descarga de RAM de verdad: `chrome.tabs.discard()` cierra su proceso. Pero hay cuatro razones por las que el Administrador de tareas puede no mostrarte el ahorro que esperabas, y conviene conocerlas antes de pensar que la pausa «no hace nada»:

1. **Las pestañas de un mismo sitio suelen compartir proceso.** Chrome agrupa en un solo proceso las pestañas abiertas del mismo sitio. Pausar 1 de 3 pestañas de un sitio no libera nada: el proceso sigue vivo sirviendo a las otras 2. La RAM de ese sitio solo se libera al pausarlas **todas** — para eso está el botón **«⏸ Pausar sitio»** de la vista agrupada del Administrador (o «Pausar las que no uso» / `Alt+P` para pausar de golpe todo lo pausable). Es, con diferencia, la causa más frecuente de «pauso pestañas y no se ahorra RAM».
2. **Mira la fila del sitio, no el total.** El ahorro se ve en la fila del proceso de ese sitio en el Administrador de tareas de Chrome (**Mayús+Esc**), que desaparece al pausar todas sus pestañas. El total del navegador (y menos aún el del sistema operativo) apenas se mueve al pausar una sola pestaña.
3. **El sistema tarda en reclamar la memoria.** Aunque el proceso se cierre, el sistema operativo puede tardar unos segundos —o más, si no hay presión de memoria— en devolver esas páginas al estado «libre».
4. **Las cifras del gestor son estimaciones.** Chrome estable no permite leer la RAM exacta por pestaña, por eso todo va con «≈». Usa el gestor para comparar pestañas entre sí y el Administrador de tareas para el dato real.

Y desde la v1.9.5 la extensión tampoco te mostrará nunca una pestaña como pausada si no lo está de verdad: si Chrome rechaza el descarte (cosa que puede pasar, y se verifica), la marca «⏸ » se retira al instante — una pestaña que «parece» pausada mientras consume RAM era la razón número uno de esta confusión.

## Instalación (modo desarrollador)

1. Descarga o descomprime la carpeta `tab-cache-cleaner`.
2. Abre Chrome y ve a `chrome://extensions`.
3. Activa el interruptor **Modo de desarrollador** (arriba a la derecha).
4. Pulsa **Cargar descomprimida** y selecciona la carpeta `tab-cache-cleaner`.
5. Fija el icono en la barra de herramientas (icono de piezas → chincheta).

> También hay un `tab-cache-cleaner.zip` listo para compartir o subir a la Chrome Web Store (requiere cuenta de desarrollador, 5 USD una vez).

## Uso rápido

- **Casos típicos de desarrollo**: la app de `localhost:3000` queda en un estado raro (service worker viejo, Cache API con assets obsoletos, bundle antiguo en caché) → abre el popup y pulsa **Limpiar este sitio**. Con las casillas por defecto (caché HTTP + Cache Storage + recarga en duro) resuelve el 90 % de los "por qué no me carga mi cambio".
- **No quiere cerrar sesión**: deja la casilla *Cookies* desmarcada. Si la marcas, recuerda que Chrome limpia las cookies de **todo el dominio registrable** (comportamiento de la API: `localhost` completo, o `midominio.com` incluidos sus subdominios de primer nivel).
- **Atajos sin sustos**: con el *modo inteligente* (activado por defecto, pestaña *Atajos*), `Alt+C` borra solo caché HTTP + Cache Storage + Service Workers: refresca el código sin cerrarte sesión. Si necesitas que borre más (o menos), desactívalo y marca tus casillas; con el modo inteligente activo quedan bloqueadas a propósito.
- **Auto-refresh**: activa el interruptor dentro del popup con la pestaña objetivo abierta. Sigue funcionando con el popup cerrado; se re-arm solo tras cada recarga y se apaga solo si cierras la pestaña.
- **Liberar RAM**: abre el Administrador de pestañas (icono de lista del popup, pestaña *Pestañas* del Centro de control o `Alt+T`). Verás la RAM estimada de cada pestaña con su barra; pulsa ⏸ en una fila (vale incluso para la activa: pasa solita a la vecina), «Pausar las que no uso» o `Alt+P`. También hay atajo directo: **clic derecho sobre la pestaña → «Pausar pestaña (ahorrar RAM)»** (en Chrome antiguo queda en el clic derecho de la página). Toda acción de pausa responde con un badge en el icono (`Zz` pausada, `OK` reanudada, `0` nada que pausar, `!` no se pudo). Las pausadas quedan con badge naranja y un botón ▶ que las reanuda **tal como estaban** (conserva el punto de lectura); para despertarlas todas de golpe, botón **«Reanudar todas»**. Si un sitio no debe pausarse nunca (correo, videollamadas), añádelo a la **lista blanca**.
- **Pausa automática**: actívala en *Centro de control → Pestañas → Pausa automática* y elige los minutos. Comprueba cada minuto y nunca toca lo exento; los minutos solo afectan a esta pausa (las manuales son inmediatas).
- **Sin salir del inspector**: abre DevTools (F12) y verás la pestaña **Cache Cleaner**: el origen de la pestaña que inspeccionas, casillas y un botón. Ideal cuando ya estás mirando la consola o la red.
- **Ciclo HMR limpio**: activa el auto-refresh y marca «Limpiar caché antes de cada recarga»; cada recarga vuelve a reconstruir la página con la caché vacía, como al guardar en tu editor.
- **Guardar la sesión**: en el administrador, elige `.txt` o `.md` y usa «Copiar lista» o «Descargar».

## Nota técnica: cómo "limpia el caché de una pestaña"

El caché HTTP del disco es compartido por todo el navegador, pero la API `chrome.browsingData` admite el parámetro `RemovalOptions.origins` (Chrome 74+), que restringe el borrado a los orígenes indicados para: `cache`, `cacheStorage`, `cookies`, `localStorage`, `indexedDB`, `fileSystems` y `serviceWorkers`. Esta extensión combina eso con `tabs.reload({ bypassCache: true })`, que fuerza a la pestaña a revalidar todos sus recursos contra la red (hard reload). El resultado práctico es lo que un desarrollador espera: "esta web, desde cero; el resto del navegador, intacto".

## Estructura del código

```
tab-cache-cleaner/
├── manifest.json        # MV3: permisos, atajos (commands), devtools_page y metadatos
├── pause-core.js        # Lógica pura de pausa compartida (exenciones + lista blanca)
├── tabs-manager.js      # Administrador de pestañas (RAM estimada, filtros, pausa)
├── _locales/            # v1.11: nombre, descripción y atajos del manifest (en / es)
├── i18n.js              # v1.11: traducción de la interfaz (español base → inglés)
├── info.css             # Componente ⓘ de ayuda compartido (botón + popover)
├── ui.css               # v1.10: capa visual común (casillas, ⓘ, botones, foco, modo oscuro)
├── info.js              #   … y su lógica (un popover, cierre con clic fuera/Esc)
├── background.js        # Service worker: limpieza, atajos, menú contextual,
│                        # modo inteligente, auto-refresh (+ purga HMR), perfiles,
│                        # historial, estadísticas por sitio, pausa de pestañas
├── devtools/            # v1.8: panel «Cache Cleaner» dentro del inspector
│   ├── devtools.html    #   página devtools_page (registra el panel)
│   ├── devtools.js      #   chrome.devtools.panels.create(...)
│   ├── panel.html       #   UI del panel: origen inspeccionado + casillas + limpiar
│   ├── panel.css        #   estilos (claro/oscuro según el tema del inspector)
│   └── panel.js         #   lógica: origen, casillas y mensaje 'clean'
├── popup/
│   ├── popup.html       # Interfaz del popup (con explicaciones por control)
│   ├── popup.css        # Tema «luz y sombra» (cabecera oscura + cuerpo claro, multicolor)
│   └── popup.js         # Lógica del popup + perfiles + tema + limpiar al guardar
├── options/
│   ├── options.html     # Centro de control: Panel / Configuración / Atajos / Pestañas
│   ├── options.css      # Estilos del centro de control (tema «luz y sombra»)
│   └── options.js       # Paneles, ajustes, temas, atajos, export/import, perfiles,
│                        # historial, estadísticas por sitio, lista blanca
└── icons/               # 16/32/48/128 px (escoba esmeralda→cielo)
```

## Ideas para ampliarla (roadmap en fases)

Desde la v1.11 el roadmap vive solo en este README.

### Fase 1 · Aterrizaje ✔ (hecha en v1.6.0)
1. **Comodines de dominio** ✔: limpiar `*.midominio.com` completo o todos los puertos de `localhost` de golpe (`localhost:*`), resolviendo el patrón a orígenes reales con `tabs.query` — nunca se limpia más de lo que coincide con pestañas abiertas.
2. **Exportar historial** ✔ a CSV (con BOM, abre bien en Excel) o JSON desde el Panel.
3. **Intervalos libres de auto-refresh** ✔: opción «Libre…» con campo numérico (1–600 s) en popup y Panel, y un mini aviso flotante en la página cuando se recarga sola.

### Fase 2 · Consolidación ✔ (hecha en v1.8.0)
1. **Panel en DevTools** ✔: pestaña «Cache Cleaner» en el inspector (`devtools_page`) para limpiar y recargar sin salir de DevTools; sigue al tema del inspector.
2. **Estadísticas por sitio** ✔: desglose de limpiezas por origen con barras proporcionales, última fecha y reinicio, en el Panel.
3. **Limpiar al guardar** ✔: el auto-refresh purga caché HTTP + Cache Storage del origen justo antes de cada recarga (ciclo HMR), sin tocar sesiones.
4. **Oscuro completo + i18n**: el modo oscuro (auto/claro/oscuro) llegó en la v1.7; el **i18n pasa a la Fase 3** para no reescribir todos los textos de golpe.

### Fase 3 · Ambición (largo plazo, esfuerzo alto)
1. **Publicar en la Chrome Web Store**: sustituir `<all_urls>` por `optional_host_permissions` para pedir acceso bajo demanda y suavizar la advertencia de instalación.
2. **Puerto a Firefox**: con `webextension-polyfill` el código es casi idéntico; lo delicado es el equivalente de `browsingData.remove` con orígenes.
3. **Modo paranoico**: lista negra de sitios donde nunca limpiar cookies (banca, correo…) aunque pulses el atajo.
4. **Textos en inglés (i18n)**: extraer los textos a `chrome.i18n` (`_locales` es/en) para la Store.
5. **Perfiles compartibles**: exportar/importar perfiles por sitio entre equipos.

> ✔ Ya hecho (v1.0–v1.9.5): limpieza por origen **con comodines** (`localhost:*`, `*.dominio.com`), hard reload, refresco global, auto-refresh con **intervalos libres (1–600 s)** y aviso flotante, perfiles por sitio, Centro de control con glosario, rediseño «luz y sombra» multicolor con temas, Configuración con copia de seguridad, pestaña Atajos con modo inteligente (bloqueo real de casillas), ayudas ⓘ con popovers, **exportación del historial** en CSV/JSON, **Administrador de pestañas** con RAM estimada + **pausa (discard)** con pausa automática y lista blanca, cierre de duplicadas, exportación de la lista .txt/.md, modo claro/oscuro automático, atajos Alt+T / Alt+P, **panel en DevTools**, **estadísticas por sitio** y **limpiar al guardar (purga HMR)**. La **v1.9** trajo el menú de pausa al clic derecho (barra de pestañas, Chrome 150+, con pausa masiva desde el icono); la **v1.9.1** pule la pausa (la activa también se pausa, reanudar conserva el punto de lectura, Alt+P pausa todas las no exentas y siempre hay badge de resultado) y la **v1.9.2** añade **«Reanudar todas»**, corrige el orden «Más tiempo sin usar», protege la pestaña visible al cerrar duplicadas y unifica todos los badges bajo su ajuste. La **v1.9.3** hace el menú **honesto**: «Pausar» y «Reanudar» por separado (antes «Pausar» reanudiaba la que ya estaba en reposo — descargada por el Ahorro de memoria de Chrome — y te metía dentro), «Pausar esta pestaña» siempre disponible en el menú de la página, pausa verificada con reintentos y vuelta atrás, y **marca «⏸ » en la barra** para VER qué está pausado. La **v1.9.4** hace la RAM **honesta**: las pausadas figuran «en reposo» y cuentan 0 en el total (sin proceso propio, como muestra el Administrador de tareas), recuento «· N en pausa» en el resumen, marca ⏸ verificada con reintento, badge **«YA»** para «ya estaba en reposo» y el gestor deja de despertar todas las pestañas cada 5 s (sonda con caducidad de 30 s). La **v1.9.5** hace el **ahorro real y visible**: rollback de la marca ⏸ cuando la pausa no se confirma (nada de pestañas «pareciendo» pausadas mientras consumen RAM), botón **«⏸ Pausar sitio»** en la vista agrupada (las pestañas de un sitio comparten proceso: su RAM solo se libera al pausarlas todas), subtotales por dominio que ya no cuentan las pausadas, avisos con «(estimado)» y una sección nueva que explica dónde mirar el ahorro en el Administrador de tareas, y la alarma de la pausa automática se rearma en cada arranque del navegador. La **v1.9.6** pule rendimiento y robustez: las pestañas con **auto-refresh** quedan exentas de la pausa masiva y de la automática (antes la pausa automática las descartaba y el refresco moría en silencio con el badge «AR»), la pausa masiva **marca las pestañas en paralelo** (40 pestañas: de varios segundos a menos de uno) y todas sus vías comparten un único código, **«Refrescar todas»** recarga por tandas de 6 empezando por la pestaña activa (antes todas a la vez: pico de CPU y RAM con muchas pestañas), y la **importación de ajustes** valida cada bloque (claves y tipos conocidos, lista blanca con dominios reales, perfiles con orígenes válidos que caben en los 8 KB de la sincronización) y avisa en castellano si Chrome no puede guardar; guardar un perfil cuando ya no caben más también lo explica en vez de dar un error en inglés. La **v1.10** renueva el **aspecto visual**: nueva capa común `ui.css` para popup, Centro de control y panel de DevTools, con casillas propias en el color del tema (la fila marcada se tiñe), casillas agrupadas en el popup, ayudas ⓘ discretas que ya no compiten con el contenido y quedan dentro de su fila, textos más legibles (13 px de base), acciones con icono en baldosa, botón principal sólido en el acento, foco de teclado visible, pestaña activa y estadísticas legibles en modo oscuro, y la versión de la cabecera del Centro de control se lee del manifest (antes estaba escrita a mano y se quedaba atrás). La **v1.11** la prepara para la Chrome Web Store: **inglés y español** según el idioma de Chrome (`i18n.js` + `_locales/`), sin el permiso `activeTab` (sobraba), sin la pestaña interna «Ideas y fases», historial que ya no desborda con varios tipos de datos, y un arreglo importante: Chrome da un **ID nuevo** a la pestaña al pausarla y la extensión daba por fallidas pausas que sí se habían hecho. La **v1.11.1** arregla el panel de DevTools, que salía vacío por una ruta mal puesta.

## Configuración (detalle)

| Ajuste | Dónde | Qué hace |
|---|---|---|
| Tema de color | Configuración → Apariencia | Multicolor (verde esmeralda), Chicle (rosa), Lavanda (violeta), Menta (teal) o Cielo (azul); se aplica al popup y al centro de control |
| Modo de color | Configuración → Apariencia | Auto (sigue al sistema en vivo), Claro u Oscuro |
| Pausa automática + minutos | Centro de control → Pestañas | Pausa (discard) las pestañas inactivas más de 10/20/30/60/120 min; apagada por defecto. Los minutos SOLO los usa esta pausa: Alt+P, el botón general y el menú del icono pausan al momento todas las no exentas |
| Lista blanca: nunca pausar | Centro de control → Pestañas | Dominios (y subdominios) que ninguna vía de pausa toca jamás |
| Intervalo del administrador | Centro de control → Pestañas | Cada cuánto se vuelve a medir la RAM (3/5/10 s) mientras el gestor está abierto; vale para popup y Centro de control |
| Limpiar caché antes de cada recarga | Popup (Auto-refresh) y Panel | Purga caché HTTP + Cache Storage del sitio justo antes de cada recarga del auto-refresh (modo HMR); apagada por defecto |
| Intervalo inicial del auto-refresh | Configuración → Comportamiento | Valor preseleccionado al activar el auto-refresh |
| Confirmar antes de refrescar todas | Configuración → Comportamiento | Pide confirmación en los botones (los atajos de teclado no pueden preguntar) |
| Badge de confirmación | Configuración → Comportamiento | Muestra «OK» verde sobre el icono al limpiar |
| Comportamiento de Alt+C | Configuración → Atajos | Modo inteligente (caché + Cache Storage + SW, sin cookies) o casillas manuales; recarga en duro sí/no. Las casillas se bloquean de verdad con el modo inteligente activo |
| Alcance de Alt+R | Configuración → Atajos | Refrescar pestañas de todas las ventanas o solo de la ventana actual |
| Historial: activar / tamaño / vaciar | Configuración → Historial | Registro local de 10/20/50 entradas, apagable por completo |
| Exportar / importar ajustes | Configuración → Copia de seguridad | JSON con preferencias, perfiles y ajustes (no incluye historial) |
| Restablecer todo | Configuración → Copia de seguridad | Borra ajustes, perfiles, preferencias e historial; para también los auto-refresh activos |

## Permisos y privacidad

- `browsingData` / `tabs` / `scripting` / `storage` / `contextMenus` / `alarms` + `<all_urls>`: necesarios para leer el origen de la pestaña activa, inyectar el temporizador de auto-refresh y la sonda de RAM, limpiar datos de cualquier sitio, listar/pausar pestañas y programar la pausa automática.
- El **panel de DevTools no añade permisos**: `devtools_page` reutiliza los mismos y el panel manda el mismo mensaje de limpieza que el popup.
- **No hay servidores ni telemetría**: todo (preferencias, historial, configuración de auto-refresh y de pausa) se guarda localmente en `chrome.storage`.
- **La RAM por pestaña es una estimación**: Chrome estable no expone ese dato; la extensión lo indica en la interfaz y te manda al Administrador de tareas (Mayús+Esc) para el valor real.
