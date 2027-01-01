# 悬浮窗切换流畅度与动效体验升级

系统性消除 Windows 透明无边框窗口在视图切换（重点打磨**悬浮球 ↔ 迷你块**）、深浅色斜线渐变切换以及贴边圆球换侧吸附中的闪烁、拉伸残影与掉帧，实现全路径丝滑跟手的过渡体验。

## 最终确认范围

### 一、悬浮球 ↔ 迷你块 方向感零残影收展（核心重点）

- **两段式零残影编排**：彻底反转此前「先改窗口尺寸再换 DOM」导致的 1~2 帧大椭圆/截角闪烁问题。
  - **悬浮球 → 迷你块**：指针点击悬浮球后，圆球先极快收缩淡出（`~55ms`，纯 GPU `opacity + transform`，等待 1 帧提交透明画面至 DWM）；在窗口完全透明的状态下切换 DOM 并调用 `api.setView('compact')` 调整窗口尺寸；等待 1 帧新视口就绪后，依据圆球所贴附的屏幕边缘（左侧或右侧），让迷你块从贴边方向顺滑舒展展开（`translateX(±14px → 0) scale(0.86 → 1)`，`220ms cubic-bezier(.16, 1, .3, 1)`），4 张子卡片轻巧错峰浮起。
  - **迷你块 → 悬浮球**：点击收回按钮时，迷你块朝贴边方向轻巧收拢淡出（`~65ms`）→ 隐形切换为 `76×76` → 圆球弹性轻跃落位（`scale(0.76 → 1)`，`195ms`）。
  - **键盘与主进程触发兼容**：键盘 `Enter`（`detail === 0`）或自动化非可信点击跳过退场等待立即切视图（保证 `verify-compact.cjs` 在 `80ms` 内稳定通过）；边缘拖拽、托盘菜单与右键菜单发送的 `view:request` 同步携带动画标记与贴边方向，不再硬切。

### 二、迷你块 ↔ 展开详情 ↔ 偏好设置 统一丝滑过渡

- 全部视图切换统一接入带序列号防连点竞态的两段式编排（轻退场 `~65ms` → 隐形换尺寸与 DOM → 弹簧舒展入场 `~195ms`），所有动画均以 `opacity: 0` 起步消除帧 0 跳变，并尊重系统「减少动态效果」。
- 轻点迷你块卡片直达详情页时，先在隐形状态瞬时滚动定位到目标平台区块（`behavior: 'instant'`），待展开入场完成后再叠加强调微光，彻底解决滚动与缩放动画打架的问题；偏好设置页进入后再异步刷新 `agy` CLI 状态提示避免中途抖动。
- 主进程 `applyWindowSize` 缓存已生效的 Win32 窗口属性（`skipTaskbar`、`minimizable`、`alwaysOnTop`），避免冗余系统样式调用造成非客户区闪烁。

### 三、深浅色「柔和羽化斜线渐变」性能优化与漏底修复

- **保留柔和羽化渐变带、消除 25% 透明漏底**：`::view-transition-old(widget-card)` 保持静态不透明垫底，`::view-transition-new(widget-card)` 采用单层 `225deg` 柔和羽化斜线渐变遮罩扫过（`380ms cubic-bezier(.22, 1, .36, 1)`），既保留温润的渐变色带，又将每帧遮罩计算减半并彻底消除斜线交界处露底的问题。
- **消除中途重绘风暴与快速连点竞态**：
  - `main.ts` 的 `settings:update` 按 `patch` 差量执行副作用（仅切换 `theme` 时不再同步写 Windows 开机启动注册表、不再重调 `applyWindowSize`）。
  - 渲染层追踪 `activeThemeTransition` 与 `themeRequestSeq`，快速连点深浅色时安全跳过前一个过渡且只由当前过渡清理 `.theme-sweeping`；纯主题回包不再触发 60+ 节点全量 `render(snapshot)`；过渡期间冻结卡片/开关等零散色变过渡，确保斜线扫过画面干净连贯。

