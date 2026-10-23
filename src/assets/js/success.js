/* Order confirmation — reads ?session_id= and clears the cart */
(function () {
  'use strict';
  document.addEventListener('DOMContentLoaded', function () {
    var q = new URLSearchParams(location.search);
    var sid = q.get('session_id') || q.get('session');
    var order = q.get('order');

    if (order) {
      document.getElementById('orderCard').hidden = false;
      document.getElementById('tyOrder').textContent = order;
    }

    if (sid) {
      fetch('/api/order?session_id=' + encodeURIComponent(sid))
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d || !d.ok) return;
          var o = d.order;
          document.getElementById('orderCard').hidden = false;
          document.getElementById('tyOrder').textContent = o.order_number;
          document.getElementById('tyEmail').textContent = o.email;
          document.getElementById('tyTotal').textContent = window.Wagwell.money(o.total_cents);
          document.getElementById('tyStatus').textContent =
            { paid: 'Paid — packing now', fulfilled: 'Fulfilled', shipped: 'Shipped', refunded: 'Refunded' }[o.status] || o.status;
        })
        .catch(function () {});
    }

    if (window.Wagwell && (sid || order)) window.Wagwell.clear();
  });
})();
