import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { APP_IDENTIFIER, DEFAULT_PORT } from "./constants";
import { logger } from "./logger";
import type { BlockedMediaSource, MediaFilter, OrpheusConfig } from "./types";

function defaultConfigDir(): string {
  const home = homedir();
  let dataRoot: string;
  switch (process.platform) {
    case "win32":
      dataRoot = process.env["LOCALAPPDATA"] || join(home, "AppData", "Local");
      break;
    case "darwin":
      dataRoot = join(home, "Library", "Application Support");
      break;
    case "linux": {
      const xdgDataHome = process.env["XDG_DATA_HOME"];
      dataRoot = xdgDataHome && isAbsolute(xdgDataHome) && resolve(xdgDataHome) !== "/"
        ? resolve(xdgDataHome)
        : join(home, ".local", "share");
      break;
    }
    default:
      throw new Error(`Unsupported platform: ${process.platform}`);
  }
  return join(dataRoot, APP_IDENTIFIER, "stable", ".orpheus");
}

let configDir = defaultConfigDir();

const CURRENT_CONFIG_VERSION = 2;

const DEFAULT_CONFIG: OrpheusConfig = {
  configVersion: CURRENT_CONFIG_VERSION,
  port: DEFAULT_PORT,
  currentTheme: "default",
  startAnimation: true,
  stopAnimation: true,
  mediaFilter: { whitelistEnabled: false, whitelist: [], blacklist: [] },
  themes: {},
};

type LegacyConfig = Partial<Omit<OrpheusConfig, "mediaFilter">> & {
  mediaFilter?: Partial<Omit<MediaFilter, "blacklist">> & { blacklist?: Array<string | BlockedMediaSource> };
};

export function migrateConfig(config: LegacyConfig): OrpheusConfig {
  const version = config.configVersion ?? 0;
  return {
    ...DEFAULT_CONFIG,
    ...config,
    configVersion: Math.max(version, CURRENT_CONFIG_VERSION),
    mediaFilter: {
      ...DEFAULT_CONFIG.mediaFilter,
      ...config.mediaFilter,
      blacklist: (config.mediaFilter?.blacklist ?? []).map((source) =>
        typeof source === "string" ? { id: source, name: source } : source),
    },
  };
}

export function ensureConfigDir(): void {
  if (!existsSync(configDir)) {
    mkdirSync(configDir, { recursive: true });
  }
  const themesDir = getThemesDir();
  if (!existsSync(themesDir)) {
    mkdirSync(themesDir, { recursive: true });
  }
}

export function loadConfig(): OrpheusConfig {
  ensureConfigDir();
  const configFile = join(configDir, "config.json");

  if (!existsSync(configFile)) {
    saveConfig(DEFAULT_CONFIG);
    return DEFAULT_CONFIG;
  }

  try {
    const content = readFileSync(configFile, "utf-8");
    const parsed = JSON.parse(content);
    const config = migrateConfig(parsed);

    if (config.configVersion !== parsed.configVersion) {
      saveConfig(config);
    }

    return config;
  } catch {
    logger.error("Failed to load config, using defaults");
    return DEFAULT_CONFIG;
  }
}

export function saveConfig(config: OrpheusConfig): void {
  ensureConfigDir();
  writeFileSync(join(configDir, "config.json"), JSON.stringify(config, null, 2));
}

export function setConfigDir(path: string): void {
  if (!isAbsolute(path)) throw new Error("The configuration directory must be an absolute path.");
  configDir = path;
}

export function getConfigDir(): string {
  return configDir;
}

export function getThemesDir(): string {
  return join(configDir, "themes");
}
