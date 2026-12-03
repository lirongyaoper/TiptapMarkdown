/**
 * 工具栏:90 按钮全量注册(对齐旧 UEditor 默认工具栏),含下拉组。
 * toolbarConfig 为 [['cmd'|'cmd:arg'|'|', …]] 二维数组(多行)。
 */
import { h, popover, closePopover, toast, hasOpenDialog, hasOpenPopover } from './dom.js';
import { CellSelection, TableMap, mergeCells, splitCell } from '@tiptap/pm/tables';
import { Selection } from '@tiptap/pm/state';
import { ICONS } from './icons.js';
import { FONTS, FONT_SIZES, LINE_HEIGHTS, LETTER_SPACINGS, ROW_SPACINGS, CODE_LANGS } from '../config.js';
import { DIALOGS } from './dialogs.js';
import { openColorPanel } from './color.js';
import { openEmojiPicker } from './emoji.js';
import { openFormulaDialog } from './formula.js';
import { openScrawlDialog } from './scrawl.js';
import { typesetDoc, TYPESET_DEFAULTS } from './autotypeset.js';
import { openExportMenu } from './exporters.js';
import { openTableGrid } from './table-grid.js';
import { openWritingMenu } from './writing-mode.js';

/* ---------- 命令实现 ---------- */
function indentBlock(ed, dir) {
  const { state } = ed;
  const { from, to } = state.selection;
  /* 列表内:升降级列表项(taskItem 用对类型,错类型静默失败) */
  let itemTypeName = null;
  state.doc.nodesBetween(from, to, (n) => {
    if (n.type.name === 'taskItem') itemTypeName = 'taskItem';
    else if (n.type.name === 'listItem' && itemTypeName !== 'taskItem') itemTypeName = 'listItem';
  });
  if (itemTypeName) return dir > 0 ? ed.chain().focus().sinkListItem(itemTypeName).run() : ed.chain().focus().liftListItem(itemTypeName).run();
  /* 段落:margin-left 步进 2em */
  const tr = state.tr;
  state.doc.nodesBetween(from, to, (n, pos) => {
    if (n.type.name === 'paragraph') {
      const cur = parseFloat(n.attrs.indentLeft) || 0;
      const next = Math.max(0, Math.min(10, cur + dir * 2));
      tr.setNodeMarkup(pos, null, { ...n.attrs, indentLeft: next ? next + 'em' : null });
    }
  });
  if (tr.docChanged) ed.view.dispatch(tr);
  return tr.docChanged;
}

function transformCase(ed, upper) {
  const { state } = ed;
  const { from, to } = state.selection;
  if (from === to) { toast('请先选中要转换的文本', 'error'); return; }
  const text = state.doc.textBetween(from, to);
  const converted = upper ? text.toUpperCase() : text.toLowerCase();
  ed.chain().insertContentAt({ from, to }, converted).run();
}

function setImageAlign(inst, mode) {
  const ed = inst.editor;
  const { state } = ed;
  let done = false;
  const tr = state.tr;
  state.doc.nodesBetween(state.selection.from, state.selection.to, (n, pos) => {
    if (n.type.name === 'image') {
      tr.setNodeMarkup(pos, null, {
        ...n.attrs,
        float: mode === 'left' || mode === 'right' ? mode : null,
        center: mode === 'center'
      });
      done = true;
    }
  });
  if (!done) { toast('请先选中图片', 'error'); return; }
  ed.view.dispatch(tr);
}

/* 表格:向右/向下合并(按 TableMap 找相邻格构造 CellSelection 后 mergeCells) */
export function mergeDirection(ed, dir) {
  const { state } = ed;
  const $from = state.selection.$from;
  let cellDepth = -1, cellNode = null;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (n.type.spec.tableRole === 'cell' || n.type.spec.tableRole === 'header_cell') { cellDepth = d; cellNode = n; break; }
  }
  if (!cellNode) { toast('请先将光标置于表格内', 'error'); return false; }
  let tableDepth = -1;
  for (let d = cellDepth - 1; d > 0; d--) {
    if ($from.node(d).type.spec.tableRole === 'table') { tableDepth = d; break; }
  }
  if (tableDepth < 0) return false;
  const table = $from.node(tableDepth);
  const tableStart = $from.start(tableDepth);
  const cellStart = $from.before(cellDepth);
  const map = TableMap.get(table);
  const rect = map.findCell(cellStart - tableStart);
  if (dir === 'right') {
    if (rect.right >= map.width) { toast('已是最右单元格', 'error'); return false; }
    const targetOff = map.map[rect.top * map.width + rect.right];
    const targetPos = tableStart + targetOff;
    ed.view.dispatch(state.tr.setSelection(CellSelection.create(state.doc, cellStart, targetPos)));
    return ed.chain().mergeCells().run();
  }
  if (rect.bottom >= map.height) { toast('已是最后一行', 'error'); return false; }
  const targetOff = map.map[rect.bottom * map.width + rect.left];
  const targetPos = tableStart + targetOff;
  ed.view.dispatch(state.tr.setSelection(CellSelection.create(state.doc, cellStart, targetPos)));
  return ed.chain().mergeCells().run();
}

