(() => {
  'use strict';
  if (window.__ruruGuardV2 || window.__ruruGuardV1) return;
  window.__ruruGuardV2 = true;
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
  const pageId = Math.random().toString(36).slice(2, 8).toUpperCase();
  let generationId = 0;
  let requestId = 0;
  let fetchHook = null;
  let fetchEnabled = true;
  let sessionLogs = [];
  let refreshTimer = 0;
  const networkRecords = [];
  const safeError = e => {
    const names = ['AbortError', 'TimeoutError', 'TypeError', 'NetworkError', 'SyntaxError', 'SecurityError', 'InvalidStateError', 'NotAllowedError', 'Error'];
    try { return names.includes(e?.name) ? e.name : '其他异常'; } catch { return '其他异常'; }
  };
  const networkState = () => !fetchEnabled ? '已暂停' : !fetchHook ? '未能安装' : window.fetch === fetchHook ? '已安装' : '入口已变化，可能仍在调用链中';
  const supported = [];
  const root = document.createElement('div');
  root.id = 'ruru-guard';
  root.innerHTML = `<button type='button' id='rg-float' aria-label='请求守护'>RG</button><section id='rg-panel' hidden><header><div><strong>RURU GUARD</strong><small>真流式诊断 / 2.0.0</small></div><button type='button' id='rg-close'>关闭</button></header><div id='rg-state'></div><div id='rg-data'></div><div class='rg-label'>NETWORK / 网络诊断</div><div id='rg-network'></div><div id='rg-hint'></div><button type='button' id='rg-toggle'>暂停网络监测</button><div class='rg-label'>诊断时间线</div><pre id='rg-log'></pre><div class='rg-actions'><button type='button' id='rg-copy'>复制报告</button><button type='button' id='rg-mark'>标记卡住</button><button type='button' id='rg-clear'>清空</button></div><textarea id='rg-text' readonly hidden></textarea><div id='rg-tip'></div></section>`;
  const el = id => root.querySelector('#rg-' + id);
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(logs)); storageOK = true; } catch { storageOK = false; }
  }
  function log(message) {
    const row = stamp(now()) + ' [' + pageId + '] ' + message;
    sessionLogs.push(row);
    sessionLogs = sessionLogs.slice(-120);
    logs.push(row);
    logs = logs.slice(-120);
    save();
    if (!el('panel').hidden && !refreshTimer) {
      refreshTimer = setTimeout(() => { refreshTimer = 0; drawLog(); }, 100);
    }
  }
  function drawLog() {
    const box = el('log');
    box.textContent = sessionLogs.slice(-60).join('\n') || '当前页面暂无记录';
    box.scrollTop = box.scrollHeight;
  }
  function networkLog(record, text) {
    log('[G' + record.gid + '/R' + record.id + '] ' + text);
  }
  function identify(input, init) {
    try {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
      if (!raw) return null;
      const u = new URL(raw, document.baseURI);
      const method = String(init?.method || input?.method || 'GET').toUpperCase();
      if (method !== 'POST') return null;
      const path = u.pathname.toLowerCase().replace(/\/+$/, '');
      let kind = '';
      if (/\/chat\/completions$/.test(path)) kind = '聊天补全';
      else if (/\/backends\/chat-completions\/generate$/.test(path)) kind = '酒馆聊天生成';
      else if (/\/backends\/text-completions\/generate$/.test(path)) kind = '酒馆文本生成';
      else if (/\/responses$/.test(path)) kind = 'Responses';
      else if (/\/messages$/.test(path)) kind = 'Messages';
      else if (/\/completions$/.test(path)) kind = '文本补全';
      else if (/(?:streamgeneratecontent|generatecontent)$/.test(path)) kind = '内容生成';
      else if (/\/api\/generate$/.test(path)) kind = '生成接口';
      if (!kind) return null;
      const transport = u.protocol === 'https:' ? 'HTTPS' : u.protocol === 'http:' ? 'HTTP' : '应用内部协议';
      const signal = init && 'signal' in init ? init.signal : input?.signal;
      return { kind, transport, signal };
    } catch { return null; }
  }
  function beginNetwork(info) {
    const owner = run?.active ? run : null;
    const record = { id: ++requestId, gid: owner?.id || 0, start: now(), headers: 0, status: null, type: '未知', kind: info.kind, transport: info.transport, error: '', aborted: 0, signal: Boolean(info.signal) };
    networkRecords.push(record);
    if (networkRecords.length > 40) networkRecords.shift();
    if (owner) {
      owner.requests.push(record);
      if (owner.requests.length > 12) owner.requests.shift();
    }
    networkLog(record, 'Fetch 调用 · ' + record.kind + ' · ' + record.transport + (record.signal ? ' · 有取消信号' : ' · 未见取消信号'));
    if (info.signal && typeof info.signal.addEventListener === 'function') {
      const onAbort = () => {
        if (record.aborted) return;
        record.aborted = now();
        if (fetchEnabled && networkRecords.includes(record)) networkLog(record, '观察到取消信号 · 调用后 ' + seconds(record.aborted - record.start));
      };
      if (info.signal.aborted) onAbort();
      else info.signal.addEventListener('abort', onAbort, { once: true });
    }
    return record;
  }
  function responseInfo(record, response) {
    if (!fetchEnabled || !networkRecords.includes(record)) return;
    record.headers = now();
    record.status = Number(response?.status) || 0;
    let type = '';
    try { type = String(response?.headers?.get('content-type') || '').toLowerCase(); } catch {}
    record.type = type.includes('text/event-stream') ? 'SSE' : type.includes('application/json') ? 'JSON' : type.includes('ndjson') ? 'NDJSON' : type.includes('text/plain') ? '文本' : type.includes('text/html') ? 'HTML' : type ? '其他类型' : '未知';
    networkLog(record, '收到响应对象 · HTTP ' + record.status + ' · ' + record.type + ' · 等待 ' + seconds(record.headers - record.start));
    render();
  }
  function networkFailure(record, error) {
    if (!fetchEnabled || !networkRecords.includes(record)) return;
    record.error = safeError(error);
    record.failedAt = now();
    networkLog(record, 'Fetch 失败 · ' + record.error + ' · 耗时 ' + seconds(record.failedAt - record.start));
    render();
  }
  function installNetwork() {
    if (fetchHook || typeof window.fetch !== 'function') return;
    const original = window.fetch;
    const hooked = function(...args) {
      let record = null;
      if (fetchEnabled) {
        try {
          const info = identify(args[0], args[1]);
          if (info) record = beginNetwork(info);
        } catch {}
      }
      let result;
      try { result = Reflect.apply(original, this, args); }
      catch (error) {
        try { if (record) networkFailure(record, error); } catch {}
        throw error;
      }
      if (record) {
        try {
          result.then(response => {
            try { responseInfo(record, response); } catch {}
          }, error => {
            try { networkFailure(record, error); } catch {}
          });
        } catch {}
      }
      return result;
    };
    try {
      window.fetch = hooked;
      if (window.fetch === hooked) fetchHook = hooked;
    } catch {}
    log('网络监测：' + networkState());
  }
  function latestRequest() {
    return run?.requests?.length ? run.requests[run.requests.length - 1] : null;
  }
  function networkDetails() {
    const r = latestRequest();
    const list = ['Fetch 监测　' + networkState(), '关联请求　' + (run?.requests?.length || 0) + ' 次'];
    if (!r) {
      list.push('请求状态　未观察到匹配调用');
      return list.join('\n');
    }
    list.push('最近请求　R' + r.id + ' / ' + r.kind);
    list.push('传输协议　' + r.transport);
    list.push('响应状态　' + (r.status !== null ? 'HTTP ' + r.status : r.error || (r.aborted ? '已见取消信号' : '未见响应对象')));
    list.push('响应类型　' + r.type);
    list.push('响应等待　' + (r.headers ? seconds(r.headers - r.start) : '—'));
    list.push('取消信号　' + (r.aborted ? '已触发' : r.signal ? '未触发' : '不可见'));
    return list.join('\n');
  }
  function status() {
    if (!ready) return '等待酒馆接口';
    if (!run) return '等待生成';
    if (!run.active) return run.result;
    const request = latestRequest();
    if (request?.error) return '请求异常 · 等待酒馆结束事件';
    if (request?.aborted) return '已见取消信号 · 等待酒馆结束事件';
    if (request?.status >= 400) return 'HTTP ' + request.status + ' · 等待酒馆处理';
    if (run.last) return now() - run.last > 30000 ? '流式事件长时间未更新' : '正在接收流式事件';
    return '生成中 · 等待首个流式事件';
  }
  function details() {
    const r = run;
    const end = r ? (r.end || now()) : now();
    return [
      '页面编号　' + pageId,
      '生成编号　' + (r ? 'G' + r.id : '—'),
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
    if (!ready) return '酒馆事件接口未连接，网络监测结果仍可在时间线查看。';
    if (!supported.includes('GENERATION_STARTED')) return '缺少生成开始事件，无法关联请求。';
    if (!run) return '保持真正的流式输出，不更改请求、不重试、不消耗额外额度。';
    const r = latestRequest();
    if (!run.active && run.count > 0) return '已观察到酒馆流式事件。结束事件不代表上游停止计费。';
    if (r?.error) return 'Fetch 返回异常：' + r.error + '。请结合取消信号和中转站记录判断，不要直接重复发送。';
    if (r?.aborted) return '已观察到取消信号，不能仅凭这一项判断是谁触发或上游是否停止。';
    if (r?.status >= 400) return '已收到 HTTP 错误响应，请核对中转站同一时间的错误日志。';
    if (!run.active) return '本次未观察到流式事件，请结合实际流式设置和消息事件判断。';
    if (!fetchEnabled) return '网络监测已暂停，仍保留酒馆事件监测。';
    if (!r && now() - run.start > 10000) return '未观察到匹配的 Fetch 调用，可能使用原生网络桥接、其他请求入口或仍在准备上下文。';
    if (r && !r.headers && now() - r.start > 30000) return '已经调用 Fetch，但尚未得到响应对象。可能在等待模型、代理或网络连接。';
    if (r?.headers && !run.first && now() - r.headers > 15000) return '已经取得响应对象，但未观察到流式事件。需排查上游等待、缓冲、数据解析或事件兼容性。';
    if (run.last && now() - run.last > 30000) return '流式事件已超过 30 秒没有更新，请留意是否中断。';
    if (r?.type === 'SSE') return '接口声明返回 SSE，正在观察酒馆是否接收到流式事件。';
    return '只观察网络元数据，不读取请求正文或响应正文。';
  }
  function render() {
    const active = Boolean(run?.active);
    const delayed = active && now() - (run.last || run.start) > 30000;
    el('float').textContent = active ? Math.floor((now() - run.start) / 1000) + 's' : 'RG';
    root.dataset.state = delayed ? 'warn' : active ? 'active' : 'idle';
    if (el('panel').hidden) return;
    el('state').textContent = status();
    el('data').textContent = details();
    el('network').textContent = networkDetails();
    el('toggle').textContent = fetchEnabled ? '暂停网络监测' : '开启网络监测';
    el('hint').textContent = hint();
  }
  function start() {
    if (run?.active) {
      run.active = false;
      run.end = now();
      run.result = '新生成开始，上一轮结束状态未知';
      log('[G' + run.id + '] 未观察到结束事件，出现新生成，可能有重叠任务');
    }
    run = { id: ++generationId, requests: [], start: now(), first: 0, last: 0, count: 0, active: true, end: 0, result: '', warning: 0 };
    log('[G' + run.id + '] 生成开始');
    render();
  }
  function token() {
    if (!run?.active) return;
    const t = now();
    if (!run.first) {
      run.first = t;
      log('[G' + run.id + '] 首次流式事件，等待 ' + seconds(t - run.start));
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
    log('[G' + run.id + '] ' + result + '，耗时 ' + seconds(run.end - run.start) + '，流事件 ' + run.count + ' 次，关联请求 ' + run.requests.length + ' 次');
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
    const history = logs.filter(row => !row.includes('[' + pageId + ']')).slice(-15);
    const rows = [
      'Ruru Guard 2.0.0',
      '报告时间：' + stamp(now()),
      '状态：' + status(),
      details(),
      '────────────',
      '网络诊断',
      networkDetails(),
      '诊断提示：' + hint(),
      '接口：' + (supported.join(', ') || '未连接'),
      '说明：仅观察匹配的 Fetch 调用与酒馆事件，不代表上游计费、真实首包或服务端取消状态。请求按时间关联，重叠任务可能无法准确归属。',
      '────────────',
      '当前页面时间线',
      ...sessionLogs
    ];
    if (history.length) rows.push('────────────', '其他页面或历史记录（非当前状态）', ...history);
    return rows.join('\n');
  }
  function init() {
    document.body.appendChild(root);
    installNetwork();
    el('toggle').onclick = () => {
      fetchEnabled = !fetchEnabled;
      if (fetchEnabled && !fetchHook) installNetwork();
      log(fetchEnabled ? '用户开启网络监测' : '用户暂停网络监测');
      render();
    };
    el('float').onclick = () => { el('panel').hidden = !el('panel').hidden; render(); drawLog(); };
    el('close').onclick = () => { el('panel').hidden = true; };
    el('mark').onclick = () => { log('用户标记：当前卡住，' + status() + (run?.active ? '，耗时 ' + seconds(now() - run.start) : '')); el('tip').textContent = '已记录卡住时间'; };
    el('clear').onclick = () => {
      if (!confirm('清空本机请求守护诊断记录？不会删除聊天内容。')) return;
      logs = []; sessionLogs = []; networkRecords.length = 0;
      if (run) run.requests = [];
      save(); drawLog(); render(); el('text').value = ''; el('text').hidden = true; el('tip').textContent = '记录已清空';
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
    log('守护启动 · 2.0.0 · 页面 ' + pageId);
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
          log('[G' + run.id + '] 未观察到新流式事件 ' + seconds(gap));
        }
      }
      render();
    }, 1000);
    render();
  }
  if (document.body) init(); else document.addEventListener('DOMContentLoaded', init, { once: true });
})();
