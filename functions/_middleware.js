/**
 * FrontEye edge filter: runs on Cloudflare in front of every request to the Pages site (free plan, no domain needed).
 *
 * Cloudflare's managed WAF needs a custom domain on a Cloudflare zone. Until there is one, this middleware does the
 * WAF-style work the site needs. The site is static and only ever needs GET/HEAD of a few known paths.
 *   1. Host allow-list: only the production and preview hostnames (plus ALLOWED_HOSTS).
 *   2. Method allow-list: GET and HEAD only, plus POST to /login and /logout.
 *   3. Path and query validation: length caps, a strict character set, no traversal or encoded tricks,
 *      and known scanner/exploit paths (.env, .git, wp-admin, *.php, …) get a 404.
 *   4. Optional password gate with a sign-in page (web/login.html), switched on by setting the GATE_PASSWORD_SHA256
 *      secret in Cloudflare: Pages project > Settings > Variables and Secrets. The value is the SHA-256 hex of the
 *      password. Signing in sets a signed cookie that lasts 12 hours; changing the password ends every session.
 *      Preview copies of the site (*.fronteye.pages.dev) stay closed unless the secret is also set for Preview.
 *
 * Every response this filter makes itself carries the same security headers as the static site.
 */

const DEFAULT_HOSTS = ["fronteye.pages.dev"];
const PREVIEW_SUFFIX = ".fronteye.pages.dev";
const MAX_PATH = 256, MAX_QUERY = 256;
const PATH_OK = /^\/[A-Za-z0-9._~\-/]*$/;
const QUERY_KEY_OK = /^[A-Za-z0-9_\-]{1,32}$/;
const QUERY_VAL_OK = /^[A-Za-z0-9._~\-]{0,64}$/;
const BLOCKED = [
  /(^|\/)\.(?!well-known\/)/,                       // dotfiles: /.env, /.git/config, /.DS_Store …
  /\.(php\d?|aspx?|jsp|cgi|pl|sh|bak|old|sql|ini|log|env|config|ya?ml|toml|py|map)$/i,
  /\/(wp-|wordpress|xmlrpc|phpmyadmin|admin|cgi-bin|vendor|node_modules|server-status|actuator|_headers|_redirects|functions)\b/i,
];

const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "no-store",
};

function deny(status, text, extra = {}) {
  return new Response(text + "\n", {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS, ...extra },
  });
}

/** Constant-time comparison of two equal-length hex strings. */
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const COOKIE = "__Host-fronteye";                    // __Host-: this exact site only, HTTPS only
const SESSION_S = 12 * 3600, MAX_FORM = 1024;
const OPEN_PATHS = ["/login", "/login.html", "/login.css", "/login.js", "/login-art.svg"];   // what the sign-in page needs
// The public demo (sample photos, precomputed results) is reachable without the password. It never serves the
// real tool's code or model, so the gate still protects the screening app itself.
const PUBLIC_DEMO = (p) => p === "/demo" || p === "/demo.html" || p === "/demo.js" || p === "/demo.css"
  || p === "/style.css" || p.startsWith("/samples/");   // the demo shares the app's stylesheet (not secret)

/** Signature of a session's end time. The key comes from the password hash, so a new password ends every session. */
async function sign(expires, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("fronteye-session:" + secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(String(expires)));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function signedIn(request, secret) {
  const m = new RegExp("(?:^|;\\s*)" + COOKIE + "=(\\d{10})\\.([0-9a-f]{64})(?:;|$)").exec(request.headers.get("cookie") || "");
  return !!m && Number(m[1]) > Date.now() / 1000 && safeEqual(await sign(m[1], secret), m[2]);
}
function redirect(to, extra = {}) {
  return new Response(null, { status: 303, headers: { Location: to, ...SECURITY_HEADERS, ...extra } });
}
const cookie = (value, age) => ({ "Set-Cookie": `${COOKIE}=${value}; Path=/; Max-Age=${age}; Secure; HttpOnly; SameSite=Lax` });
/** Forms may only be sent from this site's own pages. */
function sameSite(request, url) {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = request.headers.get("origin");
  return !origin || origin === url.origin;
}
async function readPassword(request) {
  if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers.get("content-type") || "")) return null;
  const text = await request.text();
  return text.length > MAX_FORM ? null : new URLSearchParams(text).get("password");
}

