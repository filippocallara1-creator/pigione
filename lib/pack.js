// Turns the landlord's raw files (as exported from a spreadsheet) into
// rent invoices. Nothing is guessed: anything ambiguous becomes a question.
const fs = require('fs');
const path = require('path');

const PACK_DIR = path.join(__dirname, '..', 'pack');

function readCsv(file) {
  const raw = fs.readFileSync(path.join(PACK_DIR, file), 'utf8').replace(/^﻿/, '');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim() !== '');
  const sep = lines[0].includes(';') ? ';' : ',';
  const header = lines[0].split(sep).map((h) => h.trim());
  return lines.slice(1).map((line, i) => {
    const cells = line.split(sep).map((c) => c.trim());
    const row = {};
    header.forEach((h, j) => { row[h] = cells[j] ?? ''; });
    return { row, line: i + 2, file };
  });
}

// "1.250,00 €" -> 125000 cents ; "980" -> 98000 ; "" -> null ; "abc" -> NaN
function parseEuroCents(value) {
  if (value == null) return null;
  let s = String(value).replace(/€|eur/gi, '').replace(/\s/g, '');
  if (s === '') return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Math.round(parseFloat(s) * 100);
}

// Reads Italian amounts written in words ("milleduecento" -> 120000 cents). Used only to
// *suggest* an answer: the landlord still confirms it.
function parseItalianWords(value) {
  const s = String(value || '').toLowerCase().replace(/[^a-z]/g, '');
  const hundreds = { '': 0, cento: 100, duecento: 200, trecento: 300, quattrocento: 400, cinquecento: 500, seicento: 600, settecento: 700, ottocento: 800, novecento: 900 };
  const thousands = { '': 0, mille: 1000, duemila: 2000, tremila: 3000 };
  const m = s.match(/^(mille|duemila|tremila)?(cento|duecento|trecento|quattrocento|cinquecento|seicento|settecento|ottocento|novecento)?(euro)?$/);
  if (!m || (!m[1] && !m[2])) return null;
  return (thousands[m[1] || ''] + hundreds[m[2] || '']) * 100;
}

