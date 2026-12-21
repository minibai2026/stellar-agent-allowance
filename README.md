# Stellar Agent Allowance

**Spending guardrails for AI agents that hold a Stellar wallet.**
Agents got wallets (x402, MPP) — but a wallet without limits is one prompt
injection away from drained. This is the policy layer that sits between the
agent and its key: the owner sets a per-period cap, a per-transaction cap,
and a recipient allowlist; any payment outside those bounds is rejected
*before* a transaction is built or signed, and every attempt — accepted or
rejected — lands in a SHA-256 hash-chained audit log the owner can verify.

Built for **Stellar Hacks: Full Orbit** (DoraHacks, Dec 2026).

**Demo video (70s):** [demo/stellar-agent-allowance-demo.mp4](https://raw.githubusercontent.com/minibai2026/stellar-agent-allowance/main/demo/stellar-agent-allowance-demo.mp4) — policy setup, the compliant 1 XLM testnet payment, over-cap / non-allowlisted rejections, and the hash-chained audit log.

## Who it's for

Anyone letting an autonomous agent pay for things on Stellar — API calls,
compute, data, other agents — who wants a hard ceiling the agent cannot
talk its way past, plus an audit trail of what it *tried* to pay, not just
what went through.

## How it works

1. **Register** — owner registers the agent with a per-period cap (integer
   stroops, no float money bugs), an optional per-transaction cap, and an
   allowlist of recipient accounts.
2. **Check** — every payment is checked in order: agent exists → not
   revoked → amount valid → recipient allowlisted → per-tx cap → period
   cap. A failed check means the transaction is never built or signed.
3. **Pay** — a compliant payment is built with the official Stellar SDK,
   signed with the agent keypair, and submitted to Horizon. The resulting
   tx hash is written into the audit entry.
4. **Audit** — the hash-chained log records registrations, payments,
   rejections (with reason), policy updates, and revocations. `verifyAuditLog()` recomputes
   the chain; any tampering breaks it.
5. **Update** — only the owner can change caps or the allowlist
   (`updatePolicy`); the agent cannot raise its own allowance, and a
   non-owner attempt is itself written to the audit log as a rejection.
   Spent-in-period is preserved, so lowering a cap below what is already
   spent blocks further payments until the period rolls.
6. **Revoke** — only the owner can revoke, effective immediately, and the
   revocation itself is a logged event.

## How to run

Requires Node 18+. Testnet only; friendbot funds the demo accounts — no
real money, no API keys.

```bash
npm install
node demo.js    # one-command demo (see below)
npm test        # 12 unit tests for the policy layer
```

The demo generates agent/vendor keypairs on first run (stored in
`.secrets/`, mode 0600, gitignored), funds them via friendbot, sets a
policy of **5 XLM/day, 2 XLM/tx, allowlist = [vendor]**, then attempts:

| Attempt | Result |
| --- | --- |
| 1 XLM to allowlisted vendor | submitted on-chain, tx hash printed |
| 3 XLM to vendor (over per-tx cap) | rejected `over_tx_cap`, never signed |
| 0.5 XLM to a stranger | rejected `not_allowlisted`, never signed |

## On-chain evidence (Stellar testnet)

- Agent account: [`GBEXXRU6VGGRNPVHLSBRW4XLFAABUNP3JCI34I7BGVBWPSS32JEQPUHJ`](https://stellar.expert/explorer/testnet/account/GBEXXRU6VGGRNPVHLSBRW4XLFAABUNP3JCI34I7BGVBWPSS32JEQPUHJ)
- Vendor account: [`GAD2EWSXMHMHDYKTBMFEGLU5Q5XASS6ZRP62DPBYUIKIL42H6HBWWNXU`](https://stellar.expert/explorer/testnet/account/GAD2EWSXMHMHDYKTBMFEGLU5Q5XASS6ZRP62DPBYUIKIL42H6HBWWNXU)
- Friendbot funding tx: [`f67b4540ac93d46d3b66c6be24e86b311abaca36584eb7ede4ff158a1245c790`](https://stellar.expert/explorer/testnet/tx/f67b4540ac93d46d3b66c6be24e86b311abaca36584eb7ede4ff158a1245c790)

- Guarded payment tx (1 XLM, policy-approved): [`d3b8d00bced8991a268cf74d2b55b8ff6b185092d43181f23d8fc4f63120fa60`](https://stellar.expert/explorer/testnet/tx/d3b8d00bced8991a268cf74d2b55b8ff6b185092d43181f23d8fc4f63120fa60) (ledger 6282323)

Honest status: testnet only, one developer-run demo, no users yet.

## Layout

- `src/policy.js` — caps/allowlist/revocation + hash-chained audit log (zero deps)
- `src/stellar.js` — Horizon testnet wiring; policy check gates signing
- `demo.js` — the one-command demo above
- `test/policy.test.js` — policy unit tests

## Next steps

- Move enforcement on-chain with Soroban smart-account delegation so caps
  hold even if the agent host is compromised (the 2026 smart-account track).
- x402 integration: auto-pay HTTP 402 challenges within the same caps.
- Anchor audit-log checkpoints on-chain for third-party verification.

## License

MIT
