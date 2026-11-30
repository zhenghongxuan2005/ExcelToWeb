// 列筛选（视图层）单测
// ----------------------------------------------------------------
// 核心回归：筛选只裁剪「显示」，绝不改写 currentRows。
// 历史实现把 currentRows 换成筛选结果，于是「筛选后点保存」会永久删掉
// 被筛掉的行 —— 这是会真实丢数据的缺陷，必须一直有用例守着。
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..', 'ExcelToWeb', 'wwwroot', 'js');
const FILES = ['state.js', 'utils.js', 'view.js', 'filter.js'];

// ================================================================
// 可编程 DOM 桩：只提供筛选真正会碰的两处
//   #filterDate        日期筛选输入框
//   #filterValueList   值清单（勾选状态由 fakeValueItems 驱动）
// ================================================================
let dateInputValue = '';
let fakeValueItems = [];

// 日期输入框必须是「同一个对象」，否则 resetFilter 写入的 .value = '' 会丢在临时对象上
const filterDateInput = {
    get value() { return dateInputValue; },
    set value(v) { dateInputValue = v; }
};

const documentStub = {
    addEventListener() {},
    getElementById(id) {
        if (id === 'filterDate') return filterDateInput;
        return null;
    },
    querySelectorAll(sel) {
        if (sel === '#filterValueList .filter-value-item') {
            return fakeValueItems.map(it => ({
                getAttribute: () => it.value,
                querySelector: () => ({ checked: it.checked })
            }));
        }
        return [];
    },
    querySelector() { return null; },
    createElement() { return {}; },
    body: {}
};

const sandbox = {
    console, setTimeout, clearTimeout,
    document: documentStub,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: {},
    __renders: 0,
    __toasts: [],
    __status: []
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;

const ctx = vm.createContext(sandbox);
vm.runInContext(
    FILES.map(f => '\n/* ' + f + ' */\n' + fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n;\n')
    + '\n;globalThis.renderTable = function () { __renders++; };'
    + '\n;globalThis.showToast = function (m) { __toasts.push(m); };'
    + '\n;globalThis.setStatus = function (s) { __status.push(s); };'
    + '\n;globalThis.__api = { isFilterActive, rowPassesColumnFilter, getFilteredRows, buildDisplayRows,'
    + ' filterDistinctValues, filterSummaryText, resetFilter, guessDateColumn,'
    + ' applyFilter, clearFilter, clearAllFilters, applyDateFilter, clearDateFilter, setFilterMode,'
    + ' sortBy, removeSortKey, clearSort, sortOrderOf, sortSummaryText };',
    ctx, { filename: 'bundle.js' }
);
const api = sandbox.__api;

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log('  PASS ' + name); }
    else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + extra : '')); }
}
const read = name => vm.runInContext(name, ctx);

const HEADERS = ['日期', '数量', '销售员'];
const ROWS = [
    { '日期': '2026-01-05', '数量': '10', '销售员': '张三' },
    { '日期': '2026-01-06', '数量': '3', '销售员': '李四' },
    { '日期': '2026-02-11', '数量': '8', '销售员': '王五' },
    { '日期': '2026-02-12', '数量': '25', '销售员': '张三' },
    { '日期': '2026-03-01', '数量': '12', '销售员': '赵六' }
];

function setState(rows, headers, extra) {
    sandbox.__rows = rows;
    sandbox.__headers = headers;
    sandbox.__extra = extra || {};
    vm.runInContext(`
        currentRows = __rows;
        currentHeaders = __headers;
        currentTableId = 1;
        searchKeyword = '';
        pageSize = 0;
        currentPage = 1;
        hiddenColumns = [];
        columnWidths = {};
        sortKeys = [];
        filterStates = new Map();
        filterColumn = null;
        filterMode = 'values';
        filterValues = null;
        filterCondition = 'contains';
        filterKeyword = '';
        __renders = 0;
        __toasts.length = 0;
        __status.length = 0;
    `, ctx);
    Object.keys(extra || {}).forEach(k => {
        vm.runInContext(`${k} = __extra[${JSON.stringify(k)}];`, ctx);
    });

    // 生效条件统一走 filterStates。为了不改几十处既有断言，这里兼容老写法：
    // 传 filterColumn + filterMode + filterValues/filterKeyword 时自动落成一条条件。
    // filterValues === null 表示「不筛选」，与以前一样不产生条件。
    const ex = extra || {};
    if (ex.filterColumn) {
        if (ex.filterMode === 'condition') {
            sandbox.__col = ex.filterColumn;
            sandbox.__state = {
                mode: 'condition', values: null,
                condition: ex.filterCondition || 'contains', keyword: ex.filterKeyword || ''
            };
            vm.runInContext('filterStates.set(__col, __state);', ctx);
        } else if (Array.isArray(ex.filterValues)) {
            sandbox.__col = ex.filterColumn;
            sandbox.__state = { mode: 'values', values: ex.filterValues, condition: 'contains', keyword: '' };
            vm.runInContext('filterStates.set(__col, __state);', ctx);
        }
    }
    // 多条件写法：filters = { 列名: ['值1','值2'] | { mode:'condition', condition, keyword } }
    if (ex.filters) {
        Object.keys(ex.filters).forEach(col => {
            const v = ex.filters[col];
            sandbox.__col = col;
            sandbox.__state = Array.isArray(v)
                ? { mode: 'values', values: v, condition: 'contains', keyword: '' }
                : Object.assign({ mode: 'condition', values: null, condition: 'contains', keyword: '' }, v);
            vm.runInContext('filterStates.set(__col, __state);', ctx);
        });
    }
}

