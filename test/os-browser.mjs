/**
 * 浏览器回归(真实 Chromium + 真实鼠标键盘):验证 jsdom 测不到、且与开源包形态强相关的部分——
 * 第三方资源按 <script src> 推断包根再懒加载(highlight.js / showdown / mermaid)、
 * 浮层显隐与定位、拖拽、真实按键、默认 memory 适配器下的粘贴/拖入上传。
 *
 * 运行:npm run test:browser
 * 浏览器:环境变量 CHROME_PATH(或 PUPPETEER_EXECUTABLE_PATH)> ~/.cache/ms-playwright 下版本最高的
 *        Chromium > /snap/bin/chromium;都找不到时报错退出(不静默跳过)。
 * 自带静态服务(随机端口)提供仓库根目录,页面用 demo/index.html 与 demo/lite.html;
 * 另合成一个只有编辑器脚本的空白页 /demo/__blank.html,用来测"文档里没有代码块时不加载 highlight.js"
 * (demo 首页自带代码块样例,首屏就会加载)。
 */
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const env = process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH;
  if (env) return env;
  const base = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    const dirs = fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => parseInt(b.split('-')[1], 10) - parseInt(a.split('-')[1], 10));
    for (const d of dirs) {
      const p = path.join(base, d, 'chrome-linux64', 'chrome');
      if (fs.existsSync(p)) return p;
    }
  } catch (e) { /* ignore */ }
  if (fs.existsSync('/snap/bin/chromium')) return '/snap/bin/chromium';
  return null;
}

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.json': 'application/json' };

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  FAIL ' + m); } };

const chrome = findChrome();
if (!chrome) {
  console.error('未找到 Chromium:请设置 CHROME_PATH,或安装 Playwright Chromium(~/.cache/ms-playwright)');
  process.exit(2);
}

