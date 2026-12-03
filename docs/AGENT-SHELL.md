# Agent Web 页面接入

`src/agent-shell.js` 导出的 `createAgentShellAssets(profile, releaseId)` 提供页面和浏览器资源中间件。宿主在登录检查之后挂载它，并单独挂载 Agent API。传入已验证的 Git 提交 ID 时，页面引用和相对模块导入归属于同一版本。宿主负责验证允许访问哪些历史版本。

```js
import {createAgentShellAssets} from './src/agent-shell.js';

const profile = {
  id: 'example',
  mountPath: '/example',
  name: 'Example Agent',
  title: 'Example Agent 网页版',
  monogram: 'E',
  logo: '/brand/example.svg',
  icon: '/brand/example.png',
  manifest: '/brand/example.webmanifest',
  home: '/',
  controller: '/example-client.js',
  settings: {apiPrefix: '/example-api/v1'},
  slots: {'composer-models': '<select id="model" aria-label="选择模型"></select>'},
};
app.use(profile.mountPath, requireSession, createAgentShellAssets(profile));
```

`logo` 用于品牌栏和默认触屏图标。`icon`、`manifest`、`monogram` 可独立设置，欢迎页可通过 `welcome-mark` 槽位替换。宿主可按需要传入 `head`、`new-action`、`sidebar-filters`、`sidebar-status`、`header-actions`、`thread-actions`、`welcome-extra`、`composer-actions`、`composer-models`、`turn-actions`、`settings` 等槽位。完整槽位在 `public/codex/index.html` 中标注。槽位只接受宿主的可信模板，聊天内容由控制器作为文本或经过清理的 Markdown 渲染。传入 `settings` 的值会出现在页面里，只放非敏感配置。

控制器作为浏览器模块加载，可读取 `document.body.dataset.agentConfig`。共用页面提供 `sidebar`、`search`、`threads`、`messages`、`input`、`send` 等 DOM 入口，侧栏开关由 `shell-sidebar.js` 提供。控制器在完成会话初始化后移除 `data-booting`，解除侧栏、标题栏和输入区的 `inert` 状态。需要版本固定的模块可随 `public/codex/` 打包，在 profile 中使用 `/codex/` 下的资产路径，发布时会按实际挂载路径改写。

Codex 继续使用 `createCodexWeb` 和 `/codex-api/v1/`。Antigravity 使用 `src/profiles/antigravity.js` 提供的页面配置及 `/agy-api/v1/` 适配器。宿主传入鉴权状态路径，可选传入 SDK 管理路径及网站上传区入口。Antigravity 的 SDK、CLI 与桌面桥由宿主提供。
