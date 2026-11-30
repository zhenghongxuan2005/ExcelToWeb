// ================================================================
// 排序 + 筛选
// ----------------------------------------------------------------
// 全部是「视图层」操作：只决定显示哪些行，绝不改写 currentRows。
// 这一条是硬约束 —— saveData() 保存的是整个 currentRows，历史实现曾把
// currentRows 换成筛选结果，导致「筛选后点保存」永久删掉被筛掉的行。
// 判定逻辑在 view.js（isFilterActive / rowPassesColumnFilter / getFilteredRows），
// 本文件只负责交互与视图状态。
//
// 列筛选支持两种模式（每列单独切换）：
//   values    值清单：勾选该列的去重值，最贴近 Excel 的筛选体验
//   condition 按条件：包含 / 不包含 / 等于 / 开头是 / 结尾是
// 多列可以同时生效，条件之间是「且」；真源是 state.js 的 filterStates（列名 -> 条件），
// filterColumn / filterValues 等只是弹窗里的**草稿**，点「应用」才落进 filterStates。
// filterValues 的三态：null = 不筛选，[] = 一个值都没勾（结果为空集），
// [...] = 只保留这些值。必须区分 null 与 []，否则「一个都不勾」会被
// 当成「不筛选」而显示全部行。
// 依赖：state.js、view.js、render.js（renderTable）、utils.js（showToast / setStatus）
// ================================================================

// ================================================================
// 排序（多列）
// ----------------------------------------------------------------
// sortKeys 是唯一真源：[{ field, order }]，数组顺序即优先级。
// 表头点击沿用 Excel 手感：
//   单击        升序 → 降序 → 取消该列排序（第三次点击移除）
//   Shift+单击  追加为次级排序键；重复 Shift+点击在 升 → 降 → 移除 之间循环
// 有 2 个以上排序键时，表头会显示优先级序号（见 render.js）。
// ================================================================

function sortBy(field, append) {
    if (!field) return;

    const idx = sortKeys.findIndex(k => k.field === field);

    if (append) {
        if (idx === -1) {
            sortKeys = sortKeys.concat([{ field: field, order: 1 }]);
        } else if (sortKeys[idx].order === 1) {
            sortKeys = sortKeys.map((k, i) => (i === idx ? { field: k.field, order: -1 } : k));
        } else {
            sortKeys = sortKeys.filter((_, i) => i !== idx);   // 升 → 降 → 移除
        }
    } else if (idx === 0 && sortKeys.length === 1) {
        // 本列已是唯一排序键：升 → 降 → 取消
        sortKeys = sortKeys[0].order === 1 ? [{ field: field, order: -1 }] : [];
    } else {
        // 其它情况下，本列直接成为唯一的主排序键
        sortKeys = [{ field: field, order: 1 }];
    }

    renderTable();
    setStatus(sortKeys.length ? tt('排序：{v}', { v: sortSummaryText() }) : tt('已取消排序'));
}

/** 移除单个排序键（统计栏排序标签上的 ✕） */
function removeSortKey(field) {
    sortKeys = sortKeys.filter(k => k.field !== field);
    renderTable();
}

/** 清空排序（统计栏「清除排序」按钮） */
function clearSort() {
    resetSort();
    renderTable();
    showToast(tt('已取消排序'), 'info');
    setStatus(tt('已取消排序'));
}

// ================================================================
// 视图状态的统一入口
// ================================================================

/** 清空全部列筛选状态（不触发重绘，由调用方决定何时重绘） */
function resetFilter() {
    filterStates.clear();
    dateFilterColumn = null;   // 别把上一张表的日期列名留到下一张表
    filterColumn = null;
    filterMode = 'values';
    filterValues = null;
    filterCondition = 'contains';
    filterKeyword = '';
    const dateInput = document.getElementById('filterDate');
    if (dateInput) dateInput.value = '';
    syncDateFilterButton();
}

