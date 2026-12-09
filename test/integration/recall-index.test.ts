import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDbForChat, importChatData } from "@/data/db";
import { syncService } from "@/data/sync/SyncService";
import type { EventNode } from "@/data/types/graph";
import {
  KeywordIndex,
  type KeywordSources,
} from "@/modules/rag/retrieval/KeywordIndex";
import { KeywordScorer } from "@/modules/rag/retrieval/KeywordScorer";
import { compareScoredEvents } from "@/modules/rag/retrieval/HybridScorer";
import { recallCorpusCache } from "@/modules/rag/retrieval/RecallCorpusCache";
import {
  BENCHMARK_QUERIES,
  createBenchmarkEvent,
} from "@/modules/rag/benchmark/RecallBenchmarkFixtures";

const sources = (current: string): KeywordSources => ({
  current,
  recent: "",
  background: "",
  enhanced: "",
});
function scored(
  events: EventNode[],
  input: KeywordSources,
  total = events.length,
) {
  const scorer = new KeywordScorer(
    input.current,
    input.recent,
    input.background,
    input.enhanced,
  );
  events.forEach((event) => scorer.observe(event));
  scorer.setDocumentCount(total);
  return events
    .map((event) => scorer.score(event))
    .filter((value): value is NonNullable<typeof value> => Boolean(value))
    .sort(compareScoredEvents);
}
function node(id: string, summary: string): EventNode {
  return {
    ...createBenchmarkEvent(100, 1000),
    id,
    summary,
    structured_kv: {
      event: "普通记录",
      role: [],
      location: [],
      logic: [],
      time_anchor: "",
      causality: "",
    },
  };
}

describe("倒排候选与原评分一致", () => {
  it("所有固定标注问题保持完整排名、分数和匹配理由，并减少稀有词候选", () => {
    const events = Array.from({ length: 1000 }, (_, index) =>
      createBenchmarkEvent(index, 1000),
    );
    const index = new KeywordIndex(events);
    for (const query of BENCHMARK_QUERIES) {
      const input = {
        current: query.current,
        recent: query.recent || "",
        background: query.background || "",
        enhanced: query.enhanced || "",
      };
      const selected = index.lookup(input);
      expect(
        scored(selected.events, input, selected.total),
        query.label,
      ).toEqual(scored(events, input));
    }
    expect(index.lookup(sources("红宝石胸针")).events.length).toBeLessThan(10);
  });
  it("保留正则、单字人物、英文词边界、跨字段短语和 Unicode 时间锚点", () => {
    const events = [
      node("regex", "普通记忆"),
      node("one", "普通记忆"),
      node("alice", "普通记忆"),
      node("malice", "普通记忆"),
      node("emoji", "普通记忆"),
      node("phrase", "普通记忆"),
    ];
    events[0].structured_kv.role = ["/Bobby|Robert/i"];
    events[1].structured_kv.role = ["王"];
    events[2].structured_kv.role = ["Alice"];
    events[3].structured_kv.role = ["Malice"];
    events[4].structured_kv.time_anchor = "🌞🌙";
    events[5].structured_kv.event = "alpha";
    events[5].structured_kv.logic = ["beta"];
    const index = new KeywordIndex(events);
    for (const query of [
      "Robert",
      "王",
      "Alice",
      "🌞🌙",
      "alpha beta",
      "the",
    ]) {
      const input = sources(query),
        selected = index.lookup(input);
      expect(scored(selected.events, input, selected.total)).toEqual(
        scored(events, input),
      );
    }
  });
  it("索引预算不足和长文档降级扫描，仍保持评分一致", () => {
    const events = [node("old", "旧钟楼约定"), node("new", "红宝石胸针")];
    for (const limits of [
      { maxLinks: 0, maxDocumentChars: 4096 },
      { maxLinks: 1000, maxDocumentChars: 2 },
    ]) {
      const selected = new KeywordIndex(events, limits).lookup(sources("胸针"));
      expect(selected.fallbackCount).toBe(2);
      expect(scored(selected.events, sources("胸针"), selected.total)).toEqual(
        scored(events, sources("胸针")),
      );
    }
  });
  it("增量修改、删除和取消归档不会污染旧快照", () => {
    const original = node("old", "红宝石胸针"),
      index = new KeywordIndex([original]);
    const modified = node("old", "蓝宝石手镯");
    const next = index.withChanges([
      { id: "old", value: modified },
      { id: "new", value: node("new", "银戒指") },
    ]);
    expect(next.lookup(sources("胸针")).events).toEqual([]);
    expect(next.lookup(sources("手镯")).events).toEqual([modified]);
    expect(index.lookup(sources("胸针")).events).toEqual([original]);
    const removed = next.withChanges([
      { id: "old" },
      { id: "new", value: { ...node("new", "银戒指"), is_archived: false } },
    ]);
    expect(removed.size).toBe(0);
    expect(next.size).toBe(2);
  });
});

