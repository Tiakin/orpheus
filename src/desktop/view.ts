import { Electroview } from "electrobun/view";
import { createElement, ChevronDown, Clipboard, Download, ExternalLink, RefreshCw, ShieldCheck, ShieldBan, Trash, X } from "lucide";
import type { MarketplaceTheme } from "../core/theme-manager";
import type { DesktopAction, DesktopRPC, DesktopStatus } from "./rpc";
import { mediaSourceRows, sourceName } from "./media-sources";

const rpc = new Electroview({
  rpc: Electroview.defineRPC<DesktopRPC>({ maxRequestTime: 130000, handlers: { requests: {}, messages: {} } }),
}).rpc!;

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing element: ${id}`);
  return found as T;
}

const error = element<HTMLDivElement>("error");
const errorMessage = element<HTMLSpanElement>("error-message");
const dismissError = element<HTMLButtonElement>("dismiss-error");
const trayWarning = element<HTMLParagraphElement>("tray-warning");
const catalogError = element<HTMLParagraphElement>("catalog-error");
const toggle = element<HTMLButtonElement>("toggle");
const themeList = element<HTMLUListElement>("themes");
const mediaList = element<HTMLUListElement>("media-sources");
const mediaWhitelist = element<HTMLInputElement>("media-whitelist");
const portInput = element<HTMLInputElement>("port");
const startAnimation = element<HTMLInputElement>("start-animation");
const stopAnimation = element<HTMLInputElement>("stop-animation");
let current: DesktopStatus | null = null;
let catalog: MarketplaceTheme[] = [];
let working = false;
let renderedThemes = "";
let renderedSources = "";
let themesOpen = false;
let mediaSourcesOpen = false;
let errorTimer: ReturnType<typeof setTimeout> | undefined;
let lastStatusError: string | null = null;
let lastRefreshError: string | null = null;
const icons = { download: Download, refresh: RefreshCw, trash: Trash, allow: ShieldCheck, block: ShieldBan };

function showError(message: string | null): void {
  clearTimeout(errorTimer);
  errorMessage.textContent = message;
  error.hidden = !message;
  if (message) errorTimer = setTimeout(() => showError(null), 5000);
}

dismissError.append(createElement(X, { "aria-hidden": "true" }));
dismissError.addEventListener("click", () => showError(null));
element("open-url").append(createElement(ExternalLink, { class: "action-icon", "aria-hidden": "true" }));
element("copy").append(createElement(Clipboard, { class: "action-icon", "aria-hidden": "true" }));

function iconButton(label: string, icon: keyof typeof icons, onClick: () => void, available = false): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `icon${available ? " available" : ""}`;
  button.title = label;
  button.setAttribute("aria-label", label);
  button.disabled = working || !!current?.busy;
  button.append(createElement(icons[icon], { class: "theme-icon", "aria-hidden": "true" }));
  button.addEventListener("click", onClick);
  return button;
}

function renderSources(): void {
  if (!current) return;
  const { mediaSources, mediaFilter, running, busy, mediaPlatform } = current;
  mediaWhitelist.checked = mediaFilter.whitelistEnabled;
  mediaWhitelist.disabled = working || busy;
  element("media-platform-note").hidden = mediaPlatform !== "darwin";
  const signature = JSON.stringify([mediaSources, mediaFilter, running, busy, working]);
  if (signature === renderedSources) return;
  renderedSources = signature;
  const sources = mediaSourceRows(mediaSources, mediaFilter.blacklist);
  const rows = sources.map((source, index) => {
    const row = document.createElement("li");
    row.className = `media-source${source.selected ? " active" : ""}${source.policy === "blacklist" ? " blocked" : ""}`;
    const name = sourceName(source);
    const container = document.createElement(index === 0 ? "button" : "div");
    container.className = `theme-name${index === 0 ? " theme-toggle" : ""}`;
    if (container instanceof HTMLButtonElement) {
      container.type = "button";
      container.setAttribute("aria-expanded", String(mediaSourcesOpen));
      container.setAttribute("aria-controls", "media-sources");
      container.addEventListener("click", () => setMediaSourcesOpen(!mediaSourcesOpen));
    }
    const summary = document.createElement("span");
    summary.className = "theme-summary";
    const title = document.createElement("strong");
    title.textContent = name;
    const detail = document.createElement("p");
    detail.textContent = [
      source.online ? (source.playing ? "Playing" : "Paused") : "Inactive",
      source.systemActive ? "System main" : "",
      source.eligible ? "Allowed" : "Blocked",
    ].filter(Boolean).join(" - ");
    summary.append(title, detail);
    container.append(summary);
    if (index === 0) container.append(createElement(ChevronDown, { class: "theme-chevron", "aria-hidden": "true" }));
    const actions = document.createElement("div");
    actions.className = "theme-actions";
    const policyButton = (policy: "whitelist" | "blacklist", icon: "allow" | "block", label: string) => {
      const pressed = source.policy === policy;
      const button = iconButton(`${pressed ? "Remove" : "Add"} ${name} ${pressed ? "from" : "to"} ${label}`, icon, () => {
        void action("media-policy", JSON.stringify({ id: source.id, policy: pressed ? "neutral" : policy }));
      }, pressed);
      button.setAttribute("aria-pressed", String(pressed));
      return button;
    };
    actions.append(policyButton("whitelist", "allow", "whitelist"), policyButton("blacklist", "block", "blacklist"));
    row.append(container, actions);
    return row;
  });
  mediaList.replaceChildren(...rows);
  setMediaSourcesOpen(mediaSourcesOpen);
  const empty = element("media-empty");
  empty.hidden = rows.length > 0;
  empty.textContent = running ? "No media sources detected." : "Start the server to detect media sources.";
}

function setMediaSourcesOpen(open: boolean): void {
  mediaSourcesOpen = open;
  mediaList.dataset["open"] = String(open);
  for (const [index, row] of Array.from(mediaList.children).entries()) {
    if (row instanceof HTMLLIElement) row.hidden = !open && index > 0;
  }
  mediaList.querySelector<HTMLButtonElement>(".theme-toggle")?.setAttribute("aria-expanded", String(open));
}

function renderThemes(): void {
  if (!current) return;
  const signature = JSON.stringify([current.themes, current.themeDetails, current.themeUpdates, current.currentTheme, current.busy, catalog, working]);
  if (signature === renderedThemes) return;
  renderedThemes = signature;
  const installed = new Set(current.themes);
  const activeTheme = current.currentTheme;
  const names = [
    activeTheme,
    ...current.themes.filter((name) => name !== activeTheme && name !== "default"),
    ...current.themes.filter((name) => name === "default" && name !== activeTheme),
    ...catalog.map((theme) => theme.name).filter((name) => name !== activeTheme && !installed.has(name)),
  ];
  const rows = names.map((name) => {
    const info = catalog.find((theme) => theme.name === name);
    const local = current?.themeDetails.find((theme) => theme.name === name);
    const isInstalled = installed.has(name);
    const active = name === current?.currentTheme;
    const updateInfo = current?.themeUpdates[name];
    const update = updateInfo?.state;
    const row = document.createElement("li");
    row.className = `${isInstalled ? "" : "uninstalled"}${active ? " active" : ""}`;
    const select = document.createElement("button");
    select.type = "button";
    select.className = "theme-name";
    select.disabled = (!isInstalled && !active) || working || !!current?.busy;
    const title = document.createElement("strong");
    title.textContent = info?.displayName || local?.displayName || name;
    select.title = updateInfo?.error || local?.error || info?.description || local?.description || name;
    const detail = document.createElement("p");
    let updateMessage = "";
    switch (update) {
      case "checking":
        updateMessage = "Checking for updates...";
        break;
      case "available":
        updateMessage = "Update available";
        break;
      case "current":
        updateMessage = "Up to date";
        break;
      case "unknown":
        updateMessage = "Update status unknown";
        break;
      case "error":
        updateMessage = updateInfo?.authenticationRequired ? "GitHub token needed" : "Update check failed";
        break;
    }
    const messages = [
      active ? "Active" : "",
      active && !isInstalled ? "Not installed" : "",
      info?.author || local?.author ? `by ${info?.author || local?.author}` : "",
      local?.version ? `v${local.version}` : "",
      local?.error ? "Invalid theme metadata" : "",
      updateMessage,
    ].filter(Boolean);
    detail.textContent = messages.join(" - ");
    const summary = document.createElement("span");
    summary.className = "theme-summary";
    summary.append(title, detail);
    select.append(summary);
    if (active) {
      select.classList.add("theme-toggle");
      select.setAttribute("aria-expanded", String(themesOpen));
      select.setAttribute("aria-controls", "themes");
      select.append(createElement(ChevronDown, { class: "theme-chevron", "aria-hidden": "true" }));
      select.addEventListener("click", () => setThemesOpen(!themesOpen));
    } else {
      select.addEventListener("click", () => void (async () => {
        if (await action("select", name)) setThemesOpen(false);
      })());
    }
    const actions = document.createElement("div");
    actions.className = "theme-actions";
    if (!isInstalled) {
      if (!active) actions.append(iconButton(`Download ${name}`, "download", () => void action("install", name)));
    } else if (name !== "default") {
      if (name.startsWith("@")) {
        if (update === "available" || update === "unknown") {
          actions.append(iconButton(`Update ${name}`, "download", () => void (async () => {
            await action("update", name);
          })(), true));
        } else {
          const check = iconButton(`Check ${name} for updates`, "refresh", () => void checkUpdate(name));
          check.disabled ||= update === "checking";
          actions.append(check);
        }
      }
      actions.append(iconButton(`Remove ${name}`, "trash", () => {
        void (async () => {
          await action("remove", name);
        })();
      }));
    }
    row.append(select, actions);
    return row;
  });
  themeList.replaceChildren(...rows);
  setThemesOpen(themesOpen);
}

function setThemesOpen(open: boolean): void {
  themesOpen = open;
  themeList.dataset["open"] = String(open);
  for (const row of Array.from(themeList.children)) {
    if (row instanceof HTMLLIElement) row.hidden = !open && !row.classList.contains("active");
  }
  themeList.querySelector<HTMLButtonElement>(".theme-toggle")?.setAttribute("aria-expanded", String(open));
}

function requestThemeToken(theme: string, reason: string | null): Promise<string | null> {
  const dialog = element<HTMLDialogElement>("theme-auth-dialog");
  const form = element<HTMLFormElement>("theme-auth-form");
  const input = element<HTMLInputElement>("theme-token");
  const cancel = element<HTMLButtonElement>("theme-auth-cancel");
  element("theme-auth-description").textContent = reason || `Enter the GitHub token for ${theme}.`;
  input.value = "";
  dialog.showModal();
  input.focus();
  return new Promise((resolve) => {
    let token: string | null = null;
    const submit = (event: Event) => {
      event.preventDefault();
      if (!input.value.trim()) return;
      token = input.value.trim();
      dialog.close();
    };
    const close = () => {
      form.removeEventListener("submit", submit);
      cancel.removeEventListener("click", closeDialog);
      dialog.removeEventListener("close", close);
      input.value = "";
      resolve(token);
    };
    const closeDialog = () => dialog.close();
    form.addEventListener("submit", submit);
    cancel.addEventListener("click", closeDialog);
    dialog.addEventListener("close", close);
  });
}

async function refresh(): Promise<void> {
  try {
    const state = await rpc.request.status({});
    lastRefreshError = null;
    current = state;
    if (working || state.busy) {
      toggle.textContent = "Working...";
    } else if (state.running) {
      toggle.textContent = "Stop server";
    } else {
      toggle.textContent = "Start server";
    }
    toggle.disabled = working || state.busy;
    startAnimation.disabled = stopAnimation.disabled = working || state.busy;
    if (!working) {
      startAnimation.checked = state.startAnimation;
      stopAnimation.checked = state.stopAnimation;
    }
    element("url").textContent = `http://localhost:${state.port}/now-playing`;
    element("track").textContent = state.track ? `${state.track.artist} - ${state.track.title}` : "No track detected";
    trayWarning.hidden = state.trayAvailable;
    trayWarning.textContent = state.trayAvailable ? "" : "The notification icon is unavailable. Closing this window quits Orpheus.";
    if (document.activeElement !== portInput) portInput.value = String(state.port);
    renderThemes();
    renderSources();
    if (state.error && state.error !== lastStatusError) showError(state.error);
    lastStatusError = state.error;
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : String(reason);
    if (message !== lastRefreshError) showError(message);
    lastRefreshError = message;
  }
}

