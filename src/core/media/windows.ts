import { spawn, type Subprocess } from "bun";
import { MediaDetector, type DetectedSource } from "./index";
import type { NowPlayingData } from "../types";

interface WindowsMediaData {
  title?: string;
  artist?: string;
  album?: string;
  bundleIdentifier?: string;
  name?: string;
  playing?: boolean;
  duration?: number;
  elapsedTime?: number;
  artwork?: string;
  systemActive?: boolean;
}

function sameTrack(a: NowPlayingData, b: NowPlayingData): boolean {
  return a.title === b.title && a.artist === b.artist &&
    a.album === b.album && a.bundleIdentifier === b.bundleIdentifier;
}

function detectImageMimeType(base64Data: string): string {
  try {
    const bytes = Buffer.from(base64Data.slice(0, 16), "base64");
    const hex = bytes.toString("hex").toUpperCase();

    if (hex.startsWith("FFD8FF")) return "image/jpeg";
    if (hex.startsWith("89504E47")) return "image/png";
    if (hex.startsWith("474946")) return "image/gif";
    if (hex.startsWith("52494646") && hex.substring(16, 24) === "57454250") return "image/webp";
  } catch {}

  return "image/jpeg";
}

const PS_INIT = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$asStreamForRead = [System.IO.WindowsRuntimeStreamExtensions].GetMethods() |
  Where-Object { $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1 } |
  Select-Object -First 1
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() |
  Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
$lastArtworkError = $null

function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}

