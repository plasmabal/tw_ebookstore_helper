// --- Constants & Shared State ---

// key 清單定義於 teh-constants.js（單一來源，與 content scripts 共用）
const LIST_KEYS = window.TEH.LIST_KEYS;
const SCHEMA_VERSIONS = ['0.1.0', '0.2.0'];
const CURRENT_SCHEMA = '0.2.0';

// 統一的 sync 更新：每次都重新讀取最新資料再修改，避免用畫面上的舊資料覆蓋
// 其他分頁或裝置的變更。buildUpdates 回傳要寫入的內容，回傳 null 代表不需寫入。
// 失敗（如超過空間上限）時提示使用者。
async function updateSync(keys, buildUpdates, onSuccess) {
  let updates;
  try {
    updates = await window.TEH.withSyncLock(async () => {
      const result = buildUpdates(await window.TEH.readSync(keys));
      if (result) await window.TEH.writeSync(result);
      return result;
    });
  } catch (e) {
    alertSaveError(e, '每份名單 8 KB，所有資料合計 100 KB');
    return;
  }
  if (updates && onSuccess) onSuccess();
}

const WISHLIST_LIMITS = '每本書的備註與標籤合計 8 KB，所有資料合計 100 KB';

// 更新待購清單的標籤；buildChanges 的格式見 teh-books.js 的 updateBooks
async function updateWishlist(buildChanges, onSuccess) {
  try {
    await window.TEH.updateBooks(buildChanges);
  } catch (e) {
    alertSaveError(e, WISHLIST_LIMITS);
    return;
  }
  await onSuccess();
}

function alertSaveError(error, limits) {
  alert(window.TEH.isQuotaError(error)
    ? `❌ 儲存失敗：資料量超過同步儲存空間限制（${limits}），請刪減部分條目或備註後再試。`
    : `❌ 儲存失敗：${error.message}`);
}

// 在最新清單中找出畫面上的條目：優先找內容完全相同的，其次找同名的；找不到回傳 -1
function findItemIndex(list, item) {
  const exact = list.findIndex(i => JSON.stringify(i) === JSON.stringify(item));
  return exact !== -1 ? exact : list.findIndex(i => i.name === item.name);
}

const namesOf = (item) => [item.name, ...(item.aliases || [])];

/** 組成要儲存的條目；沒有別名時省略 aliases */
function buildItem(nameInput, aliasInput, noteInput, tagInput) {
  const name = nameInput.value.trim();
  const aliases = aliasInput.getTags({ includePending: true }).filter(alias => alias !== name);
  return { name, ...(aliases.length && { aliases }), note: noteInput.value.trim(), tags: tagInput.getTags() };
}

/** 名稱或別名已被同一份名單的其他條目使用時拋出錯誤；只檢查這次新增的名稱，原本就重複的舊條目仍可編輯 */
function assertNoDuplicates(others, item, previous) {
  const added = namesOf(item).filter(name => !previous || !namesOf(previous).includes(name));
  for (const name of added) {
    const owner = others.find(other => namesOf(other).includes(name));
    if (owner) throw new Error(`「${name}」已經在這份名單的「${owner.name}」中。`);
  }
}

// Shared tag pool - mutated in loadSettings(), read by createTagChipInput()
let listTagPool = [];

// --- DOM References ---

const navItems = document.querySelectorAll('.nav-item');
const configSections = document.querySelectorAll('.config-section');

// --- Tab Switching Logic ---

navItems.forEach(item => {
  item.addEventListener('click', () => {
    const targetId = item.getAttribute('data-target');

    navItems.forEach(nav => nav.classList.remove('active'));
    item.classList.add('active');

    configSections.forEach(section => {
      section.classList.remove('active');
      if (section.id === targetId) section.classList.add('active');
    });

    if (targetId === 'section-list-tags') loadListTagManager();
    if (targetId === 'section-wishlist-tags') loadWishlistTagManager();
    if (targetId === 'section-readmoo') loadReadmooSettings();
  });
});

// --- Migration System ---

