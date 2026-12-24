import { join } from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mediaDetector } from "../core/media";
import { loadConfig, getThemesDir } from "../core/config";
import { cleanupPid } from "../core/daemon";
import { defaultTheme } from "../themes/default";
import { SSE_KEEP_ALIVE_MS, VERSION } from "../core/constants";
import { logger } from "../core/logger";
import type { NowPlayingData } from "../core/types";
import { addThemeLifecycleScript } from "./theme-lifecycle";

const sseClients = new Set<WritableStreamDefaultWriter<Uint8Array>>();
const themeClients = new Map<WritableStreamDefaultWriter<Uint8Array>, string | null>();
const sseTimers = new Set<ReturnType<typeof setInterval>>();
const encoder = new TextEncoder();

const SSE_RECONNECT_MS = 2000;
const themeRevisions = new Map<string, number>();
let serverInstance = "";

function broadcast(data: NowPlayingData | null): void {
  if (sseClients.size === 0) return;
  const message = encoder.encode(`event: track\ndata: ${JSON.stringify(data)}\n\n`);
  for (const writer of sseClients) {
    writer.write(message).catch(() => sseClients.delete(writer));
  }
}

mediaDetector.on("track", (track: NowPlayingData | null) => broadcast(track));
mediaDetector.on("error", (error: Error) => {
  logger.error(`Media detection error: ${error.message}`);
});

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

// In-memory cache for custom theme files
const themeCache = new Map<string, { content: string; mtime: number }>();

function themeState(pinnedTheme: string | null) {
  const config = loadConfig();
  const theme = pinnedTheme || config.currentTheme;
  return {
    theme,
    revision: themeRevisions.get(theme) || 0,
    server: serverInstance,
    startAnimation: config.startAnimation,
    stopAnimation: config.stopAnimation,
  };
}

function sendThemeState(writer: WritableStreamDefaultWriter<Uint8Array>, pinnedTheme: string | null): void {
  const message = encoder.encode(`event: theme\ndata: ${JSON.stringify(themeState(pinnedTheme))}\n\n`);
  writer.write(message).catch(() => themeClients.delete(writer));
}

export function notifyThemeChanged(updatedTheme?: string): void {
  if (updatedTheme) {
    themeCache.delete(join(getThemesDir(), updatedTheme, "theme.html"));
    themeRevisions.set(updatedTheme, (themeRevisions.get(updatedTheme) || 0) + 1);
  }
  for (const [writer, pinnedTheme] of themeClients) sendThemeState(writer, pinnedTheme);
}

function loadThemeFile(themePath: string): string | null {
  if (!existsSync(themePath)) return null;

  try {
    const mtime = statSync(themePath).mtimeMs;
    const cached = themeCache.get(themePath);

    if (cached?.mtime === mtime) {
      return cached.content;
    }

    const content = readFileSync(themePath, "utf-8");
    themeCache.set(themePath, { content, mtime });
    return content;
  } catch {
    return null;
  }
}

