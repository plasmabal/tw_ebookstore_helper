// Pure functions — no IIFE-scoped state; can be required in Node.js for unit testing.

function TEH_promoteOrphanTags(removedTags, remainingTagsMap, templates) {
  if (!removedTags.length) return { templates, changed: false };
  const remainingPool = new Set(Object.values(remainingTagsMap).flat());
  const templateSet = new Set(templates);
  let promoted = false;
  removedTags.forEach(tag => {
    if (!remainingPool.has(tag) && !templateSet.has(tag)) {
      templateSet.add(tag);
      promoted = true;
    }
  });
  if (!promoted) return { templates, changed: false };
  return {
    templates: [...templateSet].sort((a, b) => a.localeCompare(b, 'zh-TW')),
    changed: true
  };
}

const TEH_REMOVED_BOOK_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 依目前待購清單中的書籍，更新「離開清單」標記並清除逾期資料。
 * 離開清單的書籍先記錄時間（wishlistRemovedAt），滿 30 天才刪除；期間重新出現即取消標記。
 *
 * @param {object} data       wishlistRemarks / wishlistTags / wishlistTagTemplates / wishlistRemovedAt
 * @param {Set<string>} currentIds  目前在清單中的 bookId
 * @param {number} now        目前時間（ms）
 * @param {boolean} expire    是否刪除逾期資料；false 時只更新標記
 * @returns {object|null}     需要寫入的 key；無變動時為 null
 */
function TEH_reconcileRemovedBooks(data, currentIds, now, expire = true) {
  const remarks = { ...data.wishlistRemarks };
  const tags = { ...data.wishlistTags };
  const previous = data.wishlistRemovedAt || {};
  const removedAt = {};
  const expiredIds = [];

  new Set([...Object.keys(remarks), ...Object.keys(tags)]).forEach(id => {
    if (currentIds.has(id)) return;
    const since = previous[id] ?? now;
    if (expire && now - since >= TEH_REMOVED_BOOK_RETENTION_MS) expiredIds.push(id);
    else removedAt[id] = since;
  });

  const updates = {};
  if (expiredIds.length) {
    const expiredTags = expiredIds.flatMap(id => tags[id] || []);
    expiredIds.forEach(id => { delete remarks[id]; delete tags[id]; });
    updates.wishlistRemarks = remarks;
    updates.wishlistTags = tags;
    const promoted = TEH_promoteOrphanTags(expiredTags, tags, data.wishlistTagTemplates || []);
    if (promoted.changed) updates.wishlistTagTemplates = promoted.templates;
  }

  const ids = Object.keys(removedAt);
  const markersChanged = ids.length !== Object.keys(previous).length || ids.some(id => !(id in previous));
  if (markersChanged) updates.wishlistRemovedAt = removedAt;
  return Object.keys(updates).length ? updates : null;
}

/**
 * 空間不足時，從最早離開清單的書籍開始清除，直到備註與標籤都放得下。
 * 全部清除仍放不下時不清除任何資料。
 *
 * @param {object} data       wishlistRemarks / wishlistTags / wishlistRemovedAt
 * @param {Set<string>} protectedIds  不可清除的 bookId（在清單中或正在編輯）
 * @param {function(string, object): boolean} fits  判斷 key 的內容是否放得下
 * @returns {{ data: object, evictedTags: string[], count: number }|null}  不需或無法清除時為 null
 */
