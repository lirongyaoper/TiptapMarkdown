/**
 * 自动大纲面板 + 标题级折叠(2026-11-15,语雀式):
 * - 状态栏「大纲」开关:右侧浮动面板,实时提取 h1-h6 层级,点击定位
 * - 标题折叠:heading 节点装饰折叠柄(NodeDecoration),点击收起该标题到
 *   下一个同级/更高级标题之间的全部块(视觉折叠,不动文档数据)
 */
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { Extension } from '@tiptap/core';

const foldKey = new PluginKey('lryHeadingFold');

/** 根据光标位置反查当前所属章节标题的文档位置(最后一个 pos <= selPos 的 heading;无则 -1) */
export function activeHeadingPos(doc, selPos) {
  let hit = -1;
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading' && pos <= selPos) hit = pos;
  });
  return hit;
}

export const OutlinePanel = Extension.create({
  name: 'lryOutlinePanel',

  addProseMirrorPlugins() {
    const editor = this.editor;
    /* 折叠集合:posSet(标题 pos → true) */
    let folded = new Set();
    /* 面板同步:声明必须放在 return 之前——放在 return 之后会因不可达被压缩器删掉声明,
       真实浏览器里每次事务都抛 ReferenceError(jsdom 非严格模式下会静默创建全局变量而掩盖问题) */
    let lastSig = null;
    function syncPanel(force) {
      if (!editor.storage.__outlinePanelEl) { lastSig = null; return; }
      const list = editor.storage.__outlinePanelEl.querySelector('.lry-outline-list');
      if (!list) return;
      const f = (foldKey.getState(editor.state) || { folded: new Set() }).folded;
      const rows = [];
      let sig = '';
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name !== 'heading') return;
        const lv = node.attrs.level || 1;
        const txt = node.textContent || ('H' + lv);
        const isFolded = f.has(pos);
        rows.push({ pos, lv, txt, isFolded });
        sig += pos + ':' + lv + ':' + (isFolded ? '1' : '0') + ':' + txt + '\n';
      });
      if (!force && sig === lastSig) {
        syncActiveHeading();
        return;
      }
      lastSig = sig;
      list.innerHTML = '';
      rows.forEach(({ pos, lv, txt, isFolded }) => {
        const row = document.createElement('div');
        row.className = 'lry-outline-row lry-outline-l' + lv;
        row.dataset.pos = String(pos);
        const arrow = document.createElement('button');
        arrow.type = 'button';
        arrow.className = 'lry-outline-arrow' + (isFolded ? ' lry-outline-arrow-folded' : '');
        arrow.setAttribute('aria-label', isFolded ? '展开该节' : '折叠该节');
        arrow.setAttribute('aria-expanded', isFolded ? 'false' : 'true');
        arrow.textContent = isFolded ? '▶' : '▼';
        const toggle = (e) => {
          e.preventDefault();
          e.stopPropagation();
          editor.view.dispatch(editor.state.tr.setMeta(foldKey, { toggle: pos }));
        };
        arrow.addEventListener('click', toggle);

        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'lry-outline-item';
        item.textContent = txt;
        item.addEventListener('click', (e) => {
          e.preventDefault();
          editor.chain().focus().setTextSelection(pos + 1).scrollIntoView().run();
        });
        row.appendChild(arrow);
        row.appendChild(item);
        list.appendChild(row);
      });
      if (!rows.length) {
        list.innerHTML = '<div class="lry-outline-empty">文档暂无标题(输入 # 空格 创建)</div>';
      }
      syncActiveHeading();
    }
    let lastActivePos = null;
    function syncActiveHeading() {
      if (!editor.storage.__outlinePanelEl) return;
      const list = editor.storage.__outlinePanelEl.querySelector('.lry-outline-list');
      if (!list) return;
      const hit = activeHeadingPos(editor.state.doc, editor.state.selection.from);
      if (hit === lastActivePos && list.querySelector('.lry-outline-active')) return;
      lastActivePos = hit;
      let activeRow = null;
      list.querySelectorAll('.lry-outline-row').forEach((r) => {
        const on = hit >= 0 && Number(r.dataset.pos) === hit;
        r.classList.toggle('lry-outline-active', on);
        if (on) { r.setAttribute('aria-current', 'location'); activeRow = r; }
        else r.removeAttribute('aria-current');
      });
      if (activeRow && activeRow.scrollIntoView) {
        try { activeRow.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
      }
    }
    return [
      new Plugin({
        key: foldKey,
        state: {
          init() { return { folded: new Set() }; },
          apply(tr, value) {
            const meta = tr.getMeta(foldKey);
            if (meta && meta.toggle !== undefined) {
              const s = new Set(value.folded);
              if (s.has(meta.toggle)) s.delete(meta.toggle);
              else s.add(meta.toggle);
              folded = s;
              return { folded: s };
            }
            if (meta && meta.clear) { folded = new Set(); return { folded: new Set() }; }
            /* 文档变化:用 tr.mapping 映射原标题位置,并用 nodeAt(m) 确认该位置仍是标题
               (旧实现用 $m.parent.type 判定,但 pos 在顶层块前,$m.parent 恒为 doc → 一编辑全展开) */
            if (tr.docChanged && value.folded.size) {
              const s = new Set();
              const max = tr.doc.content.size;
              value.folded.forEach((p) => {
                const m = tr.mapping.map(p, -1);
                if (m >= 0 && m < max) {
                  const n = tr.doc.nodeAt(m);
                  if (n && n.type.name === 'heading') s.add(m);
                }
              });
              folded = s;
              return { folded: s };
            }
            folded = value.folded;
            return value;
          }
        },
        props: {
          decorations(state) {
            const { folded: f } = foldKey.getState(state) || { folded: new Set() };
            if (!f.size) return DecorationSet.empty;
            const decos = [];
            state.doc.forEach((node, pos) => {
              if (node.type.name !== 'heading') return;
              if (!f.has(pos)) return;
              decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'lry-heading lry-heading-folded' }));
              /* 视觉折叠:隐藏该标题到下一个同级/更高级标题之间的全部块 */
              const lv = node.attrs.level || 1;
              let p = pos + node.nodeSize;
              let stop = false;
              state.doc.forEach((sib, sp) => {
                if (stop || sp < p) return;
                if (sib.type.name === 'heading' && (sib.attrs.level || 1) <= lv) { stop = true; return; }
                decos.push(Decoration.node(sp, sp + sib.nodeSize, { class: 'lry-node-hidden' }));
              });
            });
            return DecorationSet.create(state.doc, decos);
          }
        },
        view() {
          return {
            update() { syncPanel(); }
          };
        }
      })
    ];

  }
});