const MIGRATIONS = {
  '0.2.0': () => new Promise((resolve, reject) => {
    chrome.storage.sync.get(LIST_KEYS, (res) => {
      const updates = {};
      LIST_KEYS.forEach(key => {
        if (Array.isArray(res[key])) {
          updates[key] = res[key].map(item => ({ ...item, tags: item.tags || [] }));
        }
      });
      chrome.storage.sync.set(updates, () => {
        if (chrome.runtime?.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve();
      });
    });
  })
};

async function runMigrations() {
  const res = await chrome.storage.sync.get(['schemaVersion']);
  const current = res.schemaVersion || '0.1.0';
  const currentIdx = SCHEMA_VERSIONS.indexOf(current);
  // If version is unknown (future), don't run any migrations
  const startIdx = currentIdx === -1 ? SCHEMA_VERSIONS.length : currentIdx + 1;
  for (const version of SCHEMA_VERSIONS.slice(startIdx)) {
    const fn = MIGRATIONS[version];
    if (!fn) continue;
    try {
      await fn();
    } catch (e) {
      // 遷移寫入失敗：不更新 schemaVersion，讓下次開啟 options 頁時重試
      console.warn(`TEH: migration to ${version} failed`, e);
      return;
    }
  }
  await chrome.storage.sync.set({ schemaVersion: CURRENT_SCHEMA });
}

// --- Settings Loading ---

async function loadSettings() {
  try {
    const res = await window.TEH.readSync(LIST_KEYS);
    const pubBlack  = res.publisherBlacklist || [];
    const authorBlack = res.authorBlacklist  || [];
    const pubWhite  = res.publisherWhitelist || [];
    const authorWhite = res.authorWhitelist  || [];

    // Rebuild shared tag pool from all list items
    const allTags = new Set();
    [...pubBlack, ...authorBlack, ...pubWhite, ...authorWhite].forEach(item => {
      (item.tags || []).forEach(t => allTags.add(t));
    });
    listTagPool.splice(0, listTagPool.length, ...allTags);

    renderList(document.getElementById('pub-list'),        pubBlack,   'publisherBlacklist');
    renderList(document.getElementById('author-list'),     authorBlack, 'authorBlacklist');
    renderList(document.getElementById('white-pub-list'),  pubWhite,   'publisherWhitelist');
    renderList(document.getElementById('white-author-list'), authorWhite, 'authorWhitelist');

    document.getElementById('count-pub-black').textContent   = pubBlack.length;
    document.getElementById('count-author-black').textContent = authorBlack.length;
    document.getElementById('count-pub-white').textContent   = pubWhite.length;
    document.getElementById('count-author-white').textContent = authorWhite.length;

    const leftovers = await window.TEH.getLeftovers();
    document.getElementById('local-data-notice').hidden = Object.keys(leftovers).length === 0;
    await loadWishlistNotices();
  } catch (e) {
    console.warn('TEH: failed to load settings', e);
  }
}

async function loadWishlistNotices() {
  const { unsynced } = await window.TEH.readBooks();
  const notice = document.getElementById('unsynced-books-notice');
  notice.hidden = unsynced === 0;
  notice.textContent = `⚠️ 待購清單有 ${unsynced} 本書的備註與標籤超過空間上限（每本 8 KB、最多 490 本，所有資料合計 100 KB），`
    + '尚未轉換為新格式，可能無法同步到其他裝置。請先匯出備份；縮短或刪除部分備註後會自動處理。';
  if (await window.TEH.hasMigrationNotice()) {
    document.getElementById('migration-notice').hidden = false;
    setTimeout(() => window.TEH.dismissMigrationNotice().catch(() => {}), 5000); // 停留一段時間才算看過
  }
}

// 編輯中不重繪，避免清掉使用者正在輸入的內容
function refreshUnlessEditing() {
  if (!document.querySelector('.item-edit-row')) loadSettings();
}

// 其他分頁或裝置變更名單時更新畫面
window.TEH.onDataChanged(LIST_KEYS, refreshUnlessEditing);
window.TEH.onBooksChanged(() => loadWishlistNotices().catch(e => console.warn('TEH: failed to load notices', e)));

// --- Tag Chip Input Component ---

function createTagChipInput(initialTags = []) {
  return window.TEH.createChipInput({
    classes: {
      wrapper:         'tag-chip-input-wrapper',
      chipsRow:        'tag-chips-row',
      textInput:       'tag-text-input',
      dropdown:        'tag-autocomplete-dropdown',
      chip:            'tag-chip',
      chipRemove:      'tag-chip-remove',
      ariaRemoveLabel: (tag) => `移除 ${tag}`
    },
    getSuggestions: (q, currentTags) =>
      listTagPool.filter(t => t.toLowerCase().includes(q) && !currentTags.includes(t)),
    placeholder: '新增標籤 (Enter 確認)…',
    maxSuggestions: 8,
    initialTags
  });
}

function createAliasInput(initialAliases = []) {
  return window.TEH.createChipInput({
    classes: {
      wrapper:         'tag-chip-input-wrapper alias-input-wrapper',
      chipsRow:        'tag-chips-row',
      textInput:       'alias-text-input',
      dropdown:        'tag-autocomplete-dropdown',
      chip:            'tag-chip',
      chipRemove:      'tag-chip-remove',
      ariaRemoveLabel: (alias) => `移除別名 ${alias}`
    },
    getSuggestions: () => [],
    placeholder: '別名：其他網站的寫法 (選填，Enter 確認)…',
    initialTags: initialAliases,
    maxLength: 100,
    splitOnComma: false // 外文名稱可能含逗號
  });
}

// --- List Rendering ---

function renderList(container, items, storageKey) {
  // 編輯中的條目沿用原本的元素，保留尚未儲存的內容
  const editing = [...container.children].filter(li => li.querySelector('.item-edit-row'));

  const rows = items.map(item => {
    const index = editing.findIndex(li => li.dataset.name === item.name);
    if (index !== -1) return editing.splice(index, 1)[0];
    const li = document.createElement('li');
    li.dataset.name = item.name;
    li.appendChild(buildDisplayRow(item, storageKey, li));
    return li;
  });
  // 剩下的是已在別處刪除、但仍在編輯的條目
  container.replaceChildren(...rows, ...editing);
}

function buildDisplayRow(item, storageKey, li) {
  const row = document.createElement('div');
  row.className = 'item-display-row';

  const contentDiv = document.createElement('div');
  contentDiv.className = 'item-content';

  const nameSpan = document.createElement('span');
  nameSpan.className = 'item-name';
  nameSpan.textContent = item.name;

  const heading = document.createElement('div');
  heading.className = 'item-heading';
  heading.appendChild(nameSpan);
  if (item.aliases?.length) {
    const aliasSpan = document.createElement('span');
    aliasSpan.className = 'item-aliases';
    aliasSpan.textContent = `別名：${item.aliases.join('、')}`;
    heading.appendChild(aliasSpan);
  }
  contentDiv.appendChild(heading);

  if (item.note) {
    const noteSpan = document.createElement('span');
    noteSpan.className = 'item-note';
    noteSpan.textContent = item.note;
    contentDiv.appendChild(noteSpan);
  }

  if (item.tags && item.tags.length > 0) {
    const tagsDiv = document.createElement('div');
    tagsDiv.className = 'item-tags';
    item.tags.forEach(tag => {
      const chip = document.createElement('span');
      chip.className = 'item-tag-chip';
      chip.textContent = tag;
      tagsDiv.appendChild(chip);
    });
    contentDiv.appendChild(tagsDiv);
  }

  const actionsDiv = document.createElement('div');
  actionsDiv.className = 'item-actions';

  const editBtn = document.createElement('button');
  editBtn.className = 'edit-btn';
  editBtn.title = '編輯';
  editBtn.textContent = '✏️';
  editBtn.addEventListener('click', () => {
    li.innerHTML = '';
    li.appendChild(buildEditRow(item, storageKey, li));
  });

  const delBtn = document.createElement('button');
  delBtn.className = 'delete-btn';
  delBtn.title = '刪除';
  delBtn.textContent = '🗑️';
  delBtn.addEventListener('click', () => {
    updateSync([storageKey], (res) => {
      const list = res[storageKey] || [];
      const index = findItemIndex(list, item);
      return index === -1 ? null : { [storageKey]: list.toSpliced(index, 1) };
    }, loadSettings);
  });

  actionsDiv.appendChild(editBtn);
  actionsDiv.appendChild(delBtn);
  row.appendChild(contentDiv);
  row.appendChild(actionsDiv);

  return row;
}

function buildEditRow(item, storageKey, li) {
  const row = document.createElement('div');
  row.className = 'item-edit-row';

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'edit-name-input';
  nameInput.value = item.name;
  nameInput.placeholder = '名稱 (必填)';

  const aliasInput = createAliasInput(item.aliases);

  const noteTextarea = document.createElement('textarea');
  noteTextarea.className = 'edit-note-textarea';
  noteTextarea.value = item.note || '';
  noteTextarea.placeholder = '備註 (選填)';
  noteTextarea.rows = 3;

  const tagInput = createTagChipInput(item.tags || []);

  const actionsDiv = document.createElement('div');
  actionsDiv.className = 'edit-actions';

  const saveBtn = document.createElement('button');
  saveBtn.className = 'btn-save-edit';
  saveBtn.textContent = '儲存';
  saveBtn.addEventListener('click', () => {
    const edited = buildItem(nameInput, aliasInput, noteTextarea, tagInput);
    if (!edited.name) return;
    updateSync([storageKey], (res) => {
      const list = res[storageKey] || [];
      const index = findItemIndex(list, item);
      assertNoDuplicates(list.filter((_, i) => i !== index), edited, item);
      // 條目已在別處刪除時重新加入，不丟棄使用者剛編輯的內容
      return { [storageKey]: index === -1 ? [...list, edited] : list.with(index, edited) };
    }, () => {
      li.replaceChildren(); // 結束這筆的編輯狀態，讓它重新繪製
      loadSettings();
    });
  });

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'btn-cancel-edit';
  cancelBtn.textContent = '取消';
  cancelBtn.addEventListener('click', () => {
    li.innerHTML = '';
    li.appendChild(buildDisplayRow(item, storageKey, li));
    refreshUnlessEditing(); // 補上編輯期間略過的更新
  });

  actionsDiv.appendChild(saveBtn);
  actionsDiv.appendChild(cancelBtn);

  row.appendChild(nameInput);
  row.appendChild(aliasInput);
  row.appendChild(noteTextarea);
  row.appendChild(tagInput);
  row.appendChild(actionsDiv);

  nameInput.focus();
  return row;
}

// --- Add Item Handlers ---

function setupSection(inputId, noteId, buttonId, storageKey) {
  const input  = document.getElementById(inputId);
  const note   = document.getElementById(noteId);
  const button = document.getElementById(buttonId);

  const aliasInput = createAliasInput();
  input.after(aliasInput);
  const tagInput = createTagChipInput();
  button.before(tagInput);

  const doAdd = () => addItem(input, aliasInput, note, tagInput, storageKey);
  // keydown + isComposing：避免中文輸入法 Enter 選字時提前送出
  // Shift+Enter 保留給備註欄換行
  const onEnter = (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    doAdd();
  };
  button.addEventListener('click', doAdd);
  input.addEventListener('keydown', onEnter);
  note.addEventListener('keydown',  onEnter);
}

function addItem(input, aliasInput, note, tagInput, storageKey) {
  const item = buildItem(input, aliasInput, note, tagInput);
  if (!item.name) return;

  updateSync([storageKey], (res) => {
    const list = res[storageKey] || [];
    assertNoDuplicates(list, item);
    return { [storageKey]: [...list, item] };
  }, () => {
    input.value = '';
    aliasInput.reset();
    note.value  = '';
    tagInput.reset();
    loadSettings();
  });
}

setupSection('pub-input',        'pub-note',        'add-pub',        'publisherBlacklist');
setupSection('author-input',     'author-note',     'add-author',     'authorBlacklist');
setupSection('white-pub-input',  'white-pub-note',  'add-white-pub',  'publisherWhitelist');
setupSection('white-author-input', 'white-author-note', 'add-white-author', 'authorWhitelist');

// --- Tag Manager ---

async function loadListTagManager() {
  const el = document.getElementById('list-tag-manager');
  if (!el) return;

  const res = await window.TEH.readSync(LIST_KEYS);
  const tagCounts = Object.create(null); // 避免與 constructor 等內建屬性同名
  LIST_KEYS.forEach(key => {
    (res[key] || []).forEach(item => {
      (item.tags || []).forEach(tag => {
        tagCounts[tag] = (tagCounts[tag] || 0) + 1;
      });
    });
  });
  renderTagManagerContent(el, tagCounts, renameListTag, deleteListTag);
}

async function loadWishlistTagManager() {
  const el = document.getElementById('wishlist-tag-manager');
  if (!el) return;

  const res = await window.TEH.readSync(['wishlistTagTemplates']);
  const { data } = await window.TEH.readBooks();
  const tagCounts = Object.create(null); // 避免與 constructor 等內建屬性同名
  Object.values(data.wishlistTags).forEach(tags => {
    tags.forEach(tag => {
      tagCounts[tag] = (tagCounts[tag] || 0) + 1;
    });
  });
  const templates = res.wishlistTagTemplates || [];
  renderWishlistTagManagerContent(el, tagCounts, templates, renameWishlistTag, deleteWishlistTag);
}

function renderWishlistTagManagerContent(containerEl, tagCounts, templateTags, onRename, onDelete) {
  containerEl.innerHTML = '';

  const activeTags = Object.keys(tagCounts).sort((a, b) => {
    const diff = tagCounts[b] - tagCounts[a];
    return diff !== 0 ? diff : a.localeCompare(b, 'zh-TW');
  });

  const activeSet = new Set(activeTags);
  const templateOnlyTags = templateTags
    .filter(t => !activeSet.has(t))
    .sort((a, b) => a.localeCompare(b, 'zh-TW'));

  if (activeTags.length === 0 && templateOnlyTags.length === 0) {
    const p = document.createElement('p');
    p.className = 'tag-manager-empty';
    p.textContent = '尚無標籤。在新增備註時可加入標籤。';
    containerEl.appendChild(p);
    return;
  }

  const ul = document.createElement('ul');
  ul.className = 'tag-manager-list';

  activeTags.forEach(tag => {
    ul.appendChild(buildWishlistTagItem(tag, `${tagCounts[tag]} 本`, onRename, onDelete));
  });

  if (templateOnlyTags.length > 0) {
    if (activeTags.length > 0) {
      const sep = document.createElement('li');
      sep.className = 'tag-manager-separator';
      sep.textContent = '── 已儲存（目前無待購書籍）──';
      ul.appendChild(sep);
    }
    templateOnlyTags.forEach(tag => {
      ul.appendChild(buildWishlistTagItem(tag, '(0 本)', onRename, onDelete));
    });
  }

  containerEl.appendChild(ul);
}

function buildTagManagerItem({ tag, countLabel, onRename, onDelete, confirmMessage }) {
  const li = document.createElement('li');
  li.className = 'tag-manager-item';

  const nameSpan = document.createElement('span');
  nameSpan.className = 'tag-manager-name';
  nameSpan.textContent = tag;

  const countSpan = document.createElement('span');
  countSpan.className = 'tag-manager-count';
  countSpan.textContent = countLabel;

  const renameBtn = document.createElement('button');
  renameBtn.className = 'btn-tag-rename';
  renameBtn.textContent = '重命名';
  renameBtn.addEventListener('click', () => startInlineRename(li, tag, nameSpan, renameBtn, deleteBtn, onRename));

  const deleteBtn = document.createElement('button');
  deleteBtn.className = 'btn-tag-delete';
  deleteBtn.textContent = '刪除';
  deleteBtn.addEventListener('click', () => { if (confirm(confirmMessage)) onDelete(tag); });

  li.appendChild(nameSpan);
  li.appendChild(countSpan);
  li.appendChild(renameBtn);
  li.appendChild(deleteBtn);
  return li;
}

function buildWishlistTagItem(tag, countLabel, onRename, onDelete) {
  const confirmMessage = countLabel === '(0 本)'
    ? `確定要刪除儲存的標籤「${tag}」？`
    : `確定要刪除標籤「${tag}」？\n此標籤將從所有含有此標籤的書籍中移除。`;
  return buildTagManagerItem({ tag, countLabel, onRename, onDelete, confirmMessage });
}

function renderTagManagerContent(containerEl, tagCounts, onRename, onDelete) {
  containerEl.innerHTML = '';
  const tags = Object.keys(tagCounts).sort();

  if (tags.length === 0) {
    const p = document.createElement('p');
    p.className = 'tag-manager-empty';
    p.textContent = '尚無標籤。在新增條目時可加入標籤。';
    containerEl.appendChild(p);
    return;
  }

  const ul = document.createElement('ul');
  ul.className = 'tag-manager-list';

  tags.forEach(tag => {
    ul.appendChild(buildTagManagerItem({
      tag,
      countLabel: `${tagCounts[tag]} 個條目`,
      onRename,
      onDelete,
      confirmMessage: `確定要刪除標籤「${tag}」？\n此標籤將從所有 ${tagCounts[tag]} 個條目中移除。`
    }));
  });

  containerEl.appendChild(ul);
}

function startInlineRename(li, oldTag, nameSpan, renameBtn, deleteBtn, onRename) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'tag-rename-input';
  input.value = oldTag;
  input.maxLength = 20;

  const confirmBtn = document.createElement('button');
  confirmBtn.className = 'btn-tag-rename-confirm';
  confirmBtn.textContent = '確認';

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'btn-tag-rename-cancel';
  cancelBtn.textContent = '取消';

  const doRename = () => {
    const newTag = input.value.trim();
    if (!newTag || newTag === oldTag) { restoreDisplay(); return; }
    restoreDisplay(); // 儲存成功後才重新載入並顯示新名稱
    onRename(oldTag, newTag);
  };

  const restoreDisplay = () => {
    input.replaceWith(nameSpan);
    confirmBtn.remove();
    cancelBtn.remove();
    renameBtn.style.display = '';
    deleteBtn.style.display = '';
  };

  confirmBtn.addEventListener('click', doRename);
  cancelBtn.addEventListener('click', restoreDisplay);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter')  doRename();
    if (e.key === 'Escape') restoreDisplay();
  });

  nameSpan.replaceWith(input);
  renameBtn.style.display = 'none';
  deleteBtn.style.display = 'none';
  li.appendChild(confirmBtn);
  li.appendChild(cancelBtn);
  input.focus();
  input.select();
}