const set = code => vm.runInContext(code, ctx);

console.log('[1] 值清单筛选');
setState(ROWS, HEADERS);
check('无筛选时不生效', api.isFilterActive() === false);
setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'values', filterValues: ['张三'] });
check('值筛选生效', api.isFilterActive() === true);
check('只保留勾选值', api.getFilteredRows().length === 2, api.getFilteredRows().length);
check('结果内容正确', api.getFilteredRows().every(r => r['销售员'] === '张三'));
setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'values', filterValues: ['张三', '李四'] });
check('多选值', api.getFilteredRows().length === 3, api.getFilteredRows().length);
setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'values', filterValues: [] });
check('空数组 = 结果为空集（不是「不筛选」）', api.isFilterActive() === true && api.getFilteredRows().length === 0);
setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'values', filterValues: null });
check('null = 不筛选', api.isFilterActive() === false && api.getFilteredRows().length === 5);

console.log('\n[2] 条件筛选（五种条件）');
const cond = (c, k) => {
    setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'condition', filterCondition: c, filterKeyword: k });
    return api.getFilteredRows().length;
};
check('包含「张」', cond('contains', '张') === 2, cond('contains', '张'));
check('不包含「张」', cond('notContains', '张') === 3, cond('notContains', '张'));
check('等于「张三」', cond('equals', '张三') === 2, cond('equals', '张三'));
check('开头是「赵」', cond('startsWith', '赵') === 1, cond('startsWith', '赵'));
check('结尾是「四」', cond('endsWith', '四') === 1, cond('endsWith', '四'));
check('关键词为空时不筛选', cond('contains', '') === 5);
setState([{ '销售员': 'ABC' }], ['销售员'],
    { filterColumn: '销售员', filterMode: 'condition', filterCondition: 'contains', filterKeyword: 'abc' });
check('条件筛选大小写不敏感', api.getFilteredRows().length === 1, api.getFilteredRows().length);

console.log('\n[3] 筛选不污染 currentRows（数据安全核心回归）');
setState(ROWS, HEADERS);
let snapshot = JSON.stringify(read('currentRows'));
set("filterColumn = '销售员'; filterMode = 'values'; filterValues = ['张三'];");
api.getFilteredRows();
api.buildDisplayRows();
check('读取筛选结果后 currentRows 一字未改', JSON.stringify(read('currentRows')) === snapshot);
check('currentRows 行数仍是 5', read('currentRows').length === 5, read('currentRows').length);
setState(ROWS, HEADERS);
api.setFilterMode('values');
set("filterColumn = '数量';");
fakeValueItems = [
    { value: '10', checked: true }, { value: '3', checked: false },
    { value: '8', checked: false }, { value: '25', checked: false }, { value: '12', checked: false }
];
api.applyFilter();
check('applyFilter 生效', api.isFilterActive() === true && api.buildDisplayRows().length === 1);
check('applyFilter 之后 currentRows 仍是 5 行（保存不会丢行）', read('currentRows').length === 5, read('currentRows').length);
check('applyFilter 触发重绘', sandbox.__renders >= 1);

console.log('\n[4] applyFilter 的三种勾选状态');
setState(ROWS, HEADERS);
api.setFilterMode('values');
set("filterColumn = '销售员';");
fakeValueItems = [
    { value: '张三', checked: true }, { value: '李四', checked: true },
    { value: '王五', checked: true }, { value: '赵六', checked: true }
];
api.applyFilter();
check('全部勾选 = 不筛选（等同清除）', api.isFilterActive() === false && api.buildDisplayRows().length === 5);

