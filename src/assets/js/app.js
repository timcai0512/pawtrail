/* Paw & Trail — shared front-end: cart store, header, newsletter, toasts */
(function () {
  'use strict';

  var KEY = 'wagwell_cart_v1';

  function read() {
    try {
      var raw = localStorage.getItem(KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function write(items) {
    try { localStorage.setItem(KEY, JSON.stringify(items)); } catch (e) {}
    renderCount();
    document.dispatchEvent(new CustomEvent('cart:change'));
  }

  function get() { return read(); }

  function add(item) {
    var items = read();
    var key = item.slug + '::' + (item.variant || '');
    var found = items.filter(function (i) { return i.slug + '::' + (i.variant || '') === key; })[0];
    if (found) found.qty = Math.min(10, found.qty + (item.qty || 1));
    else items.push({
      slug: item.slug, title: item.title, price: Number(item.price) || 0,
      image: item.image || '', variant: item.variant || '',
      qty: Math.min(10, item.qty || 1),
    });
    write(items);
  }

  function setQty(slug, variant, qty) {
    var items = read();
    var key = slug + '::' + (variant || '');
    items = items.map(function (i) {
      if (i.slug + '::' + (i.variant || '') === key) i.qty = Math.max(1, Math.min(10, qty));
      return i;
    }).filter(function (i) { return i.qty > 0; });
    write(items);
  }

  function remove(slug, variant) {
    var key = slug + '::' + (variant || '');
    write(read().filter(function (i) { return i.slug + '::' + (i.variant || '') !== key; }));
  }

  function clear() { write([]); }

  function count() { return read().reduce(function (n, i) { return n + i.qty; }, 0); }
  function subtotal() { return read().reduce(function (n, i) { return n + i.qty * i.price; }, 0); }
  function money(c) { return '$' + (c / 100).toFixed(2); }

  function renderCount() {
    var el = document.getElementById('cartCount');
    if (el) el.textContent = String(count());
  }

  /* ------------------------------------------------------------- toast */
  function toast(msg) {
    var t = document.getElementById('toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'toast';
      t.className = 'toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.top = (window.scrollY + 90) + 'px';
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.classList.remove('show'); }, 2400);
  }

  /* -------------------------------------------------------- cart drawer */
  function closeDrawer() {
    var d = document.getElementById('cartDrawer');
    if (d) { d.remove(); }
  }

  function openDrawer() {
    closeDrawer();
    var items = read();
    var d = document.createElement('aside');
    d.id = 'cartDrawer';
    d.className = 'cart-drawer';
    d.setAttribute('aria-label', 'Cart');
    var html = '<div style="display:flex;justify-content:space-between;align-items:center">'
      + '<h2>Your cart</h2><button type="button" id="drawerClose" class="cart-remove">Close</button></div>';
    if (!items.length) {
      html += '<p class="empty">Nothing in here yet.</p>';
    } else {
      html += items.map(function (i) {
        return '<div class="mini-item"><img src="' + i.image + '" alt="" width="64" height="64">'
          + '<div><strong style="font-size:14.5px">' + escapeHtml(i.title) + '</strong>'
          + (i.variant ? '<p class="cart-variant">' + escapeHtml(i.variant) + '</p>' : '')
          + '<p class="cart-variant">' + i.qty + ' × ' + money(i.price) + '</p></div></div>';
      }).join('');
      html += '<p style="margin-top:14px"><strong>Subtotal ' + money(subtotal()) + '</strong></p>';
      html += '<a class="btn btn-primary btn-block" href="/cart/">View cart</a>';
    }
    d.innerHTML = html;
    document.body.appendChild(d);
    var btn = document.getElementById('drawerClose');
    if (btn) btn.addEventListener('click', closeDrawer);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ------------------------------------------------------------ binding */
  document.addEventListener('DOMContentLoaded', function () {
    renderCount();

    var navToggle = document.getElementById('navToggle');
    var nav = document.getElementById('mainNav');
    if (navToggle && nav) {
      navToggle.addEventListener('click', function () {
        var open = nav.classList.toggle('is-open');
        navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
    }

    var cartBtn = document.getElementById('cartBtn');
    if (cartBtn) cartBtn.addEventListener('click', openDrawer);

    var form = document.getElementById('subscribeForm');
    if (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var note = document.getElementById('subNote');
        var email = (document.getElementById('subEmail').value || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
          note.textContent = 'Please enter a valid email address.';
          note.className = 'form-note err';
          return;
        }
        note.textContent = 'Sending…';
        note.className = 'form-note';
        fetch('/api/subscribe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: email, source: 'footer' }),
        })
          .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
          .then(function (res) {
            if (res.ok && res.d.ok) {
              note.textContent = 'Code PAWTRAIL10 is on its way to ' + email;
              note.className = 'form-note ok';
              form.reset();
            } else {
              note.textContent = (res.d && res.d.error) || 'Something went wrong. Try again.';
              note.className = 'form-note err';
            }
          })
          .catch(function () {
            note.textContent = 'Network error. Try again in a moment.';
            note.className = 'form-note err';
          });
      });
    }
  });

  window.Wagwell = {
    get: get, add: add, remove: remove, setQty: setQty, clear: clear,
    count: count, subtotal: subtotal, money: money, toast: toast, escapeHtml: escapeHtml,
  };
})();
