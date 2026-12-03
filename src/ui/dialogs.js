/**
 * 对话框全家桶:链接/图片(上传+在线+远程)/视频/音频/附件/iframe/锚点/
 * 查找替换/模板/帮助/预览/源码/表格属性/单元格属性/背景/Word图转存/代码语言。
 */
import { h, dialog, toast, field, textField, selectEl, copyText } from './dom.js';
import { NodeSelection } from '@tiptap/pm/state';
import { uploadFile, listAttachments, catchImages } from '../upload.js';
import { CODE_LANGS, TEMPLATES, SPECIAL_CHARS, COLORS } from '../config.js';
import { ICONS } from './icons.js';
import { mergeCellStyle, cellBackgroundAt } from './table-ops.js';
import { normalizeHref, safeSrcUrl } from './url.js';

const D = {}; /* 注册表:name → (inst) => open */

export { normalizeHref, safeSrcUrl };

/* 文件选择器:选完或取消后立即移除隐藏 input。
   - click() 必须在移除之前:旧「视频」对话框先 remove 再 click,Safari/iOS 上对已脱离文档的 input 不弹选择框
   - 取消选择不会触发 change:窗口重新获得焦点时收尾(其余对话框此前把隐藏 input 永久留在编辑器里) */
function pickFile(inst, attrs, onChange) {
  const input = h('input', Object.assign({ type: 'file', style: { display: 'none' } }, attrs || {}));
  inst.wrapper.appendChild(input);
  let done = false;
  const finish = async (files) => {
    if (done) return;
    done = true;
    input.remove();
    try { await onChange(files); } catch (e) { toast(e && e.message ? e.message : '操作失败', 'error'); }
  };
  input.addEventListener('change', () => finish([...(input.files || [])]));
  const onFocus = () => setTimeout(() => {
    if (!done) { done = true; input.remove(); }
    window.removeEventListener('focus', onFocus);
  }, 600);
  window.addEventListener('focus', onFocus);
  input.click();
  return input;
}

/* 粘贴到输入框的统一复制回执 */
export { copyText };

/* ---------- 链接 ---------- */
D.link = (inst) => {
  const ed = inst.editor;
  const existing = ed.getAttributes('link');
  const sel = ed.state.selection;
  const selectedText = sel.empty ? '' : ed.state.doc.textBetween(sel.from, sel.to, '\n');
  const hrefIn = textField('https://', existing.href || '');
  const textIn = textField('链接文字(留空使用选中文本)', selectedText);
  const targetSel = selectEl([{ value: '', label: '当前窗口' }, { value: '_blank', label: '新窗口' }], existing.target || '_blank');
  dialog({
    title: existing.href ? '编辑链接' : '插入链接', width: '420px', body: h('div', null,
      field('地址', hrefIn), field('文字', textIn), field('打开方式', targetSel)),
    onOk(api) {
      const r = normalizeHref(hrefIn.value);
      if (r.error) { toast(r.error, 'error'); return false; }
      const target = targetSel.value || null;
      const attrs = { href: r.href, target, rel: target ? 'noopener' : null };
      const text = textIn.value.trim();
      if (!sel.empty && (!text || text === selectedText)) {
        /* 选区原样加链接:保留选区内既有格式(旧实现重建文本节点会丢加粗/颜色等) */
        ed.chain().focus().extendMarkRange('link').setLink(attrs).run();
      } else {
        ed.chain().focus().extendMarkRange('link').insertContent({
          type: 'text', text: text || r.href, marks: [{ type: 'link', attrs }]
        }).run();
      }
      api.close();
      return false;
    }
  });
};

/* ---------- 图片(上传/在线/远程 三页签) ---------- */
D.insertimage = (inst, arg) => openImageDialog(inst, arg && typeof arg === 'object' ? arg : undefined);
D.simpleupload = (inst) => {
  pickFile(inst, { accept: 'image/*' }, async (files) => {
    const f = files[0];
    if (!f) return;
    toast('上传中…');
    const r = await uploadFile(f, { filetype: 1, module: inst.options.module }, inst);
    inst.editor.chain().focus().setImage({ src: r.url, title: r.title || '' }).run();
    toast('图片已上传', 'success');
  });
};

