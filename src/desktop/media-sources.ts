import type { BlockedMediaSource, MediaFilter } from "../core/types";
import type { DesktopMediaSource } from "./rpc";

export type MediaSourceRow = DesktopMediaSource & { online: boolean };

export function sourceName(source: { id: string; name?: string | undefined }): string {
  const name = source.name?.trim();
  if (name && name !== source.id) return name;
  const basename = source.id.split(/[\\/]/).pop()?.replace(/\.exe$/i, "") || source.id;
  return /^(com|org|net)\./i.test(basename) ? basename.split(".").pop() || basename : basename;
}

export function mediaSourceRows(sources: DesktopMediaSource[], blacklist: BlockedMediaSource[]): MediaSourceRow[] {
  const rows: MediaSourceRow[] = sources.map((source) => ({
    ...source,
    name: source.name || blacklist.find((item) => item.id === source.id)?.name,
    online: true,
  }));
  const onlineIds = new Set(sources.map((source) => source.id));
  for (const source of blacklist) {
    if (!onlineIds.has(source.id)) {
      rows.push({
        ...source,
        online: false,
        playing: false,
        systemActive: false,
        eligible: false,
        selected: false,
        policy: "blacklist",
      });
    }
  }
  const priority = (source: MediaSourceRow): number =>
    source.selected ? 0 : source.policy === "whitelist" ? 1 : source.policy === "neutral" ? 2 : source.online ? 3 : 4;
  return rows.sort((a, b) => priority(a) - priority(b) || sourceName(a).localeCompare(sourceName(b)));
}

export function updateBlockedNames(blacklist: BlockedMediaSource[], sources: Array<{ id: string; name?: string | undefined }>): boolean {
  let changed = false;
  for (const blocked of blacklist) {
    const detected = sources.find((source) => source.id === blocked.id && source.name);
    if (detected?.name && blocked.name !== detected.name) {
      blocked.name = detected.name;
      changed = true;
    }
  }
  return changed;
}

export function setMediaSourcePolicy(
  filter: MediaFilter,
  sources: Array<{ id: string; name?: string | undefined }>,
  id: string,
  policy: "whitelist" | "blacklist" | "neutral",
): void {
  const detected = sources.find((source) => source.id === id);
  const blocked = filter.blacklist.find((source) => source.id === id);
  if (!detected && !blocked) throw new Error("This media source is no longer available.");
  const name = sourceName({ id, name: detected?.name || blocked?.name });
  filter.whitelist = filter.whitelist.filter((item) => item !== id);
  filter.blacklist = filter.blacklist.filter((item) => item.id !== id);
  if (policy === "whitelist") filter.whitelist.push(id);
  if (policy === "blacklist") filter.blacklist.push({ id, name });
}
