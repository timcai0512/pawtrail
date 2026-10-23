/* Shop page — filter + sort (server-rendered grid, filtered client-side) */
(function () {
  'use strict';
  document.addEventListener('DOMContentLoaded', function () {
    var grid = document.getElementById('productGrid');
    var chips = document.getElementById('filters');
    var sort = document.getElementById('sort');
    var counter = document.getElementById('shopCount');
    var empty = document.getElementById('emptyState');
    if (!grid) return;

    var cards = Array.prototype.slice.call(grid.querySelectorAll('.card'));

    function params() {
      var q = new URLSearchParams(location.search);
      return { cat: q.get('cat') || 'all', sort: q.get('sort') || 'featured' };
    }

    function apply(cat, mode) {
      cards.forEach(function (c) {
        c.hidden = !(cat === 'all' || c.dataset.cat === cat);
      });

      var visible = cards.filter(function (c) { return !c.hidden; });
      if (mode === 'price-asc') visible.sort(function (a, b) { return a.dataset.price - b.dataset.price; });
      if (mode === 'price-desc') visible.sort(function (a, b) { return b.dataset.price - a.dataset.price; });
      visible.forEach(function (c) { grid.appendChild(c); });

      var n = visible.length;
      counter.textContent = n + (n === 1 ? ' product' : ' products');
      empty.hidden = n > 0;
    }

    var init = params();
    apply(init.cat, init.sort);
    if (sort) sort.value = init.sort;

    if (chips) {
      chips.addEventListener('click', function (e) {
        var btn = e.target.closest('.chip');
        if (!btn) return;
        chips.querySelectorAll('.chip').forEach(function (c) { c.classList.remove('is-active'); });
        btn.classList.add('is-active');
        apply(btn.dataset.filter, sort ? sort.value : 'featured');
        var q = new URLSearchParams(location.search);
        if (btn.dataset.filter === 'all') q.delete('cat'); else q.set('cat', btn.dataset.filter);
        history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : ''));
      });
      var activeChip = chips.querySelector('[data-filter="' + init.cat + '"]');
      if (activeChip) {
        chips.querySelectorAll('.chip').forEach(function (c) { c.classList.remove('is-active'); });
        activeChip.classList.add('is-active');
      }
    }

    if (sort) {
      sort.addEventListener('change', function () {
        var cur = chips && chips.querySelector('.chip.is-active');
        apply(cur ? cur.dataset.filter : 'all', sort.value);
      });
    }
  });
})();