function openImageDialog(inst, opts) {
  /* pick 模式(2026-11-25):画板要往图上放一张图——选完把地址交给 opts.onPick(src),不往正文里插图。
     编辑模式(2026-11-23):选中图片后双击/上下文条进入,原位更新属性而非新插一张 */
  const pick = opts && typeof opts.onPick === 'function' ? opts.onPick : null;
  const sel = inst.editor.state.selection;
  const editing = opts && opts.edit && sel instanceof NodeSelection && sel.node.type.name === 'image' ? sel.node : null;
  const urlIn = textField('/uploads/… 或 https://…', editing ? editing.attrs.src || '' : '');
  const altIn = textField('替代文本', editing ? (editing.attrs.alt || editing.attrs.title || '') : '');
  const wIn = textField('宽', editing && editing.attrs.width ? String(editing.attrs.width) : '', { type: 'number', min: 1 });
  const hIn = textField('高', editing && editing.attrs.height ? String(editing.attrs.height) : '', { type: 'number', min: 1 });
  let pickedUrl = null;
  const gallery = h('div', { class: 'lry-gallery' });
  const loadList = async () => {
    gallery.innerHTML = '<div class="lry-gallery-loading">加载中…</div>';
    try {
      const data = await listAttachments(1, 0, inst);
      gallery.innerHTML = '';
      if (!data.list.length) { gallery.innerHTML = '<div class="lry-gallery-empty">暂无已上传图片</div>'; return; }
      data.list.forEach((it) => {
        const cell = h('button', { type: 'button', class: 'lry-gallery-item', title: it.title || it.url, onclick: () => { pickedUrl = it.url; urlIn.value = it.url; [...gallery.children].forEach((c) => c.classList.remove('sel')); cell.classList.add('sel'); } },
          h('img', { src: it.url, loading: 'lazy', alt: '' }));
        gallery.appendChild(cell);
      });
    } catch (e) { gallery.innerHTML = ''; gallery.appendChild(h('div', { class: 'lry-gallery-empty' }, String(e && e.message ? e.message : '列表获取失败'))); }
  };

  const uploadBtn = h('button', { type: 'button', class: 'lry-btn lry-btn-primary', onclick: () => {
    pickFile(inst, { accept: 'image/*', multiple: true }, async (files) => {
      if (!files.length) return;
      uploadBtn.disabled = true; uploadBtn.textContent = '上传中…';
      try {
        const results = [];
        for (const f of files) results.push(await uploadFile(f, { filetype: 1, module: inst.options.module }, inst));
        if (results.length === 1) { urlIn.value = results[0].url; pickedUrl = results[0].url; }
        else if (pick) {
          results.forEach((r) => pick(r.url));
          dlgApi.close(); return;
        }
        else if (editing) {
          inst.editor.chain().updateAttributes('image', { src: results[0].url })
            .focus().insertContent(results.slice(1).map((r) => ({ type: 'image', attrs: { src: r.url } }))).run();
          toast(results.length + ' 张图片已应用', 'success');
          dlgApi.close(); return;
        }
        else {
          inst.editor.chain().focus().insertContent(results.map((r) => ({ type: 'image', attrs: { src: r.url } }))).run();
          toast(results.length + ' 张图片已插入', 'success');
          dlgApi.close(); return;
        }
        toast('上传成功', 'success');
        loadList();
      } catch (e) { toast(e.message, 'error'); }
      uploadBtn.disabled = false; uploadBtn.textContent = '本地上传';
    });
  } }, '本地上传');

  const tabs = [['在线管理', () => { pages.online.style.display = ''; pages.remote.style.display = 'none'; pages.up.style.display = 'none'; loadList(); }],
    ['本地上传', () => { pages.online.style.display = 'none'; pages.remote.style.display = 'none'; pages.up.style.display = ''; }],
    ['远程地址', () => { pages.online.style.display = 'none'; pages.remote.style.display = ''; pages.up.style.display = 'none'; }]];
  const tabBar = h('div', { class: 'lry-tabs' }, tabs.map(([t, fn], i) => h('button', { type: 'button', class: 'lry-tab' + (i === 0 ? ' lry-tab-active' : ''), onclick: (e) => { [...tabBar.children].forEach((c) => c.classList.remove('lry-tab-active')); e.currentTarget.classList.add('lry-tab-active'); fn(); } }, t)));
  const pages = {
    online: h('div', { class: 'lry-page' }, gallery),
    up: h('div', { class: 'lry-page', style: { display: 'none' } },
      h('div', { class: 'lry-upzone', onclick: () => uploadBtn.click() },
        h('div', { class: 'lry-upzone-icon', html: ICONS.upload }),
        h('div', null, '点击选择图片(可多选,支持拖入大文件自动分片)'))),
    remote: h('div', { class: 'lry-page', style: { display: 'none' } },
      field('图片地址', urlIn), field('替代文本', altIn),
      h('div', { class: 'lry-field-row' }, field('宽度(px)', wIn), field('高度(px)', hIn)),
      h('div', { class: 'lry-tip' }, '站内路径以 /uploads/ 开头;外链图片发布时可由服务端自动转存'))
  };
  /* 拖拽上传 */
  pages.up.addEventListener('dragover', (e) => { e.preventDefault(); pages.up.classList.add('drag'); });
  pages.up.addEventListener('dragleave', () => pages.up.classList.remove('drag'));
  pages.up.addEventListener('drop', async (e) => {
    e.preventDefault(); pages.up.classList.remove('drag');
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
    for (const f of files) {
      try {
        const r = await uploadFile(f, { filetype: 1, module: inst.options.module }, inst);
        if (pick) pick(r.url);
        else if (editing) inst.editor.chain().updateAttributes('image', { src: r.url }).run();
        else inst.editor.chain().focus().setImage({ src: r.url }).run();
      } catch (err) { toast(err.message, 'error'); }
    }
  });

  uploadBtn.style.display = 'none'; /* 触发器藏在拖拽区后,不独立展示 */
  const dlgApi = dialog({
    title: (opts && opts.title) || (editing ? '编辑图片' : '插入图片'), width: '560px',
    body: h('div', null, tabBar, pages.online, pages.up, pages.remote),
    onOk() {
      const raw = (urlIn.value || '').trim() || pickedUrl;
      if (!raw) { toast('请上传或填写图片地址', 'error'); return false; }
      const src = safeSrcUrl(raw);
      if (!src.href) { toast(src.error, 'error'); return false; }
      const attrs = {
        src: src.href, alt: altIn.value || null, title: altIn.value || null,
        width: wIn.value || null, height: hIn.value || null
      };
      if (pick) pick(attrs.src);
      else if (editing) inst.editor.chain().updateAttributes('image', attrs).run();
      else inst.editor.chain().focus().setImage(attrs).run();
      /* 点了「确定」对话框自动关闭(2026-11-25 修:此前不关,再点一次又插一张) */
    }
  });
  loadList();
}

