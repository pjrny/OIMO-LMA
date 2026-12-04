/**
 * MAS V6 — poster studio workflow ("One Identity, Many Outputs" MVP slice).
 *
 * Ports the reference MAS app content and workflow (pjrny/mas-lma-oimo-ok,
 * src/lib/constants.ts + mas-studio.tsx) into the OIMO worker:
 *
 *   Scene library (5) + Pose library (25)  -> prompt builder -> xAI Imagine
 *   -> "Connect With Me" poster frame (SVG composite: title lines, subtitle,
 *   serial, unique QR seal) -> R2 draft -> approval workflow -> release
 *   approval -> AssetID registration + Media Locker archival.
 *
 * State machine (D1 table mas_posters):
 *   pending_approval -> approved -> released
 *                  \-> rejected
 * A 60s per-identity cooldown throttles generation (mirrors COOLDOWN_MS).
 *
 * The poster frame is delivered as a self-contained SVG (raw JPEG embedded as
 * a data URL + vector text + QR paths) because Workers have no raster canvas;
 * the raw JPEG is stored alongside for pipeline/C2PA steps.
 */

import QRCode from "qrcode";
import { editWithRefs } from "./mas";
import { assetIdBase } from "./assetid";

export interface MasV6Env {
  MEDIA_LOCKER: R2Bucket;
  IDENTITY_DB: D1Database;
  PASSCODE?: string;
  ASSETID_PROTOCOL_URL?: string;
  XAI_IMAGINE_MODEL?: string;
  XAI_API_KEY?: string;
  XAI_LMA_API_KEY?: string;
}

export const MAS_V6_COOLDOWN_MS = 60_000;
export const POSTER_W = 1080;
export const POSTER_H = 1440;
const WORKER_BASE = "https://ok-mas-lma-oimo-x.oscar-6c5.workers.dev";

// ---------------------------------------------------------------------------
// Library content (ported verbatim from pjrny/mas-lma-oimo-ok src/lib/constants.ts)
// ---------------------------------------------------------------------------

export interface Scene {
  id: string;
  titleLine1: string;
  titleLine2: string;
  subtitle: string;
  mood: string;
  prompt: string;
}

export const SCENES: Scene[] = [
  {
    id: "connect",
    titleLine1: "CONNECT",
    titleLine2: "WITH ME",
    subtitle: "Verified likeness. Direct line.",
    mood: "Contemporary studio portrait",
    prompt:
      "Place this exact person in a contemporary portrait studio at dusk. Tall window with cool daylight, wooden stool, burgundy velvet curtain. Preserve their face, eyes, bone structure, skin tone, hair, and identity with photographic accuracy. Fully clothed, elegant, SFW. Photoreal 35mm film, no text, no logos, no watermarks.",
  },
  {
    id: "entrance",
    titleLine1: "MAKE AN",
    titleLine2: "ENTRANCE",
    subtitle: "Or come watch unforgettable ones.",
    mood: "1950s carnival",
    prompt:
      "Transform this person while preserving identity perfectly. 1950s carnival at golden hour, pretzels sign, striped tents, string lights. Period wardrobe: leather jacket or sun dress over clothes, fully covered, SFW. Subject in the foreground, 35mm film. Do not change the face. No text, no logos.",
  },
  {
    id: "exit",
    titleLine1: "MAKE",
    titleLine2: "AN EXIT",
    subtitle: "A farewell worth the fog.",
    mood: "1940s film noir",
    prompt:
      "Transform this person while preserving identity perfectly. Foggy 1940s airport tarmac, vintage propeller plane, high-contrast black and white film noir. Wardrobe: trench coat and hat, fully clothed, SFW. Emotional, still. Do not change the face. No text, no logos.",
  },
  {
    id: "loud",
    titleLine1: "MAKE",
    titleLine2: "IT LOUD",
    subtitle: "Warm light. Bigger laugh.",
    mood: "1980s New York deli",
    prompt:
      "Transform this person while preserving identity perfectly. Classic 1980s New York delicatessen, wooden booth, sandwich, warm tungsten. Wardrobe: thick cable-knit sweater, fully clothed, SFW. Head slightly back, mid-laugh. Do not change the face. No text, no logos.",
  },
  {
    id: "personal",
    titleLine1: "MAKE IT",
    titleLine2: "PERSONAL",
    subtitle: "Look straight down the lens.",
    mood: "1970s newsroom",
    prompt:
      "Transform this person while preserving identity perfectly. 1976 television newsroom, wood panel, world clocks, broadcast phones. Rumpled trench or blazer, fully clothed, SFW. Leaning forward, intense, pointing at camera. Do not change the face. No text, no logos.",
  },
];

export interface Pose {
  id: string;
  label: string;
  prompt: string;
}

