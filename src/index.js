/**
 * lry-editor 主入口:门面 API + 表单同步。
 *
 * 页面接入:
 *   LRYEditor.create({ mount:'#content_editor', textarea:'content', preset:'full',
 *                      value:'<p>初始</p>', wordCount:false, height:360 })
 *   LRYEditor.get('content') → { getContent, getText, setContent, insertHtml,
 *                                on('contentChange'), ready, focus, sync, destroy }
 *
 * 同步策略(根除旧 autoSyncData 仅 window blur 写回的丢稿类 bug):
 *   - 每次 transaction 防抖 200ms 写回隐藏 textarea
 *   - 所在 form 的 submit 事件(捕获阶段)强制同步 flush
 */
import { Editor } from '@tiptap/core';
import { TextSelection, Selection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import { CharacterCount, Placeholder } from '@tiptap/extensions';
import { TextStyle, Color, FontSize, FontFamily, BackgroundColor } from '@tiptap/extension-text-style';
import Link from '@tiptap/extension-link';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';

import { FontBorder, LryMark, Kbd, LegacyStyle } from './extensions/marks.js';
import { LryStrike } from './extensions/strike.js';
import { TyporaRules, wrapSelectionWithPair, WRAP_PAIRS } from './extensions/typora-rules.js';
import { LryMermaid, LryFold, LryFoldHead, LryFoldBody, LryCols, LryCol, LryStatus, LryFileCard } from './extensions/yuque-nodes.js';
import { LryTaskList, LryTaskItem } from './extensions/task-list.js';
import { RowHandle, moveTopBlock, duplicateTopBlock, topBlockIndexAt } from './ui/row-handle.js';
import { LryParagraph, LryHeading, LryBlockquote, PageBreak, BlockStyleCommands, FirstLineIndent } from './extensions/blocks.js';
import { LryImage, LryVideo, LryAudio, LryIframe, LryAttachment, LryAnchor } from './extensions/media.js';
import { LryCodeBlock, LryMathInline, LryMathBlock, LryFnSup, LryFnLabel, LryFootnotes } from './extensions/contract-nodes.js';
/* v1.5.0 新内容块 */
import { LryTabs, LryTabsNav, LryTab, LryTabpane, activeTabIndex, findTabsAt } from './extensions/tabs.js';
import { LryBookmark } from './extensions/bookmark.js';
import { WritingMode } from './ui/writing-mode.js';
import { mountWritingMode } from './ui/writing-mode.js';
import { insertFootnote, removeFootnoteAndRenumber, jumpToFootnoteDef, jumpToFootnoteRef, nextFootnoteNumber, footnoteContextAt } from './ui/footnote.js';
import { mergeDirection, splitCellByDir } from './ui/toolbar.js';
import { shouldTakeSnapshot, pruneSnapshots } from './ui/autosave.js';
import { openImagePreview } from './ui/context-toolbar.js';
import { hostOf, safeSrcUrl } from './ui/url.js';
import { markdownToHtml, htmlToMarkdown } from './md-core/index.js';
import { LryTable, LryTableRow, LryTableCell, LryTableHeader, LryTableResize } from './extensions/table.js';
import { normalizeLegacyHtml } from './legacy/normalize.js';
import { postprocessOutput } from './legacy/serialize.js';
import { TOOLBAR_FULL, TOOLBAR_MINI } from './config.js';
import { mountToolbar, typesetOptions, applyAutoTypeset } from './ui/toolbar.js';
import { DIALOGS } from './ui/dialogs.js';
import { mountBubbleMenu } from './ui/bubble.js';
import { openColorPanel } from './ui/color.js';
import { uploadFile, isImageFile } from './upload.js';
import { toast, popover, closePopover, h } from './ui/dom.js';
import { mountMarkdownMode } from './md/mode.js';
import { mountSlashMenu } from './md/slash-menu.js';
import { OutlinePanel, mountOutlinePanel, activeHeadingPos } from './ui/outline.js';
import { mountAutosave } from './ui/autosave.js';
import { handleMarkdownPaste, handlePasteEnhance, handleCodeBlockPaste, importMarkdownFile, trackModifiers } from './md/paste.js';
import { mountAiPanel } from './ai/panel.js';
import { mountContextToolbar, resolveContext, contextTools, findCalloutAt, findStatusAt, setCalloutType, setStatusType, CALLOUT_TYPES, STATUS_PRESETS } from './ui/context-toolbar.js';
import { openBookmarkDialog, openRenameTabDialog, fetchBookmarkMeta } from './ui/block-dialogs.js';
import { mountFindReplace, collectMatches } from './ui/find-replace.js';
import { renderStatsPanel, computeStats, buildDocument, absoluteUrls } from './ui/exporters.js';
import { typesetDoc, panguText, fixCnPunctuation } from './ui/autotypeset.js';
import { indentCode } from './extensions/contract-nodes.js';
import { setCellBackground, cellBackgroundAt } from './ui/table-ops.js';
import { normalizeHref } from './ui/dialogs.js';
import { matchItems, buildGroups, isTrigger } from './md/slash-menu.js';
import { insertAiResult, looksMarkdown } from './ai/panel.js';
import { isWaitingLine } from './ui/row-handle.js';
import { tokenize, detectLanguage, themeClass } from './ui/code-highlight.js';
import { applyMath, selectedMath, setMathForm, PALETTE as FORMULA_PALETTE } from './ui/formula.js';
/* 画板可视化编辑(v1.3.0):语法层是纯函数,挂到 _internals 供回归直接断言 */
import { parseFlow, serializeFlow, nextNodeId, readNode, readEdge, encodeLabel, decodeLabel, flowAdd, flowAddEdge, flowReconnect, flowRemoveNode, flowRemoveEdge, flowShift } from './diagram/flow-syntax.js';
import { parseMind, serializeMind, flattenMind, sibling, detachMind, containsMind, readMindNode, writeMindNode } from './diagram/mind-syntax.js';
import {
  parseClass, serializeClass, nextClassId, classAddClass, classAddRel, classRemove, classRemoveRel, classReconnect, classRemoveNote, classSetNote, classAddNote,
  classAddMember, classRemoveMember, classMoveMember, classSetMemberText, classRename, classIdProblem, classSetDirection, classSetAnnotation, classSetLabel,
  classLabel, classSetRelType, classSwapRel, classSetRelLabel, classSetCard, classSetFill, REL_TYPES, relOpFor, relTypeOf, decodeText, encodeRelationLabel,
  encodeClassLabel, encodeNote, encodeMember, memberKind, memberProblem, CLASS_LABELS
} from './diagram/class-syntax.js';
import { detectKind, VISUAL_KINDS, STARTER, BLANK } from './diagram/kind.js';
/* 画布布局层(v1.4.0 自由画布):同样是纯函数,挂到 _internals */
import {
  LAYOUT_VERSION, emptyLayout, layoutHasContent, parseLayout, stripLayout, attachLayout, MERMAID_INIT, MIND_PALETTE, MIND_TEXT, MIND_ROOT_BG,
  ITEM_KINDS, SHAPE_FORMS, layoutKind, rectOf, unionRect, overlaps, avoidOverlap, anchorOf, pickSides, routePath, tidyLayout, itemRect, renderItems,
  buildScene, nodeRectOf, setNodePos, rerouteEdges, fitCluster, fitViewBox, applyLayout, groupRect, mindPlaceSubtree, mindSpawnPos, mindSubtree, mindSwapSlots, mindCloseGap, placeNear
} from './diagram/layout-core.js';
/* v1.4.1 自由画布第二步:自由元素 / 剪贴板 / 导出的纯函数,同样挂到 _internals 供回归断言 */
import { nextItemId, getItem, makeItem, cloneItem, offsetItem, resizeRect, resizeSticker, nearestSide, itemBox, linePoints, itemHasText, ITEM_LABELS, FORM_LABELS, FORMS, ITEM_FILLS, ITEM_STROKES, LINE_WIDTHS, FONT_SIZES, RESIZE_DIRS } from './diagram/items.js';
import { encodeClipboard, decodeClipboard, COPY_MARK, setMemory, getMemory } from './diagram/clipboard.js';
import { svgForExport, isSvgImageTextUnsafe } from './diagram/export.js';
import { TOOL_ICON, TOOLS } from './diagram/canvas-tools.js';
import './styles/lry-editor.css';

export const VERSION = '1.6.0';

function pickEl(target, doc) {
  if (!target) return null;
  if (typeof target === 'string') return doc.querySelector(target);
  return target;
}

function buildExtensions(options) {
  return [
    StarterKit.configure({
      paragraph: false,
      heading: false,
      blockquote: false,
      codeBlock: false,
      link: false,
      strike: false,
      /* v3 内置 TrailingNode 会在文档不以段落结尾时自动补 <p></p>,
         破坏 roundtrip 幂等,关闭 */
      trailingNode: false
    }),
    LryStrike,
    /* 行内格式 */
    TextStyle, Color, FontSize, FontFamily, BackgroundColor,
    Subscript, Superscript,
    Link.configure({
      openOnClick: false, autolink: true, defaultProtocol: 'https',
      HTMLAttributes: { rel: null, target: null }
    }),
    FontBorder, LryMark, Kbd, LegacyStyle,
    TyporaRules,
    /* 语雀式多文稿块(2026-11-15) */
    LryMermaid, LryFold, LryFoldHead, LryFoldBody, LryCols, LryCol, LryStatus, LryFileCard,
    /* v1.5.0:选项卡 / 书签卡片 */
    LryTabs, LryTabsNav, LryTab, LryTabpane, LryBookmark,
    LryTaskList, LryTaskItem, RowHandle,
    OutlinePanel,
    WritingMode,
    /* 块级 */
    LryParagraph, LryHeading, LryBlockquote, BlockStyleCommands, PageBreak,
    FirstLineIndent,
    /* 契约节点 */
    LryCodeBlock, LryMathInline, LryMathBlock, LryFnSup, LryFnLabel, LryFootnotes,
    /* 嵌入 */
    LryImage, LryVideo, LryAudio, LryIframe, LryAttachment, LryAnchor,
    /* 表格 */
    LryTable.configure({ resizable: false }),
    LryTableRow, LryTableCell, LryTableHeader,
    /* 列宽拖拽(2026-11-23):写 td/th width 属性,不改 colgroup 契约 */
    LryTableResize,
    /* 功能 */
    CharacterCount.configure({ limit: options.maximumWords || null }),
    Placeholder.configure({
      showOnlyCurrent: true,
      includeChildren: false,
      placeholder: ({ node, editor }) => {
        if (options.readonly === true || options.placeholder === false) return '';
        if (node.type.name === 'heading') return '标题 ' + (node.attrs.level || 1);
        if (node.type.name === 'paragraph') {
          if (editor.isEmpty) return options.placeholder || '输入正文，或键入 "/" 插入内容…';
          return '输入 "/" 快速插入';
        }
        return '';
      }
    })
  ];
}

const instances = new Map();

/* ---------- 状态栏:元素路径 + 字数 ---------- */
function wireStatusbar(inst) {
  const ed = inst.editor;
  const pathEl = inst.wrapper.querySelector('.lry-elementpath');
  const wcEl = inst.wrapper.querySelector('.lry-wordcount');
  const limit = inst.options.maximumWords || 10000;
  const sync = () => {
    if (pathEl) {
      const { $from } = ed.state.selection;
      const parts = [];
      for (let d = $from.depth; d > 0; d--) {
        const n = $from.node(d);
        const label = n.type.name === 'heading' ? 'H' + n.attrs.level : n.type.name;
        parts.unshift(label);
      }
      pathEl.innerHTML = '';
      parts.forEach((p) => pathEl.appendChild(document.createElement('span')).textContent = p);
    }
    if (wcEl) {
      const n = ed.storage.characterCount ? ed.storage.characterCount.characters() : 0;
      wcEl.textContent = n + ' / ' + limit;
      wcEl.classList.toggle('lry-wc-over', n > limit);
    }
  };
  ed.on('selectionUpdate', sync);
  ed.on('update', sync);
  sync();
}

/* ---------- 文末空白区点击(2026-11-24) ----------
   末块是代码块/表格/原子块时,点它下方的空白不再把光标塞回块内——ProseMirror 的默认
   行为是落到最近的文本位置,对文末代码块而言正是代码块末尾,用户的感觉就是
   "点下面也出不来"。改为在其后补一个空段落并落进去;末块本身可承载光标时落到文末。 */
function blankClickAction(doc) {
  const last = doc.lastChild;
  if (!last) return 'atEnd';
  if (last.type.spec.code === true || last.type.name === 'table' || last.isAtom || last.isLeaf) return 'insert';
  return 'atEnd';
}
function wireEndOfDocClick(inst) {
  const ed = inst.editor;
  const dom = ed.view.dom;
  /* 挂在父级并走捕获:必须先于 ProseMirror 自带的 mousedown 处理,否则光标已被它落位 */
  const host = dom.parentNode || dom;
  const onDown = (e) => {
    if (e.button !== 0 || e.target !== dom) return; /* 只接落在编辑区根元素自身上的点击 */
    const { doc } = ed.state;
    const last = doc.lastChild;
    if (!last) return;
    const lastEl = ed.view.nodeDOM(doc.content.size - last.nodeSize);
    const bottom = lastEl && lastEl.getBoundingClientRect ? lastEl.getBoundingClientRect().bottom : 0;
    if (e.clientY < bottom - 1) return; /* 在根元素自身上但不在末块下沿之下(如首块上方的留白) */
    e.preventDefault();
    e.stopPropagation();
    const tr = ed.state.tr;
    if (blankClickAction(doc) === 'insert') {
      tr.insert(doc.content.size, ed.schema.nodes.paragraph.create());
      tr.setSelection(TextSelection.create(tr.doc, doc.content.size + 1));
    } else {
      tr.setSelection(Selection.atEnd(tr.doc));
    }
    ed.view.dispatch(tr);
    ed.view.focus();
  };
  host.addEventListener('mousedown', onDown, true);
  inst._endClickCleanup = () => host.removeEventListener('mousedown', onDown, true);
}

/* ---------- 字数详情(2026-11-23):点击状态栏字数弹出统计面板 ---------- */
function wireStats(inst) {
  const wcEl = inst.wrapper.querySelector('.lry-wordcount');
  if (!wcEl) return;
  wcEl.classList.add('lry-wordcount-btn');
  wcEl.title = '点击查看详细统计';
  wcEl.addEventListener('click', () => {
    /* 先关闭上次面板:popover 单例会自行处理 */
    popover(wcEl, renderStatsPanel(inst.editor.state.doc), { className: 'lry-stats-pop' });
  });
}

/* ---------- 粘贴/拖拽 ---------- */
const isVideoFile = (f) => /^video\//.test(f.type || '') || /\.(mp4|webm|ogv|m4v|mov)$/i.test(f.name || '');
const isAudioFile = (f) => /^audio\//.test(f.type || '') || /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(f.name || '');

/* 上传完成后按文件类型落成对应节点(图片/视频/音频/附件) */
function insertUploaded(ed, file, r) {
  if (isImageFile(file)) return ed.chain().setImage({ src: r.url, title: r.title || '' }).run();
  if (isVideoFile(file)) return ed.chain().insertVideo({ src: r.url }).run();
  if (isAudioFile(file)) return ed.chain().insertAudio({ src: r.url }).run();
  return ed.chain().insertAttachment({ href: r.url, title: r.title || file.name }).run();
}

function wirePasteAndDrop(inst) {
  const ed = inst.editor;
  /* 非图片文件(视频/音频/附件)拖入或粘贴即上传:可用 options.dropFiles:false 关闭;
     .md/.markdown 文件始终接收(按 Markdown 转换导入,不占上传权限) */
  const dropFiles = inst.options.dropFiles !== false;
  const isMarkdownFile = (f) => /\.(md|markdown)$/i.test(f.name || '') && !isImageFile(f);
  const accept = (f) => isImageFile(f) || isMarkdownFile(f) || dropFiles;

  /* 右下角上传进度小条(大文件分片时按百分比刷新) */
  const setPill = (text) => {
    let pill = inst.wrapper.querySelector('.lry-upload-pill');
    if (!text) { if (pill) pill.remove(); return; }
    if (!pill) { pill = document.createElement('div'); pill.className = 'lry-upload-pill'; inst.wrapper.appendChild(pill); }
    pill.textContent = text;
  };
  const handleFiles = async (files) => {
    for (const f of files) {
      if (isMarkdownFile(f)) {
        const ok = await importMarkdownFile(inst, f);
        toast(ok ? 'Markdown 已导入' : 'Markdown 组件不可用,已按原文插入', ok ? 'success' : 'error');
        continue;
      }
      const label = f.name && f.name.length > 18 ? f.name.slice(0, 16) + '…' : (f.name || '文件');
      try {
        setPill('上传中:' + label);
        const r = await uploadFile(f, {
          filetype: isImageFile(f) ? 1 : 2, module: inst.options.module,
          onProgress: (p) => setPill('上传中 ' + p + '%:' + label)
        }, inst);
        insertUploaded(ed, f, r);
        setPill(null);
        if (!isImageFile(f)) toast('「' + label + '」已上传并插入', 'success');
      } catch (e) { setPill(null); toast('「' + label + '」上传失败:' + e.message, 'error'); }
    }
    setPill(null);
  };

  /* 粘贴后自动排版(2026-11-23):paste 时打时间戳,其后 3 秒内首个改动文档的事务
     视为粘贴落地(Markdown 识别是异步的,转换完才插),只排该事务改动的区间 */
  let typesetPending = 0;
  const markTypeset = () => { if (typesetOptions(inst).paste) typesetPending = Date.now(); };
  ed.on('transaction', ({ transaction }) => {
    if (!typesetPending) return;
    if (!transaction.docChanged) { if (Date.now() - typesetPending > 3000) typesetPending = 0; return; }
    typesetPending = 0;
    let from = Infinity, to = -Infinity;
    transaction.steps.forEach((step) => {
      if (!step.getMap) return;
      step.getMap().forEach((_os, _oe, ns, ne) => { from = Math.min(from, ns); to = Math.max(to, ne); });
    });
    if (to < 0) return;
    applyAutoTypeset(inst, { from, to });
  });

  /* data:URI 图片(Word/截图粘贴)自动转存 */
  const transformPastedHTML = (html) => {
    if (inst._pastePlain) return html.replace(/<[^>]+>/g, '\n').replace(/\n{3,}/g, '\n\n');
    return html;
  };
  ed.on('create', () => {
    ed.view.dom.addEventListener('paste', markTypeset, true);
    ed.view.dom.addEventListener('paste', async (e) => {
      if (inst._pastePlain) return; /* transformPastedHTML 已处理;markdown 识别在 handlePaste */
      const items = e.clipboardData && e.clipboardData.files;
      if (items && items.length) {
        /* 仅"纯文件"剪贴板(截图、从文件管理器复制)走上传;剪贴板同时带文字/富文本
           (Word 图文混排等)走正常粘贴,其中的 data:URI 图片由下方延迟转存处理 */
        const plain = e.clipboardData.getData('text/plain');
        const html = e.clipboardData.getData('text/html');
        const hasText = !!(plain.trim() || html.replace(/<[^>]+>/g, '').trim());
        const files = [...items].filter(accept);
        if (files.length && !hasText) {
          e.preventDefault();
          handleFiles(files);
          return;
        }
      }
      /* 富文本粘贴中的 data:URI 图片延迟转存:上传期间文档可能已变,按原 data: 地址重新定位
         (旧实现比对节点对象身份,期间任何一次改动都会让替换落空);同一 dataSrc 去重避免重复上传 */
      setTimeout(() => {
        if (ed.isDestroyed) return;
        const pending = new Set();
        ed.state.doc.descendants((node) => {
          if (node.type.name === 'image' && node.attrs.src && node.attrs.src.startsWith('data:')) pending.add(node.attrs.src);
        });
        pending.forEach((dataSrc) => {
          (async () => {
            try {
              const blob = await (await fetch(dataSrc)).blob();
              const f = new File([blob], 'paste-' + Date.now() + '.png', { type: blob.type || 'image/png' });
              const r = await uploadFile(f, { filetype: 1, module: inst.options.module }, inst);
              if (ed.isDestroyed) return;
              ed.chain().command(({ tr }) => {
                let touched = false;
                tr.doc.descendants((n2, p2) => {
                  if (n2.type.name === 'image' && n2.attrs.src === dataSrc) {
                    tr.setNodeMarkup(p2, null, { ...n2.attrs, src: r.url });
                    touched = true;
                  }
                });
                return touched;
              }).run();
            } catch (err) { console.warn('[lry-editor] 粘贴图转存失败', err); }
          })();
        });
      }, 50);
    });
    ed.view.dom.addEventListener('drop', async (e) => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      const list = [...files].filter(accept);
      if (!list.length) return;
      e.preventDefault();
      /* 落点即插入点(拖到哪插到哪);取不到坐标时用当前选区 */
      try {
        const hit = ed.view.posAtCoords({ left: e.clientX, top: e.clientY });
        if (hit && typeof hit.pos === 'number') ed.chain().setTextSelection(hit.pos).run();
      } catch (err) { /* ignore */ }
      markTypeset();
      handleFiles(list);
    });
  });
  /* 挂到 editorProps(纯文本开关)——setOptions 是浅合并,必须并入既有
     editorProps,否则 handlePaste(Markdown 识别)与 attributes(编辑区
     基础样式)会被整体覆盖丢失 */
  ed.setOptions({
    editorProps: {
      ...ed.options.editorProps,
      transformPastedHTML
    }
  });
}