/* 按方向拆分单元格:
   - rows:只沿行拆(保留原 colspan,变成 rowspan 行宽为 colspan 的单元格)
   - cols:只沿列拆(保留原 rowspan,变成 colspan 列高为 rowspan 的单元格) */
export function splitCellByDir(ed, axis) {
  const { state } = ed;
  const $from = state.selection.$from;
  let cellDepth = -1, cellNode = null;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (n.type.spec.tableRole === 'cell' || n.type.spec.tableRole === 'header_cell') { cellDepth = d; cellNode = n; break; }
  }
  if (!cellNode) { toast('请先将光标置于表格内', 'error'); return false; }
  const rs = cellNode.attrs.rowspan || 1;
  const cs = cellNode.attrs.colspan || 1;
  if (axis === 'rows' && rs <= 1) { toast('该单元格未跨行,无法拆分成行', 'error'); return false; }
  if (axis === 'cols' && cs <= 1) { toast('该单元格未跨列,无法拆分成列', 'error'); return false; }
  let tableDepth = -1;
  for (let d = cellDepth - 1; d > 0; d--) {
    if ($from.node(d).type.spec.tableRole === 'table') { tableDepth = d; break; }
  }
  if (tableDepth < 0) return false;
  const tableStart = $from.start(tableDepth);
  const mapBefore = TableMap.get($from.node(tableDepth));
  const rect = mapBefore.findCell($from.before(cellDepth) - tableStart);
  /* 整个拆分只派发一个事务 → 一次点击 = 一步撤销。
     做法:各命令先在一份"草稿状态"上干跑(派发只落到草稿上,不碰编辑器),收集它们产生的步骤,
     最后把全部步骤按序放进同一个 tr 一次派发。(此前拆分后逐行 dispatch + mergeCells,真浏览器里
     要按两次 Ctrl+Z 才回到拆分前;2026-12-02 实测。也曾试过整条命令链共用 tr,但 splitCell 之后
     mergeCells 拿不到中间状态,作罢) */
  let scratch = state;
  const collected = [];
  const dry = (tr) => { scratch = scratch.apply(tr); collected.push(tr); };
  splitCell(scratch, dry);
  const remerge = axis === 'rows' ? cs > 1 : rs > 1; /* 另一维原本为 1 时 splitCell 已直接得到目标形状 */
  if (remerge) {
    const lines = axis === 'rows'
      ? Array.from({ length: rect.bottom - rect.top }, (_, k) => rect.top + k)
      : Array.from({ length: rect.right - rect.left }, (_, k) => rect.left + k);
    lines.forEach((line) => {
      /* 每合并一行 / 列表格结构就变一次,映射表按草稿状态的重取 */
      const tbl = scratch.doc.nodeAt(tableStart - 1);
      if (!tbl) return;
      const m = TableMap.get(tbl);
      const a = axis === 'rows' ? tableStart + m.map[line * m.width + rect.left] : tableStart + m.map[rect.top * m.width + line];
      const b = axis === 'rows' ? tableStart + m.map[line * m.width + rect.right - 1] : tableStart + m.map[(rect.bottom - 1) * m.width + line];
      if (a === b) return;
      dry(scratch.tr.setSelection(CellSelection.create(scratch.doc, a, b)));
      mergeCells(scratch, dry);
    });
  }
  if (!collected.length) return false;
  const tr = state.tr;
  collected.forEach((t) => t.steps.forEach((step) => tr.step(step)));
  /* 最终选区要落到真正的 tr.doc 上:草稿状态的选区对象绑定的是草稿文档,不能直接塞进来 */
  tr.setSelection(Selection.fromJSON(tr.doc, scratch.selection.toJSON()));
  ed.view.dispatch(tr.scrollIntoView());
  return true;
}

function insertParagraphBeforeTable(ed) {
  const { state } = ed;
  let tablePos = null;
  state.doc.nodesBetween(state.selection.from, state.selection.to, (n, pos) => {
    if (n.type.name === 'table' && tablePos === null) tablePos = pos;
  });
  if (tablePos === null) {
    /* 光标在表首 cell 时:$from 向上找 */
    const $from = state.selection.$from;
    for (let d = $from.depth; d > 0; d--) {
      if ($from.node(d).type.name === 'table') { tablePos = $from.before(d); break; }
    }
  }
  if (tablePos === null) { toast('未找到表格', 'error'); return; }
  ed.chain().insertContentAt(tablePos, { type: 'paragraph' }).setTextSelection(tablePos).run();
}

