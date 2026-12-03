/**
 * 自动保存与多版本历史快照(2026-11-15;v1.5.0 升级 5 版本快照):
 * - 变更后防抖 2s 写 localStorage 最新草稿(键含路径+字段名)
 * - 历史快照:最多保留 5 个版本,总量约 2MB 上限(超出丢最旧);
 *   触发条件:内容字数变动 ≥ 200 字,或距上一快照 ≥ 10 分钟且内容有变化
 * - 再次进入:有最新草稿且与初始内容不同 → 顶部恢复条(恢复/放弃)
 * - 状态栏「历史版本」按钮:查看/预览/恢复/删除快照(恢复前自动备份当前内容,可回退)
 * - readonly 态不装配;表单提交清空工作草稿;销毁时解绑 submit 监听
 */
import { h, dialog, toast } from './dom.js';

export const SNAP_MAX_COUNT = 5;
export const SNAP_MAX_BYTES = 2 * 1024 * 1024;
export const SNAP_CHAR_DELTA = 200;
export const SNAP_INTERVAL_MS = 10 * 60 * 1000;

/** 纯函数:是否应该记录一个新版本快照 */
export function shouldTakeSnapshot(lastSnap, html, textLen, now) {
  if (!html || !String(html).replace(/<[^>]+>/g, '').trim()) return false;
  if (!lastSnap) return true;
  if (lastSnap.html === html) return false;
  const charDiff = Math.abs((textLen || 0) - (lastSnap.len || 0));
  if (charDiff >= SNAP_CHAR_DELTA) return true;
  if ((now - (lastSnap.time || 0)) >= SNAP_INTERVAL_MS) return true;
  return false;
}

/** 纯函数:按最大条数与最大字节预算裁剪快照列表(数组按时间新→旧排列) */
export function pruneSnapshots(list, maxCount, maxBytes) {
  const cap = maxCount || SNAP_MAX_COUNT;
  const budget = maxBytes || SNAP_MAX_BYTES;
  const out = Array.isArray(list) ? list.slice(0, cap) : [];
  while (out.length > 1) {
    let bytes = 0;
    try { bytes = JSON.stringify(out).length * 2; } catch (e) { bytes = 0; }
    if (bytes <= budget) break;
    out.pop();
  }
  return out;
}

function fmtTime(ts) {
  const d = new Date(ts);
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) { return fallback; }
}

function writeJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
    return true;
  } catch (e) { return false; }
}

