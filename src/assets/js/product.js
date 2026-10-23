/* Product detail — gallery, variant selection, add to cart */
(function () {
  'use strict';

  function selectedVariant() {
    var out = [];
    document.querySelectorAll('#pdpOptions fieldset').forEach(function (fs) {
      var checked = fs.querySelector('input:checked');
      if (checked) out.push(checked.value);
    });
    return out.join(' · ');
  }

  document.addEventListener('DOMContentLoaded', function () {
    var W = window.Wagwell;
    var main = document.getElementById('pdpMain');
    var slug = (document.getElementById('addToCart') || {}).dataset
      ? document.getElementById('addToCart').dataset.slug : null;

    document.querySelectorAll('.thumb').forEach(function (t) {
      t.addEventListener('click', function () {
        document.querySelectorAll('.thumb').forEach(function (x) { x.classList.remove('is-active'); });
        t.classList.add('is-active');
        if (main) main.src = t.dataset.full;
      });
    });

    /* Variant → image switching: picking a size whose SKU image exists swaps the main photo */
    var variantMap = {};
    try {
      var vj = document.getElementById('variantImages');
      if (vj) variantMap = JSON.parse(vj.textContent) || {};
    } catch (e) { variantMap = {}; }

    var optionsBox = document.getElementById('pdpOptions');
    if (optionsBox && main && Object.keys(variantMap).length) {
      optionsBox.addEventListener('change', function () {
        var checked = optionsBox.querySelectorAll('input:checked');
        for (var i = 0; i < checked.length; i++) {
          var url = variantMap[checked[i].value];
          if (url) {
            main.src = url;
            document.querySelectorAll('.thumb').forEach(function (x) { x.classList.remove('is-active'); });
            return;
          }
        }
      });
    }

    var qtyInput = document.getElementById('qty');
    var minus = document.getElementById('qtyMinus');
    var plus = document.getElementById('qtyPlus');
    function bump(d) {
      var v = Math.max(1, Math.min(10, (parseInt(qtyInput.value, 10) || 1) + d));
      qtyInput.value = v;
    }
    if (minus) minus.addEventListener('click', function () { bump(-1); });
    if (plus) plus.addEventListener('click', function () { bump(1); });

    var add = document.getElementById('addToCart');
    if (add) {
      add.addEventListener('click', function () {
        var priceEl = document.getElementById('pdpPrice');
        W.add({
          slug: add.dataset.slug,
          title: document.querySelector('.pdp-buy h1').textContent.trim(),
          price: Math.round(parseFloat(priceEl.dataset.price) * 100),
          image: document.getElementById('pdpMain').getAttribute('src'),
          variant: selectedVariant(),
          qty: Math.max(1, Math.min(10, parseInt(qtyInput.value, 10) || 1)),
        });
        W.toast('Added to cart');
        add.textContent = 'Added ✓';
        setTimeout(function () { add.textContent = 'Add to cart'; }, 1600);
      });
    }

    /* Buy-now shortcut: same cart, straight to checkout */
    void slug;
  });
})();
