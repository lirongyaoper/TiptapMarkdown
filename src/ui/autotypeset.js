/**
 * 自动排版(2026-11-23 v1.2.0 补全;v1.6.0 升级盘古中英文空格/智能中文标点/图片居中)。
 *
 * 本模块把排版规则做成纯函数 typesetDoc(在给定事务上追加步骤,一步撤销),
 * 供「立即执行」与粘贴后自动应用共用。
 *
 * 规则(均不触碰代码块与行内代码——代码块/代码片段内缩进与符号是代码语义):
 * - emptyParas    删除空段落:无内容或仅空白字符的段落整段删除
 * - mergeBlank    合并连续空行:同级相邻的空段落只留第一个,其余删除
 * - trimSpaces    清除行首尾空格:段落首/尾文本节点两端的空格、制表符、全角空格、nbsp
 * - panguSpace    中英文/数字自动加空格(盘古之白),支持跨行内格式边界,跳过代码与链接 URL
 * - cnPunctuation 中文语境半角标点(,!?;: 与含中文的圆括号)规范为全角,避开小数点/时间/URL
 * - centerImages  独立图片一键居中(清除左/右浮动)
 *
 * @param {Transaction} tr
 * @param {object} opts
 * @param {{from:number,to:number}|null} range
 * @returns {{removed:number, merged:number, trimmed:number, spaced:number, punct:number, centered:number}|null}
 */
const WS_ONLY = /^[ \t\u00a0\u3000\ufeff]*$/;
const LEAD = /^[ \t\u00a0\u3000\ufeff]+/;
const TRAIL = /[ \t\u00a0\u3000\ufeff]+$/;
const ITEM_TYPES = ['listItem', 'taskItem'];

const CJK = '[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]';
const RE_CJK_LATIN = new RegExp('(' + CJK + ')([A-Za-z0-9])', 'g');
const RE_LATIN_CJK = new RegExp('([A-Za-z0-9])(' + CJK + ')', 'g');
const RE_PCT_CJK = new RegExp('(\\d%)(' + CJK + ')', 'g');
const RE_CJK_END = new RegExp(CJK + '$');
const RE_CJK_START = new RegExp('^' + CJK);
const RE_LATIN_END = /[A-Za-z0-9]$/;
const RE_LATIN_START = /^[A-Za-z0-9]/;
const RE_URL_LIKE = /^(?:https?:\/\/|www\.|mailto:)/i;
const CN_PUNCT_MAP = { ',': '，', '!': '！', '?': '？', ';': '；', ':': '：' };
const RE_CN_PUNCT = new RegExp('(' + CJK + '|[）)】》」”])([,!?;:])(?![/\\\\])', 'g');
const RE_CN_PAREN = new RegExp('(' + CJK + ')\\(([^()\\n]*' + CJK + '[^()\\n]*)\\)', 'g');

/** 盘古之白:中英文与数字间自动补半角空格 */
export function panguText(text) {
  if (!text) return text;
  return text
    .replace(RE_CJK_LATIN, '$1 $2')
    .replace(RE_LATIN_CJK, '$1 $2')
    .replace(RE_PCT_CJK, '$1 $2');
}

/** 中文语境半角标点规范为全角(避开 URL / 小数点 / 时间) */
export function fixCnPunctuation(text) {
  if (!text) return text;
  return text
    .replace(RE_CN_PAREN, '$1（$2）')
    .replace(RE_CN_PUNCT, (_, ch, p) => ch + (CN_PUNCT_MAP[p] || p));
}

function isProtectedTextNode(node) {
  if (!node.isText || !node.text) return true;
  const marks = node.marks || [];
  if (marks.some((m) => m.type.name === 'code')) return true;
  if (marks.some((m) => m.type.name === 'link') && RE_URL_LIKE.test(node.text.trim())) return true;
  return false;
}

function isBlank(p) {
  let blank = true;
  p.forEach((c) => { if (!c.isText || !WS_ONLY.test(c.text || '')) blank = false; });
  return blank;
}

/* 收集全部段落;prevBlank = 同级紧邻的前一个空段落(空行连续性只看同级相邻兄弟)。
   inRange(pos, end):段落区间与给定区间有重叠即算在内——粘贴的首个段落会与光标所在
   段落合并,合并后的段落起点在事务改动区间之外,按"起点落在区间内"判会漏掉它 */
function collect(parent, parentPos, inRange, out) {
  let lastBlank = null;
  parent.forEach((child, offset, index) => {
    const at = parentPos + offset;
    const isPara = child.type.name === 'paragraph';
    const inside = isPara && inRange(at, at + child.nodeSize);
    if (!isPara || !inside) lastBlank = null;
    if (inside) {
      const p = { pos: at, node: child, parent, index, blank: isBlank(child), prevBlank: null };
      if (p.blank) { p.prevBlank = lastBlank; lastBlank = p; }
      out.push(p);
    } else if (child.content.size) {
      collect(child, parentPos + offset + 1, inRange, out);
    }
  });
}