/* 格式刷状态机 */
function formatPainter(inst, btn) {
  if (inst._painter) { inst._painter = null; btn.classList.remove('lry-btn-tool-active'); return; }
  const ed = inst.editor;
  const { from, to, $from } = ed.state.selection;
  if (from === to) { toast('格式刷:请先选中带格式的文本', 'error'); return; }
  inst._painter = {
    marks: $from.marks(),
    block: $from.parent.type.name,
    blockAttrs: { ...$from.parent.attrs }
  };
  btn.classList.add('lry-btn-tool-active');
  toast('已拾取格式,选中目标文本后自动应用');
}
function engagePainter(inst) {
  if (!inst._painter || inst._painterDragging || inst.editor.state.selection.empty) return;
  const ed = inst.editor;
  const p = inst._painter;
  const chain = ed.chain().focus();
  ['bold', 'italic', 'underline', 'strike', 'code', 'superscript', 'subscript', 'fontBorder', 'lryMark', 'kbd', 'link'].forEach((mn) => {
    const picked = p.marks.find((m) => m.type.name === mn);
    if (picked) chain.setMark(mn, picked.attrs);
    else chain.unsetMark(mn);
  });
  /* textStyle 家族(color/字号/字体/背景)整组重放;未拾取时显式清除目标既有样式 */
  const ts = p.marks.find((m) => m.type.name === 'textStyle');
  if (ts) chain.setMark('textStyle', ts.attrs);
  else chain.unsetMark('textStyle');
  chain.run();
  if (p.block === 'heading') {
    ed.chain().focus().setHeading({ level: p.blockAttrs.level || 2 }).updateAttributes('heading', p.blockAttrs).run();
  } else if (p.block === 'paragraph') {
    ed.chain().focus().setParagraph().updateAttributes('paragraph', p.blockAttrs).run();
  }
  inst._painter = null;
  const btn = inst.wrapper.querySelector('[data-cmd=formatmatch]');
  if (btn) {
    btn.classList.remove('lry-btn-tool-active');
    btn.setAttribute('aria-pressed', 'false');
  }
}

/* ---------- 按钮注册表 ---------- */
const ED = (inst) => inst.editor;

