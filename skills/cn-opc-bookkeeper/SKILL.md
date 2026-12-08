---
name: cn-opc-bookkeeper
description: 按中国《小企业会计准则》现金收付实现制生成平衡会计凭证，处理海外 AI/SaaS 无国内发票支出挂股东垫款（224101）免税归还，执行 5,000 元固定资产分界与 1221 股东借款跨年 20% 个税红灯巡检。当一人公司初始化账套、入账费用或做税务风险体检时使用。
---

# cn-opc-bookkeeper：一人公司现金制记账与防雷引擎

用外企财务级别的红线逻辑管好一人公司本地账套：现金制记账不搞虚头巴脑的跨期摊销，同时守住公私资金隔离与无票支出税务调增两条底线。

## 核心会计与税务不变量

1. **现金收付实现制**：收到或支付现金日直接确认收入与成本费用，不做复杂递延与预提（年终无长期挂账烦恼）。
2. **¥5,000 固定资产分界线**：单台/单件含税价 `< ¥5,000`（如键盘、显示器、手机）直接费用化计入 `560201`；`≥ ¥5,000` 计入 `1601 固定资产`（并在汇算清缴时自动标注适用 `财税〔2018〕54号` 500 万以下一次性税前扣除）。
3. **海外 AI/SaaS 个人卡支出规范**：用个人外币卡购买 Claude、Cursor、OpenAI、Cloudflare 等无国内发票工具时，记为 `借：560202 软件与云服务 / 贷：224101 其他应付款-股东垫款` 并打标 `hasDomesticFapiao: false`——公司有钱时可免税原路转回老板个人卡冲销 `224101`，同时季末/年末自动汇总做所得税调增。
4. **公私隔离红灯（`1221` 股东借款）**：严禁把股东打入的周转金误记为 `5001` 营业收入；严禁无依据公转私挂 `1221` 跨年（根据财税〔2003〕158号，跨年未还将视同分红补征 **20% 个税**）。
5. **小规模免税雷达**：实时盯防季度普票 `30 万元` 免税红线；开具专票无论金额大小均拆出 `1%` 增值税。

## 常用操作命令

```bash
# 1. 初始化本地极简账套（写入公司名、税号、小规模属性）
node scripts/bookkeep_audit.mjs init --ledger ./opc-ledger --company "示例科技（上海）有限公司" --tax-id "91310115MA1K00000X"

# 2. 将 invoices.json 中尚未入账的合格发票生成平衡凭证
node scripts/bookkeep_audit.mjs post-invoices --ledger ./opc-ledger

# 3. 批量导入海外 AI/SaaS 个人信用卡垫付清单（CSV）
node scripts/bookkeep_audit.mjs post-overseas --ledger ./opc-ledger --csv ./overseas_ai.csv

# 4. 运行账簿试算平衡 + 税务红灯全面体检（支持传季度 2026Q4 或年份 2026）
node scripts/bookkeep_audit.mjs audit --ledger ./opc-ledger --period 2026Q4
```

详细会计分录与税法条文对照按需查阅 [opc-accounting-policy.md](references/opc-accounting-policy.md)。
