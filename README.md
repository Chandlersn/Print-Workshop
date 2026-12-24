<h1 align="center">批印坊 PrintPress</h1>

<p align="center">
  <strong>用一份 Excel 名单，批量制作证书、桌牌和参会证。</strong><br>
  在 Windows 本机离线排版、配图和补印。可导出 PDF、逐人存图或直接打印。
</p>

<p align="center">
  <a href="https://github.com/Chandlersn/Print-Workshop/releases/download/v1.3.0/PrintPress-1.3.0-Setup.exe"><strong>下载 Windows x64 安装包 · v1.3.0</strong></a><br>
  <a href="https://github.com/Chandlersn/Print-Workshop/releases/latest">最新发布</a> ·
  <a href="docs/使用说明.md">使用手册</a> ·
  <a href="docs/assets/spring-design-week.csv">示例名单</a> ·
  <a href="https://github.com/Chandlersn/Print-Workshop/issues">反馈问题</a>
</p>

<p align="center">
  <a href="https://github.com/Chandlersn/Print-Workshop/releases/download/v1.3.0/PrintPress-1.3.0-Promo-1080p.mp4">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/printpress-v1.3-cover.webp">
      <img src="docs/assets/printpress-v1.3.webp" width="768" alt="《一份名单，整场就绪》静音预览。批量排参会证、智能抠图、改名后单独补印。点击下载 1080p 有声原片。">
    </picture>
  </a>
</p>

<p align="center">
  <strong>《一份名单，整场就绪》</strong> · 44 秒 · 下载有声原片
  <a href="https://github.com/Chandlersn/Print-Workshop/releases/download/v1.3.0/PrintPress-1.3.0-Promo-1080p.mp4">1080p（24 MB）</a> ·
  <a href="https://github.com/Chandlersn/Print-Workshop/releases/download/v1.3.0/PrintPress-1.3.0-Promo-4K60.mp4">4K 60 fps（113 MB）</a>
</p>

## 第一次用，先导出 12 页证书

