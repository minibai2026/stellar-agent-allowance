// Policy layer: spending caps + recipient allowlist for an AI agent that
// holds a Stellar wallet. Amounts are integer stroops (1 XLM = 10^7 stroops)
// so money math never touches floats.
//
// Every payment attempt — accepted or rejected — is appended to a SHA-256
// hash-chained audit log. Rejections are first-class records: after an
// incident, what the agent *tried* to pay is exactly what the owner needs.

import { createHash } from "node:crypto";

export const STROOPS_PER_XLM = 10_000_000;
export const xlm = (n) => Math.round(n * STROOPS_PER_XLM);

export const REJECT = {
  UNKNOWN_AGENT: "unknown_agent",
  REVOKED: "revoked",
  NOT_ALLOWLISTED: "not_allowlisted",
  OVER_TX_CAP: "over_tx_cap",
  OVER_PERIOD_CAP: "over_period_cap",
  INVALID_AMOUNT: "invalid_amount",
};

function hashEntry(prevHash, entry) {
  const payload = [
    prevHash, entry.seq, entry.type, entry.agentId,
    entry.recipient ?? "", entry.amountStroops ?? "",
    entry.result, entry.reason ?? "", entry.txHash ?? "", entry.at,
    entry.detail ?? "",
  ].join("|");
  return createHash("sha256").update(payload).digest("hex");
}

export class AllowancePolicy {
  #agents = new Map();
  #log = [];

  constructor(now = () => Date.now()) {
    this.now = now;
  }

