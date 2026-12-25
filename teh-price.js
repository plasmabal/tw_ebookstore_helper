window.TEH = window.TEH || {};

(function() {
  const WIDGET_SELECTOR = '.teh-price-helper-container, .teh-best-price-hint';

  function injectPriceInfo(site) {
    try {
      if (!chrome.runtime?.id) return;
      if (typeof site.getPriceInfo !== 'function') return;
      const items = site.getPriceInfo(document) || [];

      // 先前已注入，但頁面後來才顯示不適用（如獨家優惠說明較晚載入、改為停止銷售）
      const containers = new Set(items.map(info => info.container));
      document.querySelectorAll(WIDGET_SELECTOR).forEach(el => {
        if (!containers.has(el.parentElement)) el.remove();
      });

      items.forEach(info => {
        if (!info.container) return;
        // 價格與領書適用性未變就略過；有變（如領書按鈕較晚載入）則重建
        const signature = `${info.price}|${info.isTokenApplicable}`;
        const existing = [...info.container.children].find(el => el.matches(WIDGET_SELECTOR));
        if (existing?.dataset.tehSignature === signature) return;
        existing?.remove();

        const { options, bestOption } = window.TEH.logic.computePriceOptions(info.price, info.isTokenApplicable);

        // 列表卡片、待購清單（空間受限）：顯示純文字提示
        if (info.container.closest('.listItem-box') || info.container.closest('.cart-list-item')) {
          const hint = document.createElement('span');
          hint.className = 'teh-best-price-hint';
          hint.textContent = `↳ ${bestOption.display}`;
          hint.dataset.tehSignature = signature;
          info.container.appendChild(hint);
          return;
        }

        // 詳情頁：完整 dropdown widget
        const container = document.createElement('div');
        container.className = 'teh-price-helper-container';
        container.dataset.tehSignature = signature;

        const button = document.createElement('button');
        button.className = 'teh-best-option-btn';
        button.textContent = `${bestOption.label} `;
        const arrow = document.createElement('span');
        arrow.className = 'teh-arrow';
        arrow.textContent = '▼';
        button.appendChild(arrow);

        const dropdown = document.createElement('div');
        dropdown.className = 'teh-price-dropdown';
        const ul = document.createElement('ul');

        options.forEach(opt => {
          const li = document.createElement('li');
          li.textContent = opt.display;
          if (opt.id === bestOption.id) {
            li.classList.add('teh-is-best');
            li.textContent += ' (最佳)';
          }
          ul.appendChild(li);
        });

        dropdown.appendChild(ul);
        container.appendChild(button);
        container.appendChild(dropdown);

        button.addEventListener('click', (e) => {
          e.stopPropagation();
          const isActive = container.classList.contains('teh-active');
          document.querySelectorAll('.teh-price-helper-container').forEach(el => el.classList.remove('teh-active'));
          if (!isActive) container.classList.add('teh-active');
        });

        info.container.appendChild(container);
      });
    } catch (e) {
      console.error('[TEH] Price injection error:', e);
    }
  }

  document.addEventListener('click', () => {
    document.querySelectorAll('.teh-price-helper-container.teh-active').forEach(el => {
      el.classList.remove('teh-active');
    });
  });

  window.TEH.price = { inject: injectPriceInfo };
})();
