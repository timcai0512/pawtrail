/* Cart page — line items, totals, coupon, checkout */
(function () {
  'use strict';
  var FREE = 1999, FLAT = 595;
  var discount = 0, couponCode = '';

  function money(c) { return '$' + (c / 100).toFixed(2); }

  function shippingFor(sub) { return sub >= FREE || sub === 0 ? 0 : FLAT; }

  function render() {
    var W = window.Wagwell;
    var items = W.get();
    var host = document.getElementById('cartItems');
    var empty = document.getElementById('cartEmpty');
    var progress = document.getElementById('shipProgress');

    if (!host) return;
    empty.hidden = items.length > 0;
    host.innerHTML = '';

    items.forEach(function (i) {
      var row = document.createElement('div');
      row.className = 'cart-item';
      row.innerHTML =
        '<img src="' + W.escapeHtml(i.image) + '" alt="" width="96" height="96">' +
        '<div>' +
          '<h3>' + W.escapeHtml(i.title) + '</h3>' +
          (i.variant ? '<p class="cart-variant">' + W.escapeHtml(i.variant) + '</p>' : '') +
          '<div class="cart-item-actions">' +
            '<div class="qty">' +
              '<button type="button" data-act="dec" aria-label="Decrease">−</button>' +
              '<input type="number" value="' + i.qty + '" min="1" max="10" aria-label="Quantity">' +
              '<button type="button" data-act="inc" aria-label="Increase">+</button>' +
            '</div>' +
            '<button type="button" class="cart-remove" data-act="del">Remove</button>' +
          '</div>' +
        '</div>' +
        '<div class="cart-line-price">' + money(i.qty * i.price) + '</div>';

      var input = row.querySelector('input');
      row.querySelector('[data-act="dec"]').addEventListener('click', function () {
        W.setQty(i.slug, i.variant, i.qty - 1); render();
      });
      row.querySelector('[data-act="inc"]').addEventListener('click', function () {
        W.setQty(i.slug, i.variant, i.qty + 1); render();
      });
      row.querySelector('[data-act="del"]').addEventListener('click', function () {
        W.remove(i.slug, i.variant); render();
      });
      input.addEventListener('change', function () {
        W.setQty(i.slug, i.variant, parseInt(input.value, 10) || 1); render();
      });
      host.appendChild(row);
    });

    var sub = W.subtotal();
    var ship = shippingFor(sub);
    var total = Math.max(0, sub - discount) + ship;

    document.getElementById('sumSubtotal').textContent = money(sub);
    document.getElementById('sumShipping').textContent = sub === 0 ? '—' : (ship === 0 ? 'Free' : money(ship));
    document.getElementById('sumTotal').textContent = money(total);

    var dRow = document.getElementById('sumDiscountRow');
    if (discount > 0) {
      dRow.hidden = false;
      document.getElementById('sumDiscount').textContent = '-' + money(discount);
      document.getElementById('sumCouponName').textContent = '(' + couponCode + ')';
    } else {
      dRow.hidden = true;
    }

    var saveForm = document.getElementById('saveCartForm');
    if (saveForm) saveForm.hidden = items.length === 0;

    if (progress) {
      progress.hidden = sub === 0;
      if (sub > 0) {
        var pct = Math.min(100, Math.round((sub / FREE) * 100));
        document.getElementById('shipBar').style.width = pct + '%';
        document.getElementById('shipMsg').textContent = sub >= FREE
          ? 'Nice — you unlocked free shipping.'
          : 'Add ' + money(FREE - sub) + ' more for free shipping.';
      }
    }

    var btn = document.getElementById('checkoutBtn');
    btn.disabled = items.length === 0;
    btn.textContent = items.length === 0 ? 'Cart is empty' : 'Checkout · ' + money(total);
  }

  document.addEventListener('DOMContentLoaded', function () {
    render();
    document.addEventListener('cart:change', render);

    var couponForm = document.getElementById('couponForm');
    couponForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var note = document.getElementById('couponNote');
      var code = (document.getElementById('coupon').value || '').trim();
      if (!code) return;
      note.textContent = 'Checking…';
      note.className = 'form-note';
      fetch('/api/coupon', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: code, subtotal: window.Wagwell.subtotal() }),
      })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (res) {
          if (res.ok && res.d.ok) {
            discount = res.d.discountCents;
            couponCode = res.d.code;
            note.textContent = res.d.label + ' applied.';
            note.className = 'form-note ok';
          } else {
            discount = 0; couponCode = '';
            note.textContent = (res.d && res.d.error) || 'That code is not valid.';
            note.className = 'form-note err';
          }
          render();
        })
        .catch(function () {
          note.textContent = 'Could not check that code — try again.';
          note.className = 'form-note err';
        });
    });

    /* Save the cart for later — feeds the abandoned-cart recovery flow */
    var saveForm = document.getElementById('saveCartForm');
    if (saveForm) {
      saveForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var note = document.getElementById('saveNote');
        var email = (document.getElementById('saveEmail').value || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
          note.textContent = 'Please enter a valid email address.';
          note.className = 'form-note err';
          return;
        }
        note.textContent = 'Saving…';
        note.className = 'form-note';
        fetch('/api/cart', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: email,
            items: window.Wagwell.get().map(function (i) {
              return { slug: i.slug, qty: i.qty, variant: i.variant };
            }),
          }),
        })
          .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
          .then(function (res) {
            if (res.ok && res.d.ok) {
              note.textContent = 'Saved — we will email this cart to ' + email + '.';
              note.className = 'form-note ok';
              saveForm.querySelector('input').value = '';
            } else {
              note.textContent = (res.d && res.d.error) || 'Could not save that. Try again.';
              note.className = 'form-note err';
            }
          })
          .catch(function () {
            note.textContent = 'Network error. Try again in a moment.';
            note.className = 'form-note err';
          });
      });
    }

    document.getElementById('checkoutBtn').addEventListener('click', function () {
      var W = window.Wagwell;
      var btn = this;
      var note = document.getElementById('checkoutNote');
      var items = W.get();
      if (!items.length) return;

      btn.disabled = true;
      btn.textContent = 'Starting secure checkout…';
      note.textContent = '';
      note.className = 'form-note';

      fetch('/api/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          items: items.map(function (i) {
            return { slug: i.slug, qty: i.qty, variant: i.variant };
          }),
          coupon: couponCode || '',
        }),
      })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (res) {
          if (res.ok && res.d.url) {
            window.location.href = res.d.url;
          } else {
            btn.disabled = false;
            btn.textContent = 'Checkout';
            note.textContent = (res.d && res.d.error) || 'Checkout failed. Please try again.';
            note.className = 'form-note err';
          }
        })
        .catch(function () {
          btn.disabled = false;
          btn.textContent = 'Checkout';
          note.textContent = 'Network error. Check your connection and try again.';
          note.className = 'form-note err';
        });
    });
  });
})();
