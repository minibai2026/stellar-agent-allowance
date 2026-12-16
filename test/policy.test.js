import { test } from "node:test";
import assert from "node:assert/strict";
import { AllowancePolicy, REJECT, xlm } from "../src/policy.js";

function setup(now) {
  const policy = new AllowancePolicy(now);
  policy.registerAgent({
    agentId: "agent-1", owner: "owner",
    capPerPeriodStroops: xlm(5), perTxCapStroops: xlm(2),
    allowlist: ["GVENDOR"],
  });
  return policy;
}

test("compliant payment passes check and debits budget when recorded", () => {
  const p = setup();
  assert.deepEqual(p.check("agent-1", "GVENDOR", xlm(1)), { ok: true });
  p.recordPayment("agent-1", "GVENDOR", xlm(1), "abc123");
  assert.equal(p.allowance("agent-1").remainingInPeriodStroops, xlm(4));
});

test("over per-tx cap is rejected", () => {
  const p = setup();
  assert.equal(p.check("agent-1", "GVENDOR", xlm(3)).reason, REJECT.OVER_TX_CAP);
});

test("non-allowlisted recipient is rejected", () => {
  const p = setup();
  assert.equal(p.check("agent-1", "GSTRANGER", xlm(0.5)).reason, REJECT.NOT_ALLOWLISTED);
});

test("period cap accumulates across payments", () => {
  const p = setup();
  p.recordPayment("agent-1", "GVENDOR", xlm(2), "t1");
  p.recordPayment("agent-1", "GVENDOR", xlm(2), "t2");
  assert.equal(p.check("agent-1", "GVENDOR", xlm(2)).reason, REJECT.OVER_PERIOD_CAP);
  assert.equal(p.check("agent-1", "GVENDOR", xlm(1)).ok, true);
});

test("period rolls over and budget resets", () => {
  let t = 1_000_000;
  const p = setup(() => t);
  p.recordPayment("agent-1", "GVENDOR", xlm(5), "t1");
  assert.equal(p.check("agent-1", "GVENDOR", xlm(1)).ok, false);
  t += 24 * 60 * 60 * 1000 + 1;
  assert.equal(p.check("agent-1", "GVENDOR", xlm(1)).ok, true);
});

test("revocation blocks payments; only owner can revoke", () => {
  const p = setup();
  assert.throws(() => p.revoke("agent-1", "someone-else"));
  p.revoke("agent-1", "owner");
  assert.equal(p.check("agent-1", "GVENDOR", xlm(1)).reason, REJECT.REVOKED);
});

test("invalid amounts and unknown agents are rejected", () => {
  const p = setup();
  assert.equal(p.check("agent-1", "GVENDOR", 0).reason, REJECT.INVALID_AMOUNT);
  assert.equal(p.check("agent-1", "GVENDOR", 1.5).reason, REJECT.INVALID_AMOUNT);
  assert.equal(p.check("ghost", "GVENDOR", xlm(1)).reason, REJECT.UNKNOWN_AGENT);
});

test("rejections are in the audit log and the hash chain verifies", () => {
  const p = setup();
  p.recordRejection("agent-1", "GVENDOR", xlm(3), REJECT.OVER_TX_CAP);
  p.recordPayment("agent-1", "GVENDOR", xlm(1), "deadbeef");
  const log = p.auditLog();
  assert.equal(log.length, 3); // register + rejection + payment
  assert.equal(log[1].result, "rejected");
  assert.equal(log[2].txHash, "deadbeef");
  assert.equal(p.verifyAuditLog(), true);
});