/* ---------- 视频 / 音频 / 附件 / iframe / 锚点 ---------- */
D.insertvideo = (inst) => {
  const urlIn = textField('https://… .mp4(大文件自动分片上传)');
  const wIn = textField('宽', '640', { type: 'number' }); const hIn = textField('高', '360', { type: 'number' });
  const upBtn = h('button', { type: 'button', class: 'lry-btn', onclick: () => {
    upBtn.disabled = true; upBtn.textContent = '选择文件…';
    pickFile(inst, { accept: 'video/*' }, async (files) => {
      const f = files[0];
      if (f) {
        upBtn.textContent = '上传中(分片)…';
        try {
          const r = await uploadFile(f, { filetype: 2, module: inst.options.module, onProgress: (p) => { upBtn.textContent = '上传中 ' + p + '%'; } }, inst);
          urlIn.value = r.url; toast('视频已上传', 'success');
        } catch (e) { toast(e.message, 'error'); }
      }
      upBtn.disabled = false; upBtn.textContent = '上传视频文件';
    });
  } }, '上传视频文件');
  dialog({
    title: '插入视频', width: '440px',
    body: h('div', null, field('视频地址', urlIn), h('div', { style: { margin: '8px 0' } }, upBtn),
      h('div', { class: 'lry-field-row' }, field('宽度', wIn), field('高度', hIn))),
    onOk() {
      const r = safeSrcUrl(urlIn.value);
      if (!r.href) { toast(r.error || '请填写视频地址', 'error'); return false; }
      inst.editor.chain().focus().insertVideo({ src: r.href, width: wIn.value || null, height: hIn.value || null }).run();
    }
  });
};

