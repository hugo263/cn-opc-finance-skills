---
name: cn-accounting-archiver
description: 依据财政部、国家档案局令第 79 号《会计档案管理办法》一键生成标准 5 目录电子会计档案包，含中文大写金额《记账凭证册.html》、数电 XML 原件与海外 Receipt 归档、财务报表及 INDEX.csv 总索引。当半年/年终归档或检查 XML 原件缺失时使用。
---

# cn-accounting-archiver：财政部 79 号令电子会计档案装订

解决一人公司「有电子报表却没按法规保存电子凭证与 XML 原件」的隐患：一键打包法定 5 目录结构，并自动扫描缺失 XML 原件的发票。

## 法定 5 目录结构

- `01-记账凭证/`：标准中国记账凭证册 HTML（按期连续编号、人民币大写合计、自定义制单/复核/出纳/主管签章栏）及结构化 `journals.json`。
- `02-原始发票与凭证/`：集中归集数电 `.xml`/`.ofd` 原件与海外 SaaS Receipt；若仅有 PDF 缺 XML 原件，在 `ARCHIVE-AUDIT.json` 明确标警。
- `03-银行与支付流水/`：`transactions.json` 与 `overseas-spend.json`。
- `04-业务结算与报销批/`：合规垫款与资金往来台账汇总。
- `05-税务申报与财务报表/`：会小企 01/02/03 财报 JSON 与试算平衡表 CSV。
- 根目录 `INDEX.csv`：全部归档单据的 30 年 / 永久法定保管期限索引表。

## 执行命令

```bash
node scripts/bundle_archive.mjs --ledger ./opc-ledger --period 2026 --out ./archives/2026
```

可选参数：
- `--raw-invoices ./raw-invoices`：将指定目录中的 XML/OFD 原件一并拷贝归入 `02-原始发票与凭证/`。

法规保管期限与命名规范详见 [Order79-retention-rules.md](references/Order79-retention-rules.md)。
