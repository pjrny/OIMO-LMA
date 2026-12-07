/**
 * Fan payment lane (crypto demo) — the intent -> pay -> confirm -> unlock flow.
 *
 * Flow: fan page -> POST /api/pay/intent (row in payment_intents, returns
 * address + memo + QR) -> fan sends ATOM/DOT -> POST /api/pay/confirm with
 * the tx hash -> demo verify (format check; a real chain-indexer check plugs
 * into the same spot) -> grantFanAccess() -> status 'granted'.
 *
 * The pay address lives in the CRYPTO_PAY_ADDRESS secret, so the owner can
 * swap it without a redeploy. Until it is set, the lane runs in explicit
 * demo mode (no address shown, every confirm is marked demo).
 *
 * Complements ./payments.ts, which holds the SFW/NSFW lane status, the
 * demo crypto quote, and the Authorize.net sandbox stub.
 */

import { grantFanAccess } from "./locker";

export interface FanpayEnv {
  IDENTITY_DB: D1Database;
  CRYPTO_PAY_ADDRESS?: string;
  CRYPTO_PAY_DENOM?: string;
  CRYPTO_PAY_AMOUNT?: string;
}

export function payConfig(env: FanpayEnv) {
  const denom = (env.CRYPTO_PAY_DENOM || "ATOM").toUpperCase();
  const amount = Number(env.CRYPTO_PAY_AMOUNT || 10);
  return {
    denom,
    amount: Number.isFinite(amount) && amount > 0 ? amount : 10,
    address: env.CRYPTO_PAY_ADDRESS || null, // null = demo mode, no real address configured
  };
}

function pid(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return "pay_" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

interface IntentRow {
  id: string;
  creator_name: string;
  course_title: string | null;
  fan_name: string;
  fan_email: string;
  denom: string;
  amount: number;
  pay_address: string | null;
  memo: string;
  tx_hash: string | null;
  status: string;
  demo: number;
  created_at: string;
  confirmed_at: string | null;
  granted_at: string | null;
}

function publicIntent(row: IntentRow, cfg: ReturnType<typeof payConfig>) {
  return {
    intentId: row.id,
    creatorName: row.creator_name,
    courseTitle: row.course_title,
    fan: { name: row.fan_name, email: row.fan_email },
    pay: {
      denom: row.denom,
      amount: row.amount,
      address: row.pay_address,
      memo: row.memo,
      demo: Boolean(row.demo),
    },
    status: row.status,
    txHash: row.tx_hash,
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at,
    grantedAt: row.granted_at,
    config: cfg,
  };
}

/** POST /api/pay/intent — fan starts a payment. */
export async function createIntent(body: any, env: FanpayEnv) {
  const creatorName = String(body?.creatorName || "").trim();
  const fanName = String(body?.fanName || "").trim();
  const fanEmail = String(body?.fanEmail || "").trim().toLowerCase();
  const courseTitle = body?.courseTitle ? String(body.courseTitle).slice(0, 200) : null;
  if (!creatorName) throw Object.assign(new Error("creatorName is required"), { status: 400 });
  if (!fanName) throw Object.assign(new Error("fanName is required"), { status: 400 });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(fanEmail)) throw Object.assign(new Error("valid fanEmail is required"), { status: 400 });

  const cfg = payConfig(env);
  const id = pid();
  const memo = `${creatorName.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10)}/${id.slice(4, 12).toUpperCase()}`;
  await env.IDENTITY_DB.prepare(
    `INSERT INTO payment_intents (id, creator_name, course_title, fan_name, fan_email, denom, amount, pay_address, memo, demo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(id, creatorName, courseTitle, fanName, fanEmail, cfg.denom, cfg.amount, cfg.address, memo, cfg.address ? 0 : 1)
    .run();
  const row = await env.IDENTITY_DB.prepare("SELECT * FROM payment_intents WHERE id = ?").bind(id).first<IntentRow>();
  return { ok: true, intent: row ? publicIntent(row, cfg) : { intentId: id } };
}

/** POST /api/pay/confirm — fan submits a tx hash; demo verify, then Odoo grant. */
export async function confirmIntent(body: any, env: FanpayEnv) {
  const intentId = String(body?.intentId || "");
  const txHash = String(body?.txHash || "").trim();
  if (!intentId) throw Object.assign(new Error("intentId is required"), { status: 400 });
  // Loose chain-agnostic tx-hash shape: hex (BTC/ETH/Cosmos-like) or base58 (DOT) 8..100 chars.
  if (!/^[a-fA-F0-9]{8,100}$|^[1-9A-HJ-NP-Za-km-z]{20,100}$/.test(txHash)) {
    throw Object.assign(new Error("txHash does not look like a chain transaction hash"), { status: 400 });
  }
  const row = await env.IDENTITY_DB.prepare("SELECT * FROM payment_intents WHERE id = ?").bind(intentId).first<IntentRow>();
  if (!row) throw Object.assign(new Error("intent not found"), { status: 404 });
  if (row.status === "granted") {
    return { ok: true, alreadyGranted: true, intent: publicIntent(row, payConfig(env)) };
  }

  // Demo verify: format check only. Real verification = poll a chain indexer
  // for an incoming transfer to pay_address matching amount + memo; same hook.
  await env.IDENTITY_DB.prepare(
    "UPDATE payment_intents SET tx_hash = ?, status = 'confirmed', confirmed_at = datetime('now') WHERE id = ?"
  )
    .bind(txHash, intentId)
    .run();

  // Grant the Odoo side (discuss channel + course enrollment). Failure here
  // leaves the payment confirmed but not granted; retry calls this again.
  const grant = await grantFanAccess(
    { creatorName: row.creator_name, courseTitle: row.course_title, fanName: row.fan_name, fanEmail: row.fan_email },
    env as any
  );
  await env.IDENTITY_DB.prepare(
    "UPDATE payment_intents SET status = 'granted', granted_at = datetime('now') WHERE id = ?"
  )
    .bind(intentId)
    .run();

  const updated = await env.IDENTITY_DB.prepare("SELECT * FROM payment_intents WHERE id = ?").bind(intentId).first<IntentRow>();
  return {
    ok: true,
    verified: true,
    demoVerify: true, // remove when the chain-indexer check replaces the format check
    intent: updated ? publicIntent(updated, payConfig(env)) : { intentId },
    grant: grant.grant,
  };
}

/** GET /api/pay/intent/:id — status polling for the fan page. */
export async function getIntent(intentId: string, env: FanpayEnv) {
  const row = await env.IDENTITY_DB.prepare("SELECT * FROM payment_intents WHERE id = ?").bind(intentId).first<IntentRow>();
  if (!row) throw Object.assign(new Error("intent not found"), { status: 404 });
  return { ok: true, intent: publicIntent(row, payConfig(env)) };
}