/** 面板装配:create 后由 index.js 调;返回清理函数 */
export function mountOutlinePanel(inst) {
  const wrap = inst.wrapper;
  const st = wrap.querySelector('.lry-statusbar');
  if (!st) return () => {};

  const panel = document.createElement('div');
  panel.className = 'lry-outline-panel';
  panel.innerHTML = '<div class="lry-outline-head"><span>大纲</span><span class="lry-outline-tip">点击跳转/箭头折叠</span><button type="button" class="lry-outline-close" aria-label="关闭大纲" title="关闭大纲">×</button></div><div class="lry-outline-list"></div>';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'lry-status-btn';
  btn.textContent = '大纲';
  const KEY = 'lry-editor-outline-on';
  let on = false;
  try { on = localStorage.getItem(KEY) === '1'; } catch (e) { on = false; }
  const apply = () => {
    panel.classList.toggle('lry-outline-on', on);
    btn.classList.toggle('lry-status-btn-active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    inst.editor.storage.__outlinePanelEl = on ? panel : null;
    if (on) inst.editor.view.dispatch(inst.editor.state.tr.setMeta('noop', 1)); /* 触发同步 */
  };
  const setOpen = (next) => {
    on = !!next;
    try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) { /* ignore */ }
    apply();
  };
  btn.addEventListener('click', () => setOpen(!on));
  const closeBtn = panel.querySelector('.lry-outline-close');
  if (closeBtn) closeBtn.addEventListener('click', () => setOpen(false));
  st.prepend(btn);
  wrap.appendChild(panel);
  apply();

  const cleanup = () => {
    btn.remove();
    panel.remove();
    inst.editor.storage.__outlinePanelEl = null;
  };
  inst._outlineCleanup = cleanup; /* destroy() 统一调用 */
  return cleanup;
}
