# ChaosZero Toolkit

《卡厄思梦境》（Chaos Zero Nightmare）PC 端辅助启动器。集成局内倍速、跳过动画、实时繁转简与免 STOVE 启动。

> 本工具基于 [GPL-3.0](LICENSE) 协议免费开源，仅发布于本仓库。若从任何渠道付费购得，请直接申请退款。

![预览](docs/preview.png)

## 功能

- **局内悬浮球与倍速**：进入游戏后可通过悬浮球直接调节全局倍速、跳过技能动画与丝滑出牌，设置自动保存。
- **实时繁转简**：游戏内语言选择「繁体中文」即可自动转为简体显示，日常热更新通常无需重打补丁。
- **免 STOVE 启动**：支持 STOVE 账密登录（含安全验证与二步验证）及 Google 登录，授权后可脱离 STOVE 客户端直接启动游戏。
- **备份与还原**：安装补丁时自动备份原文件，随时可一键还原为纯净原版。

### 快捷键

| 按键 | 说明 |
| :---: | :--- |
| `F12` | 显示 / 隐藏局内悬浮球 |
| `F9` / `F10` | 循环切换倍速 / 重置 `1x` 原速 |
| `F11` | 开关跳过技能动画 |
| `F8` | 开关丝滑出牌 |
| `F7` | 开关实时繁转简 |

## 使用说明

1. 在 [Releases](https://github.com/NineS11942/ChaosZero-Toolkit/releases/latest) 下载 `ChaosZeroToolkit.exe` 并运行。
2. 确认游戏 `ChaosZeroNightmare\bin` 目录（一般会自动识别，未识别可手动选择）。
3. 点击「一键安装补丁」，完成后即可「免 STOVE 启动游戏」。

如需从源码运行或自行打包（Windows 10/11，Python 3.11+）：

```powershell
pip install -r requirements.txt
python speedmod/tools/build_all.py
python toolkit_ui/app.py
# 打包单文件 EXE：python toolkit_ui/build_exe.py
```

## 赞赏

如果觉得好用，欢迎微信扫码支持。

<p align="center">
  <img src="docs/donate_qr.jpg" alt="赞赏码" width="220" />
</p>

## 说明

- 本项目仅供个人学习交流与体验优化使用，不含任何游戏官方资源文件，使用第三方工具请自行评估风险。
- 开源协议为 [GNU GPL-3.0](LICENSE)，二次修改或分发请遵守同源开源条款，禁止用于商业售卖。