function renameListTag(oldTag, newTag) {
  updateSync(LIST_KEYS, (res) => {
    const updates = {};
    LIST_KEYS.forEach(key => {
      updates[key] = (res[key] || []).map(item => ({
        ...item,
        tags: [...new Set((item.tags || []).map(t => t === oldTag ? newTag : t))]
      }));
    });
    return updates;
  }, () => {
    loadSettings();
    loadListTagManager();
  });
}

function deleteListTag(tag) {
  updateSync(LIST_KEYS, (res) => {
    const updates = {};
    LIST_KEYS.forEach(key => {
      updates[key] = (res[key] || []).map(item => ({
        ...item,
        tags: (item.tags || []).filter(t => t !== tag)
      }));
    });
    return updates;
  }, () => {
    loadSettings();
    loadListTagManager();
  });
}

/** 對每本含有 tag 的書與常用標籤套用 change，其他書不寫入 */
function buildTagChanges(tag, change, { wishlistTags, wishlistTagTemplates: templates = [] }) {
  return {
    books: Object.fromEntries(Object.entries(wishlistTags)
      .filter(([, tags]) => tags.includes(tag)).map(([bookId, tags]) => [bookId, { t: change(tags) }])),
    other: templates.includes(tag) ? { wishlistTagTemplates: change(templates) } : {}
  };
}

