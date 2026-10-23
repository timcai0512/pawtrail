/* Order lookup by email + order number */
(function () {
  'use strict';
  document.addEventListener('DOMContentLoaded', function () {
    var form = document.getElementById('trackForm');
    if (!form) return;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var note = document.getElementById('trackNote');
      var box = document.getElementById('trackResult');
      var email = document.getElementById('tEmail').value.trim();
      var order = document.getElementById('tOrder').value.trim();
      if (!email || !order) {
        note.textContent = 'Both fields are required.';
        note.className = 'form-note err';
        return;
      }
      note.textContent = 'Looking…';
      note.className = 'form-note';
      box.hidden = true;

      fetch('/api/order/lookup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email, order: order }),
      })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (res) {
          if (!res.ok || !res.d.ok) {
            note.textContent = (res.d && res.d.error) || 'We could not find that order.';
            note.className = 'form-note err';
            return;
          }
          var o = res.d.order;
          note.textContent = '';
          box.hidden = false;
          var rows = [
            ['Order', o.order_number],
            ['Placed', o.created_at],
            ['Status', { paid: 'Paid — packing now', fulfilled: 'Fulfilled', shipped: 'Shipped', refunded: 'Refunded' }[o.status] || o.status],
            ['Total', window.Wagwell.money(o.total_cents)],
            ['Items', (o.items || []).map(function (i) { return i.qty + ' × ' + i.title; }).join(', ')],
          ];
          if (o.tracking_number) {
            rows.push(['Tracking', o.carrier ? o.carrier + ' ' + o.tracking_number : o.tracking_number]);
          }
          box.innerHTML = rows.map(function (r) {
            return '<div class="row"><span>' + r[0] + '</span><strong>' +
              window.Wagwell.escapeHtml(String(r[1])) + '</strong></div>';
          }).join('') + (o.tracking_url
            ? '<a class="btn btn-outline btn-sm" href="' + window.Wagwell.escapeHtml(o.tracking_url) + '" target="_blank" rel="noopener">Track package</a>'
            : '');
        })
        .catch(function () {
          note.textContent = 'Network error. Try again in a moment.';
          note.className = 'form-note err';
        });
    });
  });
})();
