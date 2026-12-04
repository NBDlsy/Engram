import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 用独立浏览器配置加载实际发布文件，不连接用户会话或真实酒馆接口。
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const browserPath = [
    process.env.ENGRAM_BROWSER_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
].find(candidate => candidate && existsSync(candidate));
assert.ok(browserPath, '请安装 Chrome/Chromium，或用 ENGRAM_BROWSER_PATH 指定浏览器路径');

const assetBase = '/scripts/extensions/third-party/Engram/';
const cachedAssetBase = '/scripts/extensions/third-party/Engram-cached/';
const assetFiles = [manifest.js, manifest.css, 'dist/index.js', 'dist/style.css'];
const assets = new Map([assetBase, cachedAssetBase].flatMap(base => assetFiles.map(file => [base + file, file])));
let oldScriptRequests = 0;
const hostMarkup = nested => `<div id="top-settings-holder">${nested ? '<div>' : ''}<div id="WI-SP-button"></div>${nested ? '</div>' : ''}</div><div id="leftSendForm"></div>`;
const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === `${cachedAssetBase}dist/index.js`) {
        oldScriptRequests++;
        res.setHeader('Content-Type', 'text/javascript');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.end('window.__cachedOldEngram = true;');
        return;
    }
    if (url.pathname === '/') {
        if (url.searchParams.has('prime')) {
            res.setHeader('Content-Type', 'text/html');
            res.end(`<script type="module" src="${cachedAssetBase}dist/index.js"></script>`);
            return;
        }
        const delayed = url.searchParams.has('delayed');
        const nested = url.searchParams.has('nested');
        const stalled = url.searchParams.has('stalled');
        const memory = url.searchParams.has('memory');
        const base = url.searchParams.has('cached') ? cachedAssetBase : assetBase;
        const scriptFile = url.searchParams.has('legacy') ? 'dist/index.js' : manifest.js;
        const styleFile = url.searchParams.has('legacy') ? 'dist/style.css' : manifest.css;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${base + styleFile}"></head><body>
            <div id="host-ui">${delayed ? '' : hostMarkup(nested)}</div>
            <script>
            window.__errors = [];
            window.__browserRun = ${JSON.stringify(url.searchParams.get('run'))};
            addEventListener('error', event => window.__errors.push(event.error?.stack || event.message));
            addEventListener('unhandledrejection', event => window.__errors.push(event.reason?.stack || String(event.reason)));
            const eventSource = { on(){}, once(){}, off(){}, removeListener(){}, emit(){}, makeLast(){}, makeFirst(){} };
            const context = {
                chat: [], characters: [], characterId: null, chatId: ${memory ? "'browser-dedup'" : 'null'}, name1: 'User', name2: 'Character',
                extensionSettings: ${memory ? "{ engram: { hasSeenWelcome: true, lastOpenedTab: 'memory' } }" : '{}'}, eventSource, event_types: {}, saveSettingsDebounced(){},
                getRequestHeaders(){return {'Content-Type': 'application/json'};}
            };
            window.SillyTavern = { getContext: () => context };
            window.toastr = { info(){}, error(){}, warning(){}, success(){} };
            window.$ = window.jQuery = () => ({ on(){}, off(){}, trigger(){} });
            ${stalled ? `window.TavernHelper = {
                getGlobalWorldbookNames: () => ['[Engram] Global'],
                getWorldbookNames: () => ['[Engram] Global'],
                getWorldbook: () => { window.__worldbookRequested = true; return new Promise(() => {}); }
            };` : ''}
            ${delayed ? `setTimeout(() => document.getElementById('host-ui').innerHTML = ${JSON.stringify(hostMarkup(nested))}, 1500);` : ''}
            </script>
            <script type="module" src="${base + scriptFile}"></script>
            </body></html>`);
        return;
    }
    const file = assets.get(url.pathname);
    if (file) {
        res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'text/css');
        res.end(readFileSync(join(root, file)));
        return;
    }
    res.writeHead(404).end();
});

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const profile = mkdtempSync(join(tmpdir(), 'engram-browser-'));
let browser;
let socket;
const pending = new Map();
try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = spawn(browserPath, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
        '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
    ], { windowsHide: true, stdio: 'ignore' });
    let launchError;
    browser.on('error', error => { launchError = error; });
    const portFile = join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 100 && !existsSync(portFile) && !launchError; i++) {await pause(100);}
    if (launchError) {throw launchError;}
    assert.ok(existsSync(portFile), '浏览器未在 10 秒内启动');
    const debugPort = readFileSync(portFile, 'utf8').split('\n')[0];
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, {
        method: 'PUT', signal: AbortSignal.timeout(10000),
    })).json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('CDP 连接超时')), 10000);
        socket.onopen = () => { clearTimeout(timer); resolve(); };
        socket.onerror = () => { clearTimeout(timer); reject(new Error('CDP 连接失败')); };
    });
    socket.onmessage = event => {
        const data = JSON.parse(event.data);
        const request = pending.get(data.id);
        if (!request) {return;}
        pending.delete(data.id);
        clearTimeout(request.timer);
        if (data.error) {request.reject(new Error(data.error.message));}
        else {request.resolve(data.result);}
    };
    let sequence = 0;
    const call = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP 超时: ${method}`)); }, 10000);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
        const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (exceptionDetails) {throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);}
        return result.value;
    };
    const waitFor = async expression => {
        for (let i = 0; i < 50; i++) {
            if (await evaluate(expression)) {return;}
            await pause(100);
        }
        throw new Error(`界面等待超时: ${expression}`);
    };
    const assertEntrances = async () => {
        await waitFor("document.querySelectorAll('#engram-drawer').length === 1 && document.querySelectorAll('#engram-quick-panel-trigger').length === 1 && !!document.getElementById('engram-global-overlay')");
        assert.deepEqual(await evaluate('window.__errors'), [], '发布脚本执行时发生异常');
    };
    await call('Runtime.enable');
    await call('Page.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    const scenarios = [
        { name: '宿主界面已就绪', query: '' },
        { name: '宿主界面延迟出现', query: '?delayed=1' },
        { name: '世界书按钮嵌套', query: '?nested=1' },
        { name: '世界书请求持续等待', query: '?stalled=1' },
        { name: '延迟界面与世界书等待同时发生', query: '?delayed=1&stalled=1' },
        { name: '宿主界面重绘', query: '', redraw: true },
        { name: '列表选中重复并批量删除', query: '?memory=1', memory: true },
        { name: '窄屏显示选中重复文字并可清理', query: '?memory=1', memory: true, mobile: true },
        { name: '已选中 5 条记录时仍可选中重复', query: '?memory=1', memory: true, selectedFive: true },
        { name: '旧脚本长期缓存存在时加载新版本', query: '?memory=1&cached=1', memory: true, cached: true },
        { name: '旧清单固定入口转发到新版本', query: '?memory=1&legacy=1', memory: true },
    ];
    let failures = 0;
    for (const [index, scenario] of scenarios.entries()) {
        try {
            await call('Emulation.setDeviceMetricsOverride', {
                width: scenario.mobile ? 390 : 1280, height: scenario.mobile ? 844 : 900,
                deviceScaleFactor: 1, mobile: Boolean(scenario.mobile),
            });
            const run = String(index);
            const separator = scenario.query ? '&' : '?';
            if (scenario.cached) {
                await call('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?prime=1` });
                await waitFor('window.__cachedOldEngram === true');
                assert.ok(await evaluate(`fetch('${cachedAssetBase}dist/index.js', { cache: 'force-cache' }).then(response => response.text()).then(text => text.includes('__cachedOldEngram'))`));
                assert.equal(oldScriptRequests, 1, '旧脚本应已进入浏览器缓存');
            }
            await call('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/${scenario.query}${separator}run=${run}` });
            await waitFor(`document.readyState === 'complete' && window.__browserRun === ${JSON.stringify(run)}`);
            await assertEntrances();
            if (scenario.query.includes('stalled')) {await waitFor('window.__worldbookRequested === true');}
            if (scenario.redraw) {
                await evaluate(`document.getElementById('host-ui').innerHTML = ${JSON.stringify(hostMarkup(false))}`);
                await assertEntrances();
            }
            await evaluate("document.getElementById('engram-drawer-icon').click()");
            await waitFor("!!document.getElementById('engram-panel-root')");
            if (scenario.memory) {
                await waitFor("document.querySelector('button[title^=\"选中来源楼层\"]')?.disabled === false");
                // 等待面板入场动画结束，验证用户可以真正点击，而不只是 DOM 已存在。
                await waitFor(`(() => {
                    const element = document.querySelector('button[aria-label="选中重复"]');
                    const rect = element?.getBoundingClientRect();
                    return rect && rect.width > 0 && rect.height > 0 && rect.left >= -1 && rect.right <= innerWidth + 1 &&
                        element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
                })()`);
                const button = await evaluate(`(() => {
                    const element = document.querySelector('button[aria-label="选中重复"]');
                    const rect = element.getBoundingClientRect();
                    return { text: element.innerText.trim(), visible: rect.width > 0 && rect.height > 0 && rect.left >= -1 && rect.right <= innerWidth + 1, narrow: innerWidth < 768, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
                })()`);
                assert.equal(button.text, '选中重复');
                assert.equal(button.visible, true, '按钮必须位于可视区域');
                assert.equal(button.narrow, Boolean(scenario.mobile));
                assert.equal(await evaluate(`document.querySelector('[data-engram-version]')?.textContent.trim()`), `v${manifest.version}`);
                if (scenario.cached) {
                    assert.equal(await evaluate('Boolean(window.__cachedOldEngram)'), false, '不得执行旧 URL 缓存中的脚本');
                    assert.equal(oldScriptRequests, 1);
                }
                await evaluate(`new Promise((resolve, reject) => {
                    const request = indexedDB.open('Engram_browser-dedup');
                    request.onerror = () => reject(request.error);
                    request.onsuccess = () => {
                        const db = request.result;
                        const tx = db.transaction('events', 'readwrite');
                        const table = tx.objectStore('events');
                        table.clear();
                        const base = {
                            summary: '购物:\\nAlice 买了苹果', level: 0, significance_score: 0.5,
                            is_archived: false, is_embedded: false,
                            source_range: { start_index: 1, end_index: 10 },
                            structured_kv: { event: '购物', time_anchor: '', role: ['Alice'], location: [], logic: [], causality: '' },
                        };
                        table.put({ ...base, id: 'keep', timestamp: 1, is_locked: true });
                        table.put({ ...base, id: 'duplicate', timestamp: 2 });
                        table.put({ ...base, id: 'different-event', summary: '遇见朋友', timestamp: 3 });
                        ${scenario.selectedFive ? `table.put({ ...base, id: 'extra-1', summary: '去图书馆', timestamp: 4 });
                        table.put({ ...base, id: 'extra-2', summary: '回家', timestamp: 5 });` : ''}
                        tx.oncomplete = () => { db.close(); resolve(true); };
                        tx.onerror = () => { db.close(); reject(tx.error); };
                    };
                })`);
                if (scenario.selectedFive) {
                    await evaluate(`document.querySelector('button[title="刷新"]').click()`);
                    await waitFor(`Array.from(document.querySelectorAll('span')).some(span => span.textContent === '5 项')`);
                    await evaluate(`document.querySelector('input[type="checkbox"]').click()`);
                    await waitFor(`!!document.querySelector('button[aria-label="删除选中项目 (5)"]')`);
                }
                const point = await evaluate(`(() => { const rect = document.querySelector('button[aria-label="选中重复"]').getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()`);
                await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
                await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
                await waitFor(`!!document.querySelector('button[aria-label="删除选中项目 (1)"]')`);
                await evaluate(`window.confirm = () => true; document.querySelector('button[aria-label="删除选中项目 (1)"]').click()`);
                await waitFor(`!document.querySelector('button[aria-label="删除选中项目 (1)"]')`);
                const ids = await evaluate(`new Promise((resolve, reject) => {
                    const request = indexedDB.open('Engram_browser-dedup');
                    request.onerror = () => reject(request.error);
                    request.onsuccess = () => {
                        const db = request.result;
                        const read = db.transaction('events').objectStore('events').getAllKeys();
                        read.onsuccess = () => { db.close(); resolve(read.result); };
                        read.onerror = () => { db.close(); reject(read.error); };
                    };
                })`);
                assert.deepEqual(ids.sort(), scenario.selectedFive ? ['different-event', 'extra-1', 'extra-2', 'keep'] : ['different-event', 'keep']);
                assert.deepEqual(await evaluate('window.__errors'), []);
            }
            console.log(`PASS ${scenario.name}`);
        } catch (error) {
            failures++;
            console.error(`FAIL ${scenario.name}: ${error.message}`);
            console.error(await evaluate('JSON.stringify(window.__errors)').catch(() => '无法读取浏览器错误'));
            if (scenario.memory) {
                console.error(await evaluate('document.body.innerText').catch(() => '无法读取列表状态'));
            }
        }
    }
    assert.equal(failures, 0, `${failures} 个浏览器场景失败`);
    console.log(`Engram ${manifest.version} 浏览器入口检查通过（${scenarios.length} 个场景）`);
} finally {
    for (const request of pending.values()) {clearTimeout(request.timer);}
    socket?.close();
    // 只终止本脚本以独立 profile 启动的无头浏览器。
    browser?.kill();
    server.closeAllConnections();
    server.close();
}
