/**
 * Media Locker + fan access bridge (Odoo).
 *
 * Answers three product questions in one module:
 *  1. Any file a creator uploads (video, image, audio) is registered with the
 *     AssetID Protocol registry BEFORE it lands in the locker — the registry
 *     holds creator, license, ownership chain and the public verify page;
 *     the file is just the carrier.
 *  2. Creator content lives on the xoxo Odoo instance (ir.attachment media
 *     locker + slide.channel eLearning "course"), mirrored to R2.
 *  3. A fan who paid gets: a subscriber partner on the ERP instance, membership
 *     in the creator's dedicated Discuss channel, and enrollment in the
 *     creator's course on the locker instance. (The payment webhook calls
 *     this after Stripe/Authorize.net confirm; crypto lane can call it
 *     directly once a tx hash is seen.)
 */

import { odooExecuteKw, getOdooInstance, OdooEnv } from "./odoo";
import { assetIdBase } from "./assetid";

export interface LockerEnv extends OdooEnv {
  MEDIA_LOCKER?: R2Bucket;
  ASSETID_PROTOCOL_URL?: string;
}

interface AssetIdEnv {
  ASSETID_PROTOCOL_URL?: string;
}

/** Register an arbitrary file with the AssetID Protocol registry.
 *  Returns the registry asset id + public verify URL. */
export async function registerWithAssetId(
  env: AssetIdEnv,
  fileBytes: Uint8Array,
  fileName: string,
  meta: { title: string; creator: string; email: string; licenseCode?: string; mimeType?: string }
): Promise<{ assetId: string; verificationUrl: string; raw: any }> {
  const fd = new FormData();
  fd.set("file", new Blob([fileBytes as any], { type: meta.mimeType || "application/octet-stream" }), fileName);
  fd.set("title", meta.title);
  fd.set("creator", meta.creator);
  fd.set("email", meta.email);
  fd.set("licenseCode", meta.licenseCode || "COMMERCIAL"); // ARR | CC-BY-4.0 | COMMERCIAL
  const res = await fetch(`${assetIdBase(env)}/api/assets`, {
    method: "POST",
    body: fd,
    signal: AbortSignal.timeout(60_000),
  });
  const json: any = await res.json().catch(() => ({}));
  if (res.status === 409 && json?.assetId) {
    // Already registered (sha256 dedupe) — reuse the existing passport.
    return {
      assetId: json.assetId,
      verificationUrl: `${assetIdBase(env)}/verify/${json.assetId}`,
      raw: { ...json, alreadyRegistered: true },
    };
  }
  if (!res.ok) throw new Error(`AssetID registry rejected registration: ${json?.error || res.status}`);
  const assetId: string = json.assetId || json.asset_id || "";
  const verificationUrl: string =
    json.verificationUrl || json.verification_url || `${assetIdBase(env)}/verify/${assetId}`;
  return { assetId, verificationUrl, raw: json };
}

/** POST /api/assetid/register — multipart upload endpoint for ANY creator file
 *  (video included). Fields: file, title?, creator?, email?, licenseCode?.
 *  The full rundown: sha256 → AssetID registry → public verify page. */
export async function assetIdRegisterEndpoint(request: Request, env: LockerEnv) {
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw Object.assign(new Error("Multipart field 'file' is required"), { status: 400 });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const title = String(form.get("title") || file.name);
  const creator = String(form.get("creator") || "OIMO Creator");
  const email = String(form.get("email") || "unknown@oimo.local");
  const licenseCode = String(form.get("licenseCode") || "COMMERCIAL");

  const sha = await crypto.subtle.digest("SHA-256", bytes as any);
  const sha256 = Array.from(new Uint8Array(sha), (b) => b.toString(16).padStart(2, "0")).join("");
  const reg = await registerWithAssetId(env, bytes, file.name || "upload.bin", {
    title, creator, email, licenseCode, mimeType: file.type || undefined,
  });

  // Mirror the protected original into R2 for pipeline/forensics use.
  let r2Key: string | null = null;
  if (env.MEDIA_LOCKER) {
    r2Key = `uploads/${encodeURIComponent(email)}/${Date.now()}-${file.name || "upload.bin"}`;
    await env.MEDIA_LOCKER.put(r2Key, bytes, {
      httpMetadata: { contentType: file.type || "application/octet-stream" },
    });
  }

  return {
    ok: true,
    assetId: reg.assetId,
    verificationUrl: reg.verificationUrl,
    sha256,
    fileName: file.name,
    bytes: bytes.length,
    title, creator, email, licenseCode,
    r2Key,
  };
}

