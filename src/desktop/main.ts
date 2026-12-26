import Electrobun, { BrowserView, BrowserWindow, Tray, Utils } from "electrobun/main";
import { RESOURCES_FOLDER } from "electrobun/main/paths";
import { dlopen, FFIType, type Pointer } from "bun:ffi";
import { join } from "node:path";
import { loadConfig, saveConfig, setConfigDir } from "../core/config";
import { VERSION } from "../core/constants";
import { cleanupPid, isDaemonRunning, readPid, writePid } from "../core/daemon";
import { mediaDetector } from "../core/media";
import { checkThemeUpdate, getInstalledThemeDetails, installTheme, listInstalledThemes, listMarketplaceThemes, removeTheme, selectTheme, ThemeAuthenticationError } from "../core/theme-manager";
import { notifyThemeChanged, startServer, stopServer } from "../server";
import type { DesktopAction, DesktopRPC, DesktopStatus, ThemeActionResult, ThemeUpdate } from "./rpc";
import { setMediaSourcePolicy, updateBlockedNames } from "./media-sources";
import { acquireSingleInstance } from "./single-instance";

setConfigDir(join(Utils.paths.userData, ".orpheus"));

let window: BrowserWindow | null = null;
let running = false;
let busy = false;
let lastError: string | null = null;
let quitting = false;
let startingServer: Promise<void> | null = null;
let windowsIcon: Pointer | null = null;
let tray: Tray;
const themeUpdates = new Map<string, ThemeUpdate>();
const checkVersions = new Map<string, number>();

async function refreshThemeUpdate(theme: string, token?: string): Promise<ThemeActionResult> {
  if (!theme.startsWith("@") || themeUpdates.get(theme)?.state === "checking") return { error: null };
  const version = (checkVersions.get(theme) ?? 0) + 1;
  checkVersions.set(theme, version);
  themeUpdates.set(theme, { state: "checking" });
  try {
    const state = await checkThemeUpdate(theme, token);
    if (checkVersions.get(theme) === version) themeUpdates.set(theme, { state });
    return { error: null };
  } catch (error) {
    if (checkVersions.get(theme) !== version) return { error: null };
    const message = error instanceof Error ? error.message : String(error);
    themeUpdates.set(theme, { state: "error", error: message, ...(error instanceof ThemeAuthenticationError ? { authenticationRequired: true } : {}) });
    console.error(`[Orpheus] Could not check updates for ${theme}: ${message}`);
    return { error: message, ...(error instanceof ThemeAuthenticationError ? { authenticationRequired: true } : {}) };
  }
}

function resetThemeUpdate(theme: string, state?: ThemeUpdate["state"]): void {
  checkVersions.set(theme, (checkVersions.get(theme) ?? 0) + 1);
  if (state) themeUpdates.set(theme, { state });
  else themeUpdates.delete(theme);
}

function setWindowsWindowIcon(created: BrowserWindow): void {
  if (process.platform !== "win32") return;
  const hwnd = created.ptr;
  if (!hwnd) {
    console.error("[Orpheus] Cannot set the window icon: no window handle.");
    return;
  }
  try {
    const user32 = dlopen("user32.dll", {
      LoadImageW: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.i32, FFIType.i32, FFIType.u32],
        returns: FFIType.ptr,
      },
      SendMessageW: {
        args: [FFIType.ptr, FFIType.u32, FFIType.u64_fast, FFIType.ptr],
        returns: FFIType.ptr,
      },
    });
    try {
      if (!windowsIcon) {
        const path = Buffer.from(`${join(RESOURCES_FOLDER, "app.ico")}\0`, "utf16le");
        windowsIcon = user32.symbols.LoadImageW(null, path, 1, 0, 0, 0x10 | 0x40) as Pointer | null;
      }
      if (!windowsIcon) throw new Error("Cannot load the icon file.");
      user32.symbols.SendMessageW(hwnd, 0x80, 0, windowsIcon);
      user32.symbols.SendMessageW(hwnd, 0x80, 1, windowsIcon);
    } finally {
      user32.close();
    }
  } catch (error) {
    console.error("[Orpheus] Cannot set the Windows window icon:", error);
  }
}

