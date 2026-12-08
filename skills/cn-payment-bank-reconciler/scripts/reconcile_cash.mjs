#!/usr/bin/env node
/**
 * Reconcile WeChat Merchant CSV, Alipay Merchant CSV (UTF-8 / GB18030),
 * and adaptive Chinese corporate bank CSVs (ICBC / CMB / CCB / generic) in integer fen.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  addBalancedJournal,
  decodeBuffer,
  fenToYuan,
  initLedger,
  loadLedger,
  normalizeDate,
  parseCsv,
  saveLedger,
  yuanToFen,
} from './ledger_core.mjs';

function findHeaderRow(rows, requiredMatchers) {
  return rows.findIndex((r) =>
    requiredMatchers.every((re) => r.some((cell) => re.test(String(cell || '')))),
  );
}

function colIndex(header, patterns) {
  for (const re of patterns) {
    const idx = header.findIndex((h) => re.test(h));
    if (idx !== -1) return idx;
  }
  return -1;
}

function parseWechatCsv(filePath, ledger) {
  const rows = parseCsv(decodeBuffer(fs.readFileSync(filePath)));
  const hIdx = findHeaderRow(rows, [/交易时间|记账时间/, /金额|收入/]);
  if (hIdx === -1) throw new Error('未能识别微信商户号账单表头（需含交易时间与金额列）');

  const header = rows[hIdx];
  const iDate = colIndex(header, [/交易时间|记账时间/]);
  const iId = colIndex(header, [/微信订单号|商户订单号|流水号/]);
  const iGross = colIndex(header, [/总金额|订单金额|应结订单金额/]);
  const iFee = colIndex(header, [/手续费/]);
  const iStatus = colIndex(header, [/交易状态|状态|交易类型/]);
  const iRefund = colIndex(header, [/退款金额/]);

  let count = 0;
  let grossTotal = 0;
  let feeTotal = 0;

  for (let i = hIdx + 1; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r.length || /^总交易|合计/.test(r[0] || '')) continue;
    const date = normalizeDate(r[iDate]);
    const grossFen = yuanToFen(r[iGross]);
    if (!date || grossFen <= 0) continue;

    const feeFen = Math.abs(iFee >= 0 ? yuanToFen(r[iFee]) : 0);
    const refundFen = iRefund >= 0 ? Math.abs(yuanToFen(r[iRefund])) : 0;
    const status = iStatus >= 0 ? r[iStatus] : 'SUCCESS';
    const orderId = (iId >= 0 && r[iId]) || `wx_${date}_${i}`;

    if (/REFUND|退款/.test(status) || refundFen > 0) {
      const refVal = refundFen || grossFen;
      addBalancedJournal(ledger, {
        date,
        description: `微信退款红冲-${orderId}`,
        sourceType: 'wechat_refund',
        externalRef: `wx_refund:${orderId}`,
        lines: [
          { account: '5001', memo: '退款冲减营业收入', debit: refVal, credit: 0 },
          { account: '101201', memo: '微信商户号退款支出', debit: 0, credit: refVal },
        ],
      });
      count += 1;
      continue;
    }

    const netFen = grossFen - feeFen;
    if (netFen <= 0) continue;
    const lines = [
      { account: '101201', memo: '微信实收净额', debit: netFen, credit: 0 },
      { account: '5001', memo: '微信营业收入', debit: 0, credit: grossFen },
    ];
    if (feeFen > 0) lines.splice(1, 0, { account: '5603', memo: '微信支付手续费', debit: feeFen, credit: 0 });

    addBalancedJournal(ledger, {
      date,
      description: `微信收款-${orderId}`,
      sourceType: 'wechat_trade',
      externalRef: `wx:${orderId}`,
      lines,
    });
    count += 1;
    grossTotal += grossFen;
    feeTotal += feeFen;
  }

  return { count, grossYuan: fenToYuan(grossTotal), feeYuan: fenToYuan(feeTotal) };
}

function parseAlipayCsv(filePath, ledger) {
  const rows = parseCsv(decodeBuffer(fs.readFileSync(filePath)));
  const hIdx = findHeaderRow(rows, [/时间|日期/, /收入|订单金额|金额/]);
  if (hIdx === -1) throw new Error('未能识别支付宝商家账单表头（需含时间与金额列）');

  const header = rows[hIdx];
  const iDate = colIndex(header, [/发生时间|入账时间|创建时间|日期/]);
  const iId = colIndex(header, [/业务流水号|支付宝交易号|商户订单号/]);
  const iType = colIndex(header, [/账务类型|类型|业务类型/]);
  const iIn = colIndex(header, [/收入（\+元）|收入金额|收入/]);
  const iOut = colIndex(header, [/支出（-元）|支出金额|支出/]);
  const iFee = colIndex(header, [/服务费|手续费/]);

  let count = 0;
  let grossTotal = 0;
  let feeTotal = 0;

  for (let i = hIdx + 1; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r.length || /^#/.test(r[0] || '') || /^合计/.test(r[0] || '')) continue;
    const date = normalizeDate(r[iDate]);
    if (!date) continue;

    const txType = iType >= 0 ? r[iType] : '';
    const inFen = iIn >= 0 ? Math.abs(yuanToFen(r[iIn])) : 0;
    const outFen = iOut >= 0 ? Math.abs(yuanToFen(r[iOut])) : 0;
    const feeFen = iFee >= 0 ? Math.abs(yuanToFen(r[iFee])) : 0;
    const txId = (iId >= 0 && r[iId]) || `ali_${date}_${i}`;

    if (/提现|转账/.test(txType) && !/交易/.test(txType)) {
      // Withdrawal handled on corporate bank match to avoid duplicate entry
      continue;
    }

    if (/退款/.test(txType) && outFen > 0) {
      addBalancedJournal(ledger, {
        date,
        description: `支付宝退款红冲-${txId}`,
        sourceType: 'alipay_refund',
        externalRef: `ali_refund:${txId}`,
        lines: [
          { account: '5001', memo: '支付宝退款冲减收入', debit: outFen, credit: 0 },
          { account: '101202', memo: '支付宝商户号退款', debit: 0, credit: outFen },
        ],
      });
      count += 1;
      continue;
    }

    if (inFen > 0) {
      // If CSV provides separate fee column alongside net or gross:
      const grossFen = inFen + (outFen > 0 && /服务费|手续费/.test(txType) ? 0 : 0);
      const actualFee = feeFen;
      const netFen = grossFen - actualFee;
      if (netFen <= 0) continue;
      const lines = [
        { account: '101202', memo: '支付宝实收净额', debit: netFen, credit: 0 },
        { account: '5001', memo: '支付宝营业收入', debit: 0, credit: grossFen },
      ];
      if (actualFee > 0) lines.splice(1, 0, { account: '5603', memo: '支付宝服务费', debit: actualFee, credit: 0 });
      addBalancedJournal(ledger, {
        date,
        description: `支付宝收款-${txId}`,
        sourceType: 'alipay_trade',
        externalRef: `ali:${txId}`,
        lines,
      });
      count += 1;
      grossTotal += grossFen;
      feeTotal += actualFee;
    }
  }

  return { count, grossYuan: fenToYuan(grossTotal), feeYuan: fenToYuan(feeTotal) };
}

function parseBankCsv(filePath, ledger) {
  const rows = parseCsv(decodeBuffer(fs.readFileSync(filePath)));
  const hIdx = findHeaderRow(rows, [/日期|时间/, /借方|贷方|支出|收入|发生额/]);
  if (hIdx === -1) throw new Error('未能识别对公银行网银表头（需含交易日期及借贷方/收支列）');

  const header = rows[hIdx];
  const iDate = colIndex(header, [/交易日期|交易时间|记账日期|日期/]);
  const iDebit = colIndex(header, [/借方发生额|支出金额|支出/]);
  const iCredit = colIndex(header, [/贷方发生额|收入金额|收入/]);
  const iSingleAmt = colIndex(header, [/发生额|交易金额/]);
  const iDir = colIndex(header, [/借贷标志|收支方向/]);
  const iParty = colIndex(header, [/对方户名|交易对方|对方账户名称/]);
  const iSummary = colIndex(header, [/摘要|用途|附言|备注/]);
  const iSerial = colIndex(header, [/流水号|回单号|凭证号/]);

  let matched = 0;
  const unmatched = [];

  for (let i = hIdx + 1; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r.length || /^合计/.test(r[0] || '')) continue;
    const date = normalizeDate(r[iDate]);
    if (!date) continue;

    let inFen = 0;
    let outFen = 0;
    if (iDebit >= 0 || iCredit >= 0) {
      outFen = iDebit >= 0 ? Math.abs(yuanToFen(r[iDebit])) : 0;
      inFen = iCredit >= 0 ? Math.abs(yuanToFen(r[iCredit])) : 0;
    } else if (iSingleAmt >= 0) {
      const val = yuanToFen(r[iSingleAmt]);
      const dir = iDir >= 0 ? r[iDir] : '';
      if (/借|出|付|-/.test(dir) || val < 0) outFen = Math.abs(val);
      else inFen = Math.abs(val);
    }

    if (inFen === 0 && outFen === 0) continue;
    const party = (iParty >= 0 ? r[iParty] : '') || '';
    const summary = (iSummary >= 0 ? r[iSummary] : '') || '';
    const serial = (iSerial >= 0 ? r[iSerial] : '') || `${date}_${i}`;
    const text = `${party} ${summary}`;

    if (inFen > 0) {
      if (/微信|财付通/.test(text)) {
        addBalancedJournal(ledger, {
          date,
          description: `微信提现到对公户-${serial}`,
          sourceType: 'bank_transfer',
          externalRef: `bank:${serial}`,
          lines: [
            { account: '1002', memo: '银行收到微信提现', debit: inFen, credit: 0 },
            { account: '101201', memo: '微信商户号提现划出', debit: 0, credit: inFen },
          ],
        });
        matched += 1;
      } else if (/支付宝/.test(text)) {
        addBalancedJournal(ledger, {
          date,
          description: `支付宝提现到对公户-${serial}`,
          sourceType: 'bank_transfer',
          externalRef: `bank:${serial}`,
          lines: [
            { account: '1002', memo: '银行收到支付宝提现', debit: inFen, credit: 0 },
            { account: '101202', memo: '支付宝商户号提现划出', debit: 0, credit: inFen },
          ],
        });
        matched += 1;
      } else if (/实收资本|投资款|注资/.test(text)) {
        addBalancedJournal(ledger, {
          date,
          description: `股东注资-${party || serial}`,
          sourceType: 'capital',
          externalRef: `bank:${serial}`,
          lines: [
            { account: '1002', memo: '收到投资款', debit: inFen, credit: 0 },
            { account: '3001', memo: '实收资本', debit: 0, credit: inFen },
          ],
        });
        matched += 1;
      } else if (/垫款|往来|借款/.test(text)) {
        addBalancedJournal(ledger, {
          date,
          description: `股东转入周转垫款-${party || serial}`,
          sourceType: 'shareholder_advance',
          externalRef: `bank:${serial}`,
          lines: [
            { account: '1002', memo: '收到股东周转垫款', debit: inFen, credit: 0 },
            { account: '224101', memo: '其他应付款-股东垫款', debit: 0, credit: inFen },
          ],
        });
        matched += 1;
      } else {
        unmatched.push({ date, direction: 'IN', amountYuan: fenToYuan(inFen), party, summary });
      }
    } else if (outFen > 0) {
      if (/归还.*垫款|还垫款/.test(text)) {
        addBalancedJournal(ledger, {
          date,
          description: `归还股东垫款-${party || serial}`,
          sourceType: 'repay_advance',
          externalRef: `bank:${serial}`,
          lines: [
            { account: '224101', memo: '冲减股东垫款', debit: outFen, credit: 0 },
            { account: '1002', memo: '银行支付归还垫款', debit: 0, credit: outFen },
          ],
        });
        matched += 1;
      } else if (/银行手续费|短信费|账户管理费|网银年费/.test(text)) {
        addBalancedJournal(ledger, {
          date,
          description: `银行手续费-${summary || serial}`,
          sourceType: 'bank_fee',
          externalRef: `bank:${serial}`,
          lines: [
            { account: '5603', memo: summary || '银行手续费', debit: outFen, credit: 0 },
            { account: '1002', memo: '扣缴银行费用', debit: 0, credit: outFen },
          ],
        });
        matched += 1;
      } else {
        unmatched.push({ date, direction: 'OUT', amountYuan: fenToYuan(outFen), party, summary });
      }
    }
  }

  return { matched, unmatchedCount: unmatched.length, unmatched };
}

function parseCliArgs(argv) {
  const flags = { ledger: './opc-ledger' };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === '--ledger') flags.ledger = argv[++i];
    else if (k === '--wechat') flags.wechat = argv[++i];
    else if (k === '--alipay') flags.alipay = argv[++i];
    else if (k === '--bank') flags.bank = argv[++i];
  }
  return flags;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const flags = parseCliArgs(process.argv.slice(2));
  if (!flags.wechat && !flags.alipay && !flags.bank) {
    console.error('Usage: node reconcile_cash.mjs --ledger ./opc-ledger [--wechat f.csv] [--alipay f.csv] [--bank f.csv]');
    process.exit(1);
  }
  const ledger = fs.existsSync(path.join(flags.ledger, 'company-profile.json'))
    ? loadLedger(flags.ledger)
    : initLedger(flags.ledger);

  const summary = { ok: true, ledgerDir: ledger.dir };
  if (flags.wechat) summary.wechat = parseWechatCsv(flags.wechat, ledger);
  if (flags.alipay) summary.alipay = parseAlipayCsv(flags.alipay, ledger);
  if (flags.bank) summary.bank = parseBankCsv(flags.bank, ledger);

  saveLedger(ledger);
  console.log(JSON.stringify(summary, null, 2));
}
