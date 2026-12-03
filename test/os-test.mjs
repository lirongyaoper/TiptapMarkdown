import { JSDOM } from '../node_modules/jsdom/lib/api.js';
import fs from 'fs';
const dom = new JSDOM('<body><div id="h"></div></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
const w = dom.window;
w.Range.prototype.getClientRects = () => [];
w.Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 });
w.Text.prototype.getBoundingClientRect = function () { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; };
w.document.elementFromPoint = () => null;
w.__toasts = [];
w.layer = { msg: (message) => w.__toasts.push(String(message)) };
w.eval(fs.readFileSync(new URL('../dist/lry-editor.js', import.meta.url), 'utf8'));
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  FAIL ' + m); } };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const doc = w.document;

ok(!!w.LRYEditor && !!w.LRYEditor.create, 'global create');
ok(w.LRYEditor.VERSION === '1.6.0', 'version 1.6.0 (got ' + w.LRYEditor.VERSION + ')');
const inst = w.LRYEditor.create({ mount: doc.querySelector('#h'), textarea: 't', value: '<p>hello</p><ul class="lry-task"><li class="lry-task-item lry-task-done"><span class="lry-task-check">☑</span><div class="lry-task-body"><p>done</p></div></li></ul>', wordCount: false });
ok(inst.getContent().includes('hello') && inst.getContent().includes('lry-task-done'), 'contract roundtrip');
ok(inst.getContent().includes('task-done'), 'task done attr');

const { uploadFile, listAttachments } = await import('../src/upload.js');
const f = new w.File(['x'], 'a.png', { type: 'image/png' });
const r = await uploadFile(f, { filetype: 1 }, inst);
ok(r.url.startsWith('data:image/png'), 'memory adapter upload');
ok((await listAttachments(1, 0, inst)).total === 1, 'memory list');
/* 非图片文件经适配器:返回 filetype 2,且不进图库 */
const vf = new w.File(['v'], 'a.mp4', { type: 'video/mp4' });
const vr = await uploadFile(vf, { filetype: 2 }, inst);
ok(vr.filetype === 2 && vr.url.startsWith('data:video/mp4') && (await listAttachments(1, 0, inst)).total === 1, 'memory adapter: 非图片文件返回 filetype 2 且不进图库');

const { createUrlAdapter } = await import('../src/adapters.js');
ok(createUrlAdapter({ base: '/api/editor' }).name === 'url', 'createUrlAdapter factory');
ok(typeof w.LRYEditor.setAdapter === 'function' && typeof w.LRYEditor.createUrlAdapter === 'function', 'adapter 全局入口已挂到 window.LRYEditor');
/* URL 适配器:query 串基址的端点拼接(CMS 集成形态);上传表单只带可序列化字段
   (onProgress 回调、未定义的 module 不进表单)。fetch 在 Node 全局,桩掉看入参 */
{
  const { createUrlAdapter: mk, memoryAdapter: mem } = await import('../src/adapters.js');
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen.push({ url, keys: [...init.body.keys()] }); return { json: async () => ({ status: 1, data: { url: '/up/a.png' } }) }; };
  try {
    const up = await mk({ base: '/index.php?m=attachment&c=lryeditor' })
      .upload(new File(['x'], 'a.png', { type: 'image/png' }), () => {}, { filetype: 1, module: undefined, onProgress: () => {} });
    ok(up.url === '/up/a.png' && seen[0].url === '/index.php?m=attachment&c=lryeditor&a=upload', 'url 适配器: query 串基址的上传端点(' + (seen[0] && seen[0].url) + ')');
    ok(seen[0].keys.includes('file') && seen[0].keys.includes('filetype') && !seen[0].keys.includes('onProgress') && !seen[0].keys.includes('module'),
      'url 适配器: 上传表单只带可序列化字段(' + seen[0].keys.join(',') + ')');
    globalThis.fetch = async (url) => { seen.push({ url }); return { json: async () => ({ status: 1, data: { list: [], total: 0 } }) }; };
    await mk({ base: '/index.php?m=attachment&c=lryeditor', listUrl: '/index.php?m=attachment&c=lryeditor&a=lists' }).list(1, 0);
    ok(seen[1].url === '/index.php?m=attachment&c=lryeditor&a=lists&filetype=1&start=0', 'url 适配器: 在线管理端点(' + seen[1].url + ')');
    /* REST 基址同样要正确拼接 action 与查询串 */
    globalThis.fetch = async (url) => { seen.push({ url }); return { ok: true, json: async () => ({ status: 1, data: { url: '/up/rest.png' } }) }; };
    await mk({ base: '/api/editor' }).upload(new File(['x'], 'rest.png', { type: 'image/png' }));
    ok(seen[seen.length - 1].url === '/api/editor/upload', 'url 适配器:REST 上传端点(' + seen[seen.length - 1].url + ')');
    await mk({ base: '/api/editor' }).list(1, 0);
    ok(seen[seen.length - 1].url === '/api/editor/list?filetype=1&start=0', 'url 适配器:REST 列表查询串(' + seen[seen.length - 1].url + ')');
    /* SSE:跨网络包的同一条 data 帧要等半包拼齐后再解析,两类 delta 都要回调 */
    const encoder = new TextEncoder();
    const aiChunks = [
      'data: {"choices":[{"delta":{"content":"你"}}]}\n',
      'data: {"type":"da',
      'ta","data":"好"}\n',
      'data: [DONE]\n'
    ].map((s) => encoder.encode(s));
    let aiIndex = 0;
    globalThis.fetch = async () => ({
      ok: true, status: 200,
      body: { getReader: () => ({ read: async () => aiIndex < aiChunks.length ? { done: false, value: aiChunks[aiIndex++] } : { done: true } }) }
    });
    const aiDeltas = [];
    const aiText = await mk({ aiUrl: '/api/ai' }).ai([{ role: 'user', content: 'hi' }], { onDelta: (d) => aiDeltas.push(d) });
    ok(aiText === '你好' && aiDeltas.join('') === '你好', 'url 适配器:AI SSE 半包解析与两类 delta(' + aiText + ')');
    /* 外部 AbortSignal 必须透传到 fetch */
    let abortSeen = false;
    globalThis.fetch = async (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    const abortCtrl = new AbortController();
    const abortedRequest = mk({ aiUrl: '/api/ai' }).ai([], { signal: abortCtrl.signal });
    abortCtrl.abort();
    try { await abortedRequest; } catch (e) { abortSeen = /aborted/.test(e.message); }
    ok(abortSeen, 'url 适配器:AI 请求支持外部取消');
    /* 分片 init/part/finish:单片失败重试,进度按已完成分片推进 */
    const chunkCalls = [], chunkProgress = [];
    let failedPart = false;
    globalThis.fetch = async (url, init) => {
      const op = init.body.get('op');
      chunkCalls.push({ url, op, index: init.body.get('index'), csrf: init.body.get('lry_csrf_token') });
      if (op === 'init') return { ok: true, json: async () => ({ status: 1, data: { upload_id: 'u1', chunk_size: 3, chunk_total: 2 } }) };
      if (op === 'finish') return { ok: true, json: async () => ({ status: 1, data: { url: '/up/chunk.bin' } }) };
      if (!failedPart) { failedPart = true; return { ok: true, json: async () => ({ status: 0, message: '临时失败' }) }; }
      return { ok: true, json: async () => ({ status: 1, data: {} }) };
    };
    const chunkResult = await mk({ base: '/api/editor', chunked: true, csrfToken: 'tok', retryDelay: 0 })
      .uploadChunk(new File(['abcdef'], 'a.bin'), { filetype: 2, module: 'forum', onProgress: (p) => chunkProgress.push(p) });
    ok(chunkResult.url === '/up/chunk.bin' && chunkProgress.join(',') === '50,100', 'url 适配器:分片上传完成与进度(' + chunkProgress.join(',') + ')');
    ok(chunkCalls.length === 5 && chunkCalls[0].op === 'init' && chunkCalls.filter((c) => c.op === null).length === 3 && chunkCalls[chunkCalls.length - 1].op === 'finish'
      && chunkCalls.every((c) => c.url === '/api/editor/upload_chunk' && c.csrf === 'tok'), 'url 适配器:分片重试与 finish 协议');
    /* 路径式端点:母体 v1.5.0 起后端改用 /attachment/api/upload.html 形态,suffix 负责补后缀 */
    globalThis.fetch = async (url) => { seen.push({ url }); return { ok: true, text: async () => JSON.stringify({ status: 1, data: { url: '/up/p.png', list: [], total: 0 } }) }; };
    await mk({ base: '/attachment/api', suffix: '.html' }).upload(new File(['x'], 'p.png', { type: 'image/png' }));
    ok(seen[seen.length - 1].url === '/attachment/api/upload.html', 'url 适配器:路径式端点补 suffix(' + seen[seen.length - 1].url + ')');
    await mk({ base: '/attachment/api/', suffix: '.html' }).list(1, 0);
    ok(seen[seen.length - 1].url === '/attachment/api/list.html?filetype=1&start=0', 'url 适配器:路径式列表端点(基址尾斜杠不重复,' + seen[seen.length - 1].url + ')');
    /* 响应解析:text() 优先——网关返回的 HTML 错误页不会被当成成功,也不把 JSON 语法错误原样抛给用户 */
    const failMsg = async (resp) => { globalThis.fetch = async () => resp; try { await mk({ base: '/api/editor' }).upload(new File(['x'], 'a.png')); return ''; } catch (e) { return e.message; } };
    const gateway = await failMsg({ ok: false, status: 502, text: async () => '<html><body>502 Bad Gateway</body></html>' });
    ok(/HTTP 502/.test(gateway), 'url 适配器:HTML 错误页给出 HTTP 状态(' + gateway + ')');
    const notJson = await failMsg({ ok: true, text: async () => '<html>登录页</html>' });
    ok(/格式异常/.test(notJson), 'url 适配器:2xx 但非 JSON 明确报错(' + notJson + ')');
    const serverMsg = await failMsg({ ok: false, status: 500, text: async () => JSON.stringify({ status: 0, message: '附件类型不允许' }) });
    ok(serverMsg === '附件类型不允许', 'url 适配器:服务端 message 原样透出(' + serverMsg + ')');
    /* 仅有 json() 的响应对象(旧桩 / 旧环境)仍可解析 */
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ status: 1, data: { url: '/up/legacy.png' } }) });
    ok((await mk({ base: '/api/editor' }).upload(new File(['x'], 'a.png'))).url === '/up/legacy.png', 'url 适配器:无 text() 时退回 json()');
    /* 书签卡「获取信息」:POST 表单 url,响应沿用同一套解包;未配置端点时明确报错 */
    globalThis.fetch = async (url, init) => {
      seen.push({ url, method: init.method, urlField: init.body.get('url'), csrf: init.body.get('lry_csrf_token') });
      return { ok: true, text: async () => JSON.stringify({ status: 1, data: { url: 'https://example.com/a', title: '网页标题', desc: '简介', icon: '' } }) };
    };
    const meta = await mk({ bookmarkMetaUrl: '/attachment/editor/meta.html', csrfToken: 'tok' }).bookmarkMeta('https://example.com/a');
    const metaCall = seen[seen.length - 1];
    ok(meta.title === '网页标题' && meta.desc === '简介' && metaCall.url === '/attachment/editor/meta.html' && metaCall.method === 'POST' && metaCall.urlField === 'https://example.com/a' && metaCall.csrf === 'tok',
      'url 适配器:bookmarkMeta 端点 / 表单 / CSRF(' + JSON.stringify(metaCall) + ')');
    globalThis.fetch = async () => ({ ok: true, text: async () => JSON.stringify({ status: 0, message: '抓取超时' }) });
    const metaFail = await (async () => { try { await mk({ bookmarkMetaUrl: '/x' }).bookmarkMeta('https://example.com/a'); return ''; } catch (e) { return e.message; } })();
    ok(metaFail === '抓取超时', 'url 适配器:bookmarkMeta 失败原因透出(' + metaFail + ')');
    const noMeta = await (async () => { try { await mk({}).bookmarkMeta('https://example.com/a'); return ''; } catch (e) { return e.message; } })();
    ok(/bookmarkMetaUrl/.test(noMeta), 'url 适配器:未配置 bookmarkMetaUrl 时不去猜地址(' + noMeta + ')');
  } finally { globalThis.fetch = realFetch; }
  /* 无 FileReader 的环境(Node / SSR):图转存走 Buffer 兜底 */
  if (typeof globalThis.FileReader === 'undefined') {
    const r = await mem.catch(['data:text/plain;base64,aGVsbG8=']);
    ok(r.list[0].state === 'SUCCESS' && r.list[0].url === 'data:text/plain;base64,aGVsbG8=', 'memory 适配器: 无 FileReader 环境下图转存走 Buffer 兜底(' + r.list[0].state + ')');
  }
}

inst.destroy();
ok(!doc.querySelector('.lry-editor'), 'destroy cleanup');

/* =====================================================================
 * 适配器贯穿:每个实例的 adapter 必须在该实例的每个上传/列表/抓图入口生效
 * (拖入/粘贴、对话框上传、在线管理、图转存)。合并站内版时这些调用点都必须
 * 带上实例——漏掉会静默回落到全局适配器。
 * ==================================================================== */
