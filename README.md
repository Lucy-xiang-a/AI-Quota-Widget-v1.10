<p align="center">
  <img src="docs/screenshots/readme-banner.svg" alt="AI 额度悬浮窗 v1.10 暖杏橙白主题横幅" width="100%">
</p>

<p align="center">
  <a href="https://github.com/Lucy-xiang-a/codex.and.deepseek_quota_tools-v1.03/releases/tag/v1.10">
    <img alt="版本 v1.10" src="https://img.shields.io/badge/版本-v1.10-F97316?style=flat-square&labelColor=FFF7ED">
  </a>
  <img alt="平台 Windows 10/11 x64" src="https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-EA580C?style=flat-square&labelColor=FFF7ED">
  <img alt="免安装便携版" src="https://img.shields.io/badge/运行方式-免安装便携版-FB923C?style=flat-square&labelColor=FFF7ED">
  <img alt="外观 暖杏橙白 / 经典深色" src="https://img.shields.io/badge/外观主题-暖杏橙白%20%2F%20经典深色-F59E0B?style=flat-square&labelColor=FFF7ED">
  <img alt="零运行时依赖" src="https://img.shields.io/badge/运行时依赖-Zero%20Deps-C2410C?style=flat-square&labelColor=FFF7ED">
</p>

<p align="center">
  在 Windows 桌面随时掌握 <strong>Codex</strong>、<strong>Gemini 模型</strong>、<strong>Gemini的第三方 (Claude/GPT)</strong> 与 <strong>DeepSeek 余额</strong>。<br>
  默认采用全新<strong>暖杏橙白独立卡片</strong>视觉，同时保留经典深色模式。
</p>

<p align="center">
  <a href="https://github.com/Lucy-xiang-a/codex.and.deepseek_quota_tools-v1.03/releases/download/v1.10/Codex-Quota-1.1.0-win-x64.zip"><strong>下载 Windows x64 便携版 (v1.10)</strong></a>
  &nbsp;·&nbsp; <a href="#界面预览">界面预览</a>
  &nbsp;·&nbsp; <a href="#核心亮点v110">核心亮点</a>
  &nbsp;·&nbsp; <a href="#首次配置">首次配置</a>
  &nbsp;·&nbsp; <a href="#触控与日常操作">触控与日常操作</a>
  &nbsp;·&nbsp; <a href="#从源码构建">从源码构建</a>
</p>

---

## 界面预览

<table>
  <tr>
    <td align="center" width="54%">
      <img src="docs/screenshots/compact-v1.10-light.png" alt="暖杏橙白 2x2 迷你块" width="360"><br>
      <sub><strong>暖杏橙白 2×2 迷你块</strong> · 四张纯白独立卡片 + 品牌微图标 + 呼吸状态灯</sub>
    </td>
    <td align="center" width="46%">
      <img src="docs/screenshots/compact-v1.10-dark.png" alt="经典深色 2x2 迷你块" width="360"><br>
      <sub><strong>经典深色模式</strong> · 保留既有深炭基调与绿色开关，优化轨道与高光层次</sub>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td align="center" width="38%">
      <img src="docs/screenshots/expanded-v1.10-light.png" alt="暖杏橙白展开详情页" width="260"><br>
      <sub><strong>展开详情页</strong> · 5小时 / 1周双周期与重置倒计时</sub>
    </td>
    <td align="center" width="38%">
      <img src="docs/screenshots/settings-v1.10-light.png" alt="暖杏橙白偏好设置页" width="260"><br>
      <sub><strong>偏好设置</strong> · 三段滑块斜线切主题 + 四源独立开关</sub>
    </td>
    <td align="center" width="24%">
      <img src="docs/screenshots/docked-v1.10-light.png" alt="76x76 贴边悬浮圆球" width="104"><br>
      <sub><strong>76×76 贴边圆球</strong><br>自动展示最吃紧平台<br>支持水平跨边/跨屏吸附</sub>
    </td>
  </tr>
</table>

> <sub>以上截图均使用演示数据直接从 Electron 实机渲染采集。</sub>

---

## 核心亮点（v1.10）

