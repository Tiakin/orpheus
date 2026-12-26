import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { getThemesDir, loadConfig, saveConfig } from "./config";

const execFileAsync = promisify(execFile);
const REGISTRY_URL = "https://raw.githubusercontent.com/Tiakin/orpheus-themes/main/registry.json";
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 128 * 1024 * 1024;
const CREDENTIAL_SERVICE = "orpheus.github.theme";

export class ThemeAuthenticationError extends Error {
  constructor(theme: string, reason: "required" | "missing" | "rejected" | "invalid" = "required") {
    super(reason === "missing"
      ? `No GitHub token is saved for ${theme}. Enter a new token.`
      : reason === "invalid"
      ? `Cannot access ${theme}. The GitHub token may be invalid or expired, or the repository may not exist.`
      : reason === "rejected"
        ? `Cannot access ${theme}. The repository may not exist, or the GitHub token may be expired or lack access.`
        : `Cannot access ${theme}. The repository may be private or may not exist.`);
    this.name = "ThemeAuthenticationError";
  }
}

function credentialKey(theme: string): { service: string; name: string } {
  return { service: CREDENTIAL_SERVICE, name: theme.toLowerCase() };
}

async function themeToken(theme: string, provided?: string): Promise<string> {
  const token = provided?.trim() || await Bun.secrets.get(credentialKey(theme));
  if (!token) throw new ThemeAuthenticationError(theme, "missing");
  if (/[\r\n]/.test(token)) throw new Error("Invalid GitHub token.");
  return token;
}

export interface MarketplaceTheme {
  name: string;
  displayName: string;
  description: string;
  author: string;
}

export interface InstalledThemeDetails {
  name: string;
  displayName?: string;
  author?: string;
  version?: string;
  description?: string;
  error?: string;
}