D.insertaudio = (inst) => {
  const urlIn = textField('https://… .mp3');
  const upBtn = h('button', { type: 'button', class: 'lry-btn', onclick: () => {
    pickFile(inst, { accept: 'audio/*' }, async (files) => {
      const f = files[0];
      if (!f) return;
      const r = await uploadFile(f, { filetype: 2, module: inst.options.module }, inst);
      urlIn.value = r.url; toast('上传成功', 'success');
    });
  } }, '上传音频文件');
  dialog({ title: '插入音频', width: '440px', body: h('div', null, field('音频地址', urlIn), h('div', { style: { margin: '8px 0' } }, upBtn)),
    onOk() {
      const r = safeSrcUrl(urlIn.value);
      if (!r.href) { toast(r.error || '请填写音频地址', 'error'); return false; }
      inst.editor.chain().focus().insertAudio({ src: r.href }).run();
    } });
};

D.attachment = (inst) => {
  const urlIn = textField('https://… /uploads/…');
  const titleIn = textField('附件名称');
  const upBtn = h('button', { type: 'button', class: 'lry-btn', onclick: () => {
    pickFile(inst, {}, async (files) => {
      const f = files[0];
      if (!f) return;
      const r = await uploadFile(f, { filetype: 2, module: inst.options.module }, inst);
      urlIn.value = r.url; titleIn.value = r.title || f.name; toast('上传成功', 'success');
    });
  } }, '上传附件');
  dialog({ title: '插入附件', width: '440px', body: h('div', null, field('附件地址', urlIn), field('名称', titleIn), h('div', { style: { margin: '8px 0' } }, upBtn)),
    onOk() {
      const r = safeSrcUrl(urlIn.value);
      if (!r.href) { toast(r.error || '请填写附件地址', 'error'); return false; }
      inst.editor.chain().focus().insertAttachment({ href: r.href, title: titleIn.value.trim() || '附件' }).run();
    } });
};

D.insertframe = (inst) => {
  const urlIn = textField('https://…(仅允许可嵌入页面)');
  const wIn = textField('宽', '600', { type: 'number' }); const hIn = textField('高', '400', { type: 'number' });
  dialog({ title: '插入 iframe', width: '440px', body: h('div', null, field('页面地址', urlIn),
    h('div', { class: 'lry-field-row' }, field('宽度', wIn), field('高度', hIn)),
    h('div', { class: 'lry-tip' }, '前台仅管理员发布的内容允许 iframe 渲染')),
    onOk() {
      const r = safeSrcUrl(urlIn.value);
      if (!r.href || !/^https?:\/\//i.test(r.href)) { toast('请填写 http(s) 地址', 'error'); return false; }
      inst.editor.chain().focus().insertIframe({ src: r.href, width: wIn.value || 600, height: hIn.value || 400 }).run();
    } });
};

D.anchor = (inst) => {
  const nameIn = textField('锚点名称(英文数字)', '');
  dialog({ title: '插入锚点', width: '360px', body: field('名称', nameIn),
    onOk() {
      const n = nameIn.value.trim();
      if (!/^[a-zA-Z][\w-]*$/.test(n)) { toast('名称需以字母开头,仅含字母数字-_ ', 'error'); return false; }
      inst.editor.chain().focus().insertAnchor(n).run();
    } });
};

/* ---------- 查找替换:2026-11-23 起由编辑器内浮动条承担(ui/find-replace.js) ---------- */
D.searchreplace = (inst, mode) => (inst.findApi ? inst.findApi.open({ replace: mode === 'replace' }) : false);

/* ---------- 模板 ---------- */
D.template = (inst) => {
  const list = h('div', { class: 'lry-tpl-list' });
  let api = null;
  TEMPLATES.forEach((t) => {
    list.appendChild(h('button', { type: 'button', class: 'lry-tpl-item', onclick: () => {
      inst.editor.chain().focus().insertContent(t.html).run();
      toast('模板已插入', 'success');
      if (api) api.close();
    } }, h('div', { class: 'lry-tpl-title' }, t.title), h('div', { class: 'lry-tpl-preview', html: t.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 60) })));
  });
  api = dialog({ title: '插入模板', width: '420px', noFooter: true, body: list });
};

