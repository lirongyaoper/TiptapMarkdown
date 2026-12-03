/**
 * 地址校验(full / lite 两个包共用;放在独立小模块里,免得 lite 版为了一个函数背上整个对话框模块)。
 */

/* 网址校验(2026-11-23):放行 http(s)/ftp(s)/mailto/tel、相对路径与页内锚点;
   www. 开头补 https;其余协议(javascript:/data: 等)一律拒绝,与服务端
   lry_safe_url 协议白名单一致——旧对话框用 insertContent 直塞 mark,绕过了官方校验 */
export function normalizeHref(raw) {
  let href = String(raw || '').trim();
  if (!href) return { href: '', error: '请填写链接地址' };
  if (/^www\./i.test(href)) href = 'https://' + href;
  if (/[\s<>"']/.test(href)) return { href: '', error: '链接地址不能包含空格或引号' };
  const m = /^([a-z][a-z0-9+.\-]*):/i.exec(href);
  if (m && !/^(https?|ftps?|mailto|tel)$/i.test(m[1])) return { href: '', error: '仅支持 http / https / mailto 等安全协议' };
  return { href };
}

/* 媒体/附件/图片地址:在链接校验之上再排除 mailto:/tel:(它们不是可嵌入资源) */
export function safeSrcUrl(raw) {
  const r = normalizeHref(raw);
  if (r.error) return r;
  if (/^(mailto|tel):/i.test(r.href)) return { href: '', error: '请填写 http(s) 或站内地址' };
  return r;
}

/* 取域名短名(书签卡显示用):example.com/path → example.com */
export function hostOf(href) {
  const m = /^(?:[a-z][a-z0-9+.\-]*:\/\/)?(?:[^@/]+@)?([^/:?#]+)/i.exec(String(href || ''));
  return m ? m[1] : String(href || '');
}
