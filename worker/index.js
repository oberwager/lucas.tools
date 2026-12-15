// Worker entry. Cloudflare serves dist/ (with ETags and 304s) before this code runs;
// wrangler.jsonc routes only /api requests here.
import { proxyApi } from "./api.js";

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api" || pathname.startsWith("/api/")) return proxyApi(request);
    return env.ASSETS.fetch(request);
  },
};