/* 划词气泡条「转换块类型」(v1.6.0 语雀/Notion 同款) */
function currentBlockLabel(ed) {
  if (ed.isActive('heading', { level: 1 })) return 'H1 ▾';
  if (ed.isActive('heading', { level: 2 })) return 'H2 ▾';
  if (ed.isActive('heading', { level: 3 })) return 'H3 ▾';
  if (ed.isActive('heading', { level: 4 })) return 'H4 ▾';
  if (ed.isActive('heading', { level: 5 })) return 'H5 ▾';
  if (ed.isActive('heading', { level: 6 })) return 'H6 ▾';
  if (findCalloutAt(ed.state.selection.$from)) return '高亮块 ▾';
  if (ed.isActive('blockquote')) return '引用 ▾';
  if (ed.isActive('taskList')) return '任务 ▾';
  if (ed.isActive('bulletList')) return '无序 ▾';
  if (ed.isActive('orderedList')) return '有序 ▾';
  if (ed.isActive('codeBlock')) return '代码 ▾';
  return '正文 ▾';
}

function openBubbleTurnInto(anchor, inst) {
  const ed = inst.editor;
  const items = [
    { label: '正文', hint: 'P', on: ed.isActive('paragraph') && !ed.isActive('blockquote') && !ed.isActive('bulletList') && !ed.isActive('orderedList') && !ed.isActive('taskList'), run: () => ed.chain().focus().setParagraph().run() },
    { label: '标题 1', hint: 'H1', on: ed.isActive('heading', { level: 1 }), run: () => ed.chain().focus().setHeading({ level: 1 }).run() },
    { label: '标题 2', hint: 'H2', on: ed.isActive('heading', { level: 2 }), run: () => ed.chain().focus().setHeading({ level: 2 }).run() },
    { label: '标题 3', hint: 'H3', on: ed.isActive('heading', { level: 3 }), run: () => ed.chain().focus().setHeading({ level: 3 }).run() },
    { label: '标题 4', hint: 'H4', on: ed.isActive('heading', { level: 4 }), run: () => ed.chain().focus().setHeading({ level: 4 }).run() },
    { label: '引用', hint: '>', on: ed.isActive('blockquote') && !findCalloutAt(ed.state.selection.$from), run: () => ed.chain().focus().toggleBlockquote().run() },
    {
      label: '高亮块', hint: 'ℹ', on: !!findCalloutAt(ed.state.selection.$from),
      run: () => {
        const c = findCalloutAt(ed.state.selection.$from);
        if (c) { ed.chain().focus().lift('blockquote').run(); return; }
        ed.chain().focus().setBlockquote().updateAttributes('blockquote', { cls: 'lry-card lry-card-info' }).run();
      }
    },
    { label: '无序列表', hint: '-', on: ed.isActive('bulletList'), run: () => ed.chain().focus().toggleBulletList().run() },
    { label: '有序列表', hint: '1.', on: ed.isActive('orderedList'), run: () => ed.chain().focus().toggleOrderedList().run() },
    { label: '任务列表', hint: '☑', on: ed.isActive('taskList'), run: () => ed.chain().focus().toggleTaskList().run() },
    { label: '代码块', hint: '</>', on: ed.isActive('codeBlock'), run: () => ed.chain().focus().setCodeBlockLang('plain').run() }
  ];
  const menu = h('div', { class: 'lry-menu' }, items.map((it) => h('button', {
    type: 'button',
    class: 'lry-menu-item' + (it.on ? ' lry-menu-active' : ''),
    onmousedown: (e) => e.preventDefault(),
    onclick: () => { closePopover(); it.run(); }
  }, h('span', { class: 'lry-menu-text' }, (it.on ? '✓ ' : '') + it.label), h('span', { class: 'lry-menu-hint' }, it.hint))));
  popover(anchor, menu, { className: 'lry-turninto-pop' });
}

