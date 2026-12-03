# 适配器(Adapter)约定

lry-editor 的所有服务端交互(上传/在线管理/远程抓图/AI/书签卡网页信息)都通过 adapter 对象注入。内置两个:`memory`(默认,demo 用)与 `createUrlAdapter` 工厂。本文定义自定义适配器的完整契约。

两种注入方式:全局 `LRYEditor.setAdapter(obj)`,或按实例 `LRYEditor.create({ adapter: obj })`(优先于全局)。拖入/粘贴上传、对话框上传、在线管理、图转存、lite 贴图、书签卡「获取信息」——**实例的每一个入口都走该实例自己的 adapter**;没传 `adapter` 的实例才用全局。

## 方法总表

| 方法 | 必需 | 签名 | 返回 |
|---|---|---|---|
| upload | ✓ | `(file: File, onProgress?: (pct)=>void, extra: {filetype, module}) => Promise<UploadResult>` | `{ url, title?, size?, filetype? }` |
| list | ✓ | `(filetype: 1\|2, start: number) => Promise<ListResult>` | `{ list: [{url, title?, mtime?}], total }` |
| catch | ✓ | `(sources: string[]) => Promise<CatchResult>` | `{ state: 'SUCCESS'\|'ERROR', list: [{state, url?, source}] }` |
| ai | ✓ | `(messages, {signal?, onDelta?}) => Promise<string>` | 模型完整文本;`onDelta(delta)` 可接收流式增量 |
| uploadChunk | 可选 | `(file, {filetype, module, onProgress, signal?}) => Promise<UploadResult>` | 同 upload;`createUrlAdapter` 显式配置 `chunkUrl` 或 `chunked:true` 后,>5MB 文件自动走 init/part/finish |
| bookmarkMeta | 可选 | `(url: string, signal?) => Promise<{url, title, desc, icon}>` | 书签卡对话框点「获取信息」时调用;不提供时对话框明确提示手动填写 |

## 各方法细则

### upload(file, onProgress, extra)

- `filetype`:1=图片,2=文件(视频/音频/文档)
- 视频/音频/附件拖入或粘贴进编辑器时同样调用 `upload`(`filetype: 2`):返回的 `url` 落入 `<video>` / `<audio>` / 文件卡;不需要此行为时 `create({ dropFiles: false })` 关闭(`.md` 文件始终按 Markdown 导入,不走上传)
- `onProgress(pct)`:0-100 进度回调(可选)
- 返回 `url` 必须是可直接放入 `<img src>` / `<a href>` 的地址(dataURI、相对路径、绝对 URL 均可)
- 返回 dataURI 的适配器同样可用:编辑器解析存量内容时放行栅格图(`png / jpeg / gif / webp / bmp`)的 `data:` 地址,保存后重新载入图片不丢;SVG 等其它 `data:` 类型不解析
- 抛异常即上传失败,编辑器 toast 展示 `e.message`
- 富文本粘贴(从 Word、网页等复制)里带 `data:` 图片时,编辑器会把图片取成 `File` 交给 `upload`(`filetype: 1`),再用返回的 `url` 替换原地址——存量内容不会留下 base64 大图

### list(filetype, start)

- 在线管理面板(图片对话框)的数据源;`start` 分页起点,建议每页 40
- `total` 用于判断是否还有下一页
- 图库只列 `list(1, …)`(图片);`filetype: 2` 的上传结果不出现在图库

### catch(sources)

- 批量转存远程图片(Word 粘贴/图转存按钮调用)
- 每项 `state` 独立;失败项保留原 URL

### ai(messages, options)

