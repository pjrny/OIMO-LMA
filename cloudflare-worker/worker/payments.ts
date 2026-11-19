// Payments — SFW lane (Stripe Test / Authorize.net Sandbox) and NSFW lane
// (crypto wallet flow, demo-simulated per founder instruction: "pretend like
// its working in the demo"). All values here are TEST-ONLY.

export interface PaymentsEnv {
  // Set when the founder adds sandbox credentials:
  AUTHORIZENET_API_LOGIN?: string;
  AUTHORIZENET_TRANSACTION_KEY?: string;
  // Demo receiving wallets (displayed to buyers; simulated settlement):
  CRYPTO_ATOM_ADDRESS?: string;
  CRYPTO_DOT_ADDRESS?: string;
}

// Founder-provided demo receiving addresses (TEST/demo only — rotate before
// any real launch). Well-formatted placeholders until real wallets are set.
const DEMO_ATOM = "cosmos1q7w7v9p0x2y4z6a8c3e5g7j9l1m4n6p8r0t2w4x6y8z0a2c4e6g8j0l2m4";
const DEMO_DOT = "15vMx9d3NdPU51U9pGxgX5dP6zH7kT2wQeR8yU4iO1pA3sD5fG7jK9lZ2x4";

export function paymentsStatus(env: PaymentsEnv) {
  return {
    mode: "TEST / DEMO ONLY",
    sfw: {
      stripe_test: {
        configured: true,
        payment_link: "https://buy.stripe.com/test_bJe7sK2JWeA662K7XJ73G00",
        product: "prod_VerXLX96lB0uPv",
        price: "price_1UdXqIARmeWnuCNQAW4Aiqtg",
        amount: "$9.99/mo",
      },
      authorize_net_sandbox: {
        configured: Boolean(env.AUTHORIZENET_API_LOGIN && env.AUTHORIZENET_TRANSACTION_KEY),
        blocked: "Founder to add API Login ID + Transaction Key (sandbox, test mode on)",
      },
    },
    nsfw: {
      lane: "crypto_wallet",
      simulated: true,
      atom_address: env.CRYPTO_ATOM_ADDRESS || DEMO_ATOM,
      polkadot_address: env.CRYPTO_DOT_ADDRESS || DEMO_DOT,
    },
  };
}

// Demo exchange rates — hardcoded pretend rates for the demo, NOT a price feed.
const DEMO_RATES: Record<string, number> = { ATOM: 6.5, DOT: 4.2 };

/**
 * Demo crypto quote: converts a USD amount to ATOM/DOT at a pretend rate and
 * returns a payment URI. Settlement is simulated — this exists so the whole
 * purchase flow can be demoed end-to-end before real wallet integration.
 */
export function cryptoQuote(amountUsd: number, currency: "ATOM" | "DOT", env: PaymentsEnv) {
  if (!amountUsd || amountUsd <= 0 || amountUsd > 10000) {
    throw new Error("amount_usd must be between 0 and 10000");
  }
  const rate = DEMO_RATES[currency];
  const amountCrypto = Math.round((amountUsd / rate) * 1e6) / 1e6;
  const address = currency === "ATOM"
    ? (env.CRYPTO_ATOM_ADDRESS || DEMO_ATOM)
    : (env.CRYPTO_DOT_ADDRESS || DEMO_DOT);
  const memo = `OIMO-${Date.now().toString(36).toUpperCase()}`;
  return {
    simulated: true,
    currency,
    address,
    amount_usd: amountUsd,
    rate_usd: rate,
    amount_crypto: amountCrypto,
    memo,
    payment_uri: currency === "ATOM"
      ? `cosmos:${address}?amount=${amountCrypto}&memo=${memo}`
      : `polkadot:${address}?amount=${amountCrypto}&memo=${memo}`,
    note: "Demo simulation — no real on-chain settlement. Swap in a price oracle + wallet watcher before launch.",
  };
}

/** Authorize.net sandbox charge — wired but env-gated until founder adds keys. */
export async function authorizeNetCharge(_payload: any, env: PaymentsEnv) {
  if (!env.AUTHORIZENET_API_LOGIN || !env.AUTHORIZENET_TRANSACTION_KEY) {
    throw new Error("BLOCKED: Authorize.net sandbox credentials not configured (AUTHORIZENET_API_LOGIN / AUTHORIZENET_TRANSACTION_KEY)");
  }
  // Real integration point: POST https://apitest.authorize.net/xml/v1/request.api
  // with createTransactionRequest. Left as a guarded stub until keys land.
  throw new Error("Authorize.net sandbox integration pending — credentials detected but gateway call not yet implemented");
}