const chatId = "test_incremental_index";
beforeEach(async () => {
  vi.restoreAllMocks();
  recallCorpusCache.invalidate();
  vi.mocked(window.SillyTavern.getContext).mockReturnValue({
    chatId,
    chat: [],
    extensionSettings: { engram: { syncConfig: { enabled: false } } },
  } as any);
  const db = getDbForChat(chatId);
  await db.events.clear();
  await db.entities.clear();
});
afterEach(() => vi.restoreAllMocks());

describe("记忆索引增量读取与安全兜底", () => {
  it('版本读取后、快照事务前的新提交必须完整重读，不能把部分数据当成新版本', async () => {
    const db = getDbForChat(chatId); await db.events.bulkPut([node('a', '红宝石胸针'), node('b', '银戒指')]);
    await recallCorpusCache.read(db); await db.events.put(node('a', '蓝宝石手镯'));
    const transaction = db.transaction.bind(db) as (...args: any[]) => Promise<any>;
    vi.spyOn(db, 'transaction').mockImplementationOnce((async (...args: any[]) => {
      await new Promise<void>((resolve, reject) => {
        const native = db.backendDB().transaction(['events', 'meta'], 'readwrite');
        native.objectStore('events').put(node('b', '水晶吊坠')); native.objectStore('meta').put({ key: 'syncRevision', value: 'newer-external' });
        native.oncomplete = () => resolve(); native.onerror = () => reject(native.error);
      });
      return transaction(...args);
    }) as any);
    const current = await recallCorpusCache.read(db);
    expect(current.update.mode).toBe('full'); expect(current.corpus.events.find(event => event.id === 'b')!.summary).toBe('水晶吊坠');
  });
  it('本地提交的通知遗漏时，连续版本日志仍覆盖全部修改', async () => {
    const db = getDbForChat(chatId); await db.events.bulkPut([node('a', '红宝石胸针'), node('b', '银戒指')]); await recallCorpusCache.read(db);
    vi.spyOn(recallCorpusCache as any, 'changed').mockImplementationOnce(() => {});
    await db.events.put(node('a', '蓝宝石手镯')); await db.events.put(node('b', '水晶吊坠'));
    const current = await recallCorpusCache.read(db); expect(current.update.mode).toBe('incremental');
    expect(current.corpus.events.map(event => event.summary)).toEqual(['蓝宝石手镯', '水晶吊坠']);
  });
  it('未收到通知的外部版本变化后再发生本地修改，不能遗漏外部变更', async () => {
    const db = getDbForChat(chatId);
    await db.events.bulkPut([node('a', '红宝石胸针'), node('b', '银戒指')]);
    const previous = (await recallCorpusCache.read(db)).corpus;
    recallCorpusCache.lookup(previous, sources('胸针'));
    await new Promise<void>((resolve, reject) => {
      const transaction = db.backendDB().transaction(['events', 'meta'], 'readwrite');
      transaction.objectStore('events').put(node('a', '蓝宝石手镯'));
      transaction.objectStore('meta').put({ key: 'syncRevision', value: 'external-change' });
      transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error);
    });
    await db.events.put(node('b', '水晶吊坠'));
    const current = await recallCorpusCache.read(db);
    expect(current.corpus.events.find(event => event.id === 'a')!.summary).toBe('蓝宝石手镯');
    expect(recallCorpusCache.lookup(current.corpus, sources('胸针')).events).toEqual([]);
  });
  it("单条修改、新增和删除只读取相关主键，旧快照仍可检索", async () => {
    const db = getDbForChat(chatId);
    await db.events.bulkPut([node("a", "红宝石胸针"), node("b", "银戒指")]);
    const old = (await recallCorpusCache.read(db)).corpus;
    recallCorpusCache.lookup(old, sources("胸针"));
    const fullRead = vi.spyOn(db.events, "toArray"),
      bulkRead = vi.spyOn(db.events, "bulkGet");
    await db.events.put(node("a", "蓝宝石手镯"));
    const changed = await recallCorpusCache.read(db);
    expect(changed.update.mode).toBe("incremental");
    expect(bulkRead).toHaveBeenCalledWith(["a"]);
    expect(fullRead).not.toHaveBeenCalled();
    expect(
      recallCorpusCache.lookup(changed.corpus, sources("胸针")).events,
    ).toEqual([]);
    expect(recallCorpusCache.lookup(old, sources("胸针")).events[0].id).toBe(
      "a",
    );
    await db.events.put(node("c", "水晶吊坠"));
    await db.events.delete("b");
    const next = await recallCorpusCache.read(db);
    expect(next.update.mode).toBe("incremental");
    expect(next.corpus.events.map((event) => event.id)).toEqual(["a", "c"]);
    expect(
      recallCorpusCache.lookup(next.corpus, sources("银戒指")).events,
    ).toEqual([]);
  });
  it("实体更名和关系修改增量更新，旧的名称索引保持独立", async () => {
    const db = getDbForChat(chatId);
    const entity = {
      id: "a",
      name: "Alice",
      type: "char" as const,
      aliases: ["Al"],
      profile: {},
      description: "",
      is_archived: true,
      last_updated_at: 1,
    };
    await db.entities.put(entity);
    const old = (await recallCorpusCache.read(db)).corpus;
    await db.entities.put({
      ...entity,
      name: "Alicia",
      aliases: ["Licia"],
      profile: { relations: [{ target: "Bob", type: "friend" }] },
    });
    const next = await recallCorpusCache.read(db);
    expect(next.update.mode).toBe("incremental");
    expect(next.corpus.entityRecall.match(sources("Alice"))).toEqual([]);
    expect(next.corpus.entityRecall.match(sources("Licia"))[0].id).toBe("a");
    expect(old.entityRecall.match(sources("Alice"))[0].id).toBe("a");
  });
  it("相同版本号导入和范围清空完整重建，不保留旧 posting", async () => {
    const db = getDbForChat(chatId);
    await db.events.put(node("old", "红宝石胸针"));
    await recallCorpusCache.read(db);
    const revision = (await db.meta.get("syncRevision"))!.value;
    vi.spyOn(syncService, "isImportingChat").mockReturnValue(true);
    await importChatData(db, {
      events: [node("new", "蓝宝石手镯")],
      entities: [],
      meta: { syncRevision: revision },
    });
    const next = await recallCorpusCache.read(db);
    expect(next.update.mode).toBe("full");
    expect(next.corpus.events.map((event) => event.id)).toEqual(["new"]);
    expect(
      recallCorpusCache.lookup(next.corpus, sources("胸针")).events,
    ).toEqual([]);
    await db.events.clear();
    expect(
      recallCorpusCache.lookup(
        (await recallCorpusCache.read(db)).corpus,
        sources("胸针"),
      ).total,
    ).toBe(0);
  });
  it("独立连接写入即使没有更新同步版本，也能刷新索引", async () => {
    const db = getDbForChat(chatId);
    await db.events.put(node("a", "红宝石胸针"));
    const other = new Dexie(db.name);
    await other.open();
    try {
      await recallCorpusCache.read(db);
      const revision = (await db.meta.get("syncRevision"))!.value;
      await other.table("events").put(node("a", "蓝宝石手镯"));
      const next = await recallCorpusCache.read(db);
      expect((await db.meta.get("syncRevision"))!.value).toBe(revision);
      expect(
        recallCorpusCache.lookup(next.corpus, sources("胸针")).events,
      ).toEqual([]);
      expect(
        recallCorpusCache.lookup(next.corpus, sources("手镯")).events[0].id,
      ).toBe("a");
    } finally {
      other.close();
    }
  });
  it("事务回滚不改变缓存；索引查询异常保留完整扫描", async () => {
    const db = getDbForChat(chatId);
    await db.events.put(node("a", "红宝石胸针"));
    const first = await recallCorpusCache.read(db);
    await expect(
      db.transaction("rw", db.events, async () => {
        await db.events.delete("a");
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    const next = await recallCorpusCache.read(db);
    expect(next.cacheHit).toBe(true);
    expect(next.corpus).toBe(first.corpus);
    recallCorpusCache.lookup(next.corpus, sources("胸针"));
    vi.spyOn(next.corpus.keywordIndex!, "lookup").mockImplementation(() => {
      throw new Error("index failure");
    });
    expect(recallCorpusCache.lookup(next.corpus, sources("胸针")).mode).toBe(
      "scan",
    );
    expect(
      recallCorpusCache.lookup(next.corpus, sources("胸针")).events[0].id,
    ).toBe("a");
  });
});
