// ================================================================
// 入口文件 - 初始化和启动
// ================================================================

document.addEventListener('DOMContentLoaded', () => {
    // 文件上传监听（导入统一走 sheet-picker.js 的 startImport：由它决定用哪张工作表，
    // 再调 dnd.js 的 uploadFile 真正导入，两条路径行为一致）
    const fileInput = document.getElementById('fileInput');
    if (fileInput) {
        fileInput.addEventListener('change', e => {
            const file = e.target.files[0];
            if (!file) return;
            startImport(file);
            e.target.value = '';
        });
    }

    // 拖拽上传
    initDragAndDrop();

    // 单元格区域选择 + 复制 / 粘贴
    initRangeSelection();

    // 选区填充柄（拖拽复制 / 延续序列）
    initFillHandle();

    // 列显示 / 列宽菜单
    renderColumnMenu();

    // 应用「设置」页保存的偏好（默认每页行数、字号）
    applySavedPreferences();

    // 恢复上次的汇总行方式（只改状态不渲染，首屏渲染时自然带上）
    initAggregatePref();

    // 检查登录状态
    checkLogin();

    // 键盘快捷键
    document.addEventListener('keydown', e => {
        if (e.ctrlKey && e.key === 'z' && !e.shiftKey) {
            e.preventDefault();
            undo();
        }
        if (e.ctrlKey && e.key === 'y') {
            e.preventDefault();
            redo();
        }
        // Ctrl+F 聚焦到全表搜索框
        if (e.ctrlKey && e.key === 'f') {
            const search = document.getElementById('globalSearch');
            if (search) {
                e.preventDefault();
                search.focus();
                search.select();
            }
        }
        // Esc 关闭所有弹窗
        if (e.key === 'Escape') {
            closeRuleModal();
            closeValidationModal();
            closeFilter();
            closeBatchModal();
            closeColumnModal();
            closeFormulaEditor();
            closeFindModal();
            closeHistoryModal();
            closeSheetPicker();
            closePivotModal();
            closeColumnFormat();
        }
    });
});

// ================================================================
// 应用「设置」页保存的偏好
// ================================================================
function applySavedPreferences() {
    // 默认每页行数（未设置时用 state.js 的默认值，下拉框必须跟它保持一致，
    // 否则会出现「下拉显示全部、表格却在分页」这种自相矛盾）
    const savedSize = localStorage.getItem('prefPageSize');
    if (savedSize !== null) {
        const n = parseInt(savedSize);
        pageSize = isNaN(n) ? 0 : n;
    }
    const sel = document.getElementById('pageSizeSelect');
    if (sel) sel.value = String(pageSize);

    // 表格字号：紧凑 13px / 标准 14px / 舒适 15px（旧值 large 等同舒适）
    // 未设置时按设置页的默认值「舒适」渲染，两处口径必须一致
    const size = localStorage.getItem('prefTextSize') || 'cozy';
    if (size === 'large' || size === 'cozy') {
        document.documentElement.setAttribute('data-text-size', 'large');
    } else if (size === 'compact') {
        document.documentElement.setAttribute('data-text-size', 'compact');
    }

    // 网格线与表格密度：设置页写的是 localStorage，这两项以前只有设置页自己读，
    // 表格页从来没应用过（等于开关无效），在这里补上
    applyGridLines(localStorage.getItem('prefGrid') !== 'off');
    const density = localStorage.getItem('prefDensity');
    if (density) applyDensity(density);
}

// ================================================================
// 语言切换后的重渲染
// ----------------------------------------------------------------
// 页头副标题、统计栏、分页条、汇总行、状态胶囊都是按当前语言拼出来的，
// 已经写进 DOM 的整串（「共 8 行 · 6 列」）没有可匹配的字典条目 ——
// 逐节点翻译救不回来，只能按新语言重新生成一遍。
// 表头与单元格是数据，重渲染不会动它们；选区分支由 renderTable 末尾的
// paintSelection 重新画到新 DOM 上，所以不会丢。
// ================================================================
document.addEventListener('i18n:change', () => {
    if (typeof currentTableId === 'undefined' || !currentTableId) return;

    updatePageMeta();
    renderTable();
    setStatus(tt('已加载'));
});

// ================================================================
// 暴露全局函数给 HTML onclick 调用
// ================================================================
Object.assign(window, {
    addRow, deleteSelectedRows, batchEdit, confirmBatchEdit, closeBatchModal,
    // 行结构操作
    insertRowsAbove, moveSelectedRows,
    clearAll, sortBy, removeSortKey, clearSort, applyDateFilter, clearDateFilter,
    openFilter, closeFilter, applyFilter, clearFilter, clearAllFilters,
    // 列筛选：值清单 / 模式切换
    setFilterMode, filterSelectAll, onFilterValueSearch, updateFilterValueCount,
    openRuleModal, closeRuleModal, addRuleRow, removeRule, moveRuleUp, moveRuleDown, saveRules,
    openValidationModal, closeValidationModal, addValidationRule, saveValidationRules,
    uploadWithValidation, toggleAllCheckboxes,
    exportExcel, exportCsv, exportViewCsv, downloadTemplate,
    refreshData, saveData, switchTable, deleteCurrentTable, handleLogout,
    undo, redo,
    // 查找 / 替换
    openFindModal, closeFindModal, findNext, replaceCurrent, replaceAll, updateFindStatus,
    // 列管理（增删改移）
    openColumnModal, closeColumnModal, addColumnRow, removeColumnRow, moveColumnRow,
    onColumnDraftInput, saveColumnStructure,
    // 列级单元格格式
    openColumnFormat, closeColumnFormat, applyColumnFormat, clearColumnFormat,
    // 计算列（公式编辑）
    openFormulaEditor, closeFormulaEditor, onFormulaInput, applyFormulaDraft,
    clearFormulaDraft, insertFormulaColumn, insertFormulaFunction,
    // 单元格选区（复制 / 粘贴 / 清空）
    copyRangeSelection, clearRangeContent, clearRange,
    // 汇总行
    setAggregateMode, toggleAggregateRow,
    // 多工作表导入（选择框里的每个工作表按钮）
    pickSheet, closeSheetPicker,
    // 透视汇总（预览 / 导出）
    openPivotModal, closePivotModal, runPivot, exportPivot,
    // 视图：搜索 / 分页 / 列
    onSearchInput, clearSearch, gotoPage, setPageSize,
    toggleColumn, setColumnWidth, showAllColumns,
    // 列视图偏好（列宽 / 隐藏列）的持久化
    applyColumnMeta, collectColumnMeta, scheduleMetaSave, flushColumnMeta, resetColumnMeta,
    updateSelectionStats,
    // 变更历史
    openHistoryModal, closeHistoryModal, openRowHistory, clearHistoryFilter,
    // 未保存修改的判定（切表 / 导出 / 关闭页面前的确认）
    hasUnsavedChanges
});

// ================================================================
// 关闭或刷新页面前：有未保存的修改就问一句
// ----------------------------------------------------------------
// 浏览器出于安全考虑不允许自定义这段文案（Chrome / Edge 只显示「更改的内容
// 可能不会保存」），这里能做的只有「决定弹不弹」。没有监听器时页面会被直接
// 关掉，用户连一句提示都看不到。
// ================================================================
// 守卫写法与 history.js 一致：前端测试的沙箱里没有 window.addEventListener，
// 直接调用会让整段脚本在加载期就抛错（表现为「所有函数都没挂上」）
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', e => {
        if (typeof hasUnsavedChanges === 'function' && hasUnsavedChanges()) {
            e.preventDefault();
            e.returnValue = '';
        }
    });
}