export const POSES: Pose[] = [
  { id: "close", label: "Close portrait", prompt: "Tight close-up portrait, eyes sharp, shoulders in frame." },
  { id: "three-q", label: "Three-quarter", prompt: "Three-quarter view, body angled, face toward camera." },
  { id: "full", label: "Full standing", prompt: "Full-body standing pose, feet planted, confident." },
  { id: "profile-l", label: "Profile left", prompt: "True left profile, face in sharp silhouette light." },
  { id: "profile-r", label: "Profile right", prompt: "True right profile, face in sharp silhouette light." },
  { id: "shoulder", label: "Over shoulder", prompt: "Looking back over the shoulder toward camera." },
  { id: "pockets", label: "Hands in pockets", prompt: "Standing, both hands in pockets, relaxed shoulders." },
  { id: "crossed", label: "Arms crossed", prompt: "Arms crossed over chest, grounded stance." },
  { id: "hip", label: "Hand on hip", prompt: "One hand on hip, weight on one leg." },
  { id: "walk", label: "Walking in", prompt: "Walking toward camera, mid-stride, cinematic." },
  { id: "seated", label: "Seated", prompt: "Seated, spine long, hands resting, composed." },
  { id: "lean", label: "Leaning", prompt: "Leaning against a surface, casual, one ankle crossed." },
  { id: "point", label: "Pointing", prompt: "Pointing directly at the camera, intense but not aggressive." },
  { id: "wave", label: "Wave", prompt: "A small, confident wave, mid-motion." },
  { id: "chin", label: "Chin rest", prompt: "Hand lightly at the chin, thoughtful." },
  { id: "laugh", label: "Laugh", prompt: "Genuine laugh, head slightly back, eyes alive." },
  { id: "stare", label: "Direct stare", prompt: "Dead-on stare into the lens, still, powerful." },
  { id: "stride", label: "Mid-stride", prompt: "Candid mid-stride, coat moving, documentary feel." },
  { id: "power", label: "Power stance", prompt: "Wide stance, hands at sides, heroic framing." },
  { id: "down", label: "Looking down", prompt: "Gaze dropped, lashes visible, quiet moment." },
  { id: "up", label: "Looking up", prompt: "Chin lifted, looking up into a practical light." },
  { id: "side", label: "Side lean", prompt: "Body in profile, face turned three-quarters to camera." },
  { id: "back", label: "Back glance", prompt: "Mostly back to camera, face glancing to the side." },
  { id: "interview", label: "Interview sit", prompt: "Seated interview posture, leaning in, engaged." },
  { id: "clasped", label: "Hands clasped", prompt: "Hands clasped in front, formal, still." },
];

export interface Platform {
  id: string;
  name: string;
  kind: string;
  note: string;
}

export const PLATFORMS: Platform[] = [
  { id: "locker", name: "Media Locker", kind: "Vault", note: "Private archive in the OIMO R2 locker." },
  { id: "unsplash", name: "Unsplash / stock", kind: "Stock", note: "Editorial stills, SFW license." },
  { id: "youtube", name: "YouTube", kind: "Video", note: "Channel art and community stills." },
  { id: "unity", name: "Unity Asset Store", kind: "Games", note: "Character concept, not a packaged asset." },
  { id: "music", name: "YouTube Music", kind: "Audio", note: "Cover stills for a linked music channel." },
  { id: "shopify", name: "Shopify", kind: "Merch", note: "Print-on-demand mock fulfillment." },
];

const PLATFORM_IDS = new Set(PLATFORMS.map((p) => p.id));

export function sceneById(id: string): Scene | undefined {
  return SCENES.find((s) => s.id === id);
}

export function poseById(id: string): Pose | undefined {
  return POSES.find((p) => p.id === id);
}

// ---------------------------------------------------------------------------
// Additional OIMO output catalogs (Priority #8): product mockups + yoga/how-to.
// Same compose → approve → release pipeline, different prompt + frame style.
// ---------------------------------------------------------------------------

export type OutputKind = "poster" | "mockup" | "howto";

export interface CatalogOutput {
  id: string;
  kind: Exclude<OutputKind, "poster">;
  title: string;
  subtitle: string;
  prompt: string;
  frame: "poster" | "caption";
  defaultPlatforms: string[];
}

const IDENTITY_CORE =
  "Preserve their face, eyes, bone structure, skin tone, hair, and identity with photographic accuracy. Fully clothed, SFW. Photoreal, no text, no logos, no watermarks.";