安装包约 457 MB，含离线模型和字体。当前版本未签名，安装前可按[发布页的 SHA256SUMS.txt](https://github.com/Chandlersn/Print-Workshop/releases/download/v1.3.0/SHA256SUMS.txt) 核对文件。

1. 首次打开点 **「预览示例成品」**，或在「打印中心」选「荣誉证书 · 金桂 × 示例名单」。无需准备表格、照片或打印机。
2. 翻一页，看姓名和奖项一起变化。点 **「出片预检」**，抽看第一张、最后一张和文字最长的一张。
3. 确认是 12 人、12 页，点 **「导出 PDF」**。要印到纸上，先用目标纸张按实际大小（100%）[试打一页](docs/使用说明.md#试打一页和校准打印机)。

![打印中心预览示例名单的第 1 张金桂荣誉证书，共 12 页](docs/assets/printpress-print-center.png)

## 名字改了一个字，只补一张参会证

片里的「春日设计周」有 4 位讲师和 8 位嘉宾。每人一张参会证，只有嘉宾领奖，共 **12 张参会证 + 8 张证书**。导出后，讲师「苏小雨」的名字改成了「苏晓雨」。在「我的项目」点「成品变更」，就能看到需要重做的那一张。

![交付进度显示 20 份中 19 份已出片，只有苏晓雨的参会证发生变更](docs/assets/printpress-delivery.png)

<details>
<summary><strong>用片中的 12 人名单试一次补印</strong></summary>

1. 打开[春日设计周示例名单](docs/assets/spring-design-week.csv)，点右上角的下载按钮保存 CSV。名单为虚构数据，第一行特意保留了更正前的「苏小雨」。
2. 在「制作与项目 → 快速制作」导入这份名单。先套用「参会证 · 律动」，再用**同一份已导入的名单**套用「荣誉证书 · 金桂」。核对字段并开启「印」，分别另存为常用模板。
3. 在「我的项目」里新建项目，添加两个任务。参会证选全部人员，证书在[任务设置](docs/使用说明.md#保存任务设置)中选「职务 等于 参会嘉宾」。保存项目，分别导出两份 PDF，确认进度为 **20/20**。
4. 回到「数据」，把第一行的「苏小雨」改为「苏晓雨」。打开项目，进度变为 **19/20**。在参会证任务点「只做待办」，核对姓名后另存一份 PDF，进度回到 **20/20**。

[交付进度](docs/使用说明.md#查看交付进度)按每个人、每种材料的正式输出记录计算。试打不计入进度。「只做待办」会选中未出片和成品变更的人员。「待核实」需要人工检查。要到现场发放，可点「导出全部 CSV」生成带签收栏的清单。

</details>

## 换成自己的名单

打开「制作与项目 → 快速制作」，导入 Excel（`.xlsx`、`.xls`）或 CSV。表头叫「学员姓名」也能用，在「核对模板字段」里将它对应到「姓名」即可，无需改动原表。

| 要做的成品 | 内置版式 | 对应表头 |
| --- | --- | --- |
| 荣誉证书、校园奖状 | 金桂、追光 · A4 横版，每人一页 | 姓名、奖项、单位、日期 |
| 会议桌牌 | 青岚 · A4 横版，沿中线对折 | 职务、姓名、单位 |
| 参会证 | 律动 · 85 × 54 mm，A4 每页 10 张 | 姓名、单位、职务 |
| 座位贴 | 明序 · 90 × 60 mm，A4 每页 8 张 | 考场、姓名、班级、座位号 |

**下一期活动**可以直接[复制项目](docs/使用说明.md#查看交付进度)，替换名单后沿用人员筛选、照片规则和出片设置。同一场活动收到新版表格时，用[增量更新](docs/使用说明.md#新表覆盖哪些内容)按唯一编号核对差异，确认后再写入。

## 常用工作流

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 为同名人员匹配照片 | 把工号列设为「配图」，把姓名列设为「印」。在[变量照片](docs/使用说明.md#二导入名单和匹配照片)导入 `P001.jpg`、`P002.jpg`，在底图添加变量照片框。 |
| 统一证件照的取景和背景 | [选一张做样板](docs/使用说明.md#三统一照片再调整个别人员)，把裁切、抠图和眼睛高度应用到整批。需要微调的人可以单独精修。 |
| 用自己的设计或预印证书纸 | 在[底图制作](docs/底图制作使用说明.md)导入 PSD、PSB 或图片。用[预印纸套打](docs/使用说明.md#用印好的奖状或证卡套打)时，只把可变内容印到纸上。 |
| 每人一枚二维码 | 把编号或网址字段[显示为二维码](docs/使用说明.md#每人一个二维码)，用内容最长的那条记录试打并扫码。 |
| 检查重复记录、缺图和长名字 | [出片预检](docs/使用说明.md#五出片预检与补图)可按编号查重，标记空值、缺图和文字越界。缺图可能留白，预检后还需抽看实页。 |
| 把材料交给不同的人 | 按班级[分组导出 PDF](docs/使用说明.md#按部门或班级分组导出)，或逐人导出 PNG、JPG、WebP。多种模板可合为[联合 PDF](docs/使用说明.md#多个模板合成一份-pdf)。 |
| 印双面证卡 | 在「更多出片」中选[双面打印](docs/使用说明.md#正反面配对打印)，核对正反格位和翻页边，再导出双面 PDF 或交给支持双面的打印机。 |

## 常见问题

<details>
<summary><strong>名单和照片需要上传吗？</strong></summary>

名单、照片、排版和输出都可以在本机离线处理。检查版本和下载更新需要联网。内置的 MODNet、PP-MattingV2、PP-Matting 和 BiRefNet Lite 可用同一张照片[对比效果](docs/使用说明.md#在同一张照片上对比模型)。[智能抠图](docs/使用说明.md#智能抠图与复核)会对疑难照片重试，复杂发丝和多人合照建议人工复核。

</details>

<details>
<summary><strong>要补一份旧证书，怎样保留当时的名字和版式？</strong></summary>

在「打印历史」点「查看」，从归档快照打印。点「重打」会沿用原人员范围，使用当前名单和模板。要找出整批里遗漏或有变化的人，用[智能补打](docs/使用说明.md#用智能补打查漏)。

</details>

<details>
<summary><strong>导出中断，已经保存的图片会重复生成吗？</strong></summary>

保持原目录、名单、模板和照片不变，在打印历史点[校验并续出](docs/使用说明.md#选择输出方式)。核验通过的图片会跳过。PDF 需要重新导出，直接打印中断时请先核实队列和实际出纸数量。

</details>

<details>
<summary><strong>换电脑时怎么带走项目和照片？</strong></summary>

默认数据目录为 `%APPDATA%\printpress\data`。先保存工程，等出片结束，再用「备份与恢复 → 创建本地备份」。导出到数据目录之外的成品需单独复制。**备份未加密，请妥善保管。** 只需转交一个底图工程和素材时，可导出 `.ppdesign`。

[备份与恢复指南](docs/完整备份与恢复方案.md) · [素材整理与回收站](docs/使用说明.md#八素材整理与回收站)

</details>

## 从源码运行

**当前源码版本：v1.3.0** · Windows x64 · Node.js 22 · npm

```powershell
git clone https://github.com/Chandlersn/Print-Workshop.git
Set-Location Print-Workshop
npm ci
node scripts/ensure-portrait-model.cjs
npm run electron:dev
```

模型脚本会下载并校验 Git 仓库未包含的三组权重，合计约 358 MB。`npm run build` 构建前端，`npm run dist` 在 `release/` 生成 Windows 安装包。

<details>
<summary><strong>通过 CLI 或 MCP 操作批印坊</strong></summary>

桌面端、CLI 和 MCP 共用 **142 个操作**。在仓库根目录可以先列出操作，再查看本机的名单。

```powershell
node bin/pp.cjs ops
node bin/pp.cjs dataset list
```

`npm run mcp` 启动 MCP 服务。CLI 和 MCP 默认只读，导出文件或写入数据需显式传入 `--allow-write`。同一数据目录同时只允许一个写入方。安装版也包含 `resources/cli/pp.cjs` 和 `resources/mcp/pp-mcp.cjs`。参见[连接和批量导出示例](docs/使用说明.md#十一让-agent-连接批印坊)。

</details>

<details>
<summary><strong>运行测试与性能检查</strong></summary>

| 命令 | 用途 |
| --- | --- |
| `npm test` | 运行 **70 个测试套件**，覆盖名单、照片、排版、项目、输出和数据完整性 |
| `npm run verify:desktop` | 验证桌面操作、项目复用、交付清单和自动化流程 |
| `npm run test:interaction-e2e` | 检查大名单筛选、多联模板和复杂底图交互 |
| `npm run test:grid-records-e2e` | 验证多联的照片、二维码、翻页和 PDF 格位 |
| `npm run test:fixed-image-dedupe-e2e` | 检查 PDF 中重复固定图片的复用 |
| `npm run test:audit` | 检查写入、单实例、迁移和异常处理 |
| `npm run test:soak` | 循环操作大名单、照片、底图和打印预览，可加 `-- --hours=8` 做长时间测试 |
| `npm run bench:preflight`、`npm run bench:history` | 分别测量预检和打印历史性能 |
| `node test/workspace-rehearsal.cjs` | 演练备份、恢复和导出 |

[架构与维护](docs/架构与维护.md) · [不变量契约](docs/不变量契约.md) · [v1.0.0 本地验收报告](docs/v1.0.0本地验收报告.md)

</details>

[文档目录](docs/README.md) · [设计原则](docs/第一性原理.md) · [开发路线图](docs/开发路线图.md)

## 许可与反馈

项目代码采用 MIT 许可。内置字体和模型各有适用的许可，详见[字体说明](electron/builtin-fonts/README.md)和[模型说明](build/models/NOTICE.txt)。

遇到问题请在 [Issues](https://github.com/Chandlersn/Print-Workshop/issues) 附上版本号、复现步骤和报错信息。请用虚构名单和示例照片复现，避免公开个人信息。