fakeValueItems = [
    { value: '张三', checked: true }, { value: '李四', checked: false },
    { value: '王五', checked: false }, { value: '赵六', checked: false }
];
api.applyFilter();
check('部分勾选 -> 只显示勾选值', api.buildDisplayRows().length === 2, api.buildDisplayRows().length);

fakeValueItems = [
    { value: '张三', checked: false }, { value: '李四', checked: false },
    { value: '王五', checked: false }, { value: '赵六', checked: false }
];
api.applyFilter();
check('一个都不勾 -> 空集（0 行），而非误显示全部', api.buildDisplayRows().length === 0);
check('空集也提示了结果为空', sandbox.__toasts.some(t => t.indexOf('没有勾选任何值') !== -1), JSON.stringify(sandbox.__toasts));

console.log('\n[5] 与全局搜索叠加（与关系）');
setState(ROWS, HEADERS, { filterColumn: '数量', filterMode: 'values', filterValues: ['3'], searchKeyword: '李四' });
check('同时满足搜索与筛选 -> 1 行', api.getFilteredRows().length === 1);
setState(ROWS, HEADERS, { filterColumn: '数量', filterMode: 'values', filterValues: ['3'], searchKeyword: '王五' });
check('只满足其一时为空', api.getFilteredRows().length === 0);

console.log('\n[6] 与排序叠加');
setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'values', filterValues: ['张三'], sortKeys: [{ field: '数量', order: 1 }] });
check('先筛选后排序', api.buildDisplayRows().map(r => r['数量']).join(',') === '10,25',
    api.buildDisplayRows().map(r => r['数量']).join(','));
set("sortKeys = [{ field: '数量', order: -1 }];");
check('降序', api.buildDisplayRows().map(r => r['数量']).join(',') === '25,10');

console.log('\n[6b] 多列排序交互（sortBy / removeSortKey / clearSort）');
setState(ROWS, HEADERS);
api.sortBy('销售员');
check('单击 → 升序，且成为唯一排序键',
    api.sortSummaryText() === '销售员 ↑' && read('sortKeys').length === 1, api.sortSummaryText());
api.sortBy('销售员');
check('再单击 → 转降序', api.sortSummaryText() === '销售员 ↓', api.sortSummaryText());
api.sortBy('销售员');
check('第三次单击 → 取消该列排序', read('sortKeys').length === 0, JSON.stringify(read('sortKeys')));

setState(ROWS, HEADERS);
api.sortBy('销售员');
api.sortBy('数量', true);
check('Shift+点击 → 追加为次级排序键',
    api.sortSummaryText() === '销售员 ↑ → 数量 ↑', api.sortSummaryText());
api.sortBy('数量', true);
check('Shift+再点击 → 该键转降序', api.sortSummaryText() === '销售员 ↑ → 数量 ↓', api.sortSummaryText());
api.sortBy('数量', true);
check('Shift+第三次点击 → 移除该键，主键保留', api.sortSummaryText() === '销售员 ↑', api.sortSummaryText());
api.sortBy('数量', true);
api.sortBy('数量', true);
api.sortBy('数量', true);
check('反复追加 / 移除后仍只有主键', api.sortSummaryText() === '销售员 ↑', api.sortSummaryText());

setState(ROWS, HEADERS);
api.sortBy('数量');
check('sortOrderOf：参与排序给方向，未参与给 0',
    api.sortOrderOf('数量') === 1 && api.sortOrderOf('销售员') === 0,
    api.sortOrderOf('数量') + '/' + api.sortOrderOf('销售员'));

setState(ROWS, HEADERS);
api.sortBy('销售员');
api.sortBy('数量', true);
api.removeSortKey('数量');
check('removeSortKey 只摘掉指定键', api.sortSummaryText() === '销售员 ↑', api.sortSummaryText());
api.clearSort();
check('clearSort 清空全部排序', read('sortKeys').length === 0 && api.buildDisplayRows().length === 5);

setState(ROWS, HEADERS, { sortKeys: [{ field: '数量', order: 1 }] });
api.getFilteredRows();
api.buildDisplayRows();
check('排序不改动 currentRows（数据安全）',
    read('currentRows').length === 5 && read('currentRows')[0]['数量'] === '10',
    read('currentRows')[0]['数量']);

