# 2027《华府春晚》节目信息平台

网址：https://jmu8888.github.io/2027-gala-tickets/program/

- **布告栏**：通知公告 + 已公示节目（公开）
- **提交节目信息**：节目组填写中英文资料（公开；提交后获得专属修改链接）
- **演出管理**：导演组 / 节目组 / 技术组 / 后勤组（需工作人员口令）
- **宣传材料**：按节目汇总中英文宣传资料，可复制、导出到表格、打印（需工作人员口令）

数据存在 jmu8888@gmail.com 的 Google 表格“2027华府春晚 节目信息平台数据”，后台是 Apps Script 项目“华府春晚 节目信息平台”（代码见 `apps-script/Code.gs`）。

## 维护

- 改工作人员口令：Apps Script 项目 → 项目设置（齿轮）→ 脚本属性 → `STAFF_KEY`。口令不要写进本仓库（仓库是公开的）。
- 改了 `Code.gs`：Deploy → Manage deployments → 铅笔 → Version: New version → Deploy，网址不变。
- 只改网页 `index.html`：提交到本仓库即可，GitHub Pages 一两分钟后更新。
- Google 表单的回复可在“演出管理”里点“导入 Google 表单回复”合并进来（`FORM_SHEET_ID` 只填在 Apps Script 里）。
