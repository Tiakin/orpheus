import { EventEmitter } from "node:events";
import type { MediaFilter, MediaSource, NowPlayingData } from "../types";

const SOURCE_DISAPPEARANCE_GRACE_MS = 2000;

export interface DetectedSource {
  id: string;
  name?: string | undefined;
  track: NowPlayingData;
  systemActive: boolean;
}

export abstract class MediaDetector extends EventEmitter {
  protected currentTrack: NowPlayingData | null = null;
  private detectedSources: DetectedSource[] = [];
  private lastSeenSources = new Map<string, DetectedSource[]>();
  private missingSources = new Map<string, ReturnType<typeof setTimeout>>();
  private sources: MediaSource[] = [];
  private filter: MediaFilter = { whitelistEnabled: false, whitelist: [], blacklist: [] };
  private trackSignature = "null";
  private selectedSourceId: string | null = null;

  abstract start(): Promise<void>;
  abstract stop(): void;
  abstract getNowPlaying(): Promise<NowPlayingData | null>;

  getCurrentTrack(): NowPlayingData | null {
    return this.currentTrack;
  }

  getSources(): MediaSource[] {
    return this.sources;
  }

  setFilter(filter: MediaFilter): void {
    this.filter = filter;
    this.selectSource();
  }

  protected updateSources(sources: DetectedSource[]): void {
    this.detectedSources = sources;
    const groups = new Map<string, DetectedSource[]>();
    for (const source of sources) {
      const group = groups.get(source.id) ?? [];
      group.push(source);
      groups.set(source.id, group);
    }
    for (const [id, group] of groups) {
      const timer = this.missingSources.get(id);
      if (timer) clearTimeout(timer);
      this.missingSources.delete(id);
      this.lastSeenSources.set(id, group);
    }
    for (const id of this.lastSeenSources.keys()) {
      if (groups.has(id) || this.missingSources.has(id)) continue;
      this.missingSources.set(id, setTimeout(() => {
        this.missingSources.delete(id);
        this.lastSeenSources.delete(id);
        this.selectSource();
      }, SOURCE_DISAPPEARANCE_GRACE_MS));
    }
    this.selectSource();
  }

  private selectSource(): void {
    const retained = [...this.missingSources.keys()].flatMap((id) => this.lastSeenSources.get(id) ?? []);
    const candidates = [...this.detectedSources, ...retained].map((source): MediaSource => {
      const policy = this.filter.blacklist.some((item) => item.id === source.id) ? "blacklist"
        : this.filter.whitelist.includes(source.id) ? "whitelist" : "neutral";
      return {
        ...source,
        policy,
        eligible: policy !== "blacklist" && (!this.filter.whitelistEnabled || policy === "whitelist"),
        selected: false,
      };
    });
    const eligible = candidates.filter((source) => source.eligible);
    const selected = eligible.find((source) => source.id === this.selectedSourceId && this.missingSources.has(source.id))
      ?? eligible.find((source) => source.systemActive)
      ?? eligible.find((source) => source.track.playing)
      ?? eligible[0];
    if (selected) selected.selected = true;
    this.selectedSourceId = selected?.id ?? null;
    this.sources = candidates;
    const track = selected?.track ?? null;
    const signature = JSON.stringify(track);
    if (this.trackSignature !== signature) {
      this.trackSignature = signature;
      this.currentTrack = track;
      this.emit("track", track);
    }
  }

  protected emitTrack(track: NowPlayingData): void {
    this.updateSources([{ id: track.bundleIdentifier || "unknown", track, systemActive: true }]);
  }

  protected clearSources(): void {
    for (const timer of this.missingSources.values()) clearTimeout(timer);
    this.missingSources.clear();
    this.lastSeenSources.clear();
    this.detectedSources = [];
    this.selectSource();
  }
}

export async function getMediaDetector(): Promise<MediaDetector> {
  const platform = process.platform;

  switch (platform) {
    case "darwin": {
      const { MacOSMediaDetector } = await import("./macos");
      return new MacOSMediaDetector();
    }
    case "linux": {
      const { LinuxMediaDetector } = await import("./linux");
      return new LinuxMediaDetector();
    }
    case "win32": {
      const { WindowsMediaDetector } = await import("./windows");
      return new WindowsMediaDetector();
    }
    default:
      throw new Error(`Unsupported platform: ${platform}`);
  }
}