/**
 * 日期框为空时禁用「按日期筛选」按钮。
 * 这个按钮只认它旁边的日期输入框，空日期点下去原本只弹一条 3 秒的 toast，
 * 用户看到的就是「按钮点了没反应」。禁用 + 悬停说明，因果当场可见。
 */
function syncDateFilterButton() {
    const btn = document.getElementById('applyDateFilterBtn');
    if (!btn) return;
    const dateInput = document.getElementById('filterDate');
    btn.disabled = !(dateInput && dateInput.value);
}

/**
 * 单列筛选的可读说明。
 * 传列名 → 只描述那一列（统计栏每个标签各调一次）；不传 → 把全部条件用「，」串起来。
 */
function filterSummaryText(col) {
    if (typeof col === 'string') {
        const state = filterStates.get(col);
        return state ? describeFilterState(col, state) : '';
    }
    const parts = [];
    for (const [name, state] of filterStates) parts.push(describeFilterState(name, state));
    return parts.join('，');
}

/** 把一条筛选条件翻成一句话（值清单与条件模式各一套口径） */
function describeFilterState(col, state) {
    if (state.mode === 'values') {
        const values = state.values || [];
        if (values.length === 0) return tt('{col}：未勾选任何值', { col: col });
        if (values.length <= 2) return `${col} = ${values.join(' / ')}`;
        return tt('{col} ∈ {n} 个值', { col: col, n: values.length });
    }
    const op = tt({
        contains: '包含', notContains: '不包含', equals: '等于',
        startsWith: '开头是', endsWith: '结尾是'
    }[state.condition] || state.condition);
    return `${col} ${op} ${state.keyword}`;
}

// ================================================================
// 按日期筛选（视图层）
// ----------------------------------------------------------------
// 以前这里会调后端 queryTableData(id, date) 再把返回结果塞进 currentRows，
// 和列筛选一样存在「筛选后保存丢数据」的问题；改成在已加载的全量数据上做
// 视图筛选后，既没有丢数据的风险，也省掉一次网络往返。
// ================================================================

// 「按日期」那一条条件落在哪一列：清除日期筛选时只摘这一条，不误伤同时生效的其它列筛选
let dateFilterColumn = null;

/** 猜一个可用于日期筛选的列：先看列名，再按取值形态判断 */
function guessDateColumn() {
    const byName = currentHeaders.find(h => /日期|时间|date|time/i.test(h));
    if (byName) return byName;

    for (const h of currentHeaders) {
        let total = 0;
        let dateLike = 0;
        for (const row of currentRows) {
            const v = row[h];
            if (v === undefined || v === null || String(v).trim() === '') continue;
            total++;
            if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(String(v).trim())) dateLike++;
        }
        if (total > 0 && dateLike / total >= 0.8) return h;
    }
    return null;
}

function applyDateFilter() {
    const dateInput = document.getElementById('filterDate');
    const date = dateInput ? dateInput.value : '';
    if (!date) {
        showToast(tt('请选择日期'), 'info');
        return;
    }
    if (!currentTableId) {
        showToast(tt('请先上传一个 Excel 文件'), 'error');
        return;
    }

    const col = guessDateColumn();
    if (!col) {
        showToast(tt('没有找到可用于日期筛选的列'), 'error');
        return;
    }

    // 日期筛选落成「日期列 + 前缀匹配」这一条条件，同样进 filterStates ——
    // 它因此可以和别的列叠加，而不是把已有条件顶掉。
    filterStates.set(col, {
        mode: 'condition', values: null, condition: 'startsWith', keyword: date
    });
    dateFilterColumn = col;
    filterColumn = col;               // 同步弹窗草稿的「当前列」，清除按钮据此定位
    filterMode = 'condition';
    filterCondition = 'startsWith';
    filterKeyword = date;
    filterValues = null;
    currentPage = 1;
    renderTable();

    const shown = buildDisplayRows().length;
    showToast('✅ ' + tt('已按「{col}」筛选 {date}：{shown} 行（共 {total} 行）', {
        col: col, date: date, shown: shown, total: currentRows.length
    }), shown > 0 ? 'success' : 'info');
    setStatus(tt('已筛选 {date}（{n} 行）', { date: date, n: shown }));
}