console.log('\n[7] resetFilter / 清除筛选');
setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'values', filterValues: ['张三'] });
dateInputValue = '2026-01-05';
api.resetFilter();
check('resetFilter 清掉列筛选', api.isFilterActive() === false);
check('resetFilter 一并清掉日期输入框', dateInputValue === '', JSON.stringify(dateInputValue));
check('resetFilter 后恢复全量', api.buildDisplayRows().length === 5);
check('resetFilter 后 filterSummaryText 为空', api.filterSummaryText() === '');
setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'values', filterValues: ['张三'] });
api.clearFilter();
check('clearFilter 清掉筛选并重绘', api.isFilterActive() === false);
check('clearFilter 触发重绘', sandbox.__renders >= 1);

console.log('\n[8] 筛选提示文案');
setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'values', filterValues: ['张三'] });
check('单值文案', api.filterSummaryText() === '销售员 = 张三', api.filterSummaryText());
setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'values', filterValues: ['张三', '李四'] });
check('双值文案', api.filterSummaryText() === '销售员 = 张三 / 李四', api.filterSummaryText());
setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'values', filterValues: ['张三', '李四', '王五'] });
check('多值文案折叠为个数', api.filterSummaryText() === '销售员 ∈ 3 个值', api.filterSummaryText());
setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'values', filterValues: [] });
check('空集文案', api.filterSummaryText().indexOf('未勾选') !== -1, api.filterSummaryText());
setState(ROWS, HEADERS, { filterColumn: '销售员', filterMode: 'condition', filterCondition: 'startsWith', filterKeyword: '张' });
check('条件文案', api.filterSummaryText() === '销售员 开头是 张', api.filterSummaryText());

console.log('\n[9] 值清单去重统计');
setState(ROWS, HEADERS);
set("filterColumn = '销售员';");
const distinct = api.filterDistinctValues();
// 按 zh-CN 语序（拼音）：li / wang / zhang / zhao
check('去重并按中文语序排序', distinct.map(d => d.value).join(',') === '李四,王五,张三,赵六',
    distinct.map(d => d.value).join(','));
check('计数正确', distinct.find(d => d.value === '张三').count === 2);
setState(ROWS, HEADERS);
set("filterColumn = '日期';");
check('全不重复的列每项计数为 1', api.filterDistinctValues().every(d => d.count === 1));

console.log('\n[10] 日期列识别 + 日期筛选（视图层）');
setState(ROWS, HEADERS);
check('按列名识别日期列', api.guessDateColumn() === '日期', api.guessDateColumn());
setState([{ 'A': '2026-01-05' }, { 'A': '2026-01-06' }, { 'A': '2026-01-07' }], ['A', 'B', 'C']);
check('列名无线索时按取值形态识别', api.guessDateColumn() === 'A', api.guessDateColumn());
setState([{ '甲': 'x' }, { '乙': 'y' }], ['甲', '乙']);
check('都不是日期列时返回 null', api.guessDateColumn() === null, api.guessDateColumn());

setState(ROWS, HEADERS);
dateInputValue = '2026-01-05';
api.applyDateFilter();
check('日期筛选落在日期列上', read('filterColumn') === '日期');
check('日期筛选显示 1 行', api.buildDisplayRows().length === 1, api.buildDisplayRows().length);
check('日期筛选不改 currentRows', read('currentRows').length === 5, read('currentRows').length);

setState(ROWS, HEADERS);
dateInputValue = '';
api.applyDateFilter();
check('未选日期时不筛选', api.isFilterActive() === false);

setState([{ '甲': 'x' }], ['甲']);
dateInputValue = '2026-01-05';
api.applyDateFilter();
check('没有日期列时给出提示', sandbox.__toasts.some(t => t.indexOf('没有找到可用于日期筛选的列') !== -1),
    JSON.stringify(sandbox.__toasts));

console.log('\n[11] 多列叠加（多列之间是「且」）');
setState(ROWS, HEADERS, { filters: { '销售员': ['张三'], '数量': ['10', '12'] } });
check('两条条件同时生效', api.isFilterActive() === true);
check('AND 语义：张三 且 数量 10/12 → 只有 1 行', api.buildDisplayRows().length === 1, api.buildDisplayRows().length);
check('保留的是同时满足两条件的行', api.buildDisplayRows()[0]['数量'] === '10', JSON.stringify(api.buildDisplayRows()));
check('多列筛选同样不改 currentRows', read('currentRows').length === 5);

