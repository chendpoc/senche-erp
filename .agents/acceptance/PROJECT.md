# PROJECT.md — senche-erp 验收适配器

## 1. Project summary

senche-erp 是包含 Web 后台、微信小程序与服务端的 ERP 项目。本次验收只涉及 `apps/web` 的 Web 后台；静态构建产物位于 `apps/web/dist`，后端请求由预览服务代理到既有云托管。

## 2. Environment

- **Start dev server:** 先运行 `pnpm build:web`；本轮复用主代理已启动的新构建预览，后台任务 `bash-qvv0y24i`。通用预览启动命令尚未确认，不另行猜测或启动服务。
- **Stop dev server:** 本轮不停止预览；后续仅由任务所有者停止自己启动的 `bash-qvv0y24i`。
- **Required services:** 既有云托管，由预览服务的 `/api` 代理访问；本轮不启动数据库或其他服务。
- **Already-running detection:** `curl -I http://127.0.0.1:4173/mini/` 可检查预览是否可达；准备阶段未执行该产品请求。
- **Env / port resolution:** 本轮已确认地址为 `http://127.0.0.1:4173/mini/`，静态文件来自 `apps/web/dist`。通用端口解析命令尚未建立。

## 3. Auth

- **Test account(s):** 既有 Chrome 会话已保存该源的登录 Cookie；不要索取、记录或转述管理员密码、Cookie、令牌。
- **Seeding command:** n/a。
- **Per-surface status check:**
  - Web: 后续在用于取证的独立 `agent-browser` 会话中打开受保护工作台，确认未跳转登录页。登录页检查使用未登录会话；工作台仅在本地预览中复用既有 Cookie，具体注入命令执行前确认。

## 4. Surfaces

### Web

- Launch: 复用 §2 的既有新构建预览。
- Base URL: `http://127.0.0.1:4173/mini/`
- agent-browser session: 执行时为登录页和工作台建立本轮独立命名会话；准备阶段未创建会话。

## 5. Project probes & quick navigation

- Auth probe: 尚未建立专用命令；按 §3 的受保护路由结果确认。
- Route probe: 执行时使用 Web 驱动读取当前 URL；准备阶段未执行。
- Operations probe: 不适用，本次只检查静态主题呈现。
- Quick navigation: 执行时通过 Web 驱动打开登录页与既有工作台路由；工作台确切路由待从当前会话或页面导航确认，不猜测。
- Routes worth jumping to: 登录页、工作台。

## 6. Known constraints

- 本次验收严格检查 Ant Design Vue 默认主题：不恢复绿色/金色自定义色板；登录卡片、深色 Menu/Sider、白色 Header 与默认蓝色 primary Button 均应使用组件默认外观。
- 只把本地/开发预览的 Cookie 用于自动化登录态；凭据、Cookie 和令牌不得进入日志、证据、报告或提交。
- 本地前端连接既有云托管，证据只覆盖本次前端主题及该后端上的实际呈现，不证明后端代码变更。
