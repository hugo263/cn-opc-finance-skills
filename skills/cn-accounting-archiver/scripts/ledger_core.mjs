/**
 * Zero-dependency PRC Small-Enterprise (OPC) integer-fen accounting core.
 * Compatible with both open `./opc-ledger/` directories and exported Web ledger JSON.
 */

import fs from 'node:fs';
import path from 'node:path';

export const PRC_ACCOUNTS = [
  { code: '1002', name: '银行存款', type: 'asset', normal: 'debit' },
  { code: '101201', name: '其他货币资金-微信商户号', type: 'asset', normal: 'debit' },
  { code: '101202', name: '其他货币资金-支付宝商户号', type: 'asset', normal: 'debit' },
  { code: '1122', name: '应收账款', type: 'asset', normal: 'debit' },
  { code: '1221', name: '其他应收款-股东往来', type: 'asset', normal: 'debit' },
  { code: '1601', name: '固定资产', type: 'asset', normal: 'debit' },
  { code: '1602', name: '累计折旧', type: 'asset', normal: 'credit' },
  { code: '2202', name: '应付账款', type: 'liability', normal: 'credit' },
  { code: '2211', name: '应付职工薪酬', type: 'liability', normal: 'credit' },
  { code: '2221', name: '应交税费', type: 'liability', normal: 'credit' },
  { code: '224101', name: '其他应付款-股东垫款', type: 'liability', normal: 'credit' },
  { code: '3001', name: '实收资本', type: 'equity', normal: 'credit' },
  { code: '3103', name: '本年利润', type: 'equity', normal: 'credit' },
  { code: '3104', name: '利润分配-未分配利润', type: 'equity', normal: 'credit' },
  { code: '5001', name: '主营业务收入', type: 'income', normal: 'credit' },
  { code: '5301', name: '营业外收入', type: 'income', normal: 'credit' },
  { code: '5401', name: '主营业务成本', type: 'expense', normal: 'debit' },
  { code: '5403', name: '税金及附加', type: 'expense', normal: 'debit' },
  { code: '5601', name: '销售费用-广宣费', type: 'expense', normal: 'debit' },
  { code: '560201', name: '管理费用-办公与杂费', type: 'expense', normal: 'debit' },
  { code: '560202', name: '管理费用-软件与云服务', type: 'expense', normal: 'debit' },
  { code: '560203', name: '管理费用-差旅交通', type: 'expense', normal: 'debit' },
  { code: '560204', name: '管理费用-业务招待费', type: 'expense', normal: 'debit' },
  { code: '560206', name: '管理费用-折旧费', type: 'expense', normal: 'debit' },
  { code: '5603', name: '财务费用-手续费', type: 'expense', normal: 'debit' },
  { code: '5711', name: '营业外支出', type: 'expense', normal: 'debit' },
  { code: '5801', name: '所得税费用', type: 'expense', normal: 'debit' },
];

export const DEFAULT_PROFILE = {
  companyName: '示例极简科技（上海）有限公司',
  taxId: '91310115MA1K00000X',
  taxpayerType: 'small', // 'small' | 'general'
  region: '上海',
  startDate: '2026-01-01',
  employeesByQuarter: [1, 1, 1, 1],
  capexThresholdFen: 500_000, // ¥5,000
  vatQuarterExemptionFen: 30_000_000, // ¥300,000
  citSmallLowProfitRate: 0.05,
  sixTaxTwoFeesHalf: true,
  priorYearLossesFen: [], // [{ year: 2025, remainingFen: 0 }]
  roles: {
    preparer: 'AI 制单',
    reviewer: 'AI 复核',
    cashier: '出纳',
    supervisor: '财务主管',
  },
};

export function decodeBuffer(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('gb18030').decode(buf).replace(/^\uFEFF/, '');
  }
}