const server = http.createServer((req, res) => {
  const route = req.url.split('?')[0];
  if (route === '/demo/__blank.html') { /* 合成的空白页:只有编辑器脚本,文档里没有代码块 */
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="../dist/lry-editor.css"></head>'
      + '<body><div id="editor"></div><script src="../dist/lry-editor.js"></script>'
      + '<script>window.__blank = LRYEditor.create({ mount: "#editor", textarea: "c", value: "<p>没有代码块的文档</p>" });</script></body></html>');
    return;
  }
  const p = path.join(ROOT, decodeURIComponent(route.replace(/^\//, '')));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end('404'); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lry-editor-browser-'));
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox', '--disable-gpu'], userDataDir: profile });
const pageErrors = [];
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.setViewport({ width: 1280, height: 900 });

  /* ================= 合成空白页:文档无代码块时不加载 highlight.js ================= */
  await page.goto(base + '/demo/__blank.html', { waitUntil: 'networkidle0', timeout: 60000 });
  await sleep(800);
  const lazy0 = await page.evaluate(() => ({ has: !!window.__blank, hljs: !!window.hljs, hlReq: performance.getEntriesByType('resource').some((e) => /highlight/.test(e.name)) }));
  ok(lazy0.has && !lazy0.hljs && !lazy0.hlReq, '按需懒加载:文档里没有代码块时不请求 highlight.js');
  await page.evaluate(() => window.__blank.setContent('<p>说明</p><pre class="brush:js;toolbar:false;">function hi(name) {\n  return "hi " + name;\n}</pre>'));
  await sleep(1500);
  const lazy1 = await page.evaluate(() => ({ hljs: !!window.hljs, url: (performance.getEntriesByType('resource').map((e) => e.name).find((u) => /highlight\.min\.js$/.test(u)) || '').replace(/^https?:\/\/[^/]+/, '') }));
  ok(lazy1.hljs && /\/third-party\/highlight\/highlight\.min\.js$/.test(lazy1.url), '出现代码块后才从包内 third-party/highlight/ 加载(' + lazy1.url + ')');

  /* ================= demo/index.html(full 版) ================= */
  await page.goto(base + '/demo/index.html', { waitUntil: 'networkidle0', timeout: 60000 });
  await sleep(500);
  let s = await page.evaluate(() => ({
    version: window.LRYEditor.VERSION, buttons: document.querySelectorAll('.lry-tool-btn').length,
    adapterGlobals: typeof window.LRYEditor.setAdapter + '/' + typeof window.LRYEditor.createUrlAdapter,
    mermaid: !!window.mermaid, hasInst: !!window.LRYEditor.instances.size, hljs: !!window.hljs,
    diagram: !!document.querySelector('.lry-editor .lry-diagram'),
    diagramKind: (document.querySelector('.lry-editor .lry-diagram') || {}).dataset && document.querySelector('.lry-editor .lry-diagram').dataset.kind,
    diagramTools: document.querySelectorAll('.lry-editor .lry-diagram-dock-btn').length,
    diagramCanvas: !!(document.querySelector('.lry-editor .lry-diagram') || {}).__lryCanvas
  }));
  ok(s.version === '1.6.0', 'full: 版本 1.6.0(' + s.version + ')');
  ok(s.buttons >= 80 && s.hasInst, 'full: 工具栏 ' + s.buttons + ' 钮,实例已建');
  ok(s.adapterGlobals === 'function/function', 'full: 适配器全局入口(setAdapter / createUrlAdapter)');
  ok(s.mermaid, 'third-party 基址推断:mermaid 已从包内 third-party/ 加载');
  ok(s.diagram && s.diagramKind === 'flow' && s.diagramCanvas && s.diagramTools === 8, '画板:流程图可视化编辑与 8 个自由画布工具已接入');
  /* v1.5.0 的样例块随首页载入;书签卡「获取信息」由 demo 在 memory 适配器之上补的 bookmarkMeta 提供 */
  const demoBlocks = await page.evaluate(async () => {
    const i = [...window.LRYEditor.instances.values()][0];
    const meta = await i.options.adapter.bookmarkMeta('https://example.com/');
    return {
      meta: /演示数据/.test(meta.title) && typeof i.options.adapter.upload === 'function' && typeof i.options.adapter.list === 'function',
      tabs: !!document.querySelector('.lry-editor .lry-tabs'), bookmark: !!document.querySelector('.lry-editor .lry-bookmark'),
      fn: document.querySelectorAll('.lry-editor sup.lry-fn').length, footnotes: !!document.querySelector('.lry-editor .lry-footnotes'),
      title: (document.querySelector('.lry-editor .lry-codebar-title') || {}).value,
      wrapOn: !!document.querySelector('.lry-editor .lry-codebar-btn-on[title="自动换行开关"]'),
      drag: document.querySelectorAll('.lry-editor .lry-row-drag').length
    };
  });
  ok(demoBlocks.meta, 'demo 页:适配器在 memory 之上提供 bookmarkMeta(演示数据,不联网)');
  ok(demoBlocks.tabs && demoBlocks.bookmark && demoBlocks.fn === 1 && demoBlocks.footnotes && demoBlocks.title === 'greet.js' && demoBlocks.wrapOn && demoBlocks.drag >= 10,
    'demo 首页:选项卡 / 书签卡 / 脚注 / 带文件名与换行的代码块 / 块拖拽手柄(' + JSON.stringify(demoBlocks) + ')');

  /* ---- 画板工具切换 / 源码模式隐藏并恢复布局块 ---- */
  await page.evaluate(() => { window.__inst = [...window.LRYEditor.instances.values()][0]; });
  const diagramTool = await page.evaluate(() => {
    const d = document.querySelector('.lry-editor .lry-diagram');
    d.querySelector('[data-tool="text"]').click();
    const picked = d.querySelector('.lry-diagram-stage').dataset.tool;
    d.querySelector('[data-tool="select"]').click();
    return { picked, restored: d.querySelector('.lry-diagram-stage').dataset.tool };
  });
  ok(diagramTool.picked === 'text' && diagramTool.restored === 'select', '画板:自由工具可切换并退回选择');
  await page.evaluate(() => {
    const d = document.querySelector('.lry-editor .lry-diagram');
    [...d.querySelectorAll('.lry-diagram-tab')].find((b) => b.textContent === '源码').click();
    const ta = d.querySelector('.lry-diagram-src-ta');
    ta.value = 'graph TD\n  A-->B\n%% lry-layout v1\n%% {"v":1,"n":{"A":[10,20]},"items":[]}';
    ta.dispatchEvent(new Event('input'));
  });
  await sleep(600);
  await page.evaluate(() => {
    const d = document.querySelector('.lry-editor .lry-diagram');
    [...d.querySelectorAll('.lry-diagram-tab')].find((b) => b.textContent === '可视化').click();
  });
  await sleep(1200);
  const diagramLayout = await page.evaluate(() => window.__inst.getContent());
  ok(/%% lry-layout v1/.test(diagramLayout) && /"A":\[10,20\]/.test(diagramLayout), '画板:源码模式隐藏布局,切回可视化后原样写回');

  /* ---- 编辑态高亮:demo 首页自带代码块样例,载入即着色;资源取自 third-party/highlight/ ---- */
  ok(s.hljs, 'demo 首页自带代码块样例:载入即着色(highlight.js 随首屏加载)');
  await page.evaluate(() => {
    window.__inst = [...window.LRYEditor.instances.values()][0];
    window.__inst.setContent('<p>说明</p><pre class="brush:js;toolbar:false;theme:monokai;">function hi(name) {\n  // 打招呼\n  return "hi " + name;\n}\nconsole.log(hi("a"));</pre>');
  });
  await sleep(1500);
  const hl = await page.evaluate(() => {
    const box = document.querySelector('.lry-editor .lry-codebox');
    const kw = box.querySelector('pre .hljs-keyword');
    const str = box.querySelector('pre .hljs-string');
    const res = performance.getEntriesByType('resource').map((e) => e.name);
    return {
      hljs: !!window.hljs, themes: !!window.LryCodeThemes,
      hljsUrl: res.find((u) => /highlight\.min\.js$/.test(u)) || '', themesUrl: res.find((u) => /lry-code-themes\.js$/.test(u)) || '',
      style: !!document.querySelector('style[data-lry-code-themes="editor"]'), themeClass: box.className,
      kw: kw ? { text: kw.textContent, color: getComputedStyle(kw).color } : null,
      str: str ? { text: str.textContent, color: getComputedStyle(str).color } : null,
      label: box.querySelector('.lry-codebar-lang').textContent,
      html: window.__inst.getContent()
    };
  });
  ok(hl.hljs && hl.themes, 'highlight.js 与调色板就绪');
  ok(/\/third-party\/highlight\/highlight\.min\.js$/.test(hl.hljsUrl) && /\/third-party\/highlight\/lry-code-themes\.js$/.test(hl.themesUrl),
    '高亮资源取自包内 third-party/highlight/(' + hl.hljsUrl.replace(/^https?:\/\/[^/]+/, '') + ')');
  ok(hl.style && /theme-monokai/.test(hl.themeClass) && hl.label === 'JavaScript', '主题类与顶栏语言名');
  ok(hl.kw && hl.kw.text === 'function' && hl.str && hl.str.text === '"hi "', '编辑区令牌装饰(关键字/字符串)');
  const want = await page.evaluate(() => {
    const p = window.LryCodeThemes.palette('monokai');
    const probe = document.createElement('span'); document.body.appendChild(probe);
    probe.style.color = p.token.keyword; const kw = probe.style.color;
    probe.style.color = p.token.string; const str = probe.style.color; probe.remove();
    return { kw, str };
  });
  ok(hl.kw.color === want.kw && hl.str.color === want.str, '令牌颜色即该代码块主题(monokai)的调色板(' + hl.kw.color + ' / ' + hl.str.color + ')');
  ok(/<pre class="brush:js;toolbar:false;theme:monokai;">function hi\(name\) \{\n  \/\/ 打招呼/.test(hl.html) && !/<pre[^>]*>[\s\S]*<span/.test(hl.html), '着色不进序列化');

  /* ---- 顶栏语言下拉 ---- */
  const lb = await page.evaluate(() => { const b = document.querySelector('.lry-editor .lry-codebar-lang'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.click(lb.x, lb.y);
  await sleep(300);
  const pop = await page.evaluate(() => { const p = document.querySelector('.lry-codelang-pop'); return p ? { n: p.querySelectorAll('.lry-menu-item').length, active: (p.querySelector('.lry-menu-active .lry-menu-text') || {}).textContent } : null; });
  ok(!!pop && pop.n >= 50 && pop.active === 'JavaScript', '语言下拉弹出(' + (pop && pop.n) + ' 项,当前 ' + (pop && pop.active) + ')');
  await page.keyboard.type('py');
  await page.keyboard.press('Enter');
  await sleep(300);
  const afterPick = await page.evaluate(() => ({ label: document.querySelector('.lry-editor .lry-codebar-lang').textContent, html: window.__inst.getContent().slice(0, 70), pop: !!document.querySelector('.lry-codelang-pop') }));
  ok(afterPick.label === 'Python' && /brush:python;toolbar:false;theme:monokai;/.test(afterPick.html) && !afterPick.pop, '搜索并回车:切换为 Python,保留主题');

  /* ---- 公式 KaTeX 编辑态 / 符号面板 ---- */
  await page.evaluate(() => window.__inst.setContent('<p>公式 <span class="lry-math">\\(x^2\\)</span></p>'));
  await sleep(1200);
  const formula = await page.evaluate(() => ({
    rendered: !!document.querySelector('.lry-editor .lry-math .katex'),
    html: window.__inst.getContent()
  }));
  ok(formula.rendered && /<span class="lry-math">\\\(x\^2\\\)<\/span>/.test(formula.html), '公式:KaTeX 编辑态渲染且序列化保持定界符契约');
  await page.evaluate(() => document.querySelector('.lry-editor [data-cmd="formula"]').click());
  await sleep(250);
  const formulaPalette = await page.evaluate(() => ({
    open: !!document.querySelector('.lry-formula'),
    symbols: document.querySelectorAll('.lry-formula-sym').length,
    tabs: document.querySelectorAll('.lry-formula-tabs .lry-tab').length
  }));
  ok(formulaPalette.open && formulaPalette.symbols >= 20 && formulaPalette.tabs >= 5, '公式:对话框符号面板与实时预览入口');
  await page.evaluate(() => document.querySelectorAll('.lry-dialog-x').forEach((x) => x.click()));
  await sleep(200);

  /* ---- Markdown 文件导入:浏览器 File + file input change 全链路 ---- */
  await page.evaluate(() => {
    const button = document.querySelector('.lry-editor [data-cmd="contentimport"]');
    if (button) button.click();
  });
  await sleep(500);
  const importOpened = await page.evaluate(() => {
    const dialog = document.querySelector('.lry-dialog');
    return !!dialog && !!dialog.querySelector('input[type="file"]') && !!dialog.querySelector('textarea');
  });
  ok(importOpened, 'Markdown 导入:工具栏按钮打开含文件选择和粘贴入口的对话框');
  await page.evaluate(() => {
    const input = document.querySelector('.lry-dialog input[type="file"]');
    const transfer = new DataTransfer();
    transfer.items.add(new File(['# 浏览器导入\n\n**文件正文**\n\n- 项目甲\n- 项目乙'], 'browser-import.md', { type: 'text/markdown' }));
    Object.defineProperty(input, 'files', { configurable: true, value: transfer.files });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(() => !document.querySelector('.lry-dialog') && window.__inst.getContent().includes('浏览器导入'), { timeout: 5000 });
  const imported = await page.evaluate(() => ({ html: window.__inst.getContent(), dialog: !!document.querySelector('.lry-dialog') }));
  ok(/<h1[^>]*>浏览器导入/.test(imported.html) && /<strong>文件正文<\/strong>/.test(imported.html) && /<li>项目甲<\/li>/.test(imported.html), 'Markdown 导入:浏览器 File 读取后标题、加粗与列表写入编辑器');
  ok(!imported.dialog, 'Markdown 导入:成功后对话框关闭');

  /* ---- 预告下一行 / 回车跳出 ---- */
  await page.evaluate(() => { window.__inst.setContent('<p>段落文字</p><pre class="brush:js;toolbar:false;">const a = 1;</pre>'); });
  await sleep(300);
  const nl = await page.evaluate(() => {
    const line = document.querySelector('.lry-editor .lry-next-line');
    if (!line) return null;
    const r = line.getBoundingClientRect(); const add = line.querySelector('.lry-next-add');
    return { x: r.left + r.width / 2, y: r.top + 13, opacity: getComputedStyle(add).opacity, hint: line.querySelector('.lry-next-hint').textContent };
  });
  ok(!!nl && nl.opacity !== '0' && /继续输入/.test(nl.hint), '文末代码块下方出现预告下一行,「+」常显');
  await page.mouse.click(nl.x, nl.y);
  await page.keyboard.type('下一行');
  const afterNext = await page.evaluate(() => window.__inst.getContent());
  ok(/<\/pre><p>下一行<\/p>$/.test(afterNext), '点预告行:新起段落并可直接输入');
  await page.evaluate(() => { const ed = window.__inst.editor; ed.chain().setContent('<pre class="brush:js;toolbar:false;">a</pre>').setTextSelection(2).run(); });
  await page.evaluate(() => window.__inst.editor.view.focus());
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Z');
  ok((await page.evaluate(() => window.__inst.getContent())) === '<pre class="brush:js;toolbar:false;">a</pre><p>Z</p>', '连按两次回车跳出代码块');

  /* ---- 默认 memory 适配器:粘贴图片 / 拖入视频 ---- */
  await page.evaluate(() => { const ed = window.__inst.editor; ed.chain().setContent('<p>锚点</p>').setTextSelection(3).run(); ed.view.focus(); });
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])], 'p.png', { type: 'image/png' }));
    window.__inst.editor.view.dom.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
  });
  await sleep(400);
  const pasted = await page.evaluate(() => window.__inst.getContent());
  ok(/<img src="data:image\/png;base64,/.test(pasted), '粘贴图片:经默认 memory 适配器转 dataURI 插入');
  /* 官方 Image 扩展默认不解析 data: 地址:此前默认 memory 流程存下的内容重新载入时,图片整张丢掉 */
  await page.evaluate(() => { window.__savedImg = window.__inst.getContent(); window.__inst.setContent(window.__savedImg); });
  await sleep(250);
  const reloaded = await page.evaluate(() => ({ same: window.__inst.getContent() === window.__savedImg, imgs: document.querySelectorAll('.lry-editor .ProseMirror img[src^="data:image/png"]').length }));
  ok(reloaded.same && reloaded.imgs === 1, '默认 memory 流程:带 dataURI 图片的内容重新载入后逐字节一致(存量缺陷:图片在解析阶段被丢弃)');
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['video-bytes'], 'v.mp4', { type: 'video/mp4' }));
    window.__inst.editor.view.dom.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 50, clientY: 200 }));
  });
  await sleep(400);
  const dropped = await page.evaluate(() => ({ html: window.__inst.getContent(), pill: !!document.querySelector('.lry-upload-pill') }));
  ok(/<video[^>]*src="data:video\/mp4;base64,/.test(dropped.html) && !dropped.pill, '拖入视频:经适配器插入 video,进度条已移除');
  await page.evaluate(() => { window.__inst.editor.view.focus(); });
  const ib = await page.evaluate(() => { const b = document.querySelector('.lry-editor [data-cmd=insertimage]'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.click(ib.x, ib.y);
  await sleep(400);
  ok(await page.evaluate(() => !!document.querySelector('.lry-gallery-item img[src^="data:image/png"]')), '在线管理画廊列出已上传图片(memory 适配器 list)');
  await page.evaluate(() => document.querySelectorAll('.lry-dialog-x').forEach((x) => x.click()));
  await sleep(300);

  /* ---- 富文本粘贴里的 data: 图片:延迟转存到实例的适配器(存量缺陷:解析阶段被丢弃,转存从未触发) ---- */
  const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  await page.evaluate((src) => {
    window.__px = [];
    const host = document.createElement('div');
    host.id = 'px_host';
    document.body.appendChild(host);
    window.__pxInst = LRYEditor.create({
      mount: '#px_host', textarea: '__px', value: '<p>锚点</p>',
      adapter: {
        name: 'paste-probe',
        upload: async (file) => { window.__px.push(file.name + '|' + file.type + '|' + file.size); return { url: '/probe/' + file.name, title: file.name, filetype: 1 }; },
        list: async () => ({ list: [], total: 0 }),
        catch: async (sources) => ({ state: 'SUCCESS', list: sources.map((x) => ({ state: 'SUCCESS', url: '/probe/c.png', source: x })) }),
        ai: async () => ''
      }
    });
  }, PNG_1PX);
  await sleep(200); /* 粘贴监听在 Tiptap 的 create 事件(下一拍)里挂载 */
  await page.evaluate((src) => {
    const ed = window.__pxInst.editor;
    ed.chain().setTextSelection(3).run();
    ed.view.focus();
    const dt = new DataTransfer();
    dt.setData('text/html', '<p>图文<b>混排</b><img src="' + src + '"></p>');
    dt.setData('text/plain', '图文混排');
    ed.view.dom.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
  }, PNG_1PX);
  await sleep(600);
  const transferred = await page.evaluate(() => ({ calls: window.__px, html: window.__pxInst.getContent() }));
  ok(transferred.calls.length === 1 && /^paste-.*\.png\|image\/png\|\d+$/.test(transferred.calls[0]) && /<strong>混排<\/strong><img src="\/probe\/paste-[^"]+\.png"/.test(transferred.html),
    '富文本粘贴:data: 图片延迟转存到实例的适配器,文字格式保留(' + JSON.stringify(transferred.calls) + ')');
  await page.evaluate(() => { window.__pxInst.destroy(); document.getElementById('px_host').remove(); });

  /* ---- 链接上下文条 / 查找条(真实鼠标键盘) ---- */
  await page.evaluate(() => window.__inst.setContent('<p>前文<a href="https://example.com/page">站内链接</a>后文</p>'));
  await sleep(300);
  const al = await page.evaluate(() => { const a = document.querySelector('.lry-editor .ProseMirror a[href]'); const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.click(al.x, al.y);
  await sleep(350);
  const ctx = await page.evaluate(() => { const b = document.querySelector('.lry-ctxbar'); return b ? { display: getComputedStyle(b).display, text: b.textContent, top: Math.round(b.getBoundingClientRect().top), tb: Math.round(document.querySelector('.lry-toolbar').getBoundingClientRect().bottom) } : null; });
  ok(ctx && ctx.display === 'flex' && /example\.com\/page/.test(ctx.text) && ctx.top >= ctx.tb, '点击链接:链接上下文条出现,不盖工具栏');
  await page.evaluate(() => { const ed = window.__inst.editor; ed.view.focus(); ed.chain().setTextSelection(1).run(); });
  await page.keyboard.down('Control'); await page.keyboard.press('f'); await page.keyboard.up('Control');
  await sleep(300);
  await page.keyboard.type('链接');
  await sleep(400);
  ok(await page.evaluate(() => document.querySelectorAll('.lry-find-match, .lry-find-active').length === 1), 'Ctrl+F 查找条:匹配高亮');
  await page.keyboard.press('Escape');

  /* ---- Markdown 分栏(showdown 同样走 third-party 基址推断) ---- */
  await page.evaluate(() => { const ed = window.__inst.editor; ed.view.focus(); ed.chain().setTextSelection(1).run(); });
  await page.evaluate(() => document.querySelector('.lry-editor [data-cmd=markdown]').click());
  await sleep(800);
  const md = await page.evaluate(() => ({ mode: !!document.querySelector('.lry-editor.lry-md-mode'), showdown: !!window.showdown, src: (document.querySelector('.lry-md-src') || {}).value || '' }));
  ok(md.mode && md.showdown && /站内链接/.test(md.src), 'Markdown 分栏:showdown 从 third-party 加载,源码栏有内容');
  await page.evaluate(() => { const ta = document.querySelector('.lry-md-src'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
  await page.keyboard.type('焦点保持');
  await sleep(500);
  const mdTyped = await page.evaluate(() => ({ focused: document.activeElement === document.querySelector('.lry-md-src'), html: window.__inst.getContent() }));
  ok(mdTyped.focused && mdTyped.html.includes('焦点保持'), 'Markdown 分栏:真实键盘输入同步预览后焦点留在源码栏');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await sleep(500);
  const mdDeleted = await page.evaluate(() => ({ focused: document.activeElement === document.querySelector('.lry-md-src'), html: window.__inst.getContent() }));
  ok(mdDeleted.focused && !mdDeleted.html.includes('焦点保持'), 'Markdown 分栏:真实键盘删除同步预览后焦点仍留在源码栏');
  await page.evaluate(() => { window.__inst.mdApi.toggle(); });
  await sleep(300);

  /* ================= v1.5.0:jsdom 测不到的部分(真实选区 / 焦点 / 原生拖放 / 真实按键) =================
   * jsdom 没有 Selection API:范围选区会立刻折叠为空,所以格式刷这类依赖选区的功能只能在这里验 */
  const setDoc = async (html) => { await page.evaluate((h) => window.__inst.setContent(h), html); await sleep(250); };
  const content = () => page.evaluate(() => window.__inst.getContent());
  const center = (sel, nth = 0) => page.evaluate((s, n) => { const el = document.querySelectorAll(s)[n]; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, sel, nth);
  const clickEl = async (sel, nth) => { const c = await center(sel, nth); await page.mouse.click(c.x, c.y); await sleep(120); };
  const closeDialogs = async () => { await page.evaluate(() => document.querySelectorAll('.lry-dialog-x').forEach((x) => x.click())); await sleep(250); };
  /* 真实鼠标拖选 from..to(用 coordsAtPos 取字符左右边缘) */
  const dragSelect = async (from, to) => {
    const c = await page.evaluate((a, b) => { const v = window.__inst.editor.view; const c1 = v.coordsAtPos(a), c2 = v.coordsAtPos(b); return { x1: c1.left, x2: c2.left, y: (c1.top + c1.bottom) / 2 }; }, from, to);
    await page.mouse.move(c.x1 + 0.5, c.y);
    await page.mouse.down();
    await page.mouse.move(c.x2 - 0.5, c.y, { steps: 8 });
    await page.mouse.up();
    await sleep(100);
  };

  /* ---- 格式刷:真实拖选 → 拾取 → 另一段落里拖选目标,松手后应用 ----
   * 目标要放在另一段:同一段里刷出相同格式后,ProseMirror 会把相邻且格式相同的文本合并成一个节点,看不出区别 */
  await setDoc('<p><strong><span style="color:red">粗红</span></strong></p><p>目标文字</p>');
  await dragSelect(1, 3);
  ok(await page.evaluate(() => { const s = window.__inst.editor.state.selection; return s.from === 1 && s.to === 3; }), '真实拖选:选区正好落在「粗红」');
  await clickEl('.lry-editor [data-cmd=formatmatch]');
  ok(await page.evaluate(() => !!window.__inst._painter && document.querySelector('.lry-editor [data-cmd=formatmatch]').classList.contains('lry-btn-tool-active')), '格式刷:拾取格式,按钮进入激活态');
  /* 在既有选区的边缘按下会被 ProseMirror 当成"拖动选中内容"而把选区扩出去:先点一下目标段开头收起选区 */
  const p2 = await page.evaluate(() => { const c = window.__inst.editor.view.coordsAtPos(5); return { x: c.left, y: (c.top + c.bottom) / 2 }; });
  await page.mouse.click(p2.x + 1, p2.y);
  await sleep(120);
  ok(await page.evaluate(() => !!window.__inst._painter), '格式刷:选区变化(收起)不消耗格式刷');
  await dragSelect(5, 9);
  const painted = await page.evaluate(() => ({ html: window.__inst.getContent(), painter: !!window.__inst._painter, pressed: document.querySelector('.lry-editor [data-cmd=formatmatch]').getAttribute('aria-pressed') }));
  ok(/<p>(<strong><span style="color: ?red;? ?">粗红<\/span><\/strong>|<span style="color: red;"><strong>粗红<\/strong><\/span>)<\/p><p>(<strong><span style="color: red;">目标文字<\/span><\/strong>|<span style="color: red;"><strong>目标文字<\/strong><\/span>)<\/p>/.test(painted.html) && !painted.painter && painted.pressed === 'false',
    '格式刷:拖选「目标文字」松手后应用加粗 + 颜色,随后退出格式刷(' + painted.html + ')');

  /* ---- 对话框:真实打开 → 焦点入框 → Esc 关闭 → 焦点还原 ---- */
  await setDoc('<p>链接文字</p>');
  await clickEl('.lry-editor [data-cmd=link]');
  await sleep(200);
  const dlgOpen = await page.evaluate(() => { const d = document.querySelector('.lry-dialog'); return d ? { inside: d.contains(document.activeElement), role: d.getAttribute('role'), modal: d.getAttribute('aria-modal') } : null; });
  ok(dlgOpen && dlgOpen.inside && dlgOpen.role === 'dialog' && dlgOpen.modal === 'true', '对话框:打开后焦点在框内,role=dialog / aria-modal');
  await page.keyboard.press('Escape');
  await sleep(350);
  const dlgClosed = await page.evaluate(() => ({ open: !!document.querySelector('.lry-dialog'), tag: document.activeElement.tagName, cls: document.activeElement.className }));
  ok(!dlgClosed.open && dlgClosed.tag !== 'BODY', '对话框:真实 Esc 关闭,焦点还原到原元素(' + dlgClosed.tag + '.' + dlgClosed.cls + ')');

  /* ---- Ctrl+Shift+V 纯文本粘贴:把富文本写进系统剪贴板,走真实的原生粘贴 ----
   * 剪贴板事件不带修饰键状态,编辑器靠宿主跟踪 keydown / keyup / blur 判断(此前真实浏览器里从未触发);
   * 用合成的 paste 事件测不出来:无头浏览器里空剪贴板的原生粘贴会让编辑区失焦一次,blur 就把标记清掉了 */
  await page.evaluate(async () => {
    await navigator.clipboard.write([new ClipboardItem({
      'text/plain': new Blob(['加粗 https://example.com/x'], { type: 'text/plain' }),
      'text/html': new Blob(['<p><strong>加粗</strong> <a href="https://example.com/x">https://example.com/x</a></p>'], { type: 'text/html' })
    })]);
  });
  const pasteNative = async (shift) => {
    await setDoc('<p></p>');
    await page.evaluate(() => { const ed = window.__inst.editor; ed.chain().setTextSelection(1).run(); ed.view.focus(); });
    if (shift) await page.keyboard.down('Shift');
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyV');
    await page.keyboard.up('Control');
    if (shift) await page.keyboard.up('Shift');
    await sleep(450);
    return content();
  };
  const rich = await pasteNative(false);
  ok(/<strong>加粗<\/strong>/.test(rich) && /<a [^>]*href="https:\/\/example\.com\/x"/.test(rich), 'Ctrl+V:原生粘贴保留加粗与链接(' + rich + ')');
  await page.evaluate(() => { const ed = window.__inst.editor; ed.chain().setTextSelection(1).run(); ed.view.focus(); });
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  ok(await page.evaluate(() => { const k = window.__inst._modKeys; return !!(k && k.mod && k.shift); }), '修饰键跟踪:真实按键 Ctrl / Shift 按下期间记录修饰状态');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  const plain = await pasteNative(true);
  ok(plain === '<p>加粗 https://example.com/x</p>', 'Ctrl+Shift+V:原生粘贴走纯文本,不加粗、网址不转链接(' + plain + ')');
  ok(/<strong>加粗<\/strong>/.test(await pasteNative(false)), '再按 Ctrl+V:恢复富文本粘贴');

  /* ---- 块拖拽:真实原生拖放(悬停 → 按住 → 分步移动 → 松开) ---- */
  await setDoc('<p>甲</p><p>乙</p><p>丙</p>');
  const dragInfo = await page.evaluate(() => [...document.querySelectorAll('.lry-editor .lry-row-drag')].map((h) => { const r = h.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, draggable: h.draggable, text: h.textContent }; }));
  ok(dragInfo.length === 3 && dragInfo.every((d) => d.draggable && d.text === '⋮⋮'), '块拖拽:每个顶层块一个可拖动的 ⋮⋮ 手柄');
  await page.mouse.move(dragInfo[0].x, dragInfo[0].y);
  await sleep(150);
  await page.mouse.down();
  await page.mouse.move(dragInfo[0].x + 60, dragInfo[0].y + 8, { steps: 4 });
  await page.mouse.move(dragInfo[2].x + 60, dragInfo[2].y + 26, { steps: 12 });
  await sleep(250);
  const dragging = await page.evaluate(() => !!document.querySelector('.lry-drop-line'));
  await page.mouse.up();
  await sleep(350);
  const dragged = await page.evaluate(() => ({ text: window.__inst.editor.state.doc.textContent, line: !!document.querySelector('.lry-drop-line') }));
  ok(dragging && !dragged.line, '块拖拽:拖动中显示落点线,松手后移除');
  ok(dragged.text === '乙丙甲', '块拖拽:原生拖放把第 1 块移到末尾(' + dragged.text + ')');

  /* ---- 真实按键:F8 专注 / F9 打字机 / Ctrl+Alt+F 脚注 ---- */
  await setDoc('<p>一</p><p>二</p>');
  await page.evaluate(() => { const ed = window.__inst.editor; ed.chain().setTextSelection(2).run(); ed.view.focus(); });
  await page.keyboard.press('F8');
  const f8on = await page.evaluate(() => ({ focus: window.__inst.writingApi.isFocus(), cls: window.__inst.wrapper.classList.contains('lry-focus-mode'), focused: window.__inst.wrapper.querySelectorAll('.lry-block-focused').length }));
  ok(f8on.focus && f8on.cls && f8on.focused === 1, 'F8:开启专注模式,当前块高亮');
  await page.keyboard.press('F9');
  ok(await page.evaluate(() => window.__inst.writingApi.isTypewriter() && window.__inst.wrapper.classList.contains('lry-typewriter-mode')), 'F9:开启打字机模式');
  await page.keyboard.press('F8');
  await page.keyboard.press('F9');
  ok(await page.evaluate(() => !window.__inst.writingApi.isFocus() && !window.__inst.writingApi.isTypewriter()), 'F8 / F9 再按一次关闭');
  await setDoc('<p>句一</p>');
  await page.evaluate(() => { const ed = window.__inst.editor; ed.chain().setTextSelection(3).run(); ed.view.focus(); });
  await page.keyboard.down('Control');
  await page.keyboard.down('Alt');
  await page.keyboard.press('KeyF');
  await page.keyboard.up('Alt');
  await page.keyboard.up('Control');
  await sleep(250);
  const fn = await content();
  ok(/<sup class="lry-fn">1<\/sup>/.test(fn) && /<div class="lry-footnotes"><p class="lry-fn-def"><sup class="lry-fn-label">1<\/sup>/.test(fn), 'Ctrl+Alt+F:插入脚注引用与定义(' + fn + ')');
  await page.keyboard.type('脚注说明');
  await sleep(200);
  ok(/<sup class="lry-fn-label">1<\/sup> 脚注说明/.test(await content()), '脚注:插入后光标在定义行,直接输入');

  /* ---- 代码块:真实输入文件名(回车确认)+ 换行开关 ---- */
  await setDoc('<pre class="brush:js;toolbar:false;">const a = 1;</pre>');
  await clickEl('.lry-editor .lry-codebar-title');
  await page.keyboard.type('app.js');
  await page.keyboard.press('Enter');
  await sleep(200);
  await clickEl('.lry-editor .lry-codebar-btn[title="自动换行开关"]');
  ok((await content()) === '<pre class="brush:js;toolbar:false;lry-code-wrap" title="app.js">const a = 1;</pre>', '代码块:文件名 + 换行写入契约形态(' + await content() + ')');
  await clickEl('.lry-editor .lry-codebar-btn[title="自动换行开关"]');
  ok((await content()) === '<pre class="brush:js;toolbar:false;" title="app.js">const a = 1;</pre>', '代码块:换行可真正关掉');

  /* ---- 表格网格:真实鼠标悬停 + 点选(打开弹层用 DOM 点击:到这一步页面已滚动,真实点击可能落到悬浮条上) ---- */
  await setDoc('<p>x</p>');
  await page.evaluate(() => document.querySelector('.lry-editor [data-cmd=inserttable]').click());
  await sleep(250);
  const g3 = await center('.lry-tgrid-cell:nth-child(22)'); /* 第 3 行第 2 列 */
  await page.mouse.move(g3.x, g3.y);
  await sleep(120);
  ok((await page.evaluate(() => document.querySelector('.lry-tgrid-label').textContent)) === '3 × 2 表格', '表格网格:悬停显示「3 × 2 表格」');
  await page.mouse.click(g3.x, g3.y);
  await sleep(300);
  const gridHtml = await content();
  ok(/<thead><tr>(<th><\/th>){2}<\/tr><\/thead><tbody>(<tr>(<td><\/td>){2}<\/tr>){2}<\/tbody>/.test(gridHtml) && !(await page.evaluate(() => !!document.querySelector('.lry-tgrid-pop'))), '表格网格:点选插入 3 行 × 2 列,首行为表头');

  /* ---- 书签卡「获取信息」:实例级适配器提供 bookmarkMeta,真实输入与点击 ---- */
  await page.evaluate(() => {
    window.__meta = [];
    const host = document.createElement('div');
    host.id = 'bm_host';
    document.body.appendChild(host);
    window.__bmInst = LRYEditor.create({
      mount: '#bm_host', textarea: '__bm', value: '<p>x</p>',
      adapter: Object.assign({}, LRYEditor.memoryAdapter, {
        async bookmarkMeta(url) { window.__meta.push(url); return { url, title: '浏览器里的标题', desc: '浏览器里的简介', icon: '' }; }
      })
    });
    window.__bmInst.editor.chain().setContent('<p>x</p>').focus('end').run();
    LRYEditor._internals.openBookmarkDialog(window.__bmInst, {});
  });
  await sleep(250);
  await page.keyboard.type('example.com/a');
  await clickEl('.lry-dialog .lry-bm-urlrow .lry-btn');
  await page.waitForFunction(() => document.querySelectorAll('.lry-dialog input')[1].value === '浏览器里的标题', { timeout: 4000 });
  await page.evaluate(() => document.querySelector('.lry-dialog .lry-dialog-foot .lry-btn-primary').click());
  await sleep(350);
  const bm = await page.evaluate(() => ({ html: window.__bmInst.getContent(), calls: window.__meta, open: !!document.querySelector('.lry-dialog') }));
  ok(bm.calls.join() === 'https://example.com/a' && /<span class="lry-bookmark-title">浏览器里的标题<\/span><span class="lry-bookmark-desc">浏览器里的简介<\/span>/.test(bm.html) && !bm.open, '书签卡:经实例适配器的 bookmarkMeta 抓取并插入(' + bm.html.slice(0, 90) + '…)');
  await page.evaluate(() => { window.__bmInst.destroy(); document.getElementById('bm_host').remove(); });

  /* ---- 图片灯箱:真实点击图片 → 上下文条 → 大图预览 → Esc ---- */
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  await setDoc('<p><img src="' + PNG + '" width="240" height="80"></p>');
  await clickEl('.lry-editor .ProseMirror img');
  await sleep(400);
  ok(await page.evaluate(() => !!document.querySelector('.lry-ctxbar [title^="大图预览"]')), '图片:真实点击选中图片,上下文条出现「大图预览」');
  await clickEl('.lry-ctxbar [title^="大图预览"]');
  await sleep(250);
  ok(await page.evaluate(() => { const lb = document.querySelector('.lry-lightbox'); return !!lb && getComputedStyle(lb).display !== 'none' && !!lb.querySelector('.lry-lightbox-img'); }), '灯箱:打开');
  await page.keyboard.press('Escape');
  await sleep(300);
  ok(await page.evaluate(() => !document.querySelector('.lry-lightbox')), '灯箱:Esc 关闭');

  /* ---- 历史版本:状态栏入口 → 对话框 → Esc(前面的用例改动很多,自动保存可能已先记过版本:按相对份数断言) ---- */
  const hist = await page.evaluate(() => {
    const before = window.__inst.historyApi.list().length;
    window.__inst.historyApi.saveNow('浏览器');
    const btn = [...document.querySelectorAll('.lry-editor .lry-status-btn')].find((b) => /^历史版本/.test(b.textContent.trim()));
    const text = btn.textContent.trim();
    btn.click();
    return { before, text, after: window.__inst.historyApi.list().length };
  });
  await sleep(250);
  ok(hist.text === '历史版本(' + hist.after + ')' && hist.after === Math.min(5, hist.before + 1), '历史版本:保存一版后按钮显示份数(' + hist.text + ')');
  ok(await page.evaluate((n) => { const d = document.querySelector('.lry-dialog'); return !!d && d.querySelectorAll('.lry-snap-item').length === n && d.contains(document.activeElement); }, hist.after), '历史版本:对话框列出快照,焦点入框');
  await page.keyboard.press('Escape');
  await sleep(350);
  ok(await page.evaluate(() => !document.querySelector('.lry-dialog')), '历史版本:Esc 关闭');
  await page.evaluate(() => { try { Object.keys(localStorage).filter((k) => /^lry-autosave-/.test(k)).forEach((k) => localStorage.removeItem(k)); } catch (e) { /* ignore */ } });

  /* ---- v1.6.0 真实浏览器交互回归 ---- */
  /* 1. 智能空行 Placeholder */
  await setDoc('');
  const phText = await page.evaluate(() => {
    const p = document.querySelector('.lry-editor .ProseMirror p');
    return p ? (p.getAttribute('data-placeholder') || '') : '';
  });
  ok(/输入正文/.test(phText), 'Placeholder:空文档渲染中文引导提示(' + phText + ')');

  /* 2. 划词工具条「转换块类型」下拉:选中正文 → 转为 H2 → 按钮标签实时更新 */
  await setDoc('<p>划词转换标题测试</p>');
  await page.evaluate(() => {
    const ed = window.__inst.editor;
    ed.chain().focus().setTextSelection({ from: 1, to: 5 }).run();
  });
  await sleep(250);
  const bbl0 = await page.evaluate(() => {
    const b = document.querySelector('.lry-bubble');
    const btn = b && b.querySelector('.lry-bubble-txt');
    return { vis: !!b && getComputedStyle(b).display !== 'none', text: btn ? btn.textContent.trim() : '' };
  });
  ok(bbl0.vis && bbl0.text === '正文 ▾', '划词条:选中正文显示「正文 ▾」(' + JSON.stringify(bbl0) + ')');
  await clickEl('.lry-bubble .lry-bubble-txt');
  await sleep(200);
  await page.evaluate(() => {
    const item = [...document.querySelectorAll('.lry-turninto-pop .lry-menu-item')].find((b) => /标题 2/.test(b.textContent));
    if (item) item.click();
  });
  await sleep(250);
  const bbl1 = await page.evaluate(() => ({ html: window.__inst.getContent(), label: (document.querySelector('.lry-bubble .lry-bubble-txt') || {}).textContent || '' }));
  ok(/^<h2>划词转换标题测试<\/h2>$/.test(bbl1.html) && bbl1.label.trim() === 'H2 ▾', '划词条:一键转换为 H2 且按钮同步为 H2 ▾(' + JSON.stringify(bbl1) + ')');

  /* 3. 高亮块上下文条:点击进入 → 彩点切换「警示」 */
  await setDoc('<blockquote class="lry-card lry-card-info"><p>需要切色的高亮块</p></blockquote>');
  await clickEl('.lry-editor .ProseMirror blockquote.lry-card p');
  await sleep(300);
  ok(await page.evaluate(() => {
    const b = document.querySelector('.lry-ctxbar');
    return !!b && getComputedStyle(b).display !== 'none' && b.querySelectorAll('.lry-ctx-dot').length === 4;
  }), '高亮块:光标进入浮现 4 彩点上下文条');
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.lry-ctxbar button')].find((b) => b.textContent.trim() === '警示');
    if (btn) btn.click();
  });
  await sleep(200);
  ok(await page.evaluate(() => window.__inst.getContent().includes('lry-card-warning')), '高亮块:点击「警示」切换为 lry-card-warning');

  /* 4. 行内状态胶囊上下文条:点击进入 → 切「已完成」 */
  await setDoc('<p>进度:<span class="lry-status lry-status-info">进行中</span></p>');
  await clickEl('.lry-editor .ProseMirror .lry-status');
  await sleep(300);
  ok(await page.evaluate(() => {
    const b = document.querySelector('.lry-ctxbar');
    return !!b && getComputedStyle(b).display !== 'none' && b.querySelectorAll('.lry-ctx-dot').length === 5;
  }), '状态卡:光标进入浮现 5 态上下文条');
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.lry-ctxbar button')].find((b) => b.textContent.trim() === '已完成');
    if (btn) btn.click();
  });
  await sleep(200);
  ok(await page.evaluate(() => window.__inst.getContent().includes('<span class="lry-status lry-status-ok">已完成</span>')), '状态卡:点击「已完成」更新类型与文案');

  /* 5. 成对符号智能包裹(真实按键) + 语雀 :::warning 快捷输入 */
  await setDoc('<p>wrapme</p>');
  await page.evaluate(() => window.__inst.editor.chain().focus().setTextSelection({ from: 1, to: 7 }).run());
  await page.keyboard.press('(');
  await sleep(150);
  ok(await page.evaluate(() => window.__inst.getText().trim() === '(wrapme)'), '智能包裹:真实按 ( 包裹为 (wrapme)');
  await page.keyboard.press('`');
  await sleep(150);
  ok(await page.evaluate(() => window.__inst.getContent().includes('(<code>wrapme</code>)')), '智能包裹:继续按 ` 转为行内代码');
  await setDoc('<p></p>');
  await page.evaluate(() => window.__inst.editor.chain().focus('start').run());
  await page.keyboard.type(':::warning ');
  await sleep(200);
  ok(await page.evaluate(() => /<blockquote class="lry-card lry-card-warning">/.test(window.__inst.getContent())), '快捷输入:行首 :::warning + 空格 生成语雀警示高亮块');

  /* 6. 斜杠面板 ←/→ 切分组 + 最近常用记录 */
  await page.evaluate(() => { try { localStorage.removeItem('lry-editor-slash-recent'); } catch (e) { /* ignore */ } });
  await setDoc('<p></p>');
  await page.evaluate(() => window.__inst.editor.chain().focus('start').run());
  await page.keyboard.type('/');
  await sleep(200);
  await page.keyboard.press('ArrowRight');
  await sleep(150);
  const slashTab = await page.evaluate(() => (document.querySelector('.lry-slash-pop .lry-tab-active') || {}).textContent || '');
  ok(slashTab === '基础卡片', '斜杠面板:按 ArrowRight 切到「基础卡片」分组(' + slashTab + ')');
  await page.keyboard.press('Escape');
  await sleep(100);

  /* 7. 自动排版:盘古中英文加空格(跳过行内代码) */
  await setDoc('<p>使用Vue3开发2026版与<code>Vue3中文</code></p>');
  await clickEl('.lry-tool-btn[data-cmd="autotypeset"]');
  await sleep(200);
  await clickEl('.lry-autotypeset .lry-btn-primary');
  await sleep(250);
  const panguRes = await page.evaluate(() => window.__inst.getContent());
  ok(panguRes.includes('使用 Vue3 开发 2026 版与<code>Vue3中文</code>'), '自动排版:真实点击执行盘古空格且不碰行内代码(' + panguRes + ')');

  /* 8. 大纲当前章节联动高亮 */
  await setDoc('<h1>第一章</h1><p>甲</p><h2>第二节</h2><p>乙</p>');
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.lry-editor .lry-status-btn')].find((b) => b.textContent.trim() === '大纲');
    if (btn && !btn.classList.contains('lry-status-btn-active')) btn.click();
    const ed = window.__inst.editor;
    ed.chain().focus('end').run();
  });
  await sleep(250);
  const activeOl = await page.evaluate(() => {
    const r = document.querySelector('.lry-outline-row.lry-outline-active .lry-outline-item');
    return r ? r.textContent.trim() : '';
  });
  ok(activeOl === '第二节', '大纲联动:光标移至第二节正文时大纲高亮「第二节」(' + activeOl + ')');

  /* ---- 移动端视口 ---- */
  await page.setViewport({ width: 390, height: 800 });
  await page.evaluate(() => window.__inst.setContent('<p>移动端</p><pre class="brush:js;toolbar:false;">const a = 1;</pre>'));
  await sleep(500);
  const mob = await page.evaluate(() => { const a = document.querySelector('.lry-next-add'); const r = a.getBoundingClientRect(); const t = document.querySelector('.lry-next-hint').getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), vw: window.innerWidth, textLeft: Math.round(t.left) }; });
  ok(mob.left >= 0 && mob.right <= mob.vw && mob.right <= mob.textLeft, '390px:预告行「+」在视口内且不压文字(' + JSON.stringify(mob) + ')');
  await page.setViewport({ width: 1280, height: 900 });

  /* ================= demo/lite.html(lite 版) ================= */
  await page.goto(base + '/demo/lite.html', { waitUntil: 'networkidle0' });
  await sleep(400);
  const lite = await page.evaluate(() => ({ version: window.LRYEditorLite.VERSION, buttons: document.querySelectorAll('.lry-lite .lry-tool-btn').length, has: !!document.querySelector('.lry-lite') }));
  ok(lite.version === '1.6.0' && lite.has, 'lite: 版本 1.6.0,已挂载');
  ok(lite.buttons === 15, 'lite: 工具栏 15 钮(' + lite.buttons + ')');

  ok(pageErrors.length === 0, '全程零 pageerror(' + pageErrors.slice(0, 3).join(' | ') + ')');
} catch (e) {
  fail++;
  console.error('  EXCEPTION ' + (e && e.stack || e));
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}
console.log('BROWSER PASS ' + pass + ' / FAIL ' + fail + '  (chrome: ' + chrome + ')');
process.exit(fail ? 1 : 0);