/** POST /api/locker/sync-media-and-course — creator upload + course sync on xoxo.
 *  Every uploaded file is AssetID-registered first (no unprotected uploads). */
export async function syncMediaAndCourse(body: any, env: LockerEnv) {
  const {
    identityName,
    fileName,
    fileBase64,
    googleDriveCourseTitle,
    googleDriveUrl,
  } = body || {};
  if (!identityName) throw Object.assign(new Error("identityName is required"), { status: 400 });
  const { baseUrl, db, uid, apiKey } = getOdooInstance("locker", env);
  const output: Record<string, unknown> = {};

  // A. Upload to the xoxo media locker (ir.attachment) + R2 mirror — with
  //    mandatory AssetID registration BEFORE the Odoo create.
  if (fileBase64 && fileName) {
    const cleanBase64 = String(fileBase64).replace(/^data:[^;]+;base64,/, "");
    const binary = Uint8Array.from(atob(cleanBase64), (c) => c.charCodeAt(0));
    const sha = await crypto.subtle.digest("SHA-256", binary as any);
    const sha256 = Array.from(new Uint8Array(sha), (b) => b.toString(16).padStart(2, "0")).join("");

    const reg = await registerWithAssetId(env, binary, fileName, {
      title: `${identityName} — ${fileName}`,
      creator: identityName,
      email: `${identityName.toLowerCase().replace(/\s+/g, ".")}@oimo.local`,
      licenseCode: "COMMERCIAL",
      mimeType: mimeFromName(fileName),
    });
    output.assetId = reg.assetId;
    output.verificationUrl = reg.verificationUrl;
    output.sha256 = sha256;

    const attachmentId = await odooExecuteKw(baseUrl, db, uid, apiKey, "ir.attachment", "create", [
      {
        name: `${identityName}_${fileName}`,
        datas: cleanBase64,
        public: false,
        description: `OIMO Media Locker Upload for ${identityName}\nAssetID: ${reg.assetId}\nVerify: ${reg.verificationUrl}\nSHA256: ${sha256}`,
      },
    ]);
    output.xoxoAttachmentId = attachmentId;
    if (env.MEDIA_LOCKER) {
      const r2Key = `locker/${identityName.toLowerCase().replace(/\s+/g, "-")}/${Date.now()}-${fileName}`;
      await env.MEDIA_LOCKER.put(r2Key, binary);
      output.r2Key = r2Key;
    }
  }

  // B. Course (slide.channel) + video slide linking a Google Drive URL.
  if (googleDriveCourseTitle && googleDriveUrl) {
    const channelId = await odooExecuteKw(baseUrl, db, uid, apiKey, "slide.channel", "create", [
      {
        name: `${identityName} — ${googleDriveCourseTitle}`,
        channel_type: "training",
        enroll: "invite",
        description: `Exclusive Avatar Course for ${identityName}`,
      },
    ]);
    const slideId = await odooExecuteKw(baseUrl, db, uid, apiKey, "slide.slide", "create", [
      {
        name: googleDriveCourseTitle,
        channel_id: channelId,
        slide_category: "video",
        url: googleDriveUrl,
        is_published: true,
      },
    ]);
    output.courseChannelId = channelId;
    output.courseSlideId = slideId;
    output.googleDriveUrl = googleDriveUrl;
  }

  return { ok: true, identityName, xoxoSync: output };
}

/** Find-or-create a res.partner by email on the given instance. */
const EXT_MIME: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", pdf: "application/pdf",
};
function mimeFromName(name: string): string | undefined {
  const ext = String(name).split(".").pop()?.toLowerCase();
  return ext ? EXT_MIME[ext] : undefined;
}

async function findOrCreatePartner(
  inst: { baseUrl: string; db: string; uid: number; apiKey: string },
  name: string,
  email: string,
  comment: string
): Promise<number> {
  const found = await odooExecuteKw(inst.baseUrl, inst.db, inst.uid, inst.apiKey, "res.partner", "search", [
    [["email", "=", email]],
  ]);
  if (Array.isArray(found) && found.length) return found[0];
  return odooExecuteKw(inst.baseUrl, inst.db, inst.uid, inst.apiKey, "res.partner", "create", [
    { name, email, is_company: false, comment },
  ]);
}

