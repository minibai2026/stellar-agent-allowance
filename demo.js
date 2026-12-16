// One-command demo: node demo.js
//
// Owner gives an AI agent a Stellar testnet wallet with guardrails:
//   - 5 XLM per day period cap, 2 XLM per-transaction cap
//   - recipient allowlist (one vendor account)
// Then the agent tries three payments:
//   1. 1 XLM to the allowlisted vendor      -> submitted on-chain, tx hash
//   2. 3 XLM to the vendor (over tx cap)    -> rejected before signing
//   3. 0.5 XLM to a stranger (not allowed)  -> rejected before signing
// Every attempt lands in the hash-chained audit log, printed at the end.
//
// Keypairs are generated on first run and stored in .secrets/ (mode 0600,
// gitignored). Testnet only — friendbot funds the accounts, no real money.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as StellarSdk from "@stellar/stellar-sdk";
import { AllowancePolicy, xlm } from "./src/policy.js";
import { guardedPay, fundWithFriendbot, nativeBalance, explorerTx, explorerAccount } from "./src/stellar.js";

const SECRET_DIR = new URL("./.secrets/", import.meta.url).pathname;

function loadOrCreateKeypair(name) {
  mkdirSync(SECRET_DIR, { recursive: true, mode: 0o700 });
  const path = `${SECRET_DIR}${name}.json`;
  if (existsSync(path)) {
    const { secret } = JSON.parse(readFileSync(path, "utf8"));
    return StellarSdk.Keypair.fromSecret(secret);
  }
  const kp = StellarSdk.Keypair.random();
  writeFileSync(path, JSON.stringify({ publicKey: kp.publicKey(), secret: kp.secret() }), { mode: 0o600 });
  return kp;
}

const agent = loadOrCreateKeypair("agent");
const vendor = loadOrCreateKeypair("vendor");
const stranger = StellarSdk.Keypair.random(); // never allowlisted, never funded

console.log("Agent account :", agent.publicKey());
console.log("Vendor account:", vendor.publicKey());
console.log("Funding via friendbot (testnet)...");
await fundWithFriendbot(agent.publicKey());
await fundWithFriendbot(vendor.publicKey());
console.log("Agent balance :", await nativeBalance(agent.publicKey()), "XLM (testnet)");

const policy = new AllowancePolicy();
policy.registerAgent({
  agentId: "shopping-agent",
  owner: "owner",
  capPerPeriodStroops: xlm(5),
  perTxCapStroops: xlm(2),
  allowlist: [vendor.publicKey()],
});
console.log("\nPolicy: 5 XLM/day, 2 XLM/tx, allowlist = [vendor]\n");

const attempts = [
  ["1 XLM to allowlisted vendor", vendor.publicKey(), xlm(1)],
  ["3 XLM to vendor (over per-tx cap)", vendor.publicKey(), xlm(3)],
  ["0.5 XLM to stranger (not allowlisted)", stranger.publicKey(), xlm(0.5)],
];

for (const [label, recipient, amountStroops] of attempts) {
  const r = await guardedPay({
    policy, agentId: "shopping-agent", agentKeypair: agent,
    recipient, amountStroops, memo: "agent-allowance-demo",
  });
  if (r.ok) {
    console.log(`OK       ${label}\n         tx: ${r.txHash}\n         ${explorerTx(r.txHash)}`);
  } else {
    console.log(`REJECTED ${label} — ${r.reason} (never signed, never submitted)`);
  }
}

console.log("\nAllowance after:", JSON.stringify(policy.allowance("shopping-agent"), null, 2));
console.log("\nAudit log (hash-chained, rejections included):");
for (const e of policy.auditLog()) {
  console.log(` #${e.seq} ${e.type} ${e.result}${e.reason ? ` (${e.reason})` : ""}` +
    `${e.amountStroops ? ` ${e.amountStroops / 10_000_000} XLM` : ""}` +
    `${e.txHash ? ` tx=${e.txHash.slice(0, 12)}…` : ""} hash=${e.hash.slice(0, 12)}…`);
}
console.log("Audit chain valid:", policy.verifyAuditLog());
console.log("\nAgent explorer :", explorerAccount(agent.publicKey()));
console.log("Vendor explorer:", explorerAccount(vendor.publicKey()));