function TEH_evictRemovedBooks(data, protectedIds, fits) {
  const remarks = { ...data.wishlistRemarks };
  const tags = { ...data.wishlistTags };
  const removedAt = { ...data.wishlistRemovedAt };
  const evictedTags = [];
  let count = 0;

  const oldestFirst = Object.keys(removedAt)
    .filter(id => !protectedIds.has(id))
    .sort((a, b) => removedAt[a] - removedAt[b]);

  for (;;) {
    const overfull = [['wishlistRemarks', remarks], ['wishlistTags', tags]]
      .filter(([key, map]) => !fits(key, map)).map(([, map]) => map);
    if (overfull.length === 0) break;
    const id = oldestFirst.find(id => overfull.some(map => id in map));
    if (!id) return null;
    evictedTags.push(...(tags[id] || []));
    delete remarks[id];
    delete tags[id];
    delete removedAt[id];
    count++;
  }
  if (count === 0) return null;
  return {
    data: { wishlistRemarks: remarks, wishlistTags: tags, wishlistRemovedAt: removedAt },
    evictedTags, count
  };
}

function TEH_extractDirectText(el) {
  return Array.from(el.childNodes)
    .filter(n => n.nodeType === 3 /* TEXT_NODE */)
    .map(n => n.textContent.trim())
    .join('').trim();
}

// 回傳 sorted options 與 bestOption（常數不動，僅封裝計算邏輯供測試）
function TEH_computePriceOptions(price, isTokenApplicable) {
  const costPerToken = 167;
  const maxPricePerToken = 250;
  const pointsNeeded = Math.ceil(price / maxPricePerToken);
  const tokenCost = pointsNeeded * costPerToken;
  const options = [
    { id: 'd75',   label: '75折',  cost: Math.round(price * 0.75), display: `75折: ${Math.round(price * 0.75)}` },
    { id: 'd80',   label: '8折',   cost: Math.round(price * 0.80), display: `8折: ${Math.round(price * 0.80)}` },
    { id: 'm50',   label: '-50',   cost: Math.max(0, price - 50),  display: `-50: ${Math.max(0, price - 50)}` }
  ];
  if (isTokenApplicable !== false) {
    options.push({ id: 'token', label: `領書額度 ${pointsNeeded} 點`, cost: tokenCost, display: `領書額度 ${pointsNeeded} 點 ($${tokenCost})` });
  }
  const bestOption = options.reduce((prev, curr) => (prev.cost <= curr.cost ? prev : curr));
  return { options, bestOption };
}

if (typeof module !== 'undefined') {
  module.exports = { TEH_promoteOrphanTags, TEH_reconcileRemovedBooks, TEH_evictRemovedBooks, TEH_extractDirectText, TEH_computePriceOptions };
}

// 掛到 window.TEH.logic 讓其他模組以顯式命名空間取用（runtime 呼叫，載入順序無虞）
if (typeof window !== 'undefined') {
  window.TEH = window.TEH || {};
  window.TEH.logic = {
    promoteOrphanTags:     TEH_promoteOrphanTags,
    reconcileRemovedBooks: TEH_reconcileRemovedBooks,
    evictRemovedBooks:     TEH_evictRemovedBooks,
    extractDirectText:     TEH_extractDirectText,
    computePriceOptions:   TEH_computePriceOptions
  };
}

// ─── Content Script Orchestrator ─────────────────────────────────────────────

if (typeof window !== 'undefined') (function() {
  const site = window.TEH?.findSite();
  if (!site) return;

  let timeout = null;

  function run(refreshExisting = false) {
    window.TEH.price.inject(site);
    window.TEH.blacklist.check(site);
    window.TEH.wishlist.handleButton();
    window.TEH.wishlist.inject(refreshExisting);
    window.TEH.wishlist.injectDetailNote();
  }

  window.TEH.storage.initStorage(run);

  window.addEventListener('hashchange', () => {
    window.TEH.wishlist.resetReconcile();
    window.TEH.state.activeTagFilters.clear();
    run();
  });

  // debounce 後再等瀏覽器空檔執行，降低動態頁面上全文件掃描的干擾
  function scheduleRun() {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => run(), { timeout: 500 });
    else run();
  }

  const observer = new MutationObserver(() => {
    if (timeout) clearTimeout(timeout);
    timeout = setTimeout(scheduleRun, 300);
  });
  observer.observe(document.body, { childList: true, subtree: true });
})();