async function checkUpdate(name: string): Promise<void> {
  if (working) return;
  working = true;
  renderThemes();
  try {
    const request = rpc.request.checkThemeUpdate({ theme: name });
    await refresh();
    let result = await request;
    if (result.authenticationRequired) {
      const token = await requestThemeToken(name, result.error);
      if (!token) return;
      result = await rpc.request.checkThemeUpdate({ theme: name, token });
    }
    if (result.error) showError(result.error);
  } catch (reason) {
    showError(reason instanceof Error ? reason.message : String(reason));
  } finally {
    working = false;
    await refresh();
  }
}

async function action(name: DesktopAction, value?: string): Promise<boolean> {
  if (working) return false;
  working = true;
  startAnimation.disabled = stopAnimation.disabled = true;
  showError(null);
  renderThemes();
  renderSources();
  try {
    let result = await rpc.request.action(value === undefined ? { action: name } : { action: name, value });
    if (result.authenticationRequired && value) {
      const token = await requestThemeToken(value, result.error);
      if (!token) return false;
      result = await rpc.request.action({ action: name, value, token });
    }
    if (result.error) {
      lastStatusError = result.error;
      showError(result.error);
      return false;
    }
    return true;
  } catch (reason) {
    showError(reason instanceof Error ? reason.message : String(reason));
    return false;
  } finally {
    working = false;
    await refresh();
  }
}

async function loadCatalog(): Promise<void> {
  try {
    catalog = await rpc.request.marketplace({});
    catalogError.hidden = true;
    renderThemes();
  } catch (reason) {
    catalogError.textContent = `Could not load available themes: ${reason instanceof Error ? reason.message : String(reason)}`;
    catalogError.hidden = false;
  }
}

toggle.addEventListener("click", () => void action(current?.running ? "stop" : "start"));
startAnimation.addEventListener("change", () => void action("start-animation", String(startAnimation.checked)));
stopAnimation.addEventListener("change", () => void action("stop-animation", String(stopAnimation.checked)));
mediaWhitelist.addEventListener("change", () => void action("media-whitelist", String(mediaWhitelist.checked)));
element("open-url").addEventListener("click", () => void action("open-url"));
element("copy").addEventListener("click", () => void action("copy"));
element("quit").addEventListener("click", () => void action("quit"));
element<HTMLFormElement>("port-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void action("port", portInput.value);
});
element<HTMLFormElement>("install-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = element<HTMLInputElement>("theme-name");
  const value = input.value;
  void action("install", value.trim()).then((installed) => {
    if (installed && input.value === value) input.value = "";
  });
});
await refresh();
await loadCatalog();
setInterval(() => void refresh(), 3000);
