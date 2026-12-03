/**
 * 表格可视化网格选择器(v1.5.0,Word / 语雀 / 飞书同款):
 * - 10×10 悬停网格实时高亮维度("3 × 5 表格")
 * - 键盘方向键选择、回车确认、Esc 关闭
 * - 底部提供「首行为标题行」开关与自定义行列输入(最大 30×15)
 */
import { h, popover, closePopover, toast } from './dom.js';

const GRID_ROWS = 10;
const GRID_COLS = 10;

export function openTableGrid(anchor, inst) {
  const ed = inst.editor;
  let selR = 3, selC = 3;
  let withHeader = true;

  const label = h('div', { class: 'lry-tgrid-label' }, '3 × 3 表格');
  const cells = [];
  const grid = h('div', {
    class: 'lry-tgrid-cells',
    role: 'grid',
    tabindex: '0',
    'aria-label': '选择表格行列数'
  });

  const paint = (r, c) => {
    selR = Math.max(1, Math.min(GRID_ROWS, r));
    selC = Math.max(1, Math.min(GRID_COLS, c));
    label.textContent = selR + ' × ' + selC + ' 表格';
    rIn.value = String(selR);
    cIn.value = String(selC);
    for (let i = 0; i < cells.length; i++) {
      const it = cells[i];
      it.el.classList.toggle('on', it.r <= selR && it.c <= selC);
    }
  };

  const commit = (rows, cols) => {
    const r = Math.max(1, Math.min(30, parseInt(rows, 10) || 0));
    const c = Math.max(1, Math.min(15, parseInt(cols, 10) || 0));
    if (!r || !c) { toast('请填写有效的行列数', 'error'); return; }
    closePopover();
    ed.chain().focus().insertTable({ rows: r, cols: c, withHeaderRow: withHeader }).run();
  };

  for (let r = 1; r <= GRID_ROWS; r++) {
    for (let c = 1; c <= GRID_COLS; c++) {
      const cell = h('button', {
        type: 'button',
        class: 'lry-tgrid-cell',
        tabindex: '-1',
        'aria-label': r + ' 行 ' + c + ' 列',
        onmouseenter: () => paint(r, c),
        onmousedown: (e) => e.preventDefault(),
        onclick: () => commit(r, c)
      });
      cells.push({ r, c, el: cell });
      grid.appendChild(cell);
    }
  }

  grid.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); paint(selR, selC + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); paint(selR, selC - 1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); paint(selR + 1, selC); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); paint(selR - 1, selC); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); commit(selR, selC); }
  });

  const headChk = h('input', { type: 'checkbox', checked: true });
  headChk.addEventListener('change', () => { withHeader = !!headChk.checked; });

  const rIn = h('input', { type: 'number', class: 'lry-input lry-tgrid-num', min: '1', max: '30', value: '3', 'aria-label': '行数' });
  const cIn = h('input', { type: 'number', class: 'lry-input lry-tgrid-num', min: '1', max: '15', value: '3', 'aria-label': '列数' });
  const onNumKey = (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(rIn.value, cIn.value); } };
  rIn.addEventListener('keydown', onNumKey);
  cIn.addEventListener('keydown', onNumKey);

  const customRow = h('div', { class: 'lry-tgrid-custom' },
    rIn, h('span', { class: 'lry-tgrid-x' }, '×'), cIn,
    h('button', { type: 'button', class: 'lry-btn lry-btn-primary', onclick: () => commit(rIn.value, cIn.value) }, '插入')
  );

  const box = h('div', { class: 'lry-tgrid' },
    label,
    grid,
    h('label', { class: 'lry-tgrid-hdr' }, headChk, h('span', null, '首行为表头')),
    customRow
  );

  paint(3, 3);
  popover(anchor, box, { className: 'lry-tgrid-pop' });
  setTimeout(() => { try { grid.focus(); } catch (e) { /* ignore */ } }, 30);
}
