#!/usr/bin/env node
/**
 * End-to-end regression test across all 6 PRC OPC finance skills using synthetic data.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const demoDir = path.join(repoRoot, 'examples', 'demo-2026');
const workTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-opc-demo-'));
const ledgerDir = path.join(workTmp, 'opc-ledger');

function runSkill(skillName, scriptName, args) {
  const scriptPath = path.join(repoRoot, 'skills', skillName, 'scripts', scriptName);
  const out = execFileSync('node', [scriptPath, ...args], { encoding: 'utf8' });
  return JSON.parse(out);
}

try {
  // 1. Initialize OPC ledger
  const initRes = runSkill('cn-opc-bookkeeper', 'bookkeep_audit.mjs', [
    'init',
    '--ledger', ledgerDir,
    '--company', '示例极简科技（上海）有限公司',
    '--tax-id', '91310115MA1K00000X',
  ]);
  assert.equal(initRes.ok, true);

  // 2. Harvest e-fapiao XMLs (validates taxId rejection & trip sheet filtering)
  const harvRes = runSkill('cn-einvoice-harvester', 'harvest_invoices.mjs', [
    '--dir', path.join(demoDir, 'raw-invoices'),
    '--ledger', ledgerDir,
  ]);
  assert.equal(harvRes.addedCount, 2, 'Expected 2 valid invoices');
  assert.equal(harvRes.skippedSupportingCount, 1, 'Expected 1 trip sheet skipped');
  assert.equal(harvRes.rejectedCount, 1, 'Expected 1 mismatched taxId rejected');

  // 3. Reconcile WeChat + Alipay + Bank CSVs
  const recRes = runSkill('cn-payment-bank-reconciler', 'reconcile_cash.mjs', [
    '--ledger', ledgerDir,
    '--wechat', path.join(demoDir, 'wechat_tradebill.csv'),
    '--alipay', path.join(demoDir, 'alipay_merchant.csv'),
    '--bank', path.join(demoDir, 'bank_statement.csv'),
  ]);
  assert.equal(recRes.wechat.grossYuan, '5000.00');
  assert.equal(recRes.alipay.grossYuan, '3000.00');
  assert.equal(recRes.bank.matched, 3);

  // 4. Post invoices + overseas AI spend + run audit
  const invPost = runSkill('cn-opc-bookkeeper', 'bookkeep_audit.mjs', [
    'post-invoices',
    '--ledger', ledgerDir,
  ]);
  assert.equal(invPost.postedCount, 2);

  const ovPost = runSkill('cn-opc-bookkeeper', 'bookkeep_audit.mjs', [
    'post-overseas',
    '--ledger', ledgerDir,
    '--csv', path.join(demoDir, 'overseas_ai.csv'),
  ]);
  assert.equal(ovPost.postedCount, 2);

  const auditRes = runSkill('cn-opc-bookkeeper', 'bookkeep_audit.mjs', [
    'audit',
    '--ledger', ledgerDir,
    '--period', '2026Q4',
  ]);
  assert.equal(auditRes.balanced, true, 'Ledger must stay balanced');
  assert.equal(auditRes.ytdRevenueYuan, '8000.00');
  assert.equal(auditRes.overseasUninvoicedYuan, '288.00');
  assert.equal(auditRes.shareholderAdvanceRefundableYuan, '288.00');
  assert.equal(auditRes.shareholderLoanRiskYuan, '0.00');

  // 5. Generate Quarterly e-Tax HTML
  const etaxHtml = path.join(workTmp, 'etax-2026Q4.html');
  const qRes = runSkill('cn-etax-quarterly-filer', 'build_quarterly_etax.mjs', [
    '--ledger', ledgerDir,
    '--quarter', '2026Q4',
    '--out', etaxHtml,
  ]);
  assert.equal(qRes.balanced, true);
  assert.equal(qRes.vatQuarterExempt, true);
  assert.equal(qRes.taxFreeSalesYuan, '8000.00');
  const qContent = fs.readFileSync(etaxHtml, 'utf8');
  assert.match(qContent, /会小企 01 表/);
  assert.match(qContent, /会小企 02 表/);
  assert.match(qContent, /A200000/);
  assert.match(qContent, /copyCell/);

  // 6. Generate Annual CIT Settlement + AIC Report HTML
  const citHtml = path.join(workTmp, 'cit-2026.html');
  const aRes = runSkill('cn-cit-annual-settlement', 'build_annual_cit.mjs', [
    '--ledger', ledgerDir,
    '--year', '2026',
    '--out', citHtml,
  ]);
  assert.equal(aRes.revenueYuan, '8000.00');
  const aContent = fs.readFileSync(citHtml, 'utf8');
  assert.match(aContent, /A105000/);
  assert.match(aContent, /工商年报/);
  assert.match(aContent, /万元/);

  // 7. Bundle Order-79 Archive
  const arcDir = path.join(workTmp, 'archive-2026');
  const arcRes = runSkill('cn-accounting-archiver', 'bundle_archive.mjs', [
    '--ledger', ledgerDir,
    '--period', '2026',
    '--out', arcDir,
    '--raw-invoices', path.join(demoDir, 'raw-invoices'),
  ]);
  assert.equal(arcRes.voucherCount, 10);
  assert.equal(arcRes.invoiceCount, 2);
  assert.equal(arcRes.missingXmlWarningCount, 0);
  assert.ok(fs.existsSync(path.join(arcDir, 'INDEX.csv')));
  assert.ok(fs.existsSync(path.join(arcDir, '01-记账凭证', '记账凭证册-2026.html')));

  console.log(JSON.stringify({ ok: true, message: 'ALL_6_SKILLS_E2E_PASSED', auditRes, qRes, aRes, arcRes }, null, 2));
} finally {
  fs.rmSync(workTmp, { recursive: true, force: true });
}
