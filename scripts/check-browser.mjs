import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';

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
        const sync = url.searchParams.has('sync');
        const databaseExport = url.searchParams.has('export');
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
                chat: [], characters: [], characterId: null, chatId: ${sync ? JSON.stringify('browser-sync-' + url.searchParams.get('run')) : databaseExport ? JSON.stringify('browser-export-' + url.searchParams.get('run')) : memory ? "'browser-dedup'" : 'null'}, name1: 'User', name2: 'Character',
                extensionSettings: ${sync || databaseExport ? JSON.stringify({ engram: { hasSeenWelcome: true, lastReadVersion: manifest.version, lastOpenedTab: 'settings', apiSettings: { enableAnimations: false }, syncConfig: { enabled: sync, autoSync: false } } }) : memory ? "{ engram: { hasSeenWelcome: true, lastOpenedTab: 'memory' } }" : '{}'}, eventSource, event_types: {}, saveSettingsDebounced(){},
                getRequestHeaders(){return {'Content-Type': 'application/json'};}
            };
            window.SillyTavern = { getContext: () => context };
            window.toastr = { info(){}, error(){}, warning(){}, success(){} };
            window.$ = window.jQuery = () => ({ on(){}, off(){}, trigger(){} });
            ${sync ? `
            window.__syncFiles = {};
            window.__syncUploads = 0;
            window.__syncReject = false;
            const nativeFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const path = new URL(String(input), location.href).pathname;
                if (path === '/api/files/upload') {
                    window.__syncUploads++;
                    if (window.__syncReject) {return new Response(null, { status: 503 });}
                    const body = JSON.parse(init.body);
                    const bytes = Uint8Array.from(atob(body.data), char => char.charCodeAt(0));
                    window.__syncFiles[body.name] = new TextDecoder().decode(bytes);
                    return new Response('{}', { status: 200 });
                }
                if (path.startsWith('/user/files/')) {
                    const content = window.__syncFiles[path.split('/').at(-1)];
                    return new Response(content || null, { status: content ? 200 : 404 });
                }
                return nativeFetch(input, init);
            };` : ''}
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
const downloadDirectory = mkdtempSync(join(tmpdir(), 'engram-export-'));
const downloads = [];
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
        if (data.method === 'Browser.downloadWillBegin') {downloads.push(data.params);}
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
    await call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDirectory, eventsEnabled: true });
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
        { name: '同步设置、立即同步去重与失败恢复', query: '?sync=1', sync: true },
        { name: '窄屏同步设置与手动上传', query: '?sync=1', sync: true, mobile: true },
        { name: '数据库单库、批量文件导入导出与错误预览', query: '?export=1', databaseExport: true },
        { name: '窄屏数据库勾选、全选与文件导入导出', query: '?export=1', databaseExport: true, mobile: true },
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
            if (scenario.databaseExport) {
                await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '数据管理')`);
                await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '数据管理').click()`);
                const currentId = `browser-export-${run}`;
                const historicalId = `browser-export-${run}-中文/历史`;
                const emptyId = `browser-export-${run}-空库`;
                await evaluate(`Promise.all(${JSON.stringify([currentId, historicalId, emptyId])}.map(chatId => new Promise((resolve, reject) => {
                    const request = indexedDB.open('Engram_' + chatId, 30);
                    request.onerror = () => reject(request.error);
                    request.onupgradeneeded = () => {
                        const db = request.result;
                        const events = db.createObjectStore('events', { keyPath: 'id' });
                        for (const key of ['timestamp', 'significance_score', 'level', 'is_archived', 'is_embedded']) {events.createIndex(key, key);}
                        const entities = db.createObjectStore('entities', { keyPath: 'id' });
                        for (const key of ['type', 'name', 'is_archived']) {entities.createIndex(key, key);}
                        entities.createIndex('aliases', 'aliases', { multiEntry: true });
                        db.createObjectStore('meta', { keyPath: 'key' });
                    };
                    request.onsuccess = () => {
                        const db = request.result;
                        const tx = db.transaction(['events', 'entities', 'meta'], 'readwrite');
                        if (chatId !== ${JSON.stringify(emptyId)}) {
                            tx.objectStore('events').put({
                                id: 'event', summary: '完整记忆与向量', timestamp: 1, level: 0,
                                is_archived: true, is_embedded: true, embedding: [0.1, -0.2],
                                significance_score: 0.5, source_range: { start_index: 1, end_index: 10 },
                                structured_kv: { event: '测试', time_anchor: '', role: [], location: [], logic: [], causality: '' },
                            });
                            tx.objectStore('entities').put({ id: 'entity', name: '中文角色', type: 'char', aliases: [], description: '资料', profile: {}, last_updated_at: 1, embedding: [0.3] });
                        }
                        tx.objectStore('meta').put({ key: 'scope_state', value: { chatId, last_summarized_floor: 10 } });
                        tx.objectStore('meta').put({ key: '_sync', value: { lastSyncedAt: 1000 } });
                        tx.oncomplete = () => { db.close(); resolve(true); };
                        tx.onerror = () => { db.close(); reject(tx.error); };
                    };
                })))`);
                await evaluate(`document.querySelector('button[title="刷新列表"]').click()`);
                const singleSelector = `[aria-label=${JSON.stringify('导出数据库 ' + currentId)}]`;
                await waitFor(`document.querySelector(${JSON.stringify(singleSelector)})?.disabled === false`);
                const clickVisibleButton = async selector => {
                    const point = await evaluate(`(() => {
                        const element = document.querySelector(${JSON.stringify(selector)});
                        element.scrollIntoView({ block: 'center' });
                        const rect = element.getBoundingClientRect();
                        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, left: rect.left, right: rect.right, visible: element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)) };
                    })()`);
                    assert.ok(point.left >= -1 && point.right <= (scenario.mobile ? 390 : 1280) + 1 && point.visible, '操作按钮必须在可视区域且可以点击');
                    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
                    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
                };
                const downloadFile = async selector => {
                    const count = downloads.length;
                    await clickVisibleButton(selector);
                    for (let attempt = 0; attempt < 50; attempt++) {
                        const download = downloads[count];
                        if (download && existsSync(join(downloadDirectory, download.suggestedFilename))) {
                            return { name: download.suggestedFilename, data: readFileSync(join(downloadDirectory, download.suggestedFilename)) };
                        }
                        await pause(100);
                    }
                    throw new Error('导出文件未完成下载');
                };
                const single = await downloadFile(singleSelector);
                assert.ok(single.name.endsWith('.json'));
                const dump = JSON.parse(single.data.toString('utf8'));
                assert.equal(dump.meta.chatId, currentId);
                assert.equal(dump.meta.scope_state.last_summarized_floor, 10);
                assert.equal(dump.meta._sync, undefined);
                assert.deepEqual(dump.events[0].embedding, [0.1, -0.2]);
                assert.deepEqual(dump.entities[0].embedding, [0.3]);
                await evaluate(`${JSON.stringify([currentId, historicalId])}.forEach(chatId => document.querySelector('[aria-label=' + JSON.stringify('选择数据库 ' + chatId) + ']').click())`);
                await waitFor(`document.querySelector('[aria-label="批量导出选中数据库"]').disabled === false`);
                const batch = await downloadFile('[aria-label="批量导出选中数据库"]');
                assert.ok(batch.name.endsWith('.zip'));
                const entries = Object.values(unzipSync(batch.data)).map(bytes => JSON.parse(strFromU8(bytes)));
                assert.deepEqual(entries.map(data => data.meta.chatId).sort(), [currentId, historicalId].sort(), 'ZIP 只能包含选中的库');
                assert.ok(entries.every(data => data.events[0].summary === '完整记忆与向量'));
                await evaluate(`document.querySelector('[aria-label="全选数据库"]').click()`);
                const total = await evaluate(`document.querySelectorAll('[aria-label^="选择数据库 "]').length`);
                await waitFor(`document.querySelector('[aria-label="批量导出选中数据库"]').textContent.includes('（${total}）')`);
                await evaluate(`document.querySelector('[aria-label="全选数据库"]').click()`);
                await waitFor(`document.querySelector('[aria-label="批量导出选中数据库"]').disabled === true`);
                const databaseNames = () => evaluate(`indexedDB.databases().then(dbs => dbs.map(db => db.name).sort())`);
                const readDatabase = chatId => evaluate(`new Promise((resolve, reject) => {
                    const request = indexedDB.open('Engram_' + ${JSON.stringify(chatId)});
                    request.onerror = () => reject(request.error);
                    request.onsuccess = () => {
                        const db = request.result;
                        const tx = db.transaction(['events', 'entities', 'meta'], 'readonly');
                        const data = {};
                        for (const table of ['events', 'entities', 'meta']) {
                            const read = tx.objectStore(table).getAll();
                            read.onsuccess = () => { data[table] = read.result; };
                        }
                        tx.oncomplete = () => { db.close(); resolve(data); };
                        tx.onerror = () => { db.close(); reject(tx.error); };
                    };
                })`);
                const sourceBefore = await readDatabase(currentId);
                const selectFiles = async (selector, paths) => {
                    const { root: documentRoot } = await call('DOM.getDocument');
                    const { nodeId } = await call('DOM.querySelector', { nodeId: documentRoot.nodeId, selector });
                    await call('DOM.setFileInputFiles', { nodeId, files: paths });
                    await waitFor(`!!document.querySelector('[aria-label="确认导入数据库"]')`);
                };
                const singlePath = join(downloadDirectory, single.name);
                const namesBefore = await databaseNames();
                await selectFiles('[aria-label="单库 JSON 导入文件"]', [singlePath]);
                assert.deepEqual(await databaseNames(), namesBefore, '导入预览不得写入数据库');
                assert.ok(await evaluate(`document.body.innerText.includes('已有同名库，将另存副本')`));
                await clickVisibleButton('[aria-label="确认导入数据库"]');
                await waitFor(`!document.querySelector('[aria-label="确认导入数据库"]') && document.body.innerText.includes('已导入 1 个数据库，失败 0 项')`);
                const added = (await databaseNames()).filter(name => !namesBefore.includes(name));
                assert.equal(added.length, 1);
                assert.ok(added[0].startsWith(`Engram_${currentId}__import_`));
                const restored = await readDatabase(added[0].slice('Engram_'.length));
                assert.deepEqual(restored.events, dump.events);
                assert.deepEqual(restored.entities, dump.entities);
                assert.equal(restored.meta.find(row => row.key === 'scope_state').value.chatId, added[0].slice('Engram_'.length));
                assert.equal(restored.meta.some(row => row.key === '_sync'), false);
                assert.deepEqual(await readDatabase(currentId), sourceBefore, '同名导入不得改动原库');

                await selectFiles('[aria-label="批量数据库导入文件"]', [join(downloadDirectory, batch.name)]);
                assert.equal(await evaluate(`document.querySelectorAll('[aria-label^="选择导入数据库 "]').length`), 2);
                await evaluate(`document.querySelector('[aria-label="全选导入数据库"]').click()`);
                assert.equal(await evaluate(`document.querySelector('[aria-label="确认导入数据库"]').disabled`), true);
                await evaluate(`document.querySelector('[aria-label="全选导入数据库"]').click()`);
                const beforeBatch = await databaseNames();
                await clickVisibleButton('[aria-label="确认导入数据库"]');
                await waitFor(`!document.querySelector('[aria-label="确认导入数据库"]') && document.body.innerText.includes('已导入 2 个数据库，失败 0 项')`);
                assert.equal((await databaseNames()).length, beforeBatch.length + 2);

                const invalidPath = join(downloadDirectory, `invalid-${run}.json`);
                writeFileSync(invalidPath, '{invalid JSON', 'utf8');
                await selectFiles('[aria-label="批量数据库导入文件"]', [singlePath, invalidPath]);
                assert.ok(await evaluate(`document.body.innerText.includes('校验失败 1 项')`));
                await clickVisibleButton('[aria-label="确认导入数据库"]');
                await waitFor(`!document.querySelector('[aria-label="确认导入数据库"]') && document.body.innerText.includes('已导入 1 个数据库，失败 1 项')`);
                assert.ok(await evaluate(`document.body.innerText.includes('invalid-${run}.json')`));
                assert.deepEqual(await readDatabase(currentId), sourceBefore);
                assert.deepEqual(await evaluate('window.__errors'), [], '导入导出操作不得产生未处理异常');
            }
            if (scenario.sync) {
                await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '数据管理')`);
                await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '数据管理').click()`);
                await waitFor(`!!document.getElementById('engram-sync-interval')`);
                assert.equal(await evaluate(`document.getElementById('engram-sync-interval').value`), '60', '旧配置默认 1 分钟');
                // 启用自动同步后可选择间隔；测试中随后关闭，避免后台定时器干扰。
                await evaluate(`(() => {
                    const heading = Array.from(document.querySelectorAll('span')).find(element => element.textContent === '自动同步');
                    heading.parentElement.parentElement.querySelector('button[role="switch"]').click();
                })()`);
                await waitFor(`!document.getElementById('engram-sync-interval').disabled`);
                await evaluate(`(() => {
                    const select = document.getElementById('engram-sync-interval');
                    select.value = '300'; select.dispatchEvent(new Event('change', { bubbles: true }));
                    select.scrollIntoView({ block: 'center' });
                })()`);
                await waitFor(`window.SillyTavern.getContext().extensionSettings.engram.syncConfig.uploadInterval === 300`);
                assert.ok(await evaluate(`(() => {
                    const rect = document.getElementById('engram-sync-interval').getBoundingClientRect();
                    return rect.width > 0 && rect.left >= -1 && rect.right <= innerWidth + 1;
                })()`), '上传间隔应在可视区域');
                await evaluate(`(() => {
                    const heading = Array.from(document.querySelectorAll('span')).find(element => element.textContent === '自动同步');
                    heading.parentElement.parentElement.querySelector('button[role="switch"]').click();
                })()`);
                await waitFor(`window.SillyTavern.getContext().extensionSettings.engram.syncConfig.autoSync === false`);
                const updateMemory = async (summary, revision) => evaluate(`new Promise((resolve, reject) => {
                    const request = indexedDB.open('Engram_' + window.SillyTavern.getContext().chatId);
                    request.onerror = () => reject(request.error);
                    request.onsuccess = () => {
                        const db = request.result;
                        const tx = db.transaction(['events', 'meta'], 'readwrite');
                        tx.objectStore('events').put({
                            id: 'sync-event', summary: ${JSON.stringify(summary)}, timestamp: 1, level: 0,
                            is_archived: false, is_embedded: false, significance_score: 0.5,
                            source_range: { start_index: 1, end_index: 10 },
                            structured_kv: { event: '测试', time_anchor: '', role: [], location: [], logic: [], causality: '' },
                        });
                        tx.objectStore('meta').put({ key: 'lastModified', value: Date.now() });
                        tx.objectStore('meta').put({ key: 'syncRevision', value: ${JSON.stringify(revision)} });
                        tx.oncomplete = () => { db.close(); resolve(true); };
                        tx.onerror = () => { db.close(); reject(tx.error); };
                    };
                })`);
                await updateMemory('浏览器同步初始内容', 'browser-first');
                await waitFor(`document.querySelector('[aria-label="当前聊天同步状态"]').textContent.includes('待同步')`);
                const clickSync = () => evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '立即同步').click()`);
                await clickSync();
                await waitFor(`window.__syncUploads === 1 && document.body.innerText.includes('已上传至服务端')`);
                await waitFor(`document.querySelector('[aria-label="当前聊天同步状态"]').textContent.includes('当前修改已同步')`);
                await clickSync();
                await waitFor(`document.body.innerText.includes('无需同步')`);
                assert.equal(await evaluate('window.__syncUploads'), 1, '重复点击不能重传');
                await updateMemory('失败后保留并重试的内容', 'browser-second');
                await evaluate('window.__syncReject = true');
                await clickSync();
                await waitFor(`document.body.innerText.includes('同步失败')`);
                assert.equal(await evaluate('window.__syncUploads'), 4, '失败最多重试三次');
                await waitFor(`document.querySelector('[aria-label="当前聊天同步状态"]').textContent.includes('上传未完成')`);
                await evaluate('window.__syncReject = false');
                await clickSync();
                await waitFor(`window.__syncUploads === 5 && document.body.innerText.includes('已上传至服务端')`);
                assert.equal(await evaluate(`JSON.parse(Object.values(window.__syncFiles)[0]).events[0].summary`), '失败后保留并重试的内容');
                assert.deepEqual(await evaluate('window.__errors'), [], '同步操作不得产生未处理异常');
            }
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
