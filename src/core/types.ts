export interface NowPlayingData {
  title: string;
  artist: string;
  album?: string | undefined;
  coverUrl?: string | undefined;
  playing: boolean;
  duration?: number | undefined;
  elapsedTime?: number | undefined;
  bundleIdentifier?: string | undefined;
}

export interface MediaControlResponse {
  title?: string;
  artist?: string;
  album?: string;
  artworkData?: string;
  artworkMimeType?: string;
  playing?: boolean;
  duration?: number;
  elapsedTime?: number;
  bundleIdentifier?: string;
  diff?: boolean;
  payload?: MediaControlResponse;
}

export interface OrpheusConfig {
  configVersion: number;
  port: number;
  currentTheme: string;
  startAnimation: boolean;
  stopAnimation: boolean;
  mediaFilter: MediaFilter;
  themes: Record<string, ThemeConfig>;
}

export interface MediaFilter {
  whitelistEnabled: boolean;
  whitelist: string[];
  blacklist: BlockedMediaSource[];
}

export interface BlockedMediaSource {
  id: string;
  name: string;
}

export interface MediaSource {
  id: string;
  name?: string | undefined;
  track: NowPlayingData;
  systemActive: boolean;
  eligible: boolean;
  selected: boolean;
  policy: "whitelist" | "blacklist" | "neutral";
}

export interface ThemeConfig {
  repo: string;
  version: string;
  path: string;
  revision?: string;
  private?: boolean;
}