/* ---------- 帮助 ---------- */
D.help = () => {
  dialog({ title: '帮助', width: '540px', noFooter: true, body: h('div', { class: 'lry-help' , html:
    '<p><b>常用快捷键</b>:Ctrl+B 加粗 / Ctrl+I 斜体 / Ctrl+U 下划线 / Ctrl+K 链接 / Ctrl+Shift+H 高亮 / Ctrl+\\ 清除格式 / Ctrl+Alt+1~6 标题 / Ctrl+Alt+0 正文 / Ctrl+Alt+F 插入脚注 / Ctrl+F 查找 / Ctrl+H 替换 / Ctrl+Z 撤销 / Ctrl+Shift+Z 重做 / Ctrl+Shift+V 纯文本粘贴 / Ctrl+/ Markdown 分栏 / Ctrl+Shift+Enter 全屏 / Alt+↑↓ 上下移动当前块 / F8 专注模式 / F9 打字机居中 / Esc 关闭弹窗</p>' +
    '<p><b>丝滑输入与包裹</b>:选中文字后按 <code>`</code> 一键转行内代码,按 <code>(</code> <code>（</code> <code>[</code> <code>【</code> <code>"</code> <code>“</code> <code>「</code> <code>《</code> 自动成对包裹;行首输入 <code>/</code> 或全角 <code>／</code> 唤起插入面板(支持 ←/→/Tab 切分组、记录最近常用);划词气泡条支持直接转换块类型与唤起 AI</p>' +
    '<p><b>Markdown 与语雀块</b>:边写边转(# 标题、**加粗**、- 列表、&gt; / 》 引用、``` 代码、$公式$、==高亮==、[链接](地址)、![图](地址)、-&gt;/&lt;-/=&gt; 箭头、行首 <code>:::info</code> / <code>:::fold</code> / <code>:::tabs</code> + 空格);光标进高亮块或状态卡浮现专属切色条;支持 <code>:::fold</code> / <code>:::cols</code> / <code>:::tabs</code> 与 <code>[^1]</code> 脚注双向往返</p>' +
    '<p><b>自动排版</b>:支持删除空段、清首尾空格、并空行、中英文与数字自动加空格(盘古之白)、中文标点规范与图片一键居中(均一步撤销,跳过代码与链接)</p>' +
    '<p><b>表格</b>:点击「插入表格」用 10×10 网格直选行列;光标进表格浮现行/列操作条,拖动列边界调列宽(支持触屏);Tab 切换单元格</p>' +
    '<p><b>图片</b>:点击图片出现对齐/宽度/预览/说明操作条,拖右下角等比缩放(实时显示像素尺寸,支持触屏),双击进入编辑</p>' +
    '<p><b>代码块</b>:顶栏可搜索切换语言、填写可选文件名标题、切换自动换行与一键复制;编辑时实时语法高亮;Tab / Shift+Tab 缩进与反缩进;空行回车、Esc 或末行按 ↓ 跳出代码块</p>' +
    '<p><b>公式与画板</b>:行首「+」或输入 <code>/</code> 插入公式或流程图/思维导图/UML 类图;画板支持自由拖拽、自由元素与 PNG 导出</p>' +
    '<p><b>写作与历史</b>:状态栏「历史版本」自动保留最近 5 份本地快照,恢复前自动备份当前内容;大纲支持按标题折叠/跳转</p>' +
    '<p><b>大文件</b>:视频等超过 5MB 自动走分片上传,支持断点重试;拖入文件即可上传插入</p>' }) });
};

