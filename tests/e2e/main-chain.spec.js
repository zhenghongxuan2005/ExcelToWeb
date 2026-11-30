// ================================================================
// 真实浏览器主链路：登录 → 上传 → 编辑 → 保存 → 刷新持久化 → 导出
// ----------------------------------------------------------------
// 前置：服务已启动（默认 http://localhost:5185，可用 TEST_BASE_URL 改），
//       数据库可用；本机 Chrome 路径可用 CHROME_PATH 覆盖。
// 运行：cd tests/e2e && npm test
//
// 为什么用 playwright-core + 系统 Chrome：不下载浏览器二进制，
// CI / 离线环境只要有 Chrome 就能跑；wwwroot 的零构建不受影响。
// 登录态用 context.addInitScript 直接注入 token：登录页在本地会尝试
// Windows 自动登录，从 UI 走会引入与本次链路无关的分支。
// ================================================================
const fs = require('fs');
const { chromium } = require('playwright-core');

const BASE = (process.env.TEST_BASE_URL || 'http://localhost:5185').replace(/\/$/, '');
// 本地默认用系统 Chrome；CI 上由 workflow 写入 CHROME_PATH（系统 Chrome 或空串＝用 playwright 下载的 chromium）
const CHROME = process.env.CHROME_PATH
    || (process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : '');

const USER = 'e2e' + String(Date.now()).slice(-8);   // 3-20 位、仅字母数字
const PWD = 'e2e_pass_123';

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
    // 0) 服务可达
    const health = await fetch(BASE + '/health').catch(() => null);
    if (!health || !health.ok) {
        console.error('服务未启动或不可用：' + BASE + '/health');
        console.error('请先启动服务（例如 python tests/run.py 会拉起 5185），再跑 npm test');
        process.exit(1);
    }

    // 1) 注册 + 登录（只取 token，主链路从编辑器页开始）
    const reg = await post('/auth/register', { username: USER, password: PWD, confirmPassword: PWD });
    check('注册账号成功', reg.status === 200 && reg.body.success, JSON.stringify(reg.body));
    const login = await post('/auth/login', { username: USER, password: PWD });
    check('登录取得 token', login.status === 200 && !!(login.body.data || {}).token, JSON.stringify(login.body));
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
    page.on('dialog', d => d.accept());           // 导出前若问「有未保存修改」，一律继续
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(String(e)));

    try {
        // 2) 打开编辑器并上传 CSV（与 xlsx 共用同一条导入链路）
        await page.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
        await page.locator('#fileInput').setInputFiles({
            name: 'e2e.csv',
            mimeType: 'text/csv',
            buffer: Buffer.from('日期,数量,单价\n2026-01-05,10,35.5\n2026-01-06,3,120\n', 'utf8')
        });
        await page.locator('.cell-input').first().waitFor({ state: 'visible', timeout: 20000 });
        check('上传后表格渲染出单元格', (await page.locator('.cell-input').count()) >= 6,
            await page.locator('.cell-input').count());

        const first = page.locator('.cell-input').first();
        const before = await first.inputValue();
        check('导入值正确（日期列首行）', before === '2026-01-05', before);

        // 3) 编辑 + 保存
        const NEW_VALUE = '2026-01-09';
        await first.fill(NEW_VALUE);
        await first.press('Tab');
        check('编辑后输入框是新值', (await first.inputValue()) === NEW_VALUE, await first.inputValue());

        await page.locator('[onclick="saveData()"]').click();
        await page.waitForFunction(() => document.body.innerText.indexOf('保存') !== -1, { timeout: 10000 });
        await page.waitForTimeout(800);   // 等保存请求落库

        // 4) 刷新：证明保存真的写进库，而不是只改了内存
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('.cell-input').first().waitFor({ state: 'visible', timeout: 20000 });
        const persisted = await page.locator('.cell-input').first().inputValue();
        check('刷新后编辑值仍在（保存落库）', persisted === NEW_VALUE, persisted);

        // 5) 导出 xlsx
        const downloadPromise = page.waitForEvent('download', { timeout: 20000 });
        await page.evaluate(() => exportExcel());
        const download = await downloadPromise;
        const name = download.suggestedFilename();
        check('导出文件名是 .xlsx', /\.xlsx$/i.test(name), name);

        const path = await download.path();
        const bytes = path ? fs.readFileSync(path) : Buffer.alloc(0);
        check('导出件非空且是 zip(xlsx)', bytes.length > 100 && bytes[0] === 0x50 && bytes[1] === 0x4b,
            bytes.length + ' bytes');

        // 6) 页面没有未捕获异常
        check('整条链路没有未捕获 JS 异常', pageErrors.length === 0, pageErrors.join(' | '));

        // 7) 清理测试表，避免污染库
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
