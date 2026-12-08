#!/usr/bin/env node
/**
 * Bundle compliant PRC Order-79 5-folder accounting archive + Chinese voucher book HTML.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  computeStatements,
  computeTrialBalance,
  escapeHtml,
  fenToYuan,
  loadLedger,
  rmbToChineseUpper,
} from './ledger_core.mjs';

function parseCliArgs(argv) {
  const flags = { ledger: './opc-ledger', period: '2026', out: './archives/2026', rawInvoices: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === '--ledger') flags.ledger = argv[++i];
    else if (k === '--period') flags.period = argv[++i];
    else if (k === '--out') flags.out = argv[++i];
    else if (k === '--raw-invoices') flags.rawInvoices = argv[++i];
  }
  return flags;
}

function renderVoucherBookHtml(ledger, journals) {
  const acctMap = new Map(ledger.accounts.map((a) => [a.code, a.name]));
  const roles = ledger.profile.roles || {};
  const blocks = journals
    .map((j, idx) => {
      const ym = String(j.date || '').slice(0, 7).replace('-', '');
      const vNo = `记-${ym}-${String(idx + 1).padStart(4, '0')}`;
      const totalDebit = j.lines.reduce((s, l) => s + l.debit, 0);
      const totalCredit = j.lines.reduce((s, l) => s + l.credit, 0);
      const minRows = Math.max(4, j.lines.length);
      const rowsHtml = Array.from({ length: minRows }, (_, rIdx) => {
        const l = j.lines[rIdx];
        if (!l) return '<tr><td>&nbsp;</td><td></td><td class="num"></td><td class="num"></td></tr>';
        const subj = `${escapeHtml(l.account)} ${escapeHtml(acctMap.get(l.account) || '')}`.trim();
        return `<tr>
          <td>${escapeHtml(l.memo || j.description)}</td>
          <td>${subj}</td>
          <td class="num">${l.debit ? fenToYuan(l.debit) : ''}</td>
          <td class="num">${l.credit ? fenToYuan(l.credit) : ''}</td>
        </tr>`;
      }).join('');

      return `<section class="voucher">
        <div class="v-title">记 账 凭 证</div>
        <div class="v-meta">
          <span>核算单位：${escapeHtml(ledger.profile.companyName)}</span>
          <span>日期：${escapeHtml(j.date)}</span>
          <span>凭证号：<strong>${escapeHtml(vNo)}</strong></span>
          <span>来源：${escapeHtml(j.sourceType || 'manual')}</span>
        </div>
        <table>
          <thead>
            <tr>
              <th style="width:36%">摘 要</th>
              <th style="width:34%">会 计 科 目</th>
              <th style="width:15%">借方金额</th>
              <th style="width:15%">贷方金额</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
            <tr class="total-row">
              <td colspan="2">合 计（大写）：<strong>${escapeHtml(rmbToChineseUpper(totalDebit))}</strong></td>
              <td class="num">${fenToYuan(totalDebit)}</td>
              <td class="num">${fenToYuan(totalCredit)}</td>
            </tr>
          </tbody>
        </table>
        <div class="v-sign">
          <span>财务主管：${escapeHtml(roles.supervisor || '________')}</span>
          <span>复核：${escapeHtml(roles.reviewer || 'AI 复核')}</span>
          <span>出纳：${escapeHtml(roles.cashier || '________')}</span>
          <span>制单：${escapeHtml(roles.preparer || 'AI 制单')}</span>
        </div>
      </section>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(ledger.profile.companyName)} - 记账凭证册</title>
<style>
  body { font-family: "PingFang SC", "Microsoft YaHei", SimSun, serif; color: #1e293b; background: #f5f7fb; margin: 0; padding: 24px; }
  .voucher { background: #fff; border: 2px solid #2b4c7e; padding: 22px 26px; margin: 0 auto 24px; max-width: 820px; page-break-inside: avoid; }
  .v-title { text-align: center; font-size: 20px; font-weight: 700; letter-spacing: 8px; color: #1e3a5f; border-bottom: 3px double #2b4c7e; padding-bottom: 8px; margin-bottom: 12px; }
  .v-meta { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 10px; gap: 12px; flex-wrap: wrap; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { border: 1px solid #64748b; padding: 7px 9px; text-align: left; }
  th { background: #f1f5f9; text-align: center; color: #1e3a5f; font-weight: 600; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; font-family: ui-monospace, Menlo, monospace; }
  tr.total-row td { background: #f8fafc; font-weight: 600; }
  .v-sign { display: flex; justify-content: space-between; font-size: 12px; margin-top: 14px; color: #475569; gap: 8px; flex-wrap: wrap; }
  @media print { body { background: #fff; padding: 0; } .voucher { margin: 0 0 18px; } }
</style>
</head>
<body>${blocks || '<p style="text-align:center">暂无记账凭证</p>'}</body>
</html>`;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const flags = parseCliArgs(process.argv.slice(2));
  const year = String(flags.period).slice(0, 4);
  const ledger = loadLedger(flags.ledger);
  const outRoot = path.resolve(flags.out);

  const folders = {
    vouchers: path.join(outRoot, '01-记账凭证'),
    originals: path.join(outRoot, '02-原始发票与凭证'),
    bank: path.join(outRoot, '03-银行与支付流水'),
    settlements: path.join(outRoot, '04-业务结算与报销批'),
    tax: path.join(outRoot, '05-税务申报与财务报表'),
  };
  for (const d of Object.values(folders)) fs.mkdirSync(d, { recursive: true });

  const journals = ledger.journals
    .filter((j) => !j.reversedBy && String(j.date || '').startsWith(year))
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  fs.writeFileSync(path.join(folders.vouchers, `记账凭证册-${year}.html`), renderVoucherBookHtml(ledger, journals), 'utf8');
  fs.writeFileSync(path.join(folders.vouchers, `journals-${year}.json`), JSON.stringify(journals, null, 2), 'utf8');

  // Copy raw XML/OFD originals if directory provided
  let copiedOriginals = 0;
  if (flags.rawInvoices && fs.existsSync(flags.rawInvoices)) {
    for (const ent of fs.readdirSync(flags.rawInvoices)) {
      if (/\.(xml|ofd|pdf|txt)$/i.test(ent)) {
        fs.copyFileSync(path.join(flags.rawInvoices, ent), path.join(folders.originals, ent));
        copiedOriginals += 1;
      }
    }
  }

  fs.writeFileSync(
    path.join(folders.bank, `transactions-${year}.json`),
    JSON.stringify({ transactions: ledger.transactions, overseasSpend: ledger.overseasSpend }, null, 2),
    'utf8',
  );
  fs.writeFileSync(
    path.join(folders.settlements, `invoices-summary-${year}.json`),
    JSON.stringify(ledger.invoices, null, 2),
    'utf8',
  );

  const stmts = computeStatements(ledger, `${year}-01-01`, `${year}-12-31`);
  const tb = computeTrialBalance(ledger, `${year}-01-01`, `${year}-12-31`);
  fs.writeFileSync(path.join(folders.tax, `statements-${year}.json`), JSON.stringify(stmts, null, 2), 'utf8');

  const tbCsv = [
    ['科目编码', '科目名称', '期初余额', '本期借方', '本期贷方', '期末余额'].join(','),
    ...tb.rows.map((r) =>
      [r.code, `"${r.name}"`, fenToYuan(r.openingBalance), fenToYuan(r.periodDebit), fenToYuan(r.periodCredit), fenToYuan(r.closingBalance)].join(','),
    ),
  ].join('\r\n');
  fs.writeFileSync(path.join(folders.tax, `trial-balance-${year}.csv`), '\uFEFF' + tbCsv + '\r\n', 'utf8');

  const missingXmlWarnings = ledger.invoices
    .filter((i) => !i.hasXmlOriginal)
    .map((i) => ({ invoiceNo: i.invoiceNo, sellerName: i.sellerName, warning: '缺少 XML 结构化原件（仅有版式/PDF不符合79号令电子归档要求）' }));

  const esc = (v) => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const indexRows = [
    ['归档编号', '目录', '单据类型', '日期', '摘要', '金额(元)', '法定保管期限'],
    ...journals.map((j, idx) => [
      `ARC-V-${String(idx + 1).padStart(4, '0')}`,
      '01-记账凭证',
      '记账凭证',
      j.date,
      j.description,
      fenToYuan(j.lines.reduce((s, l) => s + l.debit, 0)),
      '30年',
    ]),
    ...ledger.invoices.map((inv, idx) => [
      `ARC-I-${String(idx + 1).padStart(4, '0')}`,
      '02-原始发票与凭证',
      inv.hasXmlOriginal ? '数电XML原件' : '发票(缺XML预警)',
      inv.invoiceDate,
      `${inv.sellerName} - ${inv.itemSummary}`,
      fenToYuan(inv.totalFen),
      '30年',
    ]),
  ];
  fs.writeFileSync(
    path.join(outRoot, 'INDEX.csv'),
    '\uFEFF' + indexRows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n',
    'utf8',
  );

  const auditSummary = {
    ok: true,
    archiveDir: outRoot,
    year,
    voucherCount: journals.length,
    invoiceCount: ledger.invoices.length,
    copiedOriginals,
    missingXmlWarningCount: missingXmlWarnings.length,
    missingXmlWarnings,
  };
  fs.writeFileSync(path.join(outRoot, 'ARCHIVE-AUDIT.json'), JSON.stringify(auditSummary, null, 2), 'utf8');
  console.log(JSON.stringify(auditSummary, null, 2));
}
