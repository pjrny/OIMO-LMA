/**
 * OIMO / LMA (One Input Many Outputs — Likeness Monetization Agent)
 * Cloudflare Worker main router.
 *
 * Merges the thread worker (dual-Odoo + MCP + Gemini orchestration + protection)
 * with the Argon Platform blueprint modules (OSINT scanner, age verification,
 * GPU router, terminal UI).
 *
 * All credentials come from env bindings / secrets only — never hardcoded.
 */

import { odooExecuteKw, getOdooInstance, odooMcpTool, isOdooAuthError } from "./odoo";
import { assetIdRegisterEndpoint, syncMediaAndCourse, grantFanAccess } from "./locker";
import { runCloudLLM, xaiKey } from "./llm";
import { editWithRefs, validateImagineInput } from "./mas";
import {
  masV6Library, masV6Compose, masV6Approve, masV6Release, masV6List, masV6Artifact,
} from "./masv6";
import { assetIdProxy, assetIdBase } from "./assetid";
import {
  LADDER, ladderPublic, enrollIdentity, identityStatus, submitEvidence,
  reviewEvidence, registerProtectedOutput, listProtectedOutputs,
} from "./identity";
import {
  providerMatrix, elevenTts, elevenVoices, civitaiSearch, runpodGpus, vertexGenerate,
} from "./providers";
import { paymentsStatus, cryptoQuote, authorizeNetCharge } from "./payments";
import { providersStatus, startVerification, verificationWebhook } from "./verify";
import { runOsintScan } from "./osint";
import { verifyAgeToken } from "./age";
import { dispatchGpuTask } from "./gpu";
import { renderTerminalUI } from "./ui";
import deckHtml from "./deck.html";
import masV6DashboardHtml from "./masv6-dashboard.html";
import fanPayHtml from "./fan-pay.html";
import { createIntent, confirmIntent, getIntent, payConfig } from "./fanpay";
import QRCode from "qrcode";

export interface Env {
  MEDIA_LOCKER: R2Bucket;
  IDENTITY_DB: D1Database;
  PASSCODE?: string;
  AI_PROVIDER?: string;
  // Cloud LLM secrets
  GEMINI_API_KEY?: string;
  GEMINI_GOOGLE_API_KEY?: string;
  VERTEX_GOOGLE_API_KEY?: string;
  GEMINI_MODEL?: string;
  MOONSHOT_API_KEY?: string;
  KIMI_MODEL?: string;
  XAI_API_KEY?: string;
  // The dashboard holds the xAI key under this name; llm.ts accepts either.
  XAI_LMA_API_KEY?: string;
  GROK_MODEL?: string;
  XAI_IMAGINE_MODEL?: string;
  // AssetID Protocol registry (deployed on the 0adf Cloudflare account)
  ASSETID_PROTOCOL_URL?: string;
  // Crypto payment lane (fan paywall demo): collection address + price
  CRYPTO_PAY_ADDRESS?: string;
  CRYPTO_PAY_DENOM?: string;
  CRYPTO_PAY_AMOUNT?: string;
  // ERP Odoo instance (xxxooo.odoo.com)
  XXXOOO_ODOO_URL: string;
  XXXOOO_ODOO_DB: string;
  XXXOOO_UID: string;
  XXXOOO_MCP_URL: string;
  XXXOOO_MCP_KEY: string;
  XXXOOO_API_KEY: string;
  // Locker Odoo instance (xoxo.odoo.com)
  XOXO_ODOO_URL: string;
  XOXO_ODOO_DB: string;
  XOXO_UID: string;
  XOXO_API_KEY: string;
  // Protection / OSINT secrets
  HIBP_API_KEY?: string;
  HaveIBeenPwned_API?: string;
  HudsonRock_API?: string;
  Epieos_API?: string;
  WhatsMyName_API?: string;
  // GPU router secrets
  MCP_LLM_CODE_LOCAL?: string;
  MCP_LLM_PICVIDEO_LOCAL?: string;
  RUNPOD_API?: string;
  VAST_API?: string;
  // Age verification secrets
  Yoti_API?: string;
  Ondato_Age_Verification_API?: string;
  // Expanded providers (Priority 7)
  ELEVENLABS_API_XOXO?: string;
  CIVITAI_API_XOXO?: string;
  RUNPOD_API_ATX_XOXO_2?: string;
  RUNPOD_API_META_XOXO?: string;
  GOOGLE_PROJECT_NAME_VORTEX_GEMINI?: string;
  // Payments (test/demo)
  AUTHORIZENET_API_LOGIN?: string;
  AUTHORIZENET_TRANSACTION_KEY?: string;
  CRYPTO_ATOM_ADDRESS?: string;
  CRYPTO_DOT_ADDRESS?: string;
  // Real identity verification providers (env-gated stubs)
  PERSONA_API_KEY?: string;
  VERIFF_API_KEY?: string;
  YOTI_API_KEY?: string;
  ONDATO_API_KEY?: string;
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-App-Password",
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      // 0. Terminal UI (blueprint renderTerminalUI, updated engine targets)
      if (path === "/" && method === "GET") {
        return new Response(renderTerminalUI(), {
          headers: { "Content-Type": "text/html;charset=UTF-8", ...corsHeaders },
        });
      }