const REG = {
  undo: { icon: 'undo', title: '撤销', cmd: 'undo' },
  redo: { icon: 'redo', title: '重做', cmd: 'redo' },
  bold: { icon: 'bold', title: '加粗', cmd: 'toggleBold' },
  italic: { icon: 'italic', title: '斜体', cmd: 'toggleItalic' },
  underline: { icon: 'underline', title: '下划线', cmd: 'toggleUnderline' },
  strikethrough: { icon: 'strikethrough', title: '删除线', cmd: 'toggleStrike' },
  fontborder: { icon: 'fontborder', title: '文字边框', cmd: 'toggleFontBorder' },
  superscript: { icon: 'superscript', title: '上标', cmd: 'toggleSuperscript' },
  subscript: { icon: 'subscript', title: '下标', cmd: 'toggleSubscript' },
  removeformat: { icon: 'removeformat', title: '清除格式', cmd: 'unsetAllMarks' },
  blockquote: { icon: 'blockquote', title: '引用', cmd: 'toggleBlockquote' },
  insertorderedlist: { icon: 'orderedlist', title: '有序列表', cmd: 'toggleOrderedList' },
  insertunorderedlist: { icon: 'unorderedlist', title: '无序列表', cmd: 'toggleBulletList' },
  selectall: { icon: 'selectall', title: '全选', fn: (i) => ED(i).chain().focus().selectAll().run() },
  cleardoc: { icon: 'cleardoc', title: '清空文档', fn: (i) => { if (window.confirm('确定清空全部内容?')) ED(i).chain().clearContent(true).run(); } },
  unlink: { icon: 'unlink', title: '取消链接', cmd: 'unsetLink' },
  horizontal: { icon: 'horizontal', title: '分隔线', cmd: 'setHorizontalRule' },
  pagebreak: { icon: 'pagebreak', title: '分页符', cmd: 'insertPageBreak' },
  fullscreen: { icon: 'fullscreen', title: '全屏 (Ctrl+Shift+Enter)', toggle: 'fullscreen' },
  focusmode: { icon: 'focus', title: '专注 / 打字机模式 (F8/F9)', custom: (i, b) => openWritingMenu(b, i) },
  source: { icon: 'source', title: '源码', dlg: 'source' },
  preview: { icon: 'preview', title: '预览', dlg: 'preview' },
  print: { icon: 'print', title: '打印', dlg: 'print' },
  help: { icon: 'help', title: '帮助', dlg: 'help' },
  template: { icon: 'template', title: '模板', dlg: 'template' },
  insertframe: { icon: 'iframe', title: '插入 iframe', dlg: 'insertframe' },
  anchor: { icon: 'anchor', title: '锚点', dlg: 'anchor' },
  link: { icon: 'link', title: '链接', dlg: 'link' },
  insertimage: { icon: 'image', title: '插入图片', dlg: 'insertimage' },
  simpleupload: { icon: 'upload', title: '单图上传', dlg: 'simpleupload' },
  emotion: { icon: 'emotion', title: '表情', custom: (inst, btn) => openEmojiPicker(btn, inst) },
  scrawl: { icon: 'scrawl', title: '涂鸦', custom: (inst) => openScrawlDialog(inst) },
  formula: { icon: 'formula', title: '公式', custom: (inst) => openFormulaDialog(inst) },
  insertvideo: { icon: 'video', title: '视频', dlg: 'insertvideo' },
  insertaudio: { icon: 'audio', title: '音频', dlg: 'insertaudio' },
  attachment: { icon: 'attachment', title: '附件', dlg: 'attachment' },
  wordimage: { icon: 'wordimage', title: '图转存', dlg: 'wordimage' },
  spechars: { icon: 'spechars', title: '特殊字符', dlg: 'spechars' },
  date: { icon: 'date', title: '日期', fn: (i) => ED(i).chain().focus().insertContent(new Date().toLocaleDateString('zh-CN')).run() },
  time: { icon: 'time', title: '时间', fn: (i) => ED(i).chain().focus().insertContent(new Date().toLocaleTimeString('zh-CN', { hour12: false })).run() },
  searchreplace: { icon: 'searchreplace', title: '查找替换', dlg: 'searchreplace' },
  background: { icon: 'background', title: '背景', dlg: 'background' },
  edittable: { icon: 'table', title: '表格属性', dlg: 'edittable' },
  edittd: { icon: 'table', title: '单元格属性', dlg: 'edittd' },
  deletetable: { icon: 'table', title: '删除表格', cmd: 'deleteTable' },
  insertrow: { icon: 'insertrow', title: '插入行(下方)', cmd: 'addRowAfter' },
  insertcol: { icon: 'insertcol', title: '插入列(右侧)', cmd: 'addColumnAfter' },
  deleterow: { icon: 'deleterow', title: '删除行', cmd: 'deleteRow' },
  deletecol: { icon: 'deletecol', title: '删除列', cmd: 'deleteColumn' },
  mergecells: { icon: 'mergecells', title: '合并单元格', cmd: 'mergeCells' },
  splittocells: { icon: 'splitcells', title: '拆分单元格', cmd: 'splitCell' },
  splittorows: { icon: 'splitcells', title: '拆分成行', fn: (i) => splitCellByDir(ED(i), 'rows') },
  splittocols: { icon: 'splitcells', title: '拆分成列', fn: (i) => splitCellByDir(ED(i), 'cols') },
  insertparagraphbeforetable: { icon: 'paragraph', title: '表格前插段', fn: (i) => insertParagraphBeforeTable(ED(i)) },
  mergeright: { icon: 'mergeright', title: '向右合并', fn: (i) => mergeDirection(ED(i), 'right') },
  mergedown: { icon: 'mergedown', title: '向下合并', fn: (i) => mergeDirection(ED(i), 'down') },
  inserttable: { icon: 'table', title: '插入表格', custom: (i, b) => openTableGrid(b, i) },
  indent: { icon: 'indent', title: '增加缩进', fn: (i) => indentBlock(ED(i), 1) },
  outdent: { icon: 'outdent', title: '减少缩进', fn: (i) => indentBlock(ED(i), -1) },
  /* 首行自动缩进:全文模式开关(开启后新段落自动续用,详见 extensions/blocks.js FirstLineIndent) */
  firstlineindent: { icon: 'firstlineindent', title: '首行缩进(全文)', cmd: 'toggleFirstLineIndent' },
  justifyleft: { icon: 'alignleft', title: '居左', blockStyle: ['align', 'left'] },
  justifycenter: { icon: 'aligncenter', title: '居中', blockStyle: ['align', 'center'] },
  justifyright: { icon: 'alignright', title: '居右', blockStyle: ['align', 'right'] },
  justifyjustify: { icon: 'alignjustify', title: '两端对齐', blockStyle: ['align', 'justify'] },
  directionalityltr: { icon: 'direction', title: '从左到右', blockStyle: ['dir', 'ltr'] },
  directionalityrtl: { icon: 'direction', title: '从右到左', blockStyle: ['dir', 'rtl'] },
  touppercase: { icon: 'caseupper', title: '转大写', fn: (i) => transformCase(ED(i), true) },
  tolowercase: { icon: 'caselower', title: '转小写', fn: (i) => transformCase(ED(i), false) },
  imagenone: { icon: 'imagenone', title: '图片:取消浮动', fn: (i) => setImageAlign(i, 'none') },
  imageleft: { icon: 'imageleft', title: '图片:左浮动', fn: (i) => setImageAlign(i, 'left') },
  imagecenter: { icon: 'imagecenter', title: '图片:居中', fn: (i) => setImageAlign(i, 'center') },
  imageright: { icon: 'imageright', title: '图片:右浮动', fn: (i) => setImageAlign(i, 'right') },
  formatmatch: { icon: 'formatmatch', title: '格式刷', custom: formatPainter },
  pasteplain: { icon: 'pasteplain', title: '纯文本粘贴', toggle: 'pastePlain' },
  autotypeset: { icon: 'autotypeset', title: '自动排版', custom: autoTypesetPopover },
  forecolor: { icon: 'forecolor', title: '文字颜色', custom: (i, b) => openColorPanel(b, 'fore', i) },
  backcolor: { icon: 'backcolor', title: '背景色', custom: (i, b) => openColorPanel(b, 'back', i) },
  lrymark: { icon: 'marker', title: '高亮', custom: (i, b) => openColorPanel(b, 'mark', i) },
  /* 下拉组 */
  fontfamily: { dropdown: 'fontfamily', label: '字体' },
  fontsize: { dropdown: 'fontsize', label: '字号' },
  paragraph: { dropdown: 'paragraph', label: '段落' },
  customstyle: { dropdown: 'customstyle', label: '样式' },
  lineheight: { dropdown: 'lineheight', label: '行距', icon: 'lineheight' },
  letterspacing: { dropdown: 'letterspacing', label: '字距', icon: 'letterspacing' },
  rowspacingtop: { dropdown: 'rowspacingtop', label: '段前', icon: 'lineheight' },
  rowspacingbottom: { dropdown: 'rowspacingbottom', label: '段后', icon: 'lineheight' },
  insertcode: { dropdown: 'codelang', label: '代码', icon: 'code' },
  /* phase5 钩子(md/ai 由 md-core 就绪后接管) */
  markdown: { icon: 'markdown', title: 'Markdown 分栏', custom: (i) => (i.mdApi && i.mdApi.toggle) ? i.mdApi.toggle() : toast('Markdown 模块加载中') },
  ai: { icon: 'ai', title: 'AI 助手', custom: (i) => (i.aiApi && i.aiApi.open) ? i.aiApi.open() : toast('AI 面板加载中') },
  contentimport: { icon: 'import', title: '导入 Markdown 文件', custom: (i) => (i.mdApi && i.mdApi.importDialog) ? i.mdApi.importDialog() : toast('Markdown 模块加载中') },
  /* 导出(2026-11-23):Markdown/网页/Word/纯文本;exportmd 保留给自定义工具栏配置 */
  export: { icon: 'exportmd', title: '导出', custom: (i, b) => openExportMenu(b, i) },
  exportmd: { icon: 'exportmd', title: '导出 Markdown', custom: (i) => (i.mdApi && i.mdApi.exportDialog) ? i.mdApi.exportDialog() : toast('导出模块加载中') }
};

