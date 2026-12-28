# Scan-to-PO 本地运行指南

在本机（不需要 BTP 账号、不需要 SAP 系统）把这个 CAP 项目跑起来，一共四步。

## 前置条件

- **Node.js LTS**：项目要求 Node ≥ 18，建议装 20 或 22 的 LTS 版（`node -v` 能显示版本号即可）。本机验证环境为 Node v24 + npm 10，可正常运行。
- **CAP 开发工具（可选）**：项目已把 `@sap/cds-dk` 写进 devDependencies，`npm install` 后用 `npx cds …` 即可；想在任何目录直接敲 `cds` 命令，可全局装一次：

  ```bash
  npm install -g @sap/cds-dk
  ```

- 浏览器打开审核界面时需要联网：界面从 `ui5.sap.com` CDN 加载 SAPUI5 运行时。

## 启动步骤（在项目目录里执行）

```bash
cd btp-scan-to-po-app
npm install                              # 第一次才需要，装依赖（约 3 分钟）
npx cds deploy --to sqlite:db.sqlite     # 建本地 SQLite 数据库并导入示例数据
npm start                                # 启动服务（或 npm run watch，改代码自动重启）
```

看到 `server listening on { url: 'http://localhost:4004' }` 就是起来了。停止：在终端按 `Ctrl+C`。

## 打开什么

| 地址 | 内容 |
|---|---|
| http://localhost:4004 | 服务首页，列出所有服务和应用入口 |
| http://localhost:4004/review/webapp/index.html | Fiori 审核界面（列表 + 详情，目前是占位版式） |
| http://localhost:4004/odata/v4/scan-to-po/PurchaseRequests | 直接看申请单数据（JSON） |
| http://localhost:4004/odata/v4/scan-to-po/$metadata | OData 服务定义 |

本地用的是模拟登录（mocked auth），浏览器不会要求真实账号密码。

## 模拟数据怎么玩

- **现成示例**：数据库里预置了 1 条申请单（供应商「Lieferant B GmbH (Beispiel)」，状态 Entwurf），部署数据库时从 `db/data/scan2po-PurchaseRequests.csv` 导入。
- **提取是 Mock**：`uploadAndExtract` 不读真实 PDF，而是由 `srv/mock-dox.js` 生成固定的提取结果（10 个字段，平均置信度约 0.845，低于 0.80 的字段按需求要在界面上标黄核对）。两个入口（PDF 上传 / 拍照多页合并）走同一条流水线，只是 `sourceType` 不同。
- **建单是 Mock**：`createPurchaseOrder` 由 `srv/mock-po.js` 按真实 S/4 接口 `API_PURCHASEORDER_PROCESS_SRV` 的报文格式组装请求，成功返回模拟订单号（从 4500000123 起）。
- **失败路径**：供应商名字里带 „gesperrt" 时，建单会失败并把状态置为 Fehler、写回错误信息。
- **幂等**：同一申请单重复调 `createPurchaseOrder` 不会重复建单，会返回已有订单号。
- **完整流程**（建单 → 提取 → 核对 → 确认 → 建单）的 curl 命令在项目 `README.md` 的「Test-Aufrufe」一节里。

## 已知问题

- 状态流（提取 → 核对 → 确认 → 建单）曾因草稿表/正式表查询不一致在 `markReviewed` 处崩溃，已于 2026-12-28 修复并端到端验证通过（新建 → uploadAndExtract → markReviewed → release → createPurchaseOrder，返回模拟订单号 4500000123）。
- `@sap/cds` 8.9.x 安装时有「版本不再支持」的弃用警告，不影响本地运行，日后可升级到新版 CDS。

## 数据重置

想回到干净状态：停服务，删掉 `db.sqlite`，重新执行 `npx cds deploy --to sqlite:db.sqlite` 即可。