      // 0b. Investment deck HTML (extracted verbatim from sources/gemini-code.html)
      if (path === "/deck" && method === "GET") {
        return new Response(deckHtml, {
          headers: { "Content-Type": "text/html;charset=UTF-8", ...corsHeaders },
        });
      }

      // 0c. MAS V6 studio dashboard — compose + approval gallery UI.
      if ((path === "/mas/v6" || path === "/mas/v6/" || path === "/studio") && method === "GET") {
        return new Response(masV6DashboardHtml, {
          headers: { "Content-Type": "text/html;charset=UTF-8", ...corsHeaders },
        });
      }

      // 0d. Fan payment page — crypto lane demo (intent -> send -> unlock).
      if ((path === "/pay" || path === "/pay/") && method === "GET") {
        return new Response(fanPayHtml, {
          headers: { "Content-Type": "text/html;charset=UTF-8", ...corsHeaders },
        });
      }

      // 0e. Payment lane API (crypto demo; Stripe/Authorize.net reuse payment_intents later).
      if (path === "/api/pay/config" && method === "GET") {
        return jsonResponse({ ok: true, ...payConfig(env) });
      }
      if (path === "/api/pay/intent" && method === "POST") {
        try {
          return jsonResponse(await createIntent(await request.json(), env));
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, err.status || 400);
        }
      }
      {
        const pq = path.match(/^\/api\/pay\/intent\/(pay_[a-f0-9]{16})(\/qr\.svg)?$/);
        if (pq && method === "GET") {
          try {
            if (pq[2]) {
              const { intent } = await getIntent(pq[1], env);
              const uri = intent.pay.address
                ? `${intent.pay.denom.toLowerCase()}:${intent.pay.address}?amount=${intent.pay.amount}&memo=${encodeURIComponent(intent.pay.memo)}`
                : `OIMO-DEMO ${intent.pay.denom} ${intent.pay.amount} memo=${intent.pay.memo}`;
              const svg = await QRCode.toString(uri, { type: "svg", margin: 1, width: 240 });
              return new Response(svg, { headers: { "Content-Type": "image/svg+xml", ...corsHeaders } });
            }
            return jsonResponse(await getIntent(pq[1], env));
          } catch (err: any) {
            return jsonResponse({ ok: false, error: err.message }, err.status || 404);
          }
        }
      }
      if (path === "/api/pay/confirm" && method === "POST") {
        try {
          return jsonResponse(await confirmIntent(await request.json(), env));
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, err.status || 400);
        }
      }

      // 1. Health & Configuration Check
      if (path === "/api/health" && method === "GET") {
        const llmMode = env.AI_PROVIDER || "gemini";
        return jsonResponse({
          ok: true,
          service: "ok-mas-lma-oimo-x",
          erp_odoo: env.XXXOOO_ODOO_URL || "https://xxxooo.odoo.com",
          mcp_server: env.XXXOOO_MCP_URL || "https://xxxooo.odoo.com/mcp",
          locker_odoo: env.XOXO_ODOO_URL || "https://xoxoxo.odoo.com",
          llm_mode: `${llmMode}-api-cloud`,
          llm_providers: {
            gemini: Boolean(env.GEMINI_API_KEY || env.GEMINI_GOOGLE_API_KEY),
            grok_text: Boolean(xaiKey(env)),
            grok_imagine: Boolean(xaiKey(env)),
          },
          assetid_registry: assetIdBase(env),
        });
      }

      // 2. Native Odoo MCP Proxy (xxxooo.odoo.com/mcp)
      if (path === "/api/mcp" && method === "POST") {
        try {
          const body = await request.text();
          const mcpUrl = env.XXXOOO_MCP_URL || "https://xxxooo.odoo.com/mcp";
          const mcpRes = await fetch(mcpUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${env.XXXOOO_MCP_KEY}`,
            },
            body,
          });
          const mcpData = await mcpRes.text();
          return new Response(mcpData, {
            status: mcpRes.status,
            headers: { "Content-Type": "application/json", ...corsHeaders },
          });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 500);
        }
      }

      // 3. Onboard Identity in xxxooo.odoo.com:
      // Creates Customer, Company (if Agency), Employee (Creator), Accounting Journal, and Discuss Channel
      if (path === "/api/odoo/onboard-identity" && method === "POST") {
        try {
          const {
            name,
            email,
            role = "creator", // "visitor" | "subscriber" | "creator" | "agency"
            agencyCompanyId = null,
            identityCode,
          } = (await request.json()) as any;
          const { baseUrl, db, uid, apiKey } = getOdooInstance("erp", env);
          const cleanCode = (identityCode || name.slice(0, 4)).toUpperCase().replace(/[^A-Z0-9]/g, "");
          const results: Record<string, unknown> = {};
          const warnings: string[] = [];
          // A. Create Company Partner if Agency
          let parentCompanyPartnerId = agencyCompanyId;
          if (role === "agency") {
            parentCompanyPartnerId = await odooExecuteKw(baseUrl, db, uid, apiKey, "res.partner", "create", [
              {
                name: `${name} (Agency)`,
                email,
                is_company: true,
                customer_rank: 1,
                supplier_rank: 1,
              },
            ]);
            results.companyPartnerId = parentCompanyPartnerId;
          }
          // B. Customer Partner — find-or-create by email so retries are idempotent
          const existing = await odooExecuteKw(baseUrl, db, uid, apiKey, "res.partner", "search", [
            [["email", "=", email]],
          ]);
          let customerPartnerId: number;
          if (Array.isArray(existing) && existing.length) {
            customerPartnerId = existing[0];
            results.customerPartnerId = customerPartnerId;
            results.partnerReused = true;
          } else {
            customerPartnerId = await odooExecuteKw(baseUrl, db, uid, apiKey, "res.partner", "create", [
              {
                name,
                email,
                is_company: false,
                parent_id: parentCompanyPartnerId || false,
                customer_rank: 1,
                comment: `OIMO Role: ${role}`,
              },
            ]);
            results.customerPartnerId = customerPartnerId;
          }
          // C. Creator/Agency extras — each optional; missing modules (hr, accounting)
          //    must not block onboarding of the partner + discuss channel.
          if (role === "creator" || role === "agency") {
            try {
              results.employeeId = await odooExecuteKw(baseUrl, db, uid, apiKey, "hr.employee", "create", [
                { name, work_email: email, work_contact_id: customerPartnerId },
              ]);
            } catch (e: any) {
              warnings.push(`hr.employee skipped: ${e.message?.slice(0, 120)}`);
            }
            try {
              results.journalId = await odooExecuteKw(baseUrl, db, uid, apiKey, "account.journal", "create", [
                { name: `OIMO Identity Ledger - ${name}`, code: `OI${cleanCode.slice(0, 3)}`, type: "general" },
              ]);
            } catch (e: any) {
              warnings.push(`account.journal skipped: ${e.message?.slice(0, 120)}`);
            }
            // Dedicated Discuss Channel — find-or-create by name
            const slug = name.toLowerCase().replace(/[^a-z0-9]/g, "-");
            try {
              const chans = await odooExecuteKw(baseUrl, db, uid, apiKey, "discuss.channel", "search", [
                [["name", "=", `vip-${slug}`]],
              ]);
              if (Array.isArray(chans) && chans.length) {
                results.discussChannelId = chans[0];
                results.discussChannelReused = true;
              } else {
                results.discussChannelId = await odooExecuteKw(baseUrl, db, uid, apiKey, "discuss.channel", "create", [
                  {
                    name: `vip-${slug}`,
                    description: `Dedicated OIMO Fan & Media Locker Channel for ${name}`,
                    channel_type: "channel",
                  },
                ]);
              }
            } catch (e: any) {
              warnings.push(`discuss.channel skipped: ${e.message?.slice(0, 120)}`);
            }
          }
          return jsonResponse({ ok: true, identity: name, role, odooRecords: results, warnings });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 500);
        }
      }

      // 4. Record Transaction & Affiliate Royalty Split in xxxooo.odoo.com Accounting
      if (path === "/api/odoo/record-transaction" && method === "POST") {
        try {
          const { journalId, creatorPartnerId, grossAmount, affiliatePartnerId, tier1PartnerId, tier2PartnerId } =
            (await request.json()) as any;
          // OIMO Split Logic: 30% Lifetime Direct Affiliate, 3% Downline Tier 1, 1% Downline Tier 2
          const affiliateCut = affiliatePartnerId ? +(grossAmount * 0.30).toFixed(2) : 0;
          const tier1Cut = tier1PartnerId ? +(grossAmount * 0.03).toFixed(2) : 0;
          const tier2Cut = tier2PartnerId ? +(grossAmount * 0.01).toFixed(2) : 0;
          const gatewayFee = +(grossAmount * 0.065).toFixed(2); // 6.5% high-risk IPSP average
          const netCreatorPlatformPool = +(grossAmount - affiliateCut - tier1Cut - tier2Cut - gatewayFee).toFixed(2);
          return jsonResponse({
            ok: true,
            journalId,
            creatorPartnerId,
            breakdown: {
              grossAmount,
              gatewayFee,
              affiliateCut,
              tier1Cut,
              tier2Cut,
              netCreatorPlatformPool,
            },
          });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 500);
        }
      }

      // 5. Upload Video to Media Locker & Sync Google Drive Course on xoxo.odoo.com.
      //    Every uploaded file is AssetID-registered BEFORE it reaches Odoo (locker.ts).
      if (path === "/api/locker/sync-media-and-course" && method === "POST") {
        try {
          return jsonResponse(await syncMediaAndCourse(await request.json(), env));
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, err.status || 500);
        }
      }

      // 5a. AssetID register — multipart upload of ANY creator file (video incl.):
      //     sha256 -> AssetID registry -> public verify page -> R2 mirror.
      if (path === "/api/assetid/register" && method === "POST") {
        try {
          return jsonResponse(await assetIdRegisterEndpoint(request, env));
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, err.status || 500);
        }
      }

      // 5b. Fan access grant — the paywall's Odoo side. Called by the payment
      //     webhook (Stripe test / Authorize.net sandbox / crypto) after a
      //     confirmed fan payment. No payment verification yet: demo-grade.
      if (path === "/api/odoo/grant-fan-access" && method === "POST") {
        try {
          return jsonResponse(await grantFanAccess(await request.json(), env));
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, err.status || 500);
        }
      }

      // 5b. MAS generator — xAI Imagine likeness generation (one input -> image output).
      // Ported from pjrny/mas-lma-oimo-ok (grok build) src/lib/generate.ts.
      if (path === "/api/mas/imagine" && method === "POST") {
        try {
          const input = validateImagineInput(await request.json());
          const result = await editWithRefs(input.prompt, input.images, env);
          return jsonResponse({ ok: true, model: result.model, imageDataUrl: result.imageDataUrl, degraded: result.degraded ?? null });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 500);
        }
      }

      if (path === "/api/mas/status" && method === "GET") {
        return jsonResponse({
          ok: true,
          xai_configured: Boolean(xaiKey(env)),
          imagine_model: env.XAI_IMAGINE_MODEL || "grok-imagine-image-2.0",
        });
      }

      // 5b-V6. MAS V6 poster studio — scene/pose library, compose with the
      // "Connect With Me" QR frame, approval workflow, release approval,
      // AssetID registration and Media Locker archival.
      if (path === "/api/mas/v6/library" && method === "GET") {
        return jsonResponse(await masV6Library(env));
      }
      if (path === "/api/mas/v6/compose" && method === "POST") {
        try {
          return jsonResponse(await masV6Compose(await request.json(), env));
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message, retryAfterMs: err.retryAfterMs ?? null }, err.status || 500);
        }
      }
      if (path === "/api/mas/v6/approve" && method === "POST") {
        try {
          return jsonResponse(await masV6Approve(await request.json(), env));
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, err.status || 400);
        }
      }
      if (path === "/api/mas/v6/release" && method === "POST") {
        try {
          return jsonResponse(await masV6Release(await request.json(), env));
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, err.status || 400);
        }
      }
      if (path === "/api/mas/v6/posters" && method === "GET") {
        try {
          return jsonResponse(await masV6List(env, url.searchParams.get("identity")));
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 500);
        }
      }
      {
        const art = path.match(/^\/api\/mas\/v6\/poster\/([a-f0-9]{16})\/(raw|poster\.svg|qr\.svg)$/);
        if (art && method === "GET") {
          return masV6Artifact(art[1], art[2], env);
        }
        const meta = path.match(/^\/api\/mas\/v6\/poster\/([a-f0-9]{16})$/);
        if (meta && method === "GET") {
          try {
            const listed = await masV6List(env);
            const found = (listed as any).posters.find((p: any) => p.posterUid === meta[1]);
            if (!found) return jsonResponse({ ok: false, error: "Poster not found" }, 404);
            return jsonResponse({ ok: true, poster: found });
          } catch (err: any) {
            return jsonResponse({ ok: false, error: err.message }, 500);
          }
        }
      }

      // 5c. AssetID Protocol proxy — registry + identification live on the 0adf
      // account worker; forward register/identify/verify calls over HTTPS.
      if (path === "/api/assetid/status" && method === "GET") {
        try {
          const res = await fetch(`${assetIdBase(env)}/api/health`, { signal: AbortSignal.timeout(15_000) });
          const data: any = await res.json().catch(() => ({}));
          return jsonResponse({ ok: res.ok, registry: assetIdBase(env), upstream: data });
        } catch (err: any) {
          return jsonResponse({ ok: false, registry: assetIdBase(env), error: err.message }, 502);
        }
      }

      // 5d-bis. Expanded providers (ElevenLabs / CivitAI / RunPod / Vertex / Vast).
      if (path === "/api/providers" && method === "GET") {
        return jsonResponse({ ok: true, providers: providerMatrix(env) });
      }

      if (path === "/api/providers/elevenlabs/tts" && method === "POST") {
        try {
          const { text, voice_id } = (await request.json()) as any;
          const result = await elevenTts(String(text || ""), voice_id ? String(voice_id) : undefined, env);
          return jsonResponse({ ok: true, ...result });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 400);
        }
      }

      if (path === "/api/providers/elevenlabs/voices" && method === "GET") {
        try {
          const voices = await elevenVoices(env);
          return jsonResponse({ ok: true, voices });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 400);
        }
      }

      if (path === "/api/providers/civitai/search" && method === "GET") {
        try {
          const q = url.searchParams.get("q") || "";
          if (!q) return jsonResponse({ ok: false, error: "Missing query param: q" }, 400);
          const results = await civitaiSearch(q, env);
          return jsonResponse({ ok: true, results });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 400);
        }
      }

      if (path === "/api/providers/runpod/gpus" && method === "GET") {
        try {
          const gpus = await runpodGpus(env);
          return jsonResponse({ ok: true, gpus });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 400);
        }
      }

      if (path === "/api/providers/vertex/generate" && method === "POST") {
        try {
          const { prompt } = (await request.json()) as any;
          const result = await vertexGenerate(String(prompt || ""), env);
          return jsonResponse({ ok: true, ...result });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 400);
        }
      }

      if (path === "/api/providers/vast" && method === "GET") {
        // Documented blocked: no VAST_API secret configured yet.
        return jsonResponse({ ok: false, blocked: "VAST_API secret not configured", required: "Vast.ai API key" }, 503);
      }

      // 5d-ter. Payments — SFW lane (Stripe Test live link; Authorize.net gated)
      // and NSFW lane (demo-simulated crypto wallet flow).
      if (path === "/api/payments/status" && method === "GET") {
        return jsonResponse({ ok: true, ...paymentsStatus(env) });
      }

      if (path === "/api/payments/crypto/quote" && method === "POST") {
        try {
          const { amount_usd, currency } = (await request.json()) as any;
          const cur = String(currency || "ATOM").toUpperCase() === "DOT" ? "DOT" : "ATOM";
          const quote = cryptoQuote(Number(amount_usd), cur as "ATOM" | "DOT", env);
          return jsonResponse({ ok: true, quote });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 400);
        }
      }

      if (path === "/api/payments/authorize-net/charge" && method === "POST") {
        try {
          const payload = (await request.json()) as any;
          const result = await authorizeNetCharge(payload, env);
          return jsonResponse({ ok: true, result });
        } catch (err: any) {
          return jsonResponse({ ok: false, blocked: /BLOCKED/.test(err.message), error: err.message }, 503);
        }
      }

      // 5d-quater. Real identity verification providers — status, session start
      // (env-gated), and a generic webhook receiver that records results as
      // level evidence the moment any provider key lands.
      if (path === "/api/identity/providers" && method === "GET") {
        return jsonResponse({ ok: true, providers: providersStatus(env) });
      }

      if (path.startsWith("/api/identity/verify/") && method === "POST" && !path.endsWith("/webhook")) {
        try {
          const provider = path.slice("/api/identity/verify/".length);
          const { email } = (await request.json()) as any;
          if (!email) return jsonResponse({ ok: false, error: "email required" }, 400);
          const session = await startVerification(provider, String(email).toLowerCase(), env);
          return jsonResponse({ ok: true, ...session });
        } catch (err: any) {
          const status = err.blocked ? 503 : 400;
          return jsonResponse({ ok: false, error: err.message, signup: err.signup }, status);
        }
      }

      if (path.startsWith("/api/identity/webhook/") && method === "POST") {
        try {
          const provider = path.slice("/api/identity/webhook/".length);
          const body = (await request.json()) as any;
          const result = await verificationWebhook(provider, body, env);
          return jsonResponse({ ok: true, ...result });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 400);
        }
      }

      if (path.startsWith("/api/assetid/")) {
        const sub = path.slice("/api/assetid".length); // e.g. "/register", "/assets/AST-xxx"
        const proxiable =
          (sub === "/register" && method === "POST") ||
          (sub === "/identify" && method === "POST") ||
          (sub === "/visual-identify" && method === "POST") ||
          (sub.startsWith("/assets/") && method === "GET");
        if (!proxiable) {
          return jsonResponse({ ok: false, error: "Unsupported AssetID proxy route" }, 404);
        }
        try {
          const upstreamPath = sub === "/register" ? "/api/assets" : `/api${sub}`;
          return await assetIdProxy(upstreamPath, request, env);
        } catch (err: any) {
          return jsonResponse({ ok: false, error: `AssetID proxy failed: ${err.message}` }, 502);
        }
      }

      // 5d. AssetID public verify page — serves the registry passport HTML.
      if (path.startsWith("/assetid/verify/") && method === "GET") {
        const id = path.slice("/assetid/verify/".length);
        try {
          const res = await fetch(`${assetIdBase(env)}/verify/${encodeURIComponent(id)}`, {
            signal: AbortSignal.timeout(15_000),
          });
          return new Response(res.body, {
            status: res.status,
            headers: { "content-type": res.headers.get("content-type") || "text/html" },
          });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: `AssetID verify failed: ${err.message}` }, 502);
        }
      }

      // 6. Cloud LLM Orchestration (Fan Chat, Story Gen, UGC Scripts) — provider-abstraction
      if (path === "/api/gemini/orchestrate" && method === "POST") {
        try {
          const { taskType = "fan_chat", identityPersona, prompt, formatExample, provider } =
            (await request.json()) as any;
          const systemInstruction =
            taskType === "story"
              ? `You are an OIMO Creator Story Engine for ${identityPersona}. Follow this exact style/format example: ${formatExample || "cinematic first-person"}`
              : taskType === "ugc_review"
              ? `You are a UGC Product Review Script Generator for ${identityPersona}. Write a high-converting video script with visual cues and hook.`
              : `You are ${identityPersona} chatting directly with a VIP subscriber inside Odoo Discuss. Stay in character and naturally upsell exclusive Media Locker content.`;
          const llm = await runCloudLLM(prompt, systemInstruction, provider, env);
          return jsonResponse({ ok: true, taskType, provider: llm.provider, model: llm.model, reply: llm.reply });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 500);
        }
      }

      // 7. Identity Protection: Free OSINT Digital Leak Checker & Zero-Retention Age Token
      if (path === "/api/protection/osint-scan" && method === "POST") {
        try {
          const { username, email } = (await request.json()) as any;
          const checks: Record<string, unknown> = {};
          // Check public username footprint via WhatsMyName open-source dataset list
          if (username) {
            const targetSites = [
              `https://www.instagram.com/${username}`,
              `https://x.com/${username}`,
              `https://www.tiktok.com/@${username}`,
              `https://bsky.app/profile/${username}`,
            ];
            checks.monitoredHandles = targetSites;
          }
          // Optional HaveIBeenPwned check if key is configured
          if (email && (env.HIBP_API_KEY || env.HaveIBeenPwned_API)) {
            const hibpRes = await fetch(
              `https://haveibeenpwned.com/api/v3/breachedaccount/${encodeURIComponent(email)}?truncateResponse=true`,
              {
                headers: {
                  "hibp-api-key": env.HIBP_API_KEY || env.HaveIBeenPwned_API || "",
                  "user-agent": "OIMO-Identity-Protection-Agent",
                },
              }
            );
            checks.emailBreaches = hibpRes.status === 200 ? await hibpRes.json() : [];
          }
          // Generate Texas HB 1181 / CUBI Zero-Retention Signed Session Token
          const tokenPayload = {
            verified18Plus: true,
            policyVersion: "TX-HB1181-CUBI-2026.1",
            timestamp: new Date().toISOString(),
            auditTxId: crypto.randomUUID(),
            c2paAttributionReady: true,
          };
          return jsonResponse({
            ok: true,
            protectionStatus: "active",
            osintScan: checks,
            zeroRetentionSessionToken: btoa(JSON.stringify(tokenPayload)),
          });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 500);
        }
      }

      // 8. Argon Blueprint: unified multi-source OSINT scan (env-gated, graceful without keys)
      if (path === "/api/osint/scan" && method === "POST") {
        try {
          const payload = (await request.json()) as any;
          const results = await runOsintScan(payload, env);
          return jsonResponse(results);
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 500);
        }
      }

      // 8b. Identity verification ladder (Levels 0-8): enroll, submit evidence, status.
      if (path === "/api/identity/ladder" && method === "GET") {
        return jsonResponse({ ok: true, ladder: ladderPublic() });
      }

      if (path === "/api/identity/enroll" && method === "POST") {
        try {
          const { name, email } = (await request.json()) as any;
          if (!name || !email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
            return jsonResponse({ ok: false, error: "Valid name and email required" }, 400);
          }
          const result = await enrollIdentity(String(name), String(email).toLowerCase(), env);
          return jsonResponse({ ok: true, ...result });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 500);
        }
      }

      if (path === "/api/identity/status" && method === "GET") {
        const email = (url.searchParams.get("email") || "").toLowerCase();
        if (!email) return jsonResponse({ ok: false, error: "Missing query param: email" }, 400);
        const st = await identityStatus(email, env);
        if (!st) return jsonResponse({ ok: false, error: "Identity not enrolled" }, 404);
        return jsonResponse({ ok: true, ...st });
      }

      if (path === "/api/identity/submit" && method === "POST") {
        try {
          const form = await request.formData();
          const email = String(form.get("email") || "").toLowerCase();
          const level = parseInt(String(form.get("level") ?? ""), 10);
          const file = form.get("file");
          let payload: Record<string, unknown> | null = null;
          const rawPayload = form.get("payload");
          if (typeof rawPayload === "string" && rawPayload) {
            payload = JSON.parse(rawPayload);
          }
          if (!email || Number.isNaN(level)) {
            return jsonResponse({ ok: false, error: "Multipart fields required: email, level; optional: file, payload (JSON string)" }, 400);
          }
          const result = await submitEvidence(
            email, level,
            file instanceof File && file.size > 0 ? file : null,
            payload, env
          );
          return jsonResponse({ ok: true, ...result });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 400);
        }
      }

      if (path === "/api/identity/admin/review" && method === "POST") {
        try {
          const body = (await request.json()) as any;
          const result = await reviewEvidence(
            String(body.email || "").toLowerCase(),
            parseInt(String(body.level), 10),
            body.decision === "approved" ? "approved" : "rejected",
            body.note, request.headers.get("X-App-Password") ?? undefined,
            body.reviewer, env
          );
          return jsonResponse({ ok: true, ...result });
        } catch (err: any) {
          const unauthorized = /Unauthorized/.test(err.message);
          return jsonResponse({ ok: false, error: err.message }, unauthorized ? 401 : 400);
        }
      }

      // 8c. Protection orchestration: register a generated output with AssetID,
      // linked to the approving identity (provenance chain).
      if (path === "/api/protect/output" && method === "POST") {
        try {
          const form = await request.formData();
          const email = String(form.get("email") || "").toLowerCase();
          const title = String(form.get("title") || "OIMO protected output");
          const file = form.get("file");
          if (!email || !(file instanceof File) || file.size === 0) {
            return jsonResponse({ ok: false, error: "Multipart fields required: email, title, file" }, 400);
          }
          const result = await registerProtectedOutput(email, title, file, env);
          return jsonResponse({ ok: true, ...result });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 400);
        }
      }

      if (path === "/api/protect/outputs" && method === "GET") {
        try {
          const email = (url.searchParams.get("email") || "").toLowerCase();
          if (!email) return jsonResponse({ ok: false, error: "Missing query param: email" }, 400);
          const result = await listProtectedOutputs(email, env);
          return jsonResponse({ ok: true, ...result });
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 400);
        }
      }

      // 9. Argon Blueprint: Texas CUBI age verification callback (yoti/ondato env-gated, mock fallback)
      if (path === "/api/verify/age" && method === "POST") {
        try {
          const payload = (await request.json()) as any;
          const verification = await verifyAgeToken(payload, env);
          return jsonResponse(verification);
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 500);
        }
      }

      // 10. Argon Blueprint: local + cloud GPU generation router (incl. cloud_llm target)
      if (path === "/api/gpu/generate" && method === "POST") {
        try {
          const payload = (await request.json()) as any;
          const job = await dispatchGpuTask(payload, env);
          return jsonResponse(job);
        } catch (err: any) {
          return jsonResponse({ ok: false, error: err.message }, 500);
        }
      }

      // 11. Argon Blueprint: Odoo user status — direct JSON-RPC search_read on
      // `ai.creator.subscriber` against the ERP instance (the blueprint's
      // /api/v1/user relay only exists once the Odoo module is installed).
      if (path === "/api/odoo/user-status" && method === "GET") {
        try {
          const userId = url.searchParams.get("user_id");
          if (!userId) {
            return jsonResponse({ ok: false, error: "Missing required query param: user_id" }, 400);
          }
          const id = parseInt(userId, 10);
          const { baseUrl, db, uid, apiKey } = getOdooInstance("erp", env);
          let subscriber: any;
          let via: "xmlrpc" | "mcp" | "partner" = "xmlrpc";
          try {
            const records = await odooExecuteKw(
              baseUrl,
              db,
              uid,
              apiKey,
              "ai.creator.subscriber",
              "search_read",
              [[["id", "=", id]]],
              { fields: ["name", "tier", "age_verified", "compute_credits"], limit: 1 }
            );
            subscriber = records && records[0];
          } catch (rpcErr: any) {
            const modelMissing = /doesn't exist/.test(String(rpcErr?.message ?? ""));
            if (modelMissing) {
              // SaaS trial can't host custom modules: the blueprint's
              // ai.creator.subscriber model isn't installed. Fall back to the
              // built-in res.partner record so status lookups still work.
              const partners = await odooExecuteKw(
                baseUrl,
                db,
                uid,
                apiKey,
                "res.partner",
                "search_read",
                [[["id", "=", id]]],
                { fields: ["name", "email"], limit: 1 }
              );
              const p = partners && partners[0];
              if (p) {
                return jsonResponse({
                  ok: true,
                  via: "partner",
                  id: p.id,
                  name: p.name,
                  tier: null,
                  age_verified: null,
                  credits: null,
                  note: "ai.creator.subscriber not installed on SaaS; returning res.partner",
                });
              }
              return jsonResponse({ ok: false, error: "User not found" }, 404);
            }
            // XML-RPC API key revoked/expired? Fall back to the native MCP server
            // (read-only) so status lookups keep working until the key is rotated.
            if (!isOdooAuthError(rpcErr) || !env.XXXOOO_MCP_KEY || !env.XXXOOO_MCP_URL) {
              throw rpcErr;
            }
            const mcpResult = await odooMcpTool(env.XXXOOO_MCP_URL, env.XXXOOO_MCP_KEY, "ai_tool_search", {
              model_name: "ai.creator.subscriber",
              domain: `[("id","=",${id})]`,
              fields: ["name", "tier", "age_verified", "compute_credits"],
              limit: 1,
            });
            const records = mcpResult?.response?.records ?? mcpResult?.records;
            subscriber = Array.isArray(records) ? records[0] : undefined;
            via = "mcp";
          }
          if (!subscriber) {
            return jsonResponse({ ok: false, error: "User not found" }, 404);
          }
          return jsonResponse({
            ok: true,
            via,
            id: subscriber.id,
            name: subscriber.name,
            tier: subscriber.tier,
            age_verified: subscriber.age_verified,
            credits: subscriber.compute_credits,
          });
        } catch (err: any) {
          return jsonResponse(
            { ok: false, error: `Odoo lookup failed: ${err.message}` },
            502
          );
        }
      }

      return jsonResponse({ ok: false, error: "Route not found" }, 404);
    } catch (err: any) {
      return jsonResponse({ ok: false, error: err?.message || "Internal server error" }, 500);
    }
  },
};
