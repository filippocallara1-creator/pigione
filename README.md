# Pigione: recurring receivables that reconcile themselves, on Solana

**Collections, reconciliation, split payouts, refunds and an agent with an on-chain spending limit, delivered where payers already are: WhatsApp. First market: rent.**

**Track:** Money That Moves (Solana × Superteam UK) · ALFRD Hackathon, London, 5 December 2026
**Team:** Pigione · **Live demo:** https://pigione.vercel.app · **Demo video (2 min):** https://youtu.be/_HSoGjCKL7E · **Network:** Solana devnet, test funds only

> *Pigione* is old Italian for "rent".

![Rent day: 36 tenants settled automatically, only 4 exceptions need a human](docs/rent-day.jpg)

![The maintenance agent is refused by the token program when it exceeds its on-chain allowance](docs/agent-refused.jpg)

A property manager in Rome has 40 flats, most of them let to foreign students and workers. Every month they chase international bank transfers that arrive late, eaten by fees, with the wrong amount or no reference at all. Then someone spends hours working out who paid what and how much goes to each co-owner and to the building's condominium.

Pigione reads the landlord's own spreadsheet, sends every tenant a rent request on WhatsApp and gets them paid in euros on Solana in seconds. It reconciles every payment on-chain by invoice ID, splits the money between co-owners and the condominium, and **only brings the exceptions to a human**.

## What the judges can verify

