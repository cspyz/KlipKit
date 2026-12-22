<div align="center">
  <img src="./public/logo.png" alt="KlipKit" width="96" height="96" />

  # KlipKit

  **轻量、私密、完全本地化的 Windows 与 macOS 剪贴板效率工作台。**

  [English](./README.md) | 简体中文

  <br />

  <img alt="Version 1.0.0" src="https://img.shields.io/badge/Version-1.0.0-4F46E5?style=flat-square" />
  <img alt="Tauri v2" src="https://img.shields.io/badge/Tauri-v2-24c8db?style=flat-square" />
  <img alt="Rust first" src="https://img.shields.io/badge/Rust-first-b7410e?style=flat-square" />
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61dafb?style=flat-square" />
  <img alt="Windows" src="https://img.shields.io/badge/Windows-supported-0078d4?style=flat-square&logo=windows&logoColor=white" />
  <img alt="macOS" src="https://img.shields.io/badge/macOS-supported-000000?style=flat-square&logo=apple&logoColor=white" />
  <img alt="License Apache-2.0" src="https://img.shields.io/badge/License-Apache--2.0-green?style=flat-square" />
</div>

---

## 界面预览

| 主剪贴板面板（`410×600`） | 偏好设置中心 · Bento 概览 |
| :---: | :---: |
| <img src="./docs/screenshots/clipboard-panel.png" alt="KlipKit 主剪贴板面板" width="420" /> | <img src="./docs/screenshots/preferences-bento.png" alt="KlipKit 偏好设置中心" width="460" /> |

| 极简 2 步快速配置向导 | macOS 桌面实景 |
| :---: | :---: |
| <img src="./docs/screenshots/onboarding.png" alt="KlipKit 首次启动 2 步快启" width="440" /> | <img src="./docs/screenshots/macos-desktop.png" alt="KlipKit macOS 桌面实景" width="460" /> |

---

## 核心亮点

KlipKit 采用 **Rust-first + Tauri v2 + React 19** 架构：剪贴板监听、SQLite FTS5 全文索引、去重、敏感内容脱敏、图片处理、全局快捷键等底层逻辑全部在 Rust 中运行，前端按窗口路由懒加载，所有数据完全保存在本地。

### 1. 专属桌面交互与视觉体系
- **紧凑主工作台（`410×600`）**：左侧 Lucide 线性导航轨（支持自定义分组与拖拽归档，底部收口 Pin 固定 / 回收站 / 设置），主列表卡片带语义色类型徽章、置顶/收藏标识与悬浮快捷操作。
- **内联筛选抽屉 + 卡片式快捷控制中心**：顶部搜索栏支持 `.*` 正则与搜索历史，展开即可按来源应用、时间范围、备注和临时排序筛选；右上角控制中心集成监听状态（暂停 5/15 分钟或持续暂停）、顺序粘贴栈、清理失效文件、重置尺寸与清空历史。
- **极简 2 步快速配置向导**：首次启动两步完成主题、4 款强调色（靛蓝 / 青碧 / 朱砂橙 / 石墨灰）、唤起快捷键（支持 Windows `Win+V` 替代）、开机自启与隐私脱敏配置。
- **顶部横向导航 + Bento 便当格设置中心**：5 个顶部胶囊标签页（概览与常规 / 采集与历史 / 外观与体验 / 快捷键 / 存储与关于），首页内置常用快捷开关矩阵、真实三段式本地存储健康条与自动备份状态卡。

### 2. 多选、批量整理与本地导出
- **全功能多选**：支持复选框、`Ctrl/Cmd+Click` 点选、`Shift+Click` 跨页连选与全选，一键批量移组、收藏、删除、合并文本复制/粘贴及加入顺序粘贴栈。
- **本地导出与文档汇总**：右键分组或选中项即可批量保存图片/文件到本地目录（自动记住上次目录），或将多条文本按序导出为单个 Markdown (`.md`) / 纯文本 (`.txt`) 文档。
- **文本差异对比 & 无损拼长图**：选中两条文本打开行级 Diff 对比窗口；选中两张及以上图片支持垂直/水平无损拼接（复制、存为新记录或导出 PNG）。
- **智能自动归类**：按内容类型、来源应用、关键词或正则配置优先级规则，支持新条目自动归组及一键回溯整理历史记录。

### 3. 独立图片查看器与离线工具箱
- **流畅看图与编辑**：支持指针中心滚轮缩放、拖拽平移、`1:1` 原图与自适应窗口、旋转（`R` / `Shift+R`）、无损翻转（`H` / `V`）与框选裁剪（`C`）。
- **轻标注与不可逆马赛克（`M`）**：内置矩形框、箭头、荧光笔与真实像素马赛克（5 色、3 档粗细、支持撤销/重做），支持 PNG / JPG / WebP 压缩质量导出。
- **无边框贴图模式（`T`）**：一键化为置顶悬浮贴图窗，支持拖拽、滚轮缩放、`Shift+滚轮` 调不透明度（`20%–100%`），双击或 `Esc` 还原。
- **离线 OCR & 二维码**：Windows 端调用本地系统 OCR 离线识字；支持文本生成二维码与图片离线扫码。