/** 只摘掉「按日期」这一条条件，不动其它列的筛选 */
function clearDateFilter() {
    if (dateFilterColumn) filterStates.delete(dateFilterColumn);
    dateFilterColumn = null;
    const dateInput = document.getElementById('filterDate');
    if (dateInput) dateInput.value = '';
    syncDateFilterButton();
    currentPage = 1;
    renderTable();
    showToast('✅ ' + tt('已清除筛选'), 'success');
}

// ================================================================
// 列筛选：打开 / 关闭
// ================================================================

function openFilter(columnName) {
    filterColumn = columnName;
    const nameEl = document.getElementById('filterColumnName');
    if (nameEl) nameEl.textContent = columnName;

    // 回填这一列**已生效**的条件；没有就回到「值清单 + 全选」的初始态。
    // 读的是 filterStates，不是上一次编辑留下的草稿 —— 否则筛选 A 列后点 B 列，
    // 弹窗里会带着 A 列的关键词，用户会以为 B 列也在按这个条件筛。
    const existing = filterStates.get(columnName) || null;
    filterMode = existing ? existing.mode : 'values';
    filterValues = existing && existing.mode === 'values' ? existing.values : null;
    filterCondition = existing && existing.mode === 'condition' ? existing.condition : 'contains';
    filterKeyword = existing && existing.mode === 'condition' ? existing.keyword : '';
    setFilterMode(filterMode, true);

    const kwInput = document.getElementById('filterKeyword');
    if (kwInput) kwInput.value = filterKeyword;
    const condSelect = document.getElementById('filterCondition');
    if (condSelect) condSelect.value = filterCondition;

    renderFilterValueList();
    const search = document.getElementById('filterValueSearch');
    if (search) search.value = '';

    const modal = document.getElementById('filterModal');
    if (modal) modal.style.display = 'flex';
}

/** 只关弹窗，不改变已生效的筛选（「取消」语义） */
function closeFilter() {
    const modal = document.getElementById('filterModal');
    if (modal) modal.style.display = 'none';
}

// ================================================================
// 列筛选：值清单
// ================================================================

/**
 * 值清单的取样范围：通过「其它列」全部条件的行。
 * 刻意排除当前列自己的条件 —— 否则打开一列已经筛过的列，列表里只剩已选中的那几个值，改都没法改。
 * 这就是 Excel 的级联语义：先筛「地区 = 华东」，再看「类型」，下拉里只剩华东出现过的类型，
 * 而不是给一堆选了必然 0 行的值让人以为数据丢了。
 * 全局搜索不参与取样（与改版前一致）：它是临时查找，不该改变筛选面板里的可选集。
 */
function filterValuesSourceRows() {
    if (filterStates.size === 0) return currentRows;

    const others = [];
    for (const [col, state] of filterStates) {
        if (col !== filterColumn) others.push([col, state]);
    }
    if (others.length === 0) return currentRows;

    return currentRows.filter(row => others.every(([col, state]) => rowPassesFilterState(row, col, state)));
}

/** 取当前筛选列的去重值 + 出现次数（取样范围见 filterValuesSourceRows） */
function filterDistinctValues() {
    const counts = new Map();
    for (const row of filterValuesSourceRows()) {
        const raw = row[filterColumn];
        const val = raw === undefined || raw === null ? '' : String(raw);
        counts.set(val, (counts.get(val) || 0) + 1);
    }
    return Array.from(counts.entries())
        .map(([value, count]) => ({ value: value, count: count }))
        .sort((a, b) => a.value.localeCompare(b.value, 'zh-CN'));
}

