// E2E: 客户端断开 SSE 后，client 到上游的连接必须被取消。
// Run: bun test/e2e-abort.ts
//
// 这条守的是 2026-12-02 的真故障：GET 请求在 fetch 之前就把自己的 abort 收据
// 从 inflight 删掉了，于是服务器端发来的 {t:"abort"} 查不到条目、abort() 永不
// 执行。客户端每断一次 SSE 就漏一条上游连接，攒满 256 条把连接池占死，
// 之后所有请求都卡在等空闲连接——表现为"手机端 Agent 不 work"。
//
// 断言方式是数上游还开着几条 SSE，而不是数 socket：socket 数量受 keep-alive
// 影响不稳定，而"上游这条流有没有被取消"才是真正要守的不变量。

import { spawn, type Subprocess } from "bun";

const TARGET_PORT = 4129;
const SERVER_PORT = 4093;
const TOKEN = "test-bridge-token-abort";

/** 上游还开着几条 /sse：请求被取消就该减回去 */
let openSSE = 0;

function fakeTarget() {
  return Bun.serve({
    port: TARGET_PORT,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/stats") return Response.json({ open: openSSE });
      if (url.pathname !== "/sse") return new Response("not found", { status: 404 });

      openSSE += 1;
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        openSSE -= 1;
      };
      // 客户端（= client）断开时上游会收到 abort
      req.signal.addEventListener("abort", close);

      const stream = new ReadableStream({
        start(controller) {
          const enc = new TextEncoder();
          let i = 0;
          const timer = setInterval(() => {
            if (closed) {
              clearInterval(timer);
              return;
            }
            try {
              controller.enqueue(enc.encode(`data: ${++i}\n\n`));
            } catch {
              clearInterval(timer);
            }
          }, 50);
        },
        cancel: close,
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream" },
      });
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitTunnel() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${SERVER_PORT}/healthz`);
      const j = (await r.json()) as { tunnel: boolean };
      if (j.tunnel) return true;
    } catch {}
    await sleep(100);
  }
  return false;
}

/** 开一条 SSE、读到首块数据后由客户端主动断开 */
async function connectThenAbort() {
  const abort = new AbortController();
  const res = await fetch(`http://127.0.0.1:${SERVER_PORT}/sse`, {
    signal: abort.signal,
  });
  const reader = res.body!.getReader();
  await reader.read();
  abort.abort();
  try {
    await reader.cancel();
  } catch {}
}

async function openCount() {
  const r = await fetch(`http://127.0.0.1:${TARGET_PORT}/stats`);
  return ((await r.json()) as { open: number }).open;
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
    spawn(["bun", "src/client.ts"], {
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

  // 先验一条：连上时上游确实多开了一条
  const abort = new AbortController();
  const res = await fetch(`http://127.0.0.1:${SERVER_PORT}/sse`, {
    signal: abort.signal,
  });
  const reader = res.body!.getReader();
  await reader.read();
  await sleep(150);
  check("SSE 代理到上游后上游确有 1 条流", (await openCount()) === 1, {
    open: await openCount(),
  });
  abort.abort();
  try {
    await reader.cancel();
  } catch {}
  await sleep(400);
  check("客户端断开后上游流被取消（不泄漏）", (await openCount()) === 0, {
    open: await openCount(),
  });

  // 再连续断 5 次：泄漏是累积的，单次通过不等于稳住
  for (let i = 0; i < 5; i++) {
    await connectThenAbort();
    await sleep(120);
  }
  await sleep(500);
  check("连续 5 次断开后上游不残留", (await openCount()) === 0, {
    open: await openCount(),
  });

  console.log(failed ? "\nABORT E2E FAILED" : "\nABORT E2E PASSED");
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