setState(ROWS, HEADERS, { filters: { '销售员': ['张三'], '日期': { condition: 'startsWith', keyword: '2026-02' } } });
check('值筛选 + 条件筛选可叠加（张三 + 2 月 → 1 行）', api.buildDisplayRows().length === 1, api.buildDisplayRows().length);
check('叠加时条件说明用「，」串联', api.filterSummaryText() === '销售员 = 张三，日期 开头是 2026-02', api.filterSummaryText());
check('单列说明只描述自己', api.filterSummaryText('销售员') === '销售员 = 张三', api.filterSummaryText('销售员'));

setState(ROWS, HEADERS, { filters: { '销售员': ['张三'], '数量': [] } });
check('任一条件为空集 → 结果 0 行', api.buildDisplayRows().length === 0, api.buildDisplayRows().length);

setState(ROWS, HEADERS, { filters: { '销售员': ['张三'], '数量': ['10', '25'] } });
api.clearFilter('数量');
check('clearFilter(列名) 只摘掉那一列', api.filterSummaryText() === '销售员 = 张三', api.filterSummaryText());
check('剩下的一列仍然生效（张三 → 2 行）', api.buildDisplayRows().length === 2, api.buildDisplayRows().length);
api.clearAllFilters();
check('clearAllFilters 清空全部', api.isFilterActive() === false && api.buildDisplayRows().length === 5);

// applyFilter 走多列路径：筛完一列再筛另一列，两列都要在
setState(ROWS, HEADERS);
api.setFilterMode('values');
set("filterColumn = '销售员';");
fakeValueItems = [
    { value: '张三', checked: true }, { value: '李四', checked: false },
    { value: '王五', checked: false }, { value: '赵六', checked: false }
];
api.applyFilter();
set("filterColumn = '数量';");
// 值清单已被「张三」收窄：只剩 10 / 25（这两行才是张三的），测试桩必须与真实列表一致，
// 否则「勾了全部可见值」会被正确判定成「不加约束」而把条件删掉
fakeValueItems = [
    { value: '10', checked: true }, { value: '25', checked: false }
];
api.applyFilter();
check('连续两次 applyFilter：两列条件都在', api.filterSummaryText() === '销售员 = 张三，数量 = 10', api.filterSummaryText());
check('两列叠加后是 1 行（张三的 10）', api.buildDisplayRows().length === 1, api.buildDisplayRows().length);
check('第二次 applyFilter 没有把第一列顶掉', read('filterStates.size') === 2, read('filterStates.size'));

set("filterColumn = '数量';");
fakeValueItems = [
    { value: '10', checked: true }, { value: '25', checked: true }
];
api.applyFilter();
check('后一列勾满级联后的全部值 = 不额外约束，条件总数回到 1', read('filterStates.size') === 1,
    read('filterStates.size'));
check('前一列的筛选仍然保留', api.buildDisplayRows().length === 2, api.buildDisplayRows().length);

console.log('\n[12] 日期筛选与列筛选叠加');
setState(ROWS, HEADERS, { filters: { '销售员': ['张三'] } });
dateInputValue = '2026-02-12';
api.applyDateFilter();
check('日期条件叠加在已有列筛选上', read('filterStates.size') === 2, read('filterStates.size'));
check('张三 且 2026-02-12 → 1 行', api.buildDisplayRows().length === 1, api.buildDisplayRows().length);
api.clearDateFilter();
check('清除日期筛选后列筛选仍在', read('filterStates.size') === 1 && api.buildDisplayRows().length === 2,
    read('filterStates.size') + '/' + api.buildDisplayRows().length);

console.log('\n[13] 值清单按其它条件级联（Excel 语义）');
setState(ROWS, HEADERS, { filters: { '销售员': ['张三'] } });
set("filterColumn = '数量';");
let cascade = api.filterDistinctValues().map(v => v.value);
check('只列出「张三」那两行出现过的数量', cascade.join(',') === '10,25', cascade.join(','));
setState(ROWS, HEADERS, { filters: { '销售员': ['张三'] } });
set("filterColumn = '销售员';");
check('当前列自己的条件不参与取样（否则改都没法改）', api.filterDistinctValues().length === 4,
    api.filterDistinctValues().length);
setState(ROWS, HEADERS, { filters: { '销售员': ['王五'], '数量': [] } });
set("filterColumn = '日期';");
check('其它条件为空集时值清单也是空', api.filterDistinctValues().length === 0, api.filterDistinctValues().length);

console.log('\n================ 结果：' + pass + ' 通过 / ' + fail + ' 失败 ================');
process.exit(fail === 0 ? 0 : 1);