- 入参为 OpenAI 兼容消息数组;返回模型完整文本
- `options.signal`:取消请求(关闭 AI 面板时会 abort)
- `options.onDelta(delta)`:流式增量回调;不实现时适配器可在完成后一次性返回完整字符串
- 流式:内部消费 SSE(参考 `createUrlAdapter` 中 aiUrl 实现,支持 OpenAI `delta.content` 与 `{type:'data'}` 两种帧,并正确处理跨网络包的半包)
- AI 面板对输出做 mermaid 头部识别(可跳过前置 `%%` 指令/注释)自动转为画板块
- 结果的插入方式按内容判定:含 Markdown 结构(标题/列表/代码围栏,含 ```` ```mermaid ```` 围栏)的结果转为富文本块插入;纯文本按文本插入,其中的 `<div>` 之类不会被当成标签

### 大文件分片(createUrlAdapter)

默认不会假设后端支持分片。配置 `chunkUrl`(推荐)或 `chunked: true` 后,`createUrlAdapter` 会提供 `uploadChunk`,>5MB 文件自动走以下协议:

1. `op=init`:提交 `filename/filesize/filetype/module`,服务端返回 `upload_id/chunk_size/chunk_total`
2. 分片串行提交 `upload_id/index/file`,单片失败按 `retries` 重试,每次完成更新进度
3. `op=finish`:提交 `upload_id`,服务端返回最终 `UploadResult`

`timeout` 默认 300000ms,`retries` 默认 3,`retryDelay` 默认 800ms;请求支持 `AbortSignal`。

### bookmarkMeta(url, signal)

- 书签卡对话框(`/书签卡片`、行柄菜单)点「获取信息」时调用,入参已归一为 `http(s)` 地址(裸域名自动补 `https://`)
- 返回 `{ url, title, desc, icon }` 四项都可省:缺的保留对话框里已有的内容
- **抓取要在服务端做**:浏览器直接请求任意网址受跨域限制,内网地址、重定向跳转、响应体积也都只能在服务端拦。默认的 `memory` 适配器不提供这个方法,对话框会提示手动填写
- 抛异常即失败,编辑器 toast 展示 `e.message`,对话框保持打开

## createUrlAdapter 配置项

```js
LRYEditor.createUrlAdapter({
  base: '/api/editor',     // 端点前缀:拼 /upload /list /catch
  suffix: '',              // 路径式端点的后缀,如 '.html' → /attachment/api/upload.html
  listUrl: '',             // 显式覆盖(可省)
  catchUrl: '',           // 显式覆盖(可省)
  aiUrl: '',               // AI SSE 端点(OpenAI 兼容)
  bookmarkMetaUrl: '',     // 书签卡「获取信息」端点(POST 表单 url);也可用页面全局 LRY_BOOKMARK_META_API 指定
  chunkUrl: '',            // 分片端点(显式配置后启用 uploadChunk)
  chunked: false,          // 或 true:使用 base + /upload_chunk
  timeout: 300000,         // 请求超时(ms)
  retries: 3,              // 分片单片重试次数
  retryDelay: 800,         // 首次重试基数(ms),后续线性增加
  csrfHeader: '',          // 如 'X-CSRF-TOKEN'
  csrfToken: null,         // string 或 ()=>string
  fileField: 'file',       // 上传表单字段名
  jsonPath: (r) => r.data  // 响应 JSON 解包函数
})
```

端点拼接:`base` 带问号(如 `/index.php?m=attachment&c=api`)时改写其中的 `a=` 参数;不带问号时拼成 `base/<action><suffix>`。

默认预期服务端响应:`{ status: 1, data: {...} }`(status 非 1 视为失败并展示 `message`)。响应先取 `text()` 再解析:网关返回的 HTML 错误页不会被当成成功,提示为「请求失败(HTTP 502)」;2xx 但不是 JSON 时提示「服务端响应格式异常」;非 2xx 且响应体带 `message` 时原样展示服务端的原因。

`bookmarkMetaUrl` 未配置时 `bookmarkMeta` 不去猜地址,直接报「当前适配器未配置 bookmarkMetaUrl」;它的超时单独为 12 秒。

## 大文件分片示例(自定义 uploadChunk)

```js
async uploadChunk(file, { onProgress }) {
  const CHUNK = 5 * 1024 * 1024;
  const id = crypto.randomUUID();
  for (let i = 0, part = 0; i < file.size; i += CHUNK, part++) {
    await fetch(`/api/chunk?id=${id}&index=${part}`, {
      method: 'POST', body: file.slice(i, i + CHUNK)
    });
    onProgress(Math.min(100, Math.round((i + CHUNK) * 100 / file.size)));
  }
  const r = await fetch(`/api/chunk?id=${id}&op=finish`, { method: 'POST' });
  return (await r.json()).data;
}
```