export const OUTPUTS: CatalogOutput[] = [
  // ---- Product mockups: SFW product-adjacent stills for merch / print-on-demand ----
  {
    id: "mockup-tee", kind: "mockup", title: "Classic Tee", subtitle: "Heavyweight tee, studio catalog light.",
    frame: "caption", defaultPlatforms: ["locker", "shopify"],
    prompt: `Place this exact person wearing a plain heavyweight cotton crew-neck t-shirt, garment crisp and front-facing. Clean studio, soft key light, e-commerce catalog photography. ${IDENTITY_CORE}`,
  },
  {
    id: "mockup-hoodie", kind: "mockup", title: "Premium Hoodie", subtitle: "Lifestyle pullover shot.",
    frame: "caption", defaultPlatforms: ["locker", "shopify"],
    prompt: `Place this exact person wearing a plain premium pullover hoodie, relaxed lifestyle street setting, shallow depth of field, golden hour. ${IDENTITY_CORE}`,
  },
  {
    id: "mockup-mug", kind: "mockup", title: "Coffee Mug", subtitle: "Kitchen-table morning scene.",
    frame: "caption", defaultPlatforms: ["locker", "shopify"],
    prompt: `Place this exact person at a bright kitchen table holding a plain white ceramic mug toward camera, steam rising, cozy morning light, shelf bokeh behind. ${IDENTITY_CORE}`,
  },
  {
    id: "mockup-tote", kind: "mockup", title: "Canvas Tote", subtitle: "Natural canvas, street style.",
    frame: "caption", defaultPlatforms: ["locker", "shopify"],
    prompt: `Place this exact person carrying a natural canvas tote bag on one shoulder, walking a quiet city street, editorial street-style photography. ${IDENTITY_CORE}`,
  },
  {
    id: "mockup-cap", kind: "mockup", title: "Dad Cap", subtitle: "Outdoor casual headwear shot.",
    frame: "caption", defaultPlatforms: ["locker", "shopify"],
    prompt: `Place this exact person wearing a plain unstructured six-panel cap, casual outdoor park setting, natural daylight, front three-quarter view. ${IDENTITY_CORE}`,
  },
  {
    id: "mockup-print", kind: "mockup", title: "Framed Print", subtitle: "Gallery wall beside the creator.",
    frame: "caption", defaultPlatforms: ["locker", "shopify"],
    prompt: `Place this exact person standing beside a large framed art print on a gallery wall, minimal white cube room, even lighting, art-market lifestyle shot. ${IDENTITY_CORE}`,
  },
  // ---- Yoga / how-to: instructional stills from the verified identity ----
  {
    id: "howto-mountain", kind: "howto", title: "Mountain Pose", subtitle: "Tadasana alignment baseline.",
    frame: "caption", defaultPlatforms: ["locker", "youtube"],
    prompt: `Place this exact person demonstrating mountain pose (tadasana) in a bright yoga studio, full body in frame, side-on camera for alignment clarity, athletic wear, barefoot, mat on wood floor, calm instructional mood. ${IDENTITY_CORE}`,
  },
  {
    id: "howto-downdog", kind: "howto", title: "Downward Dog", subtitle: "Adho mukha svanasana frame.",
    frame: "caption", defaultPlatforms: ["locker", "youtube"],
    prompt: `Place this exact person demonstrating downward-facing dog in a bright yoga studio, full body in frame, side camera, athletic wear, mat on wood floor, instructional clarity. ${IDENTITY_CORE}`,
  },
  {
    id: "howto-warrior2", kind: "howto", title: "Warrior II", subtitle: "Virabhadrasana II still.",
    frame: "caption", defaultPlatforms: ["locker", "youtube"],
    prompt: `Place this exact person demonstrating warrior II pose in a bright yoga studio, full body in frame, front camera, arms extended, athletic wear, mat on wood floor. ${IDENTITY_CORE}`,
  },
  {
    id: "howto-tree", kind: "howto", title: "Tree Pose", subtitle: "Vrksasana balance study.",
    frame: "caption", defaultPlatforms: ["locker", "youtube"],
    prompt: `Place this exact person demonstrating tree pose in a bright yoga studio, full body in frame, front camera, one foot on standing-leg inner thigh, athletic wear, mat on wood floor. ${IDENTITY_CORE}`,
  },
  {
    id: "howto-seated-fold", kind: "howto", title: "Seated Fold", subtitle: "Paschimottanasana frame.",
    frame: "caption", defaultPlatforms: ["locker", "youtube"],
    prompt: `Place this exact person demonstrating a seated forward fold in a bright yoga studio, full body in frame, side camera, athletic wear, mat on wood floor, calm instructional mood. ${IDENTITY_CORE}`,
  },
  {
    id: "howto-breathwork", kind: "howto", title: "Breathwork", subtitle: "Seated pranayama close-up.",
    frame: "caption", defaultPlatforms: ["locker", "youtube"],
    prompt: `Place this exact person seated cross-legged in a bright studio, hands resting on knees, eyes softly closed, breathwork tutorial close-up, serene instructional mood. ${IDENTITY_CORE}`,
  },
];

