const { loadPack, loadMaintenance, currentPeriod } = require('./pack');
const { reconcile, eur } = require('./reconcile');
const chain = require('./chain');

function todayIso() {
  const p = currentPeriod();
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

function solanaPayUrl(addr, inv, cents) {
  const q = new URLSearchParams({
    amount: (cents / 100).toFixed(2),
    'spl-token': addr.mint,
    memo: inv.id,
    label: 'Pigione',
    message: `Rent ${inv.unit} ${inv.id}`,
  });
  return `solana:${addr.landlord}?${q.toString()}`;
}

async function getState(clientAnswers = {}) {
  // Decisions recorded on-chain win over anything the browser remembers.
  let decisions = { answers: {}, evidence: {} };
  try { decisions = await chain.readDecisions(); } catch {}
  const answers = { ...clientAnswers, ...decisions.answers };
  const pack = loadPack(answers);
  const addr = chain.addresses(pack);
  let ledger = [];
  let chainError = null;
  try { ledger = await chain.readLedger(); } catch (e) { chainError = e.message; }
  const today = todayIso();
  const rec = reconcile(pack, ledger, answers, today);
  rec.invoices.forEach((inv) => {
    const owed = inv.status === 'partial' ? -inv.diff : inv.totalCents;
    inv.payUrl = solanaPayUrl(addr, inv, owed);
    inv.owedCents = inv.net === 0 ? inv.totalCents : Math.max(0, -inv.diff);
    inv.tenantWallet = addr.tenants[inv.unitCode];
    if (inv.split) inv.split = inv.split.map((l) => ({ ...l, to: addr.payees[l.payee] }));
  });
  const maintenance = await maintenanceState(answers, rec.questions);
  rec.questions.forEach((q) => { q.file = q.source && q.source.file; q.lines = q.source && (q.source.lines || (q.source.line ? [q.source.line] : [])); });
  return {
    today,
    decisions: decisions.evidence,
    answers,
    maintenance,
    period: pack.period,
    files: pack.files,
    payees: pack.payees,
    addresses: addr,
    ledger: ledger.filter((e) => !/OPENING BALANCE/.test(e.memo)),
    chainError,
    ...rec,
  };
}

async function maintenanceState(answers, questions) {
  const m = loadMaintenance(answers);
  let ag = { allowanceCents: 0, budgetCents: 0, attempts: [], delegateOk: false };
  try { ag = await chain.agentState(); } catch (e) { ag.error = e.message; }
  const jobs = m.jobs.map((j) => {
    const mine = ag.attempts.filter((a) => a.memo.startsWith(`MAINT ${j.id} `));
    const ok = mine.find((a) => !a.failed);
    const failed = mine.filter((a) => a.failed);
    let status;
    if (ok) status = 'paid';
    else if (j.decision === 'decline') status = 'declined';
    else if (!j.known) status = 'unknown';
    else if (j.decision == null) status = 'needs-approval';
    else if (failed.length && !answers['retry:' + j.id + ':' + failed.length]) status = 'blocked';
    else status = 'ready';
    if (status === 'needs-approval') questions.push({
      id: 'mnt:' + j.id, kind: 'agent',
      text: `${j.contractor} invoiced ${eur(j.cents)} for "${j.description}" (${j.unit}, ref. ${j.invoiceRef}). That is above the ${eur(j.limitCents)} the agent may pay alone. Approve?`,
      options: [{ label: `Approve ${eur(j.cents)}`, value: 'approve' }, { label: 'Decline', value: 'decline' }],
    });
    if (status === 'blocked') questions.push({
      id: 'block:' + j.id, kind: 'agent',
      text: `Solana refused the ${eur(j.cents)} payment to ${j.contractor}: the agent's monthly allowance on-chain has only ${eur(ag.allowanceCents)} left. Our code did not stop it, the token program did.`,
      options: [{ label: `Raise the allowance by ${eur(Math.max(0, j.cents - ag.allowanceCents))} and retry`, value: 'raise' }, { label: 'Decline this invoice', value: 'decline' }],
      evidence: failed.map((f) => f.explorer), jobId: j.id, raiseCents: Math.max(0, j.cents - ag.allowanceCents), failedCount: failed.length,
    });
    return { ...j, status, payment: ok || null, failures: failed };
  });
  return { ...ag, contractors: m.contractors, jobs, spentCents: jobs.filter((j) => j.payment).reduce((a, j) => a + j.cents, 0) };
}

async function act(body) {
  const state = await getState(body.answers || {});
  const answers = state.answers;
  const inv = state.invoices.find((i) => i.id === body.invoiceId);

  switch (body.type) {
    case 'pay': {
      if (!inv) throw new Error('unknown invoice');
      // Idempotency: the chain is checked before any retry, so a double tap never pays twice.
      if (inv.net >= inv.totalCents) {
        const last = inv.payments[inv.payments.length - 1];
        const err = new Error(`${inv.id} is already paid on-chain (${eur(inv.net)}). No second payment was sent.`);
        err.evidence = last && last.explorer;
        throw err;
      }
      const cents = Math.round(Number(body.cents));
      if (!(cents > 0 && cents <= 1_000_000)) throw new Error('amount out of range');
      const memo = body.memo != null ? String(body.memo).slice(0, 120) : inv.id;
      return chain.payInvoice(inv, cents, memo);
    }
    case 'distribute': {
      if (!inv) throw new Error('unknown invoice');
      if (!inv.actions.some((a) => a.type === 'distribute')) throw new Error(`${inv.id} is not ready to distribute (status ${inv.status}, already distributed ${eur(inv.distributed)})`);
      const lines = inv.split.map((l) => ({ to: new (require('@solana/web3.js').PublicKey)(l.to), cents: l.cents }));
      return chain.payOut('SPLIT ' + inv.id, lines);
    }
    case 'refund': {
      if (!inv) throw new Error('unknown invoice');
      if (inv.status !== 'overpaid' || inv.refunds.length) throw new Error('nothing to refund');
      const { PublicKey } = require('@solana/web3.js');
      return chain.payOut('REFUND ' + inv.id, [{ to: new PublicKey(inv.tenantWallet), cents: inv.diff }]);
    }
    case 'rent-day': {
      const items = require('./demo').plan(state.invoices, state.ledger, state.addresses);
      if (!items.length) return { paid: 0 };
      const out = [];
      for (let i = 0; i < items.length; i += 8) out.push(...(await chain.payMany(items.slice(i, i + 8))));
      return { paid: out.length, transactions: out };
    }
    case 'decide': {
      const key = String(body.key || '').slice(0, 120);
      const value = String(body.value || '').slice(0, 120);
      if (!/^(dup|due|rent|partial|over|who|mnt|retry):/.test(key)) throw new Error('unknown decision');
      return chain.recordDecision(key, value);
    }
    case 'agent-run': {
      const out = [];
      for (const j of state.maintenance.jobs.filter((x) => x.status === 'ready')) {
        out.push({ job: j.id, ...(await chain.agentPay(j, j.contractor)) });
      }
      return { attempts: out };
    }
    case 'raise-allowance': {
      const cents = Math.round(Number(body.cents));
      if (!(cents > 0 && cents <= 100000)) throw new Error('allowance change out of range');
      return chain.raiseAllowance(cents);
    }
    default:
      throw new Error('unknown action');
  }
}

module.exports = { getState, act, todayIso };
