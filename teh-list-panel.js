// 書籍頁：滑鼠停在作者或出版社名稱上時顯示小按鈕，點開後可直接管理名單。
// 按鈕與視窗浮在頁面上層，不插入網站的版面。視窗含有使用者的名單與備註，因此放在 closed shadow root：
// 網站的程式讀不到內容，樣式也互不影響。只接受使用者實際的操作（isTrusted），網站無法以程式觸發。
window.TEH = window.TEH || {};

(function() {
  const HIDE_DELAY_MS = 300; // 讓滑鼠有時間從名稱移到按鈕
  const COLORS = {
    black: { suffix: 'Blacklist', label: '🚫 黑名單', other: 'white' },
    white: { suffix: 'Whitelist', label: '✅ 優良名單', other: 'black' }
  };
  const TYPE_LABELS = { publisher: '出版社', author: '作者/譯者' };

  const PANEL_CSS = `
    :host { all: initial; }

    .teh-list-panel {
      position: absolute;
      box-sizing: border-box;
      width: 290px;
      padding: 12px;
      border: 1px solid #ddd;
      border-radius: 8px;
      background: #fff;
      color: #333;
      font: 14px/1.5 sans-serif;
      text-align: left;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
      z-index: 2147483647;
    }

    .teh-list-panel-type {
      margin-right: 6px;
      color: #888;
      font-size: 12px;
    }

    .teh-list-panel-name,
    .teh-list-match-note,
    .teh-list-match-tags {
      overflow-wrap: anywhere;
    }

    .teh-list-match {
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid #eee;
    }

    .teh-list-match-title {
      font-weight: 700;
    }

    .teh-list-match-note {
      max-height: 120px;
      overflow-y: auto;
      color: #555;
      white-space: pre-wrap;
    }

    .teh-list-match-tags,
    .teh-list-alias-label {
      color: #888;
      font-size: 12px;
    }

    .teh-list-note,
    .teh-list-alias-select {
      box-sizing: border-box;
      margin: 0;
      border: 1px solid #ddd;
      border-radius: 4px;
      background: #fff;
      color: #333;
      font: 14px/1.4 sans-serif;
    }

    .teh-list-note {
      display: block;
      width: 100%;
      height: 60px;
      margin-top: 8px;
      padding: 6px 8px;
      resize: vertical;
    }

    .teh-list-actions,
    .teh-list-alias-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }

    .teh-list-alias-label {
      margin-top: 12px;
      padding-top: 8px;
      border-top: 1px solid #eee;
    }

    .teh-list-alias-row {
      flex-wrap: nowrap;
      margin-top: 4px;
    }

    .teh-list-alias-select {
      flex: 1;
      min-width: 0;
      height: 30px;
      padding: 0 4px;
    }

    .teh-list-action {
      flex-shrink: 0;
      height: 30px;
      margin: 0;
      padding: 0 10px;
      border: 0;
      border-radius: 4px;
      background: #eee;
      color: #333;
      font: 13px/30px sans-serif;
      cursor: pointer;
    }

    .teh-list-action:disabled {
      opacity: 0.5;
      cursor: default;
    }

    .teh-list-add-black {
      background: #555;
      color: #fff;
    }

    .teh-list-add-white {
      background: #4caf50;
      color: #fff;
    }

    .teh-list-panel-error {
      margin-top: 8px;
      color: #b3261e;
      font-size: 13px;
    }
  `;

  let targets = new Map(); // 名稱元素 → publisher／author
  let button = null;
  let current = null;      // 按鈕目前對應的名稱元素
  let panel = null;        // 視窗內容（在 shadow root 內）
  let host = null;         // shadow root 所在的元素
  let panelPath = null;    // 開啟視窗時的頁面路徑
  let hideTimer = null;

  const nameOf = (el) => el.textContent.trim();
  const keyOf = (type, color) => type + COLORS[color].suffix;
  const listsOf = (type) => Object.keys(COLORS).map(color => keyOf(type, color));

  function create(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  // --- 按鈕 ---

  function hideButton() {
    if (button) button.style.display = 'none';
    current = null;
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideButton, HIDE_DELAY_MS);
  }

  function showButton(el) {
    clearTimeout(hideTimer);
    if (panel) return;
    if (!button) {
      button = create('button', 'teh-list-btn');
      button.type = 'button';
      button.addEventListener('mouseenter', () => clearTimeout(hideTimer));
      button.addEventListener('mouseleave', scheduleHide);
      button.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!e.isTrusted) return;
        openPanel(current, targets.get(current));
      });
    }
    // 放在 <html> 之下：座標不受 body 的定位與邊距影響，網站重繪 body 時也不會被移除
    if (!button.isConnected) document.documentElement.appendChild(button);
    current = el;
    const isListed = el.classList.contains('teh-blacklisted-text') || el.classList.contains('teh-whitelisted-text');
    button.textContent = isListed ? '✎' : '＋';
    button.title = isListed ? '查看或修改名單' : '加入名單';
    button.setAttribute('aria-label', `${button.title}：${nameOf(el)}`);
    // 疊在名稱右上角，只蓋住一角，名稱的連結仍可點擊
    const rect = el.getBoundingClientRect();
    button.style.top = `${window.scrollY + rect.top - 14}px`;
    button.style.left = `${window.scrollX + rect.right - 8}px`;
    button.style.display = 'block';
  }

  const targetOf = (node) => {
    for (let el = node; el instanceof Element; el = el.parentElement) if (targets.has(el)) return el;
    return null;
  };

  document.addEventListener('mouseover', (e) => {
    const el = e.isTrusted && targetOf(e.target);
    if (el) showButton(el);
  });
  document.addEventListener('mouseout', (e) => {
    const el = targetOf(e.target);
    if (el && targetOf(e.relatedTarget) !== el) scheduleHide();
  });

  // --- 視窗 ---

  function closePanel() {
    host?.remove();
    host = null;
    panel = null;
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('keydown', onKeydown, true);
  }

  // 以按下的位置判斷：click 會把「從備註欄拖曳選字到視窗外放開」當成點擊視窗外
  function onPointerDown(e) {
    if (e.target !== host) closePanel(); // shadow root 內的事件，target 為 host
  }

  function onKeydown(e) {
    if (e.key !== 'Escape' || e.isComposing) return;
    e.stopPropagation();
    closePanel();
  }

  function createPanel() {
    host = document.createElement('div');
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet(); // 不受網站的 CSP 限制
    sheet.replaceSync(PANEL_CSS);
    root.adoptedStyleSheets = [sheet];
    panel = create('div', 'teh-list-panel');
    panel.setAttribute('role', 'dialog');
    root.append(panel);
    // 輸入的文字不觸發網站的快捷鍵
    ['keydown', 'keypress', 'keyup'].forEach(type => host.addEventListener(type, e => e.stopPropagation()));
    document.documentElement.appendChild(host);
  }

  async function openPanel(el, type) {
    if (!el || !type) return;
    closePanel();
    const rect = el.getBoundingClientRect();
    createPanel();
    panelPath = window.location.pathname;
    panel.style.top = `${window.scrollY + rect.bottom + 6}px`;
    const maxLeft = document.documentElement.clientWidth - panel.offsetWidth - 8;
    panel.style.left = `${window.scrollX + Math.max(8, Math.min(rect.left, maxLeft))}px`;
    hideButton();
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeydown, true);

    // 同一頁的其他名稱（如原文名）最可能是同一筆，選擇別名時排在最前面
    const nearby = [...targets].filter(([other, t]) => t === type && other !== el).map(([other]) => nameOf(other));
    await render(panel, { name: nameOf(el), type, nearby });
  }

  /** 讀取最新名單並重畫；視窗已關閉或改開另一個時不處理 */
  async function render(root, context) {
    const { name, type } = context;
    let lists;
    try {
      if (!chrome.runtime?.id) throw new Error('擴充功能已更新，請重新整理頁面後再試');
      lists = await window.TEH.readSync(listsOf(type));
    } catch (e) {
      showError(root, `讀取失敗：${e.message}`);
      return;
    }
    if (root !== panel) return;
    const matches = Object.keys(COLORS)
      .map(color => ({ color, item: window.TEH.lists.findByName(lists[keyOf(type, color)], name) }))
      .filter(match => match.item);

    const header = create('div', 'teh-list-panel-header');
    header.append(create('span', 'teh-list-panel-type', TYPE_LABELS[type]), create('strong', 'teh-list-panel-name', name));
    root.replaceChildren(header);
    if (matches.length) matches.forEach(match => root.append(buildMatch(root, context, match, matches.length === 1)));
    else root.append(...buildAddForm(root, context, lists));
  }

  function showError(root, message) {
    root.querySelector('.teh-list-panel-error')?.remove();
    root.append(create('div', 'teh-list-panel-error', `⚠️ ${message}`));
  }

  /**
   * 建立按鈕；成功後重畫，失敗時保留輸入內容並顯示原因。
   * buildUpdates 回傳 null 代表名單已在別處變更，不寫入並顯示最新內容。
   */
  function actionButton(root, context, label, className, keys, buildUpdates) {
    const el = create('button', `teh-list-action ${className}`, label);
    el.type = 'button';
    el.addEventListener('click', async (e) => {
      if (!e.isTrusted) return;
      const buttons = [...root.querySelectorAll('.teh-list-action')].filter(b => !b.disabled);
      let updates;
      buttons.forEach(b => { b.disabled = true; });
      try {
        if (!chrome.runtime?.id) throw new Error('擴充功能已更新，請重新整理頁面後再試');
        updates = await window.TEH.lists.update(keys, buildUpdates);
      } catch (error) {
        console.warn('[TEH] failed to save list:', error);
        showError(root, window.TEH.lists.errorMessage(error));
        buttons.forEach(b => { b.disabled = false; });
        return;
      }
      await render(root, context);
      if (!updates) showError(root, '名單已在別處變更，尚未修改。以上是最新內容，請確認後再操作');
    });
    return el;
  }

  // --- 已在名單中 ---

  function buildMatch(root, context, { color, item }, canMove) {
    const { name, type } = context;
    const { namesOf, aliasesOf, tagsOf, findItemIndex, assertNoDuplicates, withAliases, otherListKey } = window.TEH.lists;
    const key = keyOf(type, color);
    const isAlias = String(item.name).trim() !== name;

    const section = create('div', 'teh-list-match');
    section.append(create('div', 'teh-list-match-title', COLORS[color].label + (isAlias ? `：${item.name} 的別名` : '')));
    if (item.note) section.append(create('div', 'teh-list-match-note', item.note));
    const tags = tagsOf(item);
    if (tags.length) section.append(create('div', 'teh-list-match-tags', tags.map(tag => `#${tag}`).join(' ')));

    const actions = create('div', 'teh-list-actions');
    // 找不到該筆，或該筆已不含這個名稱時不修改
    const withIndex = (build) => (lists) => {
      const list = lists[key] || [];
      const index = findItemIndex(list, item);
      return index === -1 || !namesOf(list[index]).includes(name) ? null : build(list, index, lists);
    };
    if (isAlias) {
      actions.append(actionButton(root, context, '只移除別名', 'teh-list-remove-alias', [key], withIndex((list, index) => {
        const aliases = aliasesOf(list[index]).filter(alias => alias.trim() !== name);
        return { [key]: list.with(index, withAliases(list[index], aliases)) };
      })));
    }
    if (canMove) {
      const other = COLORS[color].other;
      const otherKey = otherListKey(key);
      actions.append(actionButton(root, context, `改到${COLORS[other].label.slice(2).trim()}`, 'teh-list-move', [key, otherKey], withIndex((list, index, lists) => {
        const destination = lists[otherKey] || [];
        assertNoDuplicates(destination, list[index]);
        return { [key]: list.toSpliced(index, 1), [otherKey]: [...destination, list[index]] };
      })));
    }
    actions.append(actionButton(root, context, isAlias ? '移除整筆' : '移除', 'teh-list-remove', [key], withIndex((list, index) => (
      { [key]: list.toSpliced(index, 1) }
    ))));
    section.append(actions);
    return section;
  }

  // --- 尚未加入名單 ---

  function buildAddForm(root, context, lists) {
    const { name, type, nearby } = context;
    const { namesOf, aliasesOf, validItems, findItemIndex, assertNoDuplicates, findByName, withAliases } = window.TEH.lists;

    const note = create('textarea', 'teh-list-note');
    note.placeholder = '備註 (選填)';
    const actions = create('div', 'teh-list-actions');
    Object.keys(COLORS).forEach(color => {
      const key = keyOf(type, color);
      actions.append(actionButton(root, context, `加入${COLORS[color].label.slice(2).trim()}`, `teh-list-add-${color}`, [key], (latest) => {
        const list = latest[key] || [];
        const item = { name, note: note.value.trim(), tags: [] };
        assertNoDuplicates(list, item);
        return { [key]: [...list, item] };
      }));
    });
    const parts = [note, actions];

    const entries = Object.keys(COLORS).flatMap(color => validItems(lists[keyOf(type, color)])
      .map(item => ({ color, item })));
    if (!entries.length) return parts;

    const select = create('select', 'teh-list-alias-select');
    select.setAttribute('aria-label', '設為哪一筆的別名');
    const addOptions = (container, items) => items.forEach(({ color, item }) => {
      const option = create('option', '', `${COLORS[color].label.slice(0, 2).trim()} ${item.name}`);
      option.value = entries.findIndex(entry => entry.item === item);
      container.append(option);
    });
    const placeholder = create('option', '', '選擇名單中的一筆…');
    placeholder.value = '';
    select.append(placeholder);
    const isNearby = ({ item }) => nearby.some(other => findByName([item], other));
    [['這一頁', entries.filter(isNearby)], ['其他', entries.filter(entry => !isNearby(entry))]].forEach(([label, items]) => {
      if (!items.length) return;
      const group = document.createElement('optgroup');
      group.label = label;
      addOptions(group, items);
      select.append(group);
    });

    const aliasButton = actionButton(root, context, '設為別名', 'teh-list-add-alias', listsOf(type), (latest) => {
      const { color, item } = entries[select.value];
      const key = keyOf(type, color);
      const list = latest[key] || [];
      const index = findItemIndex(list, item);
      if (index === -1) throw new Error(`「${item.name}」已不在名單中，或已在別處變更，請重新開啟視窗`);
      const previous = list[index];
      const isAdded = namesOf(previous).includes(name); // 已在別處設好相同的別名
      if (isAdded && !note.value.trim()) return null;
      const aliases = isAdded ? aliasesOf(previous) : [...aliasesOf(previous), name];
      // 已輸入的備註接在原備註之後，不丟棄
      const edited = { ...withAliases(previous, aliases), note: [previous.note, note.value.trim()].filter(Boolean).join('\n') };
      assertNoDuplicates(list.filter((_, i) => i !== index), edited, previous);
      return { [key]: list.with(index, edited) };
    });
    aliasButton.disabled = true;
    select.addEventListener('change', () => { aliasButton.disabled = select.value === ''; });

    const row = create('div', 'teh-list-alias-row');
    row.append(select, aliasButton);
    parts.push(create('div', 'teh-list-alias-label', '或設為既有條目的別名（例如原文名、其他書店的寫法）'), row);
    return parts;
  }

  /** 更新可管理的名稱；只有書籍頁有 */
  function refresh(site) {
    const found = site.getBlacklistTargets?.(document);
    targets = new Map();
    if (found?.isBookPage) {
      found.blocks.forEach(({ selector, elements }) => document.querySelectorAll(selector).forEach(block => {
        const { publishers = [], authors = [] } = elements(block);
        publishers.forEach(el => nameOf(el) && targets.set(el, 'publisher'));
        authors.forEach(el => nameOf(el) && targets.set(el, 'author'));
      }));
    }
    if (current && !targets.has(current)) hideButton();
    // 不重新載入就換頁時關閉；同一頁重繪則保留輸入中的內容
    if (panel && window.location.pathname !== panelPath) closePanel();
  }

  window.TEH.listPanel = { refresh };
})();