export function yuanToFen(val) {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? Math.round(val * 100) : 0;
  }
  const s = String(val ?? '')
    .trim()
    .replace(/^[`'\s]+/, '')
    .replace(/[,，￥¥元\s]/g, '');
  if (!s || s === '-' || s === '--') return 0;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function fenToYuan(fen) {
  const v = Number(fen || 0) / 100;
  return v.toFixed(2);
}

export function fenToWan(fen) {
  const v = Number(fen || 0) / 1_000_000;
  return v.toFixed(4);
}

export function normalizeDate(raw) {
  const s = String(raw ?? '').trim().replace(/^`/, '');
  const m = s.match(/(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  return null;
}

export function parseCsv(text) {
  const cleaned = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',' || ch === '\t') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function rmbToChineseUpper(fenInput) {
  const fenTotal = Math.round(Math.abs(Number(fenInput || 0)));
  if (fenTotal === 0) return '零元整';
  const digits = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'];
  const units = ['', '拾', '佰', '仟'];
  const bigUnits = ['', '万', '亿', '兆'];

  const yuan = Math.floor(fenTotal / 100);
  const jiao = Math.floor((fenTotal % 100) / 10);
  const fen = fenTotal % 10;

  let out = '';
  if (yuan > 0) {
    const groups = [];
    let n = yuan;
    while (n > 0) {
      groups.push(n % 10000);
      n = Math.floor(n / 10000);
    }
    for (let g = groups.length - 1; g >= 0; g -= 1) {
      const val = groups[g];
      if (val === 0) {
        if (out && !out.endsWith('零')) out += '零';
        continue;
      }
      let seg = '';
      let zeroFlag = false;
      for (let p = 3; p >= 0; p -= 1) {
        const d = Math.floor(val / 10 ** p) % 10;
        if (d === 0) {
          if (seg) zeroFlag = true;
        } else {
          if (zeroFlag) {
            seg += '零';
            zeroFlag = false;
          }
          seg += digits[d] + units[p];
        }
      }
      if (g < groups.length - 1 && val < 1000 && out && !out.endsWith('零')) {
        out += '零';
      }
      out += seg + bigUnits[g];
    }
    out = out.replace(/零+$/, '') + '元';
  }
  if (jiao === 0 && fen === 0) {
    return (fenInput < 0 ? '负' : '') + out + '整';
  }
  if (yuan > 0 && jiao === 0) out += '零';
  if (jiao > 0) out += digits[jiao] + '角';
  if (fen > 0) out += digits[fen] + '分';
  return (fenInput < 0 ? '负' : '') + out;
}

export function initLedger(dir, profileOverrides = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const profilePath = path.join(dir, 'company-profile.json');
  const existingProfile = fs.existsSync(profilePath)
    ? JSON.parse(fs.readFileSync(profilePath, 'utf8'))
    : {};
  const profile = { ...DEFAULT_PROFILE, ...existingProfile, ...profileOverrides };

  const defaults = {
    'company-profile.json': profile,
    'accounts.json': PRC_ACCOUNTS,
    'journals.json': [],
    'invoices.json': [],
    'transactions.json': [],
    'overseas-spend.json': [],
    'filings-prepaid.json': [],
  };

  for (const [file, val] of Object.entries(defaults)) {
    const p = path.join(dir, file);
    if (!fs.existsSync(p) || (file === 'company-profile.json' && Object.keys(profileOverrides).length > 0)) {
      fs.writeFileSync(p, JSON.stringify(val, null, 2) + '\n', 'utf8');
    }
  }
  return loadLedger(dir);
}

function convertCompanyStateJson(state) {
  const rawInvoices = state.partnerFinance?.invoices || state.invoices || [];
  const invoices = rawInvoices.map((inv, i) => ({
    id: inv.id || `inv_${i + 1}`,
    invoiceNo: String(inv.invoiceNo || inv.number || ''),
    invoiceDate: inv.invoiceDate || inv.date || '',
    sellerName: inv.sellerName || inv.seller || '',
    buyerName: inv.buyerName || state.company?.name || '',
    buyerTaxId: inv.buyerTaxId || state.company?.taxId || '',
    itemSummary: inv.itemSummary || inv.description || '办公与服务',
    amountExTaxFen: Number(inv.amountExTaxFen ?? inv.totalFen ?? inv.amount ?? 0),
    taxAmountFen: Number(inv.taxAmountFen ?? 0),
    totalFen: Number(inv.totalFen ?? inv.amount ?? 0),
    isSpecialVat: Boolean(inv.isSpecialVat || /专/.test(inv.invoiceType || '')),
    deductCategory: inv.deductCategory || 'full_100',
    hasXmlOriginal: Boolean(inv.hasXmlOriginal ?? true),
    sourceFile: inv.sourceFile || '',
    postedJournalId: inv.postedJournalId || null,
  }));

  return {
    isDirectory: false,
    profile: {
      ...DEFAULT_PROFILE,
      companyName: state.company?.name || DEFAULT_PROFILE.companyName,
      taxId: state.company?.taxId || DEFAULT_PROFILE.taxId,
      taxpayerType: state.workflow?.profile?.taxpayer || 'small',
      region: state.workflow?.profile?.region || DEFAULT_PROFILE.region,
      startDate: state.company?.startDate || DEFAULT_PROFILE.startDate,
    },
    accounts: state.accounts?.length ? state.accounts : PRC_ACCOUNTS,
    journals: (state.journals || []).map((j) => ({
      ...j,
      lines: (j.lines || []).map((l) => ({
        account: l.account,
        memo: l.memo || j.description || '',
        debit: Number(l.debit || 0),
        credit: Number(l.credit || 0),
      })),
    })),
    invoices,
    transactions: state.transactions || [],
    overseasSpend: state.overseasSpend || [],
    filingsPrepaid: state.filingsPrepaid || [],
  };
}

export function loadLedger(targetPath) {
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Ledger path not found: ${abs}`);
  }
  const stat = fs.statSync(abs);
  if (stat.isFile()) {
    const raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
    if (raw.company && Array.isArray(raw.journals)) {
      return convertCompanyStateJson(raw);
    }
    throw new Error(`Unsupported JSON ledger schema in ${abs}`);
  }

  const readJson = (name, fallback) => {
    const p = path.join(abs, name);
    return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback;
  };

  return {
    isDirectory: true,
    dir: abs,
    profile: { ...DEFAULT_PROFILE, ...readJson('company-profile.json', {}) },
    accounts: readJson('accounts.json', PRC_ACCOUNTS),
    journals: readJson('journals.json', []),
    invoices: readJson('invoices.json', []),
    transactions: readJson('transactions.json', []),
    overseasSpend: readJson('overseas-spend.json', []),
    filingsPrepaid: readJson('filings-prepaid.json', []),
  };
}

export function saveLedger(ledger) {
  if (!ledger.isDirectory || !ledger.dir) {
    throw new Error('Cannot save back to read-only single-file CompanyState snapshot');
  }
  const writeJson = (name, data) =>
    fs.writeFileSync(path.join(ledger.dir, name), JSON.stringify(data, null, 2) + '\n', 'utf8');
  writeJson('company-profile.json', ledger.profile);
  writeJson('accounts.json', ledger.accounts);
  writeJson('journals.json', ledger.journals);
  writeJson('invoices.json', ledger.invoices);
  writeJson('transactions.json', ledger.transactions);
  writeJson('overseas-spend.json', ledger.overseasSpend);
  writeJson('filings-prepaid.json', ledger.filingsPrepaid);
}

export function addBalancedJournal(ledger, journalInput) {
  const lines = (journalInput.lines || []).filter((l) => l.debit > 0 || l.credit > 0);
  if (lines.length < 2) {
    throw new Error('Journal must have at least 2 non-zero lines');
  }
  const debitSum = lines.reduce((s, l) => s + Math.round(l.debit || 0), 0);
  const creditSum = lines.reduce((s, l) => s + Math.round(l.credit || 0), 0);
  if (debitSum !== creditSum || debitSum <= 0) {
    throw new Error(`Unbalanced journal (${debitSum} != ${creditSum}): ${journalInput.description}`);
  }
  if (journalInput.externalRef) {
    const dup = ledger.journals.find((j) => j.externalRef === journalInput.externalRef && !j.reversedBy);
    if (dup) return dup;
  }
  const id = journalInput.id || `j_${String(ledger.journals.length + 1).padStart(4, '0')}`;
  const entry = {
    id,
    date: journalInput.date,
    description: journalInput.description,
    sourceType: journalInput.sourceType || 'manual',
    externalRef: journalInput.externalRef || null,
    hasDomesticFapiao: journalInput.hasDomesticFapiao !== false,
    nonDeductibleReason: journalInput.nonDeductibleReason || null,
    opening: Boolean(journalInput.opening),
    reversedBy: null,
    createdAt: journalInput.createdAt || new Date().toISOString(),
    lines: lines.map((l) => ({
      account: l.account,
      memo: l.memo || journalInput.description,
      debit: Math.round(l.debit || 0),
      credit: Math.round(l.credit || 0),
    })),
  };
  ledger.journals.push(entry);
  return entry;
}

export function quarterRange(quarterStr) {
  const m = String(quarterStr).match(/^(\d{4})[-]?Q([1-4])$/i);
  if (!m) throw new Error(`Invalid quarter format: ${quarterStr} (expected e.g. 2026Q4)`);
  const year = Number(m[1]);
  const q = Number(m[2]);
  const startMonth = (q - 1) * 3 + 1;
  const endMonth = q * 3;
  const lastDay = new Date(Date.UTC(year, endMonth, 0)).getUTCDate();
  return {
    year,
    quarter: q,
    label: `${year}Q${q}`,
    from: `${year}-${String(startMonth).padStart(2, '0')}-01`,
    to: `${year}-${String(endMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    yearStart: `${year}-01-01`,
    months: [startMonth, startMonth + 1, startMonth + 2].map(
      (mo) => `${year}-${String(mo).padStart(2, '0')}`,
    ),
  };
}

export function computeTrialBalance(ledger, fromDate, toDate) {
  const acctMap = new Map(ledger.accounts.map((a) => [a.code, a]));
  const stats = new Map();
  for (const a of ledger.accounts) {
    stats.set(a.code, {
      ...a,
      openDebit: 0,
      openCredit: 0,
      periodDebit: 0,
      periodCredit: 0,
    });
  }

  let totalDebit = 0;
  let totalCredit = 0;

  for (const j of ledger.journals) {
    if (j.reversedBy) continue;
    if (j.date > toDate) continue;
    const isOpening = j.opening || j.date < fromDate;
    for (const l of j.lines) {
      if (!stats.has(l.account)) {
        const guessType = l.account.startsWith('1')
          ? 'asset'
          : l.account.startsWith('2')
            ? 'liability'
            : l.account.startsWith('3')
              ? 'equity'
              : l.account === '5001' || l.account === '5301'
                ? 'income'
                : 'expense';
        const guessNormal = guessType === 'asset' || guessType === 'expense' ? 'debit' : 'credit';
        stats.set(l.account, {
          code: l.account,
          name: acctMap.get(l.account)?.name || l.account,
          type: guessType,
          normal: guessNormal,
          openDebit: 0,
          openCredit: 0,
          periodDebit: 0,
          periodCredit: 0,
        });
      }
      const row = stats.get(l.account);
      const d = Math.round(l.debit || 0);
      const c = Math.round(l.credit || 0);
      totalDebit += d;
      totalCredit += c;
      if (isOpening) {
        row.openDebit += d;
        row.openCredit += c;
      } else {
        row.periodDebit += d;
        row.periodCredit += c;
      }
    }
  }

  const rows = [];
  for (const r of stats.values()) {
    const sign = r.normal === 'debit' ? 1 : -1;
    const openingBalance = (r.openDebit - r.openCredit) * sign;
    const periodNet = (r.periodDebit - r.periodCredit) * sign;
    const closingBalance = openingBalance + periodNet;
    rows.push({
      ...r,
      openingBalance,
      periodNet,
      closingBalance,
    });
  }

  return {
    balanced: totalDebit === totalCredit,
    totalDebit,
    totalCredit,
    rows,
  };
}

export function computeStatements(ledger, fromDate, toDate) {
  const year = toDate.slice(0, 4);
  const yearStart = `${year}-01-01`;
  const tbPeriod = computeTrialBalance(ledger, fromDate, toDate);
  const tbYtd = computeTrialBalance(ledger, yearStart, toDate);

  const byCodeYtd = new Map(tbYtd.rows.map((r) => [r.code, r]));
  const byCodePeriod = new Map(tbPeriod.rows.map((r) => [r.code, r]));

  const sumClose = (map, prefixes) =>
    [...map.values()]
      .filter((r) => prefixes.some((p) => r.code.startsWith(p)))
      .reduce((s, r) => s + r.closingBalance, 0);

  const sumOpen = (map, prefixes) =>
    [...map.values()]
      .filter((r) => prefixes.some((p) => r.code.startsWith(p)))
      .reduce((s, r) => s + r.openingBalance, 0);

  const sumNet = (map, prefixes) =>
    [...map.values()]
      .filter((r) => prefixes.some((p) => r.code.startsWith(p)))
      .reduce((s, r) => s + r.periodNet, 0);

  // Balance sheet (会小企 01 表)
  const bsCashClose = sumClose(byCodeYtd, ['1001', '1002', '1012']);
  const bsCashOpen = sumOpen(byCodeYtd, ['1001', '1002', '1012']);
  const bsArClose = sumClose(byCodeYtd, ['1122']);
  const bsArOpen = sumOpen(byCodeYtd, ['1122']);
  const bsOtherRecClose = sumClose(byCodeYtd, ['1221']);
  const bsOtherRecOpen = sumOpen(byCodeYtd, ['1221']);
  const bsCurrentAssetsClose = bsCashClose + bsArClose + bsOtherRecClose;
  const bsCurrentAssetsOpen = bsCashOpen + bsArOpen + bsOtherRecOpen;

  const bsFaOrigClose = sumClose(byCodeYtd, ['1601']);
  const bsFaOrigOpen = sumOpen(byCodeYtd, ['1601']);
  const bsFaDepClose = sumClose(byCodeYtd, ['1602']);
  const bsFaDepOpen = sumOpen(byCodeYtd, ['1602']);
  const bsFaNetClose = bsFaOrigClose - bsFaDepClose;
  const bsFaNetOpen = bsFaOrigOpen - bsFaDepOpen;
  const bsTotalAssetsClose = bsCurrentAssetsClose + bsFaNetClose;
  const bsTotalAssetsOpen = bsCurrentAssetsOpen + bsFaNetOpen;

  const bsApClose = sumClose(byCodeYtd, ['2202']);
  const bsApOpen = sumOpen(byCodeYtd, ['2202']);
  const bsPayrollClose = sumClose(byCodeYtd, ['2211']);
  const bsPayrollOpen = sumOpen(byCodeYtd, ['2211']);
  const bsTaxClose = sumClose(byCodeYtd, ['2221']);
  const bsTaxOpen = sumOpen(byCodeYtd, ['2221']);
  const bsOtherPayClose = sumClose(byCodeYtd, ['2241']);
  const bsOtherPayOpen = sumOpen(byCodeYtd, ['2241']);
  const bsTotalLiabClose = bsApClose + bsPayrollClose + bsTaxClose + bsOtherPayClose;
  const bsTotalLiabOpen = bsApOpen + bsPayrollOpen + bsTaxOpen + bsOtherPayOpen;

  const bsCapClose = sumClose(byCodeYtd, ['3001']);
  const bsCapOpen = sumOpen(byCodeYtd, ['3001']);
  // Prior year closed income/expense flows into retained earnings at year start
  const ytdRevenue = sumNet(byCodeYtd, ['5001']);
  const ytdNonOpRev = sumNet(byCodeYtd, ['5301']);
  const ytdCogs = sumNet(byCodeYtd, ['5401']);
  const ytdSurtax = sumNet(byCodeYtd, ['5403']);
  const ytdSell = sumNet(byCodeYtd, ['5601']);
  const ytdAdmin = sumNet(byCodeYtd, ['5602']);
  const ytdFin = sumNet(byCodeYtd, ['5603']);
  const ytdNonOpExp = sumNet(byCodeYtd, ['5711']);
  const ytdCit = sumNet(byCodeYtd, ['5801']);
  const ytdNetProfit =
    ytdRevenue - ytdCogs - ytdSurtax - ytdSell - ytdAdmin - ytdFin + ytdNonOpRev - ytdNonOpExp - ytdCit;

  // Prior accumulated P&L before yearStart
  const priorRetained =
    sumOpen(byCodeYtd, ['3103', '3104']) +
    sumOpen(byCodeYtd, ['5001', '5301']) -
    sumOpen(byCodeYtd, ['5401', '5403', '5601', '5602', '5603', '5711', '5801']);
  const bsRetainedOpen = priorRetained;
  const bsRetainedClose = priorRetained + ytdNetProfit;
  const bsTotalEquityClose = bsCapClose + bsRetainedClose;
  const bsTotalEquityOpen = bsCapOpen + bsRetainedOpen;
  const bsTotalLiabEqClose = bsTotalLiabClose + bsTotalEquityClose;
  const bsTotalLiabEqOpen = bsTotalLiabOpen + bsTotalEquityOpen;

  const balanceRows = [
    { line: 1, label: '货币资金', closing: bsCashClose, opening: bsCashOpen },
    { line: 4, label: '应收账款', closing: bsArClose, opening: bsArOpen },
    { line: 8, label: '其他应收款', closing: bsOtherRecClose, opening: bsOtherRecOpen },
    { line: 15, label: '流动资产合计', closing: bsCurrentAssetsClose, opening: bsCurrentAssetsOpen, total: true },
    { line: 18, label: '固定资产原价', closing: bsFaOrigClose, opening: bsFaOrigOpen },
    { line: 19, label: '减：累计折旧', closing: bsFaDepClose, opening: bsFaDepOpen },
    { line: 20, label: '固定资产账面价值', closing: bsFaNetClose, opening: bsFaNetOpen },
    { line: 29, label: '非流动资产合计', closing: bsFaNetClose, opening: bsFaNetOpen, total: true },
    { line: 30, label: '资产总计', closing: bsTotalAssetsClose, opening: bsTotalAssetsOpen, total: true },
    { line: 33, label: '应付账款', closing: bsApClose, opening: bsApOpen },
    { line: 35, label: '应付职工薪酬', closing: bsPayrollClose, opening: bsPayrollOpen },
    { line: 36, label: '应交税费', closing: bsTaxClose, opening: bsTaxOpen },
    { line: 39, label: '其他应付款', closing: bsOtherPayClose, opening: bsOtherPayOpen },
    { line: 41, label: '流动负债合计', closing: bsTotalLiabClose, opening: bsTotalLiabOpen, total: true },
    { line: 47, label: '负债合计', closing: bsTotalLiabClose, opening: bsTotalLiabOpen, total: true },
    { line: 48, label: '实收资本（或股本）', closing: bsCapClose, opening: bsCapOpen },
    { line: 51, label: '未分配利润', closing: bsRetainedClose, opening: bsRetainedOpen },
    { line: 52, label: '所有者权益（或股东权益）合计', closing: bsTotalEquityClose, opening: bsTotalEquityOpen, total: true },
    { line: 53, label: '负债和所有者权益（或股东权益）总计', closing: bsTotalLiabEqClose, opening: bsTotalLiabEqOpen, total: true },
  ];

  // Income statement (会小企 02 表)
  const pRev = sumNet(byCodePeriod, ['5001']);
  const pNonOpRev = sumNet(byCodePeriod, ['5301']);
  const pCogs = sumNet(byCodePeriod, ['5401']);
  const pSurtax = sumNet(byCodePeriod, ['5403']);
  const pSell = sumNet(byCodePeriod, ['5601']);
  const pAdmin = sumNet(byCodePeriod, ['5602']);
  const pFin = sumNet(byCodePeriod, ['5603']);
  const pNonOpExp = sumNet(byCodePeriod, ['5711']);
  const pCit = sumNet(byCodePeriod, ['5801']);

  const yOpProfit = ytdRevenue - ytdCogs - ytdSurtax - ytdSell - ytdAdmin - ytdFin;
  const pOpProfit = pRev - pCogs - pSurtax - pSell - pAdmin - pFin;
  const yTotalProfit = yOpProfit + ytdNonOpRev - ytdNonOpExp;
  const pTotalProfit = pOpProfit + pNonOpRev - pNonOpExp;
  const pNetProfit = pTotalProfit - pCit;

  const incomeRows = [
    { line: 1, label: '一、营业收入', ytd: ytdRevenue, period: pRev, total: true },
    { line: 2, label: '减：营业成本', ytd: ytdCogs, period: pCogs },
    { line: 3, label: '税金及附加', ytd: ytdSurtax, period: pSurtax },
    { line: 11, label: '销售费用', ytd: ytdSell, period: pSell },
    { line: 14, label: '管理费用', ytd: ytdAdmin, period: pAdmin },
    { line: 18, label: '财务费用', ytd: ytdFin, period: pFin },
    { line: 21, label: '二、营业利润', ytd: yOpProfit, period: pOpProfit, total: true },
    { line: 22, label: '加：营业外收入', ytd: ytdNonOpRev, period: pNonOpRev },
    { line: 24, label: '减：营业外支出', ytd: ytdNonOpExp, period: pNonOpExp },
    { line: 30, label: '三、利润总额', ytd: yTotalProfit, period: pTotalProfit, total: true },
    { line: 31, label: '减：所得税费用', ytd: ytdCit, period: pCit },
    { line: 32, label: '四、净利润', ytd: ytdNetProfit, period: pNetProfit, total: true },
  ];

  // Cash flow statement (会小企 03 表) derived from cash accounts (1001, 1002, 1012*)
  const calcCashBuckets = (start, end) => {
    let opIn = 0;
    let opOutGoods = 0;
    let opOutTax = 0;
    let opOutOther = 0;
    let invOut = 0;
    let finIn = 0;
    let finOut = 0;
    for (const j of ledger.journals) {
      if (j.opening || j.reversedBy) continue;
      if (j.date < start || j.date > end) continue;
      const cashLines = j.lines.filter((l) => /^10(?:01|02|12)/.test(l.account));
      if (cashLines.length === 0) continue;
      // Skip pure internal bank-to-wechat/alipay transfers
      const nonCash = j.lines.filter((l) => !/^10(?:01|02|12)/.test(l.account));
      if (nonCash.length === 0) continue;

      const netCash = cashLines.reduce((s, l) => s + l.debit - l.credit, 0);
      const codes = new Set(nonCash.map((l) => l.account));
      if ([...codes].some((c) => c === '1601')) {
        if (netCash < 0) invOut += -netCash;
      } else if ([...codes].some((c) => c === '3001')) {
        if (netCash > 0) finIn += netCash;
        else finOut += -netCash;
      } else if ([...codes].some((c) => c === '224101' || c === '1221')) {
        // Shareholder advance / repayment treated as other operating or financing depending on user convention; keep operating other unless equity
        if (netCash > 0) opIn += netCash;
        else opOutOther += -netCash;
      } else if (netCash > 0) {
        opIn += netCash;
      } else {
        const out = -netCash;
        if ([...codes].some((c) => c === '5401')) opOutGoods += out;
        else if ([...codes].some((c) => c === '2221' || c === '5403' || c === '5801')) opOutTax += out;
        else opOutOther += out;
      }
    }
    const opNet = opIn - opOutGoods - opOutTax - opOutOther;
    const invNet = -invOut;
    const finNet = finIn - finOut;
    return { opIn, opOutGoods, opOutTax, opOutOther, opNet, invOut, invNet, finIn, finOut, finNet };
  };

  const cfY = calcCashBuckets(yearStart, toDate);
  const cfP = calcCashBuckets(fromDate, toDate);
  const cashRows = [
    { line: 1, label: '销售产成品、商品、提供劳务收到的现金', ytd: cfY.opIn, period: cfP.opIn },
    { line: 3, label: '购买原材料、商品、接受劳务支付的现金', ytd: cfY.opOutGoods, period: cfP.opOutGoods },
    { line: 5, label: '支付的税费', ytd: cfY.opOutTax, period: cfP.opOutTax },
    { line: 6, label: '支付其他与经营活动有关的现金', ytd: cfY.opOutOther, period: cfP.opOutOther },
    { line: 7, label: '一、经营活动产生的现金流量净额', ytd: cfY.opNet, period: cfP.opNet, total: true },
    { line: 11, label: '购建固定资产、无形资产和其他长期资产支付的现金', ytd: cfY.invOut, period: cfP.invOut },
    { line: 13, label: '二、投资活动产生的现金流量净额', ytd: cfY.invNet, period: cfP.invNet, total: true },
    { line: 14, label: '取得借款及吸收投资收到的现金', ytd: cfY.finIn, period: cfP.finIn },
    { line: 19, label: '三、筹资活动产生的现金流量净额', ytd: cfY.finNet, period: cfP.finNet, total: true },
    {
      line: 20,
      label: '四、现金净增加额',
      ytd: cfY.opNet + cfY.invNet + cfY.finNet,
      period: cfP.opNet + cfP.invNet + cfP.finNet,
      total: true,
    },
    { line: 21, label: '加：期初现金余额', ytd: bsCashOpen, period: sumOpen(byCodePeriod, ['1001', '1002', '1012']) },
    { line: 22, label: '五、期末现金余额', ytd: bsCashClose, period: bsCashClose, total: true },
  ];

  return {
    balanced: tbYtd.balanced && bsTotalAssetsClose === bsTotalLiabEqClose,
    trialBalanced: tbYtd.balanced,
    balanceSheetDiffFen: bsTotalAssetsClose - bsTotalLiabEqClose,
    balanceRows,
    incomeRows,
    cashRows,
    ytdRevenue,
    ytdCogs,
    ytdTotalProfit: yTotalProfit,
    ytdCit,
    ytdNetProfit,
    periodRevenue: pRev,
  };
}

export function evaluateOpcCompliance(ledger, quarterOrYear) {
  const isQuarter = /Q[1-4]/i.test(quarterOrYear);
  const qInfo = isQuarter
    ? quarterRange(quarterOrYear)
    : {
        year: Number(quarterOrYear),
        from: `${quarterOrYear}-01-01`,
        to: `${quarterOrYear}-12-31`,
        yearStart: `${quarterOrYear}-01-01`,
        label: String(quarterOrYear),
      };

  let quarterRevenueFen = 0;
  let quarterSpecialVatBaseFen = 0;
  let quarterSpecialVatTaxFen = 0;
  let annualRevenueFen = 0;
  let annualHospitalityFen = 0;
  let annualAdFen = 0;
  let annualLateFeeFen = 0;
  let overseasUninvoicedFen = 0;
  let shareholderLoanFen = 0; // 1221 debit balance
  let shareholderAdvanceFen = 0; // 224101 credit balance

  for (const j of ledger.journals) {
    if (j.reversedBy) continue;
    const inYear = !j.opening && j.date >= qInfo.yearStart && j.date <= qInfo.to;
    const inQuarter = !j.opening && j.date >= qInfo.from && j.date <= qInfo.to;

    for (const l of j.lines) {
      const d = Math.round(l.debit || 0);
      const c = Math.round(l.credit || 0);
      if (l.account === '5001') {
        if (inYear) annualRevenueFen += c - d;
        if (inQuarter) quarterRevenueFen += c - d;
      } else if (l.account === '560204' && inYear) {
        annualHospitalityFen += d - c;
      } else if (l.account === '5601' && inYear) {
        annualAdFen += d - c;
      } else if (l.account === '5711' && inYear) {
        annualLateFeeFen += d - c;
      } else if (l.account === '1221' && j.date <= qInfo.to) {
        shareholderLoanFen += d - c;
      } else if (l.account === '224101' && j.date <= qInfo.to) {
        shareholderAdvanceFen += c - d;
      }

      if (inYear && j.hasDomesticFapiao === false && l.account.startsWith('560')) {
        overseasUninvoicedFen += d - c;
      }
    }
  }

  for (const inv of ledger.invoices) {
    if (inv.invoiceDate >= qInfo.from && inv.invoiceDate <= qInfo.to && inv.isSpecialVat && inv.direction === 'output') {
      quarterSpecialVatBaseFen += inv.amountExTaxFen;
      quarterSpecialVatTaxFen += inv.taxAmountFen;
    }
  }

  // Hospitality cap: min(60% * hospitality, 5‰ * annualRevenue)
  const hospitalityLimitFen = Math.min(
    Math.round(annualHospitalityFen * 0.6),
    Math.round(Math.max(0, annualRevenueFen) * 0.005),
  );
  const hospitalityAddBackFen = Math.max(0, annualHospitalityFen - hospitalityLimitFen);

  // Ad cap: 15% of annualRevenue
  const adLimitFen = Math.round(Math.max(0, annualRevenueFen) * 0.15);
  const adAddBackFen = Math.max(0, annualAdFen - adLimitFen);

  const vatExemptionCapFen = ledger.profile.vatQuarterExemptionFen || 30_000_000;
  const vatQuarterExempt =
    ledger.profile.taxpayerType === 'small' && quarterRevenueFen <= vatExemptionCapFen;

  return {
    periodLabel: qInfo.label,
    quarterRevenueFen,
    vatExemptionCapFen,
    vatQuarterExempt,
    vatRemainingExemptFen: Math.max(0, vatExemptionCapFen - quarterRevenueFen),
    quarterSpecialVatBaseFen,
    quarterSpecialVatTaxFen,
    annualRevenueFen,
    annualHospitalityFen,
    hospitalityLimitFen,
    hospitalityAddBackFen,
    annualAdFen,
    adLimitFen,
    adAddBackFen,
    annualLateFeeFen,
    overseasUninvoicedFen,
    shareholderLoanFen,
    shareholderLoanAlert: shareholderLoanFen > 0,
    shareholderAdvanceFen,
  };
}
