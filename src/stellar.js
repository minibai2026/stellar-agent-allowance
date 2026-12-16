// Stellar testnet wiring: the policy layer decides, this module submits.
// A payment that fails the policy check is rejected BEFORE any transaction
// is built or signed — the agent's key never touches an over-limit payment.

import * as StellarSdk from "@stellar/stellar-sdk";

export const HORIZON_TESTNET = "https://horizon-testnet.stellar.org";
export const FRIENDBOT = "https://friendbot.stellar.org";
export const explorerTx = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const explorerAccount = (addr) => `https://stellar.expert/explorer/testnet/account/${addr}`;

export function horizon() {
  return new StellarSdk.Horizon.Server(HORIZON_TESTNET);
}

// Fund a fresh testnet account via friendbot (no-op if already funded).
export async function fundWithFriendbot(publicKey) {
  const res = await fetch(`${FRIENDBOT}/?addr=${encodeURIComponent(publicKey)}`);
  if (res.ok) return { funded: true };
  // Friendbot returns 400 when the account already exists / was funded.
  const body = await res.text().catch(() => "");
  if (/already|exists|funded/i.test(body)) return { funded: false, alreadyFunded: true };
  throw new Error(`friendbot failed: HTTP ${res.status} ${body.slice(0, 200)}`);
}

export async function nativeBalance(publicKey) {
  const account = await horizon().loadAccount(publicKey);
  const native = account.balances.find((b) => b.asset_type === "native");
  return native ? native.balance : "0";
}

// Guarded payment: policy check first; only a compliant payment is built,
// signed with the agent keypair, and submitted to Horizon testnet.
// Returns { ok:true, txHash, entry } or { ok:false, reason, entry }.
export async function guardedPay({ policy, agentId, agentKeypair, recipient, amountStroops, memo }) {
  const verdict = policy.check(agentId, recipient, amountStroops);
  if (!verdict.ok) {
    const entry = policy.recordRejection(agentId, recipient, amountStroops, verdict.reason);
    return { ok: false, reason: verdict.reason, entry };
  }

  const server = horizon();
  const source = await server.loadAccount(agentKeypair.publicKey());
  const amountXlm = (amountStroops / 10_000_000).toFixed(7);
  const builder = new StellarSdk.TransactionBuilder(source, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: StellarSdk.Networks.TESTNET,
  }).addOperation(
    StellarSdk.Operation.payment({
      destination: recipient,
      asset: StellarSdk.Asset.native(),
      amount: amountXlm,
    }),
  );
  if (memo) builder.addMemo(StellarSdk.Memo.text(memo.slice(0, 28)));
  const tx = builder.setTimeout(60).build();
  tx.sign(agentKeypair);
  const result = await server.submitTransaction(tx);
  const entry = policy.recordPayment(agentId, recipient, amountStroops, result.hash);
  return { ok: true, txHash: result.hash, entry };
}
