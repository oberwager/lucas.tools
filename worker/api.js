// Same-origin proxy for the homelab stats API: lucas.tools/api/* -> api.lucas.tools/*

const UPSTREAM = "https://api.lucas.tools";

const STRIPPED_HEADERS = [
  "access-control-allow-headers",
  "access-control-allow-methods",
  "access-control-allow-origin",
  "access-control-max-age",
  "timing-allow-origin",
  // Cilium/Envoy internals; nothing on the page reads it.
  "x-envoy-upstream-service-time",
];

export async function proxyApi(request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const { pathname, search } = new URL(request.url);
  const target = UPSTREAM + pathname.replace(/^\/api/, "") + search;

  // Forward If-None-Match so the origin can answer a revalidation with a body-less 304.
  const headers = { Accept: request.headers.get("Accept") ?? "application/json" };
  const ifNoneMatch = request.headers.get("If-None-Match");
  if (ifNoneMatch) headers["If-None-Match"] = ifNoneMatch;

  let upstream;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
    });
  } catch {
    return Response.json({ error: "stats API unreachable" }, { status: 502 });
  }

  const response = new Response(upstream.body, upstream);
  for (const name of STRIPPED_HEADERS) response.headers.delete(name);
  return response;
}
