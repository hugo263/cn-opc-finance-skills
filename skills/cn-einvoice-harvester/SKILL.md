---
name: cn-einvoice-harvester
description: 解析中国数电发票 XML/OFD 原件、剔除滴滴行程单等非正式凭证、校验公司抬头与税号防重入池，并按企业所得税税前扣除限额自动分拣费用。当用户需要整理国内发票、识别航司铁路 OFD 或配置零成本收票邮箱时使用。
---

# cn-einvoice-harvester：中国数电票抓取、去噪与抵扣分拣

把分散在本地文件夹或企业收票邮箱里的 `.xml`、`.ofd` 发票原件自动洗成可入账的结构化台账，并拦截错抬头、重复票与非正式行程单。

## 核心规则

1. **原件唯一性**：按 20 位数电票号（或 8–20 位传统发票号）全局去重；同票号同时收到 PDF 与 XML 时保留 XML 原件。
2. **行程单去噪**：自动识别「滴滴出行-行程单」「行程报销单」等无 20 位发票号的辅助清单并跳过，防止误充当发票入账。
3. **抬头防线**：本地账套配置了 `taxId` 时，购方税号不一致的发票直接拦截进 `rejected`，不入 `invoices.json`。
4. **税法扣除分类**：
   - `full_100`：办公用品、软件/云服务、差旅交通、通信费等（100% 税前扣除，对应 `560201`/`560202`/`560203`）。
   - `hospitality_60_5permille`：餐饮、咖啡、烟酒、茶饮、礼品等（对应 `560204`，受 `min(60%, 营收5‰)` 限额约束）。
   - `advertising_15pct`：广告费、推广费、投流服务（对应 `5601`，超当年营收 15% 部分可结转）。
   - `special_vat`：标记为增值税专用发票时，小规模纳税人同样不得抵扣进项税，入账按价税合计计入成本费用。
5. **严禁灰产操作**：绝不修改、伪造发票 XML 内容，绝不把个人非业务消费发票冒充公司费用。

## 执行步骤

运行确定性脚本解析发票目录并写入 `./opc-ledger/invoices.json`：

```bash
node scripts/harvest_invoices.mjs --dir ./raw-invoices --ledger ./opc-ledger
```

可选参数：
- `--direction input|output`：指定进项收票（默认 `input`）或销项开票（`output`）。
- `--strict-tax-id false`：仅在初始化前临时跳过购方税号校验时使用。

## 邮箱自动收票与格式参考

若用户尚未建立统一收票流程或需要解析 OFD 内嵌 XML 规则，按需读取 [einvoice-and-imap-guide.md](references/einvoice-and-imap-guide.md)。