function status(): DesktopStatus {
  const config = loadConfig();
  const themes = listInstalledThemes().filter((theme) => theme !== "default");
  const mediaSources = running ? mediaDetector.getSources().map(({ track, ...source }) => ({ ...source, playing: track.playing })) : [];
  if (updateBlockedNames(config.mediaFilter.blacklist, mediaSources)) saveConfig(config);
  return {
    running,
    busy,
    port: config.port,
    currentTheme: config.currentTheme,
    startAnimation: config.startAnimation,
    stopAnimation: config.stopAnimation,
    themes: ["default", ...themes],
    themeDetails: themes.map(getInstalledThemeDetails),
    themeUpdates: Object.fromEntries(themeUpdates),
    trayAvailable: tray.visible,
    track: running ? mediaDetector.getCurrentTrack() : null,
    mediaFilter: config.mediaFilter,
    mediaSources,
    mediaPlatform: process.platform,
    error: lastError,
  };
}

function obsUrl(): string {
  return `http://localhost:${loadConfig().port}/now-playing`;
}

async function releaseServer(): Promise<void> {
  await stopServer();
  running = false;
  if (readPid() === process.pid) cleanupPid();
}

async function performAction(action: DesktopAction, value?: string, token?: string): Promise<void> {
  if (action === "quit") {
    if (quitting) return;
    quitting = true;
    if (startingServer) {
      try {
        await startingServer;
      } catch (error) {
        console.error("[Orpheus] Server startup failed while quitting:", error);
      }
    }
    await releaseServer();
    Utils.quit();
    return;
  }
  if (busy) throw new Error("Another operation is in progress.");
  busy = true;
  try {
    switch (action) {
      case "start": {
        if (running) break;
        const daemon = isDaemonRunning();
        if (daemon.running) throw new Error(`Another Orpheus server is already running (PID ${daemon.pid}). Stop it before starting this application.`);
        const port = loadConfig().port;
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("The configured port must be between 1 and 65535.");
        const startup = startServer(port, { handleSignals: false });
        startingServer = startup;
        try {
          await startup;
          if (quitting) {
            await stopServer();
            break;
          }
          try {
            writePid(process.pid);
          } catch (error) {
            await stopServer();
            throw error;
          }
          running = true;
        } finally {
          if (startingServer === startup) startingServer = null;
        }
        break;
      }
      case "stop":
        await releaseServer();
        break;
      case "select": {
        if (!value) throw new Error("Choose a theme.");
        const previous = loadConfig().currentTheme;
        selectTheme(value);
        notifyThemeChanged();
        if (value !== previous) void refreshThemeUpdate(value);
        break;
      }
      case "install":
        if (!value) throw new Error("Enter a theme name.");
        await installTheme(value, false, token);
        break;
      case "update":
        if (!value) throw new Error("Choose a theme.");
        await installTheme(value, true, token);
        resetThemeUpdate(value, "current");
        notifyThemeChanged(value);
        break;
      case "remove":
        if (!value) throw new Error("Choose a theme.");
        await removeTheme(value);
        resetThemeUpdate(value);
        notifyThemeChanged(value);
        break;
      case "port": {
        if (running) throw new Error("Stop the server before changing its port.");
        if (!value || !/^\d+$/.test(value)) throw new Error("Enter a port between 1 and 65535.");
        const port = Number(value);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Enter a port between 1 and 65535.");
        const config = loadConfig();
        config.port = port;
        saveConfig(config);
        break;
      }
      case "start-animation":
      case "stop-animation": {
        if (value !== "true" && value !== "false") throw new Error("Choose whether the animation is enabled.");
        const config = loadConfig();
        if (action === "start-animation") config.startAnimation = value === "true";
        else config.stopAnimation = value === "true";
        saveConfig(config);
        notifyThemeChanged();
        break;
      }
      case "media-whitelist": {
        if (value !== "true" && value !== "false") throw new Error("Choose whether the allowlist is enabled.");
        const config = loadConfig();
        config.mediaFilter.whitelistEnabled = value === "true";
        saveConfig(config);
        mediaDetector.setFilter(config.mediaFilter);
        break;
      }
      case "media-policy": {
        if (!value) throw new Error("Choose a media source.");
        const input: unknown = JSON.parse(value);
        if (!input || typeof input !== "object" || !("id" in input) || !("policy" in input)
          || typeof input.id !== "string" || !input.id
          || (input.policy !== "whitelist" && input.policy !== "blacklist" && input.policy !== "neutral")) {
          throw new Error("Invalid media source policy.");
        }
        const config = loadConfig();
        const sources = running ? mediaDetector.getSources() : [];
        setMediaSourcePolicy(config.mediaFilter, sources, input.id, input.policy);
        saveConfig(config);
        mediaDetector.setFilter(config.mediaFilter);
        break;
      }
      case "open-url":
        if (!Utils.openExternal(obsUrl())) throw new Error("Could not open the OBS URL in your browser.");
        break;
      case "copy":
        Utils.clipboardWriteText(obsUrl());
        break;
      default:
        throw new Error(`Unknown action: ${String(action)}`);
    }
    lastError = null;
  } finally {
    busy = false;
    updateMenu();
  }
}