async function handleRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders() });
  }

  if (path === "/api/health") {
    return Response.json({ status: "ok", version: VERSION }, { headers: corsHeaders() });
  }

  if (path === "/api/now-playing") {
    const track = mediaDetector.getCurrentTrack() || (await mediaDetector.getNowPlaying());
    return Response.json(track, { headers: corsHeaders() });
  }

  if (path === "/api/stream" || path === "/api/theme-stream") {
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const isThemeStream = path === "/api/theme-stream";

    if (isThemeStream) {
      themeClients.set(writer, url.searchParams.get("theme") || null);
    } else {
      sseClients.add(writer);
    }

    // Send retry hint so the browser handles reconnection natively
    writer.write(encoder.encode(`retry: ${SSE_RECONNECT_MS}\n\n`)).catch(() => {
      sseClients.delete(writer);
      themeClients.delete(writer);
    });

    if (isThemeStream) {
      sendThemeState(writer, themeClients.get(writer) || null);
    } else {
      const current = mediaDetector.getCurrentTrack();
      if (current) {
        writer.write(encoder.encode(`event: track\ndata: ${JSON.stringify(current)}\n\n`))
          .catch(() => sseClients.delete(writer));
      }
    }

    const keepAlive = setInterval(() => {
      writer.write(encoder.encode(": ping\n\n")).catch(() => {
        clearInterval(keepAlive);
        sseTimers.delete(keepAlive);
        sseClients.delete(writer);
        themeClients.delete(writer);
      });
    }, SSE_KEEP_ALIVE_MS);
    sseTimers.add(keepAlive);

    req.signal.addEventListener("abort", () => {
      clearInterval(keepAlive);
      sseTimers.delete(keepAlive);
      sseClients.delete(writer);
      themeClients.delete(writer);
      writer.close().catch(() => {});
    });

    return new Response(readable, {
      headers: {
        ...corsHeaders(),
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  }

  if (path === "/now-playing") {
    const config = loadConfig();
    const themeName = url.searchParams.get("theme") || config.currentTheme;

    const content = themeName === "default"
      ? defaultTheme
      : loadThemeFile(join(getThemesDir(), themeName, "theme.html"));

    if (!content) {
      return new Response(`Theme "${themeName}" not found`, { status: 404 });
    }

    return new Response(addThemeLifecycleScript(content, themeState(themeName)), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  if (path === "/") {
    const host = req.headers.get("host") || `localhost:${port}`;
    return Response.redirect(`http://${host}/now-playing`, 302);
  }

  return new Response("Not Found", { status: 404 });
}

let port = 4242;
let runningServer: { stop(closeActiveConnections?: boolean): void } | null = null;
let stoppingServer: Promise<void> | null = null;

async function gracefulShutdown(): Promise<void> {
  logger.shutdown();
  // Force exit after 5 seconds if graceful shutdown hangs
  const forceTimeout = setTimeout(() => process.exit(1), 5000);
  forceTimeout.unref?.();

  try {
    await stopServer();
    cleanupPid();
    process.exit(0);
  } catch (error) {
    console.error("[Orpheus] Failed to stop server:", error);
    process.exit(1);
  }
}

export function stopServer(): Promise<void> {
  if (stoppingServer) return stoppingServer;
  stoppingServer = stopServerInternal().finally(() => {
    stoppingServer = null;
  });
  return stoppingServer;
}

async function stopServerInternal(): Promise<void> {
  runningServer?.stop(false);
  for (const timer of sseTimers) clearInterval(timer);
  sseTimers.clear();
  if (runningServer && themeClients.size > 0) {
    const message = encoder.encode("event: stop\ndata: {}\n\n");
    const results = await settleStreams([...themeClients.keys()].map((writer) => writer.write(message)));
    if (results === null) console.warn("[Orpheus] Timed out notifying overlays of shutdown.");
    else if (results.some((result) => result.status === "rejected")) {
      console.warn("[Orpheus] Could not notify every overlay of shutdown.");
    }
  }
  const closes = [
    ...[...sseClients].map((writer) => writer.close()),
    ...[...themeClients.keys()].map((writer) => writer.close()),
  ];
  sseClients.clear();
  themeClients.clear();
  const closed = await settleStreams(closes);
  if (closed === null) {
    console.warn("[Orpheus] Timed out closing overlay connections.");
    runningServer?.stop(true);
  } else if (closed.some((result) => result.status === "rejected")) {
    console.warn("[Orpheus] Could not close every overlay connection cleanly.");
  }
  runningServer = null;
  mediaDetector.stop();
  process.off("SIGTERM", gracefulShutdown);
  process.off("SIGINT", gracefulShutdown);
}

async function settleStreams(operations: Promise<void>[]): Promise<PromiseSettledResult<void>[] | null> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const results = await Promise.race([
    Promise.allSettled(operations),
    new Promise<null>((resolve) => { timeout = setTimeout(() => resolve(null), 500); }),
  ]);
  if (timeout) clearTimeout(timeout);
  return results;
}

export async function startServer(serverPort: number, options: { handleSignals?: boolean } = {}): Promise<void> {
  if (stoppingServer) await stoppingServer;
  if (runningServer) throw new Error("Orpheus server is already running");
  port = serverPort;
  serverInstance = crypto.randomUUID();

  try {
    runningServer = Bun.serve({
      port,
      fetch: handleRequest,
      idleTimeout: 0,
    });
    await mediaDetector.start();
    await mediaDetector.getNowPlaying();
  } catch (err: unknown) {
    await stopServer();
    if (err instanceof Error && ((err as NodeJS.ErrnoException).code === "EADDRINUSE" || err.message.includes("address already in use"))) {
      const error = new Error(`Port ${port} is already in use`) as NodeJS.ErrnoException;
      error.code = "EADDRINUSE";
      throw error;
    }
    throw err;
  }

  if (options.handleSignals !== false) {
    process.on("SIGTERM", gracefulShutdown);
    process.on("SIGINT", gracefulShutdown);
  }
  logger.server(port);
}