/** 渲染值清单（一次渲染，搜索时只切换 display，避免勾选状态被重绘冲掉） */
function renderFilterValueList() {
    const host = document.getElementById('filterValueList');
    if (!host) return;

    const all = filterDistinctValues();
    const limit = 500;
    const shown = all.slice(0, limit);
    const preselected = new Set(Array.isArray(filterValues) ? filterValues : []);
    // null（该列没有值筛选）默认全选，与 Excel 打开筛选面板的状态一致；
    // 而 []（一个都没勾 = 空集）必须显示成「全不选」—— 判据是「是不是数组」而不是「有没有元素」，
    // 否则重新打开一个空集筛选的列，弹窗会假装全都勾着。
    const usePreselect = Array.isArray(filterValues);

    let html = '';
    for (const item of shown) {
        const checked = usePreselect ? (preselected.has(item.value) ? ' checked' : '') : ' checked';
        const label = item.value === '' ? tt('（空白）') : item.value;
        html += '<label class="filter-value-item" data-value="' + escapeHtml(item.value) + '">';
        html += `<input type="checkbox"${checked} onchange="updateFilterValueCount()">`;
        html += `<span class="filter-value-text">${escapeHtml(label)}</span>`;
        html += `<span class="filter-value-n">${item.count}</span>`;
        html += '</label>';
    }
    if (all.length > limit) {
        html += `<p class="filter-value-more">${tt('值过多，仅列出前 {limit} 个（共 {total} 个），请用上方搜索框缩小范围', {
            limit: limit, total: all.length
        })}</p>`;
    }
    if (all.length === 0) {
        html += '<p class="filter-value-more">' + tt('该列没有可筛选的值') + '</p>';
    }
    host.innerHTML = html;
    updateFilterValueCount();
}

/** 值清单搜索：只隐藏不匹配项，不动勾选状态 */
function onFilterValueSearch(keyword) {
    const kw = (keyword || '').trim().toLowerCase();
    const items = document.querySelectorAll('#filterValueList .filter-value-item');
    items.forEach(item => {
        const v = item.getAttribute('data-value') || '';
        item.style.display = (!kw || v.toLowerCase().indexOf(kw) !== -1) ? '' : 'none';
    });
    updateFilterValueCount();
}

/** 全选 / 全不选（只作用于当前可见项，方便「搜索后一键只选这些」） */
function filterSelectAll(checked) {
    document.querySelectorAll('#filterValueList .filter-value-item').forEach(item => {
        if (item.style.display === 'none') return;
        const cb = item.querySelector('input[type="checkbox"]');
        if (cb) cb.checked = !!checked;
    });
    updateFilterValueCount();
}

/** 已选计数（同时反映搜索范围） */
function updateFilterValueCount() {
    const el = document.getElementById('filterValueCount');
    if (!el) return;
    let total = 0;
    let checked = 0;
    document.querySelectorAll('#filterValueList .filter-value-item').forEach(item => {
        if (item.style.display === 'none') return;
        total++;
        const cb = item.querySelector('input[type="checkbox"]');
        if (cb && cb.checked) checked++;
    });
    el.textContent = tt('已选 {checked} / {total}', { checked: checked, total: total });
}

/** 切换「按值 / 按条件」两个面板 */
function setFilterMode(mode, silent) {
    filterMode = mode === 'condition' ? 'condition' : 'values';

    document.querySelectorAll('input[name="filterMode"]').forEach(r => {
        r.checked = (r.value === filterMode);
    });

    const valuesPane = document.getElementById('filterValuesPane');
    const condPane = document.getElementById('filterConditionPane');
    if (valuesPane) valuesPane.style.display = filterMode === 'values' ? '' : 'none';
    if (condPane) condPane.style.display = filterMode === 'condition' ? '' : 'none';

    if (!silent) setStatus(filterMode === 'values' ? tt('按值筛选') : tt('按条件筛选'));
}

// ================================================================
// 列筛选：应用 / 清除
// ================================================================

