import { backendOrigin } from "./config.js";

const home = new URL("./", location.href);
const prefix = "factory-visits:" + home.pathname;
const sessionKey = prefix + ":session";
const returnKey = prefix + ":sign-in";
const themeKey = "kec-factory-visits:theme";
function savedTheme() {
  try { return localStorage.getItem(themeKey); } catch { return null; }
}
function applyTheme(theme) {
  if (theme !== "light" && theme !== "dark") return;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#f7f8f6" : "#101412");
}
applyTheme(savedTheme());
const logos = ["/assets/kec-logo-compact.png", "/assets/kec-logo.png"];
const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
const encode = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const generate = () => encode(crypto.getRandomValues(new Uint8Array(32)));
const safeRoute = hash => hash === "#dashboard" || /^#evaluate\/[a-f0-9-]{36}\/[a-f0-9]{64}$/.test(hash) ? hash : "";

function serverOrigin() {
  if (!backendOrigin) throw Error("This site is awaiting its secure server address.");
  const url = new URL(backendOrigin);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!(url.protocol === "https:" || (url.protocol === "http:" && local)) || url.origin !== backendOrigin)
    throw Error("The secure server address needs to be configured.");
  return url.origin;
}

async function startSignIn(server) {
  const verifier = generate();
  const challenge = encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const state = generate();
  sessionStorage.setItem(returnKey, JSON.stringify({ verifier, state, route: safeRoute(location.hash) }));
  const login = new URL("/pages/sign-in", server);
  login.search = new URLSearchParams({ challenge, state });
  const theme = savedTheme();
  if (theme === "light" || theme === "dark") login.searchParams.set("theme", theme);
  location.replace(login.href);
}

async function exchange(server, callback) {
  const pending = JSON.parse(sessionStorage.getItem(returnKey) || "null");
  sessionStorage.removeItem(returnKey);
  history.replaceState(null, "", home.href + safeRoute(pending?.route || ""));
  if (!pending || callback.get("state") !== pending.state || !tokenFormat.test(callback.get("access") || ""))
    throw Error("This sign-in link has expired. Try again to sign in.");
  const response = await fetch(server + "/pages/exchange", {
    method: "POST", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: callback.get("access"), verifier: pending.verifier }),
  });
  if (!response.ok) throw Error("Sign-in could not be completed. Try again to start a new session.");
  const result = await response.json();
  if (!tokenFormat.test(result.session) || !Number.isFinite(result.expires)) throw Error("Invalid sign-in response.");
  const theme = callback.get("theme");
  if (theme === "light" || theme === "dark") {
    applyTheme(theme);
    try { localStorage.setItem(themeKey, theme); } catch { /* Keep this tab's selection. */ }
  }
  sessionStorage.setItem(sessionKey, JSON.stringify(result));
}

async function start() {
  const server = serverOrigin();
  if (location.hash.startsWith("#access=")) await exchange(server, new URLSearchParams(location.hash.slice(1)));
  const session = JSON.parse(sessionStorage.getItem(sessionKey) || "null");
  if (!session || !tokenFormat.test(session.session) || session.expires <= Date.now() / 1000) {
    sessionStorage.removeItem(sessionKey);
    return startSignIn(server);
  }

  const imageUrls = new Map();
  let signingOut = false;
  async function request(path, init = {}) {
    const url = new URL(path, server);
    if (url.origin !== server || !/^\/(api\/|assets\/|fonts\/|visit\.(js|css)$)/.test(url.pathname)) throw Error("Unknown visit resource.");
    const headers = new Headers(init.headers);
    headers.set("X-Visit-Session", session.session);
    const response = await fetch(server + "/pages" + url.pathname + url.search, {
      ...init, headers, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
    });
    if (response.status === 401 && response.headers.get("X-Visit-Sign-In") === "required" && !signingOut) {
      signingOut = true;
      sessionStorage.removeItem(sessionKey);
      location.reload();
    }
    return response;
  }

  async function getBlob(path) {
    const response = await request(path);
    if (!response.ok) throw Error("The visit files could not be opened. Please try again.");
    return response.blob();
  }
  async function signOut() {
    if (signingOut) return;
    signingOut = true;
    sessionStorage.removeItem(sessionKey);
    try {
      await fetch(server + "/pages/session", {
        method: "DELETE", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        headers: { "X-Visit-Session": session.session }, signal: AbortSignal.timeout(5000),
      });
    } finally { location.replace(home.href); }
  }
  const [script, css, ...images] = await Promise.all(["/visit.js", "/visit.css", ...logos].map(getBlob));
  logos.forEach((path, i) => imageUrls.set(path, URL.createObjectURL(images[i])));
  window.visitHosting = { request, asset: path => imageUrls.get(path), signOut, home: home.href };
  const style = document.createElement("style");
  style.textContent = await css.text();
  document.head.appendChild(style);
  const moduleUrl = URL.createObjectURL(script);
  try {
    await import(moduleUrl);
    document.getElementById("entry-style")?.remove();
  } finally { URL.revokeObjectURL(moduleUrl); }
}

document.getElementById("retry").addEventListener("click", () => location.reload());
start().catch(error => {
  document.getElementById("status").textContent = error instanceof Error && error.message ? error.message : "The visits website could not be opened.";
  document.getElementById("retry").hidden = false;
});
