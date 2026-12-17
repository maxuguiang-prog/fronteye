/**
 * FrontEye edge filter: runs on Cloudflare in front of every request to the Pages site (free plan, no domain needed).
 *
 * Cloudflare's managed WAF needs a custom domain on a Cloudflare zone. Until there is one, this middleware does the
 * WAF-style work the site needs. The site is static and only ever needs GET/HEAD of a few known paths.
 *   1. Host allow-list: only the production and preview hostnames (plus ALLOWED_HOSTS).
 *   2. Method allow-list: GET and HEAD only.
 *   3. Path and query validation: length caps, a strict character set, no traversal or encoded tricks,
 *      and known scanner/exploit paths (.env, .git, wp-admin, *.php, …) get a 404.
 *   4. Optional password gate (HTTP Basic auth over HTTPS), switched on by setting the GATE_PASSWORD_SHA256 secret
 *      in Cloudflare: Pages project > Settings > Variables and Secrets. The value is the SHA-256 hex of the password.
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
  if (request.method !== "GET" && request.method !== "HEAD") {
    return deny(405, "Method not allowed", { Allow: "GET, HEAD" });
  }
  const len = request.headers.get("content-length");
  if (len && len !== "0") return deny(400, "Bad request");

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
  if (want) {
    if (!/^[0-9a-f]{64}$/.test(want)) return deny(503, "Access gate is misconfigured");   // fail closed
    const challenge = { "WWW-Authenticate": 'Basic realm="FrontEye", charset="UTF-8"' };
    const auth = request.headers.get("authorization") || "";
    const m = /^Basic ([A-Za-z0-9+/=]{1,512})$/.exec(auth);
    if (!m) return deny(401, "Sign in required", challenge);
    let decoded;
    try { decoded = atob(m[1]); } catch { return deny(401, "Sign in required", challenge); }
    const pass = decoded.slice(decoded.indexOf(":") + 1);
    if (!safeEqual(await sha256Hex(pass), want)) return deny(401, "Sign in required", challenge);
  }
  return null;
}

export async function onRequest(context) {
  const blocked = await check(context.request, context.env);
  if (blocked) return blocked;
  const res = await context.next();
  // A password-protected page must never be stored by shared caches.
  if (context.env && context.env.GATE_PASSWORD_SHA256) {
    const out = new Response(res.body, res);
    out.headers.set("Cache-Control", "private, no-store");
    return out;
  }
  return res;
}