/* ---------- 预览 / 打印 ---------- */
D.preview = (inst) => {
  const html = inst.getContent();
  const frame = h('iframe', { class: 'lry-preview-frame', style: { width: '100%', height: '60vh', border: '0' } });
  const api = dialog({ title: '预览', width: '760px', noFooter: true, body: frame });
  frame.addEventListener('load', () => {
    frame.contentDocument.body.innerHTML = html;
    /* 懒加载前台渲染器(存在则用) */
    if (window.LryContentRender) window.LryContentRender.render(frame.contentDocument.body);
  });
  frame.srcdoc = '<!doctype html><meta charset="utf-8"><body></body>';
  /* 打印 */
  const printBtn = h('button', { type: 'button', class: 'lry-btn', style: { position: 'absolute', right: '44px', top: '10px' }, onclick: () => {
    frame.contentWindow.focus(); frame.contentWindow.print();
  } }, '打印');
  api.el.querySelector('.lry-dialog-title').after(printBtn);
};
D.print = (inst) => D.preview(inst);

/* ---------- 源码 ---------- */
D.source = (inst) => {
  const ta = h('textarea', { class: 'lry-input lry-source-ta', rows: 14, spellcheck: 'false' });
  ta.value = inst.getContent();
  dialog({ title: 'HTML 源码', width: '720px',
    body: h('div', null, ta, h('div', { class: 'lry-tip' }, '直接编辑 HTML 源码;不确定标签会被过滤')),
    onOk() { inst.setContent(ta.value); toast('源码已应用', 'success'); } });
};

