#!/usr/bin/env node
/**
 * PRC Small-Enterprise (OPC) cash-basis bookkeeping & tax-risk audit engine.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  addBalancedJournal,
  computeStatements,
  decodeBuffer,
  evaluateOpcCompliance,
  fenToYuan,
  initLedger,
  loadLedger,
  normalizeDate,
  parseCsv,
  saveLedger,
  yuanToFen,
} from './ledger_core.mjs';

function parseArgs(argv) {
  const cmd = argv[0];
  const flags = { ledger: './opc-ledger', period: '2026Q4' };
  for (let i = 1; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === '--ledger') flags.ledger = argv[++i];
    else if (k === '--company') flags.company = argv[++i];
    else if (k === '--tax-id') flags.taxId = argv[++i];
    else if (k === '--taxpayer') flags.taxpayer = argv[++i];
    else if (k === '--csv') flags.csv = argv[++i];
    else if (k === '--period') flags.period = argv[++i];
    else if (k === '--pay-from') flags.payFrom = argv[++i];
  }
  return { cmd, flags };
}

function runInit(flags) {
  const overrides = {};
  if (flags.company) overrides.companyName = flags.company;
  if (flags.taxId) overrides.taxId = flags.taxId;
  if (flags.taxpayer) overrides.taxpayerType = flags.taxpayer;
  const ledger = initLedger(flags.ledger, overrides);
  console.log(JSON.stringify({ ok: true, ledgerDir: ledger.dir, profile: ledger.profile }, null, 2));
}

function runPostInvoices(flags) {
  const ledger = loadLedger(flags.ledger);
  const payAccount = flags.payFrom || '1002';
  const threshold = ledger.profile.capexThresholdFen || 500_000;
  const posted = [];

  for (const inv of ledger.invoices) {
    if (inv.postedJournalId || inv.direction === 'output') continue;
    const isCapex = inv.totalFen >= threshold && /电脑|Mac|相机|主机|显示器|家具|设备/.test(inv.itemSummary);
    const debitAcct = isCapex ? '1601' : inv.accountCode || '560201';
    const j = addBalancedJournal(ledger, {
      date: inv.invoiceDate,
      description: `支付${inv.sellerName}-${inv.itemSummary}${isCapex ? '（≥5000元固定资产）' : ''}`,
      sourceType: 'invoice',
      externalRef: `inv:${inv.invoiceNo}`,
      hasDomesticFapiao: true,
      lines: [
        { account: debitAcct, memo: inv.itemSummary, debit: inv.totalFen, credit: 0 },
        { account: payAccount, memo: `付款-${inv.sellerName}`, debit: 0, credit: inv.totalFen },
      ],
    });
    inv.postedJournalId = j.id;
    posted.push({ invoiceNo: inv.invoiceNo, journalId: j.id, debitAcct, totalYuan: fenToYuan(inv.totalFen) });
  }

  saveLedger(ledger);
  console.log(JSON.stringify({ ok: true, postedCount: posted.length, posted }, null, 2));
}

function runPostOverseas(flags) {
  if (!flags.csv || !fs.existsSync(flags.csv)) {
    throw new Error('Missing --csv path for overseas AI/SaaS spend');
  }
  const ledger = loadLedger(flags.ledger);
  const raw = decodeBuffer(fs.readFileSync(flags.csv));
  const rows = parseCsv(raw);
  if (rows.length < 2) throw new Error('Overseas CSV has no data rows');

  const header = rows[0].map((h) => h.trim());
  const idxDate = header.findIndex((h) => /date|日期|扣款日/i.test(h));
  const idxVendor = header.findIndex((h) => /vendor|商户|名称|tool/i.test(h));
  const idxRmb = header.findIndex((h) => /rmb|cny|人民币|金额/i.test(h));
  const idxOrig = header.findIndex((h) => /usd|原币|外币/i.test(h));
  const idxReceipt = header.findIndex((h) => /receipt|凭证|单号/i.test(h));

  if (idxDate === -1 || idxVendor === -1 || idxRmb === -1) {
    throw new Error('Overseas CSV must contain columns: date(日期), vendor(商户), rmb(人民币金额)');
  }

  const posted = [];
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const date = normalizeDate(r[idxDate]);
    const vendor = r[idxVendor] || 'Overseas SaaS';
    const rmbFen = yuanToFen(r[idxRmb]);
    if (!date || rmbFen <= 0) continue;
    const orig = idxOrig >= 0 ? r[idxOrig] : '';
    const refId = idxReceipt >= 0 && r[idxReceipt] ? r[idxReceipt] : `${date}:${vendor}:${rmbFen}`;

    const j = addBalancedJournal(ledger, {
      date,
      description: `个人卡垫付海外工具-${vendor}${orig ? ` (${orig})` : ''}`,
      sourceType: 'overseas_advance',
      externalRef: `overseas:${refId}`,
      hasDomesticFapiao: false,
      nonDeductibleReason: '海外SaaS无国内合规发票，汇算清缴时作纳税调增',
      lines: [
        { account: '560202', memo: `海外订阅-${vendor}`, debit: rmbFen, credit: 0 },
        { account: '224101', memo: `股东垫款-${vendor}`, debit: 0, credit: rmbFen },
      ],
    });
    ledger.overseasSpend.push({
      date,
      vendor,
      originalCurrency: orig,
      rmbFen,
      journalId: j.id,
      hasReceiptPdf: true,
    });
    posted.push({ date, vendor, rmbYuan: fenToYuan(rmbFen), journalId: j.id });
  }

  saveLedger(ledger);
  console.log(JSON.stringify({ ok: true, postedCount: posted.length, posted }, null, 2));
}

function runAudit(flags) {
  const ledger = loadLedger(flags.ledger);
  const isQuarter = /Q[1-4]/i.test(flags.period);
  const year = flags.period.slice(0, 4);
  const fromDate = isQuarter ? `${year}-01-01` : `${year}-01-01`;
  const toDate = isQuarter
    ? (() => {
        const q = Number(flags.period.slice(-1));
        const m = q * 3;
        const d = new Date(Date.UTC(Number(year), m, 0)).getUTCDate();
        return `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      })()
    : `${year}-12-31`;

  const stmts = computeStatements(ledger, fromDate, toDate);
  const comp = evaluateOpcCompliance(ledger, flags.period);

  const alerts = [];
  if (!stmts.balanced) alerts.push({ level: 'RED', title: '试算或资产负债表不平', detail: `差额 ${fenToYuan(stmts.balanceSheetDiffFen)} 元` });
  if (comp.shareholderLoanAlert) {
    alerts.push({
      level: 'RED',
      title: '1221 股东借款跨年视同分红风险',
      detail: `当前其他应收款-股东往来余额 ${fenToYuan(comp.shareholderLoanFen)} 元，年底前未清零可能按 20% 补征个人所得税`,
    });
  }
  if (!comp.vatQuarterExempt) {
    alerts.push({
      level: 'AMBER',
      title: '季度普票收入已超 30 万免税线',
      detail: `本季收入 ${fenToYuan(comp.quarterRevenueFen)} 元，需按小规模 1% 计算缴纳增值税`,
    });
  }
  if (comp.hospitalityAddBackFen > 0) {
    alerts.push({
      level: 'AMBER',
      title: '业务招待费超税前扣除上限',
      detail: `本年招待费 ${fenToYuan(comp.annualHospitalityFen)} 元，上限 ${fenToYuan(comp.hospitalityLimitFen)} 元，预计永久调增 ${fenToYuan(comp.hospitalityAddBackFen)} 元`,
    });
  }
  if (comp.overseasUninvoicedFen > 0) {
    alerts.push({
      level: 'INFO',
      title: '海外无国内发票支出提示',
      detail: `本年无国内发票支出累计 ${fenToYuan(comp.overseasUninvoicedFen)} 元（已合规计入股东垫款 224101，可免税归还个人卡；汇算清缴时作纳税调增）`,
    });
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        period: flags.period,
        balanced: stmts.balanced,
        ytdRevenueYuan: fenToYuan(stmts.ytdRevenue),
        ytdNetProfitYuan: fenToYuan(stmts.ytdNetProfit),
        shareholderAdvanceRefundableYuan: fenToYuan(comp.shareholderAdvanceFen),
        shareholderLoanRiskYuan: fenToYuan(comp.shareholderLoanFen),
        vatRemainingExemptYuan: fenToYuan(comp.vatRemainingExemptFen),
        overseasUninvoicedYuan: fenToYuan(comp.overseasUninvoicedFen),
        alerts,
      },
      null,
      2,
    ),
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  if (cmd === 'init') runInit(flags);
  else if (cmd === 'post-invoices') runPostInvoices(flags);
  else if (cmd === 'post-overseas') runPostOverseas(flags);
  else if (cmd === 'audit') runAudit(flags);
  else {
    console.error('Usage: node bookkeep_audit.mjs <init|post-invoices|post-overseas|audit> [options]');
    process.exit(1);
  }
}
