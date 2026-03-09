// ==UserScript==
// @name         小红书极速监控 & 聚合看板
// @namespace    http://tampermonkey.net/
// @version      2.9
// @description  小红书关键词极速轮询，强制最新排序，结束后统一展示聚合看板，支持自定义关键词
// @author       AI Assistant
// @match        https://www.xiaohongshu.com/*
// @grant        GM_notification
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_openInTab
// @run-at       document-idle
// ==/UserScript==

(function() {
    'use strict';

    // ================= 配置区域 =================
    const CONFIG = {
        // 默认关键词 (如果 localStorage 没有则使用此列表)
        defaultKeywords: ['量化 实习', 'NUS', 'SoC'],
        
        // 极速模式时间配置 (毫秒)
        domWaitTime: 2500,      // 页面加载后等待 DOM 渲染时间 (2.5秒)
        nextJumpDelay: 4000,    // 抓取完毕后跳转下一个关键词的间隔 (4秒)
        pollInterval: 30 * 60 * 1000, // 一轮结束后休眠时间 (30分钟)
        
        maxHistory: 1000,       // 历史记录最大保留数量
        fetchLimit: 5           // 每次抓取前几篇
    };

    // ================= 状态管理 =================
    const STORE_KEYS = {
        STATUS: 'xhs_fast_status',          // 'idle' | 'running'
        PAUSED: 'xhs_fast_paused',          // 'true' | 'false' (字符串存储)
        INDEX: 'xhs_fast_index',            // 当前关键词索引
        LAST_RUN: 'xhs_fast_last_run',      // 上次运行结束时间戳
        HISTORY: 'xhs_fast_history',        // 已抓取的笔记 ID 列表
        RESULTS: 'xhs_fast_results',        // 本轮抓取到的新笔记暂存区
        KEYWORDS: 'xhs_fast_keywords'       // 用户自定义关键词
    };

    // 日志辅助
    const log = (msg) => console.log(`[XHS Fast] ${msg}`);

    // 状态存取封装 (改用 GM_getValue / GM_setValue 防止被页面脚本清除)
    const getStore = (key, defaultVal) => {
        const val = GM_getValue(key);
        return val ? JSON.parse(val) : defaultVal;
    };
    const setStore = (key, val) => GM_setValue(key, JSON.stringify(val));

    // 获取当前生效的关键词列表
    const getKeywords = () => getStore(STORE_KEYS.KEYWORDS, CONFIG.defaultKeywords);

    // ================= UI 组件 =================

    // 1. 创建控制面板 (左下角)
    function createControlPanel() {
        const panelId = 'xhs-control-panel';
        if (document.getElementById(panelId)) return;

        const div = document.createElement('div');
        div.id = panelId;
        div.style.cssText = `
            position: fixed; bottom: 20px; left: 20px; z-index: 9999;
            background: rgba(255, 255, 255, 0.95); padding: 12px;
            border: 1px solid #e0e0e0; border-radius: 8px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.15); font-family: sans-serif;
            display: flex; flex-direction: column; gap: 8px; min-width: 180px;
        `;

        const isPaused = getStore(STORE_KEYS.PAUSED, false);
        const status = getStore(STORE_KEYS.STATUS, 'idle');
        const index = getStore(STORE_KEYS.INDEX, 0);
        const currentKeywords = getKeywords();
        
        const statusText = isPaused ? '已暂停 ⏸️' : (status === 'running' ? `运行中 (${index+1}/${currentKeywords.length})` : '休眠中 💤');
        const btnText = isPaused ? '▶️ 恢复' : '⏸️ 暂停';
        const btnColor = isPaused ? '#4CAF50' : '#FF9800';

        div.innerHTML = `
            <div style="font-weight:bold; font-size:14px; color:#333;">XHS 极速监控</div>
            <div id="xhs-status-text" style="font-size:12px; color:#666;">${statusText}</div>
            
            <!-- 关键词编辑区 -->
            <div style="display:flex; flex-direction:column; gap:4px;">
                <label style="font-size:11px; color:#666;">关键词 (逗号分隔):</label>
                <input id="xhs-keywords-input" type="text" value="${currentKeywords.join(',')}" style="
                    padding: 4px; border: 1px solid #ccc; border-radius: 4px; font-size: 12px; width: 100%; box-sizing: border-box;
                " />
                <button id="xhs-save-keywords" style="
                    cursor:pointer; padding:4px; background:#9E9E9E; color:white; border:none; border-radius:4px; font-size:11px;
                ">保存关键词</button>
            </div>

            <button id="xhs-pause-btn" style="
                cursor:pointer; padding:6px 12px; background:${btnColor}; color:white;
                border:none; border-radius:4px; font-weight:bold; transition: all 0.2s; margin-top:4px;
            ">${btnText}</button>
            
            <div style="display:flex; gap:5px;">
                <button id="xhs-start-btn" style="flex:1; cursor:pointer; padding:4px; background:#2196F3; color:white; border:none; border-radius:4px; font-size:11px;">立即开始</button>
                <button id="xhs-show-results" style="flex:1; cursor:pointer; padding:4px; background:#607D8B; color:white; border:none; border-radius:4px; font-size:11px;">查看结果</button>
            </div>
        `;

        document.body.appendChild(div);

        // 绑定事件
        document.getElementById('xhs-pause-btn').onclick = togglePause;
        document.getElementById('xhs-start-btn').onclick = forceStart;
        document.getElementById('xhs-show-results').onclick = showResultsPanel;
        document.getElementById('xhs-save-keywords').onclick = saveKeywords;
    }

    function saveKeywords() {
        const input = document.getElementById('xhs-keywords-input');
        const val = input.value.trim();
        if (!val) {
            alert('关键词不能为空');
            return;
        }
        // 支持中文逗号和英文逗号
        const newKeywords = val.split(/[,，]/).map(k => k.trim()).filter(k => k);
        setStore(STORE_KEYS.KEYWORDS, newKeywords);
        setStore(STORE_KEYS.INDEX, 0); // 重置索引，防止越界
        alert(`关键词已保存 (${newKeywords.length}个):\n${newKeywords.join(', ')}`);
        updateControlPanel();
    }

    function updateControlPanel() {
        const btn = document.getElementById('xhs-pause-btn');
        const statusEl = document.getElementById('xhs-status-text');
        if (!btn || !statusEl) return;

        const isPaused = getStore(STORE_KEYS.PAUSED, false);
        const status = getStore(STORE_KEYS.STATUS, 'idle');
        const index = getStore(STORE_KEYS.INDEX, 0);
        const currentKeywords = getKeywords();

        statusEl.innerText = isPaused ? '已暂停 ⏸️' : (status === 'running' ? `运行中 (${index+1}/${currentKeywords.length})` : '休眠中 💤');
        btn.innerText = isPaused ? '▶️ 恢复' : '⏸️ 暂停';
        btn.style.background = isPaused ? '#4CAF50' : '#FF9800';
    }

    // 2. 创建聚合结果看板 (右上方)
    function showResultsPanel() {
        const results = getStore(STORE_KEYS.RESULTS, []);
        const panelId = 'xhs-results-panel';
        let panel = document.getElementById(panelId);

        if (!panel) {
            panel = document.createElement('div');
            panel.id = panelId;
            panel.style.cssText = `
                position: fixed; top: 20px; right: 20px; z-index: 10000;
                background: rgba(255, 255, 255, 0.95); width: 320px; max-height: 80vh;
                border: 1px solid #ccc; border-radius: 8px;
                box-shadow: 0 8px 24px rgba(0,0,0,0.2);
                display: flex; flex-direction: column; font-family: sans-serif;
            `;

            // 头部
            const header = document.createElement('div');
            header.style.cssText = "padding: 12px; border-bottom: 1px solid #eee; display:flex; justify-content:space-between; align-items:center; background:#f9f9f9; border-radius:8px 8px 0 0;";
            header.innerHTML = `<strong id="xhs-results-title">监控看板</strong>`;
            
            const closeBtn = document.createElement('span');
            closeBtn.innerText = '×';
            closeBtn.style.cssText = "cursor:pointer; font-size:20px; color:#999;";
            closeBtn.onclick = () => panel.style.display = 'none';
            header.appendChild(closeBtn);
            panel.appendChild(header);

            // 内容区
            const content = document.createElement('div');
            content.id = 'xhs-results-content';
            content.style.cssText = "padding: 10px; overflow-y: auto; flex: 1;";
            panel.appendChild(content);

            // 底部按钮
            const footer = document.createElement('div');
            footer.style.cssText = "padding: 10px; border-top: 1px solid #eee; text-align:right;";
            const clearBtn = document.createElement('button');
            clearBtn.innerText = '清空并关闭';
            clearBtn.style.cssText = "cursor:pointer; padding:6px 12px; background:#ff2442; color:white; border:none; border-radius:4px; font-size:12px;";
            clearBtn.onclick = () => {
                setStore(STORE_KEYS.RESULTS, []);
                panel.remove();
                log('结果已清空');
            };
            footer.appendChild(clearBtn);
            panel.appendChild(footer);

            document.body.appendChild(panel);
        }

        panel.style.display = 'flex';
        
        // 更新内容
        document.getElementById('xhs-results-title').innerText = `监控看板 (共${results.length}条)`;
        const content = document.getElementById('xhs-results-content');
        
        if (results.length === 0) {
            content.innerHTML = '<div style="text-align:center; color:#999; padding:20px;">暂无笔记</div>';
        } else {
            // 按关键词分组
            const grouped = {};
            results.forEach(item => {
                if (!grouped[item.keyword]) grouped[item.keyword] = [];
                grouped[item.keyword].push(item);
            });

            content.innerHTML = '';
            for (const kw in grouped) {
                const groupDiv = document.createElement('div');
                groupDiv.style.marginBottom = '12px';
                groupDiv.innerHTML = `<div style="font-size:12px; color:#ff2442; font-weight:bold; margin-bottom:4px;"># ${kw}</div>`;
                
                grouped[kw].forEach(note => {
                    // 【关键修复】：使用 div 而不是 a 标签，彻底绕过小红书 SPA 路由的拦截
                    const link = document.createElement('div');
                    link.style.cssText = "display:block; font-size:13px; color:#0066cc; text-decoration:none; margin-bottom:4px; padding:4px; border-radius:4px; transition:background 0.2s; cursor:pointer;";
                    link.innerHTML = `${note.isNew ? '<span style="color:red;font-weight:bold;">[新]</span> ' : ''}<span style="text-decoration:underline;">${note.title}</span>`;
                    link.onmouseover = () => link.style.background = '#f0f0f0';
                    link.onmouseout = () => link.style.background = 'transparent';
                    
                    // 使用 addEventListener 绑定点击事件
                    link.addEventListener('click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        
                        const targetUrl = note.url;
                        log(`尝试打开链接: ${targetUrl}`);
                        
                        try {
                            if (typeof GM_openInTab === 'function') {
                                GM_openInTab(targetUrl, { active: true, insert: true, setParent: true });
                            } else {
                                window.open(targetUrl, '_blank');
                            }
                        } catch (err) {
                            console.error('打开链接失败', err);
                            window.open(targetUrl, '_blank');
                        }
                    });
                    
                    groupDiv.appendChild(link);
                });
                content.appendChild(groupDiv);
            }
        }
    }

    // ================= 核心逻辑 =================

    // 暂停/恢复切换
    function togglePause() {
        const current = getStore(STORE_KEYS.PAUSED, false);
        setStore(STORE_KEYS.PAUSED, !current);
        updateControlPanel();
        log(current ? '已恢复运行' : '已暂停运行');
        
        // 如果是从暂停恢复，且当前状态是 running，则尝试继续执行
        if (current && getStore(STORE_KEYS.STATUS) === 'running') {
            runCurrentTask();
        }
    }

    // 强制开始新一轮
    function forceStart() {
        setStore(STORE_KEYS.PAUSED, false);
        setStore(STORE_KEYS.STATUS, 'running');
        setStore(STORE_KEYS.INDEX, 0);
        setStore(STORE_KEYS.RESULTS, []); // 清空上一轮结果
        updateControlPanel();
        runCurrentTask();
    }

    // 检查是否暂停，如果是则阻断执行
    function checkPause() {
        if (getStore(STORE_KEYS.PAUSED, false)) {
            log('检测到暂停状态，停止执行。');
            updateControlPanel();
            return true;
        }
        return false;
    }

    // 主入口
    async function init() {
        createControlPanel();

        if (checkPause()) return;

        const status = getStore(STORE_KEYS.STATUS, 'idle');
        const lastRun = getStore(STORE_KEYS.LAST_RUN, 0);
        const now = Date.now();

        if (status === 'idle') {
            const diff = now - lastRun;
            if (diff >= CONFIG.pollInterval) {
                log('休眠结束，自动开始新一轮...');
                forceStart();
            } else {
                // 闲置时，每分钟刷新一次检查时间，或者保持当前页面
                // 为了不打扰用户，闲置时不自动刷新，只在控制面板显示倒计时即可
                // 如果用户想手动开始，点击按钮即可
            }
        } else if (status === 'running') {
            // 页面加载后，继续执行当前任务
            // 延迟一点点启动，给页面反应时间
            setTimeout(() => runCurrentTask(), 1000);
        }
    }

    // 执行任务
    async function runCurrentTask() {
        if (checkPause()) return;

        const index = getStore(STORE_KEYS.INDEX, 0);
        const currentKeywords = getKeywords();

        // 1. 检查是否完成所有关键词
        if (index >= currentKeywords.length) {
            log('本轮所有关键词执行完毕。');
            setStore(STORE_KEYS.STATUS, 'idle');
            setStore(STORE_KEYS.LAST_RUN, Date.now());
            updateControlPanel();
            
            GM_notification({
                title: '小红书监控完成',
                text: '点击查看聚合结果',
                timeout: 5000,
                onclick: showResultsPanel
            });
            
            showResultsPanel(); // 自动弹出结果
            return;
        }

        const keyword = currentKeywords[index];
        const targetUrl = `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(keyword)}&source=web_search_result_notes`;

        // 2. 检查 URL 是否匹配
        const urlParams = new URLSearchParams(window.location.search);
        const currentKeywordInUrl = urlParams.get('keyword');
        
        if (!location.href.includes('search_result') || currentKeywordInUrl !== keyword) {
            log(`跳转到关键词: ${keyword}`);
            window.location.href = targetUrl;
            return;
        }

        // 3. 开始页面操作
        log(`正在处理: ${keyword}`);
        
        try {
            // 等待 DOM
            await sleep(CONFIG.domWaitTime);
            if (checkPause()) return;

            // 尝试点击“最新”按钮
            const clicked = await clickLatestFilter();
            if (clicked) {
                log('已点击最新，等待列表刷新...');
                await sleep(3000); // 给网络请求和 DOM 更新留出时间
            } else {
                log('未找到“最新”按钮，直接抓取当前列表');
            }
            
            if (checkPause()) return;

            // 抓取
            const notes = scrapeNotes();
            log(`抓取到 ${notes.length} 条笔记`);
            
            // 处理数据
            processNotes(keyword, notes);

            // 准备跳转下一个
            const delay = CONFIG.nextJumpDelay;
            log(`${delay/1000}秒后跳转下一个...`);
            
            setTimeout(() => {
                if (checkPause()) return;
                setStore(STORE_KEYS.INDEX, index + 1);
                
                if (index + 1 < currentKeywords.length) {
                    const nextKw = currentKeywords[index + 1];
                    window.location.href = `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(nextKw)}&source=web_search_result_notes`;
                } else {
                    location.reload();
                }
            }, delay);

        } catch (e) {
            console.error('任务异常', e);
            setStore(STORE_KEYS.INDEX, index + 1);
            location.reload();
        }
    }

    // 【关键修复】：更智能、更鲁棒的“最新”按钮查找逻辑
    function clickLatestFilter() {
        return new Promise((resolve) => {
            let attempts = 0;
            const maxAttempts = 20; // 最多等 10 秒
            
            const timer = setInterval(() => {
                if (checkPause()) { clearInterval(timer); resolve(false); return; }
                attempts++;
                
                // 1. 尝试寻找并触发“综合”、“筛选”等下拉菜单的 hover 事件，展开隐藏菜单
                const walkerFilter = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);
                let filterNode;
                while (filterNode = walkerFilter.nextNode()) {
                    const text = filterNode.nodeValue.trim();
                    if (text === '筛选' || text === '综合' || text === '最热') {
                        const parent = filterNode.parentElement;
                        if (parent) {
                            const rect = parent.getBoundingClientRect();
                            if (rect.top > 0 && rect.top < 300 && rect.width > 0) {
                                parent.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, view: window }));
                                parent.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, view: window }));
                            }
                        }
                    }
                }

                // 2. 寻找“最新”按钮
                const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);
                let node;
                let latestBtn = null;
                
                while (node = walker.nextNode()) {
                    if (node.nodeValue.trim() === '最新') {
                        const parent = node.parentElement;
                        if (!parent) continue;
                        
                        const rect = parent.getBoundingClientRect();
                        // 筛选条件：
                        // 1. 必须在页面上半部分 (top < 300)
                        // 2. 不能在笔记卡片内部 (排除标题中带有“最新”的笔记)
                        // 注意：这里去掉了 rect.width > 0 的限制，以防它在 DOM 中但不可见时也能被点击
                        if (rect.top > 0 && rect.top < 300 && !parent.closest('section') && !parent.closest('.note-item')) {
                            latestBtn = parent;
                            break;
                        }
                    }
                }

                if (latestBtn) {
                    // 判断是否已经是选中状态
                    const style = window.getComputedStyle(latestBtn);
                    const isBold = parseInt(style.fontWeight) >= 600 || style.fontWeight === 'bold';
                    const parentClass = latestBtn.parentElement ? latestBtn.parentElement.className : '';
                    const isParentActive = typeof parentClass === 'string' && (parentClass.includes('active') || parentClass.includes('selected'));
                    const color = style.color;
                    const isRed = color === 'rgb(255, 36, 66)' || color === '#ff2442'; // 小红书的主题红
                    
                    if (!isBold && !isParentActive && !isRed) {
                        log('找到“最新”按钮，执行点击...');
                        latestBtn.click();
                        
                        // 额外派发原生事件，防止 React 拦截 onClick
                        const clickEvent = new MouseEvent('click', {
                            view: window,
                            bubbles: true,
                            cancelable: true
                        });
                        latestBtn.dispatchEvent(clickEvent);
                    } else {
                        log('已经是“最新”排序状态');
                    }
                    clearInterval(timer);
                    resolve(true);
                } else if (attempts > maxAttempts) {
                    log('未找到“最新”按钮，超时');
                    clearInterval(timer);
                    resolve(false);
                }
            }, 500);
        });
    }

    // 【关键修复】：更健壮的链接提取逻辑
    function scrapeNotes() {
        const notes = [];
        const items = document.querySelectorAll('section.note-item, section');
        
        let count = 0;
        for (let i = 0; i < items.length; i++) {
            if (count >= CONFIG.fetchLimit) break;
            
            const item = items[i];
            try {
                // 查找链接元素
                let linkEl = item.querySelector('a[href*="/explore/"]') || item.querySelector('a.cover') || item.querySelector('a');
                if (!linkEl) continue;

                let href = linkEl.getAttribute('href');
                if (!href || href === 'javascript:;' || href === '#') continue;
                
                // 确保是绝对路径
                if (!href.startsWith('http')) {
                    href = 'https://www.xiaohongshu.com' + (href.startsWith('/') ? '' : '/') + href;
                }
                
                // 清理 URL，提取纯净的链接和 ID
                const urlObj = new URL(href);
                const cleanUrl = urlObj.origin + urlObj.pathname; // 例如: https://www.xiaohongshu.com/explore/12345
                
                const idMatch = cleanUrl.match(/\/explore\/([a-zA-Z0-9]+)/);
                const id = idMatch ? idMatch[1] : cleanUrl;

                // 提取标题
                let titleEl = item.querySelector('.title span') || item.querySelector('.title') || item.querySelector('.desc') || item.querySelector('h3');
                let title = titleEl ? titleEl.textContent.trim() : '';

                if (!title) {
                    let imgEl = item.querySelector('img');
                    if (imgEl && imgEl.alt) {
                        title = imgEl.alt.trim();
                    }
                }
                
                if (!title) title = '无标题笔记';

                notes.push({ id, title, url: cleanUrl });
                count++;
            } catch (e) {
                console.error('解析笔记出错', e);
            }
        }
        return notes;
    }

    // 处理数据 (存入结果区)
    function processNotes(keyword, notes) {
        const history = getStore(STORE_KEYS.HISTORY, []);
        const results = getStore(STORE_KEYS.RESULTS, []);
        let newHistory = [...history];
        
        // 移除当前关键词的旧结果，保持看板只显示最新的5条
        let newResults = results.filter(item => item.keyword !== keyword);

        notes.forEach(note => {
            const isNew = !newHistory.includes(note.id);
            if (isNew) {
                log(`新笔记: ${note.title}`);
                newHistory.push(note.id);
            }
            newResults.push({ ...note, keyword, time: Date.now(), isNew });
        });

        // 限制历史记录大小
        if (newHistory.length > CONFIG.maxHistory) {
            newHistory = newHistory.slice(newHistory.length - CONFIG.maxHistory);
        }

        setStore(STORE_KEYS.HISTORY, newHistory);
        setStore(STORE_KEYS.RESULTS, newResults);
    }

    // 工具
    function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

    // 启动
    init();

})();