### 4. 检索、清洗、安全与稳定性
- **17 种文本清洗与格式转换**：去首尾空白、合并空行、按行去重、升/降序排列、大小写转换、JSON 美化/压缩、URL/Base64 编解码、提取 URL/邮箱/IP、去除 HTML/Markdown 标签，支持编辑窗实时预览与撤销栈。
- **7 天软删除回收站 & 顺序粘贴栈**：删除记录先入回收站并弹出 5 秒「撤销」提示，超过 7 天自动清理；粘贴栈支持 FIFO/LIFO 队列预览与逐条移除。
- **隐私脱敏与加密备份**：自动识别并遮罩私钥、Token、AWS Key、JWT 及自定义规则（5 秒临时查看原文）；支持加密 `.klipkitbak` 定时自动备份与存储专项维护（失效文件清理、孤立图片清理、历史大图压缩），并在「设置 → 存储与关于」按需提供旧版数据迁移。
- **Windows 深度稳定性增强**：同步修复置顶回车连环粘贴、软件内复制回环去重、窗口状态 `0×0` 自愈、双列虚拟滚动流畅度与管理员计划任务自启。

---

## 常用快捷键速查

### 主窗口
| 快捷键 | 说明 |
| --- | --- |
| `Enter` / `CmdOrCtrl+Enter` | 粘贴选中项 / 粘贴为纯文本 |
| `CmdOrCtrl+1..0` | 快速粘贴前 10 条 |
| `Space` | 按住预览选中项 |
| `CmdOrCtrl+C` | 复制选中项 |
| `CmdOrCtrl+O` | 打开链接 / 发送邮件 / 定位文件 |
| `CmdOrCtrl+M` | 添加或编辑备注 |
| `CmdOrCtrl+D` / `CmdOrCtrl+T` | 收藏 / 置顶 |
| `CmdOrCtrl+Backspace` | 删除选中 / 多选条目 |
| `CmdOrCtrl+Click` / `Shift+Click` | 多选切换 / 连续范围选择 |
| `CmdOrCtrl+F` | 聚焦搜索框 |
| `CmdOrCtrl+P` | 固定或取消固定窗口 |
| `CmdOrCtrl+K` / `CmdOrCtrl+,` | 快捷键速查 / 打开设置 |
| `Escape` | 逐层退出预览、多选、筛选或隐藏窗口 |

### 图片查看器
| 快捷键 | 说明 |
| --- | --- |
| `滚轮` / `+` / `-` / `0` / `1` | 缩放、适应窗口、1:1 原尺寸 |
| `Shift + 滚轮` | 调整窗口不透明度（`20%–100%`） |
| `R` / `Shift+R` | 顺时针 / 逆时针旋转 90° |
| `H` / `V` | 水平 / 垂直翻转 |
| `C` / `M` | 框选裁剪 / 轻标注与马赛克 |
| `CmdOrCtrl+Z` / `CmdOrCtrl+Shift+Z` | 标注撤销 / 重做 |
| `T` | 切换无边框贴图模式（双击或 `Esc` 还原） |

---

## 安装与从源码构建

### 方式一：直接下载使用
- **Windows 免安装单文件便携版**：下载 `KlipKit.exe`（来自 GitHub Actions `klipkit-windows-portable` 或 Releases），双击即可直接运行，无需安装。
- **安装包**：正式版提供 Windows NSIS 安装向导（`KlipKit_1.0.0_x64-setup.exe`）与 macOS `.dmg`。
  > macOS 未做 Apple 公证签名，首次打开若提示无法验证开发者，可右键选择「打开」或执行 `xattr -cr /Applications/KlipKit.app`。

### 方式二：从源码构建
环境要求：Node.js `>= 20`、pnpm `>= 10`、Rust stable（`1.96.0`，含 `clippy` / `rustfmt`）；Windows 需 MSVC 构建工具与 WebView2，macOS 需 Xcode Command Line Tools。

```bash
pnpm install
pnpm dev                        # 启动前端 + 桌面端开发模式
pnpm build                      # 仅构建前端产物
pnpm lint && pnpm tsc           # Biome 与 TypeScript 检查
pnpm tauri build --no-bundle    # 构建 Windows 单文件便携版 exe
pnpm tauri build --bundles nsis # 构建 Windows NSIS 安装包
```

---

## 相关文档

- 更新日志：[简体中文](./CHANGELOG.zh-CN.md) | [English](./CHANGELOG.md)
- 贡献指南：[贡献指南](./CONTRIBUTING.zh-CN.md) | [Contributing Guide](./CONTRIBUTING.md)
- 版权与变更说明：[NOTICE](./NOTICE)

## 开源协议与致谢

KlipKit 由 `cspyz` 独立开发维护，遵循 [Apache License 2.0](./LICENSE) 开源许可。本项目基于开源项目 [EcoPaste](https://github.com/ayangweb/EcoPaste) 演进而来，与原项目及作者无隶属关系；完整的上游版权与衍生修改声明保留在 [NOTICE](./NOTICE) 中。
