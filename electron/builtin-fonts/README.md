# 批印坊内置中文字体

这些字体随桌面应用离线提供，保留上游完整 TTF 文件，文件名统一为应用内部资源名。每个字体的版权声明和 SIL Open Font License 1.1 条款见同目录对应的授权文本。项目代码的 MIT 许可不替代这些文件的授权。

| 字体来源 | 本地文件 | 授权文本 |
| --- | --- | --- |
| [Noto Sans SC](https://github.com/google/fonts/blob/main/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf) | [NotoSansSC.ttf](NotoSansSC.ttf) | [OFL](NotoSansSC-OFL.txt) |
| [Noto Serif SC](https://github.com/google/fonts/blob/main/ofl/notoserifsc/NotoSerifSC%5Bwght%5D.ttf) | [NotoSerifSC.ttf](NotoSerifSC.ttf) | [OFL](NotoSerifSC-OFL.txt) |
| [霞鹜文楷](https://github.com/lxgw/LxgwWenKai/blob/main/fonts/TTF/LXGWWenKai-Regular.ttf) | [LXGWWenKai.ttf](LXGWWenKai.ttf) | [OFL](LXGWWenKai-OFL.txt) |
| [Ma Shan Zheng](https://github.com/google/fonts/blob/main/ofl/mashanzheng/MaShanZheng-Regular.ttf) | [MaShanZheng.ttf](MaShanZheng.ttf) | [OFL](MaShanZheng-OFL.txt) |
| [ZCOOL QingKe HuangYou](https://github.com/google/fonts/blob/main/ofl/zcoolqingkehuangyou/ZCOOLQingKeHuangYou-Regular.ttf) | [ZCOOLQingKeHuangYou.ttf](ZCOOLQingKeHuangYou.ttf) | [OFL](ZCOOLQingKeHuangYou-OFL.txt) |

## 完整性核对

以下 SHA-256 摘要对应本次收录的原始文件。上游仓库的主分支可能更新，升级时请同时复核授权、文件摘要以及字形回归测试。

```text
a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da  NotoSansSC.ttf
050080d9255a86808f2945bffac582b31ef32bc36411ce29563b4961670c66f9  NotoSerifSC.ttf
2d73eea94ad808999d90c0000c239a84a33b09d4bc6ab6c5b8bbf1eda8a7fc8b  LXGWWenKai.ttf
6d2546bb189c732a8ca29af9e22457b152387d158aa459e4ac2ce1e51788b7fb  MaShanZheng.ttf
54f0c0df4308cd74cd0f2fd3494ae054dbc4a1fd6fa7d71f4807eb4cdd8b4136  ZCOOLQingKeHuangYou.ttf
```

在项目根目录运行 `npm run build` 后，运行 `npm run test:builtin-fonts-e2e -- --sample` 可核对编辑器、打印窗口与独立归档中的字形，并在 `release` 下生成一页 A4 样张。