const calls = [];
const probe = {
  name: 'probe',
  async upload(file, onProgress, extra) { calls.push(['upload', file.name, extra.filetype]); return { url: '/probe/' + file.name, title: file.name, size: file.size, filetype: extra.filetype }; },
  async list(filetype) { calls.push(['list', filetype]); return { list: [{ url: '/probe/g.png', title: 'g.png' }], total: 1 }; },
  async catch(sources) { calls.push(['catch', sources[0]]); return { state: 'SUCCESS', list: sources.map((s) => ({ state: 'SUCCESS', url: '/probe/c.png', source: s })) }; },
  async ai() { calls.push(['ai']); return '## 标题\n\n- 项一\n\n```js\nconsole.log("<b>")\n```'; }
};
const host = doc.createElement('div'); doc.body.appendChild(host);
const P = w.LRYEditor.create({ mount: host, textarea: 'p1', value: '<p>文字</p><p><img src="/x/a.png"></p><p><img src="https://ext.example/a.png"></p>', adapter: probe });
await tick(); /* 粘贴/拖拽监听在 Tiptap 的 create 事件(下一拍)里挂载 */
const paste = (inst2, sel, flavors, files) => {
  if (sel != null) inst2.editor.chain().setTextSelection(sel).run();
  const ev = new w.Event('paste', { bubbles: true, cancelable: true });
  ev.clipboardData = { getData: (t) => (flavors && flavors[t]) || '', files: files || [] };
  inst2.editor.view.dom.dispatchEvent(ev);
  return ev;
};
const drop = async (inst2, files) => {
  const ev = new w.MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
  ev.dataTransfer = { files };
  inst2.editor.view.dom.dispatchEvent(ev);
  await tick();
};
const I = w.LRYEditor._internals;
ok(!!I, 'window.LRYEditor._internals(纯逻辑测试钩子)');

