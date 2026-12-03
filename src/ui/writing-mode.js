/**
 * 专注写作模式 & 打字机模式(v1.5.0,Typora 标志性体验):
 * - 专注模式(F8):仅当前光标所在顶层块保持清晰,其余块淡化(悬停时恢复可读)
 * - 打字机模式(F9):输入/移动光标时自动将当前行平滑保持在视口中部(输入法合成期间不滚动)
 */
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { h, popover, closePopover, toast } from './dom.js';

const writingKey = new PluginKey('lryWritingMode');

export const WritingMode = Extension.create({
  name: 'lryWritingMode',

  addStorage() {
    return { focus: false, typewriter: false };
  },

  addProseMirrorPlugins() {
    const ext = this;
    return [new Plugin({
      key: writingKey,
      props: {
        decorations(state) {
          if (!ext.storage.focus) return null;
          const { $from } = state.selection;
          if ($from.depth < 1) return null;
          const start = $from.before(1);
          const node = $from.node(1);
          if (!node) return null;
          return DecorationSet.create(state.doc, [
            Decoration.node(start, start + node.nodeSize, { class: 'lry-block-focused' })
          ]);
        }
      }
    })];
  }
});

/* 将光标所在行滚到滚动容器(全屏时是编辑区,常规态是窗口)垂直中线附近 */
function centerCaret(inst) {
  const ed = inst.editor;
  if (!ed || ed.isDestroyed || !ed.isFocused || ed.view.composing) return;
  try {
    const coords = ed.view.coordsAtPos(ed.state.selection.head);
    if (!coords || (!coords.top && !coords.bottom)) return;
    const isFs = inst.wrapper.classList.contains('lry-fullscreen');
    if (isFs) {
      const scroller = inst.wrapper.querySelector('.lry-editor-content');
      if (!scroller) return;
      const sr = scroller.getBoundingClientRect();
      const targetY = sr.top + sr.height * 0.45;
      const diff = coords.top - targetY;
      if (Math.abs(diff) > 24) scroller.scrollTop += diff;
    } else {
      const targetY = window.innerHeight * 0.45;
      const diff = coords.top - targetY;
      if (Math.abs(diff) > 28) window.scrollBy(0, diff);
    }
  } catch (e) { /* 无布局环境忽略 */ }
}

export function openWritingMenu(anchor, inst) {
  const api = inst.writingApi;
  if (!api) return;
  const item = (label, hint, active, fn) => h('button', {
    type: 'button',
    class: 'lry-menu-item' + (active ? ' lry-menu-active' : ''),
    onclick: () => { fn(); closePopover(); }
  },
  h('span', { class: 'lry-menu-text' }, (active ? '✓ ' : '') + label),
  h('span', { class: 'lry-menu-hint' }, hint));

  popover(anchor, h('div', { class: 'lry-menu' },
    item('专注模式', 'F8', api.isFocus(), () => api.toggleFocus()),
    item('打字机模式', 'F9', api.isTypewriter(), () => api.toggleTypewriter())
  ), { className: 'lry-writing-pop' });
}

export function mountWritingMode(inst) {
  const ed = inst.editor;
  const storage = ed.storage.lryWritingMode;
  if (!storage) return () => {};

  const apply = () => {
    inst.wrapper.classList.toggle('lry-focus-mode', !!storage.focus);
    inst.wrapper.classList.toggle('lry-typewriter-mode', !!storage.typewriter);
    /* 通知 ProseMirror 刷新装饰并同步工具栏高亮 */
    if (!ed.isDestroyed) ed.view.dispatch(ed.state.tr.setMeta(writingKey, true));
    if (inst._toolbarSync) inst._toolbarSync();
  };

  let raf = 0;
  const onMove = () => {
    if (!storage.typewriter) return;
    if (raf) cancelAnimationFrame(raf);
    raf = (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : setTimeout)(() => {
      raf = 0;
      centerCaret(inst);
    });
  };
  ed.on('selectionUpdate', onMove);
  ed.on('update', onMove);

  const api = {
    isFocus: () => !!storage.focus,
    isTypewriter: () => !!storage.typewriter,
    setFocus(on) { storage.focus = !!on; apply(); },
    setTypewriter(on) { storage.typewriter = !!on; apply(); if (storage.typewriter) centerCaret(inst); },
    toggleFocus() {
      storage.focus = !storage.focus;
      apply();
      toast(storage.focus ? '已开启专注模式 (F8 关闭)' : '已关闭专注模式');
    },
    toggleTypewriter() {
      storage.typewriter = !storage.typewriter;
      apply();
      if (storage.typewriter) centerCaret(inst);
      toast(storage.typewriter ? '已开启打字机居中 (F9 关闭)' : '已关闭打字机居中');
    }
  };
  inst.writingApi = api;

  const onKey = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.key === 'F8') { e.preventDefault(); api.toggleFocus(); }
    else if (e.key === 'F9') { e.preventDefault(); api.toggleTypewriter(); }
  };
  inst.wrapper.addEventListener('keydown', onKey);

  const cleanup = () => {
    ed.off('selectionUpdate', onMove);
    ed.off('update', onMove);
    inst.wrapper.removeEventListener('keydown', onKey);
    if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
  };
  inst._writingCleanup = cleanup;
  return cleanup;
}
