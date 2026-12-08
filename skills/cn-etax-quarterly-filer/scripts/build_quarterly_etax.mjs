#!/usr/bin/env node
/**
 * Generate PRC Small-Scale Taxpayer quarterly e-Tax filing package + offline copyable HTML.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  computeStatements,
  escapeHtml,
  evaluateOpcCompliance,
  fenToYuan,
  loadLedger,
  quarterRange,
} from './ledger_core.mjs';

function parseCliArgs(argv) {
  const flags = { ledger: './opc-ledger', quarter: '2026Q4', out: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === '--ledger') flags.ledger = argv[++i];
    else if (k === '--quarter') flags.quarter = argv[++i];
    else if (k === '--out') flags.out = argv[++i];
  }
  return flags;
}

function buildCopyRow(lineCode, name, values, note = '') {
  const cells = values
    .map((v) => {
      const valStr = typeof v === 'number' ? fenToYuan(v) : String(v);
      return `<td class="num-cell">
        <span class="val">${escapeHtml(valStr)}</span>
        <button class="copy-btn" data-copy="${escapeHtml(valStr)}" onclick="copyCell(this)">复制</button>
      </td>`;
    })
    .join('');
  return `<tr>
    <td class="line-no">${escapeHtml(lineCode)}</td>
    <td><label class="row-check"><input type="checkbox" onchange="toggleRowDone(this)" /> <span>${escapeHtml(name)}</span></label></td>
    ${cells}
    <td class="note-cell">${escapeHtml(note)}</td>
  </tr>`;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const flags = parseCliArgs(process.argv.slice(2));
  const q = quarterRange(flags.quarter);
  const ledger = loadLedger(flags.ledger);
  const stmts = computeStatements(ledger, q.from, q.to);
  const comp = evaluateOpcCompliance(ledger, q.label);

  // 6 Pre-flight blocker checks
  const checks = [
    {
      name: '1. 借贷试算平衡',
      pass: stmts.trialBalanced,
      detail: stmts.trialBalanced ? '所有记账凭证借贷相等' : '存在借贷不平凭证',
    },
    {
      name: '2. 资产负债表勾稽平衡',
      pass: stmts.balanceSheetDiffFen === 0,
      detail: stmts.balanceSheetDiffFen === 0 ? '资产总计 = 负债和所有者权益总计' : `差额 ${fenToYuan(stmts.balanceSheetDiffFen)} 元`,
    },
    {
      name: '3. 纳税人身份校验（小规模）',
      pass: ledger.profile.taxpayerType === 'small',
      detail: ledger.profile.taxpayerType === 'small' ? '增值税小规模纳税人' : '一般纳税人进项抵扣需人工复核',
    },
    {
      name: '4. 季度免税额度线核查（30万）',
      pass: true,
      detail: comp.vatQuarterExempt
        ? `本季普票 ${fenToYuan(comp.quarterRevenueFen)} 元（未超 30 万免税）`
        : `本季收入 ${fenToYuan(comp.quarterRevenueFen)} 元（已超 30 万，需按 1% 计税）`,
    },
    {
      name: '5. 增值税专用发票 1% 拆税检查',
      pass: true,
      detail:
        comp.quarterSpecialVatBaseFen > 0
          ? `本季开具专票不含税 ${fenToYuan(comp.quarterSpecialVatBaseFen)} 元，税额 ${fenToYuan(comp.quarterSpecialVatTaxFen)} 元`
          : '本季未开具增值税专用发票',
    },
    {
      name: '6. 1221 股东借款跨年预警',
      pass: !comp.shareholderLoanAlert,
      detail: comp.shareholderLoanAlert ? `其他应收款-股东往来余额 ${fenToYuan(comp.shareholderLoanFen)} 元，请及时归还` : '股东借款余额为 0',
    },
  ];

  // VAT & surtax calculations
  const taxFreeSalesFen = comp.vatQuarterExempt ? Math.max(0, comp.quarterRevenueFen - comp.quarterSpecialVatBaseFen) : 0;
  const taxableSales1PctFen = comp.vatQuarterExempt
    ? comp.quarterSpecialVatBaseFen
    : comp.quarterRevenueFen;
  const vatTax1PctFen = Math.round(taxableSales1PctFen * 0.01);
  const urbanTaxFen = comp.vatQuarterExempt && comp.quarterSpecialVatBaseFen === 0 ? 0 : Math.round(vatTax1PctFen * 0.07 * 0.5);
  const eduSurtaxFen = comp.vatQuarterExempt && comp.quarterSpecialVatBaseFen === 0 ? 0 : Math.round(vatTax1PctFen * 0.05 * 0.5);

  const vatRowsHtml = [
    buildCopyRow('第1栏', '应征增值税不含税销售额（3%/1%征收率）', [taxableSales1PctFen], '含专票或超30万部分'),
    buildCopyRow('第2栏', '其中：税务机关代开/自开增值税专用发票不含税销售额', [comp.quarterSpecialVatBaseFen], '专票不论金额均需缴1%'),
    buildCopyRow('第9栏', '小微企业免税销售额（季度≤30万）', [taxFreeSalesFen], '免征增值税普票销售额'),
    buildCopyRow('第15栏', '本期应纳税额（按1%减征）', [vatTax1PctFen], '财税公告2023年第19号'),
    buildCopyRow('附加1', '城市维护建设税（7%减半征收）', [urbanTaxFen], '六税两费减半'),
    buildCopyRow('附加2', '教育费附加+地方教育附加（月≤10万/季≤30万免征）', [eduSurtaxFen], '季≤30万全免两费'),
  ].join('');

  // CIT A200000 quarterly
  const ytdProfit = stmts.ytdTotalProfit;
  const stdCit25Fen = Math.max(0, Math.round(ytdProfit * 0.25));
  const actualCit5Fen = Math.max(0, Math.round(ytdProfit * 0.05));
  const smallReliefFen = Math.max(0, stdCit25Fen - actualCit5Fen);
  const prepaidPriorFen = ledger.filingsPrepaid
    .filter((f) => String(f.year) === String(q.year) && f.tax === 'cit')
    .reduce((s, f) => s + Number(f.paidFen || 0), 0);
  const dueCitFen = Math.max(0, actualCit5Fen - prepaidPriorFen);

  const emps = ledger.profile.employeesByQuarter || [1, 1, 1, 1];
  const avgEmp = (emps.slice(0, q.quarter).reduce((a, b) => a + b, 0) / q.quarter).toFixed(2);
  const openAssets = stmts.balanceRows.find((r) => r.line === 30)?.opening || 0;
  const closeAssets = stmts.balanceRows.find((r) => r.line === 30)?.closing || 0;
  const avgAssetsWan = (((openAssets + closeAssets) / 2) / 1_000_000).toFixed(2);

  const citRowsHtml = [
    buildCopyRow('第1行', '营业收入（本年累计）', [stmts.ytdRevenue], '电子税局 A200000 第1行'),
    buildCopyRow('第2行', '营业成本（本年累计）', [stmts.ytdCogs], '5401 主营业务成本'),
    buildCopyRow('第3行', '利润总额（本年累计）', [ytdProfit], '含期间费用扣减后利润'),
    buildCopyRow('第11行', '实际利润额', [ytdProfit], '按季预缴基准'),
    buildCopyRow('第12行', '税率（25%）', ['25%'], '系统自动带出'),
    buildCopyRow('第13行', '应纳所得税额（25%基准）', [stdCit25Fen], '利润总额 × 25%'),
    buildCopyRow('第14行', '减：符合条件的小型微利企业减免所得税额（减按20%按25%计税=5%实税）', [smallReliefFen], '系统自动计算核对'),
    buildCopyRow('第15行', '减：本年累计已预缴所得税额', [prepaidPriorFen], '前期季报已缴税款'),
    buildCopyRow('第16行', '本期应补（退）所得税额', [dueCitFen], '实缴约 5% 实际税负'),
    buildCopyRow('表头1', '季初季末从业人数平均值', [avgEmp], '小型微利企业判定（≤300人）'),
    buildCopyRow('表头2', '季初季末资产总额平均值（万元）', [avgAssetsWan], '单位：万元（≤5000万元）'),
  ].join('');

  const bsRowsHtml = stmts.balanceRows
    .map((r) => buildCopyRow(`行次 ${r.line}`, r.label, [r.closing, r.opening], r.total ? '合计行' : ''))
    .join('');

  const plRowsHtml = stmts.incomeRows
    .map((r) => buildCopyRow(`行次 ${r.line}`, r.label, [r.ytd, r.period], r.total ? '合计行' : ''))
    .join('');

  const cfRowsHtml = stmts.cashRows
    .map((r) => buildCopyRow(`行次 ${r.line}`, r.label, [r.ytd, r.period], r.total ? '合计行' : ''))
    .join('');

  const outPath = path.resolve(flags.out || `./etax-quarterly-${q.label}.html`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>电子税务局季报一键复制工作台 · ${escapeHtml(q.label)}</title>
<style>
  :root {
    --bg: #eef3f9;
    --card: #ffffff;
    --ink: #1e293b;
    --navy: #32497f;
    --muted: #64748b;
    --border: #dbe3ef;
    --green: #0f766e;
    --green-bg: #ecfdf5;
    --amber: #b45309;
    --amber-bg: #fffbeb;
    --red: #b91c1c;
    --red-bg: #fef2f2;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "PingFang SC", -apple-system, BlinkMacSystemFont, sans-serif; background: var(--bg); color: var(--ink); padding: 28px 20px 60px; }
  .shell { max-width: 1120px; margin: 0 auto; }
  .header { background: linear-gradient(120deg, #274276, #35679b); color: #fff; padding: 22px 28px; border-radius: 16px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; }
  .header h1 { margin: 0; font-size: 22px; font-weight: 700; }
  .header .sub { font-size: 13px; opacity: 0.88; margin-top: 4px; }
  .tabs { display: flex; gap: 8px; flex-wrap: wrap; margin: 18px 0; background: #dde6f2; padding: 5px; border-radius: 14px; }
  .tab-btn { border: none; background: transparent; color: #475569; padding: 9px 16px; border-radius: 10px; font-size: 14px; font-weight: 600; cursor: pointer; transition: 160ms ease; }
  .tab-btn.active { background: #fff; color: var(--navy); box-shadow: 0 1px 4px rgba(30,41,59,0.12); }
  .panel { display: none; background: var(--card); border: 1px solid var(--border); border-radius: 16px; padding: 22px 26px; box-shadow: 0 2px 10px rgba(50,73,127,0.05); }
  .panel.active { display: block; }
  .checks { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 12px; margin-bottom: 20px; }
  .chk { border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; background: #fafcff; }
  .chk.pass { border-left: 4px solid var(--green); }
  .chk.fail { border-left: 4px solid var(--red); background: var(--red-bg); }
  .chk-title { font-weight: 700; font-size: 14px; margin-bottom: 4px; }
  .chk-desc { font-size: 13px; color: var(--muted); }
  .alert-box { border: 1px solid #f59e0b; background: var(--amber-bg); color: #78350f; border-radius: 12px; padding: 14px 18px; font-size: 13.5px; line-height: 1.65; }
  table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 14px; }
  th { text-align: left; font-size: 12.5px; color: var(--muted); border-bottom: 2px solid var(--navy); padding: 10px 8px; }
  td { border-bottom: 1px solid #edf2f7; padding: 11px 8px; vertical-align: middle; }
  tr.row-done { background: #f0fdf4; opacity: 0.72; }
  .line-no { width: 84px; font-weight: 600; color: var(--navy); font-variant-numeric: tabular-nums; }
  .row-check { display: flex; align-items: center; gap: 8px; cursor: pointer; }
  .num-cell { white-space: nowrap; font-variant-numeric: tabular-nums; font-weight: 700; }
  .copy-btn { margin-left: 10px; border: 1px solid #cbd5e1; background: #fff; color: var(--navy); border-radius: 6px; padding: 3px 10px; font-size: 12px; font-weight: 600; cursor: pointer; }
  .copy-btn:hover { border-color: var(--navy); }
  .copy-btn.copied { background: var(--green); border-color: var(--green); color: #fff; }
  .note-cell { font-size: 12.5px; color: var(--muted); }
  h2 { font-size: 17px; margin: 18px 0 8px; color: var(--navy); }
</style>
</head>
<body>
<div class="shell">
  <div class="header">
    <div>
      <h1>电子税务局季报一键复制工作台 · ${escapeHtml(q.label)}</h1>
      <div class="sub">${escapeHtml(ledger.profile.companyName)}（税号：${escapeHtml(ledger.profile.taxId)}）· 申报属期 ${escapeHtml(q.from)} 至 ${escapeHtml(q.to)}</div>
    </div>
    <div style="font-size:13px;">点击「复制」后打钩防串行</div>
  </div>

  <div class="tabs">
    <button class="tab-btn active" onclick="showTab(0, this)">1. 报税前体检 & 防漏提醒</button>
    <button class="tab-btn" onclick="showTab(1, this)">2. 增值税及附加（小规模）</button>
    <button class="tab-btn" onclick="showTab(2, this)">3. 企业所得税季报（A200000）</button>
    <button class="tab-btn" onclick="showTab(3, this)">4. 资产负债表（会小企01表）</button>
    <button class="tab-btn" onclick="showTab(4, this)">5. 利润表 & 现金流量表</button>
  </div>

  <section class="panel active">
    <div class="checks">
      ${checks
        .map(
          (c) => `<div class="chk ${c.pass ? 'pass' : 'fail'}">
            <div class="chk-title">${c.pass ? '✅' : '❌'} ${escapeHtml(c.name)}</div>
            <div class="chk-desc">${escapeHtml(c.detail)}</div>
          </div>`,
        )
        .join('')}
    </div>
    <div class="alert-box">
      <strong>易漏税种防呆提醒（OPC 最常被罚的两项）：</strong><br />
      1. <strong>个税扣缴（每月 15 日前）</strong>：即使没发工资，也要打开「自然人电子税务局（扣缴端）」点一次零申报。<br />
      2. <strong>印花税（按季申报）</strong>：在电子税局查验是否有应税合同（如实收资本到位、技术合同、租赁合同），无应税凭证按规定作零申报。
    </div>
  </section>

  <section class="panel">
    <h2>增值税及附加税费申报表（小规模纳税人适用）</h2>
    <table>
      <thead><tr><th>栏次</th><th>项目（勾选表示已填入税局）</th><th>本期金额（元）</th><th>口径说明</th></tr></thead>
      <tbody>${vatRowsHtml}</tbody>
    </table>
  </section>

  <section class="panel">
    <h2>企业所得税月（季）度预缴纳税申报表（A200000）</h2>
    <table>
      <thead><tr><th>行次</th><th>项目</th><th>填报数值</th><th>口径说明</th></tr></thead>
      <tbody>${citRowsHtml}</tbody>
    </table>
  </section>

  <section class="panel">
    <h2>资产负债表（会小企 01 表 · 电子税局标准格式）</h2>
    <table>
      <thead><tr><th>行次</th><th>资产 / 负债与权益项目</th><th>期末余额（元）</th><th>年初余额（元）</th><th>备注</th></tr></thead>
      <tbody>${bsRowsHtml}</tbody>
    </table>
  </section>

  <section class="panel">
    <h2>利润表（会小企 02 表 · 电子税局标准格式）</h2>
    <table>
      <thead><tr><th>行次</th><th>项目</th><th>本年累计金额（元）</th><th>本期金额（元）</th><th>备注</th></tr></thead>
      <tbody>${plRowsHtml}</tbody>
    </table>
    <h2 style="margin-top:28px;">现金流量表（会小企 03 表）</h2>
    <table>
      <thead><tr><th>行次</th><th>项目</th><th>本年累计金额（元）</th><th>本期金额（元）</th><th>备注</th></tr></thead>
      <tbody>${cfRowsHtml}</tbody>
    </table>
  </section>
</div>

<script>
function showTab(idx, btn) {
  document.querySelectorAll('.panel').forEach((p, i) => p.classList.toggle('active', i === idx));
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
}
function toggleRowDone(cb) {
  cb.closest('tr').classList.toggle('row-done', cb.checked);
}
async function copyCell(btn) {
  const val = btn.getAttribute('data-copy');
  try {
    await navigator.clipboard.writeText(val);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = val;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  btn.classList.add('copied');
  btn.textContent = '✓ 已复制';
  const rowCb = btn.closest('tr').querySelector('input[type="checkbox"]');
  if (rowCb && !rowCb.checked) {
    rowCb.checked = true;
    toggleRowDone(rowCb);
  }
  setTimeout(() => { btn.classList.remove('copied'); btn.textContent = '复制'; }, 1800);
}
</script>
</body>
</html>`;

  fs.writeFileSync(outPath, html, 'utf8');
  console.log(
    JSON.stringify(
      {
        ok: true,
        quarter: q.label,
        outHtml: outPath,
        balanced: stmts.balanced,
        vatQuarterExempt: comp.vatQuarterExempt,
        taxFreeSalesYuan: fenToYuan(taxFreeSalesFen),
        taxableSales1PctYuan: fenToYuan(taxableSales1PctFen),
        ytdProfitYuan: fenToYuan(ytdProfit),
        dueCitYuan: fenToYuan(dueCitFen),
        blockers: checks.filter((c) => !c.pass),
      },
      null,
      2,
    ),
  );
}
