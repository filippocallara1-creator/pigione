// Demo scenario for "rent day": most tenants pay exactly; a few create the
// exceptions a property manager actually meets. Only used by the demo button.
const SCENARIO = {
  INT05: { kind: 'half' },
  INT12: { kind: 'wrong-memo', memo: 'december rent flat 12' },
  INT22: { kind: 'over', extraCents: 10000 },
  INT27: { kind: 'skip' },
};

function plan(invoices, ledger = [], addresses = {}) {
  // a tenant whose wallet already sent anything this month is skipped, matched or not
  const paidFrom = new Set(ledger.filter((e) => e.cents > 0 && e.from).map((e) => e.from));
  const items = [];
  for (const inv of invoices) {
    if (inv.payments.length) continue;
    if (paidFrom.has((addresses.tenants || {})[inv.unitCode])) continue;
    const s = SCENARIO[inv.unitCode];
    if (s && s.kind === 'skip') continue;
    let cents = inv.totalCents;
    let memo = inv.id;
    if (s && s.kind === 'half') cents = Math.round(inv.totalCents / 2);
    if (s && s.kind === 'over') cents = inv.totalCents + s.extraCents;
    if (s && s.kind === 'wrong-memo') memo = s.memo;
    items.push({ invoice: inv, cents, memo });
  }
  return items;
}
module.exports = { plan, SCENARIO };