export function mountAutosave(inst) {
  if (inst.options.readonly === true) return;
  const baseKey = 'lry-autosave-' + location.pathname + '-' + (inst.textarea.name || 'content');
  const snapKey = baseKey + '-snaps';
  let timer = null;
  const initialHtml = inst.editor.getHTML();

  const loadSnaps = () => {
    const arr = readJson(snapKey, []);
    return Array.isArray(arr) ? arr : [];
  };
  const saveSnaps = (arr) => {
    const pruned = pruneSnapshots(arr, SNAP_MAX_COUNT, SNAP_MAX_BYTES);
    /* 超配额时逐条丢最旧版本重试 */
    while (pruned.length && !writeJson(snapKey, pruned)) pruned.pop();
    if (!pruned.length) { try { localStorage.removeItem(snapKey); } catch (e) { /* ignore */ } }
    return pruned;
  };
  const pushSnap = (html, len, note) => {
    const list = loadSnaps();
    list.unshift({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 6), html, len, time: Date.now(), note: note || '' });
    return saveSnaps(list);
  };

  const save = () => {
    const html = inst.editor.getHTML();
    const len = inst.editor.getText().replace(/\s+/g, '').length;
    writeJson(baseKey, { html, time: Date.now() });
    const list = loadSnaps();
    if (shouldTakeSnapshot(list[0] || null, html, len, Date.now())) {
      pushSnap(html, len, '');
      syncHistBtn();
    }
  };
  const onUpdate = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(save, 2000);
  };
  inst.editor.on('update', onUpdate);

  /* 恢复条 */
  const saved = readJson(baseKey, null);
  if (saved && saved.html && saved.html !== initialHtml) {
    const bar = document.createElement('div');
    bar.className = 'lry-autosave-bar';
    const mins = Math.max(1, Math.round((Date.now() - saved.time) / 60000));
    bar.innerHTML = '<span>检测到 ' + mins + ' 分钟前自动保存的未提交内容</span>';
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'lry-btn lry-btn-primary';
    restore.textContent = '恢复';
    restore.addEventListener('click', () => {
      const cur = inst.editor.getHTML();
      if (cur !== saved.html) pushSnap(cur, inst.editor.getText().replace(/\s+/g, '').length, '恢复前自动备份');
      inst.setContent(saved.html);
      bar.remove();
      syncHistBtn();
    });
    const drop = document.createElement('button');
    drop.type = 'button';
    drop.className = 'lry-btn';
    drop.textContent = '放弃';
    drop.addEventListener('click', () => {
      try { localStorage.removeItem(baseKey); } catch (e) { /* ignore */ }
      bar.remove();
    });
    bar.appendChild(restore);
    bar.appendChild(drop);
    inst.wrapper.prepend(bar);
  }

  /* 状态栏「历史版本」入口 */
  let histBtn = null;
  const st = inst.wrapper.querySelector('.lry-statusbar');
  const syncHistBtn = () => {
    if (!histBtn) return;
    const n = loadSnaps().length;
    histBtn.textContent = n ? ('历史版本(' + n + ')') : '历史版本';
  };
  const openHistoryDialog = () => {
    const container = h('div', { class: 'lry-snap-box' });
    const draw = () => {
      container.textContent = '';
      const list = loadSnaps();
      const topAct = h('div', { class: 'lry-snap-top' },
        h('span', { class: 'lry-tip' }, '自动保留最近 ' + SNAP_MAX_COUNT + ' 份本地快照(每变化 200 字或满 10 分钟记录一次)'),
        h('button', {
          type: 'button', class: 'lry-btn',
          onclick: () => {
            const html = inst.editor.getHTML();
            const len = inst.editor.getText().replace(/\s+/g, '').length;
            pushSnap(html, len, '手动保存');
            toast('已保存当前快照', 'success');
            syncHistBtn();
            render();
          }
        }, '立即保存一版')
      );
      container.appendChild(topAct);
      if (!list.length) {
        container.appendChild(h('div', { class: 'lry-snap-empty' }, '暂无本地历史快照'));
        return;
      }
      const ul = h('div', { class: 'lry-snap-list' });
      list.forEach((snap, idx) => {
        const preview = h('div', { class: 'lry-snap-preview', hidden: true });
        const row = h('div', { class: 'lry-snap-item' },
          h('div', { class: 'lry-snap-meta' },
            h('strong', null, fmtTime(snap.time)),
            h('span', { class: 'lry-snap-len' }, (snap.len || 0) + ' 字'),
            snap.note ? h('span', { class: 'lry-snap-tag' }, snap.note) : null
          ),
          h('div', { class: 'lry-snap-acts' },
            h('button', {
              type: 'button', class: 'lry-btn',
              onclick: () => {
                preview.hidden = !preview.hidden;
                if (!preview.hidden && !preview.dataset.filled) {
                  preview.dataset.filled = '1';
                  const txt = snap.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                  preview.textContent = txt.slice(0, 260) + (txt.length > 260 ? '…' : '') || '(空文档)';
                }
              }
            }, '预览'),
            h('button', {
              type: 'button', class: 'lry-btn lry-btn-primary',
              onclick: () => {
                const cur = inst.editor.getHTML();
                if (cur !== snap.html) {
                  pushSnap(cur, inst.editor.getText().replace(/\s+/g, '').length, '恢复前自动备份');
                }
                inst.setContent(snap.html);
                toast('已恢复该版本(恢复前内容已自动备份)', 'success');
                syncHistBtn();
                dlgApi.close();
              }
            }, '恢复'),
            h('button', {
              type: 'button', class: 'lry-btn',
              onclick: () => {
                const next = loadSnaps();
                next.splice(idx, 1);
                saveSnaps(next);
                syncHistBtn();
                render();
              }
            }, '删除')
          ),
          preview
        );
        ul.appendChild(row);
      });
      container.appendChild(ul);
    };
    /* 重绘会把正被聚焦的按钮换掉,焦点随之掉到 body(此后按 Esc 也关不掉对话框):
       重绘前记下焦点是否在列表里,重绘后接回对话框内 */
    const render = () => {
      const hadFocus = container.contains(document.activeElement);
      draw();
      if (!hadFocus) return;
      const target = container.querySelector('.lry-snap-item .lry-snap-acts button') || container.querySelector('.lry-snap-top button');
      if (target) { try { target.focus({ preventScroll: true }); } catch (e) { try { target.focus(); } catch (e2) { /* ignore */ } } }
    };
    const dlgApi = dialog({ title: '本地历史版本', width: '560px', noFooter: true, body: container });
    render();
  };

  if (st) {
    histBtn = h('button', {
      type: 'button', class: 'lry-status-btn', title: '查看/恢复本地历史快照',
      onclick: openHistoryDialog
    }, '历史版本');
    st.insertBefore(histBtn, st.querySelector('.lry-elementpath') || st.firstChild);
    syncHistBtn();
  }

  inst.historyApi = {
    open: openHistoryDialog,
    list: loadSnaps,
    saveNow: (note) => {
      const html = inst.editor.getHTML();
      const len = inst.editor.getText().replace(/\s+/g, '').length;
      const out = pushSnap(html, len, note || '手动保存');
      syncHistBtn();
      return out;
    }
  };

  const clearDraft = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    try { localStorage.removeItem(baseKey); } catch (e) { /* ignore */ }
  };
  if (inst.form) inst.form.addEventListener('submit', clearDraft, true);
  const origDestroy = inst.destroy.bind(inst);
  inst.destroy = function () {
    clearDraft();
    inst.editor.off('update', onUpdate);
    if (inst.form) inst.form.removeEventListener('submit', clearDraft, true);
    if (histBtn && histBtn.parentNode) histBtn.remove();
    origDestroy();
  };
}
