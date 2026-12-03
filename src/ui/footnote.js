/**
 * 脚注交互(v1.5.0):
 * 沿用既有 DOM 契约(sup.lry-fn / div.lry-footnotes > p.lry-fn-def > sup.lry-fn-label),
 * 补齐富文本侧插入、引用↔定义互跳、删除并自动重排编号。
 */
import { TextSelection } from '@tiptap/pm/state';

/** 计算下一个可用脚注编号(扫描全文引用与定义取最大 + 1) */
export function nextFootnoteNumber(doc) {
  let max = 0;
  doc.descendants((node) => {
    if (node.type.name === 'lryFnSup' || node.type.name === 'lryFnLabel') {
      const n = parseInt(node.attrs.n, 10) || 0;
      if (n > max) max = n;
    }
  });
  return max + 1;
}

/** 查找已有脚注容器(div.lry-footnotes)位置 */
export function findFootnotesBox(doc) {
  let found = null;
  doc.forEach((node, offset) => {
    if (node.type.name === 'lryFootnotes') found = { pos: offset, node };
  });
  return found;
}

/** 查找编号为 n 的脚注定义段落位置 */
export function findFootnoteDefPos(doc, n) {
  let hit = null;
  doc.descendants((node, pos) => {
    if (hit !== null) return false;
    if (node.type.name === 'paragraph' && node.attrs.cls && /\blry-fn-def\b/.test(node.attrs.cls)) {
      let matched = false;
      node.forEach((c) => {
        if (c.type.name === 'lryFnLabel' && parseInt(c.attrs.n, 10) === n) matched = true;
      });
      if (matched) { hit = pos; return false; }
    }
    return true;
  });
  return hit;
}

/** 查找编号为 n 的首个脚注引用位置 */
export function findFootnoteRefPos(doc, n) {
  let hit = null;
  doc.descendants((node, pos) => {
    if (hit !== null) return false;
    if (node.type.name === 'lryFnSup' && parseInt(node.attrs.n, 10) === n) {
      hit = pos;
      return false;
    }
    return true;
  });
  return hit;
}

/** 光标处插入脚注引用,并在文末脚注区追加定义行、将光标落入定义行写内容(单事务可一次撤销) */
export function insertFootnote(ed, initialText) {
  const { state } = ed;
  const schema = state.schema;
  if (!schema.nodes.lryFnSup || !schema.nodes.lryFnLabel || !schema.nodes.lryFootnotes) return false;
  const n = nextFootnoteNumber(state.doc);
  const tr = state.tr;
  const sup = schema.nodes.lryFnSup.create({ n });
  const from = state.selection.to;
  tr.insert(from, sup);

  const defContent = [schema.nodes.lryFnLabel.create({ n }), schema.text(' ' + (initialText || ''))];
  const defPara = schema.nodes.paragraph.create({ cls: 'lry-fn-def' }, defContent);
  const box = findFootnotesBox(tr.doc);
  let caretPos;
  if (box) {
    const insertAt = box.pos + box.node.nodeSize - 1;
    tr.insert(insertAt, defPara);
    caretPos = insertAt + defPara.nodeSize - 1;
  } else {
    const fnBox = schema.nodes.lryFootnotes.create(null, [defPara]);
    const end = tr.doc.content.size;
    tr.insert(end, fnBox);
    caretPos = end + fnBox.nodeSize - 2;
  }
  tr.setSelection(TextSelection.near(tr.doc.resolve(caretPos))).scrollIntoView();
  ed.view.dispatch(tr);
  ed.view.focus();
  return n;
}

/** 从引用跳到定义(或从定义跳回引用) */
export function jumpToFootnoteDef(ed, n) {
  const pos = findFootnoteDefPos(ed.state.doc, n);
  if (pos === null) return false;
  const node = ed.state.doc.nodeAt(pos);
  const target = pos + (node ? node.nodeSize - 1 : 1);
  ed.view.dispatch(ed.state.tr.setSelection(TextSelection.near(ed.state.doc.resolve(target))).scrollIntoView());
  ed.view.focus();
  return true;
}

