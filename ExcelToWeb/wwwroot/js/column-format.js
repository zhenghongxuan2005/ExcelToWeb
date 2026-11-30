// ================================================================
// 列级单元格格式：弹窗交互
// ----------------------------------------------------------------
// 四项：数字格式 / 对齐 / 字号 / 自动换行，全部存进列元数据（ColumnMetaJson），
// 跟列宽、隐藏一样换设备也在。只影响显示与导出，**不改 DataJson 里的原值** ——
// 否则编辑一次就会把「1,234.50」这种带格式的串写回库里。
//
// 渲染侧见 render.js 的 formatCellClass / cellViewHtml 与 cell.css；
// 存档走 column-meta.js 的 scheduleMetaSave（防抖自动提交）。
// ================================================================

// 弹窗当前编辑的列。null 表示弹窗没开。
let formatColumnName = null;

/** 打开某列的格式弹窗，控件回填该列已有格式 */
function openColumnFormat(column) {
    if (!column) return;

    formatColumnName = column;
    const nameEl = document.getElementById('columnFormatName');
    if (nameEl) nameEl.textContent = column;

    const fmt = columnFormats[column] || {};

    const numberEl = document.getElementById('columnFormatNumber');
    if (numberEl) numberEl.value = fmt.numberFormat || 'general';

    const alignEl = document.getElementById('columnFormatAlign');
    if (alignEl) alignEl.value = fmt.align || '';

    const fontEl = document.getElementById('columnFormatFont');
    if (fontEl) fontEl.value = fmt.fontSize ? String(fmt.fontSize) : '';

    const wrapEl = document.getElementById('columnFormatWrap');
    if (wrapEl) wrapEl.checked = !!fmt.wrap;

    const modal = document.getElementById('columnFormatModal');
    if (modal) modal.style.display = 'flex';
}

/** 关闭弹窗，不改变已有格式（「取消」语义） */
function closeColumnFormat() {
    const modal = document.getElementById('columnFormatModal');
    if (modal) modal.style.display = 'none';
    formatColumnName = null;
}

/** 应用：把控件值收成一条格式，全默认时等价于删除该列的格式 */
function applyColumnFormat() {
    if (!formatColumnName) return;

    const fmt = {};

    const numberEl = document.getElementById('columnFormatNumber');
    if (numberEl && numberEl.value && numberEl.value !== 'general') fmt.numberFormat = numberEl.value;

    const alignEl = document.getElementById('columnFormatAlign');
    if (alignEl && alignEl.value) fmt.align = alignEl.value;

    const fontEl = document.getElementById('columnFormatFont');
    const size = fontEl ? parseInt(fontEl.value) : 0;
    if (size > 0) fmt.fontSize = size;

    const wrapEl = document.getElementById('columnFormatWrap');
    if (wrapEl && wrapEl.checked) fmt.wrap = true;

    const column = formatColumnName;
    if (Object.keys(fmt).length > 0) columnFormats[column] = fmt;
    else delete columnFormats[column];

    scheduleMetaSave();
    closeColumnFormat();
    renderTable();
    showToast('✅ ' + tt('已应用列格式'), 'success');
}

/** 清除该列格式（回到默认显示） */
function clearColumnFormat() {
    if (!formatColumnName) return;

    const column = formatColumnName;
    delete columnFormats[column];
    scheduleMetaSave();
    closeColumnFormat();
    renderTable();
    showToast('✅ ' + tt('已清除该列格式'), 'success');
}
