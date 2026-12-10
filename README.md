# ChaosZero Toolkit

自己玩《卡厄思梦境》（Chaos Zero Nightmare）PC 端顺手写的启动器小工具，懒得每次开 STOVE、看重复动画，顺带塞了个自动繁转简进去，直接开源出来大家凑合用吧。

> 免费开源（GPL-3.0），只发在这一个 GitHub 仓库。  
> 要是从闲鱼、淘宝或者什么付费群花钱买到的，直接去申请退款顺手举报一下，别给倒狗送钱。

![界面预览](docs/preview.png)

## 大概有啥功能

- 局内自带一个悬浮球（`F12` 显隐），倍速、跳技能动画（`F11`）、丝滑出牌（`F8`）、繁转简（`F7`）都能进游戏里直接调，会自动记住，省得在启动器里填一堆选项。`F9` 切倍速，`F10` 回原速。
- 繁转简是运行的时候实时转的，游戏内语言选「繁体中文」就行，平时热更新一般也不用重新折腾汉化包。
- 装补丁会自动留一份原版备份（`.orig`），不想用了随时点一下「纯净还原原版」就能退回去。
- 免 STOVE 客户端直接拉起游戏，支持 **STOVE 账密登录** 和 **Google 登录**，登过一次后凭证存本地，后面基本不用再开 STOVE。

## 怎么用

直接去右边 [Releases](https://github.com/NineS11942/ChaosZero-Toolkit/releases/latest) 下 `ChaosZeroToolkit.exe` 双击打开就行。

一般会自动扫到游戏目录，没扫到就手动选一下 `ChaosZeroNightmare\bin`。第一次先点安装补丁，装完点免 STOVE 启动游戏就完事了。

想自己从源码跑或者重新打包的话（Win10/11 + Python 3.11+）：

```powershell
pip install -r requirements.txt
python speedmod/tools/build_all.py
python toolkit_ui/app.py
# 需要单文件 exe 再跑这句
python toolkit_ui/build_exe.py
```

## 赞赏

东西免费开源，用着顺手的话欢迎微信扫码请 9S 喝杯咖啡，不扫也完全一样用。

<p align="center">
  <img src="docs/donate_qr.jpg" alt="9S 的赞赏码" width="240" />
</p>

## 杂项

- 仅作个人折腾和体验优化用，用第三方工具可能带来的风险自己兜着。
- 代码走 [GPL-3.0](LICENSE) 协议，拿去改或者二传记得按协议一起开源，别闭源拿去卖。
