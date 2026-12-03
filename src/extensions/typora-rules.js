/**
 * Typora 式 Markdown 输入规则(语雀式边写边转的富文本侧补齐):
 * - $x^2$ + 空格/回车 → 行内公式节点
 * - $$E=mc^2$$ + 回车 → 块级公式节点
 * - ==text== + 空格/回车 → lryMark 高亮(官方 Highlight 渲染 data-color,
 *   与站点契约不符,故用自定义规则驱动 LryMark)
 * 其余(# ** * ` ~ - 1. > ---)由 StarterKit/官方扩展自带。
 */
import { Extension } from '@tiptap/core';
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { STARTER } from '../diagram/kind.js';
import { focusDiagramAt } from '../ui/mermaid-view.js';
import { normalizeHref } from '../ui/dialogs.js';

/* 选中文字成对符号智能包裹(v1.6.0,Typora / VS Code / Notion 手感):
   选中内容后敲左括弧/引号直接包裹选中文本并保持选区;敲反引号直接切行内代码。
   单事务一步撤销,代码块内与输入法合成期间不触发 */
export const WRAP_PAIRS = {
  '(': ['(', ')'],
  '（': ['（', '）'],
  '[': ['[', ']'],
  '【': ['【', '】'],
  '"': ['"', '"'],
  '“': ['“', '”'],
  '「': ['「', '」'],
  '《': ['《', '》']
};

export function wrapSelectionWithPair(state, key) {
  const { selection } = state;
  if (selection.empty || !(selection instanceof TextSelection)) return null;
  const { $from, $to, from, to } = selection;
  if ($from.parent !== $to.parent || !$from.parent.isTextblock) return null;
  if ($from.parent.type.spec.code === true) return null;
  if (key === '`') {
    const codeMark = state.schema.marks.code;
    if (!codeMark) return null;
    const has = state.doc.rangeHasMark(from, to, codeMark);
    const tr = state.tr;
    if (has) tr.removeMark(from, to, codeMark);
    else tr.addMark(from, to, codeMark.create());
    return tr;
  }
  const pair = WRAP_PAIRS[key];
  if (!pair) return null;
  const [left, right] = pair;
  const tr = state.tr;
  tr.insertText(right, to);
  tr.insertText(left, from);
  tr.setSelection(TextSelection.create(tr.doc, from + left.length, to + left.length));
  return tr;
}

const wrapKey = new PluginKey('lrySmartWrap');

