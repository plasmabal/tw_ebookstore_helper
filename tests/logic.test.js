/**
 * 純邏輯單元測試（無 Puppeteer、無瀏覽器）
 * 測試對象：content.js 匯出的 pure function
 */
const {
  TEH_promoteOrphanTags,
  TEH_reconcileRemovedBooks,
  TEH_evictRemovedBooks,
  TEH_extractDirectText,
  TEH_computePriceOptions
} = require('../content.js');

// ─── promoteOrphanTags ────────────────────────────────────────────────────────

describe('TEH_promoteOrphanTags', () => {
  test('空 removedTags → 回傳 changed: false，templates 不變', () => {
    const result = TEH_promoteOrphanTags([], { '1': ['奇幻'] }, ['舊標籤']);
    expect(result.changed).toBe(false);
    expect(result.templates).toEqual(['舊標籤']);
  });

  test('孤兒 tag（不在剩餘 pool 也不在 templates）應被升格並 changed: true', () => {
    const result = TEH_promoteOrphanTags(['孤兒'], {}, []);
    expect(result.changed).toBe(true);
    expect(result.templates).toContain('孤兒');
  });

  test('tag 仍在剩餘 pool → 不升格，changed: false', () => {
    const result = TEH_promoteOrphanTags(['奇幻'], { '2': ['奇幻'] }, []);
    expect(result.changed).toBe(false);
    expect(result.templates).not.toContain('奇幻');
  });

  test('tag 已在 templates → 不重複，changed: false', () => {
    const result = TEH_promoteOrphanTags(['已有'], {}, ['已有']);
    expect(result.changed).toBe(false);
  });

  test('升格後 templates 按 zh-TW 排序', () => {
    const result = TEH_promoteOrphanTags(['輕小說', '奇幻'], {}, []);
    expect(result.changed).toBe(true);
    const sorted = [...result.templates].sort((a, b) => a.localeCompare(b, 'zh-TW'));
    expect(result.templates).toEqual(sorted);
  });

  test('部分孤兒、部分仍有使用 → 只升格真正孤兒', () => {
    const result = TEH_promoteOrphanTags(['孤兒', '仍用'], { '1': ['仍用'] }, []);
    expect(result.changed).toBe(true);
    expect(result.templates).toContain('孤兒');
    expect(result.templates).not.toContain('仍用');
  });
});

// ─── reconcileRemovedBooks ────────────────────────────────────────────────────

describe('TEH_reconcileRemovedBooks', () => {
  const NOW = 1_800_000_000_000;
  const DAY = 24 * 60 * 60 * 1000;
  const reconcile = (data, ids) => TEH_reconcileRemovedBooks(data, new Set(ids), NOW);

  test('全部都在清單中且無標記 → 不需寫入', () => {
    expect(reconcile({ wishlistRemarks: { '1': 'a' } }, ['1', '2'])).toBeNull();
    expect(reconcile({}, ['1'])).toBeNull();
  });

  test('首次離開只新增標記；已標記者不更新時間', () => {
    const data = { wishlistRemarks: { '1': 'a' }, wishlistTags: { '2': ['t'] } };
    const updates = reconcile(data, ['9']);
    expect(updates).toEqual({ wishlistRemovedAt: { '1': NOW, '2': NOW } });
    expect(reconcile({ ...data, wishlistRemovedAt: { '1': NOW - DAY, '2': NOW - DAY } }, ['9'])).toBeNull();
  });

  test('重新出現 → 取消標記', () => {
    const data = { wishlistRemarks: { '1': 'a' }, wishlistRemovedAt: { '1': NOW - 40 * DAY } };
    expect(reconcile(data, ['1'])).toEqual({ wishlistRemovedAt: {} });
  });

  test('剛好滿 30 天才刪除，差 1 ms 仍保留', () => {
    const at = (since) => reconcile({ wishlistRemarks: { '1': 'a' }, wishlistRemovedAt: { '1': since } }, ['9']);
    expect(at(NOW - 30 * DAY + 1)).toBeNull();
    expect(at(NOW - 30 * DAY)).toEqual({ wishlistRemarks: {}, wishlistTags: {}, wishlistRemovedAt: {} });
  });

  test('expire 為 false 時，逾期資料只保留標記不刪除', () => {
    const data = { wishlistRemarks: { '1': 'a' }, wishlistRemovedAt: { '1': NOW - 31 * DAY } };
    expect(TEH_reconcileRemovedBooks(data, new Set(['9']), NOW, false)).toBeNull();
  });

  test('沒有備註與標籤的殘留標記會移除', () => {
    expect(reconcile({ wishlistRemovedAt: { '1': NOW } }, ['9'])).toEqual({ wishlistRemovedAt: {} });
  });
});