/** Returns a Response to send instead of the site, or null if the request may continue. Exported for tests. */
export async function check(request, env = {}) {
  const url = new URL(request.url);

  // 1. Host
  const extra = String(env.ALLOWED_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  const host = url.hostname.toLowerCase();
  if (!(DEFAULT_HOSTS.includes(host) || extra.includes(host) || host.endsWith(PREVIEW_SUFFIX))) {
    return deny(421, "Misdirected request");
  }

  // 2. Method
  const form = request.method === "POST" && (url.pathname === "/login" || url.pathname === "/logout");
  if (request.method !== "GET" && request.method !== "HEAD" && !form) {
    return deny(405, "Method not allowed", { Allow: "GET, HEAD" });
  }
  const len = request.headers.get("content-length");
  if (form ? Number(len) > MAX_FORM || !sameSite(request, url) : len && len !== "0") return deny(400, "Bad request");

  // 3. Path and query
  let path;
  try { path = decodeURIComponent(url.pathname); } catch { return deny(400, "Bad request"); }
  if (url.pathname.length > MAX_PATH || !PATH_OK.test(path) || path.includes("..") || path.includes("//")
      || /%(2e|2f|5c|00)/i.test(url.pathname)) {
    return deny(400, "Bad request");
  }
  if (BLOCKED.some((re) => re.test(path))) return deny(404, "Not found");
  if (url.search.length > MAX_QUERY) return deny(414, "Query too long");
  for (const [k, v] of url.searchParams) {
    if (!QUERY_KEY_OK.test(k) || !QUERY_VAL_OK.test(v)) return deny(400, "Bad request");
  }

  // 4. Optional password gate
  const want = String(env.GATE_PASSWORD_SHA256 || "").trim().toLowerCase();
  if (!want) {
    if (host.endsWith(PREVIEW_SUFFIX)) return deny(503, "This preview is closed: no password is set for it");
    return form || OPEN_PATHS.includes(path) ? redirect("/") : null;
  }
  if (!/^[0-9a-f]{64}$/.test(want)) return deny(503, "Access gate is misconfigured");   // fail closed
  if (form) {
    if (path === "/logout") return redirect("/login", cookie("", 0));
    const pass = await readPassword(request);
    if (pass === null || !safeEqual(await sha256Hex(pass), want)) {
      await new Promise((r) => setTimeout(r, 700));                                     // slows down guessing
      return redirect("/login?error=1");
    }
    const expires = Math.floor(Date.now() / 1000) + SESSION_S;
    return redirect("/", cookie(`${expires}.${await sign(expires, want)}`, SESSION_S));
  }
  if (PUBLIC_DEMO(path)) return null;                 // the public demo is open even when the app is gated
  const ok = await signedIn(request, want);
  if (OPEN_PATHS.includes(path)) return ok && /^\/login(\.html)?$/.test(path) ? redirect("/") : null;
  if (!ok) return path === "/" || path === "/index.html" ? redirect("/login") : deny(401, "Sign in required");
  return null;
}

export async function onRequest(context) {
  const blocked = await check(context.request, context.env);
  if (blocked) return blocked;
  const res = await context.next();
  // A password-protected page must never be stored by shared caches. The phone itself may keep the large files (model,
  // AI engine, voice), but has to ask each time whether they are still current, which also checks the sign-in.
  if (context.env && context.env.GATE_PASSWORD_SHA256) {
    const out = new Response(res.body, res);
    out.headers.set("Cache-Control",
      /^\/(model|ort|voice)\//.test(new URL(context.request.url).pathname) ? "private, no-cache" : "private, no-store");
    return out;
  }
  return res;
}