/** 实例的自动排版选项(面板与"粘贴时自动应用"共用) */
export function typesetOptions(inst) {
  if (!inst._autotypeset) inst._autotypeset = { ...TYPESET_DEFAULTS, ...(inst.options.autoTypeset || {}) };
  return inst._autotypeset;
}

/**
 * 执行自动排版。range 给定时只排该区间内的段落(粘贴场景)。
 * @returns {{removed:number,merged:number,trimmed:number}|null} 无改动返回 null
 */
export function applyAutoTypeset(inst, range) {
  const ed = inst.editor;
  const tr = ed.state.tr;
  const stats = typesetDoc(tr, typesetOptions(inst), range || null);
  if (stats) ed.view.dispatch(tr);
  return stats;
}

/* ---------- 下拉数据源 ---------- */
function dropdownItems(kind, inst) {
  const ed = inst.editor;
  switch (kind) {
    case 'fontfamily': return FONTS.map((f) => ({
      label: f.label, hint: '', value: f.value,
      html: '<span style="font-family:' + (f.value || 'inherit') + '">' + f.label + '</span>',
      pick: () => f.value ? ed.chain().focus().setFontFamily(f.value).run() : ed.chain().focus().unsetFontFamily().run()
    }));
    case 'fontsize': return FONT_SIZES.map((s) => ({
      label: s.label, value: s.value,
      pick: () => ed.chain().focus().setFontSize(s.value).run()
    }));
    case 'paragraph': return [
      { label: '正文', pick: () => ed.chain().focus().setParagraph().run() },
      { label: '标题1', html: '<span style="font-size:1.7em">标题1</span>', pick: () => ed.chain().focus().toggleHeading({ level: 1 }).run() },
      { label: '标题2', html: '<span style="font-size:1.45em">标题2</span>', pick: () => ed.chain().focus().toggleHeading({ level: 2 }).run() },
      { label: '标题3', html: '<span style="font-size:1.25em">标题3</span>', pick: () => ed.chain().focus().toggleHeading({ level: 3 }).run() },
      { label: '标题4', html: '<span style="font-size:1.1em">标题4</span>', pick: () => ed.chain().focus().toggleHeading({ level: 4 }).run() },
      { label: '标题5', pick: () => ed.chain().focus().toggleHeading({ level: 5 }).run() },
      { label: '标题6', pick: () => ed.chain().focus().toggleHeading({ level: 6 }).run() },
      { label: '代码块', pick: () => ed.chain().focus().setCodeBlockLang('plain').run() },
      { label: '引用段', pick: () => ed.chain().focus().toggleBlockquote().run() }
    ];
    case 'customstyle': return [
      { label: '标题一', html: '<b style="font-size:1.5em">标题一</b>', pick: () => ed.chain().focus().toggleHeading({ level: 2 }).run() },
      { label: '标题二', html: '<b style="font-size:1.3em">标题二</b>', pick: () => ed.chain().focus().toggleHeading({ level: 3 }).run() },
      { label: '标题三', html: '<b>标题三</b>', pick: () => ed.chain().focus().toggleHeading({ level: 4 }).run() },
      { label: '正文', pick: () => ed.chain().focus().setParagraph().run() }
    ];
    case 'lineheight': return LINE_HEIGHTS.map((v) => ({
      label: v, pick: () => ed.chain().focus().setBlockStyle('lineHeight', v === '1' ? null : v).run()
    }));
    case 'letterspacing': return LETTER_SPACINGS.map((v) => ({
      label: v, pick: () => ed.chain().focus().setBlockStyle('letterSpacing', v === '0' ? null : v).run()
    }));
    case 'rowspacingtop': return ROW_SPACINGS.map((v) => ({
      label: v, pick: () => ed.chain().focus().setBlockStyle('marginTop', v === '0' ? null : v).run()
    }));
    case 'rowspacingbottom': return ROW_SPACINGS.map((v) => ({
      label: v, pick: () => ed.chain().focus().setBlockStyle('marginBottom', v === '0' ? null : v).run()
    }));
    case 'codelang': return Object.keys(CODE_LANGS).map((id) => ({
      label: CODE_LANGS[id], hint: id,
      pick: () => ed.chain().focus().setCodeBlockLang(id).run()
    }));
    default: return [];
  }
}