function parsePercent(value) {
  const s = String(value || '').replace('%', '').replace(',', '.').trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

function unitCode(unit) {
  const n = String(unit).match(/\d+/);
  return n ? 'INT' + n[0].padStart(2, '0') : String(unit).replace(/\W/g, '').toUpperCase();
}

function currentPeriod(now = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(now).split('-');
  return { year: +p[0], month: +p[1], day: +p[2], key: p[0] + p[1] };
}

const src = (r, col) => ({ file: r.file, line: r.line, column: col });

function loadPack(answers = {}, now = new Date()) {
  const period = currentPeriod(now);
  const questions = [];
  const invoices = [];

  // ---- payees ----
  const payees = readCsv('payees.csv').map((r) => {
    const share = parsePercent(r.row['Quota del canone']);
    return {
      name: r.row['Beneficiario'],
      role: r.row['Ruolo'],
      receives: /spese/i.test(r.row['Riceve']) ? 'charges' : 'rent',
      sharePct: share,
      source: src(r, 'Quota del canone'),
    };
  });
  const rentShares = payees.filter((p) => p.receives === 'rent');
  const totalShare = rentShares.reduce((a, p) => a + (p.sharePct || 0), 0);
  if (rentShares.some((p) => p.sharePct == null || Number.isNaN(p.sharePct)) || Math.abs(totalShare - 100) > 0.001) {
    questions.push({
      id: 'shares',
      kind: 'pack',
      text: `The co-owner shares in payees.csv add up to ${totalShare}%, not 100%. How should the rent be split?`,
      options: [],
      source: { file: 'payees.csv' },
    });
  }

  // ---- leases ----
  const rows = readCsv('leases.csv');
  const byUnit = {};
  rows.forEach((r) => { (byUnit[unitCode(r.row['Interno'])] ||= []).push(r); });

  for (const [code, list] of Object.entries(byUnit)) {
    let r = list[0];
    if (list.length > 1) {
      const qid = `dup:${code}`;
      const names = list.map((x) => x.row['Inquilino']);
      const chosen = answers[qid];
      const match = list.find((x) => x.row['Inquilino'] === chosen);
      if (!match) {
        questions.push({
          id: qid,
          kind: 'pack',
          text: `${list[0].row['Interno']} appears twice in leases.csv (lines ${list.map((x) => x.line).join(' and ')}): ${names.join(' and ')}. Who is the current tenant?`,
          options: names.map((n) => ({ label: n, value: n })),
          source: { file: 'leases.csv', lines: list.map((x) => x.line) },
        });
        continue;
      }
      r = match;
    }

    const row = r.row;
    let rent = parseEuroCents(row['Canone mensile']);
    const rentAnswer = parseInt(answers[`rent:${code}`], 10);
    if (Number.isNaN(rent) && Number.isInteger(rentAnswer)) rent = rentAnswer;
    const charges = parseEuroCents(row['Spese condominiali']) || 0;
    let dueDay = parseInt(row['Giorno scadenza'], 10);
    const tenant = row['Inquilino'];

    if (rent == null || Number.isNaN(rent)) {
      const guess = parseItalianWords(row['Canone mensile']);
      questions.push({
        id: `rent:${code}`,
        kind: 'pack',
        text: `I can't read the rent for ${row['Interno']} (${tenant}) on line ${r.line} of leases.csv: "${row['Canone mensile']}".${guess ? ` It reads like €${(guess / 100).toLocaleString('en-GB', { minimumFractionDigits: 2 })} written in words. Is that right?` : " I won't invoice until you fix the file."}`,
        options: guess ? [{ label: `Yes, €${(guess / 100).toLocaleString('en-GB', { minimumFractionDigits: 2 })}`, value: String(guess) }] : [],
        source: src(r, 'Canone mensile'),
      });
      continue;
    }
    if (!Number.isInteger(dueDay)) {
      const qid = `due:${code}`;
      const a = parseInt(answers[qid], 10);
      if (!Number.isInteger(a)) {
        questions.push({
          id: qid,
          kind: 'pack',
          text: `${row['Interno']} (${tenant}) has no due day on line ${r.line} of leases.csv${row['Note'] ? ` (note: "${row['Note']}")` : ''}. When is the rent due?`,
          options: [{ label: 'The 5th, like the others', value: '5' }, { label: 'The 10th', value: '10' }],
          source: src(r, 'Giorno scadenza'),
        });
        continue;
      }
      dueDay = a;
    }

    const id = `PIG-${period.key}-${code}`;
    invoices.push({
      id,
      unit: row['Interno'],
      unitCode: code,
      tenant,
      phone: row['Telefono'],
      country: row['Paese'],
      rentCents: rent,
      chargesCents: charges,
      totalCents: rent + charges,
      dueDate: `${period.year}-${String(period.month).padStart(2, '0')}-${String(dueDay).padStart(2, '0')}`,
      dueDay,
      sources: {
        rent: src(r, 'Canone mensile'),
        charges: src(r, 'Spese condominiali'),
        due: src(r, 'Giorno scadenza'),
      },
      answeredBy: Object.keys(answers).filter((k) => k.endsWith(':' + code)),
    });
  }

  invoices.sort((a, b) => a.unitCode.localeCompare(b.unitCode));
  return { period, payees, invoices, questions, unitCodes: Object.keys(byUnit).sort(), files: ['leases.csv', 'payees.csv'] };
}

// Maintenance invoices the agent may pay. Per-job limit from contractors.csv;
// anything above it, or from an unknown contractor, goes to the landlord.
function loadMaintenance(answers = {}) {
  const contractors = Object.fromEntries(readCsv('contractors.csv').map((r) => [r.row['Fornitore'], {
    name: r.row['Fornitore'], service: r.row['Servizio'], limitCents: parseEuroCents(r.row['Limite per intervento']), source: src(r, 'Limite per intervento'),
  }]));
  const jobs = readCsv('maintenance.csv').map((r) => {
    const c = contractors[r.row['Fornitore']];
    const cents = parseEuroCents(r.row['Importo']);
    const id = 'MNT-' + String(r.row['Riferimento fattura']).replace(/[^A-Za-z0-9]/g, '');
    const withinLimit = !!c && cents <= c.limitCents;
    return {
      id, date: r.row['Data'], unit: r.row['Interno'], contractor: r.row['Fornitore'], description: r.row['Descrizione'],
      invoiceRef: r.row['Riferimento fattura'], cents, known: !!c, limitCents: c ? c.limitCents : 0, withinLimit,
      decision: answers['mnt:' + id] || (withinLimit ? 'auto' : null), source: src(r, 'Importo'),
    };
  });
  return { contractors: Object.values(contractors), jobs };
}

// Split of a received amount: charges first to the condominium, the rest by share.
// Integer cents, the rounding remainder goes to the first co-owner (stated, not hidden).
function planSplit(invoice, receivedCents, payees) {
  const condo = payees.find((p) => p.receives === 'charges');
  const owners = payees.filter((p) => p.receives === 'rent');
  const toCondo = Math.min(invoice.chargesCents, receivedCents);
  const rentPart = receivedCents - toCondo;
  const lines = [];
  if (condo && toCondo > 0) lines.push({ payee: condo.name, cents: toCondo, why: `condominium charges from leases.csv line ${invoice.sources.charges.line}` });
  let assigned = 0;
  const ownerLines = owners.map((o) => {
    const cents = Math.floor((rentPart * o.sharePct) / 100);
    assigned += cents;
    return { payee: o.name, cents, why: `${o.sharePct}% of rent, payees.csv line ${o.source.line}` };
  });
  if (ownerLines.length) {
    const rest = rentPart - assigned;
    if (rest) { ownerLines[0].cents += rest; ownerLines[0].why += ` (+${rest} cent rounding)`; }
  }
  return lines.concat(ownerLines).filter((l) => l.cents > 0);
}

module.exports = { loadPack, loadMaintenance, planSplit, parseEuroCents, parseItalianWords, unitCode, currentPeriod, readCsv };
