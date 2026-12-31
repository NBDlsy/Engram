import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
        const recall = url.searchParams.has('recall');
        const settingsSync = url.searchParams.has('settings-sync');
        const secondarySettings = url.searchParams.has('settings-secondary');
        const benchmark = url.searchParams.has('benchmark');
        const logHistory = url.searchParams.has('log-history');
        const featureGuide = url.searchParams.has('guide');
        const decisionDisplay = url.searchParams.has('decision-display');
        const keywordReceipt = url.searchParams.has('keyword-receipt');
        const keywordEvidence = url.searchParams.has('keyword-evidence');
        const decisionNative = url.searchParams.has('decision-native');
        const decisionRegexOnly = url.searchParams.has('decision-regex-only');
        const receiptHistory = url.searchParams.has('receipt-history');
        const brainState = url.searchParams.has('brain-state');
        const freshBuiltin = url.searchParams.has('fresh-builtin');
        const hostDocStyles = featureGuide && url.searchParams.has('host-doc-styles');
        const base = url.searchParams.has('cached') ? cachedAssetBase : assetBase;
        const scriptFile = url.searchParams.has('legacy') ? 'dist/index.js' : manifest.js;
        const styleFile = url.searchParams.has('legacy') ? 'dist/style.css' : manifest.css;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${base + styleFile}">
            ${hostDocStyles ? `<style>
                p, li, strong, span { white-space: pre !important; }
                ul, ol { display: flex !important; flex-wrap: nowrap; }
                li { line-height: 1 !important; }
            </style>` : ''}</head><body>
            <div id="host-ui">${delayed ? '' : hostMarkup(nested)}</div>
            ${decisionDisplay ? `<div id="chat" style="width:calc(100% - 32px);max-width:720px;margin:24px auto">
                <div class="mes" mesid="0"><div class="mes_block"><div class="mes_text">本轮用户问题</div></div></div>
            </div>` : ''}
            <script>
            window.__errors = [];
            window.__browserRun = ${JSON.stringify(url.searchParams.get('run'))};
            addEventListener('error', event => window.__errors.push(event.error?.stack || event.message));
            addEventListener('unhandledrejection', event => window.__errors.push(event.reason?.stack || String(event.reason)));
            window.__hostHandlers = new Map();
            const eventSource = { on(name, callback) {
                if (!window.__hostHandlers.has(name)) {window.__hostHandlers.set(name, []);}
                window.__hostHandlers.get(name).push(callback);
            }, once(){}, off(){}, removeListener(){}, emit(){}, makeLast(){}, makeFirst(){} };
            const context = {
                chat: ${decisionDisplay ? "[{ name: 'User', is_user: true, mes: '本轮用户问题' }]" : '[]'}, characters: [], characterId: null, chatId: ${decisionDisplay ? JSON.stringify('browser-decision-' + url.searchParams.get('run')) : sync ? JSON.stringify('browser-sync-' + url.searchParams.get('run')) : databaseExport ? JSON.stringify('browser-export-' + url.searchParams.get('run')) : recall ? JSON.stringify('browser-recall-' + url.searchParams.get('run')) : memory ? "'browser-dedup'" : 'null'}, name1: 'User', name2: 'Character',
                extensionSettings: ${logHistory ? JSON.stringify({ engram: { hasSeenWelcome: true, lastReadVersion: manifest.version, lastOpenedTab: 'devlog:model', apiSettings: { enableAnimations: false }, syncConfig: { enabled: false } } }) : decisionDisplay ? JSON.stringify({ engram: { hasSeenWelcome: true, lastReadVersion: manifest.version, lastOpenedTab: 'memory', globalPreviewEnabled: false, preprocessingConfig: { enabled: true, autoTrigger: true, preview: false, templateId: freshBuiltin ? 'builtin_agentic_recall' : 'browser-decision-template' }, apiSettings: { enableAnimations: false, recallConfig: { enabled: true, useEmbedding: false, useRerank: false, useKeywordRecall: true, useAgenticRAG: true, usePreprocessing: true, storyContext: { enabled: false }, ...(brainState ? { brainRecall: { enabled: true, workingLimit: 10, shortTermLimit: 35, eventWorkingLimit: 8, entityWorkingLimit: 2, reinforceFactor: 0.2, decayRate: 0.08, evictionThreshold: 0.25, contextSwitchThreshold: 0.4, gateThreshold: 0.6, maxDamping: 0.1, sigmoidTemperature: 0.15, boredomThreshold: 5, boredomPenalty: 0.1, mmrThreshold: 0.85, newcomerBoost: 0.2 } } : {}), ...(freshBuiltin ? { agenticIndex: { mode: 'adaptive', maxRecords: 3, maxTokens: 6000, allowLookup: true } } : {}) }, promptTemplates: freshBuiltin ? [] : [{ id: 'browser-decision-template', name: 'Browser decision', category: 'preprocessing', enabled: true, systemPrompt: 'Choose relevant event IDs.', userPromptTemplate: '{{userInput}}', injectionMode: 'append' }] }, syncConfig: { enabled: false } } }) : featureGuide ? JSON.stringify({ engram: { hasSeenWelcome: true, lastReadVersion: manifest.version, lastOpenedTab: 'docs:features', apiSettings: { enableAnimations: false }, syncConfig: { enabled: false } } }) : benchmark ? JSON.stringify({ engram: { hasSeenWelcome: true, lastReadVersion: manifest.version, lastOpenedTab: 'devlog:benchmark', apiSettings: { enableAnimations: false }, syncConfig: { enabled: false } } }) : recall ? JSON.stringify({ engram: { hasSeenWelcome: true, lastReadVersion: manifest.version, lastOpenedTab: 'processing', apiSettings: { enableAnimations: false, recallConfig: { enabled: true, useEmbedding: false, useRerank: false, useKeywordRecall: true, useAgenticRAG: false, usePreprocessing: false } } } }) : sync || databaseExport ? JSON.stringify({ engram: { hasSeenWelcome: true, lastReadVersion: manifest.version, lastOpenedTab: 'settings', apiSettings: { enableAnimations: false }, syncConfig: { enabled: sync, autoSync: false } } }) : memory ? "{ engram: { hasSeenWelcome: true, lastOpenedTab: 'memory' } }" : '{}'}, eventSource, event_types: {}, saveSettingsDebounced(){},
                getRequestHeaders(){return {'Content-Type': 'application/json'};},
                async saveChatConditional(){
                    window.__savedReceiptChat = JSON.parse(JSON.stringify(this.chat));
                    window.__chatSaveCalls = (window.__chatSaveCalls || 0) + 1;
                }
            };
            ${keywordReceipt ? `
                const settings = context.extensionSettings.engram;
                settings.preprocessingConfig.enabled = false;
                Object.assign(settings.apiSettings.recallConfig, { enabled: false, usePreprocessing: false,
                    useAgenticRAG: false, brainRecall: { enabled: false } });
                window.__registeredMacros = new Map();
                context.registerMacro = (name, handler) => window.__registeredMacros.set(name, handler);
            ` : ''}
            ${keywordEvidence ? `
                window.__registeredMacros = new Map();
                context.registerMacro = (name, handler) => window.__registeredMacros.set(name, handler);
            ` : ''}
            ${receiptHistory || brainState ? `
                // 模拟酒馆重新加载服务器消息，回执可直接从消息附加数据恢复。
                const snapshot = JSON.parse(sessionStorage.getItem('engram-receipt-fixture-' + window.__browserRun) || 'null');
                if (snapshot) {
                    context.chatId = snapshot.chatId;
                    context.chat = snapshot.chat;
                    window.__savedReceiptChat = JSON.parse(JSON.stringify(snapshot.chat));
                    context.extensionSettings.engram.apiSettings.recallConfig.showRecallReceipt = snapshot.enabled;
                    context.extensionSettings.engram.apiSettings.recallConfig.recallReceiptWidth = snapshot.width;
                    document.getElementById('chat').replaceChildren();
                    context.chat.forEach((message, index) => {
                        const root = document.createElement('div'); root.className = 'mes'; root.setAttribute('mesid', index);
                        const block = document.createElement('div'); block.className = 'mes_block';
                        const content = document.createElement('div'); content.className = 'mes_text'; content.textContent = message.mes;
                        block.append(content); root.append(block); document.getElementById('chat').append(root);
                    });
                }
            ` : ''}
            window.SillyTavern = { getContext: () => context };
            ${settingsSync ? `
                const settingsKey = 'engram-settings-fixture-' + window.__browserRun;
                const savedSettings = JSON.parse(sessionStorage.getItem(settingsKey) || 'null');
                if (savedSettings) {context.extensionSettings = savedSettings;}
                else {
                    context.extensionSettings.engram.apiSettings.recallConfig.useEmbedding = true;
                    context.extensionSettings.engram.apiSettings.embeddingConfig = { enabled: true,
                        concurrency: 5, trigger: 'with_trim', keepRecentCount: 3 };
                    ${secondarySettings ? `
                        const settings = context.extensionSettings.engram;
                        settings.apiSettings.llmPresets = [{ id: 'config-model', name: '初始模型', source: 'tavern',
                            parameters: { temperature: 1, topP: 1, maxTokens: 2000, frequencyPenalty: 0, presencePenalty: 0 },
                            context: { maxChatHistory: -1 }, createdAt: 1, updatedAt: 1 }];
                        settings.apiSettings.selectedPresetId = 'config-model';
                        settings.apiSettings.promptTemplates = ['summary', 'preprocessing'].map((category, index) => ({
                            id: 'config-template-' + index, name: index ? '初始快捷模板' : '初始模板', category,
                            enabled: true, isBuiltIn: false, boundPresetId: null, systemPrompt: '初始系统',
                            userPromptTemplate: '{{userInput}}', injectionMode: 'append', createdAt: 1, updatedAt: 1 }));
                        settings.apiSettings.worldbookConfig = { enabled: true, includeGlobal: true,
                            enableEJS: true, disabledWorldbooks: [], disabledEntries: {} };
                        settings.summarizerConfig = { enabled: true, autoHide: false, floorInterval: 10, bufferSize: 3,
                            trimConfig: { enabled: true, trigger: 'count', countLimit: 5, tokenLimit: 1000 } };
                        settings.regexRules = [{ id: 'config-rule', name: '初始规则', enabled: true, pattern: '旧',
                            replacement: '新', flags: 'g', scope: 'both' }];
                        settings.preprocessingConfig = { enabled: true, autoTrigger: false, preview: false,
                            templateId: 'config-template-1', keepOriginal: true };
                        settings.apiSettings.recallConfig.usePreprocessing = true;
                    ` : ''}
                }
                context.saveSettingsDebounced = () => {
                    sessionStorage.setItem(settingsKey, JSON.stringify(context.extensionSettings));
                    window.__settingsSaveCalls = (window.__settingsSaveCalls || 0) + 1;
                };
            ` : ''}
            window.toastr = { info(){}, error(){}, warning(){}, success(){} };
            window.$ = window.jQuery = () => ({ on(){}, off(){}, trigger(){} });
            ${decisionDisplay ? `
                window.__decisionCalls = 0;
                window.__decisionRequests = [];
                window.__decisionOutput = '<recall_decision>{"recalls":[]}</recall_decision>';
                window.TavernHelper = { generateRaw: async options => {
                    window.__decisionCalls++;
                    window.__decisionRequests.push(options.ordered_prompts || []);
                    if (window.__holdDecision) {return new Promise(resolve => {window.__releaseDecision = resolve;});}
                    return window.__decisionOutputs?.length ? window.__decisionOutputs.shift() : window.__decisionOutput;
                } };
                ${decisionNative || decisionRegexOnly ? `
                    window.__decisionDisplayCalls = [];
                    window.__decisionReplacement = '<details><summary>回忆录</summary><pre>$1</pre></details>';
                    window.__decisionRegex = new RegExp('(<recall_decision>.*?</recall_decision>)', 's');
                    ${decisionRegexOnly ? `window.TavernHelper.formatAsTavernRegexedString = (text, source, destination, option) => {
                        if (destination !== 'display') {return text;}
                        window.__decisionDisplayCalls.push({ text, source, destination, option });
                        return text.replace(window.__decisionRegex, window.__decisionReplacement);
                    };` : `window.TavernHelper.formatAsDisplayedMessage = (text, option) => {
                        window.__decisionDisplayCalls.push({ text, option, isUser: context.chat[option.message_id]?.is_user });
                        if (window.__decisionFormatterThrows) {throw new Error('显示正则测试异常');}
                        return text.replace(window.__decisionRegex, window.__decisionReplacement);
                    };`}
                ` : ''}
            ` : ''}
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
    let debugPort;
    for (let i = 0; i < 100 && !debugPort && !launchError; i++) {
        try {
            if (existsSync(portFile)) {
                const port = readFileSync(portFile, 'utf8').split('\n')[0].trim();
                if (/^\d+$/.test(port)) {debugPort = port;}
            }
        } catch (error) {
            if (!['EBUSY', 'EACCES', 'ENOENT'].includes(error.code)) {throw error;}
        }
        if (!debugPort) {await pause(100);}
    }
    if (launchError) {throw launchError;}
    assert.ok(debugPort, '浏览器未在 10 秒内提供可读取的调试端口');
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
    const waitFor = async (expression, attempts = 50) => {
        for (let i = 0; i < attempts; i++) {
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
        { name: '归档实体筛选、单条及批量删除', query: '?memory=1', entityDeletion: true },
        { name: '窄屏归档实体筛选、单条及批量删除', query: '?memory=1', entityDeletion: true, mobile: true },
        { name: '同步设置、立即同步去重与失败恢复', query: '?sync=1', sync: true },
        { name: '窄屏同步设置与手动上传', query: '?sync=1', sync: true, mobile: true },
        { name: '数据库单库、批量文件导入导出与错误预览', query: '?export=1', databaseExport: true },
        { name: '窄屏数据库勾选、全选与文件导入导出', query: '?export=1', databaseExport: true, mobile: true },
        { name: '账号设置重新加载、关闭向量与无关修改保存', query: '?recall=1&settings-sync=1', settingsSync: true },
        { name: '窄屏账号设置重新加载、关闭向量与无关修改保存', query: '?recall=1&settings-sync=1', settingsSync: true, mobile: true },
        { name: '其他配置页面与运行态同步、编辑保留及刷新', query: '?recall=1&settings-sync=1&settings-secondary=1', secondarySettings: true },
        { name: '窄屏其他配置页面与运行态同步、编辑保留及刷新', query: '?recall=1&settings-sync=1&settings-secondary=1', secondarySettings: true, mobile: true },
        { name: '召回第二阶段配置与纯关键词关联预览', query: '?recall=1', recall: true },
        { name: '窄屏召回预算配置与关联预览', query: '?recall=1', recall: true, mobile: true },
        { name: '类脑默认参数恢复与最终预算开关', query: '?recall=1', recallControls: true },
        { name: '窄屏类脑默认参数恢复与最终预算开关', query: '?recall=1', recallControls: true, mobile: true },
        { name: '功能指南参数解释与共存推荐', query: '?guide=1', featureGuide: true },
        { name: '窄屏功能指南参数解释与共存推荐', query: '?guide=1', featureGuide: true, mobile: true },
        { name: '宿主样式下功能指南正文与列表换行', query: '?guide=1&host-doc-styles=1', featureGuide: true, width: 1600 },
        { name: '中等窗口宿主样式下功能指南换行', query: '?guide=1&host-doc-styles=1', featureGuide: true, width: 1024 },
        { name: '窄屏宿主样式下功能指南正文与列表换行', query: '?guide=1&host-doc-styles=1', featureGuide: true, mobile: true },
        { name: '聊天召回决策展示、空决策及旧请求隔离', query: '?decision-display=1', decisionDisplay: true },
        { name: '纯关键词回执命中、零命中及刷新恢复', query: '?decision-display=1&decision-native=1&receipt-history=1&keyword-receipt=1', decisionDisplay: true, keywordReceipt: true },
        { name: '窄屏纯关键词回执命中、零命中及刷新恢复', query: '?decision-display=1&decision-native=1&receipt-history=1&keyword-receipt=1', decisionDisplay: true, keywordReceipt: true, mobile: true },
        { name: '纯关键词同人物事件展示不同正文及旧回执恢复', query: '?decision-display=1&decision-native=1&receipt-history=1&keyword-receipt=1', decisionDisplay: true, keywordReceipt: true, keywordContent: true },
        { name: '窄屏纯关键词同人物事件展示不同正文及旧回执恢复', query: '?decision-display=1&decision-native=1&receipt-history=1&keyword-receipt=1', decisionDisplay: true, keywordReceipt: true, keywordContent: true, mobile: true },
        { name: '关键词总结后自动隐藏、面板重绘与服务器恢复', query: '?decision-display=1&decision-native=1&receipt-history=1&keyword-receipt=1', decisionDisplay: true, keywordReceipt: true, summaryHide: true },
        { name: '窄屏关键词总结后自动隐藏、面板重绘与服务器恢复', query: '?decision-display=1&decision-native=1&receipt-history=1&keyword-receipt=1', decisionDisplay: true, keywordReceipt: true, summaryHide: true, mobile: true },
        { name: 'Agentic总结后自动隐藏、面板重绘与服务器恢复', query: '?decision-display=1&decision-native=1&receipt-history=1', decisionDisplay: true, summaryHide: true },
        { name: '窄屏Agentic总结后自动隐藏、面板重绘与服务器恢复', query: '?decision-display=1&decision-native=1&receipt-history=1', decisionDisplay: true, summaryHide: true, mobile: true },
        { name: '关键词零命中复查Agentic及有界结束', query: '?decision-display=1&receipt-history=1', decisionDisplay: true, keywordRetry: true },
        { name: '窄屏关键词零命中复查Agentic及有界结束', query: '?decision-display=1&receipt-history=1', decisionDisplay: true, keywordRetry: true, mobile: true },
        { name: '具体增强摘要关键词兜底与实际注入恢复', query: '?decision-display=1&receipt-history=1&keyword-evidence=1', decisionDisplay: true, keywordEvidence: true },
        { name: '窄屏具体增强摘要关键词兜底与实际注入恢复', query: '?decision-display=1&receipt-history=1&keyword-evidence=1', decisionDisplay: true, keywordEvidence: true, mobile: true },
        { name: '回执实际列表与标题一致及刷新恢复', query: '?decision-display=1&receipt-history=1', decisionDisplay: true, receiptCounts: true },
        { name: '窄屏回执实际列表与标题一致及刷新恢复', query: '?decision-display=1&receipt-history=1', decisionDisplay: true, receiptCounts: true, mobile: true },
        { name: '酒馆正则仅展示最终列表及紧凑排版', query: '?decision-display=1&decision-native=1&receipt-history=1', decisionDisplay: true, receiptCounts: true, decisionNative: true, mobile: true },
        { name: '八条长摘要回执自动换行与旧快照恢复', query: '?decision-display=1&decision-native=1&receipt-history=1', decisionDisplay: true, compactReceipt: true },
        { name: '窄屏八条长摘要回执自动换行与旧快照恢复', query: '?decision-display=1&decision-native=1&receipt-history=1', decisionDisplay: true, compactReceipt: true, mobile: true },
        { name: 'Agentic 最终事件上限20与超限过滤', query: '?decision-display=1', decisionDisplay: true, agenticLimit: true },
        { name: '窄屏 Agentic 最终事件上限20与超限过滤', query: '?decision-display=1', decisionDisplay: true, agenticLimit: true, mobile: true },
        { name: 'Agentic 首次空决策复查与删除立即重发', query: '?decision-display=1', decisionDisplay: true, firstSend: true },
        { name: '窄屏 Agentic 首次空决策复查与删除立即重发', query: '?decision-display=1', decisionDisplay: true, firstSend: true, mobile: true },
        { name: '窄屏聊天召回决策展示与消息重绘', query: '?decision-display=1', decisionDisplay: true, mobile: true },
        { name: '酒馆正则聊天召回决策展示与回忆录折叠', query: '?decision-display=1&decision-native=1', decisionDisplay: true, decisionNative: true },
        { name: '窄屏酒馆正则聊天召回决策展示与回忆录折叠', query: '?decision-display=1&decision-native=1', decisionDisplay: true, decisionNative: true, mobile: true },
        { name: '旧显示接口酒馆正则聊天召回决策展示', query: '?decision-display=1&decision-regex-only=1', decisionDisplay: true, decisionRegexOnly: true },
        { name: '新安装Agentic目录预算与手动完整模式', query: '?decision-display=1&fresh-builtin=1', decisionDisplay: true, freshBuiltin: true },
        { name: '召回回执独立开关与召回执行分离', query: '?decision-display=1&decision-native=1', decisionDisplay: true, decisionNative: true, receiptControls: true },
        { name: '窄屏召回回执独立开关与有效记录恢复', query: '?decision-display=1&decision-native=1', decisionDisplay: true, decisionNative: true, receiptControls: true, mobile: true },
        { name: '聊天回执刷新恢复、聊天隔离及编辑失效', query: '?decision-display=1&decision-native=1&receipt-history=1', decisionDisplay: true, decisionNative: true, receiptHistory: true },
        { name: '窄屏聊天回执刷新恢复、开关与消息绑定', query: '?decision-display=1&decision-native=1&receipt-history=1', decisionDisplay: true, decisionNative: true, receiptHistory: true, mobile: true },
        { name: '切换对话后重新召回、输入改写与本轮消息绑定', query: '?decision-display=1&decision-native=1', decisionDisplay: true, receiptChatSwitch: true },
        { name: '窄屏切换对话后重新召回、输入改写与本轮消息绑定', query: '?decision-display=1&decision-native=1', decisionDisplay: true, receiptChatSwitch: true, mobile: true },
        { name: '召回面板宽度拖动、数值设置与刷新记忆', query: '?decision-display=1&decision-native=1&receipt-history=1', decisionDisplay: true, decisionNative: true, receiptHistory: true, receiptWidth: true },
        { name: '窄屏召回面板宽度触摸、数值设置与刷新记忆', query: '?decision-display=1&decision-native=1&receipt-history=1', decisionDisplay: true, decisionNative: true, receiptHistory: true, receiptWidth: true, mobile: true },
        { name: '日志各保留30条、刷新恢复与独立清空', query: '?log-history=1', logHistory: true },
        { name: '窄屏日志各保留30条、刷新恢复与独立清空', query: '?log-history=1', logHistory: true, mobile: true },
        { name: '第三阶段跨日、兑现及编辑回放', query: '?recall=1&story=1', recall: true, story: true },
        { name: '窄屏第三阶段状态设置与换回复回放', query: '?recall=1&story=1', recall: true, story: true, mobile: true },
        { name: '独立基准测试开关、实测、导出及停止', query: '?benchmark=1', benchmark: true },
        { name: '窄屏基准测试与离页停止', query: '?benchmark=1', benchmark: true, mobile: true },
        { name: '基准最近报告与参数刷新恢复', query: '?benchmark=1', benchmark: true, benchmarkHistory: true },
        { name: '窄屏基准最近报告与参数刷新恢复', query: '?benchmark=1', benchmark: true, benchmarkHistory: true, mobile: true },
        { name: '类脑聊天隔离、刷新恢复及编辑失效', query: '?decision-display=1&brain-state=1', decisionDisplay: true, brainState: true },
        { name: '窄屏类脑聊天隔离、刷新恢复及编辑失效', query: '?decision-display=1&brain-state=1', decisionDisplay: true, brainState: true, mobile: true },
    ].filter(scenario => !process.env.ENGRAM_BROWSER_SCENARIO || scenario.name.includes(process.env.ENGRAM_BROWSER_SCENARIO));
    let failures = 0;
    for (const [index, scenario] of scenarios.entries()) {
        try {
            await call('Emulation.setDeviceMetricsOverride', {
                width: scenario.width || (scenario.mobile ? 390 : 1280), height: scenario.mobile ? 844 : 900,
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
            if (scenario.benchmark) {
                await evaluate(`localStorage.removeItem('engram-recall-benchmark-enabled'); localStorage.removeItem('engram-recall-benchmark-baseline')`);
                await evaluate(`localStorage.removeItem('engram-recall-benchmark-options'); localStorage.removeItem('engram-recall-benchmark-last-report')`);
            }
            await evaluate("document.getElementById('engram-drawer-icon').click()");
            await waitFor("!!document.getElementById('engram-panel-root')");
            if (scenario.secondarySettings) {
                const clickButton = async text => {
                    await waitFor(`Array.from(document.querySelectorAll('#engram-panel-root button')).some(button => button.textContent.trim() === ${JSON.stringify(text)})`);
                    await evaluate(`Array.from(document.querySelectorAll('#engram-panel-root button')).find(button => button.textContent.trim() === ${JSON.stringify(text)}).click()`);
                };
                const changeSettings = async source => {
                    await evaluate(`(async () => {
                        const context = window.SillyTavern.getContext();
                        const data = JSON.parse(JSON.stringify(context.extensionSettings.engram));
                        ${source}
                        context.extensionSettings.engram = data;
                        context.saveSettingsDebounced();
                        for (const callback of window.__hostHandlers.get('extension_settings_loaded') || []) {await callback();}
                    })()`);
                };
                const readSaved = () => evaluate(`JSON.parse(sessionStorage.getItem('engram-settings-fixture-' + window.__browserRun)).engram`);
                await evaluate(`window.__findSettingsSwitch = text => {
                    let element = Array.from(document.querySelectorAll('#engram-panel-root span, #engram-panel-root label, #engram-panel-root h2'))
                        .find(item => item.textContent.trim() === text);
                    while (element && !element.querySelector('[role="switch"]')) {element = element.parentElement;}
                    return element?.querySelector('[role="switch"]');
                }`);
                await clickButton('数据处理');
                await waitFor(`!!window.__findSettingsSwitch('自动总结')`);
                await evaluate(`window.__findSettingsSwitch('自动隐藏').click()`);
                await waitFor(`window.SillyTavern.getContext().extensionSettings.engram.summarizerConfig.autoHide === true`);
                await changeSettings(`data.summarizerConfig.enabled = false; data.summarizerConfig.trimConfig.enabled = false;`);
                await waitFor(`window.__findSettingsSwitch('自动总结').getAttribute('aria-checked') === 'false'`);
                assert.equal(await evaluate(`window.__findSettingsSwitch('精简配置').getAttribute('aria-checked')`), 'false');
                assert.equal(await evaluate(`window.__findSettingsSwitch('自动隐藏').getAttribute('aria-checked')`), 'true');

                await clickButton('API 预设');
                await waitFor(`document.getElementById('engram-panel-root').textContent.includes('初始模型')`);
                await changeSettings(`data.apiSettings.llmPresets[0].name = '远端模型';`);
                await waitFor(`document.getElementById('engram-panel-root').textContent.includes('远端模型')`);
                await clickButton('提示词模板');
                await waitFor(`Array.from(document.querySelectorAll('#engram-panel-root h3, #engram-panel-root h4')).some(element => element.textContent.trim() === '初始模板')`);
                await evaluate(`Array.from(document.querySelectorAll('#engram-panel-root h3, #engram-panel-root h4'))
                    .find(element => element.textContent.trim() === '初始模板').closest('.group').querySelector('button[title="点击禁用"]').click()`);
                await changeSettings(`const item = data.apiSettings.promptTemplates.find(item => item.id === 'config-template-0');
                    item.name = '远端模板'; item.systemPrompt = '远端系统';
                    data.apiSettings.promptTemplates.push({ ...item, id: 'remote-new', name: '远端新增', enabled: false });`);
                await waitFor(`document.getElementById('engram-panel-root').textContent.includes('远端模板') && document.getElementById('engram-panel-root').textContent.includes('远端新增')`);
                await clickButton('保存');
                let saved = await readSaved();
                const edited = saved.apiSettings.promptTemplates.find(item => item.id === 'config-template-0');
                assert.equal(edited.enabled, false, '模板未保存的关闭状态应保留');
                assert.equal(edited.systemPrompt, '远端系统', '同一模板的其他远端修改应保留');
                assert.equal(saved.apiSettings.llmPresets[0].name, '远端模型', '保存模板不能覆盖预设新版本');
                assert.ok(saved.apiSettings.promptTemplates.some(item => item.id === 'remote-new'));

                await clickButton('正则规则');
                await waitFor(`document.getElementById('engram-panel-root').textContent.includes('初始规则')`);
                await changeSettings(`data.regexRules = []; data.regexRulesConfigured = true;`);
                await waitFor(`document.getElementById('engram-panel-root').textContent.includes('无规则')`);
                assert.ok(!await evaluate(`document.getElementById('engram-panel-root').textContent.includes('移除思维链')`), '显式清空不能恢复默认规则');

                await clickButton('世界书');
                await waitFor(`!!window.__findSettingsSwitch('启用世界书增强')`);
                await evaluate(`window.__findSettingsSwitch('启用 EJS 模板 (ST-Prompt-Template)').click()`);
                await changeSettings(`data.apiSettings.worldbookConfig.enabled = false;
                    data.apiSettings.worldbookConfig.disabledEntries = { remote: [7] };
                    data.theme = 'tokyoLight'; data.glassSettings = { enabled: true, opacity: 0.8, blur: 2 };`);
                await waitFor(`window.__findSettingsSwitch('启用世界书增强').getAttribute('aria-checked') === 'false'`);
                assert.equal(await evaluate(`window.__findSettingsSwitch('启用 EJS 模板 (ST-Prompt-Template)').getAttribute('aria-checked')`), 'false');
                await clickButton('保存');
                saved = await readSaved();
                assert.equal(saved.apiSettings.worldbookConfig.enabled, false);
                assert.equal(saved.apiSettings.worldbookConfig.enableEJS, false);
                assert.deepEqual(saved.apiSettings.worldbookConfig.disabledEntries, { remote: [7] });
                assert.equal(await evaluate(`document.documentElement.classList.contains('dark')`), false, '主题实际样式随账号配置更新');
                assert.equal(await evaluate(`document.documentElement.style.getPropertyValue('--glass-blur')`), '2px');

                await evaluate(`document.getElementById('engram-quick-panel-trigger').click()`);
                await waitFor(`document.body.textContent.includes('初始快捷模板')`);
                await changeSettings(`data.apiSettings.promptTemplates.find(item => item.id === 'config-template-1').name = '快捷新模板';`);
                await waitFor(`document.body.textContent.includes('快捷新模板')`);
                await evaluate(`window.__beforeSecondaryReload = true`);
                await call('Page.reload', { ignoreCache: true });
                await waitFor(`document.readyState === 'complete' && window.__beforeSecondaryReload !== true && window.__browserRun === ${JSON.stringify(run)}`);
                await assertEntrances();
                await evaluate(`document.getElementById('engram-drawer-icon').click()`);
                await clickButton('API 预设');
                await clickButton('正则规则');
                await waitFor(`document.getElementById('engram-panel-root').textContent.includes('无规则')`);
                saved = await readSaved();
                assert.equal(saved.summarizerConfig.enabled, false);
                assert.equal(saved.summarizerConfig.trimConfig.enabled, false);
                assert.equal(saved.apiSettings.promptTemplates.find(item => item.id === 'config-template-0').enabled, false);
                assert.equal(saved.theme, 'tokyoLight');
            }
            if (scenario.settingsSync) {
                const openRecallSettings = async () => {
                    await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '数据处理')`);
                    await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '数据处理').click()`);
                    await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '召回配置')`);
                    await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '召回配置').click()`);
                    await waitFor(`!!document.getElementById('engram-vector-recall-toggle')`);
                };
                await openRecallSettings();
                assert.equal(await evaluate(`document.getElementById('engram-vector-recall-toggle').getAttribute('aria-checked')`), 'true');
                // 模拟酒馆在插件已加载后读入电脑端保存的账号配置。
                await evaluate(`(async () => {
                    const context = window.SillyTavern.getContext();
                    const settings = JSON.parse(JSON.stringify(context.extensionSettings.engram));
                    settings.apiSettings.recallConfig.useEmbedding = false;
                    settings.apiSettings.recallConfig.useAgenticRAG = true;
                    settings.apiSettings.embeddingConfig.enabled = false;
                    context.extensionSettings.engram = settings;
                    for (const callback of window.__hostHandlers.get('extension_settings_loaded') || []) {await callback();}
                })()`);
                await waitFor(`document.getElementById('engram-vector-recall-toggle').getAttribute('aria-checked') === 'false'`);
                assert.equal(await evaluate(`Array.from(document.querySelectorAll('div')).find(element =>
                    element.textContent.trim() === 'Agentic RAG').parentElement.querySelector('[role="switch"]').getAttribute('aria-checked')`), 'true');
                await evaluate(`document.getElementById('engram-recall-receipt-toggle').click()`);
                await waitFor(`JSON.parse(sessionStorage.getItem('engram-settings-fixture-' + window.__browserRun))?.engram?.apiSettings?.recallConfig?.showRecallReceipt === false`);
                const saved = await evaluate(`JSON.parse(sessionStorage.getItem('engram-settings-fixture-' + window.__browserRun))`);
                assert.equal(saved.engram.apiSettings.recallConfig.useEmbedding, false, '修改回执显示不能重新开启向量检索');
                assert.equal(saved.engram.apiSettings.embeddingConfig.enabled, false, '不能重新开启自动嵌入');
                await evaluate(`window.__beforeSettingsReload = true`);
                await call('Page.reload', { ignoreCache: true });
                await waitFor(`document.readyState === 'complete' && window.__beforeSettingsReload !== true && window.__browserRun === ${JSON.stringify(run)}`);
                await assertEntrances();
                await evaluate("document.getElementById('engram-drawer-icon').click()");
                await waitFor("!!document.getElementById('engram-panel-root')");
                await openRecallSettings();
                assert.equal(await evaluate(`document.getElementById('engram-vector-recall-toggle').getAttribute('aria-checked')`), 'false', '刷新后继续关闭向量检索');
                assert.equal(await evaluate(`document.getElementById('engram-recall-receipt-toggle').getAttribute('aria-checked')`), 'false', '刷新后恢复其他修改');
                assert.equal(await evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.embeddingConfig.enabled`), false);
            }
            if (scenario.logHistory) {
                await waitFor(`indexedDB.databases().then(items => items.some(item => item.name === 'EngramLogs'))`);
                // 写入与生产存储相同的完整记录，再通过真实页面刷新和按钮验证恢复。
                await evaluate(`new Promise((resolve, reject) => {
                    const request = indexedDB.open('EngramLogs');
                    request.onerror = () => reject(request.error);
                    request.onsuccess = () => {
                        const db = request.result;
                        const tx = db.transaction(['recall', 'model'], 'readwrite');
                        for (const name of ['recall', 'model']) {tx.objectStore(name).clear();}
                        for (let index = 0; index < 30; index++) {
                            const recallId = 'history-recall-' + index;
                            tx.objectStore('recall').put({ id: recallId, value: {
                                id: recallId, timestamp: index + 1, query: recallId, mode: 'keyword',
                                results: [{ eventId: 'event-' + index, summary: 'history-detail-' + index,
                                    category: '约定', embeddingScore: 0, keywordScore: 0.8, isTopK: true, isReranked: false }],
                                stats: { totalCandidates: 1, topKCount: 1, rerankCount: 0, latencyMs: index },
                            } });
                            const modelId = 'history-model-' + index;
                            const sent = { id: modelId, timestamp: index + 1, type: 'query', direction: 'sent',
                                status: index === 29 ? 'pending' : 'success', systemPrompt: 'history-system-' + index,
                                userPrompt: 'history-user-' + index, duration: index };
                            const received = index === 29 ? undefined : {
                                id: modelId + '_recv', timestamp: index + 2, type: 'query', direction: 'received',
                                status: 'success', response: 'history-response-' + index, duration: index,
                            };
                            tx.objectStore('model').put({ id: modelId, value: { id: modelId, sent, received } });
                        }
                        tx.oncomplete = () => {db.close(); resolve(true);};
                        tx.onerror = () => {db.close(); reject(tx.error);};
                    };
                })`);
                const reloadLogs = async () => {
                    await evaluate('window.__beforeLogReload = true');
                    await call('Page.reload', { ignoreCache: true });
                    await waitFor(`document.readyState === 'complete' && window.__beforeLogReload !== true && window.__browserRun === ${JSON.stringify(run)}`);
                    await assertEntrances();
                    await evaluate("document.getElementById('engram-drawer-icon').click()");
                    await waitFor(`!!document.querySelector('[data-testid="model-log"]')`);
                };
                const openRecallLogs = async () => {
                    await evaluate(`Array.from(document.querySelectorAll('#engram-panel-root button')).find(button => button.textContent.trim() === '召回日志').click()`);
                    await waitFor(`!!document.querySelector('[data-testid="recall-log-title"]')`);
                };
                const readLogCounts = () => evaluate(`new Promise((resolve, reject) => {
                    const request = indexedDB.open('EngramLogs');
                    request.onerror = () => reject(request.error);
                    request.onsuccess = () => {
                        const db = request.result;
                        const tx = db.transaction(['recall', 'model']);
                        const recall = tx.objectStore('recall').count();
                        const model = tx.objectStore('model').count();
                        tx.oncomplete = () => {db.close(); resolve({ recall: recall.result, model: model.result });};
                        tx.onerror = () => {db.close(); reject(tx.error);};
                    };
                })`);
                await reloadLogs();
                await waitFor(`document.querySelectorAll('[data-testid="model-log-entry"]').length === 30`);
                const modelScrollPosition = () => evaluate(`(() => {
                    const view = document.querySelector('[data-testid="model-log"]');
                    const latest = view.querySelector('[data-testid="model-log-entry"]');
                    const positions = [];
                    let container = latest.parentElement;
                    let visible = true;
                    while (container?.closest('.engram-app-root')) {
                        if (['auto', 'scroll'].includes(getComputedStyle(container).overflowY)) {
                            const rect = container.getBoundingClientRect(), item = latest.getBoundingClientRect();
                            positions.push(container.scrollTop);
                            visible = visible && item.top >= rect.top - 1 && item.top < rect.bottom;
                        }
                        container = container.parentElement;
                    }
                    return { positions, visible, latest: latest.textContent };
                })()`);
                const assertLatestModelVisible = async message => {
                    await pause(500);
                    const position = await modelScrollPosition();
                    assert.ok(position.positions.every(top => top <= 1) && position.visible,
                        `${message}: ${JSON.stringify(position)}`);
                };
                await assertLatestModelVisible('刷新后默认显示顶部的最新模型日志');
                await evaluate(`(() => {
                    const latest = document.querySelector('[data-testid="model-log-entry"]');
                    let container = latest.parentElement;
                    while (container?.closest('.engram-app-root')) {
                        if (['auto', 'scroll'].includes(getComputedStyle(container).overflowY)) {
                            container.scrollTo({ top: container.scrollHeight, behavior: 'instant' });
                        }
                        container = container.parentElement;
                    }
                })()`);
                assert.ok((await modelScrollPosition()).positions.some(top => top > 0), '模拟向下阅读旧日志');
                await evaluate(`Array.from(document.querySelectorAll('#engram-panel-root button')).find(button => button.textContent.trim() === '运行日志').click()`);
                await waitFor(`!document.querySelector('[data-testid="model-log"]')`);
                await evaluate(`Array.from(document.querySelectorAll('#engram-panel-root button')).find(button => button.textContent.trim() === '模型日志').click()`);
                await waitFor(`document.querySelectorAll('[data-testid="model-log-entry"]').length === 30`);
                await assertLatestModelVisible('从运行日志切回模型日志时回到最新记录');
                await evaluate(`document.querySelector('#engram-layout-root main > div').scrollTo({ top: 600, behavior: 'instant' })`);
                await openRecallLogs();
                await evaluate(`Array.from(document.querySelectorAll('#engram-panel-root button')).find(button => button.textContent.trim() === '模型日志').click()`);
                await waitFor(`document.querySelectorAll('[data-testid="model-log-entry"]').length === 30`);
                await assertLatestModelVisible('再次打开模型日志时不保留旧滚动位置');
                await evaluate(`document.querySelector('#engram-layout-root main > div').scrollTo({ top: 600, behavior: 'instant' })`);
                await evaluate(`document.querySelector('button[title="关闭扩展"]').click()`);
                await waitFor(`!document.getElementById('engram-panel-root')`);
                await evaluate(`document.getElementById('engram-drawer-icon').click()`);
                await waitFor(`document.querySelectorAll('[data-testid="model-log-entry"]').length === 30`);
                await assertLatestModelVisible('关闭扩展后重开模型日志时显示最新记录');
                await evaluate(`document.querySelector('[data-testid="model-log-entry"]').firstElementChild.click()`);
                await waitFor(`document.querySelector('[data-testid="model-log"]').textContent.includes('页面已刷新，未保存调用结果')`);
                assert.ok(await evaluate(`document.querySelector('[data-testid="model-log-entry"]').textContent.includes('history-system-29')`));
                await evaluate(`document.querySelectorAll('[data-testid="model-log-entry"]')[1].firstElementChild.click()`);
                assert.ok(await evaluate(`document.querySelectorAll('[data-testid="model-log-entry"]')[1].textContent.includes('history-response-28')`));
                assert.equal(await evaluate(`document.querySelectorAll('[data-testid="model-log-entry"] .animate-spin').length`), 0);
                await openRecallLogs();
                await waitFor(`document.querySelectorAll('[data-testid="recall-log-entry"]').length === 30`);
                assert.ok(await evaluate(`document.querySelector('[data-testid="recall-log-entry"]').textContent.includes('history-recall-29')`));
                await evaluate(`document.querySelector('[data-testid="recall-log-entry"]').click()`);
                await waitFor(`document.getElementById('engram-panel-root').textContent.includes('history-detail-29')`);
                assert.ok(await evaluate(`document.getElementById('engram-panel-root').textContent.includes('本浏览器保留最新 30 条')`)
                    || scenario.mobile, '窄屏详情可返回列表查看保留说明');
                // 重新刷新回到模型页，真实点击清空按钮，召回页仍保留 30 条。
                await reloadLogs();
                await waitFor(`document.querySelectorAll('[data-testid="model-log-entry"]').length === 30`);
                await evaluate(`document.querySelector('[data-testid="model-log"] button[title="清除日志"]').click()`);
                await waitFor(`document.querySelectorAll('[data-testid="model-log-entry"]').length === 0`);
                await waitFor(`(async () => {
                    const request = indexedDB.open('EngramLogs');
                    return await new Promise(resolve => {request.onsuccess = () => {
                        const db = request.result; const read = db.transaction('model').objectStore('model').count();
                        read.onsuccess = () => {db.close(); resolve(read.result === 0);};
                    };});
                })()`);
                assert.deepEqual(await readLogCounts(), { recall: 30, model: 0 });
                await reloadLogs();
                await waitFor(`document.querySelector('[data-testid="model-log"]').textContent.includes('暂无模型调用记录')`);
                await openRecallLogs();
                await waitFor(`document.querySelectorAll('[data-testid="recall-log-entry"]').length === 30`);
                await evaluate(`document.querySelector('[data-testid="recall-log-title"]').parentElement.parentElement.querySelector('button[title="清除日志"]').click()`);
                await waitFor(`document.querySelectorAll('[data-testid="recall-log-entry"]').length === 0`);
                await reloadLogs();
                await openRecallLogs();
                await waitFor(`document.getElementById('engram-panel-root').textContent.includes('暂无召回记录')`);
                assert.deepEqual(await readLogCounts(), { recall: 0, model: 0 });
                assert.deepEqual(await evaluate('window.__errors'), []);
            }
            if (scenario.decisionDisplay) {
                const receiptSummary = scenario.keywordEvidence ? '旧友曾把怀表交给我，约好见面时归还。' : '钟楼里的旧约定 <img src=x onerror="window.__receiptSummaryExecuted=true">摘要正文';
                const compactEntries = Array.from({ length: 8 }, (_, index) => ({ id: 'compact-' + index,
                    summary: '旧版简述 ' + index + ' (Burnin 因果 | 逻辑):\n' + ('长正文哨兵 ' + index + ' ').repeat(240)
                        + '<img src=x onerror="window.__receiptSummaryExecuted=true">完整正文尾部 ' + index,
                    timestamp: 100 + index, level: 0, is_archived: true, is_embedded: false, significance_score: 0.5,
                    structured_kv: { event: index === 0 ? '完整事件标题 ' + '长标题内容'.repeat(20) + '标题尾部哨兵' : '精简事件标题 ' + index } }));
                await waitFor(`indexedDB.databases().then(items => items.some(item => item.name === 'Engram_' + window.SillyTavern.getContext().chatId))`);
                await evaluate(`new Promise((resolve, reject) => {
                    const request = indexedDB.open('Engram_' + window.SillyTavern.getContext().chatId);
                    request.onerror = () => reject(request.error);
                    request.onsuccess = () => {
                        const db = request.result;
                        const tx = db.transaction(${scenario.brainState ? "['events', 'entities']" : "'events'"}, 'readwrite');
                        tx.objectStore('events').put({ id: 'receipt-event', summary: ${JSON.stringify(receiptSummary)}, timestamp: 1,
                            level: 0, is_archived: true, is_embedded: false, significance_score: 0.5
                            ${scenario.keywordEvidence ? ", structured_kv: { event: '归还物品', role: ['旧友'], location: [] }"
                                : scenario.firstSend || scenario.receiptCounts || scenario.keywordReceipt ? ", structured_kv: { event: '初次约定', role: ['Alice'], location: ['钟楼'] }" : ''} });
                        ${scenario.firstSend || scenario.receiptCounts ? `for (let index = 0; index < 5; index++) {
                            tx.objectStore('events').put({ id: 'first-extra-' + index, summary: '钟楼里的旧约定 ' + index,
                                timestamp: index + 2, level: 0, is_archived: true, is_embedded: false, significance_score: 0.5,
                                structured_kv: { event: '约定 ' + index, role: ['Alice'], location: ['钟楼'] } });
                        }` : ''}
                        ${scenario.agenticLimit ? `for (let index = 0; index < 22; index++) {
                            tx.objectStore('events').put({ id: 'limit-extra-' + index, summary: '历史约定 ' + index,
                                timestamp: index + 2, level: 0, is_archived: true, is_embedded: false, significance_score: 0.5 });
                        }` : ''}
                        ${scenario.compactReceipt ? `${JSON.stringify(compactEntries)}.forEach(event => tx.objectStore('events').put(event));` : ''}
                        ${scenario.keywordContent ? `${JSON.stringify(compactEntries)}.forEach(event => tx.objectStore('events').put({ ...event,
                            structured_kv: { ...event.structured_kv, role: ['Alice'], location: ['钟楼'] } }));` : ''}
                        ${scenario.brainState ? `tx.objectStore('entities').put({ id: 'brain-entity', name: 'Alice', type: 'char', aliases: [],
                            profile: { identity: 'A 的人物' }, description: 'Alice 的设定', is_archived: false, last_updated_at: 1 });` : ''}
                        ${scenario.freshBuiltin ? `for (let index = 0; index < 40; index++) {
                            tx.objectStore('events').put({ id: 'directory-' + index, summary: '普通交谈 ' + index, timestamp: index + 2,
                                level: 0, is_archived: true, is_embedded: false, significance_score: 0.5 });
                        }` : ''}
                        tx.oncomplete = () => {db.close(); resolve(true);};
                        tx.onerror = () => {db.close(); reject(tx.error);};
                    };
                })`);
                await waitFor(`!!document.querySelector('button[title="关闭扩展"]')`);
                await evaluate(`document.querySelector('button[title="关闭扩展"]').click()`);
                await waitFor(`!document.getElementById('engram-panel-root')`);
                const fireDecisionEvent = (event, args = []) => evaluate(`(async () => {
                    for (const handler of window.__hostHandlers.get(${JSON.stringify(event)}) || []) {await handler(...${JSON.stringify(args)});}
                })()`);
                const makeQuestion = async (text, decision) => {
                    await evaluate(`(() => {
                        const context = window.SillyTavern.getContext();
                        context.chat = [{ name: 'User', is_user: true, mes: ${JSON.stringify(text)} }];
                        window.__decisionOutput = ${JSON.stringify(decision)};
                        document.querySelector('#chat .mes_block').replaceChildren();
                        const content = document.createElement('div'); content.className = 'mes_text';
                        content.textContent = ${JSON.stringify(text)}; document.querySelector('#chat .mes_block').append(content);
                    })()`);
                    await fireDecisionEvent('user_message_rendered', [0]);
                    await fireDecisionEvent('GENERATION_AFTER_COMMANDS', ['normal', { automatic_trigger: false }, false]);
                };
                const assertFinalOnly = async () => {
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-original"], [data-testid="agentic-recall-model"]').length`), 0, '聊天面板不显示模型原始决策');
                    assert.equal(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"]').textContent.includes('模型原始决策')`), false, '不再显示原始决策标题');
                };
                const readMain = () => evaluate(`Array.from(document.querySelectorAll('[data-testid="agentic-recall-result"] .engram-recall-item')).map(item => ({
                    id: item.getAttribute('data-recall-id'),
                    ...(item.hasAttribute('data-recall-score') ? { score: Number(item.getAttribute('data-recall-score')) } : {}),
                    summary: item.querySelector('.engram-recall-summary')?.textContent || '',
                    reason: item.querySelector('.engram-recall-reason')?.textContent.replace(/^ · /, '') || ''
                }))`);
                const assertAppliedPayload = async () => {
                    const displayed = await readMain();
                    const actual = await evaluate(`JSON.parse(window.SillyTavern.getContext().chat[0].extra.engram_recall_receipt.receipt.appliedDecision).recalls`);
                    assert.deepEqual(displayed.map(item => ({ id: item.id, score: item.score })),
                        actual.map(item => ({ id: item.id, score: item.score })), '总结展示保持实际 ID、最终分数和顺序');
                    const nodes = await evaluate(`new Promise((resolve, reject) => {
                        const request = indexedDB.open('Engram_' + window.SillyTavern.getContext().chatId);
                        request.onerror = () => reject(request.error);
                        request.onsuccess = () => { const db = request.result;
                            const read = db.transaction('events').objectStore('events').getAll();
                            read.onsuccess = () => {db.close(); resolve(read.result);};
                            read.onerror = () => {db.close(); reject(read.error);};
                        };
                    })`);
                    const latestRecall = `new Promise((resolve, reject) => {
                        const request = indexedDB.open('EngramLogs');
                        request.onerror = () => reject(request.error);
                        request.onsuccess = () => { const db = request.result;
                            const read = db.transaction('recall').objectStore('recall').getAll();
                            read.onsuccess = () => {db.close(); resolve(read.result.at(-1)?.value);};
                            read.onerror = () => {db.close(); reject(read.error);};
                        };
                    })`;
                    await waitFor(`(${latestRecall}).then(log => log?.query === window.SillyTavern.getContext().chat[0].mes
                        && log.results.length === ${actual.length}
                        && log.results.every(result => ${JSON.stringify(actual.map(item => item.id))}.includes(result.eventId)))`);
                    const log = await evaluate(latestRecall);
                    for (const item of actual) {
                        const node = nodes.find(node => node.id === item.id);
                        const scored = log.results.find(result => result.eventId === item.id);
                        assert.equal(item.summary, node.summary, '回执正文必须来自实际事件摘要');
                        const fallback = [scored.embeddingScore, scored.keywordScore].filter(Number.isFinite);
                        assert.equal(item.score, Number.isFinite(scored.hybridScore) ? scored.hybridScore : Math.max(...fallback), '回执评分必须与实际召回日志的最终分数一致');
                        assert.notEqual(item.summary, item.reason, '匹配理由不能代替事件正文');
                    }
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-full"]').length`), 0, '面板不创建完整摘要区域');
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-result"] pre').length`), 0, '主回忆录使用行列表');
                    assert.ok(await evaluate(`Array.from(document.querySelectorAll('[data-testid="agentic-recall-result"] .engram-recall-item')).every(item => {
                        const raw = item.getAttribute('data-recall-score');
                        const score = item.querySelector('.engram-recall-score');
                        return !raw || (item.firstElementChild === score && score?.textContent === Number(raw).toFixed(3)
                            && score.title.includes(raw) && item.title.includes(raw));
                    })`), '评分置于行首显示三位小数，精确原分保留在属性和提示中');
                    assert.equal(await evaluate(`document.querySelectorAll('#chat img').length`), 0, '摘要中的标签不能变成可执行内容');
                    assert.equal(await evaluate('Boolean(window.__receiptSummaryExecuted)'), false, '摘要中的事件处理器不能执行');
                    return actual;
                };
                if (scenario.summaryHide) {
                    const raw = scenario.keywordReceipt ? '' : '<recall_decision>{"recalls":[{"id":"receipt-event","score":0.9,"reason":"核对钟楼约定"}]}</recall_decision>';
                    await makeQuestion('Alice 请回忆钟楼里的约定', raw);
                    await waitFor(`!!document.querySelector('[data-testid="agentic-recall-receipt"]')`);
                    // Injector 成功后延迟一秒解锁；下一轮需等待本轮结束。
                    await pause(1100);
                    await evaluate(`(() => {
                        const context = window.SillyTavern.getContext();
                        context.chat.push({ name: 'Assistant', is_user: false, mes: '之前的约定仍然有效' },
                            { name: 'User', is_user: true, mes: 'Alice 钟楼的约定后来怎样了' });
                        for (const index of [1, 2]) {
                            const root = document.createElement('div'); root.className = 'mes'; root.setAttribute('mesid', index);
                            const block = document.createElement('div'); block.className = 'mes_block';
                            const content = document.createElement('div'); content.className = 'mes_text';
                            content.textContent = context.chat[index].mes; block.append(content); root.append(block);
                            document.getElementById('chat').append(root);
                        }
                    })()`);
                    await fireDecisionEvent('user_message_rendered', [2]);
                    await fireDecisionEvent('GENERATION_AFTER_COMMANDS', ['normal', { automatic_trigger: false }, false]);
                    await waitFor(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length === 2`);
                    const receipts = await evaluate(`[0, 2].map(index => window.SillyTavern.getContext().chat[index].extra.engram_recall_receipt)`);
                    await evaluate(`(() => {
                        const context = window.SillyTavern.getContext();
                        for (const index of [0, 1]) {context.chat[index].is_system = true; context.chat[index].is_hidden = true;}
                        const roots = context.chat.map((message, index) => {
                            const root = document.createElement('div'); root.className = 'mes'; root.setAttribute('mesid', index);
                            const block = document.createElement('div'); block.className = 'mes_block';
                            const content = document.createElement('div'); content.className = 'mes_text'; content.textContent = message.mes;
                            block.append(content); root.append(block); return root;
                        });
                        document.getElementById('chat').replaceChildren(...roots);
                    })()`);
                    await fireDecisionEvent('message_updated', [0]);
                    await fireDecisionEvent('chat_id_changed');
                    await waitFor(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length === 2`);
                    assert.deepEqual(await evaluate(`[0, 2].map(index => window.SillyTavern.getContext().chat[index].extra.engram_recall_receipt)`),
                        receipts, '总结隐藏及重绘不改写历史回执、摘要或评分');
                    await evaluate(`(async () => {
                        const context = window.SillyTavern.getContext();
                        await context.saveChatConditional();
                        sessionStorage.setItem('engram-receipt-fixture-' + window.__browserRun,
                            JSON.stringify({ chatId: context.chatId, chat: context.chat, enabled: true }));
                        await new Promise((resolve, reject) => {
                            const request = indexedDB.open('EngramLogs'); request.onerror = () => reject(request.error);
                            request.onsuccess = () => {
                                const db = request.result, tx = db.transaction('receipt', 'readwrite');
                                tx.objectStore('receipt').clear(); tx.oncomplete = () => {db.close(); resolve();};
                                tx.onerror = () => {db.close(); reject(tx.error);};
                            };
                        });
                        window.__beforeSummaryHideReload = true;
                    })()`);
                    await call('Page.reload', { ignoreCache: true });
                    await waitFor(`document.readyState === 'complete' && window.__beforeSummaryHideReload !== true
                        && document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length === 2`);
                    assert.deepEqual(await evaluate(`[0, 2].map(index => window.SillyTavern.getContext().chat[index].extra.engram_recall_receipt)`),
                        receipts, '没有本地副本时，仅凭服务器聊天也恢复隐藏后的回执');
                    assert.equal(await evaluate('window.__decisionCalls'), 0, '恢复回执不重新调用模型');
                    await evaluate(`window.SillyTavern.getContext().chat[0].is_system = false;
                        window.SillyTavern.getContext().chat[0].is_hidden = false`);
                    await fireDecisionEvent('message_updated', [0]);
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 2, '重新显示消息仍保留回执');
                    await evaluate(`window.SillyTavern.getContext().chat[1].mes = '真正修改了前文'`);
                    await fireDecisionEvent('message_edited', [1]);
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 1, '真正编辑前文仍撤下后续旧回执');
                    assert.equal(await evaluate(`window.SillyTavern.getContext().chat[2].extra.engram_recall_receipt.receipt`), null);
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                if (scenario.compactReceipt) {
                    const selected = '<recall_decision>' + JSON.stringify({ recalls: compactEntries.map((event, index) => ({
                        id: event.id, score: 0.96 - index * 0.02, reason: ('长理由 ' + index + ' ').repeat(80) + 'EnglishWithoutSpaces'.repeat(12) + '理由尾部哨兵'
                    })) }) + '</recall_decision>';
                    await makeQuestion('检查八条长摘要回执', selected);
                    await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                    const saved = await assertAppliedPayload();
                    assert.equal(saved.length, 8);
                    assert.deepEqual(saved.map(item => item.summary), compactEntries.map(event => event.summary), '完整八条正文仍随实际回执保存');
                    const main = await readMain();
                    assert.deepEqual(main.map(item => item.summary), compactEntries.map(event => event.structured_kv.event), '主列表使用固定事件标题');
                    assert.deepEqual(main.map(item => item.reason), JSON.parse(selected.slice('<recall_decision>'.length, -'</recall_decision>'.length)).recalls.map(item => item.reason), '长理由完整保留，不再按字符数截短');
                    await evaluate(`document.querySelector('[data-testid="agentic-recall-result"] summary').click()`);
                    assert.equal(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"]').textContent.includes('长正文哨兵')`), false, '面板不铺开长摘要正文');
                    const assertRows = async () => {
                        assert.ok(await evaluate(`document.querySelector('[data-testid="agentic-recall-result"] .engram-recall-list').getBoundingClientRect().height <= 181`), '列表高度不超过180px并允许1px测量误差');
                        const layout = await evaluate(`Array.from(document.querySelectorAll('[data-testid="agentic-recall-result"] .engram-recall-item')).map(item => {
                            const rect = item.getBoundingClientRect();
                            const text = item.querySelector('.engram-recall-text');
                            const textStyle = getComputedStyle(text);
                            const textRect = text.getBoundingClientRect();
                            const score = item.querySelector('.engram-recall-score');
                            const number = item.querySelector('.engram-recall-number');
                            return { rowHeight: rect.height, textHeight: textRect.height,
                                lineHeight: parseFloat(textStyle.lineHeight), clamp: textStyle.webkitLineClamp,
                                whiteSpace: textStyle.whiteSpace, overflow: textStyle.overflow,
                                clipped: text.scrollHeight > text.clientHeight + 1,
                                inBounds: rect.left >= -1 && rect.right <= innerWidth + 1
                                    && textRect.left >= rect.left - 1 && textRect.right <= rect.right + 1,
                                scoreFirst: item.firstElementChild === score
                                    && score.getBoundingClientRect().right <= number.getBoundingClientRect().left + 1
                                    && score.getBoundingClientRect().right <= textRect.left + 1 };
                        })`);
                        assert.ok(layout.every(item => item.clamp === 'none' && item.whiteSpace === 'normal'
                            && item.overflow === 'visible' && !item.clipped && item.inBounds), '条目自动换行、无行数截断，窄屏不横向溢出');
                        assert.ok(layout.some(item => item.textHeight > 2 * item.lineHeight + 1), '长内容实际展开超过两行');
                        assert.ok(await evaluate(`(() => {
                            const list = document.querySelector('.engram-recall-list');
                            return list.scrollWidth <= list.clientWidth + 1 && list.scrollHeight > list.clientHeight + 1;
                        })()`), '完整文字通过纵向滚动读取，不出现横向滚动');
                        assert.ok(await evaluate(`Array.from(document.querySelectorAll('.engram-recall-text')).every(text =>
                            text.textContent.endsWith('理由尾部哨兵'))`), '每条说明完整展示到末尾');
                        assert.ok(layout.every(item => item.scoreFirst), '评分在行首且几何位置位于序号和概述左侧');
                        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-full"]').length`), 0);
                    };
                    await assertRows();
                    const wideHeight = await evaluate(`document.querySelector('.engram-recall-text').getBoundingClientRect().height`);
                    await evaluate(`(() => {
                        const handle = document.querySelector('.engram-recall-resize-handle');
                        for (let index = 0; index < 8; index++) {
                            handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
                        }
                    })()`);
                    assert.ok(Math.abs(await evaluate(`document.querySelector('.engram-recall-decision').getBoundingClientRect().width`) - 200) <= 1, '面板可收窄到200px');
                    assert.ok(await evaluate(`document.querySelector('.engram-recall-text').getBoundingClientRect().height`) > wideHeight, '收窄后自动增加行数，不隐藏文字');
                    await assertRows();
                    await evaluate(`document.querySelector('.engram-recall-resize-handle').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))`);
                    await assertRows();
                    assert.ok(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"]').getBoundingClientRect().height <= 400`), '八条总结在桌面和窄屏都保持有界高度');
                    assert.ok(await evaluate(`window.__decisionDisplayCalls.every(call => !call.text.includes('长正文哨兵') && call.text.includes('理由尾部哨兵'))`), '原生正则接收完整说明，仍不额外铺开摘要正文');
                    const raw = selected.replace(/^<recall_decision>|<\/recall_decision>$/g, '').trim();
                    assert.equal(await evaluate(`window.SillyTavern.getContext().chat[0].extra.engram_recall_receipt.receipt.decision`), raw, '主显示收窄不改写模型原始决策');
                    assert.equal(await evaluate(`document.querySelectorAll('#chat img').length`), 0);
                    assert.equal(await evaluate('Boolean(window.__receiptSummaryExecuted)'), false);
                    await waitFor(`window.__savedReceiptChat?.[0]?.extra?.engram_recall_receipt?.receipt?.events === 8`);
                    await evaluate(`(() => { const context = window.SillyTavern.getContext();
                        const chat = structuredClone(window.__savedReceiptChat);
                        const receipt = chat[0].extra.engram_recall_receipt.receipt;
                        const parsed = JSON.parse(receipt.appliedDecision);
                        parsed.recalls.forEach(item => delete item.title);
                        receipt.appliedDecision = JSON.stringify(parsed);
                        sessionStorage.setItem('engram-receipt-fixture-' + window.__browserRun,
                            JSON.stringify({ chatId: context.chatId, chat, enabled: true }));
                        window.__beforeCompactReload = true; })()`);
                    await call('Page.reload', { ignoreCache: true });
                    await waitFor(`document.readyState === 'complete' && window.__beforeCompactReload !== true && window.__browserRun === ${JSON.stringify(run)}`);
                    await waitFor(`document.querySelectorAll('[data-testid="agentic-recall-result"] .engram-recall-item').length === 8`);
                    const legacy = await assertAppliedPayload();
                    assert.deepEqual(legacy.map(item => item.summary), saved.map(item => item.summary), '旧快照的完整原文刷新后仍保留');
                    assert.ok(legacy.every(item => item.title === undefined), '按旧1.5.30无标题快照验证兼容');
                    assert.deepEqual((await readMain()).map(item => item.summary), Array.from({ length: 8 }, (_, index) => '旧版简述 ' + index), '旧快照从固定首行标题恢复总结');
                    assert.equal(await evaluate(`window.SillyTavern.getContext().chat[0].extra.engram_recall_receipt.receipt.decision`), raw);
                    assert.equal(await evaluate('window.__decisionCalls'), 0, '旧快照恢复和总结展示不调用模型');
                    await evaluate(`document.querySelector('[data-testid="agentic-recall-result"] summary').click()`);
                    await assertRows();
                    assert.equal(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"]').textContent.includes('完整正文尾部')`), false, '旧快照刷新也不创建完整正文区域');
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                if (scenario.keywordContent) {
                    // 此场景只验证展示，显式关闭长摘要的 Token 淘汰，保证九条候选均入选。
                    await evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.selection =
                        { eventLimit: 12, maxTokens: 0, minScore: 0 }`);
                    await makeQuestion('Alice 在钟楼发生了什么？', '');
                    await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                    const applied = await assertAppliedPayload();
                    assert.equal(applied.length, 9, '同人物命中的九条实际事件完整显示');
                    assert.ok(applied.every(item => Number.isFinite(item.scoreDetails?.keywordScore)), '真实本地基础分随回执保存');
                    assert.ok(await evaluate(`Array.from(document.querySelectorAll('.engram-recall-score')).every(item =>
                        item.title.includes('关键词基础分：') && item.title.includes('最终分数：'))`), '分数提示区分基础分和最终排序分');
                    const assertKeywordContent = async () => {
                        const main = await readMain();
                        for (const [index, event] of compactEntries.entries()) {
                            const row = main.find(item => item.id === event.id);
                            assert.equal(row.summary, event.structured_kv.event, '保留每条事件的短标题');
                            assert.ok(row.reason.includes('长正文哨兵 ' + index), '标题后必须显示该事件的实际正文');
                            assert.equal(row.reason, event.summary.slice(event.summary.indexOf('\n') + 1).replace(/\s+/g, ' ').trim(), '实际事件正文完整保留，包括超过200字符的尾部');
                            assert.equal(row.reason.includes('Burnin'), false, '正文跳过旧摘要的标题和因果元数据行');
                            assert.equal(row.reason.includes('人物 Alice'), false, '人物命中依据不能代替事件正文');
                        }
                        assert.equal(new Set(main.map(item => item.reason)).size, 9, '共享人物与地点的事件仍显示不同内容');
                        assert.ok(await evaluate(`Array.from(document.querySelectorAll('.engram-recall-item')).every(item =>
                            item.title.includes('匹配依据：') && item.title.includes('人物 Alice'))`), '原始人物匹配依据单独保留在提示中');
                        await evaluate(`document.querySelector('[data-testid="agentic-recall-result"] summary').click()`);
                        assert.ok(await evaluate(`(() => {
                            const list = document.querySelector('.engram-recall-list');
                            const rows = Array.from(list.querySelectorAll('.engram-recall-text'));
                            return list.getBoundingClientRect().height <= 181 && rows.every(row => {
                                const rect = row.getBoundingClientRect(), style = getComputedStyle(row);
                                return style.webkitLineClamp === 'none' && style.whiteSpace === 'normal'
                                    && row.scrollHeight <= row.clientHeight + 1
                                    && rect.left >= -1 && rect.right <= innerWidth + 1;
                            }) && list.scrollWidth <= list.clientWidth + 1 && list.scrollHeight > list.clientHeight + 1;
                        })()`), '实际事件正文完整换行，通过180px列表纵向滚动读取，窄屏不越界');
                    };
                    await assertKeywordContent();
                    await waitFor(`window.__savedReceiptChat?.[0]?.extra?.engram_recall_receipt?.receipt?.events === 9`);
                    await evaluate(`(() => {
                        const context = window.SillyTavern.getContext(), chat = structuredClone(window.__savedReceiptChat);
                        const receipt = chat[0].extra.engram_recall_receipt.receipt, parsed = JSON.parse(receipt.appliedDecision);
                        parsed.recalls.forEach(item => { delete item.title; delete item.scoreDetails; });
                        receipt.appliedDecision = JSON.stringify(parsed);
                        sessionStorage.setItem('engram-receipt-fixture-' + window.__browserRun,
                            JSON.stringify({ chatId: context.chatId, chat, enabled: true }));
                        window.__beforeKeywordContentReload = true;
                    })()`);
                    await call('Page.reload', { ignoreCache: true });
                    await waitFor(`document.readyState === 'complete' && window.__beforeKeywordContentReload !== true
                        && document.querySelectorAll('.engram-recall-item').length === 9`);
                    const restored = await assertAppliedPayload();
                    assert.deepEqual(restored.map(item => item.summary), applied.map(item => item.summary), '旧回执恢复不改写实际摘要');
                    assert.ok(restored.every(item => item.scoreDetails === undefined), '旧回执不补造评分明细');
                    const main = await readMain();
                    for (const [index, event] of compactEntries.entries()) {
                        const row = main.find(item => item.id === event.id);
                        assert.equal(row.summary, '旧版简述 ' + index, '无结构化标题的旧回执恢复原有短标题');
                        assert.ok(row.reason.includes('长正文哨兵 ' + index), '旧回执也显示各自保存的正文');
                    }
                    assert.equal(await evaluate('window.__decisionCalls'), 0, '纯关键词内容展示和恢复不调用模型');
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                if (scenario.keywordReceipt) {
                    const readList = readMain;
                    await makeQuestion('Alice 在钟楼里的旧约定', '');
                    await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                    assert.equal(await evaluate(`document.querySelector('.engram-recall-status').textContent`), '记忆召回 · 已应用 · 1 条事件');
                    assert.deepEqual((await readList()).map(item => item.id), ['receipt-event'], '关键词回执只显示实际命中事件');
                    const applied = await assertAppliedPayload();
                    assert.equal(applied[0].summary, receiptSummary, '关键词回执包含完整摘要正文');
                    assert.ok((await readList())[0].reason.includes('钟楼里的旧约定'), '关键词短标题后显示实际事件正文');
                    assert.ok(await evaluate(`window.__registeredMacros.get('engramSummaries')().includes('钟楼里的旧约定')`), '面板列表对应实际注入的记忆');
                    assert.equal(await evaluate(`window.SillyTavern.getContext().chat[0].extra.engram_recall_receipt.receipt.decision`), '', '关键词回执不伪造模型原文');
                    await assertFinalOnly();
                    await waitFor(`window.__savedReceiptChat?.[0]?.extra?.engram_recall_receipt?.receipt?.events === 1`);
                    assert.deepEqual(await evaluate(`JSON.parse(window.__savedReceiptChat[0].extra.engram_recall_receipt.receipt.appliedDecision).recalls`), applied, '服务器保存关键词摘要及最终分数');
                    await evaluate(`(() => { const context = window.SillyTavern.getContext();
                        sessionStorage.setItem('engram-receipt-fixture-' + window.__browserRun,
                            JSON.stringify({ chatId: context.chatId, chat: window.__savedReceiptChat, enabled: true }));
                        window.__beforeKeywordReload = true; })()`);
                    await call('Page.reload', { ignoreCache: true });
                    await waitFor(`document.readyState === 'complete' && window.__beforeKeywordReload !== true && window.__browserRun === ${JSON.stringify(run)}`);
                    await waitFor(`!!document.querySelector('[data-testid="agentic-recall-result"] .engram-recall-item')`);
                    assert.deepEqual((await readList()).map(item => item.id), ['receipt-event'], '刷新从服务器消息恢复关键词实际列表');
                    assert.deepEqual(await assertAppliedPayload(), applied, '刷新恢复完整关键词正文和最终分数');
                    assert.equal(await evaluate(`document.querySelector('.engram-recall-status').textContent`), '记忆召回 · 已应用 · 1 条事件');
                    assert.equal(await evaluate('window.__decisionCalls'), 0, '纯关键词召回及恢复均不调用模型');
                    await fireDecisionEvent('message_deleted', [0]);
                    await makeQuestion('火星飞船的发动机', '');
                    await waitFor(`document.querySelector('.engram-recall-status')?.textContent === '记忆召回 · 未命中 · 0 条事件'`);
                    assert.deepEqual(await readList(), [], '关键词零命中显示空实际列表');
                    assert.equal(await evaluate(`window.__registeredMacros.get('engramSummaries')().includes('钟楼里的旧约定')`), false, '零命中清除旧注入记忆');
                    await fireDecisionEvent('message_deleted', [0]);
                    await evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.showRecallReceipt = false`);
                    await fireDecisionEvent('settings_updated');
                    await makeQuestion('Alice 在钟楼里的旧约定', '');
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0, '关闭显示不创建面板');
                    assert.ok(await evaluate(`window.__registeredMacros.get('engramSummaries')().includes('钟楼里的旧约定')`), '关闭显示仍执行关键词召回和记忆注入');
                    assert.equal(await evaluate('window.__decisionCalls'), 0, '所有纯关键词场景保持零模型调用');
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                if (scenario.keywordEvidence) {
                    const emptyWithQuery = '<query>怀表</query><recall_decision>{"recalls":[]}</recall_decision>';
                    let applied;
                    for (const brain of [false, true]) {
                        await evaluate(`(() => {
                            const context = window.SillyTavern.getContext(); context.chat = [];
                            Object.assign(context.extensionSettings.engram.apiSettings.recallConfig, {
                                useKeywordRecall: false, enableEventKeyword: false, useEmbedding: true, useRerank: true,
                                brainRecall: { enabled: ${brain} },
                                selection: { enabled: true, eventLimit: 12, entityLimit: 8, maxTokens: 4000, minScore: 0.3 }
                            });
                        })()`);
                        await fireDecisionEvent('message_deleted', [0]);
                        const previousCalls = await evaluate('window.__decisionCalls');
                        await makeQuestion('你还记得那件事吗？', emptyWithQuery);
                        await waitFor(`document.querySelector('.engram-recall-status')?.textContent === 'Agentic 召回 · 未采用，已兜底 · 1 条事件'`);
                        assert.equal(await evaluate('window.__decisionCalls'), previousCalls + 2, '首次空决策复查一次，关键词命中后不再追加零命中复查');
                        applied = await assertAppliedPayload();
                        assert.deepEqual(applied.map(item => item.id), ['receipt-event'], '仅凭增强摘要物品实际召回归档事件');
                        assert.equal(applied[0].summary, receiptSummary);
                        assert.ok(await evaluate(`window.__registeredMacros.get('engramSummaries')().includes('旧友曾把怀表交给我')`), '面板命中必须对应真实注入');
                        assert.deepEqual(await evaluate(`(() => {const config = window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig;
                            return [config.useKeywordRecall, config.enableEventKeyword, config.useEmbedding, config.useRerank, config.selection.minScore];})()`),
                            [false, false, true, true, 0.3], '兜底只覆盖本次检索，不改写用户保存设置');
                        await assertFinalOnly();
                        await pause(1100);
                    }
                    await waitFor(`window.__savedReceiptChat?.[0]?.extra?.engram_recall_receipt?.receipt?.events === 1`);
                    await evaluate(`(() => {
                        const context = window.SillyTavern.getContext();
                        sessionStorage.setItem('engram-receipt-fixture-' + window.__browserRun,
                            JSON.stringify({ chatId: context.chatId, chat: window.__savedReceiptChat, enabled: true }));
                        window.__beforeEvidenceReload = true;
                    })()`);
                    await call('Page.reload', { ignoreCache: true });
                    await waitFor(`document.readyState === 'complete' && window.__beforeEvidenceReload !== true
                        && document.querySelectorAll('[data-testid="agentic-recall-result"] .engram-recall-item').length === 1`);
                    assert.deepEqual(await assertAppliedPayload(), applied, '刷新恢复原有摘要、实际结果和精确分数');
                    assert.equal(await evaluate('window.__decisionCalls'), 0, '刷新恢复不重新调用模型');
                    await evaluate(`(() => { const context = window.SillyTavern.getContext(); context.chat = [];
                        context.extensionSettings.engram.apiSettings.recallConfig.selection = { enabled: true, minScore: 0.5 }; })()`);
                    await fireDecisionEvent('message_deleted', [0]);
                    await makeQuestion('你还记得那件事吗？', emptyWithQuery);
                    await waitFor(`document.querySelector('.engram-recall-status')?.textContent === 'Agentic 召回 · 未采用，兜底未命中 · 0 条事件'`);
                    assert.deepEqual(await readMain(), [], '用户高阈值仍可过滤增强证据，不伪造兜底命中');
                    assert.ok(await evaluate(`document.querySelector('.engram-recall-empty')?.textContent.includes('相关性低于最终阈值')`), '零结果在面板正文直接显示真实筛选原因');
                    assert.equal(await evaluate('window.__decisionCalls'), 3, '关键词零命中最多再复查一次');
                    assert.equal(await evaluate(`window.__registeredMacros.get('engramSummaries')().includes('旧友曾把怀表交给我')`), false, '零结果不复用旧事件注入');
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                if (scenario.keywordRetry) {
                    const empty = '<recall_decision>{"recalls":[]}</recall_decision>';
                    const selected = '<recall_decision>{"recalls":[{"id":"receipt-event","score":0.9,"reason":"那晚的约定"}]}</recall_decision>';
                    await evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.brainRecall = { enabled: false }`);
                    for (const hit of [true, false]) {
                        await evaluate(`window.SillyTavern.getContext().chat = []`);
                        await fireDecisionEvent('message_deleted', [0]);
                        const previousCalls = await evaluate('window.__decisionCalls');
                        await evaluate(`window.__decisionOutputs = ${JSON.stringify([empty, empty])}.concat(${JSON.stringify(hit ? selected : empty)})`);
                        await makeQuestion('请回忆那晚他许下的承诺', empty);
                        await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === ${JSON.stringify(hit ? 'applied' : 'fallback')}`);
                        assert.equal(await evaluate('window.__decisionCalls'), previousCalls + 3, '首次空决策复查和关键词零命中复查各执行一次');
                        const actual = await readMain();
                        assert.deepEqual(actual.map(item => item.id), hit ? ['receipt-event'] : [], '最终列表反映零命中后的实际复查结果');
                        assert.ok(await evaluate(`document.querySelector('.engram-recall-status').title.includes('关键词兜底未命中，已追加一次召回复查')`));
                        assert.ok(await evaluate(`window.__decisionRequests.at(-1).find(prompt => prompt.role === 'user').content.includes('关键词兜底后的唯一一次复查')`), '零命中复查携带明确反馈');
                        assert.equal(await evaluate(`window.__decisionOutputs.length`), 0, '复查没有递归消费更多模型响应');
                        assert.equal(await evaluate(`window.SillyTavern.getContext().chat[0].mes`), '请回忆那晚他许下的承诺');
                        await assertFinalOnly();
                    }
                    assert.equal(await evaluate(`document.querySelector('.engram-recall-status').textContent`), 'Agentic 召回 · 未采用，兜底未命中 · 0 条事件');
                    await evaluate(`(() => {
                        const context = window.SillyTavern.getContext();
                        sessionStorage.setItem('engram-receipt-fixture-' + window.__browserRun,
                            JSON.stringify({ chatId: context.chatId, chat: context.chat, enabled: true }));
                        window.__beforeZeroReceiptReload = true;
                    })()`);
                    await call('Page.reload', { ignoreCache: true });
                    await waitFor(`document.readyState === 'complete' && window.__beforeZeroReceiptReload !== true
                        && document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'fallback'`);
                    assert.equal(await evaluate(`document.querySelector('.engram-recall-status').textContent`),
                        'Agentic 召回 · 未采用，兜底未命中 · 0 条事件', '旧零事件回执恢复后也不能标成兜底命中');
                    assert.equal(await evaluate('window.__decisionCalls'), 0, '恢复零事件回执不重新调用模型');
                    await evaluate(`window.SillyTavern.getContext().chat[0].extra.engram_recall_receipt.receipt.status = 'applied'`);
                    await fireDecisionEvent('message_updated', [0]);
                    assert.equal(await evaluate(`document.querySelector('.engram-recall-status').textContent`),
                        'Agentic 召回 · 未命中 · 0 条事件', '历史已应用零事件回执也按实际事件数显示');
                    await evaluate(`(() => {
                        const receipt = window.SillyTavern.getContext().chat[0].extra.engram_recall_receipt.receipt;
                        receipt.status = 'not_applied'; receipt.detail = '关键词兜底检索失败：工作流执行异常';
                    })()`);
                    await fireDecisionEvent('message_updated', [0]);
                    assert.equal(await evaluate(`document.querySelector('.engram-recall-status').textContent`), 'Agentic 召回 · 未应用');
                    assert.equal(await evaluate(`document.querySelector('.engram-recall-status').title`), '关键词兜底检索失败：工作流执行异常');
                    assert.ok(await evaluate(`document.querySelector('.engram-recall-empty')?.textContent.includes('关键词兜底检索失败：工作流执行异常')`), '异常原因在零结果正文可见');
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                if (scenario.receiptCounts) {
                    const readList = readMain;
                    for (const { modelCount, appliedCount } of [{ modelCount: 0, appliedCount: 4 }, { modelCount: 7, appliedCount: 2 }, { modelCount: 2, appliedCount: 5 }]) {
                        await evaluate(`window.SillyTavern.getContext().chat = []`);
                        await fireDecisionEvent('message_deleted', [0]);
                        await evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.selection = { enabled: true, eventLimit: ${appliedCount}, maxTokens: 0 }`);
                        const raw = '<recall_decision>' + JSON.stringify({ recalls: Array.from({ length: modelCount }, (_, index) => ({
                            id: 'missing-model-' + index, score: 0.9, reason: '未采用的模型候选'
                        })) }, null, 2) + '</recall_decision>';
                        await makeQuestion('Alice 在钟楼里的旧约定', raw);
                        await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'fallback'`);
                        assert.equal(await evaluate(`document.querySelector('.engram-recall-status').textContent`), 'Agentic 召回 · 未采用，已兜底 · ' + appliedCount + ' 条事件');
                        const actual = await readList('agentic-recall-result');
                        assert.equal(actual.length, appliedCount, '主列表必须与标题数量一致');
                        assert.ok(actual.every(item => item.id === 'receipt-event' || item.id.startsWith('first-extra-')), '只展示实际入选 ID');
                        await assertAppliedPayload();
                        await assertFinalOnly();
                        assert.equal(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"]').textContent.includes('missing-model-')`), false, '未采用的候选不出现在聊天面板');
                        const layout = await evaluate(`(() => {
                            const main = document.querySelector('[data-testid="agentic-recall-result"]');
                            return { rows: main.querySelectorAll('.engram-recall-item').length,
                                folds: Number(main.matches('details')) + main.querySelectorAll('details').length };
                        })()`);
                        assert.equal(layout.rows, appliedCount, '每条实际召回对应一行');
                        assert.equal(layout.folds, 1, '主总结保持单层折叠');
                        assert.equal(await evaluate(`window.SillyTavern.getContext().chat[0].extra.engram_recall_receipt.receipt.decision`),
                            raw.replace(/^<recall_decision>|<\/recall_decision>$/g, '').trim(), '保留旧回执存储格式兼容');
                        assert.equal(await evaluate(`JSON.parse(window.SillyTavern.getContext().chat[0].extra.engram_recall_receipt.receipt.appliedDecision).recalls.length`), appliedCount);
                        await fireDecisionEvent('user_message_rendered', [0]);
                        assert.equal((await readList('agentic-recall-result')).length, appliedCount);
                        await assertFinalOnly();
                    }
                    await waitFor(`window.__savedReceiptChat?.[0]?.extra?.engram_recall_receipt?.receipt?.events === 5`);
                    const savedPayload = await assertAppliedPayload();
                    assert.deepEqual(await evaluate(`JSON.parse(window.__savedReceiptChat[0].extra.engram_recall_receipt.receipt.appliedDecision).recalls`), savedPayload, '关键词兜底实际摘要和最终分数随服务器聊天保存');
                    await evaluate(`(() => { const context = window.SillyTavern.getContext();
                        sessionStorage.setItem('engram-receipt-fixture-' + window.__browserRun,
                            JSON.stringify({ chatId: context.chatId, chat: window.__savedReceiptChat, enabled: true,
                                width: context.extensionSettings.engram.apiSettings.recallConfig.recallReceiptWidth }));
                        window.__beforeReceiptCountReload = true; })()`);
                    await call('Page.reload', { ignoreCache: true });
                    await waitFor(`document.readyState === 'complete' && window.__beforeReceiptCountReload !== true && window.__browserRun === ${JSON.stringify(run)}`);
                    await waitFor(`!!document.querySelector('[data-testid="agentic-recall-result"] .engram-recall-item')`);
                    assert.equal((await readList('agentic-recall-result')).length, 5);
                    assert.deepEqual(await assertAppliedPayload(), savedPayload, '兜底刷新恢复相同的实际摘要和最终分数');
                    await assertFinalOnly();
                    assert.equal(await evaluate('window.__decisionCalls'), 0, '恢复实际列表不调用模型');
                    await evaluate(`delete window.SillyTavern.getContext().chat[0].extra.engram_recall_receipt.receipt.appliedDecision`);
                    await fireDecisionEvent('settings_updated');
                    await waitFor(`!!document.querySelector('[data-testid="agentic-recall-legacy"]')`);
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-result"]').length`), 0, '旧回执不能冒充实际列表');
                    await assertFinalOnly();
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"] details').length`), 0, '缺少最终列表时不回退展示原始模型候选');
                    assert.ok(await evaluate(`document.querySelector('[data-testid="agentic-recall-legacy"]').textContent.includes('请重新发送消息')`));
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                if (scenario.agenticLimit) {
                    await evaluate(`(() => { const config = window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig;
                        config.selection = { enabled: true, eventLimit: 20, maxTokens: 1, minScore: 1 };
                        config.brainRecall = { ...config.brainRecall, workingLimit: 20, shortTermLimit: 20 }; })()`);
                    for (const count of [21, 23]) {
                        await evaluate(`window.SillyTavern.getContext().chat = []`);
                        await fireDecisionEvent('message_deleted', [0]);
                        const recalls = ['receipt-event', ...Array.from({ length: count - 1 }, (_, index) => 'limit-extra-' + index)]
                            .map((id, index) => ({ id, score: 0.99 - index / 100, reason: '本轮相关事件' }));
                        const raw = '<recall_decision>' + JSON.stringify({ recalls }, null, 2) + '</recall_decision>';
                        await makeQuestion('检查最终事件上限 ' + count, raw);
                        await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                        assert.equal(await evaluate(`document.querySelector('.engram-recall-status').textContent`), 'Agentic 召回 · 已应用 · 20 条事件');
                        assert.ok(await evaluate(`document.querySelector('.engram-recall-status').title.includes('过滤 ${count - 20} 条')`));
                        assert.equal(await evaluate(`window.SillyTavern.getContext().chat[0].extra.engram_recall_receipt.receipt.events`), 20);
                        assert.equal((await readMain()).length, 20, '主列表展示实际应用事件');
                        await assertFinalOnly();
                    }
                    assert.equal(await evaluate('window.__decisionCalls'), 2, '超限由本地截断，不追加模型调用');
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                if (scenario.firstSend) {
                    const empty = '<recall_decision>{"recalls":[]}</recall_decision>';
                    const selected = '<recall_decision>' + JSON.stringify({ recalls: ['receipt-event',
                        ...Array.from({ length: 5 }, (_, index) => 'first-extra-' + index)]
                        .map(id => ({ id, score: 0.9, reason: '相关的旧约定' })) }) + '</recall_decision>';
                    await evaluate(`window.__decisionOutputs = ${JSON.stringify([empty, selected])}`);
                    await makeQuestion('Alice 在钟楼里的旧约定', empty);
                    await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                    assert.equal(await evaluate('window.__decisionCalls'), 2, '首次空决策应在同一次发送中复查');
                    assert.equal(await evaluate(`document.querySelector('.engram-recall-status').textContent`), 'Agentic 召回 · 已应用 · 6 条事件');
                    assert.ok(await evaluate(`document.querySelector('.engram-recall-status').title.includes('自动复查一次')`));
                    assert.equal(await evaluate(`(window.__decisionRequests[0].find(prompt => prompt.role === 'user').content.match(/<record /g) || []).length`), 6, '旧模板首次请求也必须带目录');
                    await evaluate(`window.SillyTavern.getContext().chat = []`);
                    await fireDecisionEvent('message_deleted', [0]);
                    await evaluate(`window.__decisionOutputs = ${JSON.stringify([empty, empty])}`);
                    await makeQuestion('Alice 在钟楼里的旧约定', empty);
                    await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'fallback'`);
                    assert.equal(await evaluate('window.__decisionCalls'), 4, '删除后立即重发不能被旧处理锁跳过');
                    assert.ok(await evaluate(`document.querySelector('.engram-recall-status').title.includes('关键词兜底')`));
                    assert.equal(await evaluate(`document.querySelector('.engram-recall-status').textContent`), 'Agentic 召回 · 未采用，已兜底 · 6 条事件');
                    await evaluate(`window.SillyTavern.getContext().chat = []`);
                    await fireDecisionEvent('message_deleted', [0]);
                    await makeQuestion('Alice 在钟楼里的旧约定', selected);
                    await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                    assert.equal(await evaluate('window.__decisionCalls'), 5);
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                if (scenario.brainState) {
                    const raw = '<recall_decision>{"recalls":[{"id":"receipt-event","score":0.9,"reason":"相关"}]}</recall_decision>';
                    const readBrain = () => evaluate(`new Promise((resolve, reject) => {
                        const request = indexedDB.open('EngramLogs');
                        request.onerror = () => reject(request.error);
                        request.onsuccess = () => {
                            const db = request.result;
                            const read = db.transaction('brain').objectStore('brain').index('id').get(window.SillyTavern.getContext().chatId);
                            read.onsuccess = () => {db.close(); resolve(read.result?.value || null);};
                            read.onerror = () => {db.close(); reject(read.error);};
                        };
                    })`);
                    const appendQuestion = async text => {
                        await pause(1100);
                        const index = await evaluate(`(() => {
                            const context = window.SillyTavern.getContext();
                            context.chat.push({ name: 'Character', is_user: false, mes: 'Alice 的上轮回复' },
                                { name: 'User', is_user: true, mes: ${JSON.stringify(text)} });
                            for (let index = context.chat.length - 2; index < context.chat.length; index++) {
                                const root = document.createElement('div'); root.className = 'mes'; root.setAttribute('mesid', index);
                                const block = document.createElement('div'); block.className = 'mes_block';
                                const content = document.createElement('div'); content.className = 'mes_text'; content.textContent = context.chat[index].mes;
                                block.append(content); root.append(block); document.getElementById('chat').append(root);
                            }
                            window.__decisionOutput = ${JSON.stringify(raw)};
                            return context.chat.length - 1;
                        })()`);
                        await fireDecisionEvent('user_message_rendered', [index]);
                        await fireDecisionEvent('GENERATION_AFTER_COMMANDS', ['normal', { automatic_trigger: false }, false]);
                        await waitFor(`document.querySelector('#chat .mes[mesid="${index}"] [data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                    };
                    await makeQuestion('Alice 第一轮的钟楼约定', raw);
                    await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                    const first = await readBrain();
                    assert.equal(first.round, 1);
                    assert.equal(first.slots.find(slot => slot.id === 'brain-entity').recallCount, 1);
                    assert.ok(first.slots.every(slot => !slot.embeddingVector));
                    await evaluate(`(() => {
                        const context = window.SillyTavern.getContext();
                        sessionStorage.setItem('engram-receipt-fixture-' + window.__browserRun,
                            JSON.stringify({ chatId: context.chatId, chat: context.chat, enabled: true }));
                        window.__beforeBrainReload = true;
                    })()`);
                    await call('Page.reload', { ignoreCache: true });
                    await waitFor(`document.readyState === 'complete' && window.__beforeBrainReload !== true && window.__browserRun === ${JSON.stringify(run)}`);
                    await assertEntrances();
                    assert.equal(await evaluate('window.__decisionCalls'), 0, '刷新恢复类脑不调用模型');
                    await appendQuestion('Alice 第二轮继续钟楼约定');
                    assert.equal((await readBrain()).round, 2);
                    assert.equal((await readBrain()).slots.find(slot => slot.id === 'brain-entity').recallCount, 2);
                    await evaluate(`(() => {
                        const context = window.SillyTavern.getContext();
                        window.__brainA = { chatId: context.chatId, chat: structuredClone(context.chat) };
                        context.chatId += '-B'; context.chat = structuredClone(context.chat);
                    })()`);
                    await fireDecisionEvent('chat_id_changed');
                    await waitFor(`indexedDB.databases().then(items => items.some(item => item.name === 'Engram_' + window.SillyTavern.getContext().chatId))`);
                    await evaluate(`new Promise((resolve, reject) => {
                        const request = indexedDB.open('Engram_' + window.SillyTavern.getContext().chatId);
                        request.onerror = () => reject(request.error);
                        request.onsuccess = () => {
                            const db = request.result; const tx = db.transaction(['events', 'entities'], 'readwrite');
                            tx.objectStore('events').put({ id: 'receipt-event', summary: 'B 的旧约定', timestamp: 1,
                                level: 0, is_archived: true, is_embedded: false, significance_score: 0.5 });
                            tx.objectStore('entities').put({ id: 'brain-entity', name: 'Alice', type: 'char', aliases: [],
                                profile: { identity: 'B 的人物' }, description: 'Alice 的另一份设定', is_archived: false, last_updated_at: 1 });
                            tx.oncomplete = () => {db.close(); resolve(true);}; tx.onerror = () => {db.close(); reject(tx.error);};
                        };
                    })`);
                    await appendQuestion('Alice 在 B 聊天的约定');
                    assert.equal((await readBrain()).round, 1, 'B 聊天不能继承 A 的轮次');
                    assert.equal((await readBrain()).slots.find(slot => slot.id === 'brain-entity').recallCount, 1, '相同 ID 的计数也独立');
                    await evaluate(`window.SillyTavern.getContext().chatId = window.__brainA.chatId;
                        window.SillyTavern.getContext().chat = structuredClone(window.__brainA.chat);
                        document.querySelectorAll('#chat .mes').forEach(root => {if (Number(root.getAttribute('mesid')) >= window.__brainA.chat.length) {root.remove();}})`);
                    await fireDecisionEvent('chat_id_changed');
                    await appendQuestion('Alice 回到 A 聊天继续');
                    assert.equal((await readBrain()).round, 3);
                    assert.equal((await readBrain()).slots.find(slot => slot.id === 'brain-entity').recallCount, 3);
                    const mutateEntity = action => evaluate(`new Promise((resolve, reject) => {
                        const request = indexedDB.open('Engram_' + window.SillyTavern.getContext().chatId);
                        request.onerror = () => reject(request.error);
                        request.onsuccess = () => {
                            const db = request.result; const tx = db.transaction(['entities', 'meta'], 'readwrite'); const table = tx.objectStore('entities');
                            // 模拟应用写入时同步提交的内容版本，使已有快照识别到编辑或删除。
                            tx.objectStore('meta').put({ key: 'syncRevision', value: 'brain-edit-' + Date.now() + '-' + Math.random() });
                            tx.objectStore('meta').put({ key: 'lastModified', value: Date.now() });
                            ${action === 'delete' ? "table.delete('brain-entity');" : "const read = table.get('brain-entity'); read.onsuccess = () => table.put({ ...read.result, profile: { identity: '已经编辑' } });"}
                            tx.oncomplete = () => {db.close(); resolve(true);}; tx.onerror = () => {db.close(); reject(tx.error);};
                        };
                    })`);
                    await mutateEntity('edit');
                    await appendQuestion('Alice 的设定编辑以后');
                    assert.equal((await readBrain()).round, 4);
                    assert.equal((await readBrain()).slots.find(slot => slot.id === 'brain-entity').recallCount, 1, '编辑设定只清除对应槽位的旧强化');
                    await evaluate(`window.SillyTavern.getContext().chat[1].mes = '换回复后的内容'`);
                    await fireDecisionEvent('message_swiped', [1]);
                    await appendQuestion('Alice 换回复后的下一轮');
                    assert.equal((await readBrain()).round, 1, '已处理消息改变时重置当前聊天的状态');
                    await mutateEntity('delete');
                    await appendQuestion('Alice 被删除后的下一轮');
                    assert.equal((await readBrain()).slots.length, 0, '删除的实体不能由旧类脑槽位恢复');
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                const raw = '<recall_decision>' + JSON.stringify({ recalls: [{ id: 'receipt-event', score: 0.9,
                    reason: '<img src=x onerror="window.__decisionHtmlExecuted=true">' }] }) + '</recall_decision>';
                await makeQuestion('请回忆钟楼里的约定', raw);
                await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                if (scenario.receiptChatSwitch) {
                    await evaluate(`(() => {
                        const context = window.SillyTavern.getContext();
                        window.__recallOriginalChat = { chatId: context.chatId, chat: structuredClone(context.chat) };
                        Object.assign(context.extensionSettings.engram.apiSettings.recallConfig,
                            { enabled: false, useKeywordRecall: true, usePreprocessing: false, useAgenticRAG: false });
                    })()`);
                    for (const character of ['Alice', 'Bob']) {
                        await evaluate(`(() => {
                            const context = window.SillyTavern.getContext();
                            context.chatId = window.__recallOriginalChat.chatId + ${JSON.stringify('-' + character)};
                            context.chat.splice(0, context.chat.length, { name: 'Character', is_user: false, mes: '其他对话的回复' });
                            const root = document.createElement('div'); root.className = 'mes'; root.setAttribute('mesid', '0');
                            root.innerHTML = '<div class="mes_block"><div class="mes_text">其他对话的回复</div></div>';
                            document.getElementById('chat').replaceChildren(root);
                            const textarea = document.createElement('textarea'); textarea.id = 'send_textarea';
                            textarea.value = '请回忆 {{char}} 的约定'; document.body.append(textarea);
                        })()`);
                        await fireDecisionEvent('chat_id_changed');
                        await fireDecisionEvent('GENERATION_AFTER_COMMANDS', ['normal', { automatic_trigger: false }, false]);
                        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0,
                            '新对话处理完成、用户消息尚未入列时不显示到旧回复');
                        const text = `请回忆 ${character} 的约定`;
                        await evaluate(`(() => {
                            const context = window.SillyTavern.getContext();
                            // 模拟酒馆入列时应用输入正则和宏，并在重绘前已追加助手回复。
                            context.chat.push({ name: 'User', is_user: true, mes: ${JSON.stringify(text)} },
                                { name: 'Character', is_user: false, mes: '本轮助手回复' });
                            for (const index of [1, 2]) {
                                const root = document.createElement('div'); root.className = 'mes'; root.setAttribute('mesid', index);
                                const block = document.createElement('div'); block.className = 'mes_block';
                                const content = document.createElement('div'); content.className = 'mes_text';
                                content.textContent = context.chat[index].mes; block.append(content); root.append(block);
                                document.getElementById('chat').append(root);
                            }
                            document.getElementById('send_textarea').remove();
                        })()`);
                        await fireDecisionEvent('user_message_rendered', [1]);
                        await waitFor(`document.querySelector('#chat .mes[mesid="1"] [data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 1,
                            '每个对话处理后生成本轮面板且不重复');
                        const saved = await evaluate(`window.SillyTavern.getContext().chat[1].extra.engram_recall_receipt.receipt`);
                        assert.equal(saved.chatId, await evaluate(`window.SillyTavern.getContext().chatId`));
                        assert.equal(saved.messageIndex, 1);
                        assert.equal(saved.text, text, '回执使用酒馆实际入列正文');
                        assert.equal(saved.events, 0, '新对话无历史记忆也显示本轮零命中回执');
                        assert.equal(await evaluate('window.__decisionCalls'), 1, '绑定及零命中展示不增加模型调用');
                    }
                    await evaluate(`(() => {
                        const context = window.SillyTavern.getContext();
                        context.chatId = window.__recallOriginalChat.chatId;
                        context.chat.splice(0, context.chat.length, ...structuredClone(window.__recallOriginalChat.chat));
                        const root = document.createElement('div'); root.className = 'mes'; root.setAttribute('mesid', '0');
                        root.innerHTML = '<div class="mes_block"><div class="mes_text">请回忆钟楼里的约定</div></div>';
                        document.getElementById('chat').replaceChildren(root);
                    })()`);
                    await fireDecisionEvent('chat_id_changed');
                    await waitFor(`document.querySelector('#chat .mes[mesid="0"] [data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 1);
                    assert.deepEqual(await evaluate(`window.SillyTavern.getContext().chat[0].extra.engram_recall_receipt`),
                        await evaluate(`window.__recallOriginalChat.chat[0].extra.engram_recall_receipt`), '切回原对话仍保留原回执');
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                await assertFinalOnly();
                const applied = await assertAppliedPayload();
                assert.equal(applied[0].summary, receiptSummary, 'Agentic 回执展示事件摘要，理由仍独立保留');
                assert.equal(await evaluate('window.__decisionCalls'), 1, '展示决策不应增加模型调用');
                if (scenario.freshBuiltin) {
                    const userPrompt = await evaluate(`window.__decisionRequests[0].find(prompt => prompt.role === 'user').content`);
                    assert.equal((userPrompt.match(/<record /g) || []).length, 3, '新安装的内置模板应严格遵守目录数量');
                    assert.ok(userPrompt.includes('lookup_allowed="true"'), '实际内置模板支持补查时应正确启用协议');
                    assert.ok(await evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.promptTemplates.every(template => template.isBuiltIn)`), '新安装用例不能依赖自定义模板');
                }
                assert.equal(await evaluate(`window.SillyTavern.getContext().chat[0].mes`), '请回忆钟楼里的约定');
                assert.equal(await evaluate(`document.querySelector('#chat .mes_text').textContent`), '请回忆钟楼里的约定');
                await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"] summary').click()`);
                if (scenario.decisionNative || scenario.decisionRegexOnly) {
                    assert.equal(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"] summary').textContent`), '回忆录');
                    const formatting = await evaluate('window.__decisionDisplayCalls');
                    const decisionTag = new RegExp('^<recall_decision>(.*)</recall_decision>$', 's');
                    const formattedDecision = decisionTag.exec(formatting[0].text);
                    assert.ok(formattedDecision, '完整标签应交给用户的显示正则');
                    assert.deepEqual(JSON.parse(formattedDecision[1]).recalls, await readMain(), '显示正则只收到实际召回的总结文本');
                    if (scenario.decisionNative) {
                        assert.equal(formatting[0].option.message_id, 0);
                        assert.equal(formatting[0].isUser, true, '应沿用用户输入的正则作用范围');
                    } else {
                        assert.equal(formatting[0].source, 'user_input');
                        assert.equal(formatting[0].destination, 'display');
                        assert.equal(formatting[0].option.depth, 0);
                    }
                    assert.equal(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"]').tagName`), 'DIV', '已有折叠规则时不再增加外层折叠');
                    assert.ok(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"] .engram-recall-reason').textContent.includes('window.__decisionHtmlExecuted')`), '理由区域保留标签文字且不执行');
                }
                assert.equal((await readMain())[0].id, 'receipt-event');
                assert.equal(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"] .engram-recall-status').textContent`), 'Agentic 召回 · 已应用 · 1 条事件');
                assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"] > p').length`), 0, '不再额外显示重复的状态说明');
                assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"] > .engram-recall-status').length`), 1, '只显示一行状态');
                assert.equal(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"]').tagName`), 'DIV', '状态在折叠框外保持可见');
                assert.equal(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"] summary').textContent`), '回忆录', '显示正则不可用时也提供回忆录折叠框');
                assert.equal(await evaluate(`document.querySelectorAll('#chat img').length`), 0, '决策原文应转义展示');
                assert.equal(await evaluate('Boolean(window.__decisionHtmlExecuted)'), false);
                assert.ok(await evaluate(`Array.from(document.querySelectorAll('#chat .engram-recall-decision, #chat .engram-recall-list')).every(element => {
                    const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.left >= -1 && rect.right <= innerWidth + 1;
                })`), '决策展示在桌面和手机上均应完整显示');
                assert.ok(await evaluate(`(() => {
                    const receipt = document.querySelector('[data-testid="agentic-recall-receipt"]');
                    const card = receipt.getBoundingClientRect();
                    const parent = receipt.parentElement.getBoundingClientRect();
                    const style = getComputedStyle(receipt.parentElement);
                    const contentLeft = parent.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
                    return card.width <= 521 && Math.abs(card.left - contentLeft) <= 1;
                })()`), '召回回执应在消息内容区靠左排列');
                assert.equal(await evaluate(`getComputedStyle(document.querySelector('#chat .engram-recall-status')).textAlign`), 'left');
                assert.equal(await evaluate(`getComputedStyle(document.querySelector('#chat .engram-recall-decision summary')).textAlign`), 'left');
                assert.equal(await evaluate(`getComputedStyle(document.querySelector('#chat .engram-recall-list')).textAlign`), 'left', '自动换行列表仍应便于阅读');
                if (process.env.ENGRAM_BROWSER_SCREENSHOT_DIR) {
                    mkdirSync(resolve(process.env.ENGRAM_BROWSER_SCREENSHOT_DIR), { recursive: true });
                    const screenshot = await call('Page.captureScreenshot', { format: 'png' });
                    writeFileSync(join(resolve(process.env.ENGRAM_BROWSER_SCREENSHOT_DIR), `decision-${scenario.mobile ? 'mobile' : 'desktop'}-${scenario.decisionNative ? 'native' : scenario.decisionRegexOnly ? 'regex-only' : 'fallback'}.png`), Buffer.from(screenshot.data, 'base64'));
                }
                if (scenario.decisionNative) {
                    await evaluate(`window.__decisionReplacement = '<details><summary>回忆录1</summary><pre>$1</pre></details>'`);
                    await fireDecisionEvent('settings_updated');
                    assert.equal(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"] summary').textContent`), '回忆录1', '修改显示规则后应重新应用');
                    await evaluate(`window.__decisionFormatterThrows = true`);
                    await fireDecisionEvent('settings_updated');
                    assert.equal((await readMain())[0].id, 'receipt-event', '显示接口失败时仍保留实际行列表');
                    await evaluate(`window.__decisionFormatterThrows = false`);
                    await fireDecisionEvent('settings_updated');
                    assert.equal(await evaluate('window.__decisionCalls'), 1, '重新应用显示正则不应再次请求模型');
                }
                const extraCalls = scenario.receiptControls ? 3 : 0;
                if (scenario.receiptHistory) {
                    const readReceipts = () => evaluate(`new Promise((resolve, reject) => {
                        const request = indexedDB.open('EngramLogs');
                        request.onerror = () => reject(request.error);
                        request.onsuccess = () => {
                            const db = request.result;
                            const read = db.transaction('receipt').objectStore('receipt').getAll();
                            read.onsuccess = () => {db.close(); resolve(read.result.map(row => row.value)
                                .filter(row => row.chatId === window.SillyTavern.getContext().chatId));};
                            read.onerror = () => {db.close(); reject(read.error);};
                        };
                    })`);
                    for (let attempt = 0; attempt < 50 && (await readReceipts()).length !== 1; attempt++) {await pause(100);}
                    const saved = await readReceipts();
                    assert.equal(saved.length, 1, '真实召回结束后应保存回执');
                    assert.equal(saved[0].status, 'applied');
                    await waitFor(`window.__savedReceiptChat?.[0]?.extra?.engram_recall_receipt?.receipt?.status === 'applied'`);
                    assert.equal(await evaluate(`window.__savedReceiptChat[0].mes`), '请回忆钟楼里的约定', '服务器消息正文不混入召回原文');
                    const reloadReceipt = async () => {
                        await evaluate(`(() => {
                            const context = window.SillyTavern.getContext();
                            sessionStorage.setItem('engram-receipt-fixture-' + window.__browserRun,
                                JSON.stringify({ chatId: context.chatId, chat: context.chat,
                                    enabled: context.extensionSettings.engram.apiSettings.recallConfig.showRecallReceipt !== false,
                                    width: context.extensionSettings.engram.apiSettings.recallConfig.recallReceiptWidth }));
                            window.__beforeReceiptReload = true;
                        })()`);
                        await call('Page.reload', { ignoreCache: true });
                        await waitFor(`document.readyState === 'complete' && window.__beforeReceiptReload !== true && window.__browserRun === ${JSON.stringify(run)}`);
                        await assertEntrances();
                    };
                    if (scenario.receiptWidth) {
                        // 模拟未更新的固定宽度样式及宿主样式，仍应支持用户调整。
                        await evaluate(`(() => {
                            const style = document.createElement('style');
                            style.textContent = '#chat .engram-recall-decision { width: min(100%, 520px) !important; min-width: 520px !important; max-width: 520px !important; }';
                            document.head.append(style);
                        })()`);
                        await evaluate(`(() => {
                            window.__receiptWidthEvents = [];
                            const handle = document.querySelector('.engram-recall-resize-handle');
                            for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) {
                                handle.addEventListener(type, event => window.__receiptWidthEvents.push({ type,
                                    x: event.clientX, button: event.button, primary: event.isPrimary,
                                    width: handle.parentElement.getBoundingClientRect().width,
                                    connected: handle.isConnected, capture: handle.hasPointerCapture(event.pointerId),
                                    setting: window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.recallReceiptWidth }));
                            }
                        })()`);
                        const panelWidth = () => evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"]').getBoundingClientRect().width`);
                        const savedWidth = () => evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.recallReceiptWidth`);
                        const start = await evaluate(`(() => {
                            const handle = document.querySelector('.engram-recall-resize-handle').getBoundingClientRect();
                            return { x: handle.left + handle.width / 2, y: handle.top + handle.height / 2 };
                        })()`);
                        const originalWidth = await panelWidth();
                        const delta = scenario.mobile ? -60 : 130;
                        if (scenario.mobile) {
                            await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...start, id: 1 }] });
                            await call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + delta, y: start.y, id: 1 }] });
                            await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                        } else {
                            await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...start });
                            await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', clickCount: 1 });
                            await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x + delta, y: start.y, button: 'left', buttons: 1 });
                            await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: start.x + delta, y: start.y, button: 'left', clickCount: 1 });
                        }
                        await waitFor(`Math.abs(window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.recallReceiptWidth - ${Math.round(originalWidth + delta)}) <= 1`);
                        assert.ok(Math.abs(await panelWidth() - originalWidth - delta) <= 1, '拖动应立即调整宽度');
                        assert.equal(await evaluate('window.__decisionCalls'), 1, '调整宽度不能额外调用模型');
                        await reloadReceipt();
                        await waitFor(`!!document.querySelector('[data-testid="agentic-recall-receipt"]')`);
                        assert.ok(Math.abs(await panelWidth() - originalWidth - delta) <= 1, '刷新后恢复调整的宽度');
                        assert.equal(await evaluate('window.__decisionCalls'), 0);
                        await evaluate(`document.querySelector('.engram-recall-resize-handle').focus()`);
                        await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
                        await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
                        assert.ok(Math.abs(await savedWidth() - Math.round(originalWidth + delta - 10)) <= 1, '方向键微调应保存');
                        await evaluate(`document.querySelector('.engram-recall-resize-handle').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
                        assert.equal(await savedWidth(), 520, '双击恢复默认宽度');
                        await evaluate(`document.getElementById('engram-drawer-icon').click()`);
                        await waitFor(`!!document.querySelector('button[title="关闭扩展"]')`);
                        await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '数据处理').click()`);
                        await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '召回配置')`);
                        await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '召回配置').click()`);
                        await waitFor(`!!document.querySelector('[data-testid="recall-receipt-width-setting"] input')`);
                        assert.equal(await evaluate(`document.querySelector('[data-testid="recall-receipt-width-setting"] input').value`), '520', '配置界面必须显示双击恢复后的最新宽度');
                        await evaluate(`document.querySelector('[data-testid="recall-receipt-width-setting"]').scrollIntoView({ block: 'center' })`);
                        assert.ok(await evaluate(`(() => {
                            const field = document.querySelector('[data-testid="recall-receipt-width-setting"]');
                            const input = field.querySelector('input');
                            const rect = input.getBoundingClientRect();
                            return field.textContent.includes('召回面板宽度') && getComputedStyle(field).display !== 'none'
                                && getComputedStyle(input).visibility === 'visible' && rect.width > 0 && rect.height > 0;
                        })()`), '宽度设置的标签和输入框必须实际可见');
                        if (process.env.ENGRAM_BROWSER_SCREENSHOT_DIR) {
                            mkdirSync(resolve(process.env.ENGRAM_BROWSER_SCREENSHOT_DIR), { recursive: true });
                            const screenshot = await call('Page.captureScreenshot', { format: 'png' });
                            writeFileSync(join(resolve(process.env.ENGRAM_BROWSER_SCREENSHOT_DIR), `width-setting-${scenario.mobile ? 'mobile' : 'desktop'}.png`), Buffer.from(screenshot.data, 'base64'));
                        }
                        await evaluate(`(() => {
                            const input = document.querySelector('[data-testid="recall-receipt-width-setting"] input');
                            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '300');
                            input.dispatchEvent(new Event('input', { bubbles: true }));
                        })()`);
                        await waitFor(`Math.abs(document.querySelector('[data-testid="agentic-recall-receipt"]').getBoundingClientRect().width - 300) <= 1`);
                        await waitFor(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.recallReceiptWidth === 300`);
                        await evaluate(`(() => {
                            const input = document.querySelector('[data-testid="recall-receipt-width-setting"] input');
                            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '700');
                            input.dispatchEvent(new Event('input', { bubbles: true }));
                            input.dispatchEvent(new Event('change', { bubbles: true }));
                        })()`);
                        await evaluate(`document.querySelector('button[title="关闭扩展"]').click()`);
                        await waitFor(`!document.getElementById('engram-panel-root') && window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.recallReceiptWidth === 700`);
                        assert.ok(await panelWidth() <= 701, '设置输入应生效且受消息区域约束');
                        await reloadReceipt();
                        await waitFor(`!!document.querySelector('[data-testid="agentic-recall-receipt"]')`);
                        assert.equal(await savedWidth(), 700);
                        assert.ok(await evaluate(`(() => {
                            const rect = document.querySelector('[data-testid="agentic-recall-receipt"]').getBoundingClientRect();
                            return rect.left >= -1 && rect.right <= innerWidth + 1;
                        })()`), '较窄屏幕自动收窄，不能横向溢出');
                    }
                    // 清除本地回执表后重新加载服务器聊天，模拟换用没有本地副本的设备。
                    await evaluate(`window.SillyTavern.getContext().chat = JSON.parse(JSON.stringify(window.__savedReceiptChat))`);
                    await evaluate(`new Promise((resolve, reject) => {
                        const request = indexedDB.open('EngramLogs');
                        request.onerror = () => reject(request.error);
                        request.onsuccess = () => {
                            const db = request.result;
                            const transaction = db.transaction('receipt', 'readwrite');
                            transaction.objectStore('receipt').clear();
                            transaction.oncomplete = () => {db.close(); resolve();};
                            transaction.onerror = () => {db.close(); reject(transaction.error);};
                        };
                    })`);
                    assert.deepEqual(await readReceipts(), [], '换设备前模拟空的本地回执库');
                    await reloadReceipt();
                    await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                    assert.equal(await evaluate('window.__decisionCalls'), 0, '没有本地副本时从聊天恢复不能重新调用模型');
                    assert.equal(await evaluate(`document.querySelector('.engram-recall-status').textContent`), 'Agentic 召回 · 已应用 · 1 条事件');
                    assert.equal(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"] summary').textContent`), '回忆录');
                    assert.equal((await readMain())[0].id, 'receipt-event');
                    assert.equal(await evaluate(`window.SillyTavern.getContext().chat[0].mes`), '请回忆钟楼里的约定');
                    await evaluate(`window.__originalReceiptChatId = window.SillyTavern.getContext().chatId;
                        window.SillyTavern.getContext().chatId += '-other'`);
                    await fireDecisionEvent('chat_id_changed');
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0, '相同问题不能显示到其他聊天');
                    await evaluate(`window.SillyTavern.getContext().chatId = window.__originalReceiptChatId;
                        window.SillyTavern.getContext().chat = structuredClone(window.SillyTavern.getContext().chat)`);
                    await fireDecisionEvent('chat_id_changed');
                    await waitFor(`!!document.querySelector('[data-testid="agentic-recall-receipt"]')`);
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 1, '换成新消息对象也应正确恢复且不重复');
                    await evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.showRecallReceipt = false`);
                    await fireDecisionEvent('settings_updated');
                    await reloadReceipt();
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0, '关闭展示后刷新仍保持隐藏');
                    await evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.showRecallReceipt = true`);
                    await fireDecisionEvent('settings_updated');
                    await waitFor(`!!document.querySelector('[data-testid="agentic-recall-receipt"]')`);
                    assert.equal(await evaluate('window.__decisionCalls'), 0, '重新开启展示不调用模型');
                    await evaluate(`window.SillyTavern.getContext().chat[0].mes = '已编辑的问题';
                        document.querySelector('#chat .mes_text').textContent = '已编辑的问题'`);
                    await fireDecisionEvent('message_edited', [0]);
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0, '编辑后撤下旧回执');
                    for (let attempt = 0; attempt < 50 && (await readReceipts()).length; attempt++) {await pause(100);}
                    assert.deepEqual(await readReceipts(), [], '编辑后应清除旧回执的持久化记录');
                    await reloadReceipt();
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0, '编辑后刷新不能恢复旧回执');
                    await evaluate(`window.SillyTavern.getContext().chat[0].mes = '请回忆钟楼里的约定'`);
                    await fireDecisionEvent('message_updated', [0]);
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0, '改回原文也不能复活旧处理结果');
                    await makeQuestion('重新处理后检查删除', raw);
                    await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'applied'`);
                    for (let attempt = 0; attempt < 50 && (await readReceipts()).length !== 1; attempt++) {await pause(100);}
                    assert.equal((await readReceipts()).length, 1);
                    await evaluate(`window.SillyTavern.getContext().chat = []; document.getElementById('chat').replaceChildren()`);
                    await fireDecisionEvent('message_deleted', [0]);
                    for (let attempt = 0; attempt < 50 && (await readReceipts()).length; attempt++) {await pause(100);}
                    assert.deepEqual(await readReceipts(), [], '删除消息应清除对应回执');
                    await reloadReceipt();
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0, '删除后刷新不能恢复旧回执');
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                if (scenario.receiptControls) {
                    const openControls = async () => {
                        await evaluate(`document.getElementById('engram-drawer-icon').click()`);
                        await waitFor(`!!document.querySelector('button[title="关闭扩展"]')`);
                        await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '数据处理').click()`);
                        await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '召回配置')`);
                        await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '召回配置').click()`);
                        await waitFor(`!!document.getElementById('engram-recall-receipt-toggle')`);
                    };
                    const closeControls = async () => {
                        await evaluate(`document.querySelector('button[title="关闭扩展"]').click()`);
                        await waitFor(`!document.getElementById('engram-panel-root')`);
                    };
                    await evaluate(`window.__receiptOriginalMessage = window.SillyTavern.getContext().chat[0]`);
                    await openControls();
                    assert.equal(await evaluate(`document.getElementById('engram-recall-receipt-toggle').getAttribute('aria-checked')`), 'true', '旧配置缺省应保持开启');
                    await evaluate(`document.getElementById('engram-recall-receipt-toggle').click()`);
                    await waitFor(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.showRecallReceipt === false && !document.querySelector('[data-testid="agentic-recall-receipt"]')`);
                    assert.ok(await evaluate(`(() => { const config = window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig;
                        return config.enabled && config.useAgenticRAG && config.usePreprocessing && config.useKeywordRecall; })()`), '展示开关不能修改实际召回策略');
                    await closeControls();
                    await fireDecisionEvent('user_message_rendered', [0]);
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0, '关闭后消息重绘不能恢复展示');
                    await pause(1100);
                    await makeQuestion('隐藏展示仍然执行召回', '<recall_decision>{"recalls":[]}</recall_decision>');
                    assert.equal(await evaluate('window.__decisionCalls'), 4, '关闭展示仍应正常召回，空决策和关键词零命中分别复查一次');
                    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0, '关闭期间不生成回执卡片');
                    assert.equal(await evaluate(`window.SillyTavern.getContext().chat[0].mes`), '隐藏展示仍然执行召回');
                    await evaluate(`(() => {
                        window.SillyTavern.getContext().chat = [window.__receiptOriginalMessage];
                        document.querySelector('#chat .mes_text').textContent = window.__receiptOriginalMessage.mes;
                    })()`);
                    await openControls();
                    assert.equal(await evaluate(`document.getElementById('engram-recall-receipt-toggle').getAttribute('aria-checked')`), 'false', '开关状态应保存');
                    await evaluate(`document.getElementById('engram-recall-receipt-toggle').click()`);
                    await waitFor(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.showRecallReceipt === true && !!document.querySelector('[data-testid="agentic-recall-receipt"]')`);
                    assert.equal(await evaluate('window.__decisionCalls'), 4, '恢复展示不能再次调用模型');
                    await closeControls();
                }
                await evaluate(`document.querySelector('#chat .mes_block').innerHTML = '<div class="mes_text">请回忆钟楼里的约定</div>'`);
                await fireDecisionEvent('user_message_rendered', [0]);
                assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 1, '重绘后应恢复回执且不重复');
                assert.equal(await evaluate('window.__decisionCalls'), 1 + extraCalls);
                await fireDecisionEvent('message_edited', [0]);
                assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0, '编辑消息后应撤下旧回执');
                await pause(1100);
                if (scenario.freshBuiltin) {
                    await evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.agenticIndex.mode = 'full'`);
                }
                await makeQuestion('本轮不需要旧记忆', '<recall_decision>{"recalls":[]}</recall_decision>');
                await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'fallback'`);
                assert.ok(await evaluate(`document.querySelector('[data-testid="agentic-recall-receipt"] .engram-recall-status').title.includes('关键词兜底')`));
                assert.equal(await evaluate('window.__decisionCalls'), 4 + extraCalls, '空决策和关键词零命中分别追加一次复查');
                assert.ok(await evaluate(`window.__decisionRequests.at(-1).find(prompt => prompt.role === 'user').content.includes('关键词兜底后的唯一一次复查')`));
                if (scenario.freshBuiltin) {
                    const userPrompt = await evaluate(`window.__decisionRequests[1].find(prompt => prompt.role === 'user').content`);
                    assert.equal((userPrompt.match(/<record /g) || []).length, 41, '只有手动完整模式才提供全部目录');
                    assert.ok(userPrompt.includes('lookup_allowed="false"'));
                    await evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.agenticIndex.mode = 'adaptive'`);
                }
                await pause(1100);
                await makeQuestion('本轮决策中的 ID 不存在', '<recall_decision>{"recalls":[{"id":"missing-event","score":0.9}]}</recall_decision>');
                await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'fallback'`);
                await pause(1100);
                await makeQuestion('本轮决策格式错误', '<recall_decision>{"recalls":"invalid"}</recall_decision>');
                await waitFor(`document.querySelector('[data-testid="agentic-recall-receipt"]')?.dataset.status === 'fallback'`);
                assert.equal(await evaluate('window.__decisionCalls'), 8 + extraCalls, '无效 ID 和无效格式的关键词零命中也各复查一次');
                await pause(1100);
                await evaluate(`(() => {
                    const context = window.SillyTavern.getContext();
                    context.chat = [{ name: 'Character', is_user: false, mes: '已有助手消息' }];
                    window.__decisionOutput = '<recall_decision>{"recalls":[]}</recall_decision>';
                    const textarea = document.createElement('textarea'); textarea.id = 'send_textarea';
                    textarea.value = '尚未入列的用户问题'; document.body.append(textarea);
                })()`);
                await fireDecisionEvent('GENERATION_AFTER_COMMANDS', ['normal', { automatic_trigger: false }, false]);
                assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0, '尚未入列时不能把决策显示到旧消息');
                await evaluate(`(() => {
                    window.SillyTavern.getContext().chat.push({ name: 'User', is_user: true, mes: '尚未入列的用户问题' });
                    const root = document.createElement('div'); root.className = 'mes'; root.setAttribute('mesid', '1');
                    root.innerHTML = '<div class="mes_block"><div class="mes_text">尚未入列的用户问题</div></div>';
                    document.getElementById('chat').append(root); document.getElementById('send_textarea').remove();
                })()`);
                await fireDecisionEvent('user_message_rendered', [1]);
                await waitFor(`document.querySelector('#chat .mes[mesid="1"] [data-testid="agentic-recall-receipt"]')?.dataset.status === 'fallback'`);
                assert.equal(await evaluate('window.__decisionCalls'), 11 + extraCalls, '待显示回执绑定到新消息时不应再次调用模型');
                await pause(1100);
                await evaluate(`(() => {
                    const context = window.SillyTavern.getContext();
                    context.chat = [{ name: 'User', is_user: true, mes: '等待中的旧问题' }];
                    window.__holdDecision = true;
                    window.__oldDecisionRun = (async () => {
                        for (const handler of window.__hostHandlers.get('GENERATION_AFTER_COMMANDS') || []) {
                            await handler('normal', { automatic_trigger: false }, false);
                        }
                    })();
                })()`);
                await waitFor(`typeof window.__releaseDecision === 'function'`);
                await evaluate(`window.SillyTavern.getContext().chatId += '-new'`);
                await fireDecisionEvent('chat_id_changed');
                await evaluate(`window.__releaseDecision('<recall_decision>{"recalls":[]}</recall_decision>'); window.__oldDecisionRun`);
                assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agentic-recall-receipt"]').length`), 0, '旧请求不能在切换后的聊天展示成功回执');
                assert.deepEqual(await evaluate('window.__errors'), []);
            }
            if (scenario.benchmark) {
                await waitFor(`!!document.querySelector('[data-testid="recall-benchmark-disabled"]')`);
                const temporaryDatabases = () => evaluate(`indexedDB.databases().then(items => items.filter(item => item.name.startsWith('EngramBenchmark_')).map(item => item.name))`);
                assert.deepEqual(await temporaryDatabases(), [], '默认关闭时不应创建测试数据库');
                assert.equal(await evaluate(`document.getElementById('engram-recall-benchmark-toggle').getAttribute('aria-checked')`), 'false');
                await evaluate(`document.getElementById('engram-recall-benchmark-toggle').click()`);
                await waitFor(`!!document.querySelector('[aria-label="测试记忆规模"]')`);
                assert.deepEqual(await temporaryDatabases(), [], '打开开关不应自动开始测试');
                await evaluate(`(() => {
                    const field = document.querySelector('[aria-label="重复查询次数"]');
                    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(field, '1');
                    field.dispatchEvent(new Event('change', { bubbles: true }));
                })()`);
                const clickBenchmark = label => evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
                await clickBenchmark('开始基准测试');
                await waitFor(`!!document.querySelector('[data-testid="recall-benchmark-result"]')`, 200);
                assert.deepEqual(await temporaryDatabases(), [], '测试完成后应清理测试数据库');
                assert.ok(await evaluate(`document.body.innerText.includes('1,000 条记忆') && document.body.innerText.includes('14 个标注问题') && document.body.innerText.includes('Recall@10')`));
                await clickBenchmark('设为对比基线');
                const report = await evaluate(`JSON.parse(localStorage.getItem('engram-recall-benchmark-baseline'))`);
                assert.equal(report.options.count, 1000); assert.equal(report.options.repetitions, 1);
                assert.equal(report.engine, 'keyword-index-1'); assert.ok(report.timings.indexBuildMs >= 0);
                assert.ok(report.queries.find(query => query.id === 'summary').candidateCount < 100);
                if (scenario.benchmarkHistory) {
                    const saved = await evaluate(`JSON.parse(localStorage.getItem('engram-recall-benchmark-last-report'))`);
                    assert.deepEqual(saved, report, '成功报告自动保存，与对比基线互不影响');
                    for (const [label, value, key] of [['测试记忆规模', '10000', 'count'], ['重复查询次数', '2', 'repetitions'],
                        ['测试 TopK', '7', 'topK'], ['测试相关性阈值', '0.25', 'minScore']]) {
                        await evaluate(`(() => {
                            const field = document.querySelector('[aria-label="' + ${JSON.stringify(label)} + '"]');
                            const prototype = field.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
                            Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, ${JSON.stringify(value)});
                            field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
                        })()`);
                        await waitFor(`JSON.parse(localStorage.getItem('engram-recall-benchmark-options'))?.[${JSON.stringify(key)}] === ${Number(value)}`);
                    }
                    await waitFor(`JSON.parse(localStorage.getItem('engram-recall-benchmark-options'))?.topK === 7`);
                    await evaluate('window.__beforeBenchmarkReload = true');
                    await call('Page.reload', { ignoreCache: true });
                    await waitFor(`document.readyState === 'complete' && window.__beforeBenchmarkReload !== true && window.__browserRun === ${JSON.stringify(run)}`);
                    await assertEntrances();
                    await evaluate(`document.getElementById('engram-drawer-icon').click()`);
                    await waitFor(`!!document.querySelector('[data-testid="recall-benchmark-result"]')`);
                    assert.equal(await evaluate(`document.querySelector('[aria-label="测试记忆规模"]').value`), '10000');
                    assert.equal(await evaluate(`document.querySelector('[aria-label="重复查询次数"]').value`), '2');
                    assert.equal(await evaluate(`document.querySelector('[aria-label="测试 TopK"]').value`), '7');
                    assert.equal(await evaluate(`document.querySelector('[aria-label="测试相关性阈值"]').value`), '0.25');
                    assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('engram-recall-benchmark-last-report'))`), saved);
                    assert.deepEqual(await temporaryDatabases(), [], '恢复结果不自动生成数据或运行测试');
                    await clickBenchmark('开始基准测试');
                    await waitFor(`!!document.querySelector('[aria-label="基准测试进度"]')`);
                    await clickBenchmark('停止测试');
                    await waitFor(`document.body.innerText.includes('测试已停止')`);
                    assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('engram-recall-benchmark-last-report'))`), saved, '停止不覆盖上次成功报告');
                    await evaluate(`document.getElementById('engram-recall-benchmark-toggle').click()`);
                    await waitFor(`!!document.querySelector('[data-testid="recall-benchmark-disabled"]')`);
                    await evaluate(`document.getElementById('engram-recall-benchmark-toggle').click()`);
                    await waitFor(`!!document.querySelector('[data-testid="recall-benchmark-result"]')`);
                    assert.deepEqual(await temporaryDatabases(), []);
                    assert.deepEqual(await evaluate('window.__errors'), []);
                    console.log(`PASS ${scenario.name}`);
                    continue;
                }
                assert.ok(await evaluate(`document.body.innerText.includes('倒排索引构建耗时')`));
                assert.ok(report.accuracy.recallAtK > 0.8); assert.equal(report.accuracy.rejection, 1);
                assert.ok(await evaluate(`Array.from(document.querySelectorAll('[data-testid="recall-benchmark-panel"] select, [data-testid="recall-benchmark-panel"] input')).every(field => {
                    const rect = field.getBoundingClientRect(); return rect.width > 0 && rect.left >= -1 && rect.right <= innerWidth + 1;
                })`), '基准测试字段不得超出屏幕宽度');
                if (!scenario.mobile) {
                    const downloadCount = downloads.length;
                    await clickBenchmark('导出测试结果');
                    for (let attempt = 0; attempt < 50; attempt++) {
                        const download = downloads[downloadCount];
                        if (download && existsSync(join(downloadDirectory, download.suggestedFilename))) {break;}
                        await pause(100);
                    }
                    const downloaded = downloads[downloadCount];
                    assert.ok(downloaded, '应导出基准测试 JSON');
                    const savedReport = JSON.parse(readFileSync(join(downloadDirectory, downloaded.suggestedFilename), 'utf8'));
                    assert.equal(savedReport.dataset, report.dataset); assert.equal(savedReport.queries.length, 14);
                }
                await clickBenchmark('开始基准测试');
                await waitFor(`!!document.querySelector('[aria-label="基准测试进度"]')`);
                if (scenario.mobile) {
                    await evaluate(`(() => {
                        window.__benchmarkAborts = 0;
                        const abort = AbortController.prototype.abort;
                        AbortController.prototype.abort = function (...args) {window.__benchmarkAborts++; return abort.apply(this, args);};
                    })()`);
                    await clickBenchmark('运行日志');
                    await waitFor(`!document.querySelector('[data-testid="recall-benchmark-panel"]')`);
                    await waitFor(`window.__benchmarkAborts > 0`);
                    // 创建和删除都是异步操作，等待连续为空，避免尚未完成的 open 暂未出现在列表中。
                    let emptyChecks = 0;
                    for (let attempt = 0; attempt < 50 && emptyChecks < 3; attempt++) {
                        emptyChecks = (await temporaryDatabases()).length ? 0 : emptyChecks + 1;
                        await pause(100);
                    }
                    assert.equal(emptyChecks, 3, '离页后临时数据库应稳定清理完成');
                    assert.deepEqual(await temporaryDatabases(), [], '离页后应停止并清理临时数据库');
                    await clickBenchmark('召回基准测试');
                    await waitFor(`!!document.querySelector('[aria-label="测试记忆规模"]')`);
                    assert.equal(await evaluate(`document.getElementById('engram-recall-benchmark-toggle').getAttribute('aria-checked')`), 'true', '开关应在当前浏览器保留');
                } else {
                    await clickBenchmark('停止测试');
                    await waitFor(`document.body.innerText.includes('测试已停止，临时数据已清理。')`);
                    assert.deepEqual(await temporaryDatabases(), []);
                }
                await evaluate(`document.getElementById('engram-recall-benchmark-toggle').click()`);
                await waitFor(`!!document.querySelector('[data-testid="recall-benchmark-disabled"]')`);
                assert.equal(await evaluate(`localStorage.getItem('engram-recall-benchmark-enabled')`), 'false');
                assert.deepEqual(await evaluate('window.__errors'), [], '基准测试不得产生未处理异常');
            }
            if (scenario.featureGuide) {
                await waitFor(`document.getElementById('engram-docs-content')?.textContent.includes('四项功能共存推荐配置')`);
                const rows = await evaluate(`Array.from(document.querySelectorAll('#engram-docs-content table tbody tr')).map(row => Array.from(row.cells).map(cell => cell.textContent.trim()))`);
                const labels = rows.map(row => row[0]);
                for (const label of ['初筛数量 (Top-K)', '相似度阈值', '关键词事件候选', '实体候选', '补充一层关联实体', '每个实体的关联上限', '关联实体总上限', '最终预算开关', '最终事件上限', '最终实体上限', '召回 Token 预算', '最终相关性阈值', '剧情时间与事项状态开关', '状态事项展示上限', 'Agentic 完整目录模式', 'Agentic 目录记录上限', 'Agentic 目录 Token 预算', '允许一次显式补查', '恢复默认参数', '工作记忆', '短期记忆', '强化系数', '衰减速率', '切换阈值', 'Rerank 门控', '最大阻尼', 'Sigmoid 温度', '厌倦阈值', '厌倦惩罚', '新人红利']) {
                    assert.ok(labels.includes(label), `功能指南缺少参数：${label}`);
                }
                assert.deepEqual(rows.find(row => row[0] === '工作记忆').slice(1, 3), ['10', '20']);
                assert.deepEqual(rows.find(row => row[0] === '强化系数').slice(1, 3), ['0.2', '0.1']);
                const combination = await evaluate(`(() => {
                    return Array.from(document.querySelectorAll('#engram-docs-content .guide-recommendations tbody tr')).map(row => Array.from(row.cells).map(cell => cell.textContent.trim()));
                })()`);
                assert.equal(combination.find(row => row[0] === '工作记忆 / 短期记忆')[1], '20 / 35');
                assert.equal(combination.find(row => row[0] === '最终事件 / 最终实体')[1], '12 / 8');
                assert.equal(combination.find(row => row[0] === '召回 Token 预算 / 最终相关性阈值')[1], '4000 / 0.3');
                assert.ok(combination.every(row => row[2].length > 0), '每项推荐都需要设置目的');
                assert.equal(await evaluate(`Array.from(document.querySelectorAll('#engram-docs-content table')).every(table => {
                    const rect = table.getBoundingClientRect(); return rect.left >= -1 && rect.right <= innerWidth + 1;
                })`), true, '桌面及窄屏指南表格不能超出视口');
                assert.ok(await evaluate(`parseFloat(getComputedStyle(document.querySelector('#engram-docs-content h1')).fontSize) >= 24`), '文档标题应有清晰的字号层级');
                assert.ok(await evaluate(`parseFloat(getComputedStyle(document.querySelector('#engram-docs-content h2')).marginTop) >= 24`), '章节之间应保留阅读间距');
                assert.ok(await evaluate(`Array.from(document.querySelectorAll('#engram-docs-content tbody td')).every(cell => {
                    const rect = cell.getBoundingClientRect();
                    return cell.dataset.label && rect.width > 0 && rect.left >= -1 && rect.right <= innerWidth + 1;
                })`), '每个参数单元格应完整显示，并具备窄屏列名');
                assert.equal(await evaluate(`getComputedStyle(document.querySelector('#engram-docs-content tbody tr')).display`), scenario.mobile ? 'grid' : 'table-row', '窄屏应改为逐项卡片，桌面保持表格');
                const captureGuide = async label => {
                    if (!process.env.ENGRAM_BROWSER_SCREENSHOT_DIR) {return;}
                    const directory = resolve(process.env.ENGRAM_BROWSER_SCREENSHOT_DIR);
                    mkdirSync(directory, { recursive: true });
                    const screenshot = await call('Page.captureScreenshot', { format: 'png' });
                    const variant = scenario.query.includes('host-doc-styles') ? `host-${scenario.width || 390}` : 'default';
                    writeFileSync(join(directory, `guide-${scenario.mobile ? 'mobile' : 'desktop'}-${variant}-${label}.png`), Buffer.from(screenshot.data, 'base64'));
                };
                await captureGuide('overview');
                const textOverflow = await evaluate(`(() => {
                    const failures = [];
                    for (const block of document.querySelectorAll('#engram-docs-content p, #engram-docs-content li, #engram-docs-content th, #engram-docs-content td')) {
                        const bounds = block.getBoundingClientRect();
                        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
                        let node;
                        while ((node = walker.nextNode())) {
                            if (!node.textContent.trim()) {continue;}
                            const range = document.createRange();
                            range.selectNodeContents(node);
                            if (Array.from(range.getClientRects()).some(rect => rect.left < bounds.left - 2 || rect.right > bounds.right + 2 || rect.top < bounds.top - 2 || rect.bottom > bounds.bottom + 2)) {
                                failures.push({ tag: block.tagName, text: node.textContent.trim().slice(0, 50) });
                                break;
                            }
                        }
                    }
                    return failures.slice(0, 8);
                })()`);
                assert.deepEqual(textOverflow, [], '正文、列表及表格中的实际文字不得越出各自边界或进入目录');
                assert.ok(await evaluate(`Array.from(document.querySelectorAll('#engram-docs-content ul, #engram-docs-content ol')).every(list => getComputedStyle(list).display === 'block')`), '文档列表应纵向排列，避免与相邻卡片重叠');
                const navigateGuide = title => evaluate(`Array.from(document.querySelectorAll('nav[aria-label="本页章节"] a')).find(link => link.textContent.trim() === ${JSON.stringify(title)}).click()`);
                await navigateGuide('类脑召回参数详解');
                const navigation = await evaluate(`(() => {
                    const heading = Array.from(document.querySelectorAll('#engram-docs-content h2')).find(element => element.textContent === '类脑召回参数详解');
                    const scroll = document.querySelector('#engram-layout-root main > div');
                    return { top: scroll.scrollTop, headingTop: heading.getBoundingClientRect().top, scrollTop: scroll.getBoundingClientRect().top,
                        height: scroll.clientHeight, totalHeight: scroll.scrollHeight, offset: getComputedStyle(heading).scrollMarginTop };
                })()`);
                await captureGuide('brain');
                assert.ok(navigation.top > 0 && Math.abs(navigation.headingTop - navigation.scrollTop - 24) <= 2, `点击目录应在文档内容区定位到对应章节：${JSON.stringify(navigation)}`);
                await navigateGuide('召回参数详解与推荐值');
                await captureGuide('parameters');
                if (process.env.ENGRAM_BROWSER_SCREENSHOT_DIR) {
                    await evaluate(`(() => { const scroll = document.querySelector('#engram-layout-root main > div');
                        scroll.scrollTo({ top: scroll.scrollTop - 240, behavior: 'instant' }); })()`);
                    await captureGuide('before-parameters');
                }
                await evaluate(`(() => { const field = document.querySelector('input[placeholder="搜索文档..."]');
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '共存');
                    field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
                await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '功能指南') && !Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '项目介绍')`);
                await evaluate(`(() => { const field = document.querySelector('input[placeholder="搜索文档..."]');
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '');
                    field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
                await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '项目介绍')`);
                await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '项目介绍').click()`);
                await waitFor(`!!document.querySelector('nav[aria-label="本页章节"] a[href^="#engram-doc-intro-"]')`);
                assert.equal(await evaluate(`document.querySelector('#engram-layout-root main > div').scrollTop`), 0, '切换文档后应回到顶部');
                assert.ok(await evaluate(`!document.querySelector('nav[aria-label="本页章节"] a[href^="#engram-doc-features-"]')`), '切换文档后应更新章节目录');
                await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '云端部署').click()`);
                await waitFor(`!!document.querySelector('#engram-docs-content pre code')`);
                assert.ok(await evaluate(`Array.from(document.querySelectorAll('#engram-docs-content pre code')).every(code => {
                    return getComputedStyle(code).whiteSpace === 'pre' && code.textContent.includes(String.fromCharCode(10));
                })`), '重置正文换行时应保留代码块的原始换行和缩进');
                assert.ok(await evaluate(`Array.from(document.querySelectorAll('#engram-docs-content pre')).every(pre => {
                    const rect = pre.getBoundingClientRect(); return rect.left >= -1 && rect.right <= innerWidth + 1;
                })`), '长代码块应在自身范围内滚动，不得超出页面');
                assert.deepEqual(await evaluate('window.__errors'), []);
            }
            if (scenario.recallControls) {
                await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '召回配置')`);
                await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '召回配置').click()`);
                await waitFor(`!!document.getElementById('engram-final-recall-budget-toggle')`);
                const setNumber = (label, value) => evaluate(`(() => {
                    const field = Array.from(document.querySelectorAll('label')).find(label => label.textContent.trim() === ${JSON.stringify(label)}).parentElement.querySelector('input');
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(String(value))});
                    field.dispatchEvent(new Event('input', { bubbles: true }));
                })()`);
                assert.equal(await evaluate(`document.getElementById('engram-final-recall-budget-toggle').getAttribute('aria-checked')`), 'true');
                assert.equal(await evaluate(`document.querySelector('[data-testid="engram-vector-recall-parameters"] input').matches(':disabled')`), true);
                await evaluate(`document.getElementById('engram-vector-recall-toggle').click()`);
                await waitFor(`!document.querySelector('[data-testid="engram-vector-recall-parameters"] input').matches(':disabled')`);
                assert.equal(await evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.embeddingConfig?.enabled ?? false`), false, '关闭自动嵌入仍可配置已有向量的检索');
                await setNumber('初筛数量 (Top-K)', 31);
                await evaluate(`document.getElementById('engram-vector-recall-toggle').click()`);
                await waitFor(`document.querySelector('[data-testid="engram-vector-recall-parameters"] input').matches(':disabled')`);
                assert.equal(await evaluate(`Number(document.querySelector('[data-testid="engram-vector-recall-parameters"] input').value)`), 31, '关闭向量检索保留已设置的 TopK');
                await setNumber('最终事件上限', 3);
                await evaluate(`document.getElementById('engram-final-recall-budget-toggle').click()`);
                await waitFor(`!Array.from(document.querySelectorAll('label')).some(label => label.textContent.trim() === '最终事件上限')`);
                await evaluate(`document.getElementById('engram-brain-recall-toggle').click()`);
                await waitFor(`Array.from(document.querySelectorAll('label')).some(label => label.textContent.trim() === '工作记忆')`);
                for (const [label, value] of [['工作记忆', 6], ['短期记忆', 20], ['强化系数', 0.5], ['最大阻尼', 1], ['Sigmoid 温度', 5]]) {await setNumber(label, value);}
                await evaluate(`document.querySelector('button[aria-label="恢复类脑默认参数"]').click()`);
                const values = await evaluate(`Object.fromEntries(['工作记忆', '短期记忆', '强化系数', '最大阻尼', 'Sigmoid 温度'].map(name => [name, Number(Array.from(document.querySelectorAll('label')).find(label => label.textContent.trim() === name).parentElement.querySelector('input').value)]))`);
                assert.deepEqual(values, { '工作记忆': 10, '短期记忆': 35, '强化系数': 0.2, '最大阻尼': 0.1, 'Sigmoid 温度': 0.15 });
                assert.equal(await evaluate(`document.getElementById('engram-brain-recall-toggle').getAttribute('aria-checked')`), 'true');
                await evaluate(`document.getElementById('engram-brain-recall-toggle').click();`);
                await evaluate(`document.querySelector('button[aria-label="恢复类脑默认参数"]').click()`);
                assert.equal(await evaluate(`document.getElementById('engram-brain-recall-toggle').getAttribute('aria-checked')`), 'false');
                await evaluate(`document.getElementById('engram-brain-recall-toggle').click()`);
                await waitFor(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.brainRecall?.enabled === true && window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.selection?.enabled === false`);
                const saved = await evaluate(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig`);
                assert.equal(saved.selection.eventLimit, 3, '恢复类脑默认不改变最终预算参数');
                assert.equal(saved.brainRecall.sigmoidTemperature, 0.15);
                assert.equal(saved.embedding.topK, 31);
                await evaluate(`document.getElementById('engram-final-recall-budget-toggle').click()`);
                await waitFor(`Array.from(document.querySelectorAll('label')).some(label => label.textContent.trim() === '最终事件上限')`);
                assert.equal(await evaluate(`Number(Array.from(document.querySelectorAll('label')).find(label => label.textContent.trim() === '最终事件上限').parentElement.querySelector('input').value)`), 3);
                assert.deepEqual(await evaluate('window.__errors'), []);
            }
            if (scenario.recall) {
                await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '召回配置')`);
                await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '召回配置').click()`);
                await waitFor(`Array.from(document.querySelectorAll('label')).some(label => label.textContent.trim() === '最终事件上限')`);
                const setNumber = async (label, value) => evaluate(`(() => {
                    const field = Array.from(document.querySelectorAll('label')).find(label => label.textContent.trim() === ${JSON.stringify(label)}).parentElement.querySelector('input');
                    field.scrollIntoView({ block: 'center' });
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(String(value))});
                    field.dispatchEvent(new Event('input', { bubbles: true }));
                })()`);
                await setNumber('最终事件上限', 1);
                await setNumber('最终实体上限', 4);
                await setNumber('关联实体总上限', 3);
                if (scenario.story) {
                    await setNumber('状态事项展示上限', 6);
                    await setNumber('Agentic 目录记录上限', 30);
                }
                await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '保存')`);
                await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '保存').click()`);
                await waitFor(`window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.selection?.eventLimit === 1`);
                const saved = await evaluate('window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig');
                assert.equal(saved.selection.entityLimit, 4);
                assert.equal(saved.relationRecall.totalLimit, 3);
                assert.equal(saved.useEmbedding, false, '新配置不得意外开启向量');
                assert.equal(saved.useRerank, false, '新配置不得意外开启重排');
                assert.ok(await evaluate(`Array.from(document.querySelectorAll('label')).filter(label =>
                    ['最终事件上限', '最终实体上限', '召回 Token 预算', '关联实体总上限'].includes(label.textContent.trim())).every(label => {
                        const rect = label.parentElement.parentElement.getBoundingClientRect();
                        return rect.width > 0 && rect.left >= -1 && rect.right <= innerWidth + 1;
                    })`), '新配置字段不得超出窄屏宽度');
                await evaluate(`new Promise((resolve, reject) => {
                    const request = indexedDB.open('Engram_' + window.SillyTavern.getContext().chatId);
                    request.onerror = () => reject(request.error);
                    request.onsuccess = () => {
                        const db = request.result;
                        const tx = db.transaction(['events', 'entities'], 'readwrite');
                        const base = { timestamp: 1, level: 0, is_archived: true, is_embedded: false,
                            significance_score: 0.5, source_range: { start_index: 1, end_index: 2 } };
                        tx.objectStore('events').put({ ...base, id: 'promise', summary: '艾莉丝答应在旧钟楼兑现约定',
                            structured_kv: { event: '旧钟楼约定', role: ['艾莉丝'], location: ['旧钟楼'], time_anchor: '', logic: [], causality: '艾莉丝答应兑现约定' } });
                        tx.objectStore('events').put({ ...base, id: 'meal', summary: '艾莉丝在餐厅吃午饭',
                            structured_kv: { event: '午餐', role: ['艾莉丝'], location: ['餐厅'], time_anchor: '', logic: [], causality: '' } });
                        tx.objectStore('entities').put({ id: 'alice', name: '艾莉丝', type: 'char', aliases: [], is_archived: true,
                            last_updated_at: 1, description: '艾莉丝的完整设定', profile: { relations: [{ target: '莱昂', type: 'friend' }] } });
                        tx.objectStore('entities').put({ id: 'leon', name: '莱昂', type: 'char', aliases: [], is_archived: true,
                            last_updated_at: 1, description: '莱昂的完整设定', profile: {} });
                        tx.oncomplete = () => { db.close(); resolve(true); };
                        tx.onerror = () => { db.close(); reject(tx.error); };
                    };
                })`);
                await evaluate(`(() => {
                    window.__recallConfirmations = 0;
                    window.confirm = () => { window.__recallConfirmations++; return false; };
                    const field = document.querySelector('textarea[placeholder="输入本轮问题，预览关键词或混合召回结果..."]');
                    field.scrollIntoView({ block: 'center' });
                    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, '找艾莉丝兑现旧钟楼约定');
                    field.dispatchEvent(new Event('input', { bubbles: true }));
                })()`);
                await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '执行召回预览' && !button.disabled)`);
                await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '执行召回预览').click()`);
                await waitFor(`document.body.innerText.includes('事件标题完整匹配') && document.body.innerText.includes('莱昂')`);
                assert.equal(await evaluate('window.__recallConfirmations'), 0, '纯关键词预览不应要求远端 API 确认');
                assert.deepEqual(await evaluate('window.__errors'), [], '配置与预览不得产生未处理异常');
                if (scenario.story) {
                    assert.equal(saved.storyContext.maxItems, 6);
                    assert.equal(saved.agenticIndex.maxRecords, 30);
                    const readStory = () => evaluate(`new Promise((resolve, reject) => {
                        const request = indexedDB.open('Engram_' + window.SillyTavern.getContext().chatId);
                        request.onerror = () => reject(request.error);
                        request.onsuccess = () => {
                            const db = request.result, tx = db.transaction('meta', 'readonly'), read = tx.objectStore('meta').get('story_context');
                            read.onsuccess = () => resolve(read.result?.value); tx.oncomplete = () => db.close();
                        };
                    })`);
                    await evaluate(`(() => {
                        window.SillyTavern.getContext().chat = [
                            { mes: '时间：钟楼约定后第1天。艾莉丝说：我答应明天归还怀表。', name: '艾莉丝', is_user: false },
                            { mes: '第二天，艾莉丝已经归还了怀表。', name: '艾莉丝', is_user: false },
                            { mes: '那件事完成了吗？', name: 'User', is_user: true }
                        ];
                    })()`);
                    const fire = (event, args) => evaluate(`(async () => {
                        const handlers = window.__hostHandlers.get(${JSON.stringify(event)}) || [];
                        for (const handler of handlers) {await handler(...${JSON.stringify(args)});}
                        return handlers.length;
                    })()`);
                    assert.ok(await fire('GENERATION_AFTER_COMMANDS', ['normal', { automatic_trigger: false }, false]));
                    let state = await readStory();
                    assert.equal(state.clock.offset, 2); assert.equal(state.obligations.find(item => item.terms.includes('怀表')).status, 'fulfilled');
                    await evaluate(`window.SillyTavern.getContext().chat[1].mes = '明天我准备归还怀表。'`);
                    await fire('message_edited', [1]);
                    state = await readStory();
                    assert.equal(state.clock.offset, 1); assert.equal(state.obligations.find(item => item.terms.includes('怀表')).status, 'pending');
                    await evaluate(`window.SillyTavern.getContext().chat[1].mes = '第二天，艾莉丝取消了归还怀表的约定。'`);
                    await fire('message_swiped', [1]);
                    state = await readStory();
                    assert.equal(state.clock.offset, 2); assert.equal(state.obligations.find(item => item.terms.includes('怀表')).status, 'cancelled');
                    await evaluate(`window.SillyTavern.getContext().chat.splice(1, 1)`);
                    await fire('message_deleted', [1]);
                    state = await readStory();
                    assert.equal(state.clock.offset, 1); assert.equal(state.obligations.find(item => item.terms.includes('怀表')).status, 'pending');
                    assert.deepEqual(await evaluate('window.__errors'), [], '第三阶段回放不得产生未处理异常');
                    // 跨过周期检查点，再由实际宿主事件触发新增、编辑、换回复与删除。
                    await evaluate(`window.SillyTavern.getContext().chat = Array.from({ length: 64 }, (_, index) => ({
                        mes: index === 0 ? '时间：钟楼约定后第1天。艾莉丝说：我答应明天归还怀表。' : '队伍整理行装，继续交谈。',
                        name: '艾莉丝', is_user: false
                    }))`);
                    await fire('message_edited', [0]);
                    await evaluate(`window.SillyTavern.getContext().chat.push(
                        { mes: '第二天，艾莉丝已经归还了怀表。', name: '艾莉丝', is_user: false },
                        { mes: '那件事完成了吗？', name: 'User', is_user: true })`);
                    await fire('message_swiped', [64]); state = await readStory();
                    assert.equal(state.throughFloor, 66); assert.equal(state.clock.offset, 2);
                    assert.equal(state.obligations.find(item => item.terms.includes('怀表')).status, 'fulfilled');
                    await evaluate(`window.SillyTavern.getContext().chat[64].mes = '明天我准备归还怀表。'`);
                    await fire('message_edited', [64]); state = await readStory();
                    assert.equal(state.clock.offset, 1); assert.equal(state.obligations.find(item => item.terms.includes('怀表')).status, 'pending');
                    await evaluate(`window.SillyTavern.getContext().chat[64].mes = '第二天，艾莉丝取消了归还怀表的约定。'`);
                    await fire('message_swiped', [64]); state = await readStory();
                    assert.equal(state.clock.offset, 2); assert.equal(state.obligations.find(item => item.terms.includes('怀表')).status, 'cancelled');
                    await evaluate(`window.SillyTavern.getContext().chat.splice(64, 1)`);
                    await fire('message_deleted', [64]); state = await readStory();
                    assert.equal(state.throughFloor, 65); assert.equal(state.clock.offset, 1);
                    assert.equal(state.obligations.find(item => item.terms.includes('怀表')).status, 'pending');
                    await fire('GENERATION_AFTER_COMMANDS', ['normal', { automatic_trigger: false }, false]);
                    await evaluate(`window.dispatchEvent(new CustomEvent('engram:navigate', { detail: 'devlog:recall' }))`);
                    await waitFor(`Array.from(document.querySelectorAll('p')).some(item => item.textContent.trim() === '那件事完成了吗？')`);
                    await evaluate(`Array.from(document.querySelectorAll('p')).find(item => item.textContent.trim() === '那件事完成了吗？').closest('div.cursor-pointer').click()`);
                    await waitFor(`document.body.innerText.includes('倒排筛选') && document.body.innerText.includes('本次快照读取')`);
                    assert.deepEqual(await evaluate('window.__errors'), [], '增量回放与新日志不得产生未处理异常');
                }
            }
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
            if (scenario.entityDeletion) {
                await evaluate(`new Promise((resolve, reject) => {
                    const request = indexedDB.open('Engram_browser-dedup');
                    request.onerror = () => reject(request.error);
                    request.onsuccess = () => {
                        const db = request.result, tx = db.transaction('entities', 'readwrite'), table = tx.objectStore('entities');
                        table.clear();
                        for (const [id, name, archived] of [['archive-1', 'Archived One', true], ['archive-2', 'Archived Two', true], ['archive-3', 'Archived Three', true], ['active-1', 'Active Person', false]]) {
                            table.put({ id, name, type: 'char', description: name, aliases: [], profile: {}, is_archived: archived, last_updated_at: 1 });
                        }
                        tx.oncomplete = () => { db.close(); resolve(true); };
                        tx.onerror = () => { db.close(); reject(tx.error); };
                    };
                })`);
                const entityKeys = () => evaluate(`new Promise((resolve, reject) => {
                    const request = indexedDB.open('Engram_browser-dedup');
                    request.onsuccess = () => { const db = request.result, read = db.transaction('entities').objectStore('entities').getAllKeys();
                        read.onsuccess = () => { db.close(); resolve(read.result); }; read.onerror = () => { db.close(); reject(read.error); }; };
                    request.onerror = () => reject(request.error);
                })`);
                await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '实体')`);
                await evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '实体').click()`);
                await evaluate(`document.querySelector('button[title="刷新"]').click()`);
                await waitFor(`!!document.querySelector('button[aria-label="删除实体 Active Person"]')`);
                await evaluate(`document.querySelector('button[aria-label="删除实体 Active Person"]').parentElement.querySelector('input[type="checkbox"]').click()`);
                await waitFor(`!!document.querySelector('button[aria-label="删除选中项目 (1)"]')`);
                const filter = value => evaluate(`(() => { const element = document.querySelector('select[aria-label="实体归档筛选"]'); element.value = ${JSON.stringify(value)}; element.dispatchEvent(new Event('change', { bubbles: true })); })()`);
                await filter('archived');
                await waitFor(`!document.querySelector('button[aria-label="删除实体 Active Person"]') && !document.querySelector('button[aria-label="删除选中项目 (1)"]')`);
                await evaluate(`window.confirm = () => false; document.querySelector('button[aria-label="删除实体 Archived One"]').click()`);
                assert.equal((await entityKeys()).length, 4, '取消单条删除保留数据库记录');
                await evaluate(`window.confirm = () => true; document.querySelector('button[aria-label="删除实体 Archived One"]').click()`);
                await waitFor(`!document.querySelector('button[aria-label="删除实体 Archived One"]')`);
                await evaluate(`document.querySelector('button[aria-label="全选当前实体结果"]').click()`);
                await waitFor(`!!document.querySelector('button[aria-label="删除选中项目 (2)"]')`);
                assert.match(await evaluate(`document.querySelector('button[aria-label="删除选中项目 (2)"]').textContent`), /删除/);
                await filter('active');
                await waitFor(`!!document.querySelector('button[aria-label="删除实体 Active Person"]') && !document.querySelector('button[aria-label="删除选中项目 (2)"]')`);
                await filter('archived');
                await waitFor(`!!document.querySelector('button[aria-label="删除实体 Archived Two"]')`);
                await evaluate(`document.querySelector('button[aria-label="全选当前实体结果"]').click()`);
                await waitFor(`!!document.querySelector('button[aria-label="删除选中项目 (2)"]')`);
                await evaluate(`window.confirm = () => false; document.querySelector('button[aria-label="删除选中项目 (2)"]').click()`);
                assert.equal((await entityKeys()).length, 3, '取消批量删除保留记录');
                await evaluate(`window.confirm = () => true; document.querySelector('button[aria-label="删除选中项目 (2)"]').click()`);
                await waitFor(`!document.querySelector('button[aria-label="删除实体 Archived Two"]') && !document.querySelector('button[aria-label="删除实体 Archived Three"]')`);
                assert.deepEqual(await entityKeys(), ['active-1'], '归档筛选下的批量删除保留活跃实体');
                assert.deepEqual(await evaluate('window.__errors'), []);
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
            if (scenario.keywordEvidence) {
                console.error(await evaluate(`JSON.stringify({ text: document.getElementById('chat')?.innerText,
                    receipt: window.SillyTavern.getContext().chat[0]?.extra?.engram_recall_receipt,
                    calls: window.__decisionCalls, requests: window.__decisionRequests,
                    config: window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig })`).catch(() => '无法读取增强兜底状态'));
            }
            if (scenario.receiptWidth) {
                console.error(await evaluate(`JSON.stringify({ events: window.__receiptWidthEvents,
                    width: document.querySelector('[data-testid="agentic-recall-receipt"]')?.getBoundingClientRect().width,
                    setting: window.SillyTavern.getContext().extensionSettings.engram.apiSettings.recallConfig.recallReceiptWidth })`).catch(() => '无法读取宽度状态'));
            }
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
