import type { RPCSchema } from "electrobun/view";
import type { InstalledThemeDetails, MarketplaceTheme } from "../core/theme-manager";
import type { NowPlayingData } from "../core/types";

export type DesktopAction = "start" | "stop" | "select" | "install" | "update" | "remove" | "port" | "copy" | "quit";

export interface ThemeUpdate {
  state: "checking" | "available" | "current" | "unknown" | "error";
  error?: string;
}

export interface DesktopStatus {
  running: boolean;
  busy: boolean;
  port: number;
  currentTheme: string;
  themes: string[];
  themeDetails: InstalledThemeDetails[];
  themeUpdates: Record<string, ThemeUpdate>;
  trayAvailable: boolean;
  track: NowPlayingData | null;
  error: string | null;
}

export type DesktopRPC = {
  bun: RPCSchema<{
    requests: {
      status: { params: {}; response: DesktopStatus };
      action: { params: { action: DesktopAction; value?: string }; response: { error: string | null } };
      marketplace: { params: {}; response: MarketplaceTheme[] };
      checkThemeUpdate: { params: { theme: string }; response: { error: string | null } };
    };
    messages: {};
  }>;
  webview: RPCSchema<{ requests: {}; messages: {} }>;
};