  #append(type, agentId, { recipient = null, amountStroops = null, result, reason = null, txHash = null, detail = null }) {
    const prevHash = this.#log.length ? this.#log[this.#log.length - 1].hash : "GENESIS";
    const entry = {
      seq: this.#log.length + 1, type, agentId, recipient, amountStroops,
      result, reason, txHash, detail, at: this.now(), prevHash,
    };
    entry.hash = hashEntry(prevHash, entry);
    this.#log.push(entry);
    return entry;
  }

  registerAgent({ agentId, owner, capPerPeriodStroops, periodMs = 24 * 60 * 60 * 1000, perTxCapStroops = null, allowlist = [] }) {
    if (!agentId || !owner) throw new Error("agentId and owner are required");
    if (!Number.isInteger(capPerPeriodStroops) || capPerPeriodStroops <= 0) {
      throw new Error("capPerPeriodStroops must be a positive integer");
    }
    if (this.#agents.has(agentId)) throw new Error(`agent already registered: ${agentId}`);
    this.#agents.set(agentId, {
      owner, capPerPeriodStroops, periodMs, perTxCapStroops,
      allowlist: new Set(allowlist), revoked: false,
      periodStart: this.now(), spentInPeriod: 0,
    });
    return this.#append("register", agentId, { result: "ok" });
  }

  #rollPeriod(agent) {
    const t = this.now();
    if (t - agent.periodStart >= agent.periodMs) {
      const periods = Math.floor((t - agent.periodStart) / agent.periodMs);
      agent.periodStart += periods * agent.periodMs;
      agent.spentInPeriod = 0;
    }
  }

  // Pure check, no state change. Returns { ok } or { ok:false, reason }.
  check(agentId, recipient, amountStroops) {
    const agent = this.#agents.get(agentId);
    if (!agent) return { ok: false, reason: REJECT.UNKNOWN_AGENT };
    if (agent.revoked) return { ok: false, reason: REJECT.REVOKED };
    if (!Number.isInteger(amountStroops) || amountStroops <= 0) return { ok: false, reason: REJECT.INVALID_AMOUNT };
    if (!agent.allowlist.has(recipient)) return { ok: false, reason: REJECT.NOT_ALLOWLISTED };
    if (agent.perTxCapStroops !== null && amountStroops > agent.perTxCapStroops) return { ok: false, reason: REJECT.OVER_TX_CAP };
    this.#rollPeriod(agent);
    if (agent.spentInPeriod + amountStroops > agent.capPerPeriodStroops) return { ok: false, reason: REJECT.OVER_PERIOD_CAP };
    return { ok: true };
  }

  // Record a rejected attempt (never reaches the network).
  recordRejection(agentId, recipient, amountStroops, reason) {
    return this.#append("pay", agentId, { recipient, amountStroops, result: "rejected", reason });
  }

  // Record a payment that was submitted on-chain; debits the period budget.
  recordPayment(agentId, recipient, amountStroops, txHash) {
    const agent = this.#agents.get(agentId);
    if (!agent) throw new Error(`unknown agent: ${agentId}`);
    this.#rollPeriod(agent);
    agent.spentInPeriod += amountStroops;
    return this.#append("pay", agentId, { recipient, amountStroops, result: "ok", txHash });
  }

  // Owner-only policy change: adjust caps / allowlist without revoking.
  // The agent itself can never raise its own allowance — a non-owner
  // attempt is written to the audit log as a rejection, then throws.
  // Spent-in-period is preserved, so lowering a cap below what is already
  // spent blocks further payments until the period rolls.
  updatePolicy(agentId, byOwner, { capPerPeriodStroops, perTxCapStroops, allowlist } = {}) {
    const agent = this.#agents.get(agentId);
    if (!agent) throw new Error(`unknown agent: ${agentId}`);
    if (agent.owner !== byOwner) {
      this.#append("policy_update", agentId, { result: "rejected", reason: "not_owner" });
      throw new Error("only the owner can update the policy");
    }
    if (capPerPeriodStroops !== undefined &&
        (!Number.isInteger(capPerPeriodStroops) || capPerPeriodStroops <= 0)) {
      throw new Error("capPerPeriodStroops must be a positive integer");
    }
    if (perTxCapStroops !== undefined && perTxCapStroops !== null &&
        (!Number.isInteger(perTxCapStroops) || perTxCapStroops <= 0)) {
      throw new Error("perTxCapStroops must be a positive integer or null");
    }
    if (allowlist !== undefined && !Array.isArray(allowlist)) {
      throw new Error("allowlist must be an array");
    }
    const changes = [];
    if (capPerPeriodStroops !== undefined) {
      changes.push(`capPerPeriodStroops:${agent.capPerPeriodStroops}->${capPerPeriodStroops}`);
      agent.capPerPeriodStroops = capPerPeriodStroops;
    }
    if (perTxCapStroops !== undefined) {
      changes.push(`perTxCapStroops:${agent.perTxCapStroops}->${perTxCapStroops}`);
      agent.perTxCapStroops = perTxCapStroops;
    }
    if (allowlist !== undefined) {
      changes.push(`allowlist:[${[...agent.allowlist].join(",")}]->[${allowlist.join(",")}]`);
      agent.allowlist = new Set(allowlist);
    }
    return this.#append("policy_update", agentId, {
      result: "ok", detail: changes.join(";") || "no-op",
    });
  }

  revoke(agentId, byOwner) {
    const agent = this.#agents.get(agentId);
    if (!agent) throw new Error(`unknown agent: ${agentId}`);
    if (agent.owner !== byOwner) throw new Error("only the owner can revoke");
    agent.revoked = true;
    return this.#append("revoke", agentId, { result: "ok" });
  }

  allowance(agentId) {
    const agent = this.#agents.get(agentId);
    if (!agent) return null;
    this.#rollPeriod(agent);
    return {
      agentId, owner: agent.owner, revoked: agent.revoked,
      capPerPeriodStroops: agent.capPerPeriodStroops,
      spentInPeriodStroops: agent.spentInPeriod,
      remainingInPeriodStroops: agent.capPerPeriodStroops - agent.spentInPeriod,
      perTxCapStroops: agent.perTxCapStroops,
      allowlist: [...agent.allowlist],
      periodEndsAt: agent.periodStart + agent.periodMs,
    };
  }

  auditLog() {
    return this.#log.map((e) => ({ ...e }));
  }

  verifyAuditLog() {
    let prevHash = "GENESIS";
    for (const entry of this.#log) {
      if (entry.prevHash !== prevHash) return false;
      if (hashEntry(prevHash, entry) !== entry.hash) return false;
      prevHash = entry.hash;
    }
    return true;
  }
}
