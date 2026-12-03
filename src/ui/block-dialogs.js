/**
 * 新内容块对话框(v1.5.0):
 * - 书签卡片对话框(「获取信息」经 adapter.bookmarkMeta(url) 自动抓取标题/描述/图标 + 手填回退)
 * - 选项卡改名对话框
 */
import { h, dialog, field, textField, toast } from './dom.js';
import { getAdapter } from '../adapters.js';
import { normalizeHref, safeSrcUrl, hostOf } from './url.js';
import { NodeSelection } from '@tiptap/pm/state';

/**
 * 书签地址:裸域名(example.com/news)补 https://(与"选中文字贴网址转链接"的口径一致);
 * 书签卡片只接受 http(s) 网页地址——站内相对路径 / mailto: 对"链接书签"没有意义。
 * 「获取信息」与「确定」必须走同一个校验:此前前者要求带协议、后者原样放行,
 * 输入 example.com/news 会抓取失败却照样插出一张相对地址的卡片(真浏览器实测抓到)
 */
function bookmarkHref(raw) {
  let r = normalizeHref(raw);
  if (r.error) return r;
  const bareDomain = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i;
  if (bareDomain.test(r.href)) r = normalizeHref('https://' + r.href);
  if (r.error) return r;
  if (!/^https?:\/\//i.test(r.href)) return { href: '', error: '请填写 http(s) 网页地址' };
  return r;
}

/**
 * 书签卡「获取信息」:经 adapter.bookmarkMeta(url) 取 { url, title, desc, icon }。
 * 抓取在服务端做(内网地址、重定向、体积都要在服务端拦),所以默认的 memory 适配器
 * 不提供这个方法——此时明确提示手填,不在浏览器里直接去抓任意网址。
 */
export async function fetchBookmarkMeta(url, inst = null) {
  const adapter = getAdapter(inst);
  if (!adapter || typeof adapter.bookmarkMeta !== 'function') {
    throw new Error('当前适配器未提供网页信息抓取(bookmarkMeta),请手动填写');
  }
  return adapter.bookmarkMeta(url);
}

export function openBookmarkDialog(inst, opts) {
  const ed = inst.editor;
  const sel = ed.state.selection;
  const editing = opts && opts.edit && sel instanceof NodeSelection && sel.node.type.name === 'lryBookmark' ? sel.node : null;
  const editPos = editing ? sel.from : null;

  const urlIn = textField('https://example.com', editing ? editing.attrs.href || '' : (opts && opts.href) || '');
  const titleIn = textField('网页标题', editing ? editing.attrs.title || '' : '');
  const descIn = h('textarea', { class: 'lry-input', rows: 2, placeholder: '一句话简介(可选)' });
  descIn.value = editing ? (editing.attrs.desc || '') : '';
  const iconIn = textField('图标/缩略图地址(可选)', editing ? editing.attrs.icon || '' : '');

  const fetchBtn = h('button', {
    type: 'button',
    class: 'lry-btn',
    onclick: async () => {
      const r = bookmarkHref(urlIn.value);
      if (r.error) {
        toast(r.error, 'error');
        return;
      }
      urlIn.value = r.href;
      fetchBtn.disabled = true;
      fetchBtn.textContent = '获取中…';
      try {
        const data = await fetchBookmarkMeta(r.href, inst);
        urlIn.value = data.url || r.href;
        if (data.title) titleIn.value = data.title;
        if (data.desc) descIn.value = data.desc;
        if (data.icon) iconIn.value = data.icon;
        toast('已获取网页信息', 'success');
      } catch (e) {
        toast((e && e.message) || '获取失败,请手动填写', 'error');
      } finally {
        fetchBtn.disabled = false;
        fetchBtn.textContent = '获取信息';
      }
    }
  }, '获取信息');

  dialog({
    title: editing ? '编辑书签卡片' : '插入链接书签',
    width: '480px',
    body: h('div', null,
      h('div', { class: 'lry-bm-urlrow' }, field('链接地址', urlIn), fetchBtn),
      field('标题', titleIn),
      field('描述', descIn),
      field('图标地址', iconIn),
      h('div', { class: 'lry-tip' }, '输入网址后点「获取信息」自动读取标题与简介(需适配器提供 bookmarkMeta),也可直接手动填写')
    ),
    onOk() {
      const r = bookmarkHref(urlIn.value);
      if (r.error) { toast(r.error, 'error'); return false; }
      let icon = '';
      if (iconIn.value.trim()) {
        const ir = safeSrcUrl(iconIn.value);
        if (ir.error) { toast('图标地址无效:' + ir.error, 'error'); return false; }
        icon = ir.href;
      }
      const attrs = {
        href: r.href,
        title: titleIn.value.trim() || hostOf(r.href) || r.href,
        desc: descIn.value.trim(),
        icon,
        site: hostOf(r.href) || r.href
      };
      if (editing && editPos !== null) {
        ed.chain().command(({ tr }) => {
          const n = tr.doc.nodeAt(editPos);
          if (!n || n.type.name !== 'lryBookmark') return false;
          tr.setNodeMarkup(editPos, undefined, attrs);
          return true;
        }).setNodeSelection(editPos).run();
      } else {
        ed.chain().focus().insertBookmark(attrs).run();
      }
      /* 不回传命令链的返回值:链返回 false 不代表失败,回传会被当成"保持对话框打开" */
    }
  });
}

export function openRenameTabDialog(ed, tabsPos, idx, currentTitle) {
  const nameIn = textField('页签标题', currentTitle || '');
  dialog({
    title: '重命名页签',
    width: '340px',
    body: field('标题', nameIn),
    onOk() {
      const t = nameIn.value.trim();
      if (!t) { toast('请填写页签标题', 'error'); return false; }
      ed.chain().focus().renameTab(tabsPos, idx, t).run();
      /* 不回传命令链的返回值(同上) */
    }
  });
}
