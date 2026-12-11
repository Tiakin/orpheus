import { spawn, type Subprocess } from "bun";
import { MediaDetector } from "./index";
import type { NowPlayingData } from "../types";

interface WindowsMediaData {
  title?: string;
  artist?: string;
  album?: string;
  bundleIdentifier?: string;
  playing?: boolean;
  duration?: number;
  elapsedTime?: number;
  artwork?: string;
  artworkData?: string;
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
$lastTrackKey = $null
$lastArtwork = $null
$artworkRefreshUntil = [DateTime]::MinValue
$sessionManager = $null
$lastMediaError = $null

function Get-ChangedArtwork($trackKey, $mediaProps) {
  $now = [DateTime]::UtcNow
  if ($trackKey -cne $script:lastTrackKey) {
    $script:lastTrackKey = $trackKey
    $script:lastArtwork = $null
    $script:artworkRefreshUntil = $now.AddMilliseconds(2000)
  }
  if ($now -ge $script:artworkRefreshUntil) {
    return $null
  }

  $artwork = Get-Artwork $mediaProps
  if ($artwork -and $artwork -cne $script:lastArtwork) {
    $script:lastArtwork = $artwork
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
      $session = $script:sessionManager.GetCurrentSession()
    } catch {
      $script:sessionManager = $null
      throw
    }
    if ($null -eq $session) {
      $script:lastMediaError = $null
      $script:lastTrackKey = $null
      $script:lastArtwork = $null
      return $null
    }

    $mediaProps = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    $playbackInfo = $session.GetPlaybackInfo()
    $timeline = Get-TimelineInfo $session $playbackInfo
    $script:lastMediaError = $null
    $trackKey = @($session.SourceAppUserModelId, $mediaProps.Title, $mediaProps.Artist, $mediaProps.AlbumTitle) -join "\`t"
    $artwork = Get-ChangedArtwork $trackKey $mediaProps

    @{
      title = $mediaProps.Title
      artist = $mediaProps.Artist
      album = $mediaProps.AlbumTitle
      bundleIdentifier = $session.SourceAppUserModelId
      playing = $playbackInfo.PlaybackStatus -eq 'Playing'
      duration = $timeline.duration
      elapsedTime = $timeline.elapsedTime
      artwork = $artwork
    }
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
    $info | ConvertTo-Json -Compress
  }
  $delay = if ($null -ne $script:lastTrackKey -and [DateTime]::UtcNow -lt $script:artworkRefreshUntil) { 200 } else { 500 }
  Start-Sleep -Milliseconds $delay
}
`;

const GET_SCRIPT = `${PS_INIT}
try {
  $sessionManager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  $session = $sessionManager.GetCurrentSession()

  if ($null -eq $session) {
    Write-Output '{}'
    exit
  }

  $mediaProps = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $playbackInfo = $session.GetPlaybackInfo()
  $timeline = Get-TimelineInfo $session $playbackInfo

  $result = @{
    title = $mediaProps.Title
    artist = $mediaProps.Artist
    album = $mediaProps.AlbumTitle
    bundleIdentifier = $session.SourceAppUserModelId
    playing = $playbackInfo.PlaybackStatus -eq 'Playing'
    duration = $timeline.duration
    elapsedTime = $timeline.elapsedTime
    artworkData = Get-Artwork $mediaProps
  }

  $result | ConvertTo-Json -Compress
} catch {
  Write-Output '{}'
}
`;

export class WindowsMediaDetector extends MediaDetector {
  private streamProcess: Subprocess | null = null;
  private generation = 0;

  async start(): Promise<void> {
    this.startStreaming();
  }

  private startStreaming(): void {
    this.streamProcess = spawn(
      ["powershell", "-NoProfile", "-Command", STREAM_SCRIPT],
      {
        stdout: "pipe",
        stderr: "pipe",
      }
    );

    void this.readLines(this.streamProcess.stdout, (line) => this.processLine(line));
    void this.readLines(this.streamProcess.stderr, (line) => this.emit("error", new Error(line)));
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
      const data: WindowsMediaData = JSON.parse(line);

      if (!data.title) return;

      const track: NowPlayingData = {
        title: data.title,
        artist: data.artist || "Unknown Artist",
        album: data.album || undefined,
        bundleIdentifier: data.bundleIdentifier || undefined,
        playing: data.playing ?? true,
        duration: data.duration,
        elapsedTime: data.elapsedTime,
      };

      if (data.artwork) {
        track.coverUrl = `data:${detectImageMimeType(data.artwork)};base64,${data.artwork}`;
      } else if (this.currentTrack && sameTrack(this.currentTrack, track)) {
        track.coverUrl = this.currentTrack.coverUrl;
      }

      if (this.hasTrackChanged(track)) {
        this.emitTrack(track);
      }
    } catch (error) {
      this.emit("error", error);
    }
  }

  private hasTrackChanged(newTrack: NowPlayingData): boolean {
    if (!this.currentTrack) return true;
    return (
      !sameTrack(this.currentTrack, newTrack) ||
      this.currentTrack.playing !== newTrack.playing ||
      this.currentTrack.duration !== newTrack.duration ||
      this.currentTrack.elapsedTime !== newTrack.elapsedTime ||
      this.currentTrack.coverUrl !== newTrack.coverUrl
    );
  }

  async getNowPlaying(): Promise<NowPlayingData | null> {
    const generation = this.generation;
    try {
      const proc = spawn(["powershell", "-NoProfile", "-Command", GET_SCRIPT], {
        stdout: "pipe",
        stderr: "pipe",
      });

      const [output, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      if (generation !== this.generation) return null;
      if (stderr.trim()) this.emit("error", new Error(stderr.trim()));
      if (proc.exitCode !== 0) throw new Error(`Windows media query failed with exit code ${proc.exitCode}.`);

      const data: WindowsMediaData = JSON.parse(output.trim() || "{}");

      if (!data.title) return null;

      const coverUrl = data.artworkData
        ? `data:${detectImageMimeType(data.artworkData)};base64,${data.artworkData}`
        : undefined;

      const track: NowPlayingData = {
        title: data.title || "Unknown Title",
        artist: data.artist || "Unknown Artist",
        album: data.album || undefined,
        bundleIdentifier: data.bundleIdentifier || undefined,
        playing: data.playing ?? true,
        duration: data.duration,
        elapsedTime: data.elapsedTime,
        coverUrl,
      };

      if (generation !== this.generation) return null;
      if (this.streamProcess && this.currentTrack) return this.currentTrack;
      this.currentTrack = track;
      return track;
    } catch (error) {
      if (generation === this.generation) this.emit("error", error);
      return null;
    }
  }

  stop(): void {
    this.generation++;
    if (this.streamProcess) {
      this.streamProcess.kill();
      this.streamProcess = null;
    }
    this.currentTrack = null;
  }
}