| What | Where |
| --- | --- |
| Receiving account (memo required on every incoming transfer, Token-2022 extension) | [7FCLjMac…](https://explorer.solana.com/address/7FCLjMacuD5CYAx6X6Zz2RWURp3bdPCc7GdV2oJjVNff?cluster=devnet) |
| A tenant paying an invoice (memo = invoice ID) | [PIG-202612-INT01](https://explorer.solana.com/tx/2o8osT1B7HxaDFw8tikmJDsbQ8vycJ3fy8kBxig4e8mzgWWLWMMfkmtteEzW1AjkJVHJgMWbXgRLkUPH4SRVZF3b?cluster=devnet) |
| A split to co-owners and condominium in one transaction (memo = `SPLIT <invoice>`) | [SPLIT PIG-202612-INT01](https://explorer.solana.com/tx/3AQWBn5oHgSW2ZeYsLXevn9FsaZDc6Mr7A2doLFfUum4Nb9ibyK9x5rXk5UpQXjpN5h7tHpyZE6j2q1JuvLhPAti?cluster=devnet) |
| A refund of an overpayment (memo = `REFUND <invoice>`) | [REFUND PIG-202612-INT22](https://explorer.solana.com/tx/47xPKLZ1QkjYc8NCckrfYcPCcoCn2fHn52ciwM4oPCkt1nbLoHXDyfLKLmoB3HvKTvPDFc4Uzmuwsb9cqGVKHpRV?cluster=devnet) |
| The maintenance agent paying a contractor as on-chain delegate (memo = `MAINT ...`) | [MAINT €120 plumber](https://explorer.solana.com/tx/2j9vf25xjwNJZJ7xwKTLeWpaNoZiDUDqVPGLUjgACbxwJXCQms3UULawq6xuNg2bfkh2x3m5Cc3dXK1yyXj39ymD?cluster=devnet) |
| The same agent **refused by the token program** for exceeding its monthly allowance | [MAINT €480 refused, allowance €295 left](https://explorer.solana.com/tx/CVHJk15nkknC1C4RG3HvoohgV6AcpFmAUE9LrozafsEav9DejmotrdixBM44LZt4w7S8xjYzrnndHWQPkK6ENyA?cluster=devnet), then the landlord [raised the allowance](https://explorer.solana.com/tx/3t5sWrRLMVwJYxnUXwmZ8ioD7joMzTKUytBiTrTyJ6qTXy1M4xgLXYJakGmHzMwrn5ktZY7vvc4N1uvW884ckKRG?cluster=devnet) |

A recorded human decision (which invoice an unexplained €1,235 belongs to) is also on-chain: [PIGIONE DECISION who:…](https://explorer.solana.com/tx/4ckPYR9Zuq9DmArHXGfzngdNuRmgYz2mkjDRfi2uSsRqoA85MBFjQLwZr5Z4anuvDp8sPWweB76GqfNu2E66cSXA?cluster=devnet). A second tap on Pay for INT01 was refused by the server after re-reading the chain; a second Distribute for INT01 was refused the same way.

The links above are from our full test run. The live demo in the video runs on a fresh set of accounts (`PIGIONE_RUN`), so its links differ.

Token: `tEURC`, a Token-2022 test euro stablecoin created for this demo on devnet (6 decimals). Mint: [`Dn3pD5SYt6enbuhAANS32wCbdh4TZA9YQFcCEPzNy3Ey`](https://explorer.solana.com/address/Dn3pD5SYt6enbuhAANS32wCbdh4TZA9YQFcCEPzNy3Ey?cluster=devnet).
The in-app ledger (right column) is read from Solana on every refresh, and every amount links to its transaction.

## How it works

1. **Raw input.** `pack/leases.csv` and `pack/payees.csv` are spreadsheet exports in Italian format (semicolons, `1.250,00 €`, Italian headers), exactly as a landlord keeps them. They are read as-is, with no hand edits.
2. **Invoices, no guessing.** Each row becomes an invoice `PIG-YYYYMM-INTnn`. Every amount keeps a pointer to the file line it came from (hover it in the app). Ambiguous rows become questions instead of invoices:
   * a flat that appears twice (who is the current tenant?),
   * a missing due day,
   * an unreadable rent (`milleduecento`).
3. **Payment on WhatsApp.** The tenant gets a rent request (a Solana Pay link plus a one-tap demo wallet). The landlord sponsors the network fee, so the tenant never needs SOL.
4. **The chain is the ledger.** The landlord's token account has the **MemoTransfer extension** set to *required*, so no transfer can arrive without a reference. Pigione reads the account history and matches each memo to an invoice. Nothing is stored in a database.
5. **Exceptions only.** Exact payments are settled automatically. These cases are brought to the landlord with a choice:
   * **Partial payment:** ask for the balance, or accept it for this month.
   * **Overpayment:** refund the excess on-chain, or keep it as credit.
   * **Unknown reference:** pick the tenant it belongs to, or ignore it.
   * **Late payment:** send a reminder.
6. **Split.** Settled rent is paid out in one transaction per flat. Condominium charges go to the condominium and the rent goes to the co-owners by their share in `payees.csv`. Rounding is explicit, not hidden.
7. **Agent with a spending limit.** A maintenance agent pays contractors' invoices (`pack/maintenance.csv`). It may pay alone up to the per-job limit in `pack/contractors.csv`. Above that, it asks the landlord. Its monthly budget is not a number in our code: it is an SPL **delegate allowance** on the landlord's token account. When the agent tries to exceed it, the token program rejects the transfer, and the refused transaction is on the explorer.
8. **Retries are safe.** Before any payment or payout, Pigione re-reads the chain. Tapping "Pay" again on a settled invoice, or "Distribute" twice, is refused with a link to the existing transaction. Nothing is sent twice.

**Export for the accountant.** One click downloads a reconciliation report (CSV): every invoice with amount due, received, refunded and paid out, and the Solana transaction links behind each number.

## Engineering decision worth a look

We made the **blockchain the only source of truth** for money, and the **files the only source of truth** for what is owed. `lib/reconcile.js` is a pure function `(files, chain history, landlord answers) -> state`, so every number on screen can be recomputed by anyone from the CSVs and the explorer. Required memos (Token-2022 MemoTransfer) move "every payment has a reference" from a convention into a rule enforced by the token program.

## CRAFT

* **Context.** Built on Solana: euro stablecoins settle in seconds for a fraction of a cent, and memos plus Token Extensions make every payment self-describing.
* **Receptiveness.** The hardest stakeholder to win is the property manager or agency, the person accountable for numbers they didn't produce.
* **Audience (JTBD).** "On rent day, know who paid, chase only who didn't, and pay the owners correctly, without opening the bank statement."
* **Friction.** Exceptions buried in volume: foreign transfers with no reference, partial payments, duplicates, rows nobody updated.
* **Tactical.** Required on-chain references, automatic reconciliation, questions only for exceptions, and split plus refund in one tap. The moat is the reconciliation rules and the WhatsApp relationship with tenants.

## Beyond rent

The engine is not real-estate specific: it takes a ledger of who owes what (a CSV), issues on-chain-referenced payment requests, reconciles what arrives, routes the money to the right recipients and escalates only the exceptions. The same flow fits gym memberships, school fees, coworking desks, B2B subscriptions or freelancer invoices. Only the input file changes.

## Commercial potential

**First customer:** a small Rome property manager or agency with 20 to 100 flats let to international tenants. Our family company manages residential units in Rome, so we know this workflow first-hand.
**Pricing idea:** €1 per flat per month, or 0.3% of collected rent.
**The one change that would make it usable by our first customers:** euro on/off-ramp for the landlord (EURC to an IBAN) and tenant onboarding to a wallet. In production we would use EURC and a provider such as the Solana Developer Platform for custody wallets and payouts.

## What is mocked (honest list)

* **Tenants' wallets** are demo keypairs derived server-side, so the demo can show 40 tenants paying. A real tenant pays with their own wallet through the Solana Pay link, which is in the app.
* **tEURC** is a test token we minted on devnet. It stands in for EURC.
* **WhatsApp:** the chat interface is our own web UI styled as a chat. The "send from your phone" link opens real WhatsApp with the prefilled request. We used no WhatsApp Business API today.
* **Tenants and phone numbers are fictional.** Numbers are in the Ofcom range reserved for drama, +44 7700 900xxx.
* **The "Run rent day" button** simulates 39 tenants paying: 36 exactly, plus 3 deliberate exceptions (half paid, wrong reference, overpaid); one tenant does not pay (`lib/demo.js`).
* **The maintenance agent** is rule-based (per-job limit from `contractors.csv`, monthly cap enforced on-chain). It does not use a language model. Contractors and their invoices are fictional.

## Built today vs reused

* **Built today, from scratch:** everything in this repo (`lib/`, `api/`, `public/`, `pack/`). Nothing was reused from earlier projects.
* **Libraries:** `@solana/web3.js` and `@solana/spl-token` (Apache-2.0). Fonts: Inter and Fraunces (Google Fonts, OFL).
* **AI:** we used Claude to help plan, write and test the code. We reviewed the logic and checked results against the devnet explorer.

## Run it

```bash
npm install
# Vercel env vars (devnet only, never real keys):
#   PIGIONE_SEED=<any long random string>   derives the demo keypairs
#   SETUP_KEY=<random string>               protects /api/setup
#   SOLANA_RPC_URL=<devnet RPC URL>         optional, a dedicated devnet RPC (public ones rate-limit)
#   PIGIONE_RUN=<label>                     optional, a fresh set of demo accounts from the same seed
npx vercel dev
# fund the landlord address with devnet SOL (faucet.solana.com), then:
curl "http://localhost:3000/api/setup?key=$SETUP_KEY"
```

## Team contributions

* **Filippo Callarà:** everything else: product, problem research (family property management in Rome), reconciliation rules and exception choices, build, testing on devnet, demo and video narration.
* **Karim:** organised and shaped the idea: who the user is, the rent-collection problem and the exception-first approach.
* **Yabludlah:** worked out the Solana integration: Token-2022 account with required memo, invoice ID as memo, and the delegate allowance for the agent.
* **Mike:** helped with styling and coding of the chat interface.