### 四、贴边圆球跨边丝滑滑行吸附

- 水平拖过屏幕中线或跨副屏松手时，主进程在保持 `76×76` 尺寸不变的前提下，执行基于距离自适应时长（`140~220ms`）与 `ease-out cubic` 曲线的纯位移硬件缓动滑行；滑行期间暂停 `keepDockedVisible` 抢占，并在用户再次按住圆球（`phase: 'start'`）或切换视图时瞬时打断。

## 约束与边界

- **自动化像素回归零破坏**：所有过渡编排严格门控于 `isTrusted && !reducedMotion`，程序触发（`verify-compact.cjs` 的 `80ms` `pause()`）保持零延迟确定性；四角透明（`alpha === 0`）、全缩放/宽窄零裁切、以及 `view:request` 旧版字符串协议均保持完全兼容。
- **零运行时依赖与既有基调不变**：不新增任何依赖，暖杏橙白白天主题、经典深色主题、窗口基础尺寸与 `Codex 额度.exe` 产物名均保持不变。

## 实施步骤

1. **主进程与跨进程通信优化（`src/shared/types.ts`、`src/preload.ts`、`src/main.ts`）**：
   - 扩展 `view:set` / `window:dock` 返回当前 `dockEdge`（`'left' | 'right'`），扩展 `view:request` 支持 `{ view, animate, edge }`（向下兼容纯字符串），扩展 `window:move-docked` 支持 `phase: 'start'` 与 `animate?: boolean`。
   - 缓存 Win32 窗口属性，将 `settings:update` 改为按 `patch` 差量执行副作用。
   - 实现可随时打断的 `76×76` 纯位移缓动滑行吸附（并与 `keepDockedVisible` 协调防抢占）。
2. **渲染层零残影编排与柔和斜线升级（`src/renderer/styles.css`、`src/renderer/renderer.js`）**：
   - 升级 CSS 动画：新增方向感知的悬浮球↔迷你块舒展/收拢关键帧、通用视图退场/弹簧入场关键帧、旧层静态垫底 + 单层柔和羽化 `225deg` 斜线遮罩与 `.theme-sweeping` 期间子过渡冻结。
   - 实现带防连点序列号的 `showView` / `dockFromUser` 两段式编排、卡片进详情隐形预定位、快速切主题竞态保护与纯主题回包去重、`pointerdown` 发送 `phase: 'start'` 与松手传 `animate`。
3. **测试验证、截图核验与热更新打包（`scripts/verify-compact.cjs`、`tests/window-layout.test.ts`）**：
   - 补充方向展开数据属性、快速连点切主题无卡死、圆球松手动画与立即打断等验证用例。
   - 运行 `tsc`、`vitest run` 与 `scripts/verify-compact.cjs`，核验实机截图无残影无裁切，用独立脚本完整重建 `resources/app.asar` 并通过 `ASAR_VERIFY_OK=true` 校验，重启桌面 `Codex 额度.exe`。

## 验收标准

- 点击贴边悬浮球展开迷你块时，屏幕零大椭圆拉伸残影，迷你块从圆球贴附的左/右侧方向顺滑舒展弹出；点击收回圆球时迷你块轻巧向贴边收拢、圆球弹性落位。
- 迷你块 ↔ 详情页 ↔ 偏好设置切换均无拉伸闪烁，卡片点按进详情无滚动/缩放打架。
- 外观切换深浅色时，右上角到左下角的柔和羽化渐变扫过连贯不掉帧、无 25% 漏底，快速连点深浅色不卡死不回弹。
- 贴边圆球拖过中线松手后平滑滑行吸附到对侧屏幕边缘，再次按住可立刻打断。
- `tsc`、`vitest run`、`scripts/verify-compact.cjs` 与 `ASAR_VERIFY_OK=true` 全部通过，桌面 `Codex 额度.exe` 热重启生效。
