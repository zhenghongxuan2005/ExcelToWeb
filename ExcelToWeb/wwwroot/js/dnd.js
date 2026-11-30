// ================================================================
// 拖拽上传：把 Excel 文件拖到页面上即可导入
// 依赖：utils.js（showToast / setStatus）、api.js（uploadExcel）、state.js、render.js、tables.js
// ================================================================

/** 校验拖入的文件是否为受支持的格式（.xlsx / .csv，与后端白名单一致） */
function isAcceptedExcelFile(file) {
    if (!file) return false;
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    return ext === 'xlsx' || ext === 'csv';
}

/**
 * 真正执行导入：把整个文件（或指定的那张工作表）上传为新表。
 * 这里不是入口 —— 点击上传与拖拽统一走 sheet-picker.js 的 startImport，
 * 由它决定用哪张工作表（单表直接调过来，多表先弹选择框）。
 * @param {File} file
 * @param {number} [sheetIndex] 用文件里的哪张工作表（0 基）
 */
function uploadFile(file, sheetIndex) {
    if (!file) return;

    if (!isAcceptedExcelFile(file)) {
        showToast(tt('请上传 .xlsx 或 .csv 格式的文件'), 'error');
        return;
    }

    setStatus(tt('上传中...'));
    showTableSkeleton(currentHeaders.length);
    uploadExcel(file, sheetIndex)
        .then(data => {
            hideTableSkeleton();
            currentTableId = data.tableId;
            currentHeaders = data.headers;
            currentRows = data.rows;
            // 换了数据源：清掉上一张表残留的列宽 / 隐藏 / 列格式，以及未提交的防抖定时器。
            // 少了这一步，旧表的偏好会被写到刚导入的新表上（列元数据是按 tableId 存的）。
            resetColumnMeta();
            // 列下拉菜单是在首屏初始化时按当时的 currentHeaders 渲染的，
            // 上传后表头变了必须重建，否则「列」里仍是「请先加载数据」或上一张表的列
            renderColumnMenu();
            resetSort();
            // 刚导入的是全新数据源，撤销栈从零开始
            resetHistory();
            // 换了数据源，搜索与分页都要回到初始状态
            searchKeyword = '';
            currentPage = 1;
            const input = document.getElementById('globalSearch');
            if (input) input.value = '';
            const clearBtn = document.getElementById('searchClear');
            if (clearBtn) clearBtn.style.display = 'none';

            renderTable();
            showToast('✅ ' + tt('成功导入 {n} 条数据', { n: data.rows.length }), 'success');
            // 合并信息是隐形的（数据已铺平入库），必须告诉用户导出时会还原，
            // 否则用户既看不出文件里有合并、也不知道导出会变回去
            if (data.mergeCount > 0) {
                showToast(tt('已记录 {n} 个合并区域，导出时会按原样还原', { n: data.mergeCount }), 'info');
            }
            setStatus(tt('已加载'));
            loadTableList();
        })
        .catch(err => {
            hideTableSkeleton();
            showToast('❌ ' + tt('上传失败：{msg}', { msg: err.message }), 'error');
            setStatus(tt('上传失败'));
            console.error(err);
        });
}

/** 绑定拖拽上传（在 app.js 初始化时调用一次） */
function initDragAndDrop() {
    const main = document.querySelector('.main');
    if (!main) return;

    let depth = 0;   // dragenter/dragleave 会随子元素冒泡，用计数避免遮罩闪烁

    main.addEventListener('dragenter', e => {
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
        e.preventDefault();
        depth++;
        main.classList.add('is-dragover');
    });

    main.addEventListener('dragover', e => {
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
        e.preventDefault();          // 必须阻止默认行为，否则浏览器会直接打开文件
        e.dataTransfer.dropEffect = 'copy';
    });

    main.addEventListener('dragleave', () => {
        depth = Math.max(0, depth - 1);
        if (depth === 0) main.classList.remove('is-dragover');
    });

    main.addEventListener('drop', e => {
        e.preventDefault();
        depth = 0;
        main.classList.remove('is-dragover');

        const files = e.dataTransfer && e.dataTransfer.files;
        if (!files || files.length === 0) return;
        if (files.length > 1) showToast(tt('一次只能上传一个文件，已取第一个'), 'info');
        startImport(files[0]);
    });
}