/* ---------- 表格属性 / 单元格属性 ---------- */
D.edittable = (inst) => {
  const ed = inst.editor;
  /* 找表格 */
  let table = null;
  const $from = ed.state.selection.$from;
  for (let d = $from.depth; d > 0 && !table; d--) {
    if ($from.node(d).type.name === 'table') table = $from.node(d);
  }
  if (!table) {
    ed.state.doc.nodesBetween(ed.state.selection.from, ed.state.selection.to, (n) => { if (n.type.name === 'table') table = n; });
  }
  if (!table) { toast('请先将光标置于表格内', 'error'); return; }
  const wIn = textField('如 100% 或 600', table.attrs.width || '');
  const borderIn = textField('边框粗细 0/1', table.attrs.border === null ? '1' : String(table.attrs.border));
  const csIn = textField('间距', table.attrs.cellspacing === null ? '0' : String(table.attrs.cellspacing));
  const cpIn = textField('内边距', table.attrs.cellpadding === null ? '2' : String(table.attrs.cellpadding));
  dialog({ title: '表格属性', width: '420px',
    body: h('div', null, field('宽度', wIn), field('边框', borderIn),
      h('div', { class: 'lry-field-row' }, field('单元格间距', csIn), field('单元格边距', cpIn))),
    onOk() {
      ed.chain().focus().updateAttributes('table', {
        width: wIn.value || null, border: borderIn.value || null,
        cellspacing: csIn.value || null, cellpadding: cpIn.value || null
      }).run();
    } });
};
D.edittd = (inst) => {
  const ed = inst.editor;
  let cell = null, cellPos = -1;
  ed.state.doc.nodesBetween(ed.state.selection.from, ed.state.selection.to, (n, pos) => {
    if (n.type.name === 'tableCell' || n.type.name === 'tableHeader') cell = n, cellPos = pos;
  });
  if (!cell) { toast('请先将光标置于单元格内', 'error'); return; }
  const wIn = textField('如 120 或 30%', cell.attrs.width || '');
  /* 背景色读写 style(服务端白名单内);存量 bgcolor 属性仅作初值兜底 */
  const bgIn = textField('#ffffff', cellBackgroundAt(ed.state) || '');
  dialog({ title: '单元格属性', width: '360px', body: h('div', null, field('宽度', wIn), field('背景色', bgIn),
    h('div', { class: 'lry-tip' }, '背景色支持 #1a66d6 / rgb(...) / 颜色名')),
    onOk() {
      const bg = bgIn.value.trim();
      if (bg && !/^(#[0-9a-f]{3,8}|(?:rgba?|hsla?)\([^)]*\)|[a-z]{3,24})$/i.test(bg)) { toast('背景色格式有误', 'error'); return false; }
      const width = wIn.value.trim();
      if (width && !/^(?:\d{1,4}(?:\.\d+)?|\d{1,3}(?:\.\d+)?%)$/.test(width)) { toast('宽度请填数字或百分比', 'error'); return false; }
      const style = mergeCellStyle(cell.attrs, { 'background-color': bg || null });
      ed.chain().command(({ tr }) => {
        const node = tr.doc.nodeAt(cellPos);
        if (!node) return false;
        tr.setNodeMarkup(cellPos, undefined, { ...node.attrs, width: width || null, style });
        return true;
      }).run();
    } });
};

/* ---------- 背景(视觉预览;与旧实现一致不入库) ---------- */
D.background = (inst) => {
  const colorIn = textField('#f7f8fa');
  const colors = h('div', { class: 'lry-color-grid' },
    COLORS.slice(0, 12).map((c) => h('button', { type: 'button', class: 'lry-color-cell', style: { background: c }, onclick: () => { colorIn.value = c; } })));
  dialog({ title: '编辑区背景(预览用,不随内容保存)', width: '340px',
    body: h('div', null, field('颜色', colorIn), colors),
    onOk() {
      inst.wrapper.querySelector('.lry-editor-content').style.background = colorIn.value || '';
    } });
};

/* ---------- Word 图转存(扫描 data:/远程图 → 上传替换) ---------- */
D.wordimage = async (inst) => {
  const ed = inst.editor;
  const imgs = [];
  ed.state.doc.descendants((node) => {
    if (node.type.name === 'image' && node.attrs.src) {
      if (node.attrs.src.startsWith('data:')) imgs.push(node);
    }
  });
  /* 远程外链图批量转存走服务端 catch */
  const remotes = [];
  ed.state.doc.descendants((node) => {
    if (node.type.name === 'image' && /^https?:\/\//.test(node.attrs.src || '') && !node.attrs.src.includes(window.location.host)) remotes.push(node.attrs.src);
  });
  if (!imgs.length && !remotes.length) { toast('未发现待转存图片', 'error'); return; }
  toast('开始转存…');
  /* 上传/抓取均为异步:期间文档可能已变,收集结果后按 src 重新定位、
     用最新状态开一个事务一次写回(旧实现复用 await 之前创建的 tr,坐标会漂移) */
  const done = new Map(); /* 旧 src → 新 url */
  for (const node of imgs) {
    try {
      const blob = await (await fetch(node.attrs.src)).blob();
      const f = new File([blob], 'word-' + Date.now() + '.png', { type: blob.type || 'image/png' });
      const r = await uploadFile(f, { filetype: 1, module: inst.options.module }, inst);
      done.set(node.attrs.src, r.url);
    } catch (e) { console.warn('[lry-editor] wordimage data 转存失败', e); }
  }
  if (remotes.length) {
    try {
      const res = await catchImages(remotes, inst);
      (res.list || []).forEach((it) => { if (it.state === 'SUCCESS' && it.url) done.set(it.source, it.url); });
    } catch (e) { toast('远程图转存失败:' + e.message, 'error'); }
  }
  if (done.size) {
    ed.chain().command(({ tr }) => {
      let touched = false;
      tr.doc.descendants((n, p) => {
        const url = n.type.name === 'image' && done.get(n.attrs.src);
        if (url) { tr.setNodeMarkup(p, undefined, { ...n.attrs, src: url }); touched = true; }
      });
      return touched;
    }).run();
  }
  toast('转存完成 ' + done.size + ' 张', 'success');
};

/* ---------- 特殊字符(popover 形态由 toolbar 触发;此处提供对话框版) ---------- */
D.spechars = (inst) => {
  const grid = h('div', { class: 'lry-spechars' });
  SPECIAL_CHARS.forEach((group) => {
    [...group].forEach((ch) => {
      grid.appendChild(h('button', { type: 'button', class: 'lry-spechar', onclick: () => {
        inst.editor.chain().focus().insertContent(ch).run();
      } }, ch));
    });
  });
  dialog({ title: '特殊字符', width: '420px', noFooter: true, body: grid });
};

/* ---------- 代码语言(下拉而非对话框,toolbar 调用) ---------- */
D.insertcode = (inst, langId) => inst.editor.chain().focus().setCodeBlockLang(langId).run();

export const DIALOGS = D;
export { openImageDialog };