/* 划词浮动工具条按钮集(2026-11-21 现代编辑器增强;v1.6.0 新增块转换下拉与 AI 直达) */
const FULL_BUBBLE_TOOLS = [
  { label: currentBlockLabel, title: '转换块类型', run: (_ed, inst, btn) => openBubbleTurnInto(btn, inst) },
  '|',
  { icon: 'bold', title: '加粗 (Ctrl+B)', run: (ed) => ed.chain().focus().toggleBold().run(), active: 'bold' },
  { icon: 'italic', title: '斜体 (Ctrl+I)', run: (ed) => ed.chain().focus().toggleItalic().run(), active: 'italic' },
  { icon: 'underline', title: '下划线 (Ctrl+U)', run: (ed) => ed.chain().focus().toggleUnderline().run(), active: 'underline' },
  { icon: 'strikethrough', title: '删除线', run: (ed) => ed.chain().focus().toggleStrike().run(), active: 'strike' },
  { icon: 'code', title: '行内代码', run: (ed) => ed.chain().focus().toggleCode().run(), active: 'code' },
  '|',
  { icon: 'forecolor', title: '文字颜色', run: (ed, inst, btn) => openColorPanel(btn, 'fore', inst) },
  { icon: 'backcolor', title: '背景色', run: (ed, inst, btn) => openColorPanel(btn, 'back', inst) },
  { icon: 'marker', title: '高亮', run: (ed, inst, btn) => openColorPanel(btn, 'mark', inst), active: 'lryMark' },
  '|',
  { icon: 'link', title: '链接 (Ctrl+K)', run: (ed, inst) => DIALOGS.link(inst), active: 'link' },
  { icon: 'removeformat', title: '清除格式', run: (ed) => ed.chain().focus().unsetAllMarks().run() },
  '|',
  { icon: 'ai', title: 'AI 助手', run: (_ed, inst) => { if (inst.aiApi && inst.aiApi.open) inst.aiApi.open(); } }
];

