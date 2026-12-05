// Everything on-chain: Solana devnet, a Token-2022 euro stablecoin for the demo (tEURC),
// the landlord's account requires a memo on every incoming transfer (Token Extensions),
// so every euro that arrives carries the invoice ID that explains it.
const crypto = require('crypto');
const {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  LAMPORTS_PER_SOL, sendAndConfirmTransaction,
} = require('@solana/web3.js');
const {
  TOKEN_2022_PROGRAM_ID, ExtensionType, getMintLen, createInitializeMintInstruction,
  getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction,
  createReallocateInstruction, createEnableRequiredMemoTransfersInstruction,
  createMintToCheckedInstruction, createTransferCheckedInstruction, getAccount, getMemoTransfer, unpackAccount,
  createApproveCheckedInstruction,
} = require('@solana/spl-token');

const MEMO_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const DECIMALS = 6;
const CENT = 10_000n; // 1 cent in raw units (6 decimals)
// Public devnet RPCs throttle hard. We spread reads across endpoints, retry with backoff on 429,
// and cache parsed transactions (they never change once confirmed).
const RPCS = process.env.SOLANA_RPC_URL ? [process.env.SOLANA_RPC_URL] : ['https://api.devnet.solana.com', 'https://solana-devnet.api.onfinality.io/public'];
let rr = 0;
const conns = RPCS.map((u) => new Connection(u, { commitment: 'confirmed', disableRetryOnRateLimit: true }));
const connection = () => conns[0];
const readConn = () => conns[(rr++) % conns.length];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retry(fn, tries = 7) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(i); } catch (e) {
      last = e;
      if (!/429|Too Many|rate limit|fetch failed|ECONNRESET|socket/i.test(String(e && e.message))) throw e;
      await sleep(400 * (i + 1) + Math.random() * 300);
    }
  }
  throw last;
}
const txCache = new Map();
async function parsedTxs(signatures) {
  const missing = signatures.filter((s) => !txCache.has(s));
  for (let i = 0; i < missing.length; i += 4) {
    const part = missing.slice(i, i + 4);
    await Promise.all(part.map((sig) => retry(() => readConn().getParsedTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' })).then((tx) => { if (tx) txCache.set(sig, tx); })));
  }
  return signatures.map((s) => txCache.get(s) || null);
}
const sigsFor = (addr, limit) => retry(() => readConn().getSignaturesForAddress(addr, { limit }, 'confirmed'));

// PIGIONE_RUN gives a fresh set of accounts (a clean month for a live demo) from the same seed.
const RUN = process.env.PIGIONE_RUN || '';
function derive(label, run = RUN) {
  const seed = process.env.PIGIONE_SEED;
  if (!seed) throw new Error('PIGIONE_SEED is not set');
  return Keypair.fromSeed(crypto.createHash('sha256').update(seed + '|' + (run ? run + '|' : '') + label).digest());
}

const keys = {
  landlord: () => derive('landlord'),
  mint: () => derive('mint:tEURC:v1'),
  tenant: (unitCode) => derive('tenant:' + unitCode),
  payee: (name) => derive('payee:' + name),
  agent: () => derive('agent:maintenance'),
  contractor: (name) => derive('contractor:' + name),
};
const AGENT_BUDGET_CENTS = 50000; // monthly allowance the landlord delegates to the maintenance agent

const ata = (owner) => getAssociatedTokenAddressSync(keys.mint().publicKey, owner, false, TOKEN_2022_PROGRAM_ID);
const memoIx = (text, signer) => new TransactionInstruction({
  programId: MEMO_PROGRAM_ID,
  keys: signer ? [{ pubkey: signer, isSigner: true, isWritable: false }] : [],
  data: Buffer.from(text, 'utf8'),
});
const chunk = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
const explorer = (sig) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const explorerAddr = (a) => `https://explorer.solana.com/address/${a}?cluster=devnet`;

async function send(conn, ixs, signers) {
  return retry(() => {
    const tx = new Transaction().add(...ixs);
    tx.feePayer = signers[0].publicKey;
    return sendAndConfirmTransaction(conn, tx, signers, { commitment: 'confirmed' });
  }, 5);
}

// Idempotent: run as often as needed.
async function setup(pack, { tenantFloatCents = 500000 } = {}) {
  const conn = connection();
  const L = keys.landlord();
  const M = keys.mint();
  const log = [];

  let bal = await conn.getBalance(L.publicKey);
  if (bal < 0.2 * LAMPORTS_PER_SOL && RUN) {
    // a new run is funded from the original landlord wallet (devnet faucets are rate-limited)
    const root = derive('landlord', '');
    const sig = await send(conn, [SystemProgram.transfer({ fromPubkey: root.publicKey, toPubkey: L.publicKey, lamports: 1.2 * LAMPORTS_PER_SOL })], [root]);
    log.push('funded from root landlord ' + sig);
    bal = await conn.getBalance(L.publicKey);
  }
  if (bal < 0.2 * LAMPORTS_PER_SOL) {
    try {
      const sig = await conn.requestAirdrop(L.publicKey, 1 * LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig, 'confirmed');
      log.push('airdrop 1 SOL ' + sig);
    } catch (e) {
      log.push('airdrop failed: ' + e.message);
    }
    bal = await conn.getBalance(L.publicKey);
  }
  log.push(`landlord ${L.publicKey.toBase58()} balance ${bal / LAMPORTS_PER_SOL} SOL`);
  if (bal < 0.02 * LAMPORTS_PER_SOL) return { ok: false, needsSol: L.publicKey.toBase58(), log };

  if (!(await conn.getAccountInfo(M.publicKey))) {
    const len = getMintLen([]);
    const lamports = await conn.getMinimumBalanceForRentExemption(len);
    const sig = await send(conn, [
      SystemProgram.createAccount({ fromPubkey: L.publicKey, newAccountPubkey: M.publicKey, space: len, lamports, programId: TOKEN_2022_PROGRAM_ID }),
      createInitializeMintInstruction(M.publicKey, DECIMALS, L.publicKey, null, TOKEN_2022_PROGRAM_ID),
    ], [L, M]);
    log.push('mint created ' + sig);
  }

  // Landlord account: memo required on every incoming transfer.
  const lAta = ata(L.publicKey);
  if (!(await conn.getAccountInfo(lAta))) {
    const sig = await send(conn, [
      createAssociatedTokenAccountIdempotentInstruction(L.publicKey, lAta, L.publicKey, M.publicKey, TOKEN_2022_PROGRAM_ID),
      createReallocateInstruction(lAta, L.publicKey, [ExtensionType.MemoTransfer], L.publicKey, [], TOKEN_2022_PROGRAM_ID),
      createEnableRequiredMemoTransfersInstruction(lAta, L.publicKey, [], TOKEN_2022_PROGRAM_ID),
    ], [L]);
    log.push('landlord account with required memo ' + sig);
  }

  const units = pack.unitCodes;
  const owners = [
    ...pack.payees.map((p) => keys.payee(p.name).publicKey),
    ...units.map((u) => keys.tenant(u).publicKey),
  ];
  const ixs = owners.map((o) => createAssociatedTokenAccountIdempotentInstruction(L.publicKey, ata(o), o, M.publicKey, TOKEN_2022_PROGRAM_ID));
  await Promise.all(chunk(ixs, 6).map((c) => send(conn, c, [L])));
  log.push(`token accounts ready for ${owners.length} wallets`);

  // Demo float for tenant wallets (test tokens only, devnet).
  const want = BigInt(tenantFloatCents) * CENT;
  const tAtas = units.map((u) => ata(keys.tenant(u).publicKey));
  const infos = await conn.getMultipleAccountsInfo(tAtas, 'confirmed');
  const mints = [];
  for (let i = 0; i < tAtas.length; i++) {
    const acc = infos[i] ? unpackAccount(tAtas[i], infos[i], TOKEN_2022_PROGRAM_ID) : null;
    const have = acc ? acc.amount : 0n;
    if (have < want / 2n) mints.push(createMintToCheckedInstruction(M.publicKey, tAtas[i], L.publicKey, want - have, DECIMALS, [], TOKEN_2022_PROGRAM_ID));
  }
  await Promise.all(chunk(mints, 8).map((c) => send(conn, c, [L])));
  log.push(`funded ${mints.length} tenant wallets with test tEURC`);

  // Maintenance agent: its own fee wallet, contractor accounts, and an on-chain spending allowance.
  const A = keys.agent();
  if ((await conn.getBalance(A.publicKey)) < 0.02 * LAMPORTS_PER_SOL) {
    await send(conn, [SystemProgram.transfer({ fromPubkey: L.publicKey, toPubkey: A.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL })], [L]);
    log.push('agent fee wallet funded');
  }
  const cIxs = (pack.contractorNames || []).map((n) => createAssociatedTokenAccountIdempotentInstruction(L.publicKey, ata(keys.contractor(n).publicKey), keys.contractor(n).publicKey, M.publicKey, TOKEN_2022_PROGRAM_ID));
  if (cIxs.length) await send(conn, cIxs, [L]);
  const lAcc = await getAccount(conn, lAta, 'confirmed', TOKEN_2022_PROGRAM_ID);
  if (!lAcc.delegate || !lAcc.delegate.equals(A.publicKey)) {
    await send(conn, [createApproveCheckedInstruction(lAta, M.publicKey, A.publicKey, L.publicKey, BigInt(AGENT_BUDGET_CENTS) * CENT, DECIMALS, [], TOKEN_2022_PROGRAM_ID)], [L]);
    log.push('agent allowance set on-chain');
  }
  // the landlord account needs funds to pay contractors: mint the demo float once
  if (lAcc.amount < 100000n * CENT) {
    await send(conn, [createMintToCheckedInstruction(M.publicKey, lAta, L.publicKey, 100000n * CENT - lAcc.amount, DECIMALS, [], TOKEN_2022_PROGRAM_ID), memoIx('OPENING BALANCE demo float', L.publicKey)], [L]);
    log.push('landlord opening balance');
  }
  return { ok: true, log };
}

// Tenant pays an invoice (demo wallet). The landlord sponsors the network fee,
// so the tenant only ever needs euros, never SOL.
async function payInvoice(invoice, cents, memo) {
  const conn = connection();
  const L = keys.landlord();
  const T = keys.tenant(invoice.unitCode);
  const sig = await send(conn, [
    memoIx(memo || invoice.id, T.publicKey),
    createTransferCheckedInstruction(ata(T.publicKey), keys.mint().publicKey, ata(L.publicKey), T.publicKey, BigInt(cents) * CENT, DECIMALS, [], TOKEN_2022_PROGRAM_ID),
  ], [L, T]);
  return { signature: sig, explorer: explorer(sig) };
}

// Landlord pays out: split, refund. One transaction, one memo.
async function payOut(memo, lines) {
  const conn = connection();
  const L = keys.landlord();
  const ixs = [memoIx(memo, L.publicKey)];
  for (const l of lines) {
    ixs.push(createTransferCheckedInstruction(ata(L.publicKey), keys.mint().publicKey, ata(l.to), L.publicKey, BigInt(l.cents) * CENT, DECIMALS, [], TOKEN_2022_PROGRAM_ID));
  }
  const sig = await send(conn, ixs, [L]);
  return { signature: sig, explorer: explorer(sig) };
}

// Read the landlord account's history. The chain is the ledger: nothing is stored elsewhere.
async function readLedger() {
  const lAta = ata(keys.landlord().publicKey);
  const sigs = await sigsFor(lAta, 200);
  const ok = sigs.filter((s) => !s.err);
  const txs = await parsedTxs(ok.map((s) => s.signature));
  const entries = [];
  txs.forEach((tx, i) => {
    if (!tx || !tx.meta) return;
    const keysList = tx.transaction.message.accountKeys.map((k) => (k.pubkey || k).toBase58());
    const idx = keysList.indexOf(lAta.toBase58());
    const pre = tx.meta.preTokenBalances.find((b) => b.accountIndex === idx);
    const post = tx.meta.postTokenBalances.find((b) => b.accountIndex === idx);
    const delta = BigInt(post ? post.uiTokenAmount.amount : 0) - BigInt(pre ? pre.uiTokenAmount.amount : 0);
    if (delta === 0n) return;
    const memoIxs = tx.transaction.message.instructions.filter((x) => x.program === 'spl-memo' || (x.programId && x.programId.toBase58() === MEMO_PROGRAM_ID.toBase58()));
    const memo = memoIxs.map((x) => (typeof x.parsed === 'string' ? x.parsed : '')).join(' ').trim();
    // who sent it: the owner of the token balance that decreased
    let from = null;
    if (delta > 0n) {
      const dec = tx.meta.postTokenBalances.find((b) => {
        const p = tx.meta.preTokenBalances.find((q) => q.accountIndex === b.accountIndex);
        return p && BigInt(b.uiTokenAmount.amount) < BigInt(p.uiTokenAmount.amount);
      });
      from = dec ? dec.owner : null;
    }
    entries.push({
      signature: ok[i].signature,
      explorer: explorer(ok[i].signature),
      time: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
      cents: Number(delta / CENT),
      memo,
      from,
    });
  });
  return entries.sort((a, b) => (a.time || '').localeCompare(b.time || ''));
}

function addresses(pack) {
  const L = keys.landlord().publicKey;
  return {
    network: 'devnet',
    mint: keys.mint().publicKey.toBase58(),
    landlord: L.toBase58(),
    landlordAccount: ata(L).toBase58(),
    landlordAccountLink: explorerAddr(ata(L).toBase58()),
    tenants: Object.fromEntries(pack.unitCodes.map((u) => [u, keys.tenant(u).publicKey.toBase58()])),
    payees: Object.fromEntries(pack.payees.map((p) => [p.name, keys.payee(p.name).publicKey.toBase58()])),
  };
}

async function memoRequired() {
  try {
    const acc = await getAccount(connection(), ata(keys.landlord().publicKey), 'confirmed', TOKEN_2022_PROGRAM_ID);
    const m = getMemoTransfer(acc);
    return !!(m && m.requireIncomingTransferMemos);
  } catch { return false; }
}

module.exports = { setup, payInvoice, payOut, readLedger, addresses, keys, memoRequired, explorer };

// Many tenants paying at once (demo "rent day"): send in parallel, then confirm.
async function payMany(items) {
  const conn = connection();
  const L = keys.landlord();
  const { blockhash, lastValidBlockHeight } = await retry(() => conn.getLatestBlockhash('confirmed'));
  const sigs = [];
  for (const it of items) {
    const T = keys.tenant(it.invoice.unitCode);
    const tx = new Transaction({ feePayer: L.publicKey, blockhash, lastValidBlockHeight }).add(
      memoIx(it.memo, T.publicKey),
      createTransferCheckedInstruction(ata(T.publicKey), keys.mint().publicKey, ata(L.publicKey), T.publicKey, BigInt(it.cents) * CENT, DECIMALS, [], TOKEN_2022_PROGRAM_ID),
    );
    tx.sign(L, T);
    const raw = tx.serialize();
    sigs.push(await retry(() => conn.sendRawTransaction(raw, { skipPreflight: true })));
  }
  for (let k = 0; k < 40; k++) {
    const st = await retry(() => conn.getSignatureStatuses(sigs));
    if (st.value.every((v) => v && (v.confirmationStatus === 'confirmed' || v.confirmationStatus === 'finalized'))) break;
    await sleep(700);
  }
  return sigs.map((s) => ({ signature: s, explorer: explorer(s) }));
}
module.exports.payMany = payMany;

// The agent pays a contractor as *delegate* of the landlord's account. The monthly cap is the
// on-chain allowance: if it is exceeded the token program rejects the transfer, whatever our code says.
async function agentPay(job, contractorName) {
  const conn = connection();
  const A = keys.agent();
  const L = keys.landlord();
  const tx = new Transaction().add(
    memoIx(`MAINT ${job.id} ${job.invoiceRef}`, A.publicKey),
    createTransferCheckedInstruction(ata(L.publicKey), keys.mint().publicKey, ata(keys.contractor(contractorName).publicKey), A.publicKey, BigInt(job.cents) * CENT, DECIMALS, [], TOKEN_2022_PROGRAM_ID),
  );
  tx.feePayer = A.publicKey;
  const { blockhash, lastValidBlockHeight } = await retry(() => conn.getLatestBlockhash('confirmed'));
  tx.recentBlockhash = blockhash;
  tx.sign(A);
  const raw = tx.serialize();
  const sig = await retry(() => conn.sendRawTransaction(raw, { skipPreflight: true }));
  const res = await retry(() => conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed'));
  return { signature: sig, explorer: explorer(sig), failed: !!res.value.err, error: res.value.err ? JSON.stringify(res.value.err) : null };
}

async function raiseAllowance(extraCents) {
  const conn = connection();
  const L = keys.landlord();
  const acc = await getAccount(conn, ata(L.publicKey), 'confirmed', TOKEN_2022_PROGRAM_ID);
  const next = acc.delegatedAmount + BigInt(extraCents) * CENT;
  const sig = await send(conn, [
    memoIx(`ALLOWANCE +${extraCents} cents for maintenance agent`, L.publicKey),
    createApproveCheckedInstruction(ata(L.publicKey), keys.mint().publicKey, keys.agent().publicKey, L.publicKey, next, DECIMALS, [], TOKEN_2022_PROGRAM_ID),
  ], [L]);
  return { signature: sig, explorer: explorer(sig) };
}

async function agentState() {
  const conn = connection();
  const A = keys.agent();
  let allowanceCents = 0; let delegateOk = false;
  try {
    const acc = await retry(() => getAccount(readConn(), ata(keys.landlord().publicKey), 'confirmed', TOKEN_2022_PROGRAM_ID));
    delegateOk = !!acc.delegate && acc.delegate.equals(A.publicKey);
    allowanceCents = delegateOk ? Number(acc.delegatedAmount / CENT) : 0;
  } catch {}
  const sigs = await sigsFor(A.publicKey, 50);
  const txs = await parsedTxs(sigs.map((s) => s.signature));
  const attempts = [];
  txs.forEach((tx, i) => {
    if (!tx) return;
    const ins = tx.transaction.message.instructions;
    const memo = ins.filter((x) => x.program === 'spl-memo').map((x) => x.parsed).join(' ');
    if (!/^MAINT /.test(memo)) return;
    const t = ins.find((x) => x.parsed && x.parsed.type === 'transferChecked');
    attempts.push({
      signature: sigs[i].signature, explorer: explorer(sigs[i].signature), memo,
      cents: t ? Math.round(Number(t.parsed.info.tokenAmount.uiAmount) * 100) : null,
      failed: !!sigs[i].err, error: sigs[i].err ? JSON.stringify(sigs[i].err) : null,
      time: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
    });
  });
  return { agent: A.publicKey.toBase58(), allowanceCents, budgetCents: AGENT_BUDGET_CENTS, delegateOk, attempts };
}

// Every human decision (which tenant, which due day, refund or credit...) is written on Solana as a
// memo signed by the landlord. The decision log is public and permanent: no hidden database.
async function recordDecision(key, value) {
  const conn = connection();
  const L = keys.landlord();
  const text = `PIGIONE DECISION ${key}=${value}`.slice(0, 300);
  const sig = await send(conn, [memoIx(text, L.publicKey)], [L]);
  return { signature: sig, explorer: explorer(sig) };
}

async function readDecisions() {
  const sigs = await sigsFor(keys.landlord().publicKey, 1000);
  const out = {}; const evidence = {};
  // oldest first so that a later decision overrides an earlier one
  sigs.filter((s) => !s.err && s.memo).reverse().forEach((s) => {
    const m = s.memo.match(/PIGIONE DECISION ([^=]+)=(.*)$/);
    if (m) { out[m[1]] = m[2]; evidence[m[1]] = explorer(s.signature); }
  });
  return { answers: out, evidence };
}
Object.assign(module.exports, { agentPay, raiseAllowance, agentState, recordDecision, readDecisions });
