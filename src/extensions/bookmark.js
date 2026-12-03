/**
 * 链接书签卡片(v1.5.0,Notion / 语雀 / 飞书同款):
 * 序列化完全遵守 remove_xss($html, true) 白名单(仅 div/a/span/img + lry-bookmark* class,无 data-*):
 *   <div class="lry-bookmark">
 *     <a class="lry-bookmark-link" href="https://…" target="_blank" rel="noopener">
 *       <span class="lry-bookmark-text">
 *         <span class="lry-bookmark-title">标题</span>
 *         <span class="lry-bookmark-desc">简介</span>
 *         <span class="lry-bookmark-url">example.com</span>
 *       </span>
 *       <img class="lry-bookmark-icon" src="…" alt="">
 *     </a>
 *   </div>
 */
import { Node } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { hostOf } from '../ui/url.js';

const bookmarkMouseKey = new PluginKey('lryBookmarkMouse');

export const LryBookmark = Node.create({
  name: 'lryBookmark',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      href: { default: '' },
      title: { default: '' },
      desc: { default: '' },
      icon: { default: '' },
      site: { default: '' }
    };
  },

  parseHTML() {
    return [{
      tag: 'div.lry-bookmark',
      getAttrs: (el) => {
        const a = el.querySelector('a.lry-bookmark-link') || el.querySelector('a');
        const href = a ? (a.getAttribute('href') || '').trim() : '';
        const titleEl = el.querySelector('.lry-bookmark-title');
        const descEl = el.querySelector('.lry-bookmark-desc');
        const urlEl = el.querySelector('.lry-bookmark-url');
        const iconEl = el.querySelector('img.lry-bookmark-icon') || el.querySelector('img');
        const title = titleEl ? titleEl.textContent.trim() : (a ? a.textContent.trim() : '');
        const desc = descEl ? descEl.textContent.trim() : '';
        const site = (urlEl ? urlEl.textContent.trim() : '') || hostOf(href);
        const icon = iconEl ? (iconEl.getAttribute('src') || '').trim() : '';
        return { href, title: title || site || href, desc, icon, site };
      }
    }];
  },

  renderHTML({ node }) {
    const href = node.attrs.href || '';
    const site = node.attrs.site || hostOf(href) || href;
    const title = node.attrs.title || site || href;
    const desc = node.attrs.desc || '';
    const icon = node.attrs.icon || '';
    const textChildren = [['span', { class: 'lry-bookmark-title' }, title]];
    if (desc) textChildren.push(['span', { class: 'lry-bookmark-desc' }, desc]);
    textChildren.push(['span', { class: 'lry-bookmark-url' }, site]);
    const linkChildren = [['span', { class: 'lry-bookmark-text' }, ...textChildren]];
    if (icon) linkChildren.push(['img', { class: 'lry-bookmark-icon', src: icon, alt: '' }]);
    return ['div', { class: 'lry-bookmark' },
      ['a', { class: 'lry-bookmark-link', href, target: '_blank', rel: 'noopener' }, ...linkChildren]
    ];
  },

  addCommands() {
    return {
      insertBookmark: (attrs) => ({ commands }) => {
        const href = String((attrs && attrs.href) || '').trim();
        if (!href) return false;
        const site = (attrs && attrs.site) || hostOf(href) || href;
        const title = (attrs && attrs.title) || site;
        return commands.insertContent({
          type: this.name,
          attrs: {
            href,
            title,
            desc: (attrs && attrs.desc) || '',
            icon: (attrs && attrs.icon) || '',
            site
          }
        });
      },
      updateBookmark: (attrs) => ({ commands }) => commands.updateAttributes(this.name, attrs)
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [new Plugin({
      key: bookmarkMouseKey,
      props: {
        handleDOMEvents: {
          /* 卡片里的 <a> 是可聚焦元素:不拦的话 mousedown 会把焦点从编辑区抢走 → 编辑器随即 blur →
             上下文条(编辑 / 复制 / 删除)刚弹出就被藏掉(2026-12-02 真浏览器实测抓到,jsdom 里没有焦点行为)。
             拦掉默认的焦点转移并让编辑区保持焦点;节点选中仍交给 ProseMirror 自己的 mousedown 处理 */
          mousedown(view, event) {
            if (!editor.isEditable) return false;
            const a = event.target && event.target.closest ? event.target.closest('a.lry-bookmark-link') : null;
            if (!a || !view.dom.contains(a)) return false;
            event.preventDefault();
            if (!view.hasFocus()) view.focus();
            return false;
          },
          /* 编辑态点卡片不跳转(新开页签):要打开用上下文条里的地址链接 */
          click(view, event) {
            const a = event.target && event.target.closest ? event.target.closest('a.lry-bookmark-link') : null;
            if (!a || !view.dom.contains(a)) return false;
            event.preventDefault();
            return false;
          }
        }
      }
    })];
  }
});
