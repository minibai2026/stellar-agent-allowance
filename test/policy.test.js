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

test("owner can raise/lower caps and change allowlist; spent is preserved", () => {
  const p = setup();
  p.recordPayment("agent-1", "GVENDOR", xlm(2), "t1");
  p.updatePolicy("agent-1", "owner", { capPerPeriodStroops: xlm(3) });
  assert.equal(p.allowance("agent-1").remainingInPeriodStroops, xlm(1));
  assert.equal(p.check("agent-1", "GVENDOR", xlm(2)).reason, REJECT.OVER_PERIOD_CAP);
  p.updatePolicy("agent-1", "owner", { allowlist: ["GNEWVENDOR"], perTxCapStroops: null });
  assert.equal(p.check("agent-1", "GVENDOR", xlm(1)).reason, REJECT.NOT_ALLOWLISTED);
  assert.equal(p.check("agent-1", "GNEWVENDOR", xlm(1)).ok, true);
  assert.equal(p.verifyAuditLog(), true);
  const updates = p.auditLog().filter((e) => e.type === "policy_update");
  assert.equal(updates.length, 2);
  assert.match(updates[0].detail, /capPerPeriodStroops:/);
});

test("agent cannot raise its own allowance; attempt is audit-logged", () => {
  const p = setup();
  assert.throws(
    () => p.updatePolicy("agent-1", "agent-1", { capPerPeriodStroops: xlm(1000) }),
    /only the owner/,
  );
  assert.equal(p.allowance("agent-1").capPerPeriodStroops, xlm(5));
  const last = p.auditLog().at(-1);
  assert.equal(last.type, "policy_update");
  assert.equal(last.result, "rejected");
  assert.equal(last.reason, "not_owner");
  assert.equal(p.verifyAuditLog(), true);
});

test("invalid policy updates throw and change nothing", () => {
  const p = setup();
  assert.throws(() => p.updatePolicy("agent-1", "owner", { capPerPeriodStroops: 0 }));
  assert.throws(() => p.updatePolicy("agent-1", "owner", { perTxCapStroops: 1.5 }));
  assert.throws(() => p.updatePolicy("agent-1", "owner", { allowlist: "GVENDOR" }));
  assert.throws(() => p.updatePolicy("ghost", "owner", { capPerPeriodStroops: xlm(1) }));
  assert.equal(p.allowance("agent-1").capPerPeriodStroops, xlm(5));
});

test("lowering cap below already-spent blocks until period rolls", () => {
  let t = 1_000_000;
  const p = setup(() => t);
  p.recordPayment("agent-1", "GVENDOR", xlm(2), "t1");
  p.updatePolicy("agent-1", "owner", { capPerPeriodStroops: xlm(1) });
  assert.equal(p.check("agent-1", "GVENDOR", xlm(0.5)).reason, REJECT.OVER_PERIOD_CAP);
  t += 24 * 60 * 60 * 1000 + 1;
  assert.equal(p.check("agent-1", "GVENDOR", xlm(0.5)).ok, true);
});