/* ---------- 自动排版 ---------- */
function autoTypesetPopover(inst, btn) {
  const opts = typesetOptions(inst);
  const box = h('div', { class: 'lry-autotypeset' });
  const rows = [
    ['emptyParas', '删除空段落'],
    ['trimSpaces', '清除行首尾空格'],
    ['mergeBlank', '合并连续空行'],
    ['panguSpace', '中英文与数字自动加空格'],
    ['cnPunctuation', '中文半角标点规范为全角'],
    ['centerImages', '图片统一居中显示'],
    ['paste', '粘贴时自动应用']
  ];
  rows.forEach(([key, label]) => {
    box.appendChild(h('label', { class: 'lry-check' },
      h('input', { type: 'checkbox', checked: !!opts[key], onchange: (e) => { opts[key] = e.target.checked; } }), label));
  });
  box.appendChild(h('div', { class: 'lry-tip' }, '代码块、行内代码与链接地址不受影响'));
  box.appendChild(h('div', { class: 'lry-btn-row', style: { marginTop: 8 } },
    h('button', { type: 'button', class: 'lry-btn lry-btn-primary', onclick: () => {
      closePopover();
      const s = applyAutoTypeset(inst);
      if (!s) { toast('内容已是规范排版,无需调整'); return; }
      const parts = [];
      if (s.removed) parts.push('删空段 ' + s.removed);
      if (s.merged) parts.push('并空行 ' + s.merged);
      if (s.trimmed) parts.push('清空格 ' + s.trimmed);
      if (s.spaced) parts.push('中英空格 ' + s.spaced);
      if (s.punct) parts.push('规范标点 ' + s.punct);
      if (s.centered) parts.push('图居中 ' + s.centered);
      toast('排版完成:' + (parts.join('、') || '已优化'), 'success');
    } }, '立即执行')));
  popover(btn, box);
}

/* ---------- 渲染 ---------- */
/* 自适应策略(2026-11-15 三轮):
   PC(≥1024):wrap 全量显示;
   移动端(<1024):wrap 多行显示,前 3 行直出,超出按钮加 .lry-tool-folded
   由「更多」按钮弹出(委托原按钮 click)。行测量按 offsetTop 分组,
   resize/转屏防抖重测;「更多」自身若掉出 3 行则折叠它前一个按钮腾位。 */

function isMobileLayout() {
  return typeof window !== 'undefined' && window.innerWidth < 1024;
}

/** 行测量收纳:返回折叠的按钮数组 */
function measureToolbar(bar, moreBtn) {
  const btns = [...bar.querySelectorAll('.lry-tool-btn')].filter((b) => b !== moreBtn);
  /* 先清折叠再测量 */
  btns.forEach((b) => b.classList.remove('lry-tool-folded'));
  moreBtn.classList.remove('lry-tool-folded');
  if (!isMobileLayout()) return [];
  /* 布局不可用环境(jsdom:offsetTop 恒 0 且 clientWidth 0)不做收纳 */
  if (!bar.clientWidth || !btns[0] || btns[0].offsetTop === undefined) return [];
  const rowLimit = 3;
  const topOf = (b) => b.offsetTop;
  let tops = [];
  btns.forEach((b) => {
    const t = topOf(b);
    if (!tops.some((x) => Math.abs(x - t) < 8)) tops.push(t);
  });
  tops.sort((a, b) => a - b);
  const visibleTops = tops.slice(0, rowLimit);
  let folded = btns.filter((b) => !visibleTops.some((t) => Math.abs(t - topOf(b)) < 8));
  folded.forEach((b) => b.classList.add('lry-tool-folded'));
  /* 「更多」若被挤出 3 行(在 wrap 流中位于末尾):折叠一个可见按钮腾位,重排一次 */
  for (let guard = 0; guard < 6 && moreBtn.offsetTop > (visibleTops[visibleTops.length - 1] || 0) + 8; guard++) {
    const lastVisible = btns.filter((b) => !b.classList.contains('lry-tool-folded')).pop();
    if (!lastVisible) break;
    lastVisible.classList.add('lry-tool-folded');
    folded.push(lastVisible);
  }
  return folded;
}

