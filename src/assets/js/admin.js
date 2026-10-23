/* Admin — token-gated order list, status + tracking updates, CSV export */
(function () {
  'use strict';

  var token = '';
  var orders = [];

  function esc(s) { return window.Wagwell.escapeHtml(String(s == null ? '' : s)); }
  function money(c) { return window.Wagwell.money(c || 0); }

  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ 'content-type': 'application/json' }, opts.headers || {},
      { 'x-admin-token': token });
    return fetch(path, opts).then(function (r) {
      if (r.status === 401) { lock(); throw new Error('Unauthorized'); }
      return r.json();
    });
  }

  function lock() {
    token = '';
    sessionStorage.removeItem('wagwell_admin_token');
    document.getElementById('panel').hidden = true;
    document.getElementById('gate').hidden = false;
  }

  function renderStats(s) {
    document.getElementById('stats').innerHTML = [
      ['Orders', s.orders], ['Revenue', money(s.revenue_cents)],
      ['AOV', money(s.aov_cents)], ['To pack', s.to_pack],
    ].map(function (r) {
      return '<div class="badge-card"><strong>' + esc(r[1]) + '</strong><span>' + esc(r[0]) + '</span></div>';
    }).join('');
  }

  function renderOrders() {
    var filter = document.getElementById('statusFilter').value;
    var rows = orders.filter(function (o) { return !filter || o.status === filter; });
    var tb = document.getElementById('orderRows');
    document.getElementById('adminEmpty').hidden = rows.length > 0;
    tb.innerHTML = rows.map(function (o) {
      return '<tr data-id="' + o.id + '">' +
        '<td><strong>' + esc(o.order_number) + '</strong></td>' +
        '<td>' + esc(o.created_at) + '</td>' +
        '<td>' + esc(o.email) + '<br><span style="color:var(--muted)">' + esc([o.ship_city, o.ship_state].filter(Boolean).join(', ')) + '</span></td>' +
        '<td>' + (o.items || []).map(function (i) { return i.qty + ' × ' + esc(i.title); }).join('<br>') + '</td>' +
        '<td>' + money(o.total_cents) + '</td>' +
        '<td><span class="tag tag-' + esc(o.status) + '">' + esc(o.status) + '</span></td>' +
        '<td><input class="track-input" value="' + esc(o.tracking_number || '') + '" placeholder="1Z…" data-track></td>' +
        '<td style="white-space:nowrap">' +
          '<button class="btn btn-ghost btn-sm" data-act="pick">Pick</button> ' +
          '<button class="btn btn-ghost btn-sm" data-act="ship">Save</button> ' +
          '<button class="btn btn-ghost btn-sm" data-act="cancel">Cancel order</button>' +
        '</td></tr>';
    }).join('');

    tb.querySelectorAll('tr').forEach(function (tr) {
      var id = tr.dataset.id;
      tr.querySelector('[data-act="ship"]').addEventListener('click', function () {
        var tracking = tr.querySelector('[data-track]').value.trim();
        api('/api/admin/order', {
          method: 'POST',
          body: JSON.stringify({ id: Number(id), status: 'fulfilled', tracking: tracking }),
        }).then(load).catch(function () { alert('Update failed'); });
      });
      tr.querySelector('[data-act="pick"]').addEventListener('click', function () {
        api('/api/admin/order', {
          method: 'POST',
          body: JSON.stringify({ id: Number(id), pick: true }),
        }).then(function (d) {
          window.prompt('Warehouse pick list (copy into your WMS):', d.picking || '');
        }).catch(function () { alert('Failed'); });
      });
    });
  }

  function load() {
    return api('/api/admin/orders').then(function (d) {
      if (!d.ok) return;
      orders = d.orders;
      renderStats(d.summary);
      renderOrders();
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var saved = sessionStorage.getItem('wagwell_admin_token');
    if (saved) { token = saved; }

    document.getElementById('gateBtn').addEventListener('click', function () {
      token = document.getElementById('token').value.trim();
      if (!token) return;
      api('/api/admin/orders')
        .then(function (d) {
          if (!d.ok) throw new Error('bad');
          sessionStorage.setItem('wagwell_admin_token', token);
          document.getElementById('gate').hidden = true;
          document.getElementById('panel').hidden = false;
          orders = d.orders;
          renderStats(d.summary);
          renderOrders();
        })
        .catch(function () {
          var n = document.getElementById('gateNote');
          n.textContent = 'Token rejected.';
          n.className = 'form-note err';
        });
    });

    document.getElementById('logoutBtn').addEventListener('click', lock);
    document.getElementById('statusFilter').addEventListener('change', renderOrders);
    document.getElementById('exportCsv').addEventListener('click', function () {
      var header = 'order_number,created_at,email,status,total_usd,ship_name,ship_line1,ship_line2,ship_city,ship_state,ship_zip,items\n';
      var body = orders.map(function (o) {
        var f = function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; };
        return [
          f(o.order_number), f(o.created_at), f(o.email), f(o.status), (o.total_cents / 100).toFixed(2),
          f(o.ship_name), f(o.ship_line1), f(o.ship_line2), f(o.ship_city), f(o.ship_state), f(o.ship_zip),
          f((o.items || []).map(function (i) { return i.qty + 'x ' + i.slug + (i.variant ? ' (' + i.variant + ')' : ''); }).join('; ')),
        ].join(',');
      }).join('\n');
      var blob = new Blob([header + body], { type: 'text/csv' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'pawtrail-orders.csv';
      a.click();
    });
  });
})();