function applyFilter() {
    if (!filterColumn) {
        showToast(tt('请先选择要筛选的列'), 'info');
        return;
    }

    const col = filterColumn;

    if (filterMode === 'values') {
        const checked = [];
        document.querySelectorAll('#filterValueList .filter-value-item').forEach(item => {
            const cb = item.querySelector('input[type="checkbox"]');
            if (cb && cb.checked) checked.push(item.getAttribute('data-value') || '');
        });
        // 全选等于不筛选：删掉这一列的条件，而不是存一个「什么都不排除」的条件。
        // 一个都没勾是空集（[]），结果为 0 行 —— 与「不筛选」必须区分。
        const all = filterDistinctValues().length;
        if (checked.length === all) {
            filterStates.delete(col);
        } else {
            filterStates.set(col, { mode: 'values', values: checked, condition: 'contains', keyword: '' });
        }
        filterValues = checked.length === all ? null : checked;
        if (checked.length === 0) {
            showToast(tt('没有勾选任何值，筛选结果将为空'), 'info');
        }
    } else {
        const kwInput = document.getElementById('filterKeyword');
        const keyword = kwInput ? kwInput.value.trim() : '';
        if (!keyword) {
            showToast(tt('请输入筛选关键词'), 'info');
            return;
        }
        const condSelect = document.getElementById('filterCondition');
        const condition = condSelect ? condSelect.value : 'contains';
        filterStates.set(col, { mode: 'condition', values: null, condition: condition, keyword: keyword });
        filterKeyword = keyword;
        filterCondition = condition;
    }

    currentPage = 1;
    closeFilter();
    renderTable();

    const shown = buildDisplayRows().length;
    const total = currentRows.length;
    // 只筛一列时文案与以前完全一致；多列时点明条件条数，否则用户不知道自己在叠条件
    const msg = filterStates.size > 1
        ? tt('已按 {k} 个条件筛选：显示 {shown} 行（共 {total} 行）',
            { k: filterStates.size, shown: shown, total: total })
        : tt('筛选完成：显示 {shown} 行（共 {total} 行）', { shown: shown, total: total });
    showToast('✅ ' + msg, shown > 0 ? 'success' : 'info');
    setStatus(tt('已筛选（{n} 行）', { n: shown }));
}

/**
 * 清除筛选。
 * 传列名 → 只清那一列（统计栏每个标签上的 ✕）；不传 → 清掉弹窗当前编辑的列。
 */
function clearFilter(col) {
    const target = typeof col === 'string' ? col : filterColumn;
    if (target) filterStates.delete(target);
    if (dateFilterColumn && target === dateFilterColumn) dateFilterColumn = null;
    currentPage = 1;
    closeFilter();
    renderTable();
    showToast('✅ ' + tt('已清除筛选'), 'success');
    setStatus(tt('已清除筛选'));
}

/** 清掉全部列筛选（条件超过一条时，统计栏会出现「清除全部筛选」） */
function clearAllFilters() {
    resetFilter();
    dateFilterColumn = null;
    currentPage = 1;
    closeFilter();
    renderTable();
    showToast('✅ ' + tt('已清除全部筛选'), 'success');
    setStatus(tt('已清除全部筛选'));
}

// 日期框一变就同步按钮可用状态（首次加载也要同步一次：默认无日期 → 按钮禁用）
// 绑定标记放在模块内，不往 DOM 上挂 dataset：测试桩里 dateInput 常常只是个空对象。
let dateFilterBound = false;
(function initDateFilterButton() {
    const bind = () => {
        const dateInput = document.getElementById('filterDate');
        if (!dateInput || dateFilterBound) return;
        if (typeof dateInput.addEventListener !== 'function') return;
        dateInput.addEventListener('input', syncDateFilterButton);
        dateInput.addEventListener('change', syncDateFilterButton);
        dateFilterBound = true;
        syncDateFilterButton();
    };
    bind();
    if (typeof document.readyState === 'string' && document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    }
})();
