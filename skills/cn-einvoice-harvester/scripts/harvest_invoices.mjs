#!/usr/bin/env node
/**
 * Parse PRC e-fapiao XML / OFD files, filter non-invoice trip sheets,
 * validate buyer taxId, deduplicate by invoiceNo, and classify CIT deductibility.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { initLedger, loadLedger, normalizeDate, saveLedger, yuanToFen } from './ledger_core.mjs';

function extractTag(xml, tag) {
  const re = new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, 'i');
  const m = xml.match(re);
  return m ? m[1].trim() : '';
}

function extractAllTags(xml, tag) {
  const re = new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(xml)) !== null) out.push(m[1].trim());
  return out;
}

export function isSupportingTripSheet(filename = '', text = '') {
  const f = String(filename || '');
  const t = String(text || '');
  const hasInvoiceNo = /(?:发票号码|数电号码|InvoiceNumber|Fphm)[:：\s>]*\d{18,22}/i.test(t);
  if (hasInvoiceNo) return false;
  return /滴滴出行-行程单|DIDI TRAVEL|行程报销单|出行行程单/i.test(`${f}\n${t}`);
}

export function classifyDeductibility(itemSummary = '', sellerName = '') {
  const txt = `${itemSummary} ${sellerName}`;
  if (/餐饮|美食|餐厅|咖啡|奶茶|茶饮|酒店餐饮|宴请|酒水|星巴克|瑞幸/.test(txt)) {
    return { deductCategory: 'hospitality_60_5permille', accountCode: '560204' };
  }
  if (/广告|推广|宣传|投流|信息流|营销服务/.test(txt)) {
    return { deductCategory: 'advertising_15pct', accountCode: '5601' };
  }
  if (/云服务|服务器|软件|技术服务|信息技术|域名|SaaS|AI|算力/.test(txt)) {
    return { deductCategory: 'full_100', accountCode: '560202' };
  }
  if (/客运|运输|火车|铁路|机票|航空|打车|出行|住宿|旅馆/.test(txt)) {
    return { deductCategory: 'full_100', accountCode: '560203' };
  }
  return { deductCategory: 'full_100', accountCode: '560201' };
}

export function parseEinvoiceXml(xmlText) {
  const invoiceNo =
    extractTag(xmlText, 'InvoiceNumber') ||
    extractTag(xmlText, 'Fphm') ||
    extractTag(xmlText, 'EInvoiceNumber') ||
    (xmlText.match(/\b(2\d{19})\b/) || [])[1] ||
    '';
  if (!invoiceNo) return null;

  const rawDate =
    extractTag(xmlText, 'IssueTime') ||
    extractTag(xmlText, 'Kprq') ||
    extractTag(xmlText, 'IssueDate');
  const invoiceDate = normalizeDate(rawDate) || new Date().toISOString().slice(0, 10);

  const sellerName = extractTag(xmlText, 'SellerName') || extractTag(xmlText, 'XsfMc') || '未知销方';
  const buyerName = extractTag(xmlText, 'BuyerName') || extractTag(xmlText, 'GmfMc') || '';
  const buyerTaxId =
    extractTag(xmlText, 'BuyerIdNum') ||
    extractTag(xmlText, 'GmfNsrsbh') ||
    extractTag(xmlText, 'BuyerTaxNo') ||
    '';
  const sellerTaxId = extractTag(xmlText, 'SellerIdNum') || extractTag(xmlText, 'XsfNsrsbh') || '';

  const itemNames = extractAllTags(xmlText, 'ItemName').concat(extractAllTags(xmlText, 'Xmmc'));
  const itemSummary = itemNames.filter(Boolean).join('；') || extractTag(xmlText, 'Summary') || '办公及服务';

  const totalFen = yuanToFen(
    extractTag(xmlText, 'TotalTax-includedAmount') ||
      extractTag(xmlText, 'TotalAmountWithTax') ||
      extractTag(xmlText, 'Jshj') ||
      extractTag(xmlText, 'TotalAmount'),
  );
  const taxAmountFen = yuanToFen(
    extractTag(xmlText, 'TotalTaxAm') || extractTag(xmlText, 'Hjse') || extractTag(xmlText, 'TaxAmount'),
  );
  const amountExTaxFen =
    yuanToFen(extractTag(xmlText, 'TotalAmWithoutTax') || extractTag(xmlText, 'Hjje')) ||
    Math.max(0, totalFen - taxAmountFen);

  const typeText = `${extractTag(xmlText, 'InvoiceTypeName')} ${extractTag(xmlText, 'EInvoiceTag')} ${extractTag(xmlText, 'FpzlDm')}`;
  const isSpecialVat = /专用发票|专票|\b01\b|\b81\b/.test(typeText);

  const { deductCategory, accountCode } = classifyDeductibility(itemSummary, sellerName);
  return {
    invoiceNo: String(invoiceNo).trim(),
    invoiceDate,
    sellerName,
    sellerTaxId,
    buyerName,
    buyerTaxId: String(buyerTaxId).trim(),
    itemSummary,
    amountExTaxFen,
    taxAmountFen,
    totalFen: totalFen || amountExTaxFen + taxAmountFen,
    isSpecialVat,
    deductCategory,
    accountCode,
    hasXmlOriginal: true,
  };
}

function extractXmlFromOfd(ofdPath) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opc-ofd-'));
  try {
    const listing = execFileSync('unzip', ['-l', ofdPath], { encoding: 'utf8' });
    const entries = listing
      .split(/\r?\n/)
      .map((l) => (l.match(/\s(\S+\.xml)\s*$/i) || [])[1])
      .filter(Boolean)
      .sort((a, b) => (/Attachs\//i.test(a) ? -1 : /Attachs\//i.test(b) ? 1 : 0));
    for (const entry of entries) {
      if (/Attachments\.xml$/i.test(entry)) continue;
      const xml = execFileSync('unzip', ['-p', ofdPath, entry], { encoding: 'utf8' });
      const parsed = parseEinvoiceXml(xml);
      if (parsed) return parsed;
    }
    return null;
  } catch {
    return null;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function walkFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function parseCliArgs(argv) {
  const flags = { dir: '', ledger: './opc-ledger', direction: 'input', strictTaxId: true };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dir') flags.dir = argv[++i];
    else if (argv[i] === '--ledger') flags.ledger = argv[++i];
    else if (argv[i] === '--direction') flags.direction = argv[++i];
    else if (argv[i] === '--strict-tax-id') flags.strictTaxId = argv[++i] !== 'false';
  }
  return flags;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const flags = parseCliArgs(process.argv.slice(2));
  if (!flags.dir) {
    console.error('Usage: node harvest_invoices.mjs --dir <invoices_dir> [--ledger ./opc-ledger] [--direction input|output]');
    process.exit(1);
  }
  if (!fs.existsSync(flags.dir)) {
    console.error(`Invoice directory not found: ${flags.dir}`);
    process.exit(1);
  }

  const ledger = fs.existsSync(path.join(flags.ledger, 'company-profile.json'))
    ? loadLedger(flags.ledger)
    : initLedger(flags.ledger);

  const expectedTaxId = (ledger.profile.taxId || '').trim().toUpperCase();
  const files = walkFiles(path.resolve(flags.dir));

  const added = [];
  const duplicates = [];
  const skippedSupporting = [];
  const rejected = [];

  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    const base = path.basename(file);
    let parsed = null;

    if (ext === '.xml') {
      const content = fs.readFileSync(file, 'utf8');
      parsed = parseEinvoiceXml(content);
    } else if (ext === '.ofd') {
      parsed = extractXmlFromOfd(file);
    } else if (ext === '.txt') {
      const content = fs.readFileSync(file, 'utf8');
      if (isSupportingTripSheet(base, content)) {
        skippedSupporting.push({ file: base, reason: '非正式发票凭证（行程单/清单）' });
        continue;
      }
    } else {
      continue;
    }

    if (!parsed) {
      if (isSupportingTripSheet(base, '')) {
        skippedSupporting.push({ file: base, reason: '非正式发票凭证（行程单）' });
      } else {
        rejected.push({ file: base, reason: '未能解析出有效数电票号与金额' });
      }
      continue;
    }

    if (flags.direction === 'input' && flags.strictTaxId && expectedTaxId) {
      const actual = (parsed.buyerTaxId || '').trim().toUpperCase();
      if (actual && actual !== expectedTaxId) {
        rejected.push({
          file: base,
          invoiceNo: parsed.invoiceNo,
          reason: `购方税号不匹配：票面 ${actual} != 公司 ${expectedTaxId}`,
        });
        continue;
      }
    }

    if (ledger.invoices.some((i) => i.invoiceNo === parsed.invoiceNo)) {
      duplicates.push({ file: base, invoiceNo: parsed.invoiceNo });
      continue;
    }

    const record = {
      id: `inv_${String(ledger.invoices.length + 1).padStart(4, '0')}`,
      direction: flags.direction,
      ...parsed,
      sourceFile: base,
      postedJournalId: null,
    };
    ledger.invoices.push(record);
    added.push({
      invoiceNo: record.invoiceNo,
      date: record.invoiceDate,
      seller: record.sellerName,
      totalYuan: (record.totalFen / 100).toFixed(2),
      deductCategory: record.deductCategory,
      accountCode: record.accountCode,
    });
  }

  saveLedger(ledger);
  console.log(
    JSON.stringify(
      {
        ok: true,
        ledgerDir: ledger.dir,
        addedCount: added.length,
        duplicateCount: duplicates.length,
        skippedSupportingCount: skippedSupporting.length,
        rejectedCount: rejected.length,
        added,
        skippedSupporting,
        rejected,
      },
      null,
      2,
    ),
  );
}
