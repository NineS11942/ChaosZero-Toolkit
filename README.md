# ChaosZero Toolkit

**《卡俄斯：零号梦魇》（Chaos Zero Nightmare）PC 端开源一体化启动器与工具箱**  
集成 **全局倍速**、**跳过技能动画 / 丝滑出牌**、**OpenCC 实时自动繁转简汉化（热更免维护）**、**无损等长补丁注入 / 一键还原** 与 **免 STOVE 客户端直接启动**。

> **完全免费开源声明（防盗卖）**  
> 本项目依据 **GNU GPL-3.0** 协议在 [GitHub 官方仓库](https://github.com/NineS11942/ChaosZero-Toolkit) **完全免费** 发布。  
> **如果你是从闲鱼、淘宝、拼多多或任何付费群购买获得本工具，请立即申请退款并举报倒卖商家！**

![ChaosZero Toolkit 界面预览](docs/preview.png)

---

## 核心特性

- **无损等长补丁注入与一键纯净还原**
  - 自动备份官方原版 `ssr-stove-shield.exe.orig`（客户端更新后自动归档旧备份）。
  - 仅在 PE 资源 `RES 242` 内等字节长重打包 `init.jbin` 引导字节码，**零 PE 头部结构修改**，外置脚本热更新免重复改 EXE。
  - 支持随时一键还原为官方纯净原版，自动清理外置脚本与预设文件。
- **全局倍速 & 动画跳过（局内悬浮球实时调节）**
  - 支持 `1.0x – 10.0x` 全局平滑调速，自动豁免平台心跳计时器并在灵光 / 选牌弹窗期间自动回落 `1x` 防误触。
  - **跳动画 (`F11`)**：跳过冗长技能动画、觉醒特写与过场等待，保留完整逻辑结算与受击表现。
  - **丝滑出牌 (`F8`)**：保留完整动画观感的同时消除出牌与回合切换停顿。
- **OpenCC 实时自动繁转简汉化（热更免维护）**
  - 游戏内只需选择官方「繁体中文」，运行期在文本渲染层实时自动转换为简体中文，**游戏后续热更新无需重打汉化包**，局内按 `F7` 随时切换。
- **免 STOVE 客户端直接启动**
  - 通过浏览器一次性完成 STOVE / Google OAuth 授权并将刷新令牌安全保存在本地 `stove_session.json`，后续直接拉起游戏并完成本地命名管道 IPC 握手，无需常驻臃肿的 STOVE 启动器。
- **轻量联网版本检测**
  - 启动器打开时后台只读检查 GitHub Releases 最新版本，发现新版时在顶栏温和提示，离线静默无弹窗。

---

## 局内快捷键与悬浮球

所有倍速、跳动画、丝滑出牌与繁转简设置均在 **局内悬浮控制球** 实时调节并自动记忆，无需在启动器反复配置：

| 快捷键 / 操作 | 功能说明 |
| :---: | :--- |
| **点击悬浮球** | 展开 / 收起局内触控与鼠标控制面板（支持拖拽移动位置） |
| `F12` | 显示 / 隐藏悬浮控制球 |
| `F9` | 循环切换常用倍速 |
| `F10` | 一键重置 `1.0x` 原速 |
| `F11` | 开关「跳过技能动画」模式 |
| `F8` | 开关「丝滑出牌」模式 |
| `F7` | 开关「自动繁转简」汉化 |

---

## 快速使用

### 方式一：直接下载预编译版（推荐）
1. 前往 [Releases 页面](https://github.com/NineS11942/ChaosZero-Toolkit/releases/latest) 下载最新的 `ChaosZeroToolkit.exe`。
2. 双击打开，工具会自动扫描 `ChaosZeroNightmare\bin` 目录（也可手动点击「浏览目录」）。
3. 点击 **「一键安装补丁」**，完成后即可点击 **「免 STOVE 启动游戏」**。

### 方式二：从源码运行 / 自行打包

环境要求：**Windows 10 / 11 (x64)**、**Python 3.11+**、已安装 Microsoft Edge WebView2 Runtime（Win10/11 系统通常自带）。

```powershell
# 1. 安装依赖
pip install -r requirements.txt

# 2. 构建 PC 端 speedmod.js（合并 speedmod_core.js 与 OpenCC 繁转简词库）
python speedmod/tools/build_all.py

# 3. 直接启动桌面端 GUI
python toolkit_ui/app.py

# 4. （可选）打包为单文件 ChaosZeroToolkit.exe
python toolkit_ui/build_exe.py
```

---

## 项目目录结构

```text
ChaosZero-Toolkit/
├── speedmod/
│   ├── src/
│   │   ├── speedmod_core.js       # 加速、跳动画、丝滑出牌、自动繁转简与局内悬浮球核心
│   │   └── t2s_dict.js            # 轻量化 OpenCC 繁转简词库
│   └── tools/
│       ├── build_all.py           # 构建 speedmod/dist/pc/speedmod.js
│       ├── gen_t2s_js.py          # 繁转简词库生成脚本
│       ├── patch_pc_exe.py        # SCBZ 等长资源无损注入与 .orig 还原工具
│       ├── patch_init_boot_jbin.py# V8 12.4 boot.js.bin 字节码外置脚本引导器
│       └── plpck_tool.py          # PLPcK 字典容器解析与重建工具
├── tools/
│   └── direct_launch.py           # 免 STOVE 登录授权与命名管道 IPC 启动器
├── toolkit_ui/
│   ├── app.py                     # pywebview (Edge WebView2) 桌面宿主与版本检查
│   ├── backend.py                 # 环境检测、补丁安装/还原与直连启动后端
│   ├── build_exe.py               # PyInstaller 单文件打包脚本
│   ├── assets/toolkit.ico         # 应用图标
│   └── web/                       # 启动器前端界面 (HTML / CSS / JS)
├── docs/                          # 预览图与赞赏码资源
├── requirements.txt
└── LICENSE                        # GNU GPL-3.0
```

---

## 赞赏支持

本工具由 **9S** 开发并完全免费开源。如果项目改善了你的游玩体验，欢迎微信扫码请作者喝杯咖啡：

<p align="center">
  <img src="docs/donate_qr.jpg" alt="9S 的赞赏码" width="240" />
</p>

---

## 免责声明与开源协议

- 本项目仅供技术研究、单机体验优化与无障碍简体中文化学习交流使用，不包含任何游戏原始版权资源，也不修改服务器通信校验逻辑。
- 请遵守游戏用户协议，因使用第三方工具产生的任何风险由使用者自行承担。
- 本项目基于 **[GNU General Public License v3.0](LICENSE)** 开源：任何修改或二次分发均须同样以 GPL-3.0 协议开放源代码并保留原作者署名与本声明，严禁闭源打包倒卖。