function Get-Artwork($mediaProps) {
  if (-not $mediaProps.Thumbnail) { return $null }

  $stream = $null
  $memory = $null
  try {
    $winRtStream = Await ($mediaProps.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    $stream = $asStreamForRead.Invoke($null, @($winRtStream))
    $memory = [System.IO.MemoryStream]::new()
    $stream.CopyTo($memory)
    $bytes = $memory.ToArray()
    if ($bytes.Length -eq 0) { throw 'The artwork stream is empty.' }
    $script:lastArtworkError = $null
    return [Convert]::ToBase64String($bytes)
  } catch {
    $message = $_.Exception.Message
    if ($message -ne $script:lastArtworkError) {
      [Console]::Error.WriteLine("Unable to read Windows artwork: $message")
      $script:lastArtworkError = $message
    }
    return $null
  } finally {
    if ($null -ne $memory) { $memory.Dispose() }
    if ($null -ne $stream) { $stream.Dispose() }
  }
}

function Get-TimelineInfo($session, $playbackInfo) {
  $timeline = $session.GetTimelineProperties()
  $duration = [Math]::Max(0.0, ($timeline.EndTime - $timeline.StartTime).TotalSeconds)
  $elapsed = [Math]::Max(0.0, ($timeline.Position - $timeline.StartTime).TotalSeconds)
  if ($playbackInfo.PlaybackStatus -eq 'Playing' -and $timeline.LastUpdatedTime.Year -ge 2000) {
    $rate = if ($null -ne $playbackInfo.PlaybackRate) { [double]$playbackInfo.PlaybackRate } else { 1.0 }
    $elapsed += [Math]::Max(0.0, ([DateTimeOffset]::UtcNow - $timeline.LastUpdatedTime).TotalSeconds) * $rate
  }
  if ($duration -gt 0) { $elapsed = [Math]::Min($elapsed, $duration) }
  return @{ duration = $duration; elapsedTime = [Math]::Max(0.0, $elapsed) }
}
`;

const STREAM_SCRIPT = `${PS_INIT}
$artworkCache = @{}
$appNames = @{}
try {
  if (Get-Command Get-StartApps -ErrorAction SilentlyContinue) {
    foreach ($app in Get-StartApps) { $appNames[$app.AppID] = $app.Name }
  }
} catch {
  [Console]::Error.WriteLine("Unable to resolve Windows application names: $($_.Exception.Message)")
}
$sessionManager = $null
$lastMediaError = $null

function Get-ChangedArtwork($sourceId, $trackKey, $mediaProps) {
  $now = [DateTime]::UtcNow
  $cache = $script:artworkCache[$sourceId]
  if ($null -eq $cache -or $trackKey -cne $cache.key) {
    $cache = @{ key = $trackKey; artwork = $null; until = $now.AddMilliseconds(2000) }
    $script:artworkCache[$sourceId] = $cache
  }
  if ($now -ge $cache.until) {
    return $null
  }

  $artwork = Get-Artwork $mediaProps
  if ($artwork -and $artwork -cne $cache.artwork) {
    $cache.artwork = $artwork
    return $artwork
  }
  return $null
}

function Get-MediaInfo {
  try {
    if ($null -eq $script:sessionManager) {
      $script:sessionManager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    }
    try {
      $current = $script:sessionManager.GetCurrentSession()
      $sessions = @($script:sessionManager.GetSessions())
    } catch {
      $script:sessionManager = $null
      throw
    }
    $items = @()
    $seen = @{}
    foreach ($session in $sessions) {
      try {
        $sourceId = $session.SourceAppUserModelId
        $seen[$sourceId] = $true
        $mediaProps = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $playbackInfo = $session.GetPlaybackInfo()
        $timeline = Get-TimelineInfo $session $playbackInfo
        $trackKey = @($sourceId, $mediaProps.Title, $mediaProps.Artist, $mediaProps.AlbumTitle) -join "\`t"
        $artwork = Get-ChangedArtwork $sourceId $trackKey $mediaProps
        $items += @{
          title = $mediaProps.Title
          artist = $mediaProps.Artist
          album = $mediaProps.AlbumTitle
          bundleIdentifier = $sourceId
          name = $script:appNames[$sourceId]
          systemActive = $null -ne $current -and $sourceId -eq $current.SourceAppUserModelId
          playing = $playbackInfo.PlaybackStatus -eq 'Playing'
          duration = $timeline.duration
          elapsedTime = $timeline.elapsedTime
          artwork = $artwork
        }
      } catch {
        [Console]::Error.WriteLine("Unable to read Windows media session: $($_.Exception.Message)")
      }
    }
    foreach ($key in @($script:artworkCache.Keys)) {
      if (-not $seen.ContainsKey($key)) { $script:artworkCache.Remove($key) }
    }
    $script:lastMediaError = $null
    return @{ sources = @($items) }
  } catch {
    $message = $_.Exception.Message
    if ($message -ne $script:lastMediaError) {
      [Console]::Error.WriteLine("Unable to read Windows media: $message")
      $script:lastMediaError = $message
    }
    return $null
  }
}

while ($true) {
  $info = Get-MediaInfo
  if ($null -ne $info) {
    $info | ConvertTo-Json -Compress -Depth 4
  }
  Start-Sleep -Milliseconds 500
}
`;
const GET_SCRIPT = `${STREAM_SCRIPT.slice(0, STREAM_SCRIPT.indexOf("while ($true)"))}
$info = Get-MediaInfo
if ($null -ne $info) { $info | ConvertTo-Json -Compress -Depth 4 }
`;

export class WindowsMediaDetector extends MediaDetector {
  private streamProcess: Subprocess | null = null;
  private generation = 0;
  private tracks = new Map<string, NowPlayingData>();

  async start(): Promise<void> {
    this.startStreaming();
  }

  private startStreaming(): void {
    const process = spawn(
      ["powershell", "-NoProfile", "-Command", STREAM_SCRIPT],
      {
        stdout: "pipe",
        stderr: "pipe",
      }
    );
    this.streamProcess = process;
    const generation = this.generation;
    void this.readLines(process.stdout, (line) => this.processLine(line));
    void this.readLines(process.stderr, (line) => this.emit("error", new Error(line)));
    void process.exited.then((code) => {
      if (generation !== this.generation) return;
      this.streamProcess = null;
      this.tracks.clear();
      this.clearSources();
      this.emit("error", new Error(`Windows media stream stopped unexpectedly (exit code ${code}).`));
    });
  }

  private async readLines(
    stream: Subprocess["stdout"] | Subprocess["stderr"],
    onLine: (line: string) => void
  ): Promise<void> {
    if (!stream || typeof stream === "number") return;

    const generation = this.generation;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done || generation !== this.generation) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (line.trim() && generation === this.generation) onLine(line.trim());
        }
      }
      buffer += decoder.decode();
      if (buffer.trim() && generation === this.generation) onLine(buffer.trim());
    } catch (error) {
      if (generation === this.generation) this.emit("error", error);
    } finally {
      reader.releaseLock();
    }
  }

  private processLine(line: string): void {
    try {
      const { sources: data } = JSON.parse(line) as { sources: WindowsMediaData[] };
      const tracks = new Map<string, NowPlayingData>();
      const sources: DetectedSource[] = [];
      for (const item of data) {
        if (!item.bundleIdentifier) continue;
        const track: NowPlayingData = {
          title: item.title || "Unknown Title",
          artist: item.artist || "Unknown Artist",
          album: item.album || undefined,
          bundleIdentifier: item.bundleIdentifier,
          playing: item.playing ?? false,
          duration: item.duration,
          elapsedTime: item.elapsedTime,
        };
        const previous = this.tracks.get(item.bundleIdentifier);
        if (item.artwork) {
          track.coverUrl = `data:${detectImageMimeType(item.artwork)};base64,${item.artwork}`;
        } else if (previous && sameTrack(previous, track)) {
          track.coverUrl = previous.coverUrl;
        }
        tracks.set(item.bundleIdentifier, track);
        sources.push({ id: item.bundleIdentifier, name: item.name, track, systemActive: item.systemActive ?? false });
      }
      this.tracks = tracks;
      this.updateSources(sources);
    } catch (error) {
      this.emit("error", error);
    }
  }

  async getNowPlaying(): Promise<NowPlayingData | null> {
    if (!this.streamProcess) {
      try {
        const proc = spawn(["powershell", "-NoProfile", "-Command", GET_SCRIPT], { stdout: "pipe", stderr: "pipe" });
        const [output, stderr, exitCode] = await Promise.all([
          new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
        ]);
        if (stderr.trim()) this.emit("error", new Error(stderr.trim()));
        if (exitCode !== 0 || !output.trim()) throw new Error(`Windows media query failed (exit code ${exitCode}).`);
        this.processLine(output.trim());
      } catch (error) {
        this.emit("error", error);
      }
    }
    return this.currentTrack;
  }

  stop(): void {
    this.generation++;
    if (this.streamProcess) {
      this.streamProcess.kill();
      this.streamProcess = null;
    }
    this.tracks.clear();
    this.clearSources();
  }
}
