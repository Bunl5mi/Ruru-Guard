(() => {
  'use strict';
  if (window.__ruruGuardV1) return;
  window.__ruruGuardV1 = true;
  const KEY = 'ruru_guard_diagnostics_v1';
  const now = () => Date.now();
  const stamp = t => new Date(t).toLocaleString('zh-CN', { hour12: false });
  const seconds = n => Math.max(0, n / 1000).toFixed(1) + ' 秒';
  let logs = [];
  let storageOK = true;
  try {
    const old = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (Array.isArray(old)) logs = old.filter(x => typeof x === 'string').slice(-120);
  } catch { storageOK = false; }
  let run = null;
  let lastTick = now();
  let ready = false;
  let attempts = 0;
  const supported = [];
  const root = document.createElement('div');
  root.id = 'ruru-guard';
  root.innerHTML = `<button type='button' id='rg-float' aria-label='请求守护'>RG</button><section id='rg-panel' hidden><header><div><strong>RURU GUARD</strong><small>请求守护 / 1.0.0</small></div><button type='button' id='rg-close'>关闭</button></header><div id='rg-state'></div><div id='rg-data'></div><div id='rg-hint'></div><div class='rg-label'>诊断时间线</div><pre id='rg-log'></pre><div class='rg-actions'><button type='button' id='rg-copy'>复制报告</button><button type='button' id='rg-mark'>标记卡住</button><button type='button' id='rg-clear'>清空</button></div><textarea id='rg-text' readonly hidden></textarea><div id='rg-tip'></div></section>`;
  const el = id => root.querySelector('#rg-' + id);
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(logs)); storageOK = true; } catch { storageOK = false; }
  }
  function log(message) {
    logs.push(stamp(now()) + '  ' + message);
    logs = logs.slice(-120);
    save();
    if (!el('panel').hidden) drawLog();
  }
  function drawLog() {
    const box = el('log');
    box.textContent = logs.slice(-45).join('\n');
    box.scrollTop = box.scrollHeight;
  }
  function status() {
    if (!ready) return '等待酒馆接口';
    if (!run) return '等待生成';
    if (!run.active) return run.result;
    if (run.last) return now() - run.last > 30000 ? '流式事件长时间未更新' : '正在接收流式事件';
    return '生成中 · 等待首个流式事件';
  }
  function details() {
    const r = run;
    const end = r ? (r.end || now()) : now();
    return [
      '页面状态　' + (document.hidden ? '后台' : '前台'),
      '网络标记　' + (navigator.onLine ? '在线' : '离线'),
      '生成耗时　' + (r ? seconds(end - r.start) : '—'),
      '首次流事件　' + (r?.first ? seconds(r.first - r.start) : '—'),
      '流事件数　' + (r?.count || 0),
      '距末次事件　' + (r?.last ? seconds(end - r.last) : '—'),
      '本地记录　' + (storageOK ? '正常' : '仅当前页面')
    ].join('\n');
  }
  function hint() {
    if (!ready) return '尚未连接到酒馆事件接口，请等待或复制报告。';
    if (!supported.includes('GENERATION_STARTED')) return '当前版本缺少标准生成开始事件。';
    if (!supported.includes('STREAM_TOKEN_RECEIVED')) return '当前版本未提供标准流式事件，无法判断正文是否到达。';
    if (run?.active && now() - (run.last || run.start) > 30000) return '已超过 30 秒没有流式事件。可能在等待模型，也可能连接异常，请勿直接重复发送。';
    return '仅监听前端事件，不修改请求，不自动重试。';
  }
  function render() {
    const active = Boolean(run?.active);
    const delayed = active && now() - (run.last || run.start) > 30000;
    el('float').textContent = active ? Math.floor((now() - run.start) / 1000) + 's' : 'RG';
    root.dataset.state = delayed ? 'warn' : active ? 'active' : 'idle';
    if (el('panel').hidden) return;
    el('state').textContent = status();
    el('data').textContent = details();
    el('hint').textContent = hint();
  }
  function start() {
    if (run?.active) log('上次生成尚未记录结束，出现新的开始事件');
    run = { start: now(), first: 0, last: 0, count: 0, active: true, end: 0, result: '', warning: 0 };
    log('生成开始');
    render();
  }
  function token() {
    if (!run?.active) return;
    const t = now();
    if (!run.first) {
      run.first = t;
      log('首次流式事件，等待 ' + seconds(t - run.start));
    } else if (t - run.last > 15000) {
      log('流式事件恢复，间隔 ' + seconds(t - run.last));
    }
    run.last = t;
    run.count++;
    run.warning = 0;
  }
  function finish(result) {
    if (!run?.active) { log('收到事件：' + result); return; }
    run.end = now();
    run.active = false;
    run.result = result;
    log(result + '，耗时 ' + seconds(run.end - run.start) + '，流事件 ' + run.count + ' 次');
    render();
  }
  function connect() {
    if (ready) return true;
    let c;
    try { c = window.SillyTavern?.getContext?.(); } catch { return false; }
    const source = c?.eventSource;
    const types = c?.eventTypes || c?.event_types;
    if (!source?.on || !types) return false;
    const handlers = {
      GENERATION_STARTED: start,
      STREAM_TOKEN_RECEIVED: token,
      GENERATION_ENDED: () => finish('收到生成结束事件'),
      GENERATION_STOPPED: () => finish('收到生成停止事件'),
      MESSAGE_RECEIVED: () => log('收到消息事件'),
      CHARACTER_MESSAGE_RENDERED: () => log('角色消息渲染事件')
    };
    for (const [key, fn] of Object.entries(handlers)) {
      if (!types[key]) continue;
      try { source.on(types[key], fn); supported.push(key); } catch {}
    }
    ready = supported.length > 0;
    if (ready) log('酒馆接口已连接，支持 ' + supported.length + ' 项事件');
    return ready;
  }
  function report() {
    return ['Ruru Guard 1.0.0', '报告时间：' + stamp(now()), '状态：' + status(), details(), '接口：' + (supported.join(', ') || '未连接'), '说明：前端事件不等于服务端计费或网络包记录。', '────────────', ...logs].join('\n');
  }
  function init() {
    document.body.appendChild(root);
    el('float').onclick = () => { el('panel').hidden = !el('panel').hidden; render(); drawLog(); };
    el('close').onclick = () => { el('panel').hidden = true; };
    el('mark').onclick = () => { log('用户标记：当前卡住，' + status() + (run?.active ? '，耗时 ' + seconds(now() - run.start) : '')); el('tip').textContent = '已记录卡住时间'; };
    el('clear').onclick = () => {
      if (!confirm('清空本机请求守护诊断记录？不会删除聊天内容。')) return;
      logs = []; save(); drawLog(); el('text').value = ''; el('text').hidden = true; el('tip').textContent = '记录已清空';
    };
    el('copy').onclick = async () => {
      const text = report();
      try {
        await navigator.clipboard.writeText(text);
        el('text').hidden = true; el('tip').textContent = '诊断报告已复制';
      } catch {
        el('text').hidden = false; el('text').value = text; el('text').focus(); el('text').select(); el('tip').textContent = '请长按文本手动复制';
      }
    };
    document.addEventListener('visibilitychange', () => { log(document.hidden ? '页面进入后台' : '页面返回前台'); render(); });
    window.addEventListener('online', () => log('浏览器报告网络在线'));
    window.addEventListener('offline', () => log('浏览器报告网络离线'));
    window.addEventListener('pagehide', () => log('页面隐藏或卸载'));
    window.addEventListener('pageshow', e => { if (e.persisted) log('页面从缓存恢复'); });
    log('守护启动');
    connect();
    setInterval(() => {
      const t = now();
      if (!ready && (attempts++ < 30 || attempts % 15 === 0)) connect();
      if (t - lastTick > 6000) log('页面运行间隔 ' + seconds(t - lastTick) + '，可能挂起或主线程繁忙');
      lastTick = t;
      if (run?.active) {
        const gap = t - (run.last || run.start);
        const threshold = [30000, 60000, 120000, 180000, 300000].filter(n => gap >= n).pop() || 0;
        if (threshold > run.warning) {
          run.warning = threshold;
          log('未观察到新流式事件 ' + seconds(gap));
        }
      }
      render();
    }, 1000);
    render();
  }
  if (document.body) init(); else document.addEventListener('DOMContentLoaded', init, { once: true });
})();