export function getInstalledThemeDetails(name: string): InstalledThemeDetails {
  validateInstalledTheme(name);
  const packagePath = join(getThemesDir(), name, "package.json");
  if (!existsSync(packagePath)) return { name };
  try {
    const data: unknown = JSON.parse(readFileSync(packagePath, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected an object");
    const pkg = data as Record<string, unknown>;
    const orpheus = pkg["orpheus"];
    const metadata = orpheus && typeof orpheus === "object" && !Array.isArray(orpheus)
      ? orpheus as Record<string, unknown>
      : {};
    const displayName = metadata["displayName"] ?? pkg["name"];
    const author = metadata["author"] ?? pkg["author"];
    const version = pkg["version"];
    const description = pkg["description"];
    return {
      name,
      ...(typeof displayName === "string" && displayName.trim() ? { displayName } : {}),
      ...(typeof author === "string" && author.trim() ? { author } : {}),
      ...(typeof version === "string" && version.trim() ? { version } : {}),
      ...(typeof description === "string" && description.trim() ? { description } : {}),
    };
  } catch (error) {
    return { name, error: `Could not read package.json: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function themeParts(theme: string): [string, string] {
  const match = /^@([a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)\/(\w[\w.-]*)$/.exec(theme);
  if (!match?.[1] || !match[2] || match[2].endsWith(".git")) {
    throw new Error("Invalid theme name. Use @owner/repository.");
  }
  return [match[1], match[2]];
}

function validateInstalledTheme(theme: string): void {
  const parts = theme.split("/");
  const validParts = parts.every((part) => part !== "" && part !== "." && part !== ".." && !/[\\:\0]/.test(part));
  if (!validParts || (parts.length !== 1 && !(parts.length === 2 && parts[0]?.startsWith("@")))) {
    throw new Error("Invalid theme name.");
  }
}

export function listInstalledThemes(root = getThemesDir()): string[] {
  if (!existsSync(root)) return [];
  const themes: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith("@")) {
      for (const child of readdirSync(join(root, entry.name), { withFileTypes: true })) {
        const name = `${entry.name}/${child.name}`;
        if (child.isDirectory() && existsSync(join(root, name, "theme.html"))) themes.push(name);
      }
    } else if (!entry.name.startsWith(".") && existsSync(join(root, entry.name, "theme.html"))) {
      themes.push(entry.name);
    }
  }
  return themes.sort((a, b) => a.localeCompare(b));
}

export function selectTheme(theme: string): void {
  const config = loadConfig();
  if (theme !== "default") {
    validateInstalledTheme(theme);
    if (!existsSync(join(getThemesDir(), theme, "theme.html"))) {
      throw new Error(`Theme ${theme} is not installed.`);
    }
  }
  config.currentTheme = theme;
  saveConfig(config);
}

export async function listMarketplaceThemes(): Promise<MarketplaceTheme[]> {
  const response = await fetch(REGISTRY_URL, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Theme registry returned HTTP ${response.status}.`);
  const data: unknown = await response.json();
  if (!data || typeof data !== "object" || !("themes" in data) || !Array.isArray(data.themes)) {
    throw new Error("Invalid theme registry.");
  }
  return data.themes.map((item: unknown) => {
    if (!item || typeof item !== "object" || !("name" in item) || typeof item.name !== "string" ||
        !("displayName" in item) || typeof item.displayName !== "string" ||
        !("description" in item) || typeof item.description !== "string" ||
        !("author" in item) || typeof item.author !== "string") {
      throw new Error("Invalid theme in registry.");
    }
    themeParts(item.name);
    return { name: item.name, displayName: item.displayName, description: item.description, author: item.author };
  });
}

async function githubRevision(owner: string, name: string, token?: string): Promise<string> {
  const response = await fetch(`https://api.github.com/repos/${owner}/${name}/commits/HEAD`, {
    headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 404 ||
        (token && response.status === 403 && response.headers.get("x-ratelimit-remaining") !== "0")) {
      throw new ThemeAuthenticationError(`@${owner}/${name}`, token ? (response.status === 401 ? "invalid" : "rejected") : "required");
    }
    throw new Error(`Could not access the GitHub repository (HTTP ${response.status}). Check GitHub access and rate limits.`);
  }
  const data: unknown = await response.json();
  if (!data || typeof data !== "object" || !("sha" in data) ||
      typeof data.sha !== "string" || !/^[a-f0-9]{40,64}$/i.test(data.sha)) {
    throw new Error("Could not determine the latest theme revision.");
  }
  return data.sha;
}

async function readArchive(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        throw new Error("The theme archive is too large.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

async function downloadTheme(owner: string, name: string, revision: string, checkout: string, token?: string): Promise<void> {
  let url = `https://codeload.github.com/${owner}/${name}/tar.gz/${revision}`;
  if (token) {
    const redirect = await fetch(`https://api.github.com/repos/${owner}/${name}/tarball/${revision}`, {
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` },
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    if (redirect.status === 401 || redirect.status === 404 ||
        (redirect.status === 403 && redirect.headers.get("x-ratelimit-remaining") !== "0")) {
      throw new ThemeAuthenticationError(`@${owner}/${name}`, redirect.status === 401 ? "invalid" : "rejected");
    }
    const location = redirect.headers.get("location");
    if (redirect.status !== 302 || !location) throw new Error(`Could not access the theme archive (HTTP ${redirect.status}).`);
    let target: URL;
    try {
      target = new URL(location);
    } catch {
      throw new Error("GitHub returned an invalid theme archive URL.");
    }
    if (target.protocol !== "https:" || target.hostname !== "codeload.github.com" || target.port) {
      throw new Error("GitHub returned an invalid theme archive URL.");
    }
    url = target.href;
  }
  const response = await fetch(url, {
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok || !response.body) throw new Error(`Could not download the theme (HTTP ${response.status}).`);
  const compressed = await readArchive(response.body, MAX_ARCHIVE_BYTES);
  const decompressed = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
  const archive = new Bun.Archive(await readArchive(decompressed, MAX_EXTRACTED_BYTES));
  const files = await archive.files();
  const written = new Set<string>();
  let root: string | undefined;
  mkdirSync(checkout);
  for (const [path, file] of files) {
    const parts = path.split("/");
    const archiveRoot = parts.shift();
    if (!archiveRoot || parts.length === 0 || (root && archiveRoot !== root) ||
        parts.some((part) => !part || part === "." || part === ".." ||
          /[\\:<>"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part))) {
      throw new Error("The theme archive contains an invalid path.");
    }
    root = archiveRoot;
    const relative = parts.join("/").toLowerCase();
    if (written.has(relative)) throw new Error("The theme archive contains duplicate paths.");
    written.add(relative);
    const destination = join(checkout, ...parts);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, new Uint8Array(await file.arrayBuffer()), { flag: "wx" });
  }
}

export async function checkThemeUpdate(theme: string, providedToken?: string): Promise<"available" | "current" | "unknown"> {
  const [owner, name] = themeParts(theme);
  if (!existsSync(join(getThemesDir(), theme, "theme.html"))) throw new Error(`Theme ${theme} is not installed.`);
  const installed = loadConfig().themes[theme];
  const revision = installed?.revision;
  if (!revision) return "unknown";
  let remote: string | undefined;
  if (providedToken || installed?.private) {
    const token = await themeToken(theme, providedToken);
    remote = await githubRevision(owner, name, token);
    if (providedToken) {
      await Bun.secrets.set({ ...credentialKey(theme), value: token });
      const config = loadConfig();
      if (config.themes[theme]) {
        config.themes[theme].private = true;
        saveConfig(config);
      }
    }
  } else if (Bun.which("git")) {
    try {
      remote = /^([a-f0-9]{40,64})\s+HEAD\s*$/i.exec((await execFileAsync("git", ["ls-remote", "--", `https://github.com/${owner}/${name}.git`, "HEAD"], { timeout: 15000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } })).stdout)?.[1];
    } catch {
      remote = await githubRevision(owner, name);
    }
  } else {
    remote = await githubRevision(owner, name);
  }
  if (!remote) throw new Error(`Could not determine the latest revision of ${theme}.`);
  return remote === revision ? "current" : "available";
}

export async function installTheme(theme: string, update = false, providedToken?: string): Promise<void> {
  const [owner, name] = themeParts(theme);
  const config = loadConfig();
  const target = join(getThemesDir(), `@${owner}`, name);
  if (!update && (config.themes[theme] || existsSync(target))) throw new Error(`Theme ${theme} is already installed.`);
  if (update && !existsSync(target)) throw new Error(`Theme directory for ${theme} is missing.`);
  const root = getThemesDir();
  const temporary = mkdtempSync(join(root, ".orpheus-theme-"));
  const checkout = join(temporary, "checkout");
  const backup = join(temporary, "previous");
  let movedOld = false;
  let installed = false;
  let committed = false;
  try {
    let revision: string;
    const authenticated = !!providedToken || !!config.themes[theme]?.private;
    let token: string | undefined;
    if (authenticated) {
      token = await themeToken(theme, providedToken);
      revision = await githubRevision(owner, name, token);
      await downloadTheme(owner, name, revision, checkout, token);
    } else if (Bun.which("git")) {
      try {
        await execFileAsync("git", ["clone", "--depth", "1", "--", `https://github.com/${owner}/${name}.git`, checkout], { timeout: 120000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } });
      } catch (error) {
        await githubRevision(owner, name);
        throw error;
      }
      revision = (await execFileAsync("git", ["-C", checkout, "rev-parse", "HEAD"])).stdout.trim();
      rmSync(join(checkout, ".git"), { recursive: true, force: true });
    } else {
      revision = await githubRevision(owner, name);
      await downloadTheme(owner, name, revision, checkout);
    }
    if (!existsSync(join(checkout, "theme.html"))) throw new Error("The repository does not contain theme.html.");
    if (!/^[a-f0-9]{40,64}$/i.test(revision)) throw new Error("Could not determine the installed theme revision.");
    let version = "unknown";
    const packagePath = join(checkout, "package.json");
    if (existsSync(packagePath)) {
      const pkg: unknown = JSON.parse(readFileSync(packagePath, "utf8"));
      if (pkg && typeof pkg === "object" && "version" in pkg && typeof pkg.version === "string") version = pkg.version;
    }
    if (providedToken && token) await Bun.secrets.set({ ...credentialKey(theme), value: token });
    mkdirSync(join(root, `@${owner}`), { recursive: true });
    if (update) {
      renameSync(target, backup);
      movedOld = true;
    }
    renameSync(checkout, target);
    installed = true;
    // Reload after the network request to preserve changes made while cloning.
    const latest = loadConfig();
    latest.themes[theme] = { repo: `github:${owner}/${name}`, version, path: target, revision, ...(authenticated ? { private: true } : {}) };
    saveConfig(latest);
    committed = true;
  } finally {
    if (!committed) {
      if (installed) rmSync(target, { recursive: true, force: true });
      if (movedOld) renameSync(backup, target);
    }
    rmSync(temporary, { recursive: true, force: true });
  }
}

export async function removeTheme(theme: string): Promise<void> {
  if (theme === "default") throw new Error("The default theme cannot be removed.");
  validateInstalledTheme(theme);
  const config = loadConfig();
  const target = join(getThemesDir(), theme);
  if (!existsSync(target)) throw new Error(`Theme directory for ${theme} is missing.`);
  const isPrivate = !!config.themes[theme]?.private;
  const temporary = mkdtempSync(join(getThemesDir(), ".orpheus-theme-"));
  const backup = join(temporary, "previous");
  let moved = false;
  let committed = false;
  try {
    renameSync(target, backup);
    moved = true;
    delete config.themes[theme];
    if (config.currentTheme === theme) config.currentTheme = "default";
    saveConfig(config);
    committed = true;
  } finally {
    if (!committed && moved) renameSync(backup, target);
    rmSync(temporary, { recursive: true, force: true });
  }
  if (isPrivate) {
    try {
      await Bun.secrets.delete(credentialKey(theme));
    } catch {
      throw new Error(`Theme ${theme} was removed, but its GitHub token could not be deleted from the system credential store.`);
    }
  }
}
