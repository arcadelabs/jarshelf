const sizes = new Set([1, 5, 20, 50].map((mb) => mb * 1_000_000));

export default {
  async fetch(request, env) {
    if (!env.BENCHMARK_SECRET) return new Response(null, { status: 404 });
    const encoder = new TextEncoder();
    const [actual, wanted] = await Promise.all([
      crypto.subtle.digest("SHA-256", encoder.encode(request.headers.get("Authorization") ?? "")),
      crypto.subtle.digest("SHA-256", encoder.encode("Bearer " + env.BENCHMARK_SECRET)),
    ]);
    if (!crypto.subtle.timingSafeEqual(actual, wanted)) return new Response(null, { status: 401 });
    const length = Number(request.headers.get("Content-Length"));
    if (request.method !== "POST" || !request.body || !sizes.has(length)) {
      return new Response(null, { status: 400 });
    }

    const stream = new crypto.DigestStream("SHA-256");
    await request.body.pipeTo(stream);
    const digest = new Uint8Array(await stream.digest);
    return Response.json({
      length, sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(""),
    });
  },
};
