import type { RPCSchema } from "electrobun/view";
import type { InstalledThemeDetails, MarketplaceTheme } from "../core/theme-manager";
import type { MediaFilter, MediaSource, NowPlayingData } from "../core/types";

export type DesktopAction = "start" | "stop" | "select" | "install" | "update" | "remove" | "port" | "start-animation" | "stop-animation" | "media-whitelist" | "media-policy" | "open-url" | "copy" | "quit";

export type DesktopMediaSource = Omit<MediaSource, "track"> & { playing: boolean };

export interface ThemeUpdate {
  state: "checking" | "available" | "current" | "unknown" | "error";
  error?: string;
}

export interface DesktopStatus {
  running: boolean;
  busy: boolean;
  port: number;
  currentTheme: string;
  startAnimation: boolean;
  stopAnimation: boolean;
  themes: string[];
  themeDetails: InstalledThemeDetails[];
  themeUpdates: Record<string, ThemeUpdate>;
  trayAvailable: boolean;
  track: NowPlayingData | null;
  mediaFilter: MediaFilter;
  mediaSources: DesktopMediaSource[];
  mediaPlatform: NodeJS.Platform;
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
