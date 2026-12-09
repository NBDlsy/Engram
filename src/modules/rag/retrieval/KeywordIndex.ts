import type { EventNode } from "@/data/types/graph";
import { extractRecallTerms } from "@/modules/memory/EntityScanner";
import type { KeywordSource } from "./KeywordScorer";

export type KeywordSources = Record<KeywordSource, string>;
interface DocumentKeys {
  text: Set<string>;
  metadata: Set<string>;
  fallback: boolean;
}
export interface KeywordIndexLookup {
  events: EventNode[];
  total: number;
  fallbackCount: number;
}

function grams(text: string): Set<string> {
  const chars = [...text.toLowerCase()];
  return new Set(
    chars.slice(0, -1).map((char, index) => char + chars[index + 1]),
  );
}
function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value
        .filter(
          (item): item is string =>
            typeof item === "string" && Boolean(item.trim()),
        )
        .map((item) => item.trim())
    : [];
}

/** 二字倒排只做保守候选筛选，最终匹配和分数仍由 KeywordScorer 决定。 */
export class KeywordIndex {
  private events = new Map<string, EventNode>();
  private documents = new Map<string, DocumentKeys>();
  private text = new Map<string, Set<string>>();
  private metadata = new Map<string, Set<string>>();
  private fallback = new Set<string>();
  private links = 0;
  private copiedText = new Set<string>();
  private copiedMetadata = new Set<string>();

  constructor(
    events: EventNode[] = [],
    private limits = { maxLinks: 1_000_000, maxDocumentChars: 4096 },
  ) {
    events.forEach((event) => this.upsert(event));
  }

  get size(): number {
    return this.events.size;
  }

  private writable(
    map: Map<string, Set<string>>,
    copied: Set<string>,
    key: string,
  ): Set<string> {
    if (!copied.has(key)) {
      map.set(key, new Set(map.get(key)));
      copied.add(key);
    }
    return map.get(key)!;
  }

  remove(id: string): void {
    const old = this.documents.get(id);
    if (old) {
      for (const [keys, map, copied] of [
        [old.text, this.text, this.copiedText],
        [old.metadata, this.metadata, this.copiedMetadata],
      ] as const) {
        for (const key of keys) {
          const ids = this.writable(map, copied, key);
          if (ids.delete(id)) {
            this.links--;
          }
          if (!ids.size) {
            map.delete(key);
            copied.delete(key);
          }
        }
      }
    }
    this.events.delete(id);
    this.documents.delete(id);
    this.fallback.delete(id);
  }

  upsert(event: EventNode): void {
    this.remove(event.id);
    if (!event.is_archived) {
      return;
    }
    this.events.set(event.id, event);
    const kv = event.structured_kv;
    const title = typeof kv?.event === "string" ? kv.event.trim() : "";
    const anchor =
      typeof kv?.time_anchor === "string" ? kv.time_anchor.trim() : "";
    const keys = [
      ...strings(kv?.role),
      ...strings(kv?.location),
      ...([...title].length >= 2 ? [title] : []),
      ...(anchor.length >= 4 ? [anchor] : []),
    ];
    const searchable = [
      typeof event.summary === "string" ? event.summary : "",
      title,
      ...strings(kv?.logic),
      typeof kv?.causality === "string" ? kv.causality : "",
    ].join(" ");
    const tooLong =
      searchable.length + keys.join("").length > this.limits.maxDocumentChars;
    const text = tooLong ? new Set<string>() : grams(searchable);
    const metadata = tooLong
      ? new Set<string>()
      : new Set(keys.flatMap((key) => [...grams(key)]));
    const unsafe = keys.some(
      (key) => [...key].length < 2 || key.startsWith("/"),
    );
    if (
      tooLong ||
      this.links + text.size + metadata.size > this.limits.maxLinks
    ) {
      this.fallback.add(event.id);
      this.documents.set(event.id, {
        text: new Set(),
        metadata: new Set(),
        fallback: true,
      });
      return;
    }
    if (unsafe) {
      this.fallback.add(event.id);
    }
    for (const [tokens, map, copied] of [
      [text, this.text, this.copiedText],
      [metadata, this.metadata, this.copiedMetadata],
    ] as const) {
      for (const token of tokens) {
        this.writable(map, copied, token).add(event.id);
        this.links++;
      }
    }
    this.documents.set(event.id, { text, metadata, fallback: unsafe });
  }

  /** 写时复制受影响的 posting，旧的召回快照不会因增量更新而改变。 */
  withChanges(changes: { id: string; value?: EventNode }[]): KeywordIndex {
    const next = new KeywordIndex([], this.limits);
    next.events = new Map(this.events);
    next.documents = new Map(this.documents);
    next.text = new Map(this.text);
    next.metadata = new Map(this.metadata);
    next.fallback = new Set(this.fallback);
    next.links = this.links;
    changes.forEach((change) =>
      change.value ? next.upsert(change.value) : next.remove(change.id),
    );
    return next;
  }

  lookup(sources: KeywordSources): KeywordIndexLookup {
    const selected = new Set(this.fallback);
    for (const raw of Object.values(sources)) {
      if (!raw) {
        continue;
      }
      // 人物、地点和完整标题采用“查询包含记录字段”，因此使用原始查询的二字片段。
      for (const key of grams(raw)) {
        this.metadata.get(key)?.forEach((id) => selected.add(id));
      }
      // 摘要与主题采用“记录包含查询词”，对每个词的所有片段取交集。
      for (const term of extractRecallTerms(raw)) {
        const postings = [...grams(term)].map((key) => this.text.get(key));
        if (!postings.length || postings.some((ids) => !ids)) {
          continue;
        }
        postings.sort((a, b) => a!.size - b!.size);
        for (const id of postings[0]!) {
          if (postings.every((ids) => ids!.has(id))) {
            selected.add(id);
          }
        }
      }
    }
    return {
      events: [...selected].map((id) => this.events.get(id)!).filter(Boolean),
      total: this.events.size,
      fallbackCount: this.fallback.size,
    };
  }
}
