// ============================================================
//  Tab Cache Cleaner — Componente ⓘ de ayuda (compartido)
//  Cualquier <button class="info-btn" data-info-title="…"
//  data-info="…"> abre un popover explicativo.
//  - Solo hay un popover abierto a la vez.
//  - Se cierra con clic fuera, Esc, scroll o resize.
//  - preventDefault en captura: si el botón vive dentro de un
//    <label>, la casilla asociada NO cambia de estado.
// ============================================================
(() => {
  let pop = null;
  let openBtn = null;

  const ICON =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"' +
    ' stroke-width="2.4" stroke-linecap="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="9.5"></circle>' +
    '<path d="M12 11v5"></path><path d="M12 7.5h.01"></path></svg>';

  function build() {
    const p = document.createElement('div');
    p.className = 'info-pop';
    p.setAttribute('role', 'tooltip');
    p.innerHTML =
      '<div class="ip-title">' + ICON + '<span></span></div>' +
      '<div class="ip-txt"></div>';
    document.body.appendChild(p);
    return p;
  }

  function close() {
    if (pop) {
      pop.remove();
      pop = null;
    }
    if (openBtn) {
      openBtn.classList.remove('on');
      openBtn.setAttribute('aria-expanded', 'false');
      openBtn = null;
    }
  }

  function open(btn) {
    pop = build();
    pop.querySelector('.ip-title span').textContent =
      btn.dataset.infoTitle || T('Más información');
    pop.querySelector('.ip-txt').textContent = btn.dataset.info || '';

    // medir sin destello y clampar al viewport
    pop.style.visibility = 'hidden';
    pop.style.left = '0px';
    pop.style.top = '0px';
    const r = btn.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(10, Math.min(left, window.innerWidth - w - 10));
    let top = r.bottom + 8;
    if (top + h > window.innerHeight - 10) {
      top = Math.max(10, r.top - h - 8);
    }
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
    pop.style.visibility = '';

    openBtn = btn;
    btn.classList.add('on');
    btn.setAttribute('aria-expanded', 'true');
  }

  function toggle(btn) {
    if (openBtn === btn) {
      close();
    } else {
      close();
      open(btn);
    }
  }

  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('.info-btn') : null;
    if (btn) {
      e.preventDefault(); // evita que un <label> padre altere su checkbox
      e.stopPropagation();
      toggle(btn);
      return;
    }
    if (pop && !pop.contains(e.target)) close();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
  window.addEventListener('scroll', close, true);
  window.addEventListener('resize', close);
})();
