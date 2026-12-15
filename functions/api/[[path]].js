// Same-origin proxy for the homelab stats API: lucas.tools/api/* -> api.lucas.tools/*

const UPSTREAM = "https://api.lucas.tools";

const CROSS_ORIGIN_HEADERS = [
  "access-control-allow-headers",
  "access-control-allow-methods",
  "access-control-allow-origin",
  "access-control-max-age",
  "timing-allow-origin",
];

export async function onRequest({ request }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const { pathname, search } = new URL(request.url);
  const target = UPSTREAM + pathname.replace(/^\/api/, "") + search;

  let upstream;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers: { Accept: request.headers.get("Accept") ?? "application/json" },
    });
  } catch {
    return Response.json({ error: "stats API unreachable" }, { status: 502 });
  }

  const response = new Response(upstream.body, upstream);
  for (const name of CROSS_ORIGIN_HEADERS) response.headers.delete(name);
  return response;
}