function isSafeImgSrc(raw) {
  const s = String(raw || '').trim();
  if (!s || /[\s<>"']/.test(s)) return false;
  const m = /^([a-z][a-z0-9+.\-]*):/i.exec(s);
  if (!m) return true;
  if (/^https?$/i.test(m[1])) return true;
  if (m[1].toLowerCase() === 'data') return /^data:image\/(png|jpe?g|gif|webp|bmp)(;|,)/i.test(s);
  return false;
}

export const TyporaRules = Extension.create({
  name: 'lryTyporaRules',

  addKeyboardShortcuts() {
    return {
      /* 高亮(2026-11-23,Notion/语雀同款 Ctrl/⌘+Shift+H;官方 Highlight 扩展无默认快捷键) */
      'Mod-Shift-h': () => this.editor.commands.toggleMark('lryMark'),
      /* v1.5.0 标题/正文/清除格式快捷键 */
      'Mod-Alt-0': () => this.editor.commands.setParagraph(),
      'Mod-Alt-1': () => this.editor.commands.toggleHeading({ level: 1 }),
      'Mod-Alt-2': () => this.editor.commands.toggleHeading({ level: 2 }),
      'Mod-Alt-3': () => this.editor.commands.toggleHeading({ level: 3 }),
      'Mod-Alt-4': () => this.editor.commands.toggleHeading({ level: 4 }),
      'Mod-Alt-5': () => this.editor.commands.toggleHeading({ level: 5 }),
      'Mod-Alt-6': () => this.editor.commands.toggleHeading({ level: 6 }),
      'Mod-\\': () => this.editor.commands.unsetAllMarks()
    };
  },

  addProseMirrorPlugins() {
    return [new Plugin({
      key: wrapKey,
      props: {
        handleKeyDown(view, event) {
          if (event.isComposing || event.keyCode === 229) return false;
          if (event.ctrlKey || event.metaKey || event.altKey) return false;
          if (event.key !== '`' && !WRAP_PAIRS[event.key]) return false;
          const tr = wrapSelectionWithPair(view.state, event.key);
          if (!tr) return false;
          event.preventDefault();
          view.dispatch(tr);
          return true;
        }
      }
    })];
  },

  addInputRules() {
    const { editor } = this;
    return [
      /* $$...$$ 回车 → 块公式 */
      {
        find: /^\$\$([^$]+)\$\$$/,
        handler({ state, range, match }) {
          const tex = match[1].trim();
          if (!tex) return false;
          const { tr } = state;
          const from = range.from;
          const to = range.to;
          const node = state.schema.nodes.lryMathBlock.create({ tex });
          tr.replaceWith(from, to, node);
          tr.setSelection(NodeSelection.create(tr.doc, from));
          return true;
        }
      },
      /* $...$ + 空格/回车 → 行内公式 */
      {
        find: /(?:^|\s)\$([^$\n]+)\$$/,
        handler({ state, range, match }) {
          const tex = match[1].trim();
          if (!tex || tex.length < 1) return false;
          const { tr } = state;
          const spaces = match[0].startsWith(' ') ? 1 : 0;
          const from = range.from + spaces;
          const to = range.to;
          const node = state.schema.nodes.lryMathInline.create({ tex });
          tr.replaceWith(from, to, node);
          return true;
        }
      },
      /* ==text== + 空格/回车 → lryMark 高亮 */
      {
        find: /(?:^|\s)==([^=\n]+)==$/,
        handler({ state, range, match }) {
          const text = match[1];
          if (!text) return false;
          const spaces = match[0].startsWith(' ') ? 1 : 0;
          const from = range.from + spaces;
          const to = range.to;
          const { tr } = state;
          tr.insertText(text, from, to); /* 定界符随整段替换消失 */
          tr.addMark(from, from + text.length, state.schema.marks.lryMark.create({ color: '#ffff00' }));
          return true;
        }
      },
      /* [text](url) → 链接(支持行首与行中;排除 ![alt](url) 的图片写法;协议走白名单) */
      {
        find: /(^|[^!])\[([^\]\n]+)\]\(([^)\s]+)\)$/,
        handler({ state, range, match }) {
          const lead = match[1] || '';
          const text = match[2];
          const r = normalizeHref(match[3]);
          if (!text || r.error || !r.href) return false;
          const from = range.from + lead.length;
          const { tr } = state;
          tr.insertText(text, from, range.to);
          tr.addMark(from, from + text.length,
            state.schema.marks.link.create({ href: r.href, target: '_blank', rel: 'noopener' }));
          return true;
        }
      },
      /* ![alt](url) → 图片(支持行首与行中;校验安全地址) */
      {
        find: /!\[([^\]\n]*)\]\(([^)\s]+)\)$/,
        handler({ state, range, match }) {
          const alt = match[1] || '';
          const src = (match[2] || '').trim();
          if (!isSafeImgSrc(src)) return false;
          const img = state.schema.nodes.image.create({ src, alt, title: alt || null });
          const { tr } = state;
          tr.replaceWith(range.from, range.to, img);
          return true;
        }
      },
      /* 列表项内输入 [ ] / [x] + 空格 → 整行升级为任务项
         ("-" 先被官方规则转成 bulletList,此处在 li 内接管;
          find 带尾空格 = inputRule 的 text 为 before+input) */
      {
        find: /^\[([ xX]?)\]\s$/,
        handler({ state, range, match }) {
          /* $from 在 doc>ul>li>p 的文本内:depth=p 层;li=depth-1,ul=depth-2 */
          const $from = state.doc.resolve(range.to);
          if ($from.parent.type.name !== 'paragraph') return false;
          if ($from.depth < 3) return false;
          const li = $from.node($from.depth - 1);
          const ul = $from.node($from.depth - 2);
          if (li.type.name !== 'listItem' || ul.type.name !== 'bulletList') return false;
          const done = /x/i.test(match[1] || '');
          const ulPos = $from.before($from.depth - 2);
          const { tr } = state;
          /* 整个顶层 bulletList 替换为 taskList(保持全部兄弟项) */
          const items = [];
          ul.forEach((item) => {
            const curDone = item === li ? done : false;
            items.push(state.schema.nodes.taskItem.createAndFill({ checked: curDone }, item.content));
          });
          const taskList = state.schema.nodes.taskList.createAndFill(null, items.filter(Boolean));
          if (!taskList) return false;
          tr.replaceWith(ulPos, ulPos + ul.nodeSize, taskList);
          /* 删除已输入的 "[ ]" 文本(range.from=匹配起点) */
          const delFrom = tr.mapping.map(range.from);
          const delTo = tr.mapping.map(range.to);
          tr.delete(Math.min(delFrom, delTo), Math.max(delFrom, delTo));
          return true;
        }
      },
      /* 全角#(U+FF03)1-6个 + 空格 → 标题(中文输入法友好) */
      {
        find: /^([\uFF03]{1,6})\s$/,
        handler({ state, range, match }) {
          /* tiptap 语义:range.from=匹配起点(不含刚输入的尾字符) */
          const $from = state.doc.resolve(range.to);
          if ($from.depth < 1) return false;
          if ($from.parent.type.name !== 'paragraph' && $from.parent.type.name !== 'heading') return false;
          const $start = state.doc.resolve(range.from);
          /* 行首:与光标同段落且在段首 */
          if ($start.parent !== $from.parent || $start.parentOffset !== 0) return false;
          const level = match[1].length;
          const { tr } = state;
          tr.setNodeMarkup($from.before(1), state.schema.nodes.heading, { level });
          tr.delete(range.from, range.to);
          return true;
        }
      },
      /* 输入 ```mermaid → 流程图画板(带起始模板,插入即可编辑)。
         此前生成的是空画板,且这条规则在敲完最后一个字母时就触发(不是回车) */
      {
        find: /^```mermaid$/,
        handler({ state, range }) {
          const node = state.schema.nodes.lryMermaid.createAndFill({ src: STARTER.flow });
          if (!node) return false;
          const { tr } = state;
          const $from = state.doc.resolve(range.from);
          const para = $from.depth === 1 ? $from.parent : null;
          let at = range.from;
          if (para && para.type.name === 'paragraph' && $from.parentOffset === 0 && para.content.size === range.to - range.from) {
            /* 顶层段落里只有这串文字:整段换成画板(不留一个空段落),落在文末时其后补空段落 */
            at = $from.before(1);
            tr.replaceWith(at, at + para.nodeSize, node);
            if (at + node.nodeSize >= tr.doc.content.size) tr.insert(tr.doc.content.size, tr.doc.type.schema.nodes.paragraph.create());
          } else {
            tr.replaceWith(range.from, range.to, node);
          }
          focusDiagramAt(editor, at); /* 规则处理器是普通方法,没有 this */
          return true;
        }
      },
      /* |a|b| 行 + 空格 → 两列表格(Markdown 混用,无需切模式) */
      {
        find: /^\|([^|\n]+)\|([^|\n]*)\|$/,
        handler({ range, match, chain }) {
          const a = match[1].trim();
          const b = match[2].trim();
          if (!a) return false;
          const esc = (s) => s.replace(/</g, '&lt;');
          const html = '<table><thead><tr><th>' + esc(a) + '</th><th>' + esc(b || '列2') + '</th></tr></thead>'
            + '<tbody><tr><td> </td><td> </td></tr></tbody></table><p></p>';
          /* 命令自建事务替换区间;返回 true 后 inputRule 对未修改的 tr 再 dispatch 是无害空事务 */
          chain().focus().insertContentAt({ from: range.from, to: range.to }, html).run();
          return true;
        }
      },
      /* 语雀快捷块(v1.6.0):行首 :::info/success/warning/danger + 空格 → 语雀高亮块 */
      {
        find: /^:::(info|success|warning|danger)\s$/,
        handler({ state, range, match }) {
          const $from = state.doc.resolve(range.from);
          if ($from.depth !== 1 || $from.parent.type.name !== 'paragraph' || $from.parentOffset !== 0) return false;
          const bqType = state.schema.nodes.blockquote;
          const pType = state.schema.nodes.paragraph;
          if (!bqType || !pType) return false;
          const card = bqType.create({ cls: 'lry-card lry-card-' + match[1] }, pType.create());
          const at = $from.before(1);
          const { tr } = state;
          tr.replaceWith(at, at + $from.parent.nodeSize, card);
          tr.setSelection(TextSelection.near(tr.doc.resolve(at + 2)));
          return true;
        }
      },
      /* 行首 :::fold + 空格 → 折叠块 */
      {
        find: /^:::fold\s$/,
        handler({ state, range }) {
          const $from = state.doc.resolve(range.from);
          if ($from.depth !== 1 || $from.parent.type.name !== 'paragraph' || $from.parentOffset !== 0) return false;
          const { lryFold, lryFoldHead, lryFoldBody, paragraph } = state.schema.nodes;
          if (!lryFold || !lryFoldHead || !lryFoldBody) return false;
          const node = lryFold.create({ open: true }, [
            lryFoldHead.create(null, state.schema.text('折叠标题')),
            lryFoldBody.create(null, paragraph.create())
          ]);
          const at = $from.before(1);
          const { tr } = state;
          tr.replaceWith(at, at + $from.parent.nodeSize, node);
          tr.setSelection(TextSelection.near(tr.doc.resolve(at + 2)));
          return true;
        }
      },
      /* 行首 :::tabs + 空格 → 选项卡 */
      {
        find: /^:::tabs\s$/,
        handler({ state, range }) {
          const $from = state.doc.resolve(range.from);
          if ($from.depth !== 1 || $from.parent.type.name !== 'paragraph' || $from.parentOffset !== 0) return false;
          const { lryTabs, lryTabsNav, lryTab, lryTabpane, paragraph } = state.schema.nodes;
          if (!lryTabs || !lryTabsNav || !lryTab || !lryTabpane) return false;
          const node = lryTabs.create(null, [
            lryTabsNav.create(null, [
              lryTab.create({ active: true }, state.schema.text('标签 1')),
              lryTab.create({ active: false }, state.schema.text('标签 2'))
            ]),
            lryTabpane.create({ active: true }, paragraph.create()),
            lryTabpane.create({ active: false }, paragraph.create())
          ]);
          const at = $from.before(1);
          const { tr } = state;
          tr.replaceWith(at, at + $from.parent.nodeSize, node);
          tr.setSelection(TextSelection.near(tr.doc.resolve(at + node.firstChild.nodeSize + 2)));
          return true;
        }
      },
      /* 全角 》 + 空格 → 引用块(中文输入法友好) */
      {
        find: /^》\s$/,
        handler({ state, range }) {
          const $from = state.doc.resolve(range.from);
          if ($from.depth !== 1 || $from.parent.type.name !== 'paragraph' || $from.parentOffset !== 0) return false;
          const bqType = state.schema.nodes.blockquote;
          const pType = state.schema.nodes.paragraph;
          if (!bqType || !pType) return false;
          const at = $from.before(1);
          const { tr } = state;
          tr.replaceWith(at, at + $from.parent.nodeSize, bqType.create(null, pType.create()));
          tr.setSelection(TextSelection.near(tr.doc.resolve(at + 2)));
          return true;
        }
      },
      /* 矢量箭头快捷输入(带尾空格触发,避免误伤 $obj->prop / 代码表达式;行内代码内不触发) */
      {
        find: /(?:^|\s)(->|<-|=>)\s$/,
        handler({ state, range, match }) {
          const $from = state.doc.resolve(range.to);
          if ($from.parent.type.spec.code === true) return false;
          if ($from.marks().some((m) => m.type.name === 'code')) return false;
          const arrows = { '->': '→', '<-': '←', '=>': '⇒' };
          const sym = arrows[match[1]];
          if (!sym) return false;
          const lead = /^\s/.test(match[0]) ? 1 : 0;
          state.tr.insertText(sym + ' ', range.from + lead, range.to);
          return true;
        }
      }
    ];
  }
});
