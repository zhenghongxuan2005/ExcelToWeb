// ================================================================
// 列级格式的真实页面验收：格式弹窗 → 展示层 → 编辑同步 → 换行列交互
// ----------------------------------------------------------------
// 补的是 main-chain.spec.js 没覆盖的两处：格式弹窗与换行列的键盘导航 / 填充柄。
// 前置与 main-chain 相同（服务已在 5185 启动、本机或 CI 的 Chrome 可用）。
// 运行：cd tests/e2e && npm test
// ================================================================
const { chromium } = require('playwright-core');

const BASE = (process.env.TEST_BASE_URL || 'http://localhost:5185').replace(/\/$/, '');
const CHROME = process.env.CHROME_PATH
    || (process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : '');

const USER = 'fmte2e' + String(Date.now()).slice(-7);
const PWD = 'fmt_pass_123';

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log('  PASS ' + name); }
    else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + extra : '')); }
}

async function post(path, body) {
    const res = await fetch(BASE + '/api' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    return { status: res.status, body: await res.json() };
}

async function main() {
    const health = await fetch(BASE + '/health').catch(() => null);
    if (!health || !health.ok) {
        console.error('服务未启动：' + BASE + '/health');
        process.exit(1);
    }

    const reg = await post('/auth/register', { username: USER, password: PWD, confirmPassword: PWD });
    check('注册账号成功', reg.status === 200 && reg.body.success, JSON.stringify(reg.body));
    const login = await post('/auth/login', { username: USER, password: PWD });
    check('登录取得 token', login.status === 200 && !!(login.body.data || {}).token);
    if (fail) process.exit(1);

    const creds = login.body.data;
    const launchOpts = { headless: true, args: ['--no-sandbox'] };
    if (CHROME) launchOpts.executablePath = CHROME;
    const browser = await chromium.launch(launchOpts);
    const context = await browser.newContext({ acceptDownloads: true });
    await context.addInitScript(({ token, refreshToken, familyId }) => {
        localStorage.setItem('token', token);
        localStorage.setItem('refreshToken', refreshToken);
        if (familyId) localStorage.setItem('familyId', familyId);
    }, creds);

    const page = await context.newPage();
    page.on('dialog', d => d.accept());
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(String(e)));

    const openFormat = async (column) => {
        // 上一步编辑可能让单元格建议列表浮出，它会盖住列菜单按钮；先收起再操作
        await page.keyboard.press('Escape');
        await page.evaluate(() => {
            const a = document.activeElement;
            if (a && typeof a.blur === 'function') a.blur();
        });
        // 列下拉菜单是 hover 展开的；用真实 hover + click 走用户路径
        await page.locator('.toolbar-right .dropdown').first().hover();
        await page.locator('.column-format-btn[data-col="' + column + '"]').click();
        await page.locator('#columnFormatModal').waitFor({ state: 'visible' });
    };

    try {
        const csv = '名称,数量,备注\n'
            + '甲,10,这是一段很长很长很长很长很长很长很长很长很长很长很长很长很长的备注\n'
            + '乙,3,短备注\n';
        await page.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
        await page.locator('#fileInput').setInputFiles({
            name: 'fmt.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8')
        });
        await page.locator('.cell-input').first().waitFor({ state: 'visible', timeout: 20000 });
        check('上传后表格已渲染', (await page.locator('.cell-input').count()) >= 6);

        // 1) 格式弹窗：数量列设 两位小数 / 右对齐 / 大号
        await openFormat('数量');
        await page.locator('#columnFormatNumber').selectOption('decimal2');
        await page.locator('#columnFormatAlign').selectOption('right');
        await page.locator('#columnFormatFont').selectOption('15');
        await page.locator('[onclick="applyColumnFormat()"]').click();

        const numCells = page.locator('td.has-format');
        check('数字格式应用到整列单元格', (await numCells.count()) >= 2, await numCells.count());
        const firstNumCell = numCells.first();
        const cls = await firstNumCell.getAttribute('class');
        check('对齐与字号 class 落在单元格上',
            cls.indexOf('fmt-align-right') !== -1 && cls.indexOf('fmt-fs-lg') !== -1, cls);
        check('展示层显示格式化值 10.00',
            (await firstNumCell.locator('.cell-view').textContent()).trim() === '10.00',
            await firstNumCell.locator('.cell-view').textContent());
        check('输入框仍是原值 10',
            (await firstNumCell.locator('.cell-input').inputValue()) === '10',
            await firstNumCell.locator('.cell-input').inputValue());

        // 2) 编辑后展示层同步（回归 render.js 的 syncCellDisplay）
        const numInput = firstNumCell.locator('.cell-input');
        await numInput.fill('25.5');
        await numInput.press('Tab');
        check('编辑后展示层同步为 25.50',
            (await firstNumCell.locator('.cell-view').textContent()).trim() === '25.50',
            await firstNumCell.locator('.cell-view').textContent());
        check('输入框仍是用户输入的原值 25.5',
            (await numInput.inputValue()) === '25.5', await numInput.inputValue());

        // 3) 备注列设自动换行
        await openFormat('备注');
        await page.locator('#columnFormatWrap').check();
        await page.locator('[onclick="applyColumnFormat()"]').click();
        const wrapCells = page.locator('td.fmt-wrap');
        check('换行应用到整列单元格', (await wrapCells.count()) >= 2, await wrapCells.count());
        const wrapView = wrapCells.first().locator('.cell-view');
        check('换行展示层允许折行',
            (await wrapView.evaluate(el => getComputedStyle(el).whiteSpace)) === 'pre-wrap',
            await wrapView.evaluate(el => getComputedStyle(el).whiteSpace));
        const rowHeight = await page.locator('tbody tr').first().evaluate(el => el.getBoundingClientRect().height);
        check('换行列行高未被压塌', rowHeight >= 46, rowHeight);

        // 4) 换行列的键盘导航：Tab 仍应跳到另一个 .cell-input（项目自定义导航）
        const wrapInput = wrapCells.first().locator('.cell-input');
        await wrapInput.focus();
        await wrapInput.press('Tab');
        const afterTab = await page.evaluate(() => ({
            isCell: document.activeElement && document.activeElement.classList.contains('cell-input'),
            key: document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null
        }));
        check('换行列按 Tab 仍跳到下一个单元格', afterTab.isCell === true, JSON.stringify(afterTab));

        // 5) 填充柄：mousedown 建立选区后由 range.js 挂出
        await page.locator('tbody tr').first().locator('td.editable-cell').first().click({ position: { x: 20, y: 20 } });
        await page.waitForTimeout(150);
        check('选区后填充柄仍可挂出', (await page.locator('.range-fill-handle').count()) > 0,
            await page.locator('.range-fill-handle').count());

        check('整条链路没有未捕获 JS 异常', pageErrors.length === 0, pageErrors.join(' | '));

        const tableId = await page.evaluate(() => window.currentTableId || null);
        if (tableId) {
            await fetch(BASE + '/api/excel/delete?tableId=' + tableId, {
                method: 'DELETE',
                headers: { 'Authorization': 'Bearer ' + creds.token }
            }).catch(() => {});
        }
    } finally {
        await browser.close();
    }

    console.log('\n================ 结果：' + pass + ' 通过 / ' + fail + ' 失败 ================');
    process.exit(fail === 0 ? 0 : 1);
}

main().catch(err => {
    console.error('E2E 运行异常：', err);
    process.exit(1);
});
