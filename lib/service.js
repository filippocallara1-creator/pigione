const { loadPack, currentPeriod } = require('./pack');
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

async function getState(answers = {}) {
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
  return {
    today,
    period: pack.period,
    files: pack.files,
    payees: pack.payees,
    addresses: addr,
    ledger,
    chainError,
    ...rec,
  };
}

async function act(body) {
  const answers = body.answers || {};
  const state = await getState(answers);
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
      const items = require('./demo').plan(state.invoices);
      if (!items.length) return { paid: 0 };
      const out = [];
      for (let i = 0; i < items.length; i += 8) out.push(...(await chain.payMany(items.slice(i, i + 8))));
      return { paid: out.length, transactions: out };
    }
    default:
      throw new Error('unknown action');
  }
}

module.exports = { getState, act, todayIso };
