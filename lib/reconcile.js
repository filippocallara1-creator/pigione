// Matches what arrived on-chain against what the files say is owed.
// Pure function: same inputs, same answer. Ambiguity becomes a question, never a guess.
const { planSplit } = require('./pack');

const ID_RE = /PIG-\d{6}-[A-Z0-9]+/;
const eur = (c) => '€' + (c / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function reconcile(pack, ledger, answers = {}, today) {
  const byId = Object.fromEntries(pack.invoices.map((i) => [i.id, { ...i, payments: [], refunds: [], splits: [] }]));
  const questions = [...pack.questions];
  const unmatched = [];

  for (const e of ledger) {
    const m = e.memo.match(ID_RE);
    if (e.cents < 0) {
      const target = m && byId[m[0]];
      if (target && /^SPLIT/.test(e.memo)) target.splits.push(e);
      else if (target && /^REFUND/.test(e.memo)) target.refunds.push(e);
      continue;
    }
    if (/^OPENING BALANCE/.test(e.memo)) continue; // demo float minted to the landlord, not rent
    let id = m && byId[m[0]] ? m[0] : null;
    if (!id && answers['who:' + e.signature] && byId[answers['who:' + e.signature]]) id = answers['who:' + e.signature];
    if (id) byId[id].payments.push({ ...e, assignedBy: m ? 'memo' : 'landlord' });
    else unmatched.push(e);
  }

  for (const e of unmatched) {
    if (answers['who:' + e.signature] === 'ignore') continue;
    questions.push({
      id: 'who:' + e.signature,
      kind: 'chain',
      text: `${eur(e.cents)} arrived with the note "${e.memo || '(empty)'}", which matches no invoice. Who is it from?`,
      options: [...pack.invoices.map((i) => ({ label: `${i.tenant} (${i.unit})`, value: i.id })), { label: 'Not rent, leave it', value: 'ignore' }],
      evidence: [e.explorer],
    });
  }

  const invoices = Object.values(byId).map((inv) => {
    const received = inv.payments.reduce((a, p) => a + p.cents, 0);
    const refunded = inv.refunds.reduce((a, p) => a - p.cents, 0);
    const distributed = inv.splits.reduce((a, p) => a - p.cents, 0);
    const net = received - refunded;
    const diff = net - inv.totalCents;
    const late = today > inv.dueDate;
    let status;
    let settleCents = null; // amount to distribute once settled
    const actions = [];

    if (net === 0) {
      status = late ? 'late' : 'due';
      actions.push({ type: 'remind', label: late ? 'Send a reminder' : 'Send the payment request' });
    } else if (diff < 0) {
      const q = 'partial:' + inv.id;
      if (answers[q] === 'accept') { status = 'settled'; settleCents = net; }
      else {
        status = 'partial';
        if (answers[q] === 'request') actions.push({ type: 'request-balance', label: `Balance of ${eur(-diff)} requested` });
        else questions.push({
          id: q, kind: 'chain',
          text: `${inv.tenant} (${inv.unit}) paid ${eur(net)} of ${eur(inv.totalCents)}. ${eur(-diff)} is missing. What do you want to do?`,
          options: [{ label: `Ask for the missing ${eur(-diff)}`, value: 'request' }, { label: `Accept ${eur(net)} for this month`, value: 'accept' }],
          evidence: inv.payments.map((p) => p.explorer),
        });
      }
    } else if (diff > 0) {
      const q = 'over:' + inv.id;
      if (answers[q] === 'credit') { status = 'paid'; settleCents = inv.totalCents; }
      else if (inv.refunds.length) { status = 'paid'; settleCents = inv.totalCents; }
      else {
        status = 'overpaid';
        questions.push({
          id: q, kind: 'chain',
          text: `${inv.tenant} (${inv.unit}) paid ${eur(net)}, ${eur(diff)} more than the ${eur(inv.totalCents)} due. Refund it or keep it as credit?`,
          options: [{ label: `Refund ${eur(diff)} now`, value: 'refund' }, { label: 'Keep as credit for next month', value: 'credit' }],
          evidence: inv.payments.map((p) => p.explorer),
          refundCents: diff,
        });
      }
    } else { status = 'paid'; settleCents = inv.totalCents; }

    let split = null;
    if (settleCents != null) {
      split = planSplit(inv, settleCents, pack.payees);
      if (distributed === 0) actions.push({ type: 'distribute', label: 'Distribute to co-owners and condominium' });
    }

    return {
      ...inv, received, refunded, distributed, net, diff, late, status, split, actions,
      paidAt: inv.payments.length ? inv.payments[inv.payments.length - 1].time : null,
    };
  });

  const totals = {
    due: invoices.reduce((a, i) => a + i.totalCents, 0),
    received: invoices.reduce((a, i) => a + i.net, 0),
    distributed: invoices.reduce((a, i) => a + i.distributed, 0),
  };
  return { invoices, questions, unmatched, totals };
}

module.exports = { reconcile, eur, ID_RE };