async function onWishlistTagChanged(tag, change) {
  // updateBooks 只處理 sync 中的常用標籤；放不下而留在 local 的另外處理
  const { wishlistTagTemplates: leftovers = [] } = await window.TEH.getLeftovers(['wishlistTagTemplates']);
  if (leftovers.includes(tag)) {
    await updateSync(['wishlistTagTemplates'], res => ({ wishlistTagTemplates: change(res.wishlistTagTemplates) }));
  }
  await loadWishlistTagManager();
}

function renameWishlistTag(oldTag, newTag) {
  const change = (tags) => [...new Set(tags.map(t => (t === oldTag ? newTag : t)))];
  return updateWishlist(data => buildTagChanges(oldTag, change, data), () => onWishlistTagChanged(oldTag, change));
}

async function deleteWishlistTag(tag) {
  const change = (tags) => tags.filter(t => t !== tag);
  try {
    await window.TEH.updateBooks(data => buildTagChanges(tag, change, data));
  } catch (e) {
    const count = window.TEH.isQuotaError(e) ? await deleteBooksWithOnlyTag(tag) : 0;
    if (!count) { alertSaveError(e, WISHLIST_LIMITS); return; }
    alert(`⚠️ 同步空間已滿，只先清除了 ${count} 本僅有此標籤、沒有備註的書。請再刪除其他備註或標籤，然後重試。`);
  }
  await onWishlistTagChanged(tag, change);
}

