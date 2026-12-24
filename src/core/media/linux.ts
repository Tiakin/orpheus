import { spawn } from "bun";
import { fileURLToPath } from "node:url";
import { MediaDetector, type DetectedSource } from "./index";
import type { NowPlayingData } from "../types";

const POLL_INTERVAL_MS = 500;
const SEPARATOR = "\x1f";
const FORMAT = ["{{title}}", "{{artist}}", "{{album}}", "{{mpris:artUrl}}", "{{status}}", "{{mpris:length}}", "{{position}}"].join(SEPARATOR);

export class LinuxMediaDetector extends MediaDetector {
  private pollInterval: Timer | null = null;
  private generation = 0;
  private pending: Promise<NowPlayingData | null> | null = null;
  private artworkCache = new Map<string, { url: string; data: string }>();

  async start(): Promise<void> {
    if (!Bun.which("playerctl")) {
      throw new Error("playerctl not found. Install it with your package manager to enable media detection.");
    }
    if (this.pollInterval) return;
    await this.getNowPlaying();
    this.pollInterval = setInterval(() => void this.getNowPlaying(), POLL_INTERVAL_MS);
  }

  async getNowPlaying(): Promise<NowPlayingData | null> {
    if (this.pending) return this.pending;
    const generation = this.generation;
    const request = this.poll(generation);
    this.pending = request;
    try {
      return await request;
    } finally {
      if (this.pending === request) this.pending = null;
    }
  }

  private async poll(generation: number): Promise<NowPlayingData | null> {
    try {
      const list = spawn(["playerctl", "--list-all"], { stdout: "pipe", stderr: "pipe" });
      const [output, stderr, exitCode] = await Promise.all([
        new Response(list.stdout).text(), new Response(list.stderr).text(), list.exited,
      ]);
      if (exitCode !== 0 && !/no players found/i.test(stderr)) {
        throw new Error(`Could not list media players: ${stderr.trim() || `exit code ${exitCode}`}`);
      }
      const players = output.split(/\r?\n/).filter(Boolean);
      const results = await Promise.all(players.map((player, index) => this.readPlayer(player, index === 0)));
      if (generation !== this.generation) return null;
      for (const player of this.artworkCache.keys()) {
        if (!players.includes(player)) this.artworkCache.delete(player);
      }
      this.updateSources(results.filter((source): source is DetectedSource => source !== null));
      return this.currentTrack;
    } catch (error) {
      if (generation === this.generation) this.emit("error", error);
      return this.currentTrack;
    }
  }

  private async readPlayer(player: string, systemActive: boolean): Promise<DetectedSource | null> {
    const proc = spawn(["playerctl", "--player", player, "metadata", "--format", FORMAT], { stdout: "pipe", stderr: "pipe" });
    const [output, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
    ]);
    if (exitCode !== 0) {
      this.emit("error", new Error(`Could not read ${player}: ${stderr.trim() || `exit code ${exitCode}`}`));
      return null;
    }
    const [title, artist, album, artUrl, status, length, position] = output.trimEnd().split(SEPARATOR);
    const id = player.replace(/\.instance\d+$/, "");
    const track: NowPlayingData = {
      title: title || "Unknown Title",
      artist: artist || "Unknown Artist",
      album: album || undefined,
      playing: status === "Playing",
      duration: length ? Number(length) / 1000000 : undefined,
      elapsedTime: position ? Number(position) / 1000000 : undefined,
      bundleIdentifier: id,
    };
    if (artUrl) {
      if (artUrl.startsWith("file://")) {
        const cached = this.artworkCache.get(player);
        let artwork = cached?.url === artUrl ? cached.data : undefined;
        if (!artwork) {
          try {
            const file = Bun.file(fileURLToPath(artUrl));
            const bytes = await file.arrayBuffer();
            artwork = `data:${file.type || "image/jpeg"};base64,${Buffer.from(bytes).toString("base64")}`;
            this.artworkCache.set(player, { url: artUrl, data: artwork });
          } catch (error) {
            this.emit("error", error);
          }
        }
        track.coverUrl = artwork;
      } else if (artUrl.startsWith("http://") || artUrl.startsWith("https://")) {
        track.coverUrl = artUrl;
      }
    }
    return { id, track, systemActive };
  }

  stop(): void {
    this.generation++;
    if (this.pollInterval) clearInterval(this.pollInterval);
    this.pollInterval = null;
    this.pending = null;
    this.artworkCache.clear();
    this.clearSources();
  }
}