export function typesetDoc(tr, opts, range) {
  const o = opts || {};
  const doc = tr.doc;
  const inRange = range ? (pos, end) => end > range.from && pos < range.to : () => true;
  const paras = [];
  /* 文档内容区起点位置为 0:其直接子节点位置 = offset */
  collect(doc, 0, inRange, paras);

  const planned = new Map(); /* parent → 已计划删除的子节点数 */
  const ops = []; /* { from, to }:待删除区间(段落整段 / 段内空白) */
  const stats = { removed: 0, merged: 0, trimmed: 0, spaced: 0, punct: 0, centered: 0 };
  const clear = (p) => ops.push({ from: p.pos + 1, to: p.pos + 1 + p.node.content.size });
  const drop = (p) => {
    const isItemFirst = ITEM_TYPES.indexOf(p.parent.type.name) >= 0 && p.index === 0;
    const already = planned.get(p.parent) || 0;
    /* 必需子节点与"父节点仅剩这一块"的情况不能删,退化为清空 */
    if (!isItemFirst && p.parent.childCount - already > 1) {
      ops.push({ from: p.pos, to: p.pos + p.node.nodeSize });
      planned.set(p.parent, already + 1);
    } else if (p.node.content.size) clear(p);
    p.gone = true;
  };

  if (o.emptyParas) {
    paras.filter((p) => p.blank).forEach((p) => { drop(p); stats.removed++; });
  } else if (o.mergeBlank) {
    paras.forEach((p) => {
      if (!p.blank) return;
      if (p.prevBlank) { drop(p); stats.merged++; }
      else if (p.node.content.size) clear(p); /* 保留的那个空行清掉空白字符 */
    });
  }

  if (o.trimSpaces) {
    paras.forEach((p) => {
      if (p.gone) return;
      const node = p.node;
      const first = node.firstChild;
      const last = node.lastChild;
      if (!first) return;
      const start = p.pos + 1;
      const end = start + node.content.size;
      const lead = first.isText ? LEAD.exec(first.text || '') : null;
      const tail = last && last.isText ? TRAIL.exec(last.text || '') : null;
      if (first === last && first.isText) {
        if (lead && tail && lead[0].length + tail[0].length >= first.text.length) {
          /* 整段皆空白:清空(保持空段落语义,不留空文本节点) */
          ops.push({ from: start, to: end });
          return;
        }
      }
      if (tail && tail[0].length) { ops.push({ from: end - tail[0].length, to: end }); stats.trimmed++; }
      if (lead && lead[0].length) { ops.push({ from: start, to: start + lead[0].length }); stats.trimmed++; }
    });
  }

  if (ops.length) {
    /* 从后往前应用:前面的位置不受影响;被前一个(更靠后的)区间包含的子区间跳过 */
    ops.sort((a, b) => b.from - a.from);
    let coveredFrom = Infinity;
    ops.forEach(({ from, to }) => {
      if (to > coveredFrom) return;
      tr.delete(from, to);
      coveredFrom = from;
    });
  }

  /* 映射后续范围(删除段落/空白后坐标已变化) */
  const liveRange = range ? { from: tr.mapping.map(range.from, -1), to: tr.mapping.map(range.to, 1) } : null;
  const inLive = liveRange ? (pos, end) => end > liveRange.from && pos < liveRange.to : () => true;

  /* 盘古中英文空格 + 中文标点规范(跳过代码块、行内代码与链接 URL;保持原有行内格式) */
  if (o.panguSpace || o.cnPunctuation) {
    const edits = []; /* { from, to, text, marks } */
    tr.doc.descendants((node, pos) => {
      if (node.type.spec.code === true) return false;
      if (node.type.name !== 'paragraph' && node.type.name !== 'heading') return true;
      if (!inLive(pos, pos + node.nodeSize)) return false;
      const children = [];
      node.forEach((child, off) => { children.push({ child, at: pos + 1 + off }); });
      children.forEach(({ child, at }, i) => {
        if (isProtectedTextNode(child)) return;
        let next = child.text;
        if (o.panguSpace) {
          const s = panguText(next);
          if (s !== next) { stats.spaced++; next = s; }
        }
        if (o.cnPunctuation) {
          const s = fixCnPunctuation(next);
          if (s !== next) { stats.punct++; next = s; }
        }
        if (next !== child.text) {
          edits.push({ from: at, to: at + child.nodeSize, text: next, marks: child.marks });
        }
        /* 跨行内格式边界补空格(如 中文<strong>Vue</strong> → 中文 <strong>Vue</strong>) */
        if (o.panguSpace && i + 1 < children.length) {
          const right = children[i + 1].child;
          if (!isProtectedTextNode(right)) {
            const leftTail = next;
            const rightHead = right.text;
            const needGap = (RE_CJK_END.test(leftTail) && RE_LATIN_START.test(rightHead))
              || (RE_LATIN_END.test(leftTail) && RE_CJK_START.test(rightHead));
            if (needGap) {
              /* 边界空格优先取 mark 更少的一侧(并剥除 link),避免把空格卷进 <strong>/<a> 内 */
              const boundary = at + child.nodeSize;
              const lm = (child.marks || []).filter((m) => m.type.name !== 'link');
              const rm = (right.marks || []).filter((m) => m.type.name !== 'link');
              const gapMarks = rm.length < lm.length ? rm : lm;
              edits.push({ from: boundary, to: boundary, text: ' ', marks: gapMarks });
              stats.spaced++;
            }
          }
        }
      });
      return false;
    });
    /* 逆序应用(同位置插入先于替换,避免越界) */
    edits.sort((a, b) => (b.from - a.from) || (b.to - a.to));
    const schema = tr.doc.type.schema;
    edits.forEach((ed) => {
      tr.replaceWith(ed.from, ed.to, schema.text(ed.text, ed.marks));
    });
  }

  /* 独立图片一键居中 */
  if (o.centerImages) {
    tr.doc.descendants((node, pos) => {
      if (node.type.name !== 'image') return true;
      if (!inLive(pos, pos + node.nodeSize)) return false;
      if (node.attrs.center && !node.attrs.float) return false;
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, center: true, float: null });
      stats.centered++;
      return false;
    });
  }

  return tr.docChanged ? stats : null;
}

export const TYPESET_DEFAULTS = {
  emptyParas: true,
  trimSpaces: true,
  mergeBlank: true,
  panguSpace: true,
  cnPunctuation: false,
  centerImages: false,
  paste: false
};
