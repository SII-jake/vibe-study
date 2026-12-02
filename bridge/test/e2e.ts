// End-to-end: fake Synergy target + bridge server + bridge worker + proxied requests.
// Run: bun test/e2e.ts

import { spawn, type Subprocess } from "bun";

const TARGET_PORT = 4127;
const SERVER_PORT = 4091;
const TOKEN = "test-bridge-token";

function fakeTarget() {
  return Bun.serve({
    port: TARGET_PORT,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/hello")
        return Response.json({ ok: true, from: "fake-synergy" });
      if (url.pathname === "/echo") {
        const text = await req.text();
        return Response.json({ echoed: text, length: text.length });
      }
      if (url.pathname === "/sse") {
        const stream = new ReadableStream({
          async start(controller) {
            const enc = new TextEncoder();
            for (let i = 1; i <= 3; i++) {
              controller.enqueue(enc.encode(`data: chunk-${i}\n\n`));
              await new Promise((r) => setTimeout(r, 80));
            }
            controller.close();
          },
        });
        return new Response(stream, {
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
}

let target: ReturnType<typeof fakeTarget> | null = null;
const procs: Subprocess[] = [];
let failed = false;

function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) {
    console.log(`  PASS ${name}`);
  } else {
    failed = true;
    console.error(`  FAIL ${name}`, detail ?? "");
  }
}

async function waitTunnel() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${SERVER_PORT}/healthz`);
      const j = (await r.json()) as { tunnel: boolean };
      if (j.tunnel) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function main() {
  target = fakeTarget();

  const env = { ...process.env, BRIDGE_TOKEN: TOKEN };
  procs.push(
    spawn(["bun", "src/server.ts"], {
      env: { ...env, PORT: String(SERVER_PORT) },
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  procs.push(
    spawn(["bun", "src/worker.ts"], {
      env: {
        ...env,
        BRIDGE_URL: `ws://127.0.0.1:${SERVER_PORT}/synergy-tunnel`,
        TARGET_URL: `http://127.0.0.1:${TARGET_PORT}`,
      },
      stdout: "inherit",
      stderr: "inherit",
    }),
  );

  check("tunnel established", await waitTunnel());

  // tunneled GET
  const hello = await fetch(`http://127.0.0.1:${SERVER_PORT}/hello`);
  const helloJson = (await hello.json()) as { ok?: boolean; from?: string };
  check(
    "GET /hello proxied",
    hello.status === 200 && helloJson.from === "fake-synergy",
    { status: hello.status, helloJson },
  );

  // tunneled POST with body
  const payload = "直播".repeat(5000); // ~45KB of non-ASCII bytes
  const echo = await fetch(`http://127.0.0.1:${SERVER_PORT}/echo`, {
    method: "POST",
    body: payload,
  });
  const echoJson = (await echo.json()) as { echoed?: string };
  check("POST /echo body roundtrip", echoJson.echoed === payload, {
    got: echoJson.echoed?.length,
  });

  // tunneled SSE, chunk arrival order
  const sse = await fetch(`http://127.0.0.1:${SERVER_PORT}/sse`);
  const text = await sse.text();
  check(
    "SSE stream forwarded in order",
    (sse.headers.get("content-type") ?? "").includes("text/event-stream") &&
      text === "data: chunk-1\n\ndata: chunk-2\n\ndata: chunk-3\n\n",
    text.slice(0, 80),
  );

  // 404 passes through
  const nf = await fetch(`http://127.0.0.1:${SERVER_PORT}/missing`);
  check("404 passthrough", nf.status === 404);

  // tunnel protected without token
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${SERVER_PORT}/synergy-tunnel`);
    ws.onopen = () => {
      check("tunnel rejects no-token upgrade", false);
      ws.close();
    };
    ws.onerror = () => check("tunnel rejects no-token upgrade", true);
    await new Promise((r) => setTimeout(r, 500));
  } catch {
    check("tunnel rejects no-token upgrade", true);
  }

  console.log(failed ? "\nE2E FAILED" : "\nE2E PASSED");
}

try {
  await main();
} catch (err) {
  failed = true;
  console.error("E2E crashed:", err);
} finally {
  for (const p of procs) p.kill();
  target?.stop(true);
}
process.exit(failed ? 1 : 0);
