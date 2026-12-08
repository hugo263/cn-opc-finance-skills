#!/usr/bin/env node
/**
 * Generate PRC Small Low-Profit Enterprise annual CIT settlement (A-series)
 * and June 30 AIC annual report (in 万元) interactive copyable HTML.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  computeStatements,
  escapeHtml,
  evaluateOpcCompliance,
  fenToWan,
  fenToYuan,
  loadLedger,
} from './ledger_core.mjs';

function parseCliArgs(argv) {
  const flags = { ledger: './opc-ledger', year: '2026', out: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === '--ledger') flags.ledger = argv[++i];
    else if (k === '--year') flags.year = argv[++i];
    else if (k === '--out') flags.out = argv[++i];
  }
  return flags;
}

function copyRow(lineCode, name, values, note = '') {
  const cells = values
    .map((v) => {
      const s = typeof v === 'number' ? fenToYuan(v) : String(v);
      return `<td class="num-cell"><span class="val">${escapeHtml(s)}</span><button class="copy-btn" data-copy="${escapeHtml(s)}" onclick="copyCell(this)">复制</button></td>`;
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
  const year = String(flags.year);
  const ledger = loadLedger(flags.ledger);
  const stmts = computeStatements(ledger, `${year}-01-01`, `${year}-12-31`);
  const comp = evaluateOpcCompliance(ledger, year);

  const revenueFen = stmts.ytdRevenue;
  const cogsFen = stmts.ytdCogs;
  const totalProfitFen = stmts.ytdTotalProfit;

  // Fixed assets >= 5,000 one-time CIT deduction difference (CaiShui [2018] 54)
  const faOrigFen = stmts.balanceRows.find((r) => r.line === 18)?.closing || 0;
  const faDepFen = stmts.balanceRows.find((r) => r.line === 19)?.closing || 0;
  const faOneTimeDeductFen = Math.max(0, faOrigFen - faDepFen);

  const totalAddBackFen =
    comp.overseasUninvoicedFen +
    comp.hospitalityAddBackFen +
    comp.adAddBackFen +
    comp.annualLateFeeFen;
  const totalDeductAdjFen = faOneTimeDeductFen;

  const adjustedIncomeBeforeLossFen = totalProfitFen + totalAddBackFen - totalDeductAdjFen;

  const priorLosses = ledger.profile.priorYearLossesFen || [];
  const totalPriorLossFen = priorLosses.reduce((s, p) => s + Number(p.remainingFen || 0), 0);
  const lossOffsetUsedFen =
    adjustedIncomeBeforeLossFen > 0 ? Math.min(adjustedIncomeBeforeLossFen, totalPriorLossFen) : 0;

  const taxableIncomeFen = adjustedIncomeBeforeLossFen - lossOffsetUsedFen;
  const carryforwardLossNextFen = taxableIncomeFen < 0 ? Math.abs(taxableIncomeFen) : 0;

  const stdCit25Fen = taxableIncomeFen > 0 ? Math.round(taxableIncomeFen * 0.25) : 0;
  const smallCit5Fen = taxableIncomeFen > 0 ? Math.round(taxableIncomeFen * 0.05) : 0;
  const smallReliefFen = Math.max(0, stdCit25Fen - smallCit5Fen);
  const prepaidYearFen = ledger.filingsPrepaid
    .filter((f) => String(f.year) === year && f.tax === 'cit')
    .reduce((s, f) => s + Number(f.paidFen || 0), 0);
  const finalPayOrRefundFen = smallCit5Fen - prepaidYearFen;

  const formGuide = [
    { code: 'A000000', name: '企业所得税年度纳税申报基础信息表', must: true, reason: '必填：确认小型微利资产/人数均值与行业代码' },
    { code: 'A100000', name: '中华人民共和国企业所得税年度纳税申报表（A类）', must: true, reason: '必填：年度主表' },
    { code: 'A105000', name: '纳税调整项目明细表', must: totalAddBackFen > 0 || totalDeductAdjFen > 0, reason: totalAddBackFen > 0 ? '必勾：含海外无票 AI/招待费/广宣调增' : '无纳税调整可不勾' },
    { code: 'A105080', name: '资产折旧、摊销及纳税调整明细表', must: faOrigFen > 0, reason: faOrigFen > 0 ? '必勾：申报 500 万以下设备一次性扣除' : '无固定资产可跳过' },
    { code: 'A106000', name: '企业所得税弥补亏损明细表', must: totalPriorLossFen > 0 || taxableIncomeFen < 0, reason: '有以前年度亏损或当年亏损需结转 5 年时必勾' },
    { code: 'A107040', name: '减免所得税优惠明细表', must: taxableIncomeFen > 0, reason: '有应纳税所得额享受小微 5% 优惠时必勾' },
    { code: 'A101010/A102010/A104000', name: '一般企业收入/成本/期间费用明细表', must: false, reason: '小微企业政策免填，直接跳过省 30 分钟' },
    { code: 'A107012', name: '研发费用加计扣除优惠明细表', must: false, reason: '高稽查风险，无完整研发辅助账默认不自动填报' },
  ];

  const a100000Html = [
    copyRow('第1行', '营业收入', [revenueFen], '来自利润表本年累计'),
    copyRow('第2行', '营业成本', [cogsFen], '5401 主营业务成本'),
    copyRow('第13行', '利润总额', [totalProfitFen], '账面会计利润'),
    copyRow('第15行', '加：纳税调整增加额', [totalAddBackFen], '见 A105000 合计'),
    copyRow('第16行', '减：纳税调整减少额', [totalDeductAdjFen], '含 500 万以下设备一次性扣除'),
    copyRow('第19行', '纳税调整后所得', [adjustedIncomeBeforeLossFen], '利润总额 + 调增 - 调减'),
    copyRow('第21行', '减：弥补以前年度亏损', [lossOffsetUsedFen], '见 A106000'),
    copyRow('第23行', '应纳税所得额', [taxableIncomeFen > 0 ? taxableIncomeFen : 0], '负数为当年可向后结转亏损'),
    copyRow('第24行', '税率（25%）', ['25%'], '系统自动带出'),
    copyRow('第25行', '应纳所得税额', [stdCit25Fen], '应纳税所得额 × 25%'),
    copyRow('第26行', '减：减免所得税额（A107040 小微优惠）', [smallReliefFen], '实际税负按 5%'),
    copyRow('第32行', '减：本年累计实际已预缴的所得税额', [prepaidYearFen], '四个季度 A200000 实缴合计数'),
    copyRow('第33行', '本年应补（退）所得税额', [finalPayOrRefundFen], '正数补税，负数申请退税'),
  ].join('');

  const a105000Html = [
    copyRow('海外无票', '无国内合规发票海外 AI/SaaS 支出（Claude/Cursor/OpenAI）', [comp.overseasUninvoicedFen, 0, comp.overseasUninvoicedFen], '账面已入费用，汇算全额调增'),
    copyRow('第15行', '业务招待费支出（发生额 60% 与营收 5‰ 孰低）', [comp.annualHospitalityFen, comp.hospitalityLimitFen, comp.hospitalityAddBackFen], '永久性调增不可结转'),
    copyRow('第16行', '广告费和业务宣传费支出（超营收 15%）', [comp.annualAdFen, comp.adLimitFen, comp.adAddBackFen], '超额部分可向后年度结转'),
    copyRow('第24行', '税收滞纳金、行政罚款、赞助支出', [comp.annualLateFeeFen, 0, comp.annualLateFeeFen], '不得税前扣除'),
    copyRow('设备扣除', '500万以下设备一次性税前扣除调减（A105080）', [faOrigFen, faOrigFen, -faOneTimeDeductFen], '财税〔2018〕54号'),
  ].join('');

  const totalAssetsFen = stmts.balanceRows.find((r) => r.line === 30)?.closing || 0;
  const totalLiabFen = stmts.balanceRows.find((r) => r.line === 47)?.closing || 0;
  const totalEquityFen = stmts.balanceRows.find((r) => r.line === 52)?.closing || 0;
  const taxPaidFen = stmts.incomeRows.find((r) => r.line === 31)?.ytd || 0;

  const aicRowsHtml = [
    copyRow('资产总额', '资产总额（单位：万元）', [fenToWan(totalAssetsFen)], '⚠️ 必须填万元，不要填元'),
    copyRow('负债总额', '负债总额（单位：万元）', [fenToWan(totalLiabFen)], '期末负债合计 ÷ 10000'),
    copyRow('所有者权益', '所有者权益合计（单位：万元）', [fenToWan(totalEquityFen)], '期末权益合计 ÷ 10000'),
    copyRow('营业总收入', '营业总收入（单位：万元）', [fenToWan(revenueFen)], '利润表营业收入 ÷ 10000'),
    copyRow('利润总额', '利润总额（单位：万元）', [fenToWan(totalProfitFen)], '可为负数'),
    copyRow('净利润', '净利润（单位：万元）', [fenToWan(stmts.ytdNetProfit)], '可为负数'),
    copyRow('纳税总额', '纳税总额（单位：万元）', [fenToWan(taxPaidFen)], '本年实际缴纳税费 ÷ 10000'),
  ].join('');

  const outPath = path.resolve(flags.out || `./cit-annual-${year}.html`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>年度企业所得税汇算清缴 + 工商年报一键复制工作台 · ${escapeHtml(year)}</title>
<style>
  :root { --bg:#eef3f9; --card:#fff; --ink:#1e293b; --navy:#32497f; --muted:#64748b; --border:#dbe3ef; --green:#0f766e; --red:#b91c1c; --amber:#b45309; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:"PingFang SC",-apple-system,sans-serif; background:var(--bg); color:var(--ink); padding:28px 20px 60px; }
  .shell { max-width:1120px; margin:0 auto; }
  .header { background:linear-gradient(120deg,#253864,#3b6496); color:#fff; padding:22px 28px; border-radius:16px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; }
  .header h1 { margin:0; font-size:22px; }
  .header .sub { font-size:13px; opacity:.88; margin-top:4px; }
  .tabs { display:flex; gap:8px; flex-wrap:wrap; margin:18px 0; background:#dde6f2; padding:5px; border-radius:14px; }
  .tab-btn { border:none; background:transparent; color:#475569; padding:9px 16px; border-radius:10px; font-size:14px; font-weight:600; cursor:pointer; }
  .tab-btn.active { background:#fff; color:var(--navy); box-shadow:0 1px 4px rgba(30,41,59,.12); }
  .panel { display:none; background:var(--card); border:1px solid var(--border); border-radius:16px; padding:22px 26px; }
  .panel.active { display:block; }
  .warn-banner { background:#fef2f2; border:1px solid #fca5a5; color:#7f1d1d; padding:14px 18px; border-radius:12px; font-size:13.5px; margin-bottom:16px; line-height:1.6; }
  table { width:100%; border-collapse:collapse; margin-top:10px; font-size:14px; }
  th { text-align:left; font-size:12.5px; color:var(--muted); border-bottom:2px solid var(--navy); padding:10px 8px; }
  td { border-bottom:1px solid #edf2f7; padding:11px 8px; vertical-align:middle; }
  tr.row-done { background:#f0fdf4; opacity:.72; }
  .line-no { width:90px; font-weight:600; color:var(--navy); font-variant-numeric:tabular-nums; }
  .row-check { display:flex; align-items:center; gap:8px; cursor:pointer; }
  .num-cell { white-space:nowrap; font-variant-numeric:tabular-nums; font-weight:700; }
  .copy-btn { margin-left:10px; border:1px solid #cbd5e1; background:#fff; color:var(--navy); border-radius:6px; padding:3px 10px; font-size:12px; font-weight:600; cursor:pointer; }
  .copy-btn.copied { background:var(--green); border-color:var(--green); color:#fff; }
  .note-cell { font-size:12.5px; color:var(--muted); }
  .pill { display:inline-block; padding:3px 10px; border-radius:999px; font-size:12px; font-weight:700; }
  .pill-must { background:#dcfce7; color:#166534; }
  .pill-skip { background:#f1f5f9; color:#64748b; }
</style>
</head>
<body>
<div class="shell">
  <div class="header">
    <div>
      <h1>年度企业所得税汇算清缴 & 工商年报工作台 · ${escapeHtml(year)} 年度</h1>
      <div class="sub">${escapeHtml(ledger.profile.companyName)}（税号：${escapeHtml(ledger.profile.taxId)}）· 适用小型微利 5% 优惠政策</div>
    </div>
    <div style="font-size:13px;">汇算期：次年 1/1 – 5/31 · 工商年报：6/30 前</div>
  </div>

  <div class="tabs">
    <button class="tab-btn active" onclick="showTab(0,this)">1. 小微表单勾选向导</button>
    <button class="tab-btn" onclick="showTab(1,this)">2. 主表 A100000</button>
    <button class="tab-btn" onclick="showTab(2,this)">3. 纳税调整 A105000 / A105080</button>
    <button class="tab-btn" onclick="showTab(3,this)">4. 亏损结转 A106000 & 优惠 A107040</button>
    <button class="tab-btn" onclick="showTab(4,this)">5. 工商年报复制卡（万元）</button>
  </div>

  <section class="panel active">
    <table>
      <thead><tr><th>表号</th><th>表单名称</th><th>是否勾选</th><th>判断依据</th></tr></thead>
      <tbody>
        ${formGuide
          .map(
            (g) => `<tr>
              <td class="line-no">${escapeHtml(g.code)}</td>
              <td>${escapeHtml(g.name)}</td>
              <td><span class="pill ${g.must ? 'pill-must' : 'pill-skip'}">${g.must ? '✓ 勾选填报' : '✕ 跳过不填'}</span></td>
              <td class="note-cell">${escapeHtml(g.reason)}</td>
            </tr>`,
          )
          .join('')}
      </tbody>
    </table>
  </section>

  <section class="panel">
    <table>
      <thead><tr><th>行次</th><th>A100000 年度主表项目</th><th>填报金额（元）</th><th>口径说明</th></tr></thead>
      <tbody>${a100000Html}</tbody>
    </table>
  </section>

  <section class="panel">
    <table>
      <thead><tr><th>项次</th><th>纳税调整项目</th><th>账载金额</th><th>税收金额</th><th>调增(+) / 调减(-)</th><th>政策说明</th></tr></thead>
      <tbody>${a105000Html}</tbody>
    </table>
  </section>

  <section class="panel">
    <table>
      <thead><tr><th>表号/行次</th><th>亏损弥补与小微减免项目</th><th>金额（元）</th><th>说明</th></tr></thead>
      <tbody>
        ${copyRow('A106000', '以前年度待弥补亏损总额', [totalPriorLossFen], '最长可向后结转 5 个纳税年度')}
        ${copyRow('A106000', '本年弥补以前年度亏损额', [lossOffsetUsedFen], '抵减本年应纳税所得额')}
        ${copyRow('A106000', '本年新增可结转以后年度亏损', [carryforwardLossNextFen], '若当年亏损，未来 5 年盈利可免税抵扣')}
        ${copyRow('A107040', '符合条件的小型微利企业减免所得税额', [smallReliefFen], '25% 减按 5% 实际税负')}
      </tbody>
    </table>
  </section>

  <section class="panel">
    <div class="warn-banner">
      <strong>⚠️ 填报国家企业信用信息公示系统（6月30日前）防错提醒：</strong><br />
      工商年报系统所有资产、收入、利润栏次的默认单位全部是<strong>【万元】</strong>！下面所有数值已为你自动除以 10,000 换算好，直接点击「复制」粘贴即可。
    </div>
    <table>
      <thead><tr><th>项目</th><th>工商年报栏次</th><th>填报数值（万元）</th><th>核对提醒</th></tr></thead>
      <tbody>${aicRowsHtml}</tbody>
    </table>
  </section>
</div>

<script>
function showTab(idx, btn) {
  document.querySelectorAll('.panel').forEach((p, i) => p.classList.toggle('active', i === idx));
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
}
function toggleRowDone(cb) { cb.closest('tr').classList.toggle('row-done', cb.checked); }
async function copyCell(btn) {
  const val = btn.getAttribute('data-copy');
  try { await navigator.clipboard.writeText(val); } catch {
    const ta = document.createElement('textarea'); ta.value = val; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
  btn.classList.add('copied'); btn.textContent = '✓ 已复制';
  const cb = btn.closest('tr').querySelector('input[type="checkbox"]');
  if (cb && !cb.checked) { cb.checked = true; toggleRowDone(cb); }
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
        year,
        outHtml: outPath,
        revenueYuan: fenToYuan(revenueFen),
        totalProfitYuan: fenToYuan(totalProfitFen),
        totalAddBackYuan: fenToYuan(totalAddBackFen),
        totalDeductAdjYuan: fenToYuan(totalDeductAdjFen),
        taxableIncomeYuan: fenToYuan(taxableIncomeFen > 0 ? taxableIncomeFen : 0),
        carryforwardLossNextYuan: fenToYuan(carryforwardLossNextFen),
        smallCit5Yuan: fenToYuan(smallCit5Fen),
        finalPayOrRefundYuan: fenToYuan(finalPayOrRefundFen),
      },
      null,
      2,
    ),
  );
}