// ─── evictRemovedBooks ────────────────────────────────────────────────────────

describe('TEH_evictRemovedBooks', () => {
  const data = {
    wishlistRemarks: { '1': 'a', '2': 'b', '3': 'c', '4': 'd' },
    wishlistTags: { '2': ['t'] },
    wishlistRemovedAt: { '1': 300, '2': 100, '3': 200 }
  };
  const maxRemarks = (n) => (key, map) => key !== 'wishlistRemarks' || Object.keys(map).length <= n;

  test('放得下時不清除', () => {
    expect(TEH_evictRemovedBooks(data, new Set(), maxRemarks(4))).toBeNull();
  });

  test('由最早離開的開始，清到放得下為止', () => {
    const result = TEH_evictRemovedBooks(data, new Set(), maxRemarks(2));
    expect(result.data.wishlistRemarks).toEqual({ '1': 'a', '4': 'd' });
    expect(result.data.wishlistTags).toEqual({});
    expect(result.data.wishlistRemovedAt).toEqual({ '1': 300 });
    expect(result.evictedTags).toEqual(['t']);
    expect(result.count).toBe(2);
  });

  test('受保護的書籍不清除；清完仍放不下時完全不清除', () => {
    expect(TEH_evictRemovedBooks(data, new Set(['2']), maxRemarks(3)).data.wishlistRemarks).not.toHaveProperty('3');
    expect(TEH_evictRemovedBooks(data, new Set(), maxRemarks(0))).toBeNull();
  });

  test('只有標籤放不下時，不清除只有備註的書籍', () => {
    const noTags = (key, map) => key !== 'wishlistTags' || Object.keys(map).length === 0;
    expect(TEH_evictRemovedBooks({ ...data, wishlistRemovedAt: { '1': 1, '2': 2 } }, new Set(), noTags).data.wishlistRemarks)
      .toEqual({ '1': 'a', '3': 'c', '4': 'd' });
  });
});

// ─── extractDirectText ────────────────────────────────────────────────────────

describe('TEH_extractDirectText', () => {
  // 在 Node.js 沒有 DOM，用最小化物件模擬 element
  const TEXT_NODE = 3;

  test('只有 text node → trim 後回傳', () => {
    const el = { childNodes: [{ nodeType: TEXT_NODE, textContent: '  奇幻  ' }] };
    expect(TEH_extractDirectText(el)).toBe('奇幻');
  });

  test('多個 text node 合併', () => {
    const el = { childNodes: [
      { nodeType: TEXT_NODE, textContent: 'A' },
      { nodeType: TEXT_NODE, textContent: 'B' }
    ]};
    expect(TEH_extractDirectText(el)).toBe('AB');
  });

  test('非 text node 被過濾', () => {
    const el = { childNodes: [
      { nodeType: 1, textContent: 'ignore' },
      { nodeType: TEXT_NODE, textContent: '保留' }
    ]};
    expect(TEH_extractDirectText(el)).toBe('保留');
  });

  test('無 text node → 回傳空字串', () => {
    const el = { childNodes: [{ nodeType: 1, textContent: 'x' }] };
    expect(TEH_extractDirectText(el)).toBe('');
  });
});

// ─── computePriceOptions ──────────────────────────────────────────────────────

describe('TEH_computePriceOptions', () => {
  test('NT$299：75折=224, 8折=239, -50=249, token(2點)=334 → best 75折', () => {
    const { bestOption, options } = TEH_computePriceOptions(299, true);
    expect(options.find(o => o.id === 'd75').cost).toBe(224);
    expect(options.find(o => o.id === 'd80').cost).toBe(239);
    expect(options.find(o => o.id === 'm50').cost).toBe(249);
    expect(options.find(o => o.id === 'token').cost).toBe(334);
    expect(bestOption.id).toBe('d75');
  });

  test('NT$150：75折=113, 8折=120, -50=100, token(1點)=167 → best -50', () => {
    const { bestOption } = TEH_computePriceOptions(150, true);
    expect(bestOption.id).toBe('m50');
    expect(bestOption.cost).toBe(100);
  });

  test('NT$40：-50 最低不低於 0', () => {
    const { options } = TEH_computePriceOptions(40, true);
    expect(options.find(o => o.id === 'm50').cost).toBe(0);
  });

  test('isTokenApplicable=false → options 不含 token', () => {
    const { options } = TEH_computePriceOptions(299, false);
    expect(options.find(o => o.id === 'token')).toBeUndefined();
  });

  test('isTokenApplicable=undefined → 視為適用（預設行為）', () => {
    const { options } = TEH_computePriceOptions(299, undefined);
    expect(options.find(o => o.id === 'token')).toBeDefined();
  });
});
