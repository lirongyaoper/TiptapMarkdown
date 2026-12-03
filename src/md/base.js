/**
 * 编辑器包根(含尾斜杠)——showdown / mermaid / katex / highlight 四个懒加载器的地址都从这里取。
 *   window.LRY_EDITOR_BASE 优先(宿主页可覆写为任意绝对/相对路径);
 *   否则按自身 <script src="…/dist/lry-editor.js"> 推断,与开源版同法;
 *   推断不出(测试环境没有 script 标签、npm 引入)退回 './'。
 * 站内资源有的在包内(third-party/showdown.js),有的在包外公共层(../mermaid、../highlight、../katex),
 * 所以这里只给包根、由各加载器按相对位置拼接。不要在这里写死站点路径:静态目录一改名就得重新构建,
 * 而且浏览器缓存的旧包会一直请求旧路径(2026-11-29 改回自动探测)。
 */
const BOOT_BASE = (() => {
  try {
    const cs = typeof document !== 'undefined' && document.currentScript;
    const src = cs && cs.getAttribute ? cs.getAttribute('src') : '';
    const m = /(.*)dist\//.exec(src || '');
    return m ? m[1] : '';
  } catch (e) { return ''; }
})();

export function editorBase() {
  const fix = (u) => String(u).replace(/\/?$/, '/');
  if (typeof window !== 'undefined' && window.LRY_EDITOR_BASE) return fix(window.LRY_EDITOR_BASE);
  if (BOOT_BASE) return fix(BOOT_BASE);
  if (typeof document !== 'undefined') {
    const list = document.querySelectorAll('script[src*="lry-editor"]');
    for (let i = 0; i < list.length; i++) {
      const m = /(.*)dist\//.exec(list[i].getAttribute('src') || '');
      if (m) return fix(m[1]);
    }
  }
  return './';
}