- **暖杏橙白美学 & 斜线切主题**：白天模式升级为暖杏底板（`#FFF7F0`）+ 独立纯白瓷釉卡片（`#FFFFFF`）+ 活力橙控件点缀，圆环与进度条严格保留绿 / 黄 / 红健康度分级；在设置页切换深浅色时触发右上角至左下角 `225°` 丝滑斜线渐变过渡，黑天深色模式延续经典配色基调。
- **2×2 紧凑迷你块 & 四大平台自由组合**：告别过长迷你条，改用留白舒适的 `2×2` 迷你块布局。可在偏好设置中独立勾选 **Codex**、**Gemini**、**Gemini的第三方 (Claude/GPT)** 与 **DeepSeek 余额**（至少保留 1 项），每张卡片均配有极简定制 SVG 品牌微图标与呼吸在线状态灯。
- **5 小时额度优先、重置倒计时与零额自动切源圆球**：单平台模式同时显示 `5小时` + `1周` 双圆环，多平台并排时聚焦 `5小时` 实时额度，并在迷你块周期下方以紧凑小字显示剩余重置时间（窄宽模式自动精简、归零时主题色高亮、悬停可看完整倒计时）；`76×76` 贴边圆球自动展示仍有额度的最低模型，归零（`0%`）后自动跳过并切换其余可用模型，全部百分比模型用尽时再以 DeepSeek 余额兜底。
- **触控屏 / 触控板 / 鼠标全场景交互升级**：
  - 轻点任意迷你块卡片直接展开详情页并平滑滚动、微光高亮对应平台；拖动窗口按住顶栏或底板间隙。
  - 贴边圆球区分鼠标 `5px` / 触控 `11px` 防误触死区，支持水平拖过屏幕中线或跨副屏自动贴边吸附。
  - 屏蔽 Windows 原生无边框系统菜单，在迷你块与圆球上右键或触控长按弹出专属快捷菜单（刷新 / 展开 / 收回圆球 / 偏好设置 / 隐藏到托盘 / 退出）。
  - 放大顶栏按钮、右侧调宽手柄与右下角缩放手柄热区（粗指针触控设备自动进一步加大），修复斜下拉与竖下拉等比缩放响应。
- **零凭据泄漏安全架构**：Codex 复用本机 `codex app-server`，Gemini 与 Gemini的第三方复用本机官方 `agy usage --json`（自动轮询内置 `120s` 节流保护，手动刷新不受限），均不复制、不保存任何 OAuth 登录令牌。

---

## 下载与启动