/** 超過 Chrome 的上限時無法寫入任何內容，只能刪除；先刪除僅有此標籤的書以釋出空間。回傳本數 */
async function deleteBooksWithOnlyTag(tag) {
  let ids = [];
  try {
    await window.TEH.updateBooks(({ wishlistTags, wishlistRemarks }) => {
      ids = Object.keys(wishlistTags).filter(id => !wishlistRemarks[id] && wishlistTags[id].every(t => t === tag));
      return { books: Object.fromEntries(ids.map(id => [id, null])) };
    });
  } catch (e) {
    console.warn('TEH: failed to delete books', e);
    return 0;
  }
  return ids.length;
}

// --- Readmoo Reader Settings ---

function loadReadmooSettings() {
  chrome.storage.sync.get(['readmooAutoClosePreviewDialog'], (res) => {
    document.getElementById('toggle-auto-close-preview').checked =
      !!res.readmooAutoClosePreviewDialog;
  });
}

document.getElementById('toggle-auto-close-preview').addEventListener('change', (e) => {
  const checked = e.target.checked;
  chrome.storage.sync.set({ readmooAutoClosePreviewDialog: checked }, () => {
    if (chrome.runtime?.lastError) {
      alert(`❌ 儲存失敗：${chrome.runtime.lastError.message}`);
      e.target.checked = !checked;
    }
  });
});