export function mountToolbar(inst) {
  const bar = inst.wrapper.querySelector('.lry-toolbar');
  if (!bar || inst._toolbarMounted) return;
  inst._toolbarMounted = true;
  const ed = inst.editor;
  const config = inst.toolbarConfig && inst.toolbarConfig.length ? inst.toolbarConfig : [Object.keys(REG).slice(0, 20)];

  config.forEach((row) => {
    row.forEach((token) => {
      if (token === '|') { bar.appendChild(h('span', { class: 'lry-toolbar-sep' })); return; }
      const [cmd, arg] = token.split(':');
      const spec = REG[cmd];
      if (!spec) return;
      let btn;
      const labelText = spec.title || spec.label || cmd;
      const base = {
        type: 'button', class: 'lry-tool-btn', 'data-cmd': cmd,
        title: spec.title || (spec.label || cmd) + (spec.dropdown ? ' ▾' : ''),
        'aria-label': labelText
      };
      if (spec.dropdown) {
        btn = h('button', Object.assign({}, base, {
          'aria-haspopup': 'true',
          'aria-expanded': 'false',
          onclick: (e) => {
            const trigger = e.currentTarget;
            const items = dropdownItems(spec.dropdown, inst);
            trigger.setAttribute('aria-expanded', 'true');
            popover(trigger, h('div', { class: 'lry-menu lry-menu-scroll' },
              items.map((it) => h('button', { type: 'button', class: 'lry-menu-item', onclick: () => { it.pick(); closePopover(); } },
                it.html ? h('span', { class: 'lry-menu-html', html: it.html }) : null,
                h('span', { class: 'lry-menu-text' }, it.label),
                it.hint ? h('span', { class: 'lry-menu-hint' }, it.hint) : null))),
              { onClose: () => trigger.setAttribute('aria-expanded', 'false') });
          }
        }),
        spec.icon ? h('span', { class: 'lry-tool-icon', html: ICONS[spec.icon] }) : null,
        h('span', { class: 'lry-tool-label' }, spec.label),
        h('span', { class: 'lry-tool-caret', html: ICONS.caret }));
      } else {
        btn = h('button', Object.assign({}, base, {
          onclick: (e) => {
            const b = e.currentTarget;
            if (spec.dlg) { DIALOGS[spec.dlg](inst, arg); return; }
            if (spec.custom) { spec.custom(inst, b); return; }
            if (spec.toggle === 'fullscreen') { toggleFullscreen(inst, b); return; }
            if (spec.toggle === 'pastePlain') {
              inst._pastePlain = !inst._pastePlain;
              b.classList.toggle('lry-btn-tool-active', inst._pastePlain);
              b.setAttribute('aria-pressed', inst._pastePlain ? 'true' : 'false');
              toast(inst._pastePlain ? '已开启纯文本粘贴' : '已关闭纯文本粘贴');
              return;
            }
            if (spec.blockStyle) { ed.chain().focus().setBlockStyle(spec.blockStyle[0], spec.blockStyle[1]).run(); return; }
            if (spec.fn) { spec.fn(inst); return; }
            const chain = ed.chain().focus();
            const c = spec.args ? chain[spec.cmd](spec.args) : chain[spec.cmd]();
            c.run();
          }
        }), h('span', { class: 'lry-tool-icon', html: ICONS[spec.icon] || '' }));
      }
      bar.appendChild(btn);
    });
  });

  /* 「更多」按钮:弹出 3 行之外的按钮(委托原按钮 click,行为完全一致);
     布局不可用环境(测试)兜底列出全部 */
  const moreBtn = h('button', {
    type: 'button', class: 'lry-tool-btn lry-tool-more', title: '更多功能',
    onclick: (e) => {
      let hidden = [...bar.querySelectorAll('.lry-tool-btn.lry-tool-folded')].filter((b) => b !== moreBtn);
      if (!hidden.length) hidden = [...bar.querySelectorAll('.lry-tool-btn')].filter((b) => b !== moreBtn && b.offsetParent === null);
      if (!hidden.length) hidden = [...bar.querySelectorAll('.lry-tool-btn')].filter((b) => b !== moreBtn);
      const grid = h('div', { class: 'lry-more-grid' });
      hidden.forEach((b) => {
        grid.appendChild(h('button', {
          type: 'button', class: 'lry-more-item', title: b.title,
          onclick: () => { closePopover(); b.click(); }
        },
        h('span', { class: 'lry-tool-icon', html: b.querySelector('.lry-tool-icon') ? b.querySelector('.lry-tool-icon').innerHTML : '' }),
        h('span', { class: 'lry-more-label' }, (b.title || '').split(' ')[0])));
      });
      if (!grid.children.length) { toast('全部功能已在工具栏上'); return; }
      popover(e.currentTarget, grid, { className: 'lry-more-pop' });
    }
  }, h('span', { class: 'lry-tool-icon', html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>' }));
  bar.appendChild(moreBtn);

  /* 自适应测量:初始 + resize/转屏防抖重测;「更多」仅在有折叠时可见 */
  const applyAdaptive = () => {
    const folded = measureToolbar(bar, moreBtn);
    moreBtn.classList.toggle('lry-tool-none', isMobileLayout() && folded.length === 0);
  };
  requestAnimationFrame(applyAdaptive);
  setTimeout(applyAdaptive, 600); /* 字体加载后复测 */
  let rzTimer = null;
  const onRz = () => {
    if (rzTimer) clearTimeout(rzTimer);
    rzTimer = setTimeout(applyAdaptive, 200);
  };
  window.addEventListener('resize', onRz);
  window.addEventListener('orientationchange', onRz);
  inst._toolbarAdaptiveCleanup = () => {
    window.removeEventListener('resize', onRz);
    window.removeEventListener('orientationchange', onRz);
  };

  /* 激活态同步(保留非选区派生开关态:全屏/纯文本粘贴/格式刷/Markdown分栏/专注/打字机) */
  const sync = () => {
    bar.querySelectorAll('.lry-tool-btn').forEach((b) => {
      const cmd = b.dataset.cmd;
      const spec = REG[cmd];
      if (!spec || spec.dropdown) return;
      let active = false;
      let toggleable = true;
      if (spec.cmd === 'toggleBold') active = ed.isActive('bold');
      else if (spec.cmd === 'toggleItalic') active = ed.isActive('italic');
      else if (spec.cmd === 'toggleUnderline') active = ed.isActive('underline');
      else if (spec.cmd === 'toggleStrike') active = ed.isActive('strike');
      else if (spec.cmd === 'toggleSuperscript') active = ed.isActive('superscript');
      else if (spec.cmd === 'toggleSubscript') active = ed.isActive('subscript');
      else if (spec.cmd === 'toggleFontBorder') active = ed.isActive('fontBorder');
      else if (spec.cmd === 'toggleBlockquote') active = ed.isActive('blockquote');
      else if (spec.cmd === 'toggleFirstLineIndent') active = !!(ed.storage.lryFirstLineIndent && ed.storage.lryFirstLineIndent.enabled);
      else if (spec.cmd === 'toggleOrderedList') active = ed.isActive('orderedList');
      else if (spec.cmd === 'toggleBulletList') active = ed.isActive('bulletList');
      else if (cmd === 'lrymark') active = ed.isActive('lryMark');
      else if (cmd === 'fullscreen') active = inst.wrapper.classList.contains('lry-fullscreen');
      else if (cmd === 'pasteplain') active = !!inst._pastePlain;
      else if (cmd === 'formatmatch') active = !!inst._painter;
      else if (cmd === 'markdown') active = !!(inst.mdApi && inst.mdApi.isActive && inst.mdApi.isActive());
      else if (cmd === 'focusmode') active = !!(inst.writingApi && (inst.writingApi.isFocus() || inst.writingApi.isTypewriter()));
      else if (spec.blockStyle && spec.blockStyle[0] === 'align') {
        const $from = ed.state.selection.$from;
        active = $from.parent.attrs && $from.parent.attrs.align === spec.blockStyle[1];
      } else if (spec.blockStyle && spec.blockStyle[0] === 'dir') {
        const $from = ed.state.selection.$from;
        active = $from.parent.attrs && $from.parent.attrs.dir === spec.blockStyle[1];
      } else {
        toggleable = false;
      }
      b.classList.toggle('lry-btn-tool-active', active);
      if (toggleable) b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  };
  ed.on('selectionUpdate', sync);
  ed.on('transaction', sync);
  inst._toolbarSync = sync;
  sync();

  /* 格式刷:拖选期间暂缓,等 mouseup 选区稳定后再应用;键盘/程序化选区则立即应用 */
  const onPainterDown = () => { if (inst._painter) inst._painterDragging = true; };
  const onPainterUp = () => {
    if (!inst._painterDragging) return;
    inst._painterDragging = false;
    setTimeout(() => engagePainter(inst), 0);
  };
  ed.view.dom.addEventListener('mousedown', onPainterDown);
  window.addEventListener('mouseup', onPainterUp);
  const prevCleanup = inst._toolbarAdaptiveCleanup;
  inst._toolbarAdaptiveCleanup = () => {
    if (prevCleanup) prevCleanup();
    ed.view.dom.removeEventListener('mousedown', onPainterDown);
    window.removeEventListener('mouseup', onPainterUp);
  };
  ed.on('selectionUpdate', () => engagePainter(inst));
  inst._toggleFullscreen = () => toggleFullscreen(inst, bar.querySelector('[data-cmd=fullscreen]'));
}

function toggleFullscreen(inst, btn) {
  const w = inst.wrapper;
  const on = w.classList.toggle('lry-fullscreen');
  if (btn) {
    btn.classList.toggle('lry-btn-tool-active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  if (on) {
    inst._fsPrevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!inst._fsEsc) {
      inst._fsEsc = (e) => {
        if (e.key === 'Escape' && inst.wrapper.classList.contains('lry-fullscreen') && !hasOpenDialog() && !hasOpenPopover()) {
          toggleFullscreen(inst, btn);
        }
      };
      document.addEventListener('keydown', inst._fsEsc);
    }
  } else {
    document.body.style.overflow = inst._fsPrevOverflow || '';
    if (inst._fsEsc) { document.removeEventListener('keydown', inst._fsEsc); inst._fsEsc = null; }
  }
}