1. 前往 [v1.10 Release 页面](https://github.com/Lucy-xiang-a/codex.and.deepseek_quota_tools-v1.03/releases/tag/v1.10) 下载 `Codex-Quota-1.1.0-win-x64.zip`。
2. 将压缩包**完整解压**到任意文件夹，双击运行其中的 `Codex 额度.exe`（运行时请保留同目录下的 `resources`、`locales` 等运行库文件）。
3. 首次启动默认出现在主屏幕左下角，点击顶栏齿轮图标即可配置数据源与外观。

> 适用于 **Windows 10 / 11 x64**，无需安装、无需管理员权限、无需额外安装 Node.js 或 pnpm。升级旧版时先从托盘或右键菜单退出旧进程，再覆盖解压运行，既有本机配置会自动延续，原有桌面快捷方式（`Codex 额度.exe`）继续有效。

---

## 首次配置

| 监控平台 | 配置方法 |
| :--- | :--- |
| **Codex 额度** | 安装 [Codex CLI](https://developers.openai.com/codex/cli/)，在终端执行 `codex login` 完成登录，在偏好设置开启 **Codex 额度**。 |
| **Gemini 模型 & Gemini的第三方** | 在 PowerShell 执行官方命令 `irm https://antigravity.google/cli/install.ps1 \| iex`（也可在设置页一键复制），然后运行 `agy` 登录 Google 账号。如安装在非默认目录，可在设置页手动填写 `agy.exe` 路径。 |
| **DeepSeek 余额** | 在 [DeepSeek 开放平台](https://platform.deepseek.com/api_keys) 创建 API Key，在偏好设置开启 **DeepSeek 余额**，粘贴 Key 后点击 **保存**。 |

---

## 触控与日常操作

| 场景 | 操作方式 | 效果说明 |
| :--- | :--- | :--- |
| **直达某平台详情** | 轻点 / 点击迷你块中任意一张平台卡片 | 展开详情页，自动平滑滚动并微光高亮对应平台区块 |
| **移动迷你块** | 按住迷你块顶栏或外框底板间隙拖动 | 自由移动位置；拖到屏幕左右边缘松手自动收为贴边圆球 |
| **一键刷新额度** | 点击迷你块顶栏或详情页底部刷新图标 | 立即并发刷新所有已开启平台（带旋转反馈） |
| **专属快捷菜单** | 在迷你块或贴边圆球上**右键**（触控屏长按 `0.55s`） | 弹出刷新、展开、收回圆球、偏好设置、隐藏到托盘、退出菜单 |
| **调整宽度与大小** | 拖右侧边缘仅调宽；拖右下角沿横向/纵向/斜向等比缩放 | 支持 `0.75× ~ 1.75×` 缩放与窄宽自适应，重启后自动记住 |
| **贴边圆球换侧** | 按住贴边圆球上下移动，或水平拖过屏幕中线 / 拖入副屏 | 松手后自动就近吸附到目标显示器左 / 右边缘 |
| **切换外观主题** | 在偏好设置点击「浅色 / 深色 / 系统」三段滑块（支持 `←` `→` 方向键） | 从右上角向左下角斜线渐变切换主题 |

---

## v1.10 更新日志

- **视觉焕新**：推出暖杏橙白白天模式、独立纯白卡片、4 枚平台专属品牌微图标、呼吸在线状态灯、全视图统一细线条 SVG 图标、细半透明滚动条与 `225°` 斜线切主题动效。
- **多平台扩展**：新增 Google Antigravity (`agy` CLI) 双池接入，完整支持 **Gemini 模型** 与 **Gemini的第三方 (Claude/GPT)** 独立开关与额度监控。
- **形态与智能切源**：迷你条升级为留白舒适的 `2×2` 迷你块并新增重置倒计时小字；贴边圆球升级为 `76×76`，优先呈现 `5小时` 额度且支持模型归零后自动切换至其余最低可用模型（DeepSeek 余额排最后兜底）。
- **交互与触控升级**：支持卡片点按直达对应详情、贴边圆球水平跨边/跨副屏吸附、屏蔽原生菜单并接入专属右键/长按快捷菜单、放大触控热区、四象限锚定展开与右下角对角缩放修复。

---

## 常见问题

<details>
<summary><strong>为什么 Gemini 或 Gemini的第三方提示未检测到 agy CLI？</strong></summary>

打开组件 **偏好设置**，点击 **Antigravity CLI (agy)** 右侧的 **复制安装命令**，在 PowerShell 粘贴执行安装并在终端运行 `agy` 登录 Google 账号。若 `agy.exe` 不在系统 `PATH` 中，直接将完整路径粘贴到设置页输入框点击 **保存** 即可。
</details>

<details>
<summary><strong>看到「旧值」或提示登录过期怎么办？</strong></summary>

「旧值」代表当前展示的是最近一次成功读取的本地缓存，防止断网或服务抖动时界面变空。先点顶栏刷新按钮重试；如提示登录过期，在终端重新运行 `codex login` 或 `agy` 登录后回到组件刷新即可。
</details>

<details>
<summary><strong>DeepSeek 余额为什么不更新？</strong></summary>

请确认已在偏好设置中开启 **DeepSeek 余额** 且保存了有效的 API Key，然后手动点击刷新。若更换了 Key，点 **清除** 后重新填写保存。
</details>

---

## 数据与隐私

- **不保存 OAuth 凭据**：Codex 与 Antigravity 均直接调用本机官方 CLI，复用你已有的本机登录态，组件不会读取、复制或上报任何账号令牌。
- **本地配置路径**：Windows 默认保存在 `%APPDATA%\codex-quota-widget\state.json`，用于记录外观、尺寸、数据源开关、最近快照与（如填写）DeepSeek API Key；请勿公开分享该文件。

---

## 从源码构建

需要 Windows x64 环境下的 [Node.js](https://nodejs.org/)（推荐 22+）和 [pnpm](https://pnpm.io/)：

```powershell
git clone https://github.com/Lucy-xiang-a/codex.and.deepseek_quota_tools-v1.03.git
cd codex.and.deepseek_quota_tools-v1.03
pnpm install --frozen-lockfile
pnpm test
pnpm dev
```

构建 Windows x64 免安装便携版：

```powershell
pnpm package:win
```

构建产物输出在 `release-final/`：`win-unpacked/Codex 额度.exe` 可直接运行，同时生成便携压缩包 `Codex-Quota-1.1.0-win-x64.zip`。GitHub 发布标签为 **v1.10**，对应程序版本 **1.1.0**。