export function outputById(id: string): CatalogOutput | undefined {
  return OUTPUTS.find((o) => o.id === id);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function uid(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function serialFor(prefix: string): string {
  const rand = uid().slice(0, 6).toUpperCase();
  return `OIMO-${prefix.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6)}-${rand}`;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Cheap C2PA sniff: the JUMBF manifest box type "c2pa" appears in files that
 *  carry Content Credentials. Not a full validation — just presence. */
function containsC2pa(bytes: Uint8Array): boolean {
  const needle = [0x63, 0x32, 0x70, 0x61]; // "c2pa"
  outer: for (let i = 0; i + 4 <= Math.min(bytes.length, 4_000_000); i++) {
    for (let j = 0; j < 4; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

function r2Keys(posterUid: string) {
  return {
    raw: `mas/${posterUid}/raw.jpg`,
    poster: `mas/${posterUid}/poster.svg`,
    qr: `mas/${posterUid}/qr.svg`,
    meta: `mas/${posterUid}/meta.json`,
  };
}

/** "Connect With Me" poster frame: 3:4 SVG composite with the raw photo, the
 *  scene title pair, subtitle, serial and a unique QR seal (bottom-right). */
function buildPosterSvg(opts: {
  rawDataUrl: string;
  scene: Scene;
  serial: string;
  qrSvgInner: string;
  qrViewBox: string;
  qrSize: number;
  identityName?: string;
}): string {
  const { rawDataUrl, scene, serial, qrSvgInner, qrViewBox, qrSize, identityName } = opts;
  const qrX = POSTER_W - qrSize - 48;
  const qrY = POSTER_H - qrSize - 48;
  const nameLine = identityName ? ` · ${esc(identityName)}` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${POSTER_W}" height="${POSTER_H}" viewBox="0 0 ${POSTER_W} ${POSTER_H}">
  <defs>
    <clipPath id="photo"><rect x="0" y="0" width="${POSTER_W}" height="${POSTER_H}" rx="0"/></clipPath>
  </defs>
  <image xlink:href="${rawDataUrl}" href="${rawDataUrl}" x="0" y="0" width="${POSTER_W}" height="${POSTER_H}" preserveAspectRatio="xMidYMid slice" clip-path="url(#photo)"/>
  <rect x="0" y="${POSTER_H - 360}" width="${POSTER_W}" height="360" fill="#0b0b0f" opacity="0.82"/>
  <rect x="0" y="${POSTER_H - 360}" width="${POSTER_W}" height="4" fill="#e8c874"/>
  <text x="48" y="${POSTER_H - 232}" font-family="Arial Black, Arial, sans-serif" font-size="76" font-weight="900" fill="#f5f0e6" letter-spacing="2">${esc(scene.titleLine1)}</text>
  <text x="48" y="${POSTER_H - 148}" font-family="Arial Black, Arial, sans-serif" font-size="76" font-weight="900" fill="#e8c874" letter-spacing="2">${esc(scene.titleLine2)}</text>
  <text x="48" y="${POSTER_H - 96}" font-family="Arial, sans-serif" font-size="30" fill="#c9c2b4">${esc(scene.subtitle)}</text>
  <text x="48" y="${POSTER_H - 52}" font-family="Arial, sans-serif" font-size="24" fill="#8f897c">${esc(serial)}${nameLine} · OIMO · One Identity. Many Outputs.</text>
  <g transform="translate(${qrX},${qrY})">
    <rect x="-8" y="-8" width="${qrSize + 16}" height="${qrSize + 16}" rx="10" fill="#f5f0e6"/>
    <svg width="${qrSize}" height="${qrSize}" viewBox="${qrViewBox}" shape-rendering="crispEdges">${qrSvgInner}</svg>
  </g>
</svg>`;
}

/** Slim caption frame for mockup / how-to outputs: a single-line title band
 *  that keeps the subject dominant and the QR seal small. */
function buildCaptionSvg(opts: {
  rawDataUrl: string;
  title: string;
  subtitle: string;
  serial: string;
  qrSvgInner: string;
  qrViewBox: string;
  identityName?: string;
}): string {
  const { rawDataUrl, title, subtitle, serial, qrSvgInner, qrViewBox, identityName } = opts;
  const band = 200;
  const qrSize = 136;
  const qrX = POSTER_W - qrSize - 40;
  const qrY = POSTER_H - qrSize - 32;
  const nameLine = identityName ? ` · ${esc(identityName)}` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${POSTER_W}" height="${POSTER_H}" viewBox="0 0 ${POSTER_W} ${POSTER_H}">
  <image xlink:href="${rawDataUrl}" href="${rawDataUrl}" x="0" y="0" width="${POSTER_W}" height="${POSTER_H}" preserveAspectRatio="xMidYMid slice"/>
  <rect x="0" y="${POSTER_H - band}" width="${POSTER_W}" height="${band}" fill="#0b0b0f" opacity="0.78"/>
  <rect x="0" y="${POSTER_H - band}" width="${POSTER_W}" height="3" fill="#e8c874"/>
  <text x="40" y="${POSTER_H - band + 72}" font-family="Arial Black, Arial, sans-serif" font-size="54" font-weight="900" fill="#f5f0e6" letter-spacing="1">${esc(title)}</text>
  <text x="40" y="${POSTER_H - band + 118}" font-family="Arial, sans-serif" font-size="26" fill="#c9c2b4">${esc(subtitle)}</text>
  <text x="40" y="${POSTER_H - band + 158}" font-family="Arial, sans-serif" font-size="21" fill="#8f897c">${esc(serial)}${nameLine} · OIMO · One Identity. Many Outputs.</text>
  <g transform="translate(${qrX},${qrY})">
    <rect x="-6" y="-6" width="${qrSize + 12}" height="${qrSize + 12}" rx="8" fill="#f5f0e6"/>
    <svg width="${qrSize}" height="${qrSize}" viewBox="${qrViewBox}" shape-rendering="crispEdges">${qrSvgInner}</svg>
  </g>
</svg>`;
}

/** Strip the outer <svg> wrapper from the qrcode renderer output so the paths
 *  can be nested inside our poster SVG group, and capture its viewBox so the
 *  nested <svg> scales the modules back up to qrSize. */
function qrInner(qrSvg: string): { inner: string; viewBox: string } {
  const m = qrSvg.match(/<svg[^>]*?viewBox="([^"]+)"[^>]*>([\s\S]*)<\/svg>/);
  if (!m) return { inner: qrSvg, viewBox: "0 0 37 37" };
  return { inner: m[2].trim(), viewBox: m[1] };
}

function requirePasscode(env: MasV6Env, provided: unknown) {
  if (!env.PASSCODE || provided !== env.PASSCODE) {
    throw new Error("Unauthorized: valid X-App-Password (PASSCODE) required");
  }
}

interface PosterRow {
  id: number;
  poster_uid: string;
  identity_ref: string;
  identity_name: string;
  kind: string;
  output_id: string | null;
  scene_id: string;
  pose_id: string;
  platforms: string;
  prompt: string;
  model: string;
  degraded: string | null;
  status: string;
  serial: string;
  asset_id: string | null;
  verification_url: string | null;
  sha256: string | null;
  c2pa_present: number;
  r2_raw_key: string;
  r2_poster_key: string;
  r2_qr_key: string;
  locker_key: string | null;
  cooldown_until: string | null;
  approval_note: string | null;
  approved_at: string | null;
  released_at: string | null;
  created_at: string;
  updated_at: string;
}

async function getPosterRow(env: MasV6Env, posterUid: string): Promise<PosterRow | null> {
  const row = await env.IDENTITY_DB.prepare("SELECT * FROM mas_posters WHERE poster_uid = ?")
    .bind(posterUid)
    .first<PosterRow>();
  return row || null;
}

function publicPoster(row: PosterRow) {
  return {
    posterUid: row.poster_uid,
    identity: { ref: row.identity_ref, name: row.identity_name },
    kind: row.kind,
    outputId: row.output_id,
    sceneId: row.scene_id,
    poseId: row.pose_id,
    platforms: JSON.parse(row.platforms || "[]"),
    status: row.status,
    serial: row.serial,
    assetId: row.asset_id,
    verificationUrl: row.verification_url,
    sha256: row.sha256,
    c2pa: Boolean(row.c2pa_present),
    lockerKey: row.locker_key,
    approvalNote: row.approval_note,
    model: row.model,
    degraded: row.degraded,
    cooldownMs: MAS_V6_COOLDOWN_MS,
    urls: {
      raw: `${WORKER_BASE}/api/mas/v6/poster/${row.poster_uid}/raw`,
      poster: `${WORKER_BASE}/api/mas/v6/poster/${row.poster_uid}/poster.svg`,
      qr: `${WORKER_BASE}/api/mas/v6/poster/${row.poster_uid}/qr.svg`,
    },
    approvedAt: row.approved_at,
    releasedAt: row.released_at,
    createdAt: row.created_at,
  };
}

// ---------------------------------------------------------------------------
// Workflow steps
// ---------------------------------------------------------------------------

export async function masV6Library(env: MasV6Env) {
  return {
    ok: true,
    app: { name: "OIMO", tagline: "One Identity. Many Outputs." },
    poster: { w: POSTER_W, h: POSTER_H, aspect: "3:4" },
    cooldownMs: MAS_V6_COOLDOWN_MS,
    scenes: SCENES.map(({ id, titleLine1, titleLine2, subtitle, mood }) => ({
      id, titleLine1, titleLine2, subtitle, mood,
    })),
    poses: POSES,
    platforms: PLATFORMS,
    kinds: ["poster", "mockup", "howto"],
    outputs: OUTPUTS.map(({ id, kind, title, subtitle, frame, defaultPlatforms }) => ({
      id, kind, title, subtitle, frame, defaultPlatforms,
    })),
    pipeline: ["generate", "c2pa-embed", "frame+qr", "approval", "release-approval", "assetid+watermark", "locker", "verify"],
  };
}

function badRequest(msg: string): Error {
  const err: any = new Error(msg);
  err.status = 400;
  return err;
}

export async function masV6Compose(body: any, env: MasV6Env) {
  const identityRef = String(body?.identity || "demo@oimo.local").slice(0, 200);
  const identityName = String(body?.name || identityRef.split("@")[0]).slice(0, 120);

  // Resolve the requested output: poster (scene+pose) or catalog output
  // (mockup / howto). Everything downstream is kind-agnostic.
  const kind: OutputKind =
    body?.kind === "mockup" || body?.kind === "howto" ? body.kind : "poster";
  let sceneId = "";
  let poseId = "";
  let outputId: string | null = null;
  let basePrompt: string;
  let frameTitle1: string;
  let frameTitle2 = "";
  let frameSubtitle: string;
  let frameStyle: "poster" | "caption" = "poster";
  let defaultPlatforms: string[] = ["locker"];
  let serialPrefix: string;

  if (kind === "poster") {
    const scene = sceneById(String(body?.sceneId || ""));
    if (!scene) throw badRequest(`Unknown sceneId (one of: ${SCENES.map((s) => s.id).join(", ")})`);
    const pose = poseById(String(body?.poseId || ""));
    if (!pose) throw badRequest(`Unknown poseId (one of: ${POSES.map((p) => p.id).join(", ")})`);
    sceneId = scene.id;
    poseId = pose.id;
    basePrompt = `${scene.prompt}\nPose: ${pose.prompt}.`;
    frameTitle1 = scene.titleLine1;
    frameTitle2 = scene.titleLine2;
    frameSubtitle = scene.subtitle;
    frameStyle = "poster";
    serialPrefix = scene.id;
  } else {
    const out = outputById(String(body?.outputId || ""));
    if (!out || out.kind !== kind) {
      throw badRequest(`Unknown outputId for kind '${kind}' (one of: ${OUTPUTS.filter((o) => o.kind === kind).map((o) => o.id).join(", ")})`);
    }
    outputId = out.id;
    const pose = body?.poseId ? poseById(String(body.poseId)) : undefined;
    if (body?.poseId && !pose) throw badRequest(`Unknown poseId (one of: ${POSES.map((p) => p.id).join(", ")})`);
    basePrompt = pose ? `${out.prompt}\nPose: ${pose.prompt}.` : out.prompt;
    poseId = pose?.id || "";
    frameTitle1 = out.title;
    frameSubtitle = out.subtitle;
    frameStyle = out.frame;
    defaultPlatforms = out.defaultPlatforms;
    serialPrefix = out.id.replace(/^(mockup|howto)-/, "");
  }

  const platformIds: string[] = Array.isArray(body?.platforms) ? body.platforms.map(String) : defaultPlatforms;
  const platforms = platformIds.filter((p) => PLATFORM_IDS.has(p));
  if (platforms.length === 0) platforms.push("locker");

  // Cooldown: per-identity throttle on generation.
  const last = await env.IDENTITY_DB.prepare(
    "SELECT cooldown_until FROM mas_posters WHERE identity_ref = ? ORDER BY id DESC LIMIT 1"
  )
    .bind(identityRef)
    .first<{ cooldown_until: string | null }>();
  if (last?.cooldown_until) {
    const remaining = new Date(last.cooldown_until).getTime() - Date.now();
    if (remaining > 0) {
      const err: any = new Error(`Cooldown active: try again in ${Math.ceil(remaining / 1000)}s`);
      err.status = 429;
      err.retryAfterMs = remaining;
      throw err;
    }
  }

  const images: string[] = Array.isArray(body?.images) ? body.images : [];
  if (images.length === 0) throw badRequest("A source photo is required (images: [dataURL,...], max 4)");
  if (images.length > 4) throw badRequest("Use at most 4 photos");
  for (const img of images) {
    if (typeof img !== "string" || !img.startsWith("data:image/")) throw badRequest("Photos must be image data URLs");
    if (img.length > 1_800_000) throw badRequest("A photo is too large");
  }

  const extra = typeof body?.promptExtra === "string" ? ` ${body.promptExtra.slice(0, 500)}` : "";
  const prompt = `${basePrompt}${extra}`;

  const { imageDataUrl, model, degraded } = await editWithRefs(prompt, images, env);

  // Decode the data URL back to bytes for R2 + hashing.
  const m = imageDataUrl.match(/^data:(image\/[a-z]+);base64,(.+)$/);
  if (!m) throw new Error("Generator returned an unexpected image payload");
  const mime = m[1];
  const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
  const sha256 = await sha256Hex(bytes.buffer as ArrayBuffer);
  // C2PA Content Credentials check: grok-imagine embeds a c2pa JUMBF manifest
  // in the JPEG. This is the pipeline's C2PA gate — release refuses files
  // without it unless the admin explicitly overrides.
  const c2paPresent = containsC2pa(bytes) ? 1 : 0;

  const posterUid = uid();
  const serial = serialFor(serialPrefix);
  const keys = r2Keys(posterUid);

  // QR seal points at this poster's public verify/package URL.
  const verifyUrl = `${WORKER_BASE}/api/mas/v6/poster/${posterUid}`;
  const qrSvg = await QRCode.toString(verifyUrl, {
    type: "svg",
    margin: 0,
    errorCorrectionLevel: "M",
    width: 240,
  });
  const qr = qrInner(qrSvg);
  const posterSvg =
    frameStyle === "caption"
      ? buildCaptionSvg({
          rawDataUrl: imageDataUrl,
          title: frameTitle1,
          subtitle: frameSubtitle,
          serial,
          qrSvgInner: qr.inner,
          qrViewBox: qr.viewBox,
          identityName,
        })
      : buildPosterSvg({
          rawDataUrl: imageDataUrl,
          scene: { titleLine1: frameTitle1, titleLine2: frameTitle2, subtitle: frameSubtitle } as Scene,
          serial,
          qrSvgInner: qr.inner,
          qrViewBox: qr.viewBox,
          qrSize: 240,
          identityName,
        });

  await env.MEDIA_LOCKER.put(keys.raw, bytes, { httpMetadata: { contentType: mime } });
  await env.MEDIA_LOCKER.put(keys.poster, posterSvg, { httpMetadata: { contentType: "image/svg+xml" } });
  await env.MEDIA_LOCKER.put(keys.qr, qrSvg, { httpMetadata: { contentType: "image/svg+xml" } });
  await env.MEDIA_LOCKER.put(
    keys.meta,
    JSON.stringify({ posterUid, serial, kind, outputId, sceneId, poseId, sha256, c2pa: Boolean(c2paPresent), model, degraded: degraded ?? null, identityRef, identityName, platforms }, null, 2),
    { httpMetadata: { contentType: "application/json" } }
  );

  const cooldownUntil = new Date(Date.now() + MAS_V6_COOLDOWN_MS).toISOString();
  await env.IDENTITY_DB.prepare(
    `INSERT INTO mas_posters
       (poster_uid, identity_ref, identity_name, kind, output_id, scene_id, pose_id, platforms, prompt, model, degraded,
        status, serial, sha256, c2pa_present, r2_raw_key, r2_poster_key, r2_qr_key, cooldown_until)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      posterUid, identityRef, identityName, kind, outputId, sceneId, poseId, JSON.stringify(platforms),
      prompt, model, degraded ?? null, serial, sha256, c2paPresent,
      keys.raw, keys.poster, keys.qr, cooldownUntil
    )
    .run();

  const row = await getPosterRow(env, posterUid);
  return {
    ok: true,
    poster: row ? publicPoster(row) : { posterUid },
    posterSvg,
    qrSvg,
    cooldownUntil,
  };
}

export async function masV6Approve(body: any, env: MasV6Env) {
  requirePasscode(env, body?.passcode);
  const posterUid = String(body?.posterUid || "");
  const row = await getPosterRow(env, posterUid);
  if (!row) throw new Error("Poster not found");
  if (row.status !== "pending_approval") throw new Error(`Poster is '${row.status}'; only pending_approval can be decided`);

  const approve = Boolean(body?.approve);
  const note = typeof body?.note === "string" ? body.note.slice(0, 500) : null;
  const status = approve ? "approved" : "rejected";
  await env.IDENTITY_DB.prepare(
    "UPDATE mas_posters SET status = ?, approval_note = ?, approved_at = datetime('now'), updated_at = datetime('now') WHERE poster_uid = ?"
  )
    .bind(status, note, posterUid)
    .run();
  const updated = await getPosterRow(env, posterUid);
  return { ok: true, poster: updated ? publicPoster(updated) : { posterUid, status } };
}

export async function masV6Release(body: any, env: MasV6Env) {
  requirePasscode(env, body?.passcode);
  const posterUid = String(body?.posterUid || "");
  const row = await getPosterRow(env, posterUid);
  if (!row) throw new Error("Poster not found");
  if (row.status !== "approved") {
    throw new Error(`Release requires status 'approved' (current: '${row.status}'). Approve it first.`);
  }
  if (row.asset_id) return { ok: true, poster: publicPoster(row), alreadyReleased: true };

  // C2PA gate: no bypass. Files without a Content Credentials manifest can
  // only be released with an explicit admin override on this call.
  if (!row.c2pa_present && body?.allowNoC2pa !== true) {
    throw badRequest("C2PA manifest missing in generated file. The pipeline is generate → C2PA → frame → AssetID → verify with no bypasses; pass allowNoC2pa:true together with the passcode for a documented admin override.");
  }

  // 1) Register the raw output with the AssetID Protocol registry.
  const rawObj = await env.MEDIA_LOCKER.get(row.r2_raw_key);
  if (!rawObj) throw new Error("Raw image missing from R2; cannot register");
  const rawBytes = await rawObj.arrayBuffer();
  const fd = new FormData();
  fd.set("file", new Blob([rawBytes], { type: rawObj.httpMetadata?.contentType || "image/jpeg" }), `${row.serial}.jpg`);
  const outputLabel = row.kind === "poster"
    ? `${row.scene_id} / ${row.pose_id}`
    : (row.output_id || row.kind);
  fd.set("title", `OIMO MAS ${row.kind} ${row.serial} (${outputLabel})`);
  fd.set("creator", row.identity_name || row.identity_ref);
  fd.set("email", row.identity_ref);
  fd.set("licenseCode", "COMMERCIAL"); // registry vocabulary: ARR | CC-BY-4.0 | COMMERCIAL
  const regRes = await fetch(`${assetIdBase(env)}/api/assets`, {
    method: "POST",
    body: fd,
    signal: AbortSignal.timeout(60_000),
  });
  const regJson: any = await regRes.json().catch(() => ({}));
  if (!regRes.ok) throw new Error(`AssetID registry rejected registration: ${regJson?.error || regRes.status}`);
  const assetId: string = regJson.assetId || regJson.asset_id || "";
  const verificationUrl: string = regJson.verificationUrl || regJson.verification_url || `${assetIdBase(env)}/verify/${assetId}`;

  // 2) Media Locker archival: copy raw + poster into the locker prefix.
  const lockerPrefix = `locker/${encodeURIComponent(row.identity_ref)}/${posterUid}`;
  const posterObj = await env.MEDIA_LOCKER.get(row.r2_poster_key);
  await env.MEDIA_LOCKER.put(`${lockerPrefix}/raw.jpg`, rawBytes, { httpMetadata: { contentType: rawObj.httpMetadata?.contentType || "image/jpeg" } });
  if (posterObj) await env.MEDIA_LOCKER.put(`${lockerPrefix}/poster.svg`, await posterObj.text(), { httpMetadata: { contentType: "image/svg+xml" } });
  await env.MEDIA_LOCKER.put(`${lockerPrefix}/assetid.json`, JSON.stringify({ assetId, verificationUrl, serial: row.serial }, null, 2), { httpMetadata: { contentType: "application/json" } });

  // 3) Link into protected_outputs when the identity exists in the ladder.
  try {
    const ident = await env.IDENTITY_DB.prepare("SELECT id FROM identities WHERE email = ?").bind(row.identity_ref).first<{ id: number }>();
    if (ident) {
      await env.IDENTITY_DB.prepare(
        "INSERT INTO protected_outputs (identity_id, asset_id, sha256, title, mime_type, verification_url) VALUES (?, ?, ?, ?, ?, ?)"
      )
        .bind(ident.id, assetId, row.sha256, `OIMO MAS ${row.kind} ${row.serial}`, "image/jpeg", verificationUrl)
        .run();
    }
  } catch {
    // Linking is best-effort; registration already succeeded.
  }

  await env.IDENTITY_DB.prepare(
    "UPDATE mas_posters SET status = 'released', asset_id = ?, verification_url = ?, locker_key = ?, released_at = datetime('now'), updated_at = datetime('now') WHERE poster_uid = ?"
  )
    .bind(assetId, verificationUrl, lockerPrefix, posterUid)
    .run();

  const updated = await getPosterRow(env, posterUid);
  return { ok: true, poster: updated ? publicPoster(updated) : { posterUid, status: "released" }, assetId, verificationUrl };
}

export async function masV6List(env: MasV6Env, identityRef?: string | null) {
  let rows: PosterRow[];
  if (identityRef) {
    const rs = await env.IDENTITY_DB.prepare(
      "SELECT * FROM mas_posters WHERE identity_ref = ? ORDER BY id DESC LIMIT 100"
    )
      .bind(identityRef)
      .all<PosterRow>();
    rows = rs.results || [];
  } else {
    const rs = await env.IDENTITY_DB.prepare("SELECT * FROM mas_posters ORDER BY id DESC LIMIT 100").all<PosterRow>();
    rows = rs.results || [];
  }
  return { ok: true, posters: rows.map(publicPoster) };
}

/** Serve poster artifacts straight from R2 (raw image / poster.svg / qr.svg). */
export async function masV6Artifact(posterUid: string, part: string, env: MasV6Env): Promise<Response> {
  const row = await getPosterRow(env, posterUid);
  if (!row) return new Response("Not found", { status: 404 });
  const keys = r2Keys(posterUid);
  const key = part === "raw" ? keys.raw : part === "qr.svg" ? keys.qr : keys.poster;
  const obj = await env.MEDIA_LOCKER.get(key);
  if (!obj) return new Response("Artifact missing", { status: 404 });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("content-type", obj.httpMetadata?.contentType || (part === "raw" ? "image/jpeg" : "image/svg+xml"));
  headers.set("cache-control", "public, max-age=3600");
  return new Response(obj.body, { headers });
}