/** POST /api/odoo/grant-fan-access — the paywall's Odoo side.
 *  Called by the payment webhook after a confirmed fan payment. Grants:
 *   ERP: subscriber partner + membership in the creator's vip- Discuss channel
 *   Locker: partner + enrollment in the creator's eLearning course
 *  body: { creatorName, courseTitle?, fanName, fanEmail } */
export async function grantFanAccess(body: any, env: LockerEnv) {
  const creatorName = String(body?.creatorName || "").trim();
  const fanName = String(body?.fanName || body?.fanEmail || "Fan").trim();
  const fanEmail = String(body?.fanEmail || "").trim().toLowerCase();
  if (!creatorName) throw Object.assign(new Error("creatorName is required"), { status: 400 });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(fanEmail)) throw Object.assign(new Error("valid fanEmail is required"), { status: 400 });

  const erp = getOdooInstance("erp", env);
  const locker = getOdooInstance("locker", env);
  const out: Record<string, unknown> = { creatorName, fanEmail };

  // ERP: subscriber partner
  const fanPartnerId = await findOrCreatePartner(erp, fanName, fanEmail, "OIMO Role: subscriber");
  out.fanPartnerId = fanPartnerId;

  // ERP: membership in the creator's dedicated Discuss channel (created by
  // /api/odoo/onboard-identity as vip-<slug>). Members via channel_member_ids.
  const slug = creatorName.toLowerCase().replace(/[^a-z0-9]/g, "-");
  const channels = await odooExecuteKw(erp.baseUrl, erp.db, erp.uid, erp.apiKey, "discuss.channel", "search", [
    [["name", "=", `vip-${slug}`]],
  ]);
  if (Array.isArray(channels) && channels.length) {
    const already = await odooExecuteKw(erp.baseUrl, erp.db, erp.uid, erp.apiKey, "discuss.channel.member", "search", [
      [["channel_id", "=", channels[0]], ["partner_id", "=", fanPartnerId]],
    ]);
    if (Array.isArray(already) && already.length) {
      out.discussChannelId = channels[0];
      out.discussMemberReused = true;
    } else {
      await odooExecuteKw(erp.baseUrl, erp.db, erp.uid, erp.apiKey, "discuss.channel", "write", [
        channels[0],
        { channel_member_ids: [[0, 0, { partner_id: fanPartnerId }]] },
      ]);
      out.discussChannelId = channels[0];
    }
  } else {
    out.discussChannelId = null; // creator not onboarded yet — run /api/odoo/onboard-identity first
  }

  // Locker: partner + enrollment into the creator's course (slide.channel).
  const lockerPartnerId = await findOrCreatePartner(locker, fanName, fanEmail, "OIMO Role: subscriber (locker)");
  out.lockerPartnerId = lockerPartnerId;

  let courseChannelId: number | null = null;
  if (body?.courseTitle) {
    const courseName = `${creatorName} — ${body.courseTitle}`;
    const courses = await odooExecuteKw(locker.baseUrl, locker.db, locker.uid, locker.apiKey, "slide.channel", "search", [
      [["name", "=", courseName]],
    ]);
    if (Array.isArray(courses) && courses.length) courseChannelId = courses[0];
  }
  if (!courseChannelId) {
    const any = await odooExecuteKw(locker.baseUrl, locker.db, locker.uid, locker.apiKey, "slide.channel", "search", [
      [["name", "ilike", creatorName]],
    ], { limit: 1 });
    if (Array.isArray(any) && any.length) courseChannelId = any[0];
  }
  if (courseChannelId) {
    const existing = await odooExecuteKw(locker.baseUrl, locker.db, locker.uid, locker.apiKey, "slide.channel.partner", "search", [
      [["channel_id", "=", courseChannelId], ["partner_id", "=", lockerPartnerId]],
    ]);
    if (Array.isArray(existing) && existing.length) {
      out.courseChannelId = courseChannelId;
      out.enrollmentId = existing[0];
      out.enrollmentReused = true;
    } else {
      const enrollId = await odooExecuteKw(locker.baseUrl, locker.db, locker.uid, locker.apiKey, "slide.channel.partner", "create", [
        { channel_id: courseChannelId, partner_id: lockerPartnerId },
      ]);
      out.courseChannelId = courseChannelId;
      out.enrollmentId = enrollId;
    }
  }

  out.note = "Odoo access granted. Payment-side wiring (Stripe test / Authorize.net sandbox / crypto tx) calls this endpoint after confirmation — keys still pending from owner.";
  return { ok: true, grant: out };
}