// --- Backup and Restore ---

async function exportData() {
  const keysToExport = [...LIST_KEYS, 'wishlistRemarks', 'wishlistTags', 'wishlistTagTemplates', 'schemaVersion'];
  const { wishlistRemarks, wishlistTags } = (await window.TEH.readBooks()).data;
  const res = {
    ...await window.TEH.readSync([...LIST_KEYS, 'wishlistTagTemplates', 'schemaVersion']), wishlistRemarks, wishlistTags
  };
  const exportObj = {};
  keysToExport.forEach(key => {
    if (res[key] !== undefined) exportObj[key] = res[key];
  });

  const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const date = new Date();
  // 日期與時間都用本地時區
  const pad = (n) => String(n).padStart(2, '0');
  const dateStr = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
  const timeStr = `${pad(date.getHours())}${pad(date.getMinutes())}`;

  const a = document.createElement('a');
  a.href     = url;
  a.download = `teh_backup_${dateStr}_${timeStr}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** 備份中有的 key 整份覆蓋，沒有的不變。還原書籍時清除離開時間，避免剛還原的備註立即到期 */
function buildRestoreChanges(data, current) {
  const fields = [['n', 'wishlistRemarks'], ['t', 'wishlistTags']].filter(([, key]) => key in data);
  const ids = new Set(fields.length === 0 ? [] : [
    ...Object.keys(current.wishlistRemarks), ...Object.keys(current.wishlistTags),
    ...fields.flatMap(([, key]) => Object.keys(data[key]))
  ]);
  const patchFor = (id) => Object.fromEntries([
    ['r', null], ...fields.map(([field, key]) => [field, Object.hasOwn(data[key], id) ? data[key][id] : null])
  ]);

  const other = Object.fromEntries([...LIST_KEYS, 'wishlistTagTemplates'].filter(key => key in data).map(key => [key, data[key]]));
  return { books: Object.fromEntries([...ids].map(id => [id, patchFor(id)])), other };
}

async function restoreData(data) {
  try {
    await window.TEH.updateBooks(current => buildRestoreChanges(data, current));
    await window.TEH.withSyncLock(async () => {
      // 還原是整份覆蓋，仍留在 local 的舊資料不再合併進來
      await window.TEH.markMigrated(Object.keys(data));
      // 0.1.0 的備份沒有 tags，移除 schemaVersion 讓遷移重新執行；補上後放不下時維持原樣，下次重試
      await chrome.storage.sync.remove('schemaVersion');
      if (Object.keys(await window.TEH.getLeftovers()).length === 0) await runMigrations();
    });
  } catch (e) {
    alert(window.TEH.isQuotaError(e)
      ? '❌ 錯誤：資料量超過同步儲存空間限制（每份名單、每本書的備註與標籤各 8 KB，最多 490 本書，總計 100 KB），無法還原。請減少內容後再試。'
      : `❌ 錯誤：無法還原（${e.message}）。`);
    return;
  }
  alert('✅ 資料還原成功！');
  loadSettings();
}

function handleImport(file) {
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const data = JSON.parse(e.target.result);

      // 值的型別也要驗證：壞資料一旦寫入 sync，會讓所有支援站台的
      // content script 在讀取時出錯而整組失效
      const isStringArray = (arr) => Array.isArray(arr) && arr.every(t => typeof t === 'string');

      const validateList = (list) => {
        if (list === undefined) return true;
        if (!Array.isArray(list)) return false;
        return list.every(item => item && typeof item === 'object' &&
          typeof item.name === 'string' &&
          (item.note === undefined || typeof item.note === 'string') &&
          (item.aliases === undefined || isStringArray(item.aliases)) &&
          (item.tags === undefined || isStringArray(item.tags)));
      };

      for (const key of LIST_KEYS) {
        if (!validateList(data[key])) {
          alert(`❌ 錯誤：備份檔案結構損壞 (${key} 格式不符)。`);
          return;
        }
      }

      if (data.wishlistRemarks !== undefined && (
          typeof data.wishlistRemarks !== 'object' || data.wishlistRemarks === null ||
          Array.isArray(data.wishlistRemarks) ||
          !Object.values(data.wishlistRemarks).every(v => typeof v === 'string')
      )) {
        alert('❌ 錯誤：備份檔案結構損壞 (wishlistRemarks 格式不符)。');
        return;
      }

      if (data.wishlistTags !== undefined && (
          typeof data.wishlistTags !== 'object' || data.wishlistTags === null ||
          Array.isArray(data.wishlistTags) ||
          !Object.values(data.wishlistTags).every(isStringArray)
      )) {
        alert('❌ 錯誤：備份檔案結構損壞 (wishlistTags 格式不符)。');
        return;
      }

      if (data.wishlistTagTemplates !== undefined && (
          !Array.isArray(data.wishlistTagTemplates) ||
          !data.wishlistTagTemplates.every(t => typeof t === 'string')
      )) {
        alert('❌ 錯誤：備份檔案結構損壞 (wishlistTagTemplates 格式不符)。');
        return;
      }

      const validKeys = [...LIST_KEYS, 'wishlistRemarks', 'wishlistTags', 'wishlistTagTemplates'];
      if (!validKeys.some(key => key in data)) {
        alert('❌ 錯誤：此檔案不包含有效的備份資料。');
        return;
      }

      if (confirm('⚠️ 注意：還原將會完全覆蓋現有的名單與備註資料！\n確定要繼續嗎？')) {
        const keysToRestore = [...LIST_KEYS, 'wishlistRemarks', 'wishlistTags', 'wishlistTagTemplates'];
        const safeData = {};
        keysToRestore.forEach(k => { if (k in data) safeData[k] = data[k]; });
        restoreData(safeData);
      }
    } catch (err) {
      alert('❌ 錯誤：無法解析 JSON 檔案。');
      console.error(err);
    }
  };
  reader.readAsText(file);
}

// --- Bind System Handlers ---

document.getElementById('export-btn').addEventListener('click', exportData);
const importBtn  = document.getElementById('import-btn');
const importFile = document.getElementById('import-file');

importBtn.addEventListener('click', () => importFile.click());
importFile.addEventListener('change', (e) => {
  handleImport(e.target.files[0]);
  e.target.value = '';
});

// --- Drag and Drop Support ---

const dropZone = document.getElementById('import-drop-zone');

['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
  dropZone.addEventListener(eventName, (e) => { e.preventDefault(); e.stopPropagation(); }, false);
});

['dragenter', 'dragover'].forEach(eventName => {
  dropZone.addEventListener(eventName, () => dropZone.classList.add('drag-over'), false);
});

['dragleave', 'drop'].forEach(eventName => {
  dropZone.addEventListener(eventName, () => dropZone.classList.remove('drag-over'), false);
});

dropZone.addEventListener('drop', (e) => {
  const file = e.dataTransfer.files[0];
  if (file && file.type === 'application/json') {
    handleImport(file);
  } else if (file) {
    alert('❌ 錯誤：請提供有效的 JSON 備份檔案。');
  }
}, false);

// --- Init ---

async function init() {
  const pending = await window.TEH.migrateStorage();
  // 搬移未完成時先不做 schema 遷移，等資料都在 sync 後再執行
  if (Object.keys(pending).length === 0) await runMigrations();
}

init()
  .catch(e => console.warn('TEH: init failed', e))
  .then(loadSettings);