export function jumpToFootnoteRef(ed, n) {
  const pos = findFootnoteRefPos(ed.state.doc, n);
  if (pos === null) return false;
  ed.view.dispatch(ed.state.tr.setSelection(TextSelection.near(ed.state.doc.resolve(pos + 1))).scrollIntoView());
  ed.view.focus();
  return true;
}

/** 删除编号为 n 的脚注(引用与定义一并删除,空脚注容器自动清除),并将其余脚注按出现顺序重排 1..K */
export function removeFootnoteAndRenumber(ed, n) {
  const target = parseInt(n, 10);
  if (!target) return false;
  const tr = ed.state.tr;
  const drops = [];
  tr.doc.descendants((node, pos) => {
    if (node.type.name === 'lryFnSup' && parseInt(node.attrs.n, 10) === target) {
      drops.push({ from: pos, to: pos + node.nodeSize });
      return false;
    }
    if (node.type.name === 'paragraph' && node.attrs.cls && /\blry-fn-def\b/.test(node.attrs.cls)) {
      let matched = false;
      node.forEach((c) => {
        if (c.type.name === 'lryFnLabel' && parseInt(c.attrs.n, 10) === target) matched = true;
      });
      if (matched) {
        drops.push({ from: pos, to: pos + node.nodeSize });
        return false;
      }
    }
    return true;
  });
  if (!drops.length) return false;
  /* 若整盒仅剩这一条定义,直接删掉整个 div.lry-footnotes 容器 */
  const box = findFootnotesBox(tr.doc);
  if (box && box.node.childCount === 1) {
    const onlyDef = box.pos + 1;
    const idx = drops.findIndex((d) => d.from === onlyDef);
    if (idx >= 0) drops[idx] = { from: box.pos, to: box.pos + box.node.nodeSize };
  }
  drops.sort((a, b) => b.from - a.from);
  drops.forEach((d) => tr.delete(d.from, d.to));

  /* 重排剩余编号:按正文引用顺序(未被引用的定义顺延排后)映射旧号 → 新号 */
  const map = new Map();
  let seq = 0;
  const assign = (oldN) => {
    if (!map.has(oldN)) map.set(oldN, ++seq);
    return map.get(oldN);
  };
  tr.doc.descendants((node) => {
    if (node.type.name === 'lryFnSup') assign(parseInt(node.attrs.n, 10) || 1);
  });
  tr.doc.descendants((node) => {
    if (node.type.name === 'lryFnLabel') assign(parseInt(node.attrs.n, 10) || 1);
  });
  const updates = [];
  tr.doc.descendants((node, pos) => {
    if (node.type.name === 'lryFnSup' || node.type.name === 'lryFnLabel') {
      const oldN = parseInt(node.attrs.n, 10) || 1;
      const newN = map.get(oldN);
      if (newN && newN !== oldN) updates.push({ pos, attrs: { ...node.attrs, n: newN } });
    }
  });
  updates.forEach((u) => tr.setNodeMarkup(u.pos, undefined, u.attrs));
  ed.view.dispatch(tr);
  return true;
}

/** 探测当前选区是否在脚注引用(NodeSelection 或紧邻 sup.lry-fn)或脚注定义行内 */
export function footnoteContextAt(state) {
  const { selection } = state;
  if (selection.node && selection.node.type.name === 'lryFnSup') {
    return { kind: 'ref', n: parseInt(selection.node.attrs.n, 10) || 1, pos: selection.from };
  }
  const $from = selection.$from;
  if ($from.parent.type.name === 'paragraph' && $from.parent.attrs.cls && /\blry-fn-def\b/.test($from.parent.attrs.cls)) {
    let n = null;
    $from.parent.forEach((c) => { if (n === null && c.type.name === 'lryFnLabel') n = parseInt(c.attrs.n, 10) || 1; });
    if (n !== null) return { kind: 'def', n, pos: $from.before($from.depth) };
  }
  return null;
}