/* 独立画板布局层:与编辑器共用同一份序列化,emoji/尖括号不会破坏 HTML 或 utf8 存储 */
w.eval(fs.readFileSync(new URL('../dist/lry-diagram-layout.js', import.meta.url), 'utf8'));
const DL = w.LryDiagramLayout;
ok(!!DL && DL.LAYOUT_VERSION === 1, '画板布局层独立构建可用');
const diagramSrc = 'graph TD\n  A-->B';
const diagramLayout = { v: 1, n: { A: [12.345, 20] }, items: [{ id: 's1', k: 'sticker', x: 3, y: 4, s: 40, t: '😀<&' }] };
const diagramEncoded = DL.attachLayout(diagramSrc, diagramLayout);
ok(DL.stripLayout(diagramEncoded) === diagramSrc && !!DL.parseLayout(diagramEncoded).n.A, '画板布局:写入图源并可解析');
const diagramJsonLine = diagramEncoded.split('\n').pop();
ok(!/😀|<|>/.test(diagramJsonLine) && DL.parseLayout(diagramEncoded).items[0].t === '😀<&', '画板布局:四字节字符与 HTML 尖括号转义后无损还原');
ok(DL.attachLayout(diagramSrc + '\r\n%% lry-layout v1\r\n%% {"v":1}', DL.emptyLayout()) === diagramSrc, '画板布局:空布局移除旧块并保留原源码');
const hostileSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
DL.renderItems(hostileSvg, { byKey: {} }, [
  { id: 't', k: 'text', t: '安全文字', c: 'red;background-image:url(https://evil.example/x)' },
  { id: 's', k: 'shape', fc: 'url(https://evil.example/x)', sc: '#123456' },
  { id: 'i', k: 'image', src: 'javascript:alert(1)' }
]);
const hostileMarkup = hostileSvg.outerHTML;
ok(!/background-image|javascript:|evil\.example/.test(hostileMarkup) && /color:\s*(?:#1f2329|rgb\(31, 35, 41\))/.test(hostileMarkup) && /fill="#ffffff"/.test(hostileMarkup), '画板布局:恶意颜色与图片协议被过滤');

/* 拖入图片与视频:走该实例的 adapter */
await drop(P, [new w.File(['i'], 'd.png', { type: 'image/png' }), new w.File(['v'], 'd.mp4', { type: 'video/mp4' })]);
ok(/<img src="\/probe\/d\.png"/.test(P.getContent()) && /<video[^>]*src="\/probe\/d\.mp4"/.test(P.getContent()), '拖入图片/视频:经实例 adapter 上传并插入(' + calls.filter((c) => c[0] === 'upload').map((c) => c[1]).join(',') + ')');
ok(calls.some((c) => c[0] === 'upload' && c[1] === 'd.mp4' && c[2] === 2), '视频以 filetype 2 交给 adapter');
calls.length = 0;
P.editor.chain().focus('end').run(); /* 上一步拖入已改变文档结构:不写死位置 */
paste(P, null, null, [new w.File(['i'], 'p.png', { type: 'image/png' })]);
await tick();
ok(calls.some((c) => c[0] === 'upload' && c[1] === 'p.png'), '粘贴截图文件:经实例 adapter 上传');
/* 官方 Image 扩展默认不解析 data: 地址(allowBase64=false),此前带来两个存量缺陷,均已修:
   - 默认 memory 适配器把图片存成 dataURI,带图的内容重新载入时图片整张丢掉;
   - 富文本粘贴里的 data: 图片在解析阶段就被丢弃,「延迟转存」从未触发过。
   jsdom 窗口没有 fetch(转存要把 data: 地址取成 blob),这里借 Node 的 */
const RT = w.LRYEditor.create({ mount: host, textarea: 'rt', value: '<p>锚点</p>', wordCount: false });
await tick();
RT.editor.chain().setTextSelection(3).run();
paste(RT, null, null, [new w.File(['i'], 'p.png', { type: 'image/png' })]);
await tick(60);
const savedWithImg = RT.getContent();
RT.setContent(savedWithImg);
ok(/<img src="data:image\/png;base64,/.test(savedWithImg) && RT.getContent() === savedWithImg, '默认 memory 流程:带 dataURI 图片的内容重新载入后逐字节一致');
RT.setContent('<p><img src="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 onload=%22alert(1)%22></svg>"><img src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="><img src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=="></p>');
ok(RT.getContent() === '<p><img src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=="></p>', '图片解析:data: 地址只放行栅格图,SVG / text/html 不解析(' + RT.getContent().slice(0, 70) + ')');
RT.destroy();
w.fetch = (u, i) => globalThis.fetch(u, i);
calls.length = 0;
const PX = w.LRYEditor.create({ mount: host, textarea: 'px', value: '<p>锚点</p>', wordCount: false, adapter: probe });
await tick();
PX.editor.chain().setTextSelection(3).run();
paste(PX, null, { 'text/html': '<p>图文<b>混排</b><img src="data:image/png;base64,aQ=="></p>', 'text/plain': '图文混排' }, null);
await tick(300);
ok(calls.some((c) => c[0] === 'upload' && /^paste-.*\.png$/.test(c[1])) && PX.getContent() === '<p>锚点图文<strong>混排</strong><img src="/probe/' + calls[0][1] + '"></p>',
  '富文本粘贴:data: 图片延迟转存到实例 adapter,文字格式保留(' + PX.getContent() + ')');
PX.destroy();
/* 新建实例会抢走焦点:isImageSelected 等判定要求编辑器处于聚焦态,把焦点还给 P */
P.editor.view.focus();
/* 工具栏「图转存」:外链图抓取(catch)经实例 adapter */
calls.length = 0;
P.wrapper.querySelector('[data-cmd=wordimage]').click();
await tick(40);
ok(calls.some((c) => c[0] === 'catch') && /\/probe\/c\.png/.test(P.getContent()), '图转存:catch 经实例 adapter(' + JSON.stringify(calls.map((c) => c[0])) + ')');
/* 图片上下文条 */
let imgPos = -1;
P.editor.state.doc.descendants((n, p) => { if (imgPos < 0 && n.type.name === 'image') imgPos = p; });
P.editor.chain().setNodeSelection(imgPos).run();
ok(imgPos >= 0 && P._ctxApi && P._ctxApi.isImageSelected() && I.resolveContext(P.editor).type === 'image', '上下文条:图片选中判定');
const imgTools = I.contextTools(P, I.resolveContext(P.editor));
ok(imgTools.length >= 12 && ['宽度 50%', '左浮动', '说明文字', '替换图片'].every((t) => imgTools.some((x) => (x.title || '').indexOf(t) === 0)), '图片条按钮齐全(' + imgTools.length + ')');
imgTools.find((x) => x.title === '宽度 50%').run();
ok(/<img[^>]* width="\d+"/.test(P.getContent()), '图片条宽度 50% 写 width');
/* 对话框上传入口(单图上传):file input 的 change 走实例 adapter。
   jsdom 弹不出文件框:临时接管 input.click,直接注入文件并触发 change */
calls.length = 0;
const origCreate = doc.createElement.bind(doc);
doc.createElement = function (tag, ...rest) {
  const el = origCreate(tag, ...rest);
  if (String(tag).toLowerCase() === 'input') el.click = function () {};
  return el;
};
P.wrapper.querySelector('[data-cmd=simpleupload]').click();
const fileInput = [...P.wrapper.querySelectorAll('input[type=file]')].pop();
if (fileInput) {
  Object.defineProperty(fileInput, 'files', { value: [new w.File(['i'], 's.png', { type: 'image/png' })], configurable: true });
  fileInput.dispatchEvent(new w.Event('change'));
  await tick(30);
}
doc.createElement = origCreate;
ok(calls.some((c) => c[0] === 'upload' && c[1] === 's.png') && /\/probe\/s\.png/.test(P.getContent()), '对话框单图上传:经实例 adapter 并插入');
/* 在线管理列表:经实例 adapter */
calls.length = 0;
P.wrapper.querySelector('[data-cmd=insertimage]').click();
await tick(30);
ok(calls.some((c) => c[0] === 'list') && !!doc.querySelector('.lry-gallery-item'), '在线管理列表:经实例 adapter(probe 返回的图出现在画廊)');
doc.querySelectorAll('.lry-dialog-x').forEach((x) => x.click());
await tick(200);
/* AI 结果智能插入(面板请求经 adapter.ai,此处直接验插入逻辑) */
w.eval(fs.readFileSync(new URL('../third-party/showdown.js', import.meta.url), 'utf8'));
await I.insertAiResult(P, '## 标题\n\n- 项一\n\n```js\nconsole.log("<b>")\n```');
ok(/<h2>标题<\/h2>/.test(P.getContent()) && /<ul>/.test(P.getContent()) && /&lt;b&gt;/.test(P.getContent()), 'AI 结果 Markdown 智能插入(代码里的标签保持为文本)');
const beforeDiv = (P.getContent().match(/<div/g) || []).length;
await I.insertAiResult(P, 'const a = "<div>";');
ok(/&lt;div&gt;/.test(P.getContent()) && (P.getContent().match(/<div/g) || []).length === beforeDiv, 'AI 纯文本结果按文本插入,不把 <div> 吞成真标签');
await I.insertAiResult(P, '%%{init: {"theme":"base"}}%%\ngraph TD\n  A-->B');
ok(/<pre class="lry-mermaid">%%\{init:/.test(P.getContent()) && /A--&gt;B/.test(P.getContent()), 'AI 结果:跳过 Mermaid 前置指令仍识别为画板');

/* 公式解析/原位编辑/形态切换/文末落位与折叠块开合 */
const M = w.LRYEditor.create({ mount: host, textarea: 'math', value: '<p>前 \\(x\\) 后</p><p class="lry-math lry-math-block">\\[y\\]</p><p></p>', wordCount: false });
let inlineMathPos = -1, blockMathPos = -1;
M.editor.state.doc.descendants((n, p) => {
  if (n.type.name === 'lryMathInline' && inlineMathPos < 0) inlineMathPos = p;
  if (n.type.name === 'lryMathBlock' && blockMathPos < 0) blockMathPos = p;
});
ok(inlineMathPos >= 0 && blockMathPos >= 0 && /<span class="lry-math">\\\(x\\\)<\/span>/.test(M.getContent()), '公式:裸定界符归一为可编辑节点');
M.editor.chain().setNodeSelection(blockMathPos).run();
ok(!!I.selectedMath(M.editor) && I.resolveContext(M.editor).type === 'math' && I.contextTools(M, I.resolveContext(M.editor)).length >= 5, '公式:节点选区命中公式上下文条');
ok(I.setMathForm(M.editor, false) && !/<p class="lry-math lry-math-block"/.test(M.getContent()), '公式:块级切换为行内并保持节点选中');
M.editor.commands.setContent('<p>正文</p>');
M.editor.chain().focus('end').run();
const insertedMathPos = I.applyMath(M.editor, 'E=mc^2', true, null, null);
ok(insertedMathPos !== null && /<p class="lry-math lry-math-block">\\\[E=mc\^2\\\]<\/p><p><\/p>$/.test(M.getContent())
  && M.editor.state.selection.$from.parent.type.name === 'paragraph', '公式:文末块级公式后自动补可写段落');
const Fold = w.LRYEditor.create({ mount: host, textarea: 'fold', value: '<div class="lry-fold"><div class="lry-fold-head">标题</div><div class="lry-fold-body"><p>正文</p></div></div>', wordCount: false });
let foldTextPos = -1;
Fold.editor.state.doc.descendants((n, p) => { if (n.isText && n.text === '正文') foldTextPos = p; });
Fold.editor.chain().setTextSelection(foldTextPos).run();
Fold.editor.commands.toggleFold();
ok(/lry-fold-close/.test(Fold.getContent()), '折叠块:正文内可切换为收起');
Fold.editor.commands.toggleFold();
ok(!/lry-fold-close/.test(Fold.getContent()), '折叠块:标题内可再次展开');
const Dg = w.LRYEditor.create({ mount: host, textarea: 'diagram', value: '<pre class="lry-mermaid">graph TD\n  A--&gt;B</pre>', wordCount: false });
ok(!!Dg.wrapper.querySelector('.lry-diagram') && !!Dg.wrapper.querySelector('.lry-diagram-tabs') && Dg.getContent() === '<pre class="lry-mermaid">graph TD\n  A--&gt;B</pre>', '画板:可视化编辑 DOM 接入且存储契约不变');
/* Markdown 容器可嵌套,折叠/分栏/画板导出再导入不丢外壳 */
const mdCore = await import('../src/md-core/index.js');
const { normalizeYuqueHtml } = await import('../src/md/ensure.js');
const prevDocument = globalThis.document, prevWindow = globalThis.window, prevShowdown = globalThis.showdown;
globalThis.document = doc; globalThis.window = w; globalThis.showdown = w.showdown;
try {
  const nestedMd = ':::fold 标题\n:::cols 2\n:::col\n```mermaid\ngraph TD\n  A-->B\n```\n:::\n:::col\n- 列表项\n:::\n:::\n:::';
  const nestedHtml = normalizeYuqueHtml(mdCore.markdownToHtml(nestedMd, {}));
  const nestedBack = mdCore.htmlToMarkdown(nestedHtml, { richFormat: true });
  ok(/lry-fold/.test(nestedHtml) && /lry-cols/.test(nestedHtml) && /lry-mermaid/.test(nestedHtml), 'Markdown:嵌套折叠/分栏/画板导入');
  ok(/:::fold 标题/.test(nestedBack) && /:::cols 2/.test(nestedBack) && /```mermaid/.test(nestedBack), 'Markdown:嵌套容器与画板类型导出保真');
} finally {
  if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
  if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
  if (prevShowdown === undefined) delete globalThis.showdown; else globalThis.showdown = prevShowdown;
}

/* Markdown 文件导入:工具栏入口、格式校验、直接转换与原有粘贴入口 */
const MI = w.LRYEditor.create({ mount: host, textarea: 'md_import', value: '<p>导入前内容</p>', wordCount: false });
const importButton = MI.wrapper.querySelector('[data-cmd="contentimport"]');
ok(!!importButton, 'Markdown 导入:工具栏显示文件导入按钮');
const openImport = async () => {
  importButton.click();
  await tick(40);
  return [...doc.querySelectorAll('.lry-dialog')].pop();
};
const chooseFile = async (input, name, content) => {
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [new w.File([content], name, { type: 'text/markdown' })]
  });
  input.dispatchEvent(new w.Event('change', { bubbles: true }));
  await tick(100);
};
let importDialog = await openImport();
let importInput = importDialog && importDialog.querySelector('input[type="file"]');
ok(!!importInput, 'Markdown 导入:对话框包含文件选择控件');
ok(!!importInput && /\.md/.test(importInput.accept) && /\.markdown/.test(importInput.accept), 'Markdown 导入:接受 .md/.markdown');
const beforeImport = MI.getContent();
await chooseFile(importInput, 'notes.txt', '# 不应导入');
ok(MI.getContent() === beforeImport && !!doc.querySelector('.lry-dialog'), 'Markdown 导入:拒绝非 Markdown 文件且保留对话框');
ok(w.__toasts.some((message) => /仅支持/.test(message)), 'Markdown 导入:非 Markdown 文件有明确提示');
await chooseFile(importInput, 'empty.md', '  \n');
ok(MI.getContent() === beforeImport && !!doc.querySelector('.lry-dialog'), 'Markdown 导入:拒绝空文件且内容不变');
ok(w.__toasts.some((message) => /文件为空/.test(message)), 'Markdown 导入:空文件有明确提示');
await chooseFile(importInput, 'guide.md', '# 文件标题\n\n**文件正文**\n\n- 项目甲\n- 项目乙');
await tick(160);
let importedHtml = MI.getContent();
ok(/<h1[^>]*>文件标题/.test(importedHtml) && /<strong>文件正文<\/strong>/.test(importedHtml), 'Markdown 导入:.md 转换为标题和加粗');
ok(/<li>项目甲<\/li>/.test(importedHtml) && /<li>项目乙<\/li>/.test(importedHtml), 'Markdown 导入:列表结构保留');
ok(!doc.querySelector('.lry-dialog'), 'Markdown 导入:成功后关闭对话框');
importDialog = await openImport();
importInput = importDialog.querySelector('input[type="file"]');
await chooseFile(importInput, 'README.MARKDOWN', '## 扩展名导入\n\n第二份内容');
await tick(160);
importedHtml = MI.getContent();
ok(/<h2[^>]*>扩展名导入/.test(importedHtml) && importedHtml.includes('第二份内容'), 'Markdown 导入:大写 .MARKDOWN 可导入');
importDialog = await openImport();
const importText = importDialog.querySelector('textarea');
importText.value = '### 粘贴导入\n\n**粘贴正文**\n\n```mermaid\ngraph TD\nA-->B\n```';
importDialog.querySelector('.lry-dialog-foot .lry-btn-primary').click();
await tick(160);
importedHtml = MI.getContent();
ok(/<h3[^>]*>粘贴导入/.test(importedHtml) && /<strong>粘贴正文<\/strong>/.test(importedHtml), 'Markdown 导入:原有粘贴入口仍可用');
ok(/<pre class="lry-mermaid">graph TD\nA--&gt;B<\/pre>/.test(importedHtml), 'Markdown 导入:粘贴内容归一画板契约');
ok(!doc.querySelector('.lry-dialog'), 'Markdown 导入:粘贴成功后关闭对话框');
MI.destroy();

/* Markdown 源码输入/删除后同步预览,焦点必须留在源码栏 */
const MF = w.LRYEditor.create({ mount: host, textarea: 'md_focus', value: '<p>焦点验证</p>', wordCount: false });
await MF.mdApi.toggle();
await tick(80);
const mdSource = doc.querySelector('.lry-md-src');
mdSource.focus();
mdSource.setRangeText('新增', mdSource.value.length, mdSource.value.length, 'end');
mdSource.dispatchEvent(new w.Event('input'));
await tick(400);
ok(doc.activeElement === mdSource, 'Markdown 分栏:源码输入同步后焦点保留');
ok(MF.getContent().includes('新增'), 'Markdown 分栏:源码输入仍同步到预览');
mdSource.setRangeText('', mdSource.value.length - 2, mdSource.value.length, 'end');
mdSource.dispatchEvent(new w.Event('input'));
await tick(400);
ok(doc.activeElement === mdSource, 'Markdown 分栏:源码删除同步后焦点保留');
ok(!MF.getContent().includes('新增'), 'Markdown 分栏:源码删除仍同步到预览');
MF.destroy();

/* =====================================================================
 * v1.2 功能(同步自站内版)
 * ==================================================================== */
/* 表格上下文条 + 单元格背景 + 列宽拖拽 */
const T = w.LRYEditor.create({ mount: host, textarea: 't2', value: '<table><tbody><tr><td>甲</td><td>乙</td></tr><tr><td>丙</td><td>丁</td></tr></tbody></table>', wordCount: false });
T.editor.chain().setTextSelection(4).run(); /* 单元格内段落的首字符前(位置 3 是段落边界,非法) */
const tc = I.resolveContext(T.editor);
ok(tc && tc.type === 'table' && I.contextTools(T, tc).length >= 13, '表格上下文条判定与按钮');
I.setCellBackground(T.editor, '#fff3cd');
ok(/background-color:\s*(#fff3cd|rgb\(255, 243, 205\))/.test(T.getContent()) && !/bgcolor/.test(T.getContent()), '单元格背景走 style');
T.editor.view.dom.querySelectorAll('.lry-col-resize')[0].dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 100 }));
doc.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 180 }));
doc.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
ok(/<td width="\d+"/.test(T.getContent()), '列宽拖拽写入 width');

/* 斜杠面板:行首 "/" 触发、文档驱动过滤、回车选中 */
const S = w.LRYEditor.create({ mount: host, textarea: 't3', value: '<p>x</p>', wordCount: false });
S.editor.chain().setTextSelection(1).run();
S.editor.commands.insertContent('/');
ok(!!doc.querySelector('.lry-slash-pop'), '斜杠面板:行首 "/" 弹出');
S.editor.commands.insertContent('表格');
const labels = [...doc.querySelectorAll('.lry-slash-item .lry-menu-text')].map((e) => e.textContent);
ok(labels[0] === '表格', '斜杠面板:过滤"表格"最佳匹配居首(' + labels.join(',') + ')');
S.editor.view.dom.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
ok(/<table/.test(S.getContent()) && !/\/表格/.test(S.editor.state.doc.textContent) && !doc.querySelector('.lry-slash-pop'), '斜杠面板:回车插入表格,残字不留');
ok(I.matchItems(I.buildGroups(), 'todo')[0].it.label === '任务列表' && I.isTrigger({ parentType: 'codeBlock', parentOffset: 1, oldPos: 1, newPos: 2, oldEmpty: true }) === null, '斜杠面板:别名过滤;代码块内不触发');

/* 查找匹配(跨样式)+ 浮动条替换 */
const F = w.LRYEditor.create({ mount: host, textarea: 't4', value: '<p>Hello <strong>hel</strong>lo world</p>', wordCount: false });
ok(I.collectMatches(F.editor.state.doc, 'hello').matches.length === 2, '查找:跨 mark 边界匹配');
ok(I.collectMatches(F.editor.state.doc, 'hel+o', { regex: true }).matches.length === 2 && !!I.collectMatches(F.editor.state.doc, '(', { regex: true }).error, '查找:正则与非法正则');
F.findApi.open();
const fb = F.wrapper.querySelector('.lry-findbar');
fb.querySelector('.lry-find-q').value = 'hello';
fb.querySelector('.lry-find-q').dispatchEvent(new w.Event('input'));
fb.querySelector('[title^="展开"]').click();
fb.querySelector('.lry-find-r').value = 'hi';
fb.querySelectorAll('.lry-find-rep .lry-btn')[1].click();
ok(F.editor.state.doc.textContent === 'hi hi world', '查找条:全部替换(' + F.editor.state.doc.textContent + ')');
F.findApi.close(false);

/* 自动排版 / 统计 / 导出 / 网址校验 */
const AT = w.LRYEditor.create({ mount: host, textarea: 't5', value: '<p>\u3000甲\u3000</p><p></p><p></p><pre class="brush:js;toolbar:false;">  x</pre>', wordCount: false });
const atTr = AT.editor.state.tr;
const atStat = I.typesetDoc(atTr, { emptyParas: true, trimSpaces: true, mergeBlank: true });
AT.editor.view.dispatch(atTr);
ok(atStat && atStat.trimmed >= 1 && AT.getContent() === '<p>甲</p><pre class="brush:js;toolbar:false;">  x</pre>', '自动排版:清空格、删空段,代码块缩进不动(' + AT.getContent() + ')');
const st = I.computeStats(w.LRYEditor.create({ mount: host, textarea: 't6', value: '<h1>标题</h1><p>Hello world 你好,世界!</p>', wordCount: false }).editor.state.doc);
ok(st.cjk === 6 && st.latin === 2 && st.headings === 1 && st.paragraphs === 1 && st.minutes === 1, '字数统计(' + JSON.stringify(st) + ')');
ok(I.buildDocument('t', '<p>x</p>', true).indexOf('schemas-microsoft-com:office:word') > 0 && I.buildDocument('t', '<p>x</p>', false).indexOf('<!DOCTYPE html>') === 0, '导出:Word 带 Office 命名空间头;网页为完整文档');
ok(I.normalizeHref('javascript:alert(1)').error && I.normalizeHref('www.a.com/x').href === 'https://www.a.com/x', '网址校验');

/* 代码块:Tab 缩进、空行回车跳出、粘贴识别 */
const C = w.LRYEditor.create({ mount: host, textarea: 't7', value: '<pre class="brush:js;toolbar:false;">a\n  b</pre>', wordCount: false });
C.editor.view.focus();
C.editor.chain().setTextSelection({ from: 1, to: 6 }).run();
const cTr = C.editor.state.tr;
ok(I.indentCode(cTr, 1) && cTr.doc.firstChild.textContent === '\ta\n\t  b', '代码块多行选区 Tab 缩进');
const E = w.LRYEditor.create({ mount: host, textarea: 't8', value: '<pre class="brush:js;toolbar:false;">a</pre>', wordCount: false });
E.editor.chain().setTextSelection(2).run();
const press = () => E.editor.view.dom.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
press(); press();
ok(E.getContent() === '<pre class="brush:js;toolbar:false;">a</pre><p></p>' && E.editor.state.selection.$from.parent.type.name === 'paragraph', '代码块:连按两次回车跳出(' + E.getContent() + ')');
ok(I.detectLanguage('<?php\nfunction f($a) {\n  echo $a;\n}\n') === 'php' && I.detectLanguage('这是一段说明\n不是代码的两行文字内容\n') === null, '粘贴识别:确定性特征,普通文字不猜');
ok(I.tokenize('const a = 1;', 'js').length === 0, '高亮组件未加载时不高亮(不报错)');

/* 预告下一行 + 文末空白点击 */
const N = w.LRYEditor.create({ mount: host, textarea: 't9', value: '<p>段落</p><pre class="brush:js;toolbar:false;">a</pre>', wordCount: false });
ok(!!N.wrapper.querySelector('.lry-next-line') && I.blankClickAction(N.editor.state.doc) === 'insert', '预告下一行:末块为代码块时出现');
N.wrapper.querySelector('.lry-next-add').dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
await tick(20);
ok(N.getContent() === '<p>段落</p><pre class="brush:js;toolbar:false;">a</pre><p></p>' && !!doc.querySelector('.lry-row-menu'), '预告行「+」:新起段落并弹出行菜单');
doc.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
ok(!N.wrapper.querySelector('.lry-next-line') && [...N.wrapper.querySelectorAll('.lry-row-handle:not(.lry-next-add)')].pop().classList.contains('lry-row-handle-next'), '新段落成为待写行,其行柄常显');
N.editor.chain().setContent('<p>段落</p><pre class="brush:js;toolbar:false;">a</pre>').run();
N.editor.view.dom.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
ok(/<\/pre><p><\/p>$/.test(N.getContent()), '点代码块下方空白:其后新起段落');

/* =====================================================================
 * 编辑态高亮:载入随包的 highlight.js 与调色板后着色;语言下拉;粘贴结构
 * ==================================================================== */
w.eval(fs.readFileSync(new URL('../third-party/highlight/lry-code-themes.js', import.meta.url), 'utf8'));
w.eval(fs.readFileSync(new URL('../third-party/highlight/highlight.min.js', import.meta.url), 'utf8'));
const H = w.LRYEditor.create({ mount: host, textarea: 't10', value: '<pre class="brush:js;toolbar:false;theme:monokai;">const a = "x"; // c</pre>', wordCount: false });
await tick(20);
const box = H.wrapper.querySelector('.lry-codebox');
ok(!!w.hljs && !!w.LryCodeThemes && box.classList.contains('theme-monokai'), '随包 highlight.js / 调色板可用,主题类挂到代码块');
const kw = box.querySelector('pre .hljs-keyword');
ok(kw && kw.textContent === 'const' && !!box.querySelector('pre .hljs-string'), '编辑区出现令牌装饰');
ok(H.getContent() === '<pre class="brush:js;toolbar:false;theme:monokai;">const a = "x"; // c</pre>', '着色不进序列化');
box.querySelector('.lry-codebar-lang').click();
const pop = doc.querySelector('.lry-codelang-pop');
ok(!!pop && pop.querySelectorAll('.lry-menu-item').length >= 50, '顶栏语言下拉(' + (pop && pop.querySelectorAll('.lry-menu-item').length) + ' 项)');
const search = pop.querySelector('.lry-codelang-search');
search.value = 'py'; search.dispatchEvent(new w.Event('input'));
pop.querySelector('.lry-menu-item').click();
ok(/brush:python;toolbar:false;theme:monokai;/.test(H.getContent()), '语言下拉:切换语言并保留主题');
/* 粘贴 <pre><code class="language-x">:按块结构插入,语言归一为编辑器标识 */
H.editor.chain().setContent('<p>锚点</p>').run();
paste(H, 3, { 'text/html': '<pre><code class="language-typescript">interface A {}</code></pre>', 'text/plain': 'interface A {}' });
await tick(20);
ok(H.getContent() === '<p>锚点</p><pre class="brush:ts;toolbar:false;">interface A {}</pre>', '粘贴网页形态代码块:按块结构插入(' + H.getContent() + ')');

/* ---------- 工具栏预设(CMS 集成的入口:create({ preset: 'full' | 'mini' })) ----------
 * 配置里有、注册表里没有的命令会被静默跳过——预设只能靠"配置的每个命令都渲染出按钮"来把关 */
const pre = doc.createElement('div');
pre.id = 'pre_host';
doc.body.appendChild(pre);
const mini = w.LRYEditor.create({ mount: '#pre_host', textarea: 'pre_content', preset: 'mini', wordCount: false, elementPath: false });
await tick();
const wantMini = mini.toolbarConfig.flat().filter((x) => x !== '|');
const gotMini = new Set([...doc.querySelectorAll('#pre_host .lry-tool-btn')].map((b) => b.getAttribute('data-cmd')));
ok(wantMini.length === 24 && wantMini.every((c) => gotMini.has(c)), 'preset mini: 配置的 24 个命令全部渲染(缺:' + wantMini.filter((c) => !gotMini.has(c)).join(',') + ')');
ok(!doc.querySelector('#pre_host .lry-wordcount') && !doc.querySelector('#pre_host .lry-elementpath'), 'preset mini: 关闭字数/元素路径时状态栏不出现');
mini.setContent('<p>段落文字</p><pre class="brush:js;toolbar:false;">const a = 1;</pre>');
await tick(20);
ok(!!doc.querySelector('#pre_host .lry-next-line') && typeof mini.findApi === 'object', 'preset mini: 预告下一行 / 查找条同样挂载');
mini.destroy();
const fullp = w.LRYEditor.create({ mount: '#pre_host', textarea: 'pre_content2', preset: 'full' });
await tick();
const fullCommands = fullp.toolbarConfig.flat().filter((x) => x !== '|');
const renderedFull = new Set([...doc.querySelectorAll('#pre_host .lry-tool-btn')].map((b) => b.getAttribute('data-cmd')).filter(Boolean));
/* 91 = 原 90 按钮 + v1.5.0 的「专注 / 打字机模式」 */
ok(fullCommands.length === 91 && fullCommands.every((command) => renderedFull.has(command)) && renderedFull.size === 91,
  'preset full: 配置的 91 个命令全部渲染(缺:' + fullCommands.filter((command) => !renderedFull.has(command)).join(',') + ')');
fullp.destroy();
/* CMS 集成形态(以 YzmCMS 升级包的 form::editor() 为准):挂在既有隐藏 textarea 上、不带 textarea 选项;
   资源平铺在 plugin/lry-editor/(无 dist/),包根由 window.LRY_EDITOR_BASE 指定。
   jsdom 不加载外部脚本,这里只看它去取什么地址 */
w.LRY_EDITOR_BASE = '/common/static/plugin/lry-editor';
const ta = doc.createElement('textarea');
ta.id = 'cms_content';
ta.name = 'content';
ta.setAttribute('style', 'display:none');
ta.value = '<p>旧文</p><pre class="brush:js;toolbar:false;">var a = 1;</pre>';
doc.body.appendChild(ta);
const cms = w.LRYEditor.create({ mount: '#cms_content', height: 400, preset: 'full' });
await tick(80);
ok(w.LRYEditor.get('content') === cms && cms.getContent().includes('<pre class="brush:js;toolbar:false;">var a = 1;</pre>'), 'CMS 形态: 挂在既有 textarea 上,按 name 取回实例并载入其内容');
const taAfter = doc.querySelector('textarea[name=content]');
ok(taAfter && taAfter.id === 'cms_content' && taAfter !== cms.editor.view.dom, 'CMS 形态: 隐藏域保留 name/id(页面既有校验与提交不感知)');
cms.setContent('<p>改</p>');
await tick(260);
ok(taAfter.value === '<p>改</p>', 'CMS 形态: 内容防抖写回原隐藏域(' + taAfter.value + ')');
cms.destroy();
/* 包根只在页面首次需要高亮时求值一次并缓存——主窗口里前面的用例已经触发过,
   LRY_EDITOR_BASE 的取值必须在干净窗口里测 */
const dom2 = new JSDOM('<body></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
const w2 = dom2.window;
w2.Range.prototype.getClientRects = () => [];
w2.Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 });
w2.Text.prototype.getBoundingClientRect = function () { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; };
w2.document.elementFromPoint = () => null;
w2.LRY_EDITOR_BASE = '/common/static/plugin/lry-editor';
w2.eval(fs.readFileSync(new URL('../dist/lry-editor.js', import.meta.url), 'utf8'));
const ta2 = w2.document.createElement('textarea');
ta2.id = 'content';
ta2.name = 'content';
ta2.value = '<p>旧文</p><pre class="brush:js;toolbar:false;">var a = 1;</pre>';
w2.document.body.appendChild(ta2);
const cms2 = w2.LRYEditor.create({ mount: '#content', height: 400, preset: 'full' });
await tick(80);
const hlReq = [...w2.document.querySelectorAll('script[src*="highlight/"]')].map((s) => s.getAttribute('src'));
ok(hlReq.length === 1 && hlReq[0] === '/common/static/plugin/lry-editor/third-party/highlight/lry-code-themes.js',
  'CMS 形态: 高亮资源取自 LRY_EDITOR_BASE 指定的包根(平铺布局,无 dist/)→ ' + hlReq.join(','));
cms2.setContent('<p>公式 <span class="lry-math">\\(x^2\\)</span></p><pre class="lry-mermaid">graph TD\n  A--&gt;B</pre>');
await tick(30);
const engineReq = [...w2.document.querySelectorAll('script[src]')].map((s) => s.getAttribute('src'));
const katexCss = [...w2.document.querySelectorAll('link[data-lry-katex]')].map((s) => s.getAttribute('href'));
ok(engineReq.includes('/common/static/plugin/lry-editor/third-party/katex/katex.min.js')
  && engineReq.includes('/common/static/plugin/lry-editor/third-party/mermaid.min.js')
  && katexCss[0] === '/common/static/plugin/lry-editor/third-party/katex/katex.min.css', 'CMS 形态:KaTeX/Mermaid 同样从 LRY_EDITOR_BASE 包根加载');
cms2.destroy();
dom2.window.close();
ok(!doc.querySelector('textarea[name=content]') || doc.querySelector('textarea[name=content]') === taAfter, 'CMS 形态: destroy 后不残留');

/* 包根按自身 <script src="…/dist/lry-editor.js"> 推断——随包 third-party/ 的默认位置;
   没有脚本标签(npm 引入)时退回 ./。jsdom 的 eval 没有 document.currentScript,这里走的是查询脚本标签的回退路径 */
const bootAt = async (html) => {
  const d = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
  const x = d.window;
  x.Range.prototype.getClientRects = () => [];
  x.Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 });
  x.Text.prototype.getBoundingClientRect = function () { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; };
  x.document.elementFromPoint = () => null;
  x.eval(fs.readFileSync(new URL('../dist/lry-editor.js', import.meta.url), 'utf8'));
  const t = x.document.createElement('textarea');
  t.id = 'content'; t.name = 'content';
  t.value = '<p>旧文</p><pre class="brush:js;toolbar:false;">var a = 1;</pre>';
  x.document.body.appendChild(t);
  const inst = x.LRYEditor.create({ mount: '#content', height: 400, preset: 'full' });
  await tick(80);
  const req = [...x.document.querySelectorAll('script[src*="highlight/"]')].map((s) => s.getAttribute('src'));
  inst.destroy();
  d.window.close();
  return req;
};
ok((await bootAt('<body><script src="/assets/pkg/dist/lry-editor.js"></script></body>')).join() === '/assets/pkg/third-party/highlight/lry-code-themes.js',
  '包根:按 <script src> 推断 dist/ 的上一级');
ok((await bootAt('<body></body>')).join() === './third-party/highlight/lry-code-themes.js', '包根:无脚本标签时退回 ./');

/* =====================================================================
 * v1.5.0(同步自站内版):新块契约、块重排、脚注、表格、专注模式、
 * 历史快照、代码块文件名/换行、地址白名单、对话框、查找替换;
 * 以及书签卡「获取信息」经实例 adapter(站内版在这一处写死了站点端点)。
 * 说明:jsdom 的 Selection API 缺失,范围选区会立刻折叠为空选区
 * (母体文档同样记录了这一点)——依赖范围选区的功能(格式刷等)在 test:browser 里验。
 * ==================================================================== */
const esc = (el) => el.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
const lastDialog = () => [...doc.querySelectorAll('.lry-dialog')].pop();
const mk = (name, value, opts) => w.LRYEditor.create(Object.assign({ mount: host, textarea: name, value, wordCount: false }, opts || {}));
const dialogButton = (dlg, text) => [...dlg.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
const toasts = () => w.__toasts.splice(0);

/* 新契约:存量 HTML → 编辑器 → 再序列化,逐字节不变 */
const TABS_HTML = '<div class="lry-tabs"><div class="lry-tabs-nav"><span class="lry-tab lry-tab-on">标签一</span><span class="lry-tab">标签二</span></div><div class="lry-tabpane"><p>面板甲</p></div><div class="lry-tabpane"><p>面板乙</p></div></div>';
const BM_HTML = '<div class="lry-bookmark"><a class="lry-bookmark-link" href="https://example.com/a" target="_blank" rel="noopener"><span class="lry-bookmark-text"><span class="lry-bookmark-title">标题</span><span class="lry-bookmark-desc">简介</span><span class="lry-bookmark-url">example.com</span></span><img class="lry-bookmark-icon" src="https://example.com/i.png" alt=""></a></div>';
const CODE_HTML = '<pre class="brush:js;toolbar:false;lry-code-wrap" title="a.js">const a = 1;</pre>';
const NB = mk('nb', TABS_HTML + BM_HTML + CODE_HTML);
ok(NB.getContent() === TABS_HTML + BM_HTML + CODE_HTML, '新契约:选项卡 / 书签卡 / 代码块文件名与换行,存量内容往返逐字节不变');

/* 选项卡:增删移改名切换之后,"有且仅有一个激活页签、页签数 = 面板数"始终成立 */
let tabsPos = -1;
NB.editor.state.doc.descendants((n, p) => { if (tabsPos < 0 && n.type.name === 'lryTabs') tabsPos = p; });
const tabsShape = () => {
  const s = { active: -1, on: 0, count: 0, panes: 0, titles: [] };
  NB.editor.state.doc.descendants((n) => {
    if (n.type.name !== 'lryTabs') return true;
    n.firstChild.forEach((c, _o, i) => { s.count++; if (c.attrs.active) { s.on++; s.active = i; } s.titles.push(c.textContent); });
    s.panes = n.childCount - 1;
    return true;
  });
  return s;
};
const sound = (s) => s.on === 1 && s.count === s.panes;
let ts = tabsShape();
ok(ts.count === 2 && ts.on === 1 && ts.active === 0, '选项卡:存量结构解析(有且仅有一个激活页签)');
NB.editor.commands.addTab(tabsPos, '第三页');
ts = tabsShape();
ok(ts.count === 3 && sound(ts) && ts.active === 2 && NB.getContent().includes('<div class="lry-tabpane"><p></p></div>'), '选项卡:新增页签补空面板并切换过去');
NB.editor.commands.moveTab(tabsPos, 2, -1);
NB.editor.commands.renameTab(tabsPos, 1, '改名');
NB.editor.commands.switchTab(tabsPos, 2);
ts = tabsShape();
ok(ts.titles.join() === '标签一,改名,标签二' && sound(ts) && ts.active === 2, '选项卡:左移 / 改名 / 切换(' + ts.titles.join() + ',激活 ' + ts.active + ')');
ok([...NB.wrapper.querySelectorAll('.lry-tabpane')].map((e) => (e.classList.contains('lry-tabpane-on') ? 'on' : 'off')).join() === 'off,off,on'
  && NB.wrapper.querySelectorAll('.lry-tab.lry-tab-on').length === 1 && !/lry-tabpane-(on|off)/.test(NB.getContent()), '选项卡:编辑态只展开激活面板,装饰类不进序列化');
NB.editor.commands.removeTab(tabsPos, 2);
NB.editor.commands.removeTab(tabsPos, 0);
ok(tabsShape().titles.join() === '改名' && sound(tabsShape()), '选项卡:删除页签连同面板');
ok(NB.editor.commands.removeTab(tabsPos, 0) === false && tabsShape().count === 1, '选项卡:最后一个页签不可删');
I.openRenameTabDialog(NB.editor, tabsPos, 0, '改名');
await tick(120);
const renameDlg = lastDialog();
ok(renameDlg.querySelector('.lry-input').value === '改名', '选项卡:改名对话框带入当前标题');
renameDlg.querySelector('.lry-input').value = '新标题';
renameDlg.querySelector('.lry-input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
await tick(200);
ok(tabsShape().titles.join() === '新标题' && !doc.querySelector('.lry-dialog'), '选项卡:改名对话框单输入框回车提交并关闭');

/* 书签卡 */
NB.editor.chain().focus('end').insertBookmark({ href: 'https://example.org/x', title: 'T', desc: 'D' }).run();
ok(/<div class="lry-bookmark"><a class="lry-bookmark-link" href="https:\/\/example\.org\/x" target="_blank" rel="noopener"><span class="lry-bookmark-text"><span class="lry-bookmark-title">T<\/span><span class="lry-bookmark-desc">D<\/span><span class="lry-bookmark-url">example\.org<\/span><\/span><\/a><\/div>$/.test(NB.getContent()), '书签卡:命令插入符合契约(无图标时不输出 img)');
let bmPos = -1;
NB.editor.state.doc.descendants((n, p) => { if (bmPos < 0 && n.type.name === 'lryBookmark') bmPos = p; });
NB.editor.chain().setNodeSelection(bmPos).run();
const bmCtx = I.resolveContext(NB.editor);
ok(bmCtx.type === 'bookmark' && ['编辑书签', '复制链接', '删除书签'].every((t) => I.contextTools(NB, bmCtx).some((x) => x.title === t)), '书签卡:选中命中书签上下文条');
NB.destroy();
/* 「获取信息」:经该实例的 adapter.bookmarkMeta(url);适配器没提供这个方法时明确提示手填 */
const metaCalls = [];
const BKM = mk('bkm', '<p>x</p>', {
  adapter: {
    name: 'meta-probe', async upload() { return {}; },
    async bookmarkMeta(url) { metaCalls.push(url); return { url: 'https://example.com/final', title: '抓到的标题', desc: '抓到的简介', icon: 'https://example.com/i.png' }; }
  }
});
I.openBookmarkDialog(BKM, {});
await tick(120);
let dlg = lastDialog();
const bmInputs = () => [...dlg.querySelectorAll('input,textarea')];
bmInputs()[0].value = 'example.com/a';
dialogButton(dlg, '获取信息').click();
await tick(60);
ok(metaCalls.join() === 'https://example.com/a', '书签卡:获取信息经实例 adapter,裸域名补 https://(' + metaCalls.join() + ')');
ok(bmInputs().map((x) => x.value).join('|') === 'https://example.com/final|抓到的标题|抓到的简介|https://example.com/i.png', '书签卡:抓取结果回填地址 / 标题 / 简介 / 图标');
dlg.querySelector('.lry-dialog-foot .lry-btn-primary').click();
await tick(200);
ok(!doc.querySelector('.lry-dialog') && /href="https:\/\/example\.com\/final"/.test(BKM.getContent()) && /<span class="lry-bookmark-title">抓到的标题<\/span>/.test(BKM.getContent()), '书签卡:确定后插入并关闭对话框');
BKM.destroy();
const BKM2 = mk('bkm2', '<p>y</p>');
let noMeta = '';
try { await I.fetchBookmarkMeta('https://example.com/a', BKM2); } catch (e) { noMeta = e.message; }
ok(/bookmarkMeta/.test(noMeta), '书签卡:默认 memory 适配器不联网抓取,明确提示手填(' + noMeta + ')');
I.openBookmarkDialog(BKM2, {});
await tick(120);
dlg = lastDialog();
bmInputs()[0].value = '/relative/path';
dlg.querySelector('.lry-dialog-foot .lry-btn-primary').click();
await tick(60);
ok(!!doc.querySelector('.lry-dialog') && toasts().includes('请填写 http(s) 网页地址'), '书签卡:非 http(s) 地址在「确定」处同样被拦(与「获取信息」同一套校验)');
bmInputs()[0].value = 'example.com/b';
bmInputs()[1].value = '手填标题';
dlg.querySelector('.lry-dialog-foot .lry-btn-primary').click();
await tick(200);
ok(!doc.querySelector('.lry-dialog') && /^<div class="lry-bookmark"><a class="lry-bookmark-link" href="https:\/\/example\.com\/b" target="_blank" rel="noopener"><span class="lry-bookmark-text"><span class="lry-bookmark-title">手填标题<\/span><span class="lry-bookmark-url">example\.com<\/span><\/span><\/a><\/div>/.test(BKM2.getContent()),
  '书签卡:手填回退,地址补全协议(' + BKM2.getContent().slice(0, 60) + '…)');
BKM2.destroy();

/* 脚注 */
const FN = mk('fn', '<p>句一</p><p>句二</p>');
FN.editor.chain().setTextSelection(2).run();
ok(I.insertFootnote(FN.editor, '') === 1 && FN.getContent() === '<p>句<sup class="lry-fn">1</sup>一</p><p>句二</p><div class="lry-footnotes"><p class="lry-fn-def"><sup class="lry-fn-label">1</sup> </p></div>', '脚注:插入引用并在文末建定义区');
FN.editor.chain().setTextSelection(3).run();
I.insertFootnote(FN.editor, '说明乙');
ok(I.nextFootnoteNumber(FN.editor.state.doc) === 3 && /<sup class="lry-fn">2<\/sup>/.test(FN.getContent()) && /<sup class="lry-fn-label">2<\/sup> 说明乙/.test(FN.getContent()), '脚注:编号取全文最大值 + 1,可带初始文字');
let fnPos = -1;
FN.editor.state.doc.descendants((n, p) => { if (fnPos < 0 && n.type.name === 'lryFnSup') fnPos = p; });
FN.editor.chain().setNodeSelection(fnPos).run();
ok(I.footnoteContextAt(FN.editor.state).kind === 'ref'
  && ['跳到文末脚注定义', '删除此脚注并重排编号'].every((t) => I.contextTools(FN, I.resolveContext(FN.editor)).some((x) => x.title === t)), '脚注:引用处上下文条');
ok(I.removeFootnoteAndRenumber(FN.editor, 1) && FN.getContent() === '<p>句<sup class="lry-fn">1</sup>一</p><p>句二</p><div class="lry-footnotes"><p class="lry-fn-def"><sup class="lry-fn-label">1</sup> 说明乙</p></div>', '脚注:删除 1 号后其余脚注按出现顺序重排为 1..K');
ok(I.jumpToFootnoteDef(FN.editor, 1) && I.footnoteContextAt(FN.editor.state).kind === 'def', '脚注:引用 → 定义,光标落在定义行');
ok(I.jumpToFootnoteRef(FN.editor, 1) && FN.editor.state.selection.empty && FN.editor.state.selection.$from.nodeBefore
  && FN.editor.state.selection.$from.nodeBefore.type.name === 'lryFnSup', '脚注:定义 → 引用,光标落在引用节点旁');
FN.destroy();

/* Markdown 双向:::tabs / :::tab 与脚注 */
{
  const pd = globalThis.document, pw = globalThis.window, ps = globalThis.showdown;
  globalThis.document = doc; globalThis.window = w; globalThis.showdown = w.showdown;
  try {
    const src = ':::tabs\n:::tab 页签甲\n**面板一**\n:::\n:::tab 页签乙\n- 项一\n:::\n:::\n\n正文带脚注[^1]。\n\n[^1]: 脚注定义一。\n';
    const html = mdCore.markdownToHtml(src, {});
    const back = mdCore.htmlToMarkdown(html, { richFormat: true });
    ok(/<div class="lry-tabs"><div class="lry-tabs-nav"><span class="lry-tab lry-tab-on">页签甲<\/span><span class="lry-tab">页签乙<\/span><\/div><div class="lry-tabpane"><p><strong>面板一<\/strong><\/p><\/div>/.test(html)
      && /<sup class="lry-fn">1<\/sup>/.test(html) && /<p class="lry-fn-def"><sup class="lry-fn-label">1<\/sup> 脚注定义一。<\/p>/.test(html), 'Markdown 导入:::tabs / :::tab 与脚注');
    ok(back === src, 'Markdown 导出:选项卡与脚注逐字还原(' + JSON.stringify(back) + ')');
    ok(mdCore.markdownToHtml(back, {}) === html, 'Markdown:选项卡 / 脚注 HTML → MD → HTML 一致');
    ok(mdCore.htmlToMarkdown(BM_HTML, { richFormat: true }) === BM_HTML + '\n', 'Markdown 导出:书签卡按原始 HTML 块透传(不丢描述与图标)');
  } finally {
    if (pd === undefined) delete globalThis.document; else globalThis.document = pd;
    if (pw === undefined) delete globalThis.window; else globalThis.window = pw;
    if (ps === undefined) delete globalThis.showdown; else globalThis.showdown = ps;
  }
}

/* 顶层块拖拽 / Alt+↑↓ / 行柄菜单(单事务 = 一步撤销) */
const MV = mk('mv', '<p>甲</p><p>乙</p><p>丙</p><p>丁</p>');
const order = () => MV.editor.state.doc.textContent;
ok(I.moveTopBlock(MV.editor, 0, 3) && order() === '乙丙甲丁', '块重排:第 1 块移到第 4 块之前(' + order() + ')');
MV.editor.commands.undo();
ok(order() === '甲乙丙丁', '块重排:单事务,一步撤销复原');
ok(I.moveTopBlock(MV.editor, 3, 0) && order() === '丁甲乙丙', '块重排:末块移到最前');
MV.editor.commands.undo();
ok(order() === '甲乙丙丁' && I.moveTopBlock(MV.editor, 1, 1) === false && I.moveTopBlock(MV.editor, 1, 2) === false && I.moveTopBlock(MV.editor, 9, 0) === false, '块重排:原地不动与越界返回 false');
ok(I.duplicateTopBlock(MV.editor, 0, MV.editor.state.doc.firstChild) && order() === '甲甲乙丙丁', '创建副本');
MV.editor.commands.undo();
ok(order() === '甲乙丙丁' && MV.wrapper.querySelectorAll('.lry-row-drag').length === 4 && MV.wrapper.querySelector('.lry-row-drag').textContent === '⋮⋮', '块拖拽:每个顶层块一个 ⋮⋮ 手柄');
const altKey = (key) => MV.editor.view.dom.dispatchEvent(new w.KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true }));
MV.editor.chain().setTextSelection(4).run(); /* "乙" 内 */
altKey('ArrowUp');
ok(order() === '乙甲丙丁' && MV.editor.state.selection.$from.parent.textContent === '乙', 'Alt+↑ 上移块,光标跟随');
altKey('ArrowDown'); altKey('ArrowDown');
ok(order() === '甲丙乙丁', 'Alt+↓ 下移块');
altKey('ArrowUp'); altKey('ArrowUp'); altKey('ArrowUp');
ok(order() === '乙甲丙丁', 'Alt+↑ 到顶后不再移动');
MV.wrapper.querySelectorAll('.lry-row-handle')[1].dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
await tick(40);
const rowMoves = [...doc.querySelectorAll('.lry-row-menu .lry-menu-item')].map((x) => (x.querySelector('.lry-menu-text') || x).textContent.trim()).filter((t) => /^(上移块|下移块|创建副本)$/.test(t));
ok(rowMoves.join() === '上移块,下移块,创建副本', '行柄菜单:上移块 / 下移块 / 创建副本(' + rowMoves.join() + ')');
MV.destroy();

/* 表格网格选择器 + 向下合并 / 拆分 */
const TG = mk('tg', '<p>x</p>');
await tick();
const openGrid = async () => { TG.wrapper.querySelector('[data-cmd=inserttable]').click(); await tick(40); return doc.querySelector('.lry-tgrid-pop'); };
let gridPop = await openGrid();
const gCells = gridPop ? [...gridPop.querySelectorAll('.lry-tgrid-cell')] : [];
ok(gCells.length === 100 && !!gridPop.querySelector('[role=grid][aria-label]'), '表格网格:10 × 10 选择器(键盘可达)');
gCells[19].dispatchEvent(new w.Event('mouseenter'));
ok(gridPop.querySelector('.lry-tgrid-label').textContent === '2 × 10 表格' && gridPop.querySelectorAll('.lry-tgrid-cell.on').length === 20, '表格网格:悬停高亮 2 × 10');
gridPop.querySelector('.lry-tgrid-cells').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
gCells[29].click();
await tick(40);
ok(!doc.querySelector('.lry-tgrid-pop') && /<thead><tr>(<th><\/th>){10}<\/tr><\/thead><tbody>(<tr>(<td><\/td>){10}<\/tr>){2}<\/tbody>/.test(TG.getContent()), '表格网格:方向键调到 3 行后点选,插入 3 行 × 10 列(首行为表头)');
/* 光标留在表格里时再插表会嵌进单元格(母体文档记过这个坑):每次先回到表外 */
TG.editor.commands.setContent('<p>x</p>');
await tick(20);
gridPop = await openGrid();
const headChk = gridPop.querySelector('input[type=checkbox]');
ok(headChk.checked === true, '表格网格:「首行为表头」默认勾选');
headChk.checked = false;
headChk.dispatchEvent(new w.Event('change'));
[...gridPop.querySelectorAll('.lry-tgrid-cell')][4].click();
await tick(40);
const noHead = (TG.getContent().match(/<table.*<\/table>/) || [''])[0].replace(/<col [^>]*>/g, '');
ok(/^<table[^>]*><colgroup><\/colgroup><tbody><tr>(<td><\/td>){5}<\/tr><\/tbody><\/table>$/.test(noHead), '表格网格:取消表头后整表为 td(' + noHead.slice(0, 110) + '…)');
TG.editor.commands.setContent('<p>x</p>');
await tick(20);
gridPop = await openGrid();
gridPop.querySelectorAll('input[type=number]')[0].value = '40';
gridPop.querySelectorAll('input[type=number]')[1].value = '20';
gridPop.querySelectorAll('input[type=number]')[1].dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
await tick(60);
const bigHtml = TG.getContent();
ok((bigHtml.match(/<tr>/g) || []).length === 30 && (bigHtml.match(/<th>/g) || []).length === 15 && (bigHtml.match(/<td>/g) || []).length === 15 * 29 && !doc.querySelector('.lry-tgrid-pop'), '表格网格:自定义行列上限 30 × 15(' + (bigHtml.match(/<tr>/g) || []).length + ' 行 × ' + (bigHtml.match(/<th>/g) || []).length + ' 列)');
const TB = mk('tb', '<table><tbody><tr><td>甲</td><td>乙</td></tr><tr><td>丙</td><td>丁</td></tr></tbody></table>');
let cellPos = -1;
TB.editor.state.doc.descendants((n, p) => { if (cellPos < 0 && n.type.name === 'paragraph' && n.textContent === '甲') cellPos = p + 1; });
TB.editor.chain().setTextSelection(cellPos).run();
ok(I.mergeDirection(TB.editor, 'down') && /<td rowspan="2"><p>甲<\/p><p>丙<\/p><\/td>/.test(TB.getContent()), '表格:向下合并找得到下方单元格(存量缺陷:方向写反)');
ok(I.splitCellByDir(TB.editor, 'rows') && /<tbody><tr><td><p>甲<\/p><p>丙<\/p><\/td><td>乙<\/td><\/tr><tr><td><\/td><td>丁<\/td><\/tr><\/tbody>/.test(TB.getContent()), '表格:拆分成行还原为两行');
TB.editor.chain().setTextSelection(cellPos).run();
ok(I.mergeDirection(TB.editor, 'right') && /<td colspan="2">/.test(TB.getContent()), '表格:向右合并');
ok(I.splitCellByDir(TB.editor, 'cols') && !/colspan|rowspan/.test(TB.getContent()), '表格:拆分成列还原为两列');
TB.destroy();

/* 专注模式(F8)/ 打字机模式(F9) */
const WR = mk('wr', '<p>一</p><p>二</p>');
ok(!!WR.writingApi && ['isFocus', 'isTypewriter', 'setFocus', 'setTypewriter', 'toggleFocus', 'toggleTypewriter'].every((k) => typeof WR.writingApi[k] === 'function'), '专注 / 打字机:实例 API');
WR.editor.chain().setTextSelection(2).run();
WR.writingApi.setFocus(true);
ok(WR.wrapper.classList.contains('lry-focus-mode') && WR.wrapper.querySelectorAll('.lry-block-focused').length === 1 && WR.wrapper.querySelector('.lry-block-focused').textContent === '一', '专注模式:当前块保持清晰,其余淡化');
WR.writingApi.setFocus(false);
ok(!WR.wrapper.classList.contains('lry-focus-mode') && WR.wrapper.querySelectorAll('.lry-block-focused').length === 0, '专注模式:关闭后清除');
WR.wrapper.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'F8', bubbles: true, cancelable: true }));
ok(WR.writingApi.isFocus() && toasts().some((m) => /已开启专注模式/.test(m)), 'F8 开启专注模式');
WR.wrapper.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'F9', bubbles: true, cancelable: true }));
ok(WR.writingApi.isTypewriter() && WR.wrapper.classList.contains('lry-typewriter-mode'), 'F9 开启打字机模式');
WR.wrapper.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'F8', bubbles: true, cancelable: true }));
WR.wrapper.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'F9', bubbles: true, cancelable: true }));
ok(!WR.writingApi.isFocus() && !WR.writingApi.isTypewriter(), 'F8 / F9 再按一次关闭');
WR.wrapper.querySelector('[data-cmd=focusmode]').click();
await tick(30);
ok([...doc.querySelectorAll('.lry-writing-pop .lry-menu-item')].map((x) => x.textContent).join() === '专注模式F8,打字机模式F9', '工具栏「专注」菜单列出两种模式');
WR.destroy();

/* 历史版本:最近 5 份本地快照 */
ok(!!TG.historyApi && ['open', 'list', 'saveNow'].every((k) => typeof TG.historyApi[k] === 'function'), '历史版本:实例 API');
await tick(2200); /* 等自动保存的 2s 防抖落定,下面的份数才可预期 */
const histBtn = () => [...TG.wrapper.querySelectorAll('.lry-status-btn')].map((b) => b.textContent.trim()).find((t) => /^历史版本/.test(t));
const n0 = TG.historyApi.list().length;
TG.historyApi.saveNow('测试一');
TG.setContent('<p>改了一版</p>');
TG.historyApi.saveNow('测试二');
const snaps = TG.historyApi.list();
ok(snaps.length === Math.min(5, n0 + 2) && snaps[0].note === '测试二' && snaps[0].html === '<p>改了一版</p>', '历史版本:手动保存一版,新的在前');
ok(histBtn() === '历史版本(' + snaps.length + ')', '历史版本:状态栏按钮显示份数(' + histBtn() + ')');
TG.historyApi.open();
await tick(120);
let hd = lastDialog();
ok(!!hd && hd.getAttribute('role') === 'dialog' && hd.getAttribute('aria-modal') === 'true' && hd.contains(doc.activeElement) && hd.querySelectorAll('.lry-snap-item').length === snaps.length, '历史版本:对话框列出各版本,焦点入框');
esc(doc.activeElement);
await tick(200);
ok(!doc.querySelector('.lry-dialog'), '对话框:Esc 关闭');
TG.historyApi.open();
await tick(120);
dialogButton(lastDialog().querySelector('.lry-snap-item'), '删除').click();
await tick(80);
ok(!!doc.querySelector('.lry-dialog') && doc.querySelector('.lry-dialog').contains(doc.activeElement) && TG.historyApi.list().length === snaps.length - 1, '历史版本:删除后列表重绘,焦点接回对话框内');
esc(doc.activeElement);
await tick(200);
ok(!doc.querySelector('.lry-dialog'), '历史版本:重绘后 Esc 仍可关闭');
TG.setContent('<p>当前内容</p>');
TG.historyApi.open();
await tick(120);
const beforeRestore = TG.historyApi.list().length;
dialogButton([...lastDialog().querySelectorAll('.lry-snap-item')][1], '恢复').click();
await tick(200);
const restored = TG.historyApi.list();
ok(!doc.querySelector('.lry-dialog') && restored.length === Math.min(5, beforeRestore + 1) && restored.some((s) => s.note === '恢复前自动备份' && s.html === '<p>当前内容</p>'), '历史版本:恢复前自动备份当前内容(可回退)');
for (let i = 0; i < 7; i++) TG.historyApi.saveNow('第' + i + '版');
ok(TG.historyApi.list().length === 5, '历史版本:最多保留 5 份');
const T0 = 1700000000000, last = { html: '<p>a</p>', len: 1, time: T0 };
ok(I.shouldTakeSnapshot(null, '<p>a</p>', 1, T0) === true
  && I.shouldTakeSnapshot(last, '<p>a</p>', 1, T0 + 999999) === false
  && I.shouldTakeSnapshot(last, '<p>ab</p>', 2, T0 + 1000) === false
  && I.shouldTakeSnapshot(last, '<p>b</p>', 250, T0 + 1000) === true
  && I.shouldTakeSnapshot(last, '<p>ab</p>', 2, T0 + 10 * 60 * 1000) === true
  && I.shouldTakeSnapshot(null, '<p></p>', 0, T0) === false, '历史版本:快照策略(空内容不记 / 同内容不记 / 变化 ≥ 200 字 / 满 10 分钟)');
ok(I.pruneSnapshots(new Array(7).fill({ html: 'x' })).length === 5 && I.pruneSnapshots([{ html: 'x'.repeat(700000) }, { html: 'y'.repeat(700000) }, { html: 'z' }]).length === 1, '历史版本:按条数与约 2MB 字节预算裁剪');
for (let i = w.localStorage.length - 1; i >= 0; i--) { const k = w.localStorage.key(i); if (/^lry-autosave-/.test(k)) w.localStorage.removeItem(k); }
TG.destroy();

/* 代码块:文件名存 pre[title],换行存 class lry-code-wrap(契约形态 "brush:js;toolbar:false;lry-code-wrap") */
const CB = mk('cb', '<pre class="brush:js;toolbar:false;">const a = 1;</pre>');
await tick();
const titleInput = () => CB.wrapper.querySelector('.lry-codebar-title');
const wrapButton = () => CB.wrapper.querySelector('.lry-codebar-btn[title="自动换行开关"]');
const codeAttrs = () => { let n = null; CB.editor.state.doc.descendants((x) => { if (n === null && x.type.name === 'codeBlock') n = x; }); return n.attrs; };
ok(!!titleInput() && !!wrapButton() && titleInput().value === '' && !wrapButton().classList.contains('lry-codebar-btn-on'), '代码块:标题栏提供文件名输入与「换行」开关');
titleInput().value = 'app.js';
titleInput().dispatchEvent(new w.Event('blur'));
wrapButton().click();
await tick(20);
ok(CB.getContent() === '<pre class="brush:js;toolbar:false;lry-code-wrap" title="app.js">const a = 1;</pre>' && wrapButton().classList.contains('lry-codebar-btn-on') && wrapButton().getAttribute('aria-pressed') === 'true', '代码块:文件名与换行写入存储契约(紧跟分号,不多出空格)');
CB.setContent(CODE_HTML);
await tick(20);
/* 存量缺陷(站内版):契约形态里的 lry-code-wrap 紧跟分号,只按空白分隔去认 → cls 带着它、wrap 解析成 false,
   换行开关显示为关,点一下输出两遍同名类,再点也关不掉 */
ok(CB.getContent() === CODE_HTML && codeAttrs().cls === 'brush:js;toolbar:false;' && codeAttrs().wrap === true
  && titleInput().value === 'a.js' && wrapButton().classList.contains('lry-codebar-btn-on'), '代码块:契约形态载入后 wrap=true、cls 干净,标题栏回填且开关为开');
titleInput().value = '';
titleInput().dispatchEvent(new w.Event('blur'));
wrapButton().click();
await tick(20);
ok(CB.getContent() === '<pre class="brush:js;toolbar:false;">const a = 1;</pre>' && !wrapButton().classList.contains('lry-codebar-btn-on'), '代码块:清空文件名 / 关闭换行后属性不残留(可真正关掉)');
wrapButton().click();
await tick(20);
wrapButton().click();
await tick(20);
ok(CB.getContent() === '<pre class="brush:js;toolbar:false;">const a = 1;</pre>', '代码块:换行开 → 关往返后不残留同名类');
/* 站内版此前输出的带空格写法同样要认(存量内容兼容) */
CB.setContent('<pre class="brush:js;toolbar:false; lry-code-wrap" title="b.js">const a = 1;</pre>');
await tick(20);
ok(codeAttrs().cls === 'brush:js;toolbar:false;' && codeAttrs().wrap === true && CB.getContent() === '<pre class="brush:js;toolbar:false;lry-code-wrap" title="b.js">const a = 1;</pre>', '代码块:带空格的旧写法同样解析为 wrap=true,再保存归一为契约形态');
CB.editor.commands.setContent('<p></p>');
CB.editor.chain().focus().setCodeBlockLang('plain').run();
ok(CB.editor.state.doc.firstChild.textContent === '' && CB.getContent() === '<pre class="brush:plain;toolbar:false;"></pre>', '代码块:新建的块没有多余空格(存量缺陷)');
CB.destroy();

/* 地址白名单(ui/url.js,full 与 lite 共用) */
ok(I.safeSrcUrl('javascript:alert(1)').error && I.safeSrcUrl('data:text/html,x').error && I.safeSrcUrl('mailto:a@b.c').error && I.safeSrcUrl('tel:10086').error, '地址白名单:媒体 / 附件地址拒绝 javascript: / data: / mailto: / tel:');
ok(I.safeSrcUrl('/uploads/a.mp4').href === '/uploads/a.mp4' && I.safeSrcUrl('https://x.y/z').href === 'https://x.y/z' && I.safeSrcUrl('//cdn/x.mp4').href === '//cdn/x.mp4', '地址白名单:站内路径 / http(s) / 协议相对地址放行');
ok(I.hostOf('https://sub.example.co.uk:8443/p') === 'sub.example.co.uk' && I.hostOf('/rel/path') === '/rel/path', '书签卡:取域名短名');
for (const cmd of ['insertvideo', 'insertaudio', 'attachment']) {
  const VA = mk('va_' + cmd, '<p>v</p>');
  VA.wrapper.querySelector('[data-cmd=' + cmd + ']').click();
  await tick(120);
  const vd = lastDialog();
  vd.querySelector('.lry-input').value = 'javascript:alert(1)';
  vd.querySelector('.lry-dialog-foot .lry-btn-primary').click();
  await tick(80);
  ok(!!doc.querySelector('.lry-dialog') && VA.getContent() === '<p>v</p>', cmd + ':javascript: 地址被拒且保持对话框(存量缺陷:此前不过白名单)');
  vd.querySelector('.lry-dialog-x').click();
  await tick(200);
  VA.destroy();
}

/* 对话框:确定自动关闭 / Esc / 校验不过保持打开;存量缺陷是 11 处点确定后不关闭、可重复插入 */
const DLG = mk('dlg', '<p>链接文字</p>');
const openLink = async () => { DLG.wrapper.querySelector('[data-cmd=link]').click(); await tick(120); return lastDialog(); };
DLG.editor.chain().setTextSelection(3).run();
dlg = await openLink();
ok(dlg.getAttribute('role') === 'dialog' && dlg.getAttribute('aria-modal') === 'true' && dlg.contains(doc.activeElement), '对话框:role=dialog / aria-modal,焦点入框');
dlg.querySelector('.lry-input').value = 'https://example.com';
dlg.querySelector('.lry-dialog-foot .lry-btn-primary').click();
await tick(200);
ok(!doc.querySelector('.lry-dialog') && (DLG.getContent().match(/<a /g) || []).length === 1, '对话框:点「确定」自动关闭,只插入一次');
dlg = await openLink();
esc(doc.activeElement);
await tick(200);
ok(!doc.querySelector('.lry-dialog'), '对话框:Esc 关闭');
dlg = await openLink();
dlg.querySelector('.lry-input').value = 'javascript:alert(1)';
dlg.querySelector('.lry-dialog-foot .lry-btn-primary').click();
await tick(80);
ok(!!doc.querySelector('.lry-dialog'), '对话框:校验不过保持打开');
esc(dlg);
await tick(200);
const toolBtns = [...DLG.wrapper.querySelectorAll('.lry-tool-btn[data-cmd]')];
ok(toolBtns.length > 0 && toolBtns.every((b) => b.getAttribute('aria-label')), '工具栏:每个命令按钮都有 aria-label(' + toolBtns.length + ' 个)');
ok(DLG.wrapper.querySelector('[data-cmd=pasteplain]').getAttribute('aria-pressed') === 'false', '工具栏:切换类按钮带 aria-pressed');
DLG.destroy();

/* 查找替换:替换词包含搜索词时不死循环(存量缺陷) */
const FR = mk('fr', '<p>aa</p><p>aa</p>');
FR.findApi.open({ replace: true });
await tick(30);
const fbar = FR.wrapper.querySelector('.lry-findbar');
const fin = fbar.querySelectorAll('input');
const replaceAll = async (q, r) => {
  fin[0].value = q; fin[0].dispatchEvent(new w.Event('input', { bubbles: true }));
  fin[1].value = r; fin[1].dispatchEvent(new w.Event('input', { bubbles: true }));
  await tick(40);
  dialogButton(fbar, '全部替换').click();
  await tick(40);
  return FR.editor.state.doc.textContent;
};
ok(await replaceAll('a', 'ab') === 'abababab', '查找替换:全部替换 4 处');
ok(await replaceAll('ab', 'abab') === 'abababababababab', '查找替换:替换词包含搜索词时正常终止');
FR.destroy();

/* 图片灯箱 / 斜杠面板 / 大纲折叠 / 解析类存量缺陷 */
const LB = mk('lb', '<p><img src="/x/a.png"></p>');
let imgPos2 = -1;
LB.editor.state.doc.descendants((n, p) => { if (imgPos2 < 0 && n.type.name === 'image') imgPos2 = p; });
LB.editor.chain().setNodeSelection(imgPos2).run();
ok(I.contextTools(LB, I.resolveContext(LB.editor)).some((t) => t.title === '大图预览'), '图片条:「大图预览」入口');
I.openImagePreview('/x/a.png', '');
await tick(20);
ok(!!doc.querySelector('.lry-lightbox[role=dialog]') && doc.querySelector('.lry-lightbox-img').getAttribute('src') === '/x/a.png', '图片灯箱');
esc(doc.querySelector('.lry-lightbox'));
await tick(200);
ok(!doc.querySelector('.lry-lightbox'), '灯箱:Esc 关闭');
LB.destroy();
const groups = I.buildGroups();
ok(groups.length === 6 && groups.reduce((a, g) => a + g[1].length, 0) === 54, '斜杠面板:6 组 54 张卡片(v1.4.x 为 51)');
ok(['选项卡', '书签卡片', '脚注'].every((label) => groups.some((g) => g[1].some((it) => it.label === label)))
  && I.matchItems(groups, 'bookmark')[0].it.label === '书签卡片' && I.matchItems(groups, 'footnote')[0].it.label === '脚注', '斜杠面板:三个新块入口(含英文别名)');
const OL = mk('ol', '<h1>一</h1><p>甲</p><h1>二</h1><p>乙</p><h1>三</h1><p>丙</p>', { outline: true });
await tick(40);
[...OL.wrapper.querySelectorAll('.lry-status-btn')].find((b) => b.textContent.trim() === '大纲').click();
await tick(40);
const foldedState = () => [...OL.wrapper.querySelectorAll('.lry-outline-arrow')].map((a) => (a.classList.contains('lry-outline-arrow-folded') ? '1' : '0')).join('');
const hiddenCount = () => OL.wrapper.querySelectorAll('.lry-node-hidden').length;
OL.wrapper.querySelectorAll('.lry-outline-arrow')[0].click();
OL.wrapper.querySelectorAll('.lry-outline-arrow')[2].click();
await tick(40);
/* 面板随每次切换整体重绘:属性要查重绘后的箭头 */
ok(foldedState() === '101' && hiddenCount() === 2 && OL.wrapper.querySelector('.lry-outline-arrow').getAttribute('aria-expanded') === 'false', '大纲:折叠节,正文块隐藏');
let hPos = -1;
OL.editor.state.doc.descendants((n, p) => { if (hPos < 0 && n.type.name === 'heading' && n.textContent === '三') hPos = p; });
OL.editor.chain().focus().setTextSelection(hPos + 1).insertContent('改').run();
OL.editor.chain().focus().setTextSelection(1).insertContent('再').run();
await tick(40);
ok(foldedState() === '101' && hiddenCount() === 2 && OL.editor.state.doc.textContent === '再一甲二乙改三丙', '大纲:编辑(含折叠节内)后折叠态保持(存量缺陷:一编辑就全部展开)');
OL.destroy();
const CT = mk('ct', '<p><mark>高亮</mark>与<span style="color:red"></span>文字</p><h2><span style="color:blue">标题</span></h2>');
ok(CT.getContent() === '<p><mark style="background-color: rgb(255, 255, 0);">高亮</mark>与文字</p><h2><span style="color: blue;">标题</span></h2>', '解析:<mark> 不重复包裹、空 span 不输出、标题不输出 miscstyle(' + CT.getContent() + ')');
CT.destroy();

/* ====================================================================
 * v1.6.0 专项测试:高亮块/状态卡上下文条、成对符号包裹、盘古自动排版、
 * 智能中文标点、图片居中、大纲当前章节高亮、划词块类型标签、Placeholder
 * ==================================================================== */

/* 1. 高亮块上下文条(lry-card & lry-alert 识别、切换、优先级低于链接/表格) */
const CO = mk('co', '<blockquote class="lry-card lry-card-info"><p>提示正文与<a href="https://example.com">链接</a></p></blockquote><blockquote class="lry-alert lry-alert-warning"><p>旧提示</p></blockquote>');
CO.editor.chain().setTextSelection(3).run();
let ctxCo = I.resolveContext(CO.editor);
ok(ctxCo && ctxCo.type === 'callout' && ctxCo.kind === 'info' && !ctxCo.isAlert, '高亮块:光标在 lry-card-info 内命中 callout 上下文条');
const coTools = I.contextTools(CO, ctxCo);
ok(['信息', '成功', '警示', '危险', '还原正文'].every((lb) => coTools.some((t) => t && t.label === lb)), '高亮块:上下文条包含四色切换与还原正文');
I.setCalloutType(CO.editor, ctxCo.pos, 'danger');
ok(CO.getContent().includes('class="lry-card lry-card-danger"'), '高亮块:切换为 danger 符合契约');
I.setCalloutType(CO.editor, ctxCo.pos, null);
ok(CO.getContent().startsWith('<blockquote><p>提示正文'), '高亮块:转为普通引用清除 lry-card 类');
CO.editor.commands.undo();
CO.editor.commands.undo();
ok(CO.getContent().includes('class="lry-card lry-card-info"'), '高亮块:撤销回到 info');
/* 链接在高亮块内优先命中 link 上下文条 */
let linkInsidePos = -1;
CO.editor.state.doc.descendants((n, p) => { if (linkInsidePos < 0 && n.isText && n.text === '链接') linkInsidePos = p + 1; });
CO.editor.chain().setTextSelection(linkInsidePos).run();
ok(I.resolveContext(CO.editor)?.type === 'link', '高亮块:内部链接优先命中 link 上下文条');
/* 旧 lry-alert-warning 也能识别 */
let alertPos = -1;
CO.editor.state.doc.descendants((n, p) => { if (n.type.name === 'blockquote' && /lry-alert-warning/.test(n.attrs.cls || '')) alertPos = p + 2; });
CO.editor.chain().setTextSelection(alertPos).run();
const ctxAl = I.resolveContext(CO.editor);
ok(ctxAl && ctxAl.type === 'callout' && ctxAl.kind === 'warning' && ctxAl.isAlert, '提示块:lry-alert-warning 同样命中 callout 上下文条');
CO.destroy();

/* 2. 行内状态胶囊上下文条(五态切换:默认词自动更新、自定义文案保留) */
const ST = mk('st', '<p>状态:<span class="lry-status lry-status-info">进行中</span> 和 <span class="lry-status lry-status-warn">灰度验证</span></p>');
let stPos1 = -1, stPos2 = -1;
ST.editor.state.doc.descendants((n, p) => {
  if (n.type.name === 'lryStatus') {
    if (stPos1 < 0) stPos1 = p;
    else stPos2 = p;
  }
});
ST.editor.chain().setTextSelection(stPos1 + 2).run();
const ctxSt1 = I.resolveContext(ST.editor);
ok(ctxSt1 && ctxSt1.type === 'status' && ctxSt1.statusType === 'info', '状态卡:光标在内命中 status 上下文条');
I.setStatusType(ST.editor, stPos1, 'ok');
ok(ST.getContent().includes('<span class="lry-status lry-status-ok">已完成</span>'), '状态卡:默认文案切色时同步更新为对应状态词');
/* 自定义文案切色保留原词 */
ST.editor.state.doc.descendants((n, p) => { if (n.type.name === 'lryStatus' && n.textContent === '灰度验证') stPos2 = p; });
I.setStatusType(ST.editor, stPos2, 'err');
ok(ST.getContent().includes('<span class="lry-status lry-status-err">灰度验证</span>'), '状态卡:自定义文案切色保留原词');
ST.destroy();

/* 3. 成对符号智能包裹(反引号切行内代码、中英文括弧/引号包裹、代码块内不触发、一步撤销) */
const SW = mk('sw', '<p>hello world</p><pre class="brush:js;toolbar:false;">const x = 1;</pre>');
SW.editor.chain().setTextSelection({ from: 1, to: 6 }).run();
let swTr = I.wrapSelectionWithPair(SW.editor.state, '（');
ok(!!swTr, '智能包裹:选中文字按（返回事务');
SW.editor.view.dispatch(swTr);
ok(SW.editor.getText().startsWith('（hello） world') && SW.editor.state.selection.from === 2 && SW.editor.state.selection.to === 7, '智能包裹:包裹为（hello）且选区保持在内');
SW.editor.commands.undo();
ok(SW.editor.getText().startsWith('hello world'), '智能包裹:一步撤销完整还原');
SW.editor.chain().setTextSelection({ from: 1, to: 6 }).run();
swTr = I.wrapSelectionWithPair(SW.editor.state, '`');
SW.editor.view.dispatch(swTr);
ok(SW.getContent().includes('<code>hello</code>'), '智能包裹:选中文字按 ` 转为行内代码');
/* 再次按 ` 取消行内代码 */
SW.editor.chain().setTextSelection({ from: 1, to: 6 }).run();
SW.editor.view.dispatch(I.wrapSelectionWithPair(SW.editor.state, '`'));
ok(!SW.getContent().includes('<code>hello</code>'), '智能包裹:对已是行内代码的选区再按 ` 取消');
/* 代码块内不触发 */
let cbPos = -1;
SW.editor.state.doc.descendants((n, p) => { if (n.type.name === 'codeBlock') cbPos = p; });
SW.editor.chain().setTextSelection({ from: cbPos + 1, to: cbPos + 6 }).run();
ok(I.wrapSelectionWithPair(SW.editor.state, '(') === null && I.wrapSelectionWithPair(SW.editor.state, '`') === null, '智能包裹:代码块内不拦截');
SW.destroy();

/* 4. 盘古自动排版 + 智能中文标点 + 图片一键居中(保护代码与链接 URL,一步撤销) */
ok(I.panguText('使用Vue3开发2026新版,提速50%以上') === '使用 Vue3 开发 2026 新版,提速 50% 以上', '盘古空格:中英数与百分比自动加空格');
ok(I.fixCnPunctuation('你好,世界!这是测试(中文),版本3.14与https://a.cn') === '你好，世界！这是测试（中文），版本3.14与https://a.cn', '智能标点:中文半角标点与含中文括号转全角,不碰小数与 URL');
const AT2 = mk('at2', '<p>使用<strong>Vue3</strong>开发2026版,见<code>Vue3中文</code>与<a href="https://a.com">https://a.com</a></p><p><img src="https://example.com/1.png" alt="图"></p><pre class="brush:js;toolbar:false;">const a="中文123";</pre>');
const at2Tr = AT2.editor.state.tr;
const at2Stat = I.typesetDoc(at2Tr, { panguSpace: true, cnPunctuation: true, centerImages: true });
AT2.editor.view.dispatch(at2Tr);
const at2Html = AT2.getContent();
ok(at2Stat && at2Stat.spaced >= 3 && at2Stat.punct >= 1 && at2Stat.centered === 1, '自动排版 v1.6.0:返回空格/标点/居中统计');
ok(at2Html.includes('使用 <strong>Vue3</strong> 开发 2026 版，见<code>Vue3中文</code>') && at2Html.includes('https://a.com</a>'), '自动排版:跨格式加空格、规范中文逗号、保护行内代码与链接 URL');
ok(at2Html.includes('const a="中文123";'), '自动排版:代码块原封不动');
ok(/display:\s*block;\s*margin-left:\s*auto;\s*margin-right:\s*auto/.test(at2Html), '自动排版:图片一键居中');
AT2.editor.commands.undo();
ok(AT2.getContent().includes('使用<strong>Vue3</strong>开发2026版,'), '自动排版:全套改动一步撤销');
AT2.destroy();

/* 5. 大纲当前章节联动(activeHeadingPos) & 划词块类型标签(currentBlockLabel) & Placeholder */
const AH = mk('ah', '<p>前言</p><h1>第一章</h1><p>内容一</p><h2>第二节</h2><p>内容二</p>');
let h1Pos = -1, h2Pos = -1, p2Pos = -1;
AH.editor.state.doc.descendants((n, p) => {
  if (n.type.name === 'heading' && n.attrs.level === 1) h1Pos = p;
  if (n.type.name === 'heading' && n.attrs.level === 2) h2Pos = p;
  if (n.type.name === 'paragraph' && n.textContent === '内容二') p2Pos = p + 1;
});
ok(I.activeHeadingPos(AH.editor.state.doc, 2) === -1, '大纲联动:首标题前返回 -1');
ok(I.activeHeadingPos(AH.editor.state.doc, h1Pos + 1) === h1Pos, '大纲联动:光标在 H1 内返回 H1 位置');
ok(I.activeHeadingPos(AH.editor.state.doc, p2Pos) === h2Pos, '大纲联动:光标在第二节正文内返回 H2 位置');
AH.editor.chain().setTextSelection(h2Pos + 1).run();
ok(I.currentBlockLabel(AH.editor) === 'H2 ▾', '划词块标签:H2 处显示 H2 ▾');
AH.editor.chain().setTextSelection(p2Pos).run();
ok(I.currentBlockLabel(AH.editor) === '正文 ▾', '划词块标签:正文处显示 正文 ▾');
AH.destroy();

const PH1 = mk('ph1', '');
ok(!!PH1.wrapper.querySelector('.ProseMirror p.is-editor-empty[data-placeholder]'), 'Placeholder:空文档默认显示引导提示');
PH1.destroy();
const PH2 = mk('ph2', '', { placeholder: false });
const ph2El = PH2.wrapper.querySelector('.ProseMirror p[data-placeholder]');
ok(!ph2El || !ph2El.getAttribute('data-placeholder'), 'Placeholder:placeholder:false 时不显示提示');
PH2.destroy();

/* ---------- lry-editor-lite(留言/评论简约版,独立 IIFE bundle) ---------- */
[...w.LRYEditor.instances.values()].forEach((x) => { try { x.destroy(); } catch (e) { /* ignore */ } });
w.eval(fs.readFileSync(new URL('../dist/lry-editor-lite.js', import.meta.url), 'utf8'));
ok(!!w.LRYEditorLite && w.LRYEditorLite.VERSION === '1.6.0', 'lite: global create / version 1.6.0');
const div = doc.createElement('div');
div.id = 'lite_host';
doc.body.appendChild(div);
const lite = w.LRYEditorLite.create({
  mount: '#lite_host', textarea: 'lite_content', maximumWords: 50, height: 120,
  value: '<p>hi <strong>bold</strong> <a href="https://example.com" title="t">link</a></p><ul><li>item</li></ul><blockquote><p>quote</p></blockquote><ul class="lry-task"><li class="lry-task-item lry-task-done"><span class="lry-task-check">☑</span><div class="lry-task-body"><p>done</p></div></li></ul>'
});
ok(lite.getContent().includes('<strong>bold</strong>') && lite.getContent().includes('<a href="https://example.com"'), 'lite: roundtrip 保留行内格式/链接');
ok(lite.getContent().includes('<ul><li>item</li></ul>') && lite.getContent().includes('<blockquote>'), 'lite: 列表/引用');
ok(lite.getContent().includes('lry-task-done') && lite.getContent().includes('☑'), 'lite: 待办清单契约(☑/☐ 字符)');
ok(doc.querySelectorAll('#lite_host .lry-tool-btn').length === 15, 'lite: 工具栏 15 钮(含待办清单)');
ok(doc.querySelectorAll('#lite_host .lry-tool-btn[aria-label]').length === 15, 'lite: 工具栏按钮都有 aria-label');
/* 链接弹层(Ctrl+K):地址过协议白名单(存量缺陷:javascript: 可入);链接默认新窗口 */
const litePop = async () => {
  lite.editor.chain().setTextSelection(1).run();
  lite.wrapper.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
  await tick(40);
  return doc.querySelector('.lry-lite-link');
};
let lp = await litePop();
ok(!!lp, 'lite: Ctrl+K 弹出链接弹层');
lp.querySelector('input').value = 'javascript:alert(1)';
lp.querySelector('input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
await tick(40);
ok(lite.getContent() === '<p>hi <strong>bold</strong> <a href="https://example.com" title="t">link</a></p><ul><li>item</li></ul><blockquote><p>quote</p></blockquote><ul class="lry-task"><li class="lry-task-item lry-task-done"><span class="lry-task-check">☑</span><div class="lry-task-body"><p>done</p></div></li></ul>'
  && !!doc.querySelector('.lry-lite-link') && toasts().some((m) => /安全协议/.test(m)), 'lite: javascript: 链接被拒,弹层保持');
lp.querySelector('input').value = 'https://example.com/a';
lp.querySelector('input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
await tick(40);
ok(/<a target="_blank" rel="noopener" href="https:\/\/example\.com\/a">https:\/\/example\.com\/a<\/a>/.test(lite.getContent()) && !doc.querySelector('.lry-lite-link'), 'lite: 链接插入(target=_blank + noopener)并关闭弹层');
ok(lite.getText().includes('bold'), 'lite: getText');
/* 输入清洗:script/on* 属性剥除 */
lite.setContent('<p>a</p><script>alert(1)</script><p onclick="x()">b</p>');
ok(!lite.getContent().includes('alert') && !lite.getContent().includes('onclick'), 'lite: 输入清洗剥 script/on*');
/* 字数上限:CharacterCount limit 阻断超限插入 */
lite.editor.commands.setContent('<p></p>');
lite.editor.chain().focus().insertContent(new Array(60).fill('字').join('')).run();
ok(lite.editor.getText().length <= 50, 'lite: maximumWords 硬上限');
ok(w.LRYEditorLite.get('lite_content') === lite, 'lite: get(name) 取回实例');
const liteTa = doc.querySelector('textarea[name=lite_content]');
ok(liteTa && liteTa.getAttribute('data-lry-lite') === '1', 'lite: 隐藏域 data 标记');
lite.destroy();
ok(!doc.querySelector('.lry-lite'), 'lite: destroy cleanup');
/* 贴图(images:true):工具栏多出贴图钮;上传必须走该实例自己的 adapter,
   漏传实例会静默回落到全局 memory 适配器(返回 dataURI 而非适配器给的地址) */
const liteCalls = [];
const div2 = doc.createElement('div');
div2.id = 'lite_host2';
doc.body.appendChild(div2);
const lite2 = w.LRYEditorLite.create({
  mount: '#lite_host2', textarea: 'lite_content2', images: true,
  adapter: {
    name: 'lite-probe',
    async upload(file, onProgress, extra) { liteCalls.push(['upload', file.name, extra.filetype]); return { url: '/lite-probe/' + file.name, filetype: 1 }; }
  }
});
ok(doc.querySelectorAll('#lite_host2 .lry-tool-btn').length === 16, 'lite: images:true 工具栏 16 钮(多出贴图钮)');
const imgBtn = [...doc.querySelectorAll('#lite_host2 .lry-tool-btn')].find((b) => b.title === '插入图片');
imgBtn.click();
const picker = doc.querySelector('input[type=file]');
ok(!!picker, 'lite: 点贴图钮弹出文件选择');
Object.defineProperty(picker, 'files', { value: [new w.File(['x'], 'a.png', { type: 'image/png' })] });
picker.dispatchEvent(new w.Event('change'));
await tick(40);
ok(liteCalls.length === 1 && liteCalls[0][1] === 'a.png' && liteCalls[0][2] === 1, 'lite: 贴图经该实例的 adapter 上传(filetype 1)');
ok(/<img src="\/lite-probe\/a\.png"/.test(lite2.getContent()), 'lite: 贴图后插入适配器返回的地址(' + lite2.getContent() + ')');
lite2.destroy();

console.log('PASS ' + pass + ' / FAIL ' + fail);
process.exit(fail ? 1 : 0);