function create(options) {
  const doc = options.doc || document;
  const mount = pickEl(options.mount || options.element, doc);
  if (!mount) throw new Error('[lry-editor] mount 元素不存在');

  /* 隐藏表单域:优先复用页面既有的(form.class 产出),否则自建 */
  let textarea = pickEl(options.textarea, doc);
  if (!textarea && typeof options.textarea === 'string') {
    textarea = doc.querySelector('textarea[name="' + options.textarea + '"]');
  }

  const wrapper = doc.createElement('div');
  const readonly = options.readonly === true;
  wrapper.className = 'lry-editor' + (readonly ? ' lry-readonly' : '') + (options.className ? ' ' + options.className : '');
  const height = parseInt(options.height, 10) || 360;
  const html = [
    '<div class="lry-toolbar" data-lry-toolbar></div>',
    '<div class="lry-editor-content" style="min-height:' + height + 'px"></div>',
    '<div class="lry-statusbar">',
    (options.elementPath === false ? '' : '<span class="lry-elementpath"></span>'),
    (options.wordCount === false ? '' : '<span class="lry-wordcount"></span>'),
    '</div>'
  ].join('');
  wrapper.innerHTML = html;
  if (mount.tagName === 'TEXTAREA') {
    textarea = textarea || mount;
    mount.parentNode.insertBefore(wrapper, mount);
  } else {
    mount.appendChild(wrapper);
  }
  if (!textarea) {
    textarea = doc.createElement('textarea');
    textarea.name = options.textarea || options.name || 'content';
    textarea.style.display = 'none';
    wrapper.parentNode.insertBefore(textarea, wrapper.nextSibling);
  }
  textarea.style.display = 'none';
  textarea.classList.add('lry-editor-field');

  const contentEl = wrapper.querySelector('.lry-editor-content');
  const editor = new Editor({
    element: contentEl,
    extensions: buildExtensions(options),
    content: normalizeLegacyHtml(options.value || textarea.value || '', doc),
    editable: options.readonly !== true,
    editorProps: {
      /* 中文输入法回车/退格更贴合旧习惯;基础样式内联防 iOS 聚焦缩放 */
      attributes: {
        class: 'lry-editor-prose',
        style: 'font-size:16px'
      },
      /* 修饰键状态(keydown/keyup/blur):剪贴板事件不带 ctrlKey/shiftKey,粘贴增强靠它判断 Ctrl/⌘+Shift+V */
      handleDOMEvents: {
        keydown: (_view, event) => { trackModifiers(instance, 'keydown', event); return false; },
        keyup: (_view, event) => { trackModifiers(instance, 'keyup', event); return false; },
        blur: () => { trackModifiers(instance, 'blur'); return false; }
      },
      /* Markdown 粘贴识别:官方入口,返回 true 阻止默认插入 */
      handlePaste: (view, event, slice) => {
        /* 粘贴增强(强制纯文本 / 网址转链接)→ 带代码块的 HTML 按块结构插入 → Markdown 识别;
           返回 true 阻止默认插入 */
        if (event.clipboardData && handlePasteEnhance(instance, event)) return true;
        if (handleCodeBlockPaste(instance, slice)) return true;
        if (event.clipboardData && handleMarkdownPaste(instance, event, event.clipboardData)) return true;
        return false;
      }
    }
  });

  /* ---------- 表单同步 ---------- */
  let syncTimer = null;
  const flush = () => {
    if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
    textarea.value = postprocessOutput(editor.getHTML(), doc);
    return textarea.value;
  };
  editor.on('update', () => {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(flush, 200);
  });
  const form = textarea.form || (wrapper.closest && wrapper.closest('form'));
  let submitHandler = null;
  if (form) {
    submitHandler = () => flush();
    form.addEventListener('submit', submitHandler, true);
  }

  /* ---------- 事件桥:contentChange(旧页面脚本兼容事件名) ---------- */
  const changeHandlers = [];
  editor.on('update', () => changeHandlers.forEach((cb) => {
    try { cb(); } catch (e) { console.error('[lry-editor] contentChange 回调异常', e); }
  }));

  const instance = {
    editor,
    wrapper,
    textarea,
    form,
    options,
    version: VERSION,
    preset: options.preset || (options.toolbar ? 'custom' : 'full'),
    toolbarConfig: options.toolbar || (options.preset === 'mini' ? TOOLBAR_MINI : TOOLBAR_FULL),
    ready: Promise.resolve(),
    getContent() {
      if (this._mdFlush) this._mdFlush(); /* 分栏模式下源码侧脏改动立即转换 */
      return flush();
    },
    getText() { return editor.getText(); },
    getContentTxt() { return editor.getText(); },
    setContent(html) {
      editor.commands.setContent(normalizeLegacyHtml(html || '', doc));
      flush();
    },
    focus() { editor.commands.focus(); },
    blur() { editor.commands.blur(); },
    hasContents() { return !editor.isEmpty; },
    insertHtml(html) {
      editor.chain().focus().insertContent(html).run();
    },
    on(event, cb) {
      if (event === 'contentChange' || event === 'update') changeHandlers.push(cb);
      return this;
    },
    sync() { flush(); return this; },
    destroy() {
      if (submitHandler && form) form.removeEventListener('submit', submitHandler, true);
      if (instance.mdApi && instance.mdApi.isActive()) instance.mdApi.toggle(); /* 退出分栏并 flush */
      if (instance._extraKeyCleanup) instance._extraKeyCleanup(); /* Mod+/ 与 Mod+Alt+F */
      if (instance._writingCleanup) instance._writingCleanup(); /* 专注/打字机 */
      if (instance._slashCleanup) instance._slashCleanup();
      if (instance._toolbarAdaptiveCleanup) instance._toolbarAdaptiveCleanup(); /* resize/orientation 监听 */
      if (instance._outlineCleanup) instance._outlineCleanup();
      if (instance._bubbleDestroy) instance._bubbleDestroy(); /* 划词浮动工具条 */
      if (instance._ctxCleanup) instance._ctxCleanup(); /* 链接/图片/表格上下文工具条 */
      if (instance._findCleanup) instance._findCleanup(); /* 查找替换浮动条与高亮插件 */
      if (instance._endClickCleanup) instance._endClickCleanup(); /* 文末空白区点击监听 */
      flush();
      editor.destroy();
      if (wrapper.parentNode) wrapper.parentNode.removeChild(wrapper);
      if (instances.get(textarea.name) === instance) instances.delete(textarea.name);
    }
  };
    /* 画板等 NodeView 只拿得到 Tiptap 的 editor:留一个引用让它找得回实例(上传图片要 inst.options.module、开图片对话框要 inst) */
  Object.defineProperty(editor, 'lryInst', { value: instance, configurable: true });

  /* v1.5.0 专注/打字机模式(readonly 态不装配) */
  if (options.readonly !== true) mountWritingMode(instance);

  /* 工具栏/状态栏/Markdown 分栏/slash 菜单/AI 装配 */
  mountToolbar(instance);
  wireStatusbar(instance);
  mountMarkdownMode(instance);
  mountSlashMenu(instance);
  mountAiPanel(instance);
  mountOutlinePanel(instance);
  mountAutosave(instance);
  /* 查找替换浮动条(2026-11-23):readonly 态不挂(无可编辑内容) */
  if (options.readonly !== true) mountFindReplace(instance);
  wireStats(instance);
  /* 划词浮动工具条(2026-11-21)与上下文工具条(2026-11-23):readonly 态不装配 */
  if (options.readonly !== true) {
    instance._bubbleDestroy = mountBubbleMenu(instance, FULL_BUBBLE_TOOLS, {
      /* 选中图片/公式/书签/脚注时让位给上下文工具条(节点选区非空选区,否则两条浮层叠加) */
      suppress: () => !!(instance._ctxApi && instance._ctxApi.isNodeBarSelected())
    });
    instance._ctxCleanup = mountContextToolbar(instance);
  }

  /* 粘贴与拖拽:Markdown 识别 / 纯文本模式 / data:URI 图片自动上传 / 图片文件直传 */
  wirePasteAndDrop(instance);
  /* 文末空白区点击:末块为代码块/表格等时在其后新起一段 */
  if (options.readonly !== true) wireEndOfDocClick(instance);

  /* 快捷键补充:Ctrl+K 链接 / Ctrl+F 查找 · Ctrl+H 替换(浮动条展开替换行)。
     Ctrl/⌘+Shift+H 是高亮(Ctrl+Shift+H 不是替换):带 Shift/Alt 的组合不在此处理——
     否则高亮生效后事件冒泡到此处仍会弹出替换栏并抢走焦点 */
  const keydown = (e) => {
    if (e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey) return;
    const k = e.key.toLowerCase();
    if (!e.shiftKey && k === 'k') {
      e.preventDefault();
      DIALOGS.link(instance);
    } else if (!e.shiftKey && (k === 'f' || k === 'h')) {
      e.preventDefault();
      DIALOGS.searchreplace(instance, k === 'h' ? 'replace' : undefined);
    } else if (e.shiftKey && k === 'enter') {
      /* Ctrl/⌘+Shift+Enter 全屏切换(v1.5.0 快捷键补齐) */
      e.preventDefault();
      if (instance._toggleFullscreen) instance._toggleFullscreen();
    }
  };
  wrapper.addEventListener('keydown', keydown);

  /* Mod+/ 切换 Markdown 分栏(与 Typora 的 Ctrl+/ 对齐);Mod+Alt+F 插入脚注。readonly 态不挂 */
  if (options.readonly !== true) {
    const extraKey = (e) => {
      if (e.isComposing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      if (e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        insertFootnote(editor);
      } else if (!e.altKey && !e.shiftKey && e.key === '/' && instance.mdApi) {
        e.preventDefault();
        instance.mdApi.toggle();
      }
    };
    wrapper.addEventListener('keydown', extraKey);
    instance._extraKeyCleanup = () => wrapper.removeEventListener('keydown', extraKey);
  }

  const key = textarea.name || options.name;
  if (key) instances.set(key, instance);
  return instance;
}

export { setAdapter, getAdapter, createUrlAdapter, memoryAdapter } from './adapters.js';

export const LRYEditorAPI = {
  VERSION,
  create,
  get(name) { return instances.get(name) || null; },
  normalize: normalizeLegacyHtml,
  config: { TOOLBAR_FULL, TOOLBAR_MINI }
};

/* IIFE 直挂全局(页面 script 标签引入场景) */
if (typeof window !== 'undefined') {
  window.LRYEditor = window.LRYEditor || {};
  window.LRYEditor.VERSION = VERSION;
  window.LRYEditor.create = create;
  window.LRYEditor.get = (name) => instances.get(name) || null;
  window.LRYEditor.normalize = normalizeLegacyHtml;
  window.LRYEditor.instances = instances;
  /* 适配器全局入口(开源版):LRYEditor.setAdapter(...) / createUrlAdapter */
  import('./adapters.js').then((m) => {
    window.LRYEditor.setAdapter = m.setAdapter;
    window.LRYEditor.createUrlAdapter = m.createUrlAdapter;
    window.LRYEditor.memoryAdapter = m.memoryAdapter;
  });
  /* 纯逻辑钩子(判定/匹配/排版/导出等无 DOM 依赖的函数):供回归测试直接断言。
     不是公开 API,随时可能调整,业务代码勿依赖 */
  Object.defineProperty(window.LRYEditor, '_internals', {
    value: {
      resolveContext, contextTools, collectMatches, typesetDoc, indentCode,
      computeStats, buildDocument, absoluteUrls, setCellBackground, cellBackgroundAt,
      normalizeHref, matchItems, buildGroups, isTrigger, insertAiResult, looksMarkdown,
      isWaitingLine, blankClickAction, tokenize, detectLanguage, themeClass,
      /* v1.5.0 */
      mergeDirection, splitCellByDir, moveTopBlock, duplicateTopBlock, topBlockIndexAt,
      activeTabIndex, findTabsAt, insertFootnote, removeFootnoteAndRenumber, jumpToFootnoteDef, jumpToFootnoteRef,
      nextFootnoteNumber, footnoteContextAt, shouldTakeSnapshot, pruneSnapshots, openImagePreview,
      fetchBookmarkMeta, openBookmarkDialog, openRenameTabDialog, hostOf, safeSrcUrl,
      markdownToHtml, htmlToMarkdown,
      /* v1.6.0 */
      findCalloutAt, findStatusAt, setCalloutType, setStatusType, CALLOUT_TYPES, STATUS_PRESETS,
      wrapSelectionWithPair, WRAP_PAIRS, panguText, fixCnPunctuation, activeHeadingPos, currentBlockLabel,
      applyMath, selectedMath, setMathForm, FORMULA_PALETTE,
      parseFlow, serializeFlow, nextNodeId, readNode, readEdge, encodeLabel, decodeLabel,
      flowAdd, flowAddEdge, flowReconnect, flowRemoveNode, flowRemoveEdge, flowShift,
      parseMind, serializeMind, flattenMind, sibling, detachMind, containsMind, readMindNode, writeMindNode,
      parseClass, serializeClass, nextClassId, classAddClass, classAddRel, classRemove, classRemoveRel, classReconnect, classRemoveNote, classSetNote, classAddNote,
      classAddMember, classRemoveMember, classMoveMember, classSetMemberText, classRename, classIdProblem, classSetDirection, classSetAnnotation,
      classSetLabel, classLabel, classSetRelType, classSwapRel, classSetRelLabel, classSetCard, classSetFill, REL_TYPES, relOpFor, relTypeOf,
      decodeText, encodeRelationLabel, encodeClassLabel, encodeNote, encodeMember, memberKind, memberProblem, CLASS_LABELS,
      detectKind, VISUAL_KINDS, STARTER, BLANK,
      LAYOUT_VERSION, emptyLayout, layoutHasContent, parseLayout, stripLayout, attachLayout, MERMAID_INIT, MIND_PALETTE, MIND_TEXT, MIND_ROOT_BG,
      ITEM_KINDS, SHAPE_FORMS, layoutKind, rectOf, unionRect, overlaps, avoidOverlap, anchorOf, pickSides, routePath, tidyLayout, itemRect, renderItems,
      buildScene, nodeRectOf, setNodePos, rerouteEdges, fitCluster, fitViewBox, applyLayout, groupRect, mindPlaceSubtree, mindSpawnPos, mindSubtree, mindSwapSlots, mindCloseGap, placeNear,
      nextItemId, getItem, makeItem, cloneItem, offsetItem, resizeRect, resizeSticker, nearestSide, itemBox, linePoints, itemHasText,
      ITEM_LABELS, FORM_LABELS, FORMS, ITEM_FILLS, ITEM_STROKES, LINE_WIDTHS, FONT_SIZES, RESIZE_DIRS,
      encodeClipboard, decodeClipboard, COPY_MARK, setMemory, getMemory, svgForExport, isSvgImageTextUnsafe, TOOL_ICON, TOOLS
    },
    enumerable: false
  });
  /* form.class.php 的内联初始化脚本可能先于本 bundle 执行,靠本事件解锁 */
  try { window.dispatchEvent(new Event('lry-editor-ready')); } catch (e) { /* IE 兜底忽略 */ }
}