async function runAction(action: DesktopAction, value?: string, token?: string): Promise<ThemeActionResult> {
  try {
    await performAction(action, value, token);
    return { error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof ThemeAuthenticationError) {
      lastError = null;
      if (token) console.error(`[Orpheus] ${message}`);
      return { error: message, authenticationRequired: true };
    }
    lastError = message;
    console.error(`[Orpheus] ${message}`);
    return { error: message };
  }
}

function openWindow(): void {
  if (window) {
    if (window.isMinimized()) window.unminimize();
    window.show();
    window.activate();
    return;
  }
  const rpc = BrowserView.defineRPC<DesktopRPC>({
    handlers: {
      requests: {
        status: () => status(),
        action: ({ action, value, token }) => runAction(action, value, token),
        marketplace: () => listMarketplaceThemes(),
        checkThemeUpdate: ({ theme, token }) => refreshThemeUpdate(theme, token),
      },
      messages: {},
    },
  });
  const created = new BrowserWindow({
    title: `Orpheus v${VERSION}`,
    url: "views://mainview/index.html",
    frame: { width: 900, height: 720 },
    rpc,
  });
  window = created;
  setWindowsWindowIcon(created);
  created.on("close", () => {
    if (window === created) window = null;
    if (!tray.visible && !quitting) void runAction("quit");
  });
}

function updateMenu(): void {
  tray.setMenu([
    { type: "normal", label: "Open Orpheus", action: "open" },
    { type: "normal", label: running ? "Stop server" : "Start server", action: running ? "stop" : "start", enabled: !busy },
    { type: "normal", label: "Copy OBS URL", action: "copy" },
    { type: "separator" },
    { type: "normal", label: "Quit Orpheus", action: "quit" },
  ]);
}

async function main(): Promise<void> {
  if (process.platform === "win32") {
    try {
      if (!await acquireSingleInstance(Utils.paths.userData, openWindow)) {
        Utils.quit();
        return;
      }
    } catch (error) {
      console.error("[Orpheus] Could not activate the existing application:", error);
      await Utils.showMessageBox({ type: "error", title: "Orpheus", message: `Could not launch Orpheus: ${error instanceof Error ? error.message : String(error)}` });
      Utils.quit(1);
      return;
    }
  }

  const trayImage = process.platform === "win32" ? join(RESOURCES_FOLDER, "app.ico") : "views://assets/icon.png";
  tray = new Tray({ title: "Orpheus", image: trayImage, template: false, width: 32, height: 32 });
  updateMenu();
  tray.on("tray-clicked", (event: unknown) => {
    const action = (event as { data: { action: string } }).data.action;
    if (action === "open" || !action) {
      openWindow();
    } else if (action === "start" || action === "stop" || action === "copy" || action === "quit") {
      void runAction(action).then(({ error }) => {
        if (error) void Utils.showMessageBox({ type: "error", title: "Orpheus", message: error });
      });
    }
  });

  Electrobun.events.on("reopen", openWindow);
  Electrobun.events.on("before-quit", (event) => {
    if (!quitting && (running || startingServer)) {
      event.response = { allow: false };
      void runAction("quit");
      return;
    }
    quitting = true;
  });
  process.on("SIGINT", () => void runAction("quit"));
  process.on("SIGTERM", () => void runAction("quit"));

  await refreshThemeUpdate(loadConfig().currentTheme);
  openWindow();
  if (!tray.visible) {
    void Utils.showMessageBox({ type: "warning", title: "Orpheus", message: "The notification icon is unavailable. Closing the window will quit Orpheus." });
  }
  await runAction("start");
}

await main();
