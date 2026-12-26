// 黑白名單的共用規則，設定頁（management.js）與書籍頁的小視窗（teh-list-panel.js）共用。
// 條目格式：{ name, aliases?, note, tags }
window.TEH = window.TEH || {};

(function() {
  const stringsOf = (value) => (Array.isArray(value) ? value.filter(text => typeof text === 'string') : []);
  const aliasesOf = (item) => stringsOf(item?.aliases);
  const tagsOf = (item) => stringsOf(item?.tags);

  /** 條目的名稱與別名；略過非字串的異常內容 */
  const namesOf = (item) => stringsOf([item?.name, ...aliasesOf(item)]).map(name => name.trim());

  /** 可顯示的條目；略過異常內容 */
  const validItems = (list) => (list || []).filter(item => typeof item?.name === 'string');

  const findByName = (list, name) => (list || []).find(item => namesOf(item).includes(name));

  /**
   * 在最新名單中找出畫面上的條目：優先找內容完全相同的，其次找同名的。
   * 找不到，或同名的不只一筆而無法確定時回傳 -1，避免改到或刪到別筆。
   */
  function findItemIndex(list, item) {
    const exact = list.findIndex(i => JSON.stringify(i) === JSON.stringify(item));
    if (exact !== -1) return exact;
    const isSame = (i) => i?.name === item.name;
    return list.filter(isSame).length === 1 ? list.findIndex(isSame) : -1;
  }

  /** 名稱或別名已被同一份名單的其他條目使用時拋出錯誤；只檢查這次新增的名稱，原本就重複的舊條目仍可編輯 */
  function assertNoDuplicates(others, item, previous) {
    const existing = previous ? namesOf(previous) : [];
    namesOf(item).filter(name => !existing.includes(name)).forEach(name => {
      const owner = findByName(others, name);
      if (owner) throw new Error(`「${name}」已經在這份名單的「${owner.name}」中。`);
    });
  }

  /** 設定別名；沒有別名時省略 aliases */
  function withAliases({ aliases: _previous, ...item }, aliases) {
    return aliases.length ? { ...item, aliases } : item;
  }

  /**
   * 將編輯內容套用到最新的條目：只改使用者動過的欄位，別名與標籤以增減合併，保留編輯期間別處的變更。
   * original 為開始編輯時的內容。兩邊都改了備註時拋出錯誤，不覆蓋任何一方。
   */
  function applyEdit(latest, original, edited) {
    const merge = (now, before, after) => [
      ...now.filter(value => after.includes(value) || !before.includes(value)),
      ...after.filter(value => !before.includes(value) && !now.includes(value))
    ];
    const noteOf = (item) => (item.note || '').trim();
    const isNoteEdited = noteOf(edited) !== noteOf(original);
    if (isNoteEdited && ![noteOf(original), noteOf(edited)].includes(noteOf(latest))) {
      throw new Error(`「${original.name}」的備註在編輯期間已在別處改為：\n\n${noteOf(latest) || '（空白）'}\n\n請先複製這裡輸入的內容，取消編輯後再修改。`);
    }
    return withAliases({
      ...latest,
      name: edited.name,
      note: isNoteEdited ? edited.note : (latest.note || ''),
      tags: merge(tagsOf(latest), tagsOf(original), tagsOf(edited))
    }, merge(aliasesOf(latest), aliasesOf(original), aliasesOf(edited)).filter(alias => alias.trim() !== edited.name));
  }

  /** 同類型的另一份名單（黑名單 ↔ 優良名單） */
  const otherListKey = (key) => (key.endsWith('Blacklist') ? key.replace('Blacklist', 'Whitelist') : key.replace('Whitelist', 'Blacklist'));

  /**
   * 以最新資料修改 sync：重新讀取後交給 buildUpdates，避免用畫面上的舊資料覆蓋其他分頁或裝置的變更。
   * buildUpdates 回傳要寫入的內容，回傳 null 代表不需寫入。
   */
  const update = (keys, buildUpdates) => window.TEH.withSyncLock(async () => {
    const updates = buildUpdates(await window.TEH.readSync(keys));
    if (updates) await window.TEH.writeSync(updates);
    return updates;
  });

  function errorMessage(error, limits = '每份名單 8 KB，所有資料合計 100 KB') {
    return window.TEH.isQuotaError(error)
      ? `儲存失敗：資料量超過同步儲存空間限制（${limits}），請刪減部分條目或備註後再試。`
      : `儲存失敗：${error.message}`;
  }

  window.TEH.lists = {
    namesOf, aliasesOf, tagsOf, validItems, findByName, findItemIndex, assertNoDuplicates,
    withAliases, applyEdit, otherListKey, update, errorMessage
  };
})();
