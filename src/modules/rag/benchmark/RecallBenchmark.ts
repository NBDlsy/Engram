import Dexie from "dexie";
import manifest from "../../../../manifest.json";
import type { EventNode } from "@/data/types/graph";
import { KeywordScorer } from "@/modules/rag/retrieval/KeywordScorer";
import { KeywordIndex } from "@/modules/rag/retrieval/KeywordIndex";
import {
  compareScoredEvents,
  type ScoredEvent,
} from "@/modules/rag/retrieval/HybridScorer";
import {
  BENCHMARK_QUERIES,
  createBenchmarkEvent,
  RECALL_BENCHMARK_DATASET,
  type BenchmarkQuery,
} from "./RecallBenchmarkFixtures";

export interface BenchmarkOptions {
  count: 1000 | 10000;
  repetitions: number;
  topK: number;
  minScore: number;
}
export interface BenchmarkProgress {
  completed: number;
  total: number;
  label: string;
}
export interface BenchmarkQueryResult {
  id: string;
  label: string;
  query: string;
  expectedIds: string[];
  actualIds: string[];
  recall: number | null;
  top1: boolean | null;
  reciprocalRank: number | null;
  rejected: boolean | null;
  coldMs: number;
  warmMs: number[];
  candidateCount?: number;
}
export interface BenchmarkReport {
  version: 1;
  dataset: string;
  appVersion: string;
  engine?: "keyword-index-1" | "keyword-scan-1";
  createdAt: string;
  options: BenchmarkOptions;
  environment: { userAgent: string; cores: number | null; segmenter: boolean };
  timings: {
    generateMs: number;
    writeMs: number;
    readMs: number;
    coldMeanMs: number;
    warmMeanMs: number;
    warmP95Ms: number;
    totalMs: number;
    indexBuildMs?: number;
  };
  accuracy: { recallAtK: number; top1: number; mrr: number; rejection: number };
  dataBytes: number;
  heapBeforeBytes: number | null;
  heapAfterBytes: number | null;
  queries: BenchmarkQueryResult[];
}

export function queryMetrics(expectedIds: string[], actualIds: string[]) {
  if (!expectedIds.length) {
    return {
      recall: null,
      top1: null,
      reciprocalRank: null,
      rejected: actualIds.length === 0,
    };
  }
  const expected = new Set(expectedIds),
    actual = new Set(actualIds);
  const rank = actualIds.findIndex((id) => expected.has(id));
  return {
    recall: [...expected].filter((id) => actual.has(id)).length / expected.size,
    top1: expected.has(actualIds[0]),
    reciprocalRank: rank < 0 ? 0 : 1 / (rank + 1),
    rejected: null,
  };
}

export function comparableBenchmarks(
  a: BenchmarkReport,
  b: BenchmarkReport,
): boolean {
  return (
    a.version === b.version &&
    a.dataset === b.dataset &&
    a.environment.segmenter === b.environment.segmenter &&
    a.options.count === b.options.count &&
    a.options.repetitions === b.options.repetitions &&
    a.options.topK === b.options.topK &&
    a.options.minScore === b.options.minScore
  );
}

const mean = (values: number[]) =>
  values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
function heapBytes(): number | null {
  const value = (
    performance as Performance & { memory?: { usedJSHeapSize?: number } }
  ).memory?.usedJSHeapSize;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function check(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("测试已停止", "AbortError");
  }
}

/** 只访问独立临时库；不创建 ChatDatabase，不触发记忆同步、召回日志或模型调用。 */
export async function runRecallBenchmark(
  options: BenchmarkOptions,
  hooks: {
    signal?: AbortSignal;
    onProgress?: (progress: BenchmarkProgress) => void;
  } = {},
): Promise<BenchmarkReport> {
  if (
    ![1000, 10000].includes(options.count) ||
    !Number.isInteger(options.repetitions) ||
    options.repetitions < 1 ||
    options.repetitions > 5 ||
    !Number.isInteger(options.topK) ||
    options.topK < 1 ||
    options.topK > 50 ||
    !Number.isFinite(options.minScore) ||
    options.minScore < 0 ||
    options.minScore > 1
  ) {
    throw new Error(
      "测试参数无效：规模为千条或万条，重复次数 1–5，TopK 1–50，阈值 0–1。",
    );
  }
  check(hooks.signal);
  const started = performance.now(),
    heapBeforeBytes = heapBytes();
  const total = 4 + BENCHMARK_QUERIES.length * (1 + options.repetitions);
  let completed = 0,
    lastYield = started;
  const progress = (label: string) =>
    hooks.onProgress?.({ completed, total, label });
  const yieldIfNeeded = async (force = false) => {
    check(hooks.signal);
    if (force || performance.now() - lastYield >= 8) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      lastYield = performance.now();
      check(hooks.signal);
    }
  };
  const name = `EngramBenchmark_${globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;
  const db = new Dexie(name, { autoOpen: false });
  db.version(1).stores({ events: "id" });
  let deleted = false;
  const cleanup = async () => {
    if (deleted) {
      return;
    }
    await db.delete();
    deleted = true;
  };
  try {
    progress("生成隔离测试数据");
    const generated: EventNode[] = [];
    let generateMs = 0;
    for (let index = 0; index < options.count; index += 128) {
      const began = performance.now();
      for (let i = index; i < Math.min(index + 128, options.count); i++) {
        generated.push(createBenchmarkEvent(i, options.count));
      }
      generateMs += performance.now() - began;
      await yieldIfNeeded();
    }
    const dataBytes = new TextEncoder().encode(
      JSON.stringify(generated),
    ).byteLength;
    completed++;
    progress("写入临时数据库");
    await yieldIfNeeded(true);
    const writeStart = performance.now();
    await db.open();
    check(hooks.signal);
    await db.table<EventNode, string>("events").bulkAdd(generated);
    const writeMs = performance.now() - writeStart;
    generated.length = 0;
    check(hooks.signal);
    completed++;
    progress("读取临时数据库");
    await yieldIfNeeded(true);
    const readStart = performance.now();
    const events = await db.table<EventNode, string>("events").toArray();
    const readMs = performance.now() - readStart;
    // 查询只需要读出的快照，尽早释放临时数据库连接与磁盘数据。
    await cleanup();
    check(hooks.signal);
    completed++;

    progress("构建关键词倒排索引");
    await yieldIfNeeded(true);
    const retrievalIndex = new KeywordIndex();
    let indexBuildMs = 0;
    for (let offset = 0; offset < events.length; offset += 128) {
      const began = performance.now();
      for (let i = offset; i < Math.min(offset + 128, events.length); i++) {
        retrievalIndex.upsert(events[i]);
      }
      indexBuildMs += performance.now() - began;
      await yieldIfNeeded();
    }
    completed++;

    const scan = async (
      scorer: KeywordScorer,
      observe: boolean,
      selected: EventNode[],
    ): Promise<{ ms: number; ids: string[] }> => {
      let ms = 0;
      const candidates: ScoredEvent[] = [];
      for (let index = 0; index < selected.length; index += 128) {
        const began = performance.now();
        for (let i = index; i < Math.min(index + 128, selected.length); i++) {
          if (observe) {
            scorer.observe(selected[i]);
            continue;
          }
          const candidate = scorer.score(selected[i]);
          if (!candidate) {
            continue;
          }
          candidates.push(candidate);
          candidates.sort(compareScoredEvents);
          if (candidates.length > options.topK) {
            candidates.pop();
          }
        }
        ms += performance.now() - began;
        await yieldIfNeeded();
      }
      return {
        ms,
        ids: candidates
          .filter((item) => (item.keywordScore || 0) >= options.minScore)
          .map((item) => item.id),
      };
    };
    const queries: BenchmarkQueryResult[] = [];
    for (const query of BENCHMARK_QUERIES) {
      progress(`${query.label}：首次查询`);
      await yieldIfNeeded(true);
      const scorer = new KeywordScorer(
        query.current,
        query.recent,
        query.background,
        query.enhanced,
      );
      const empty = ![
        query.current,
        query.recent,
        query.background,
        query.enhanced,
      ].some((text) => text?.trim());
      const input = {
        current: query.current,
        recent: query.recent || "",
        background: query.background || "",
        enhanced: query.enhanced || "",
      };
      const lookup = () => {
        const began = performance.now(),
          result = retrievalIndex.lookup(input);
        return { ...result, ms: performance.now() - began };
      };
      const selected = empty
        ? { events: [], total: events.length, ms: 0 }
        : lookup();
      const stats = empty
        ? { ms: 0, ids: [] }
        : await scan(scorer, true, selected.events);
      scorer.setDocumentCount(selected.total);
      const cold = empty
        ? { ms: 0, ids: [] }
        : await scan(scorer, false, selected.events);
      completed++;
      const warmMs: number[] = [];
      for (let repeat = 0; repeat < options.repetitions; repeat++) {
        progress(
          `${query.label}：重复查询 ${repeat + 1}/${options.repetitions}`,
        );
        await yieldIfNeeded(true);
        const repeated = empty ? { events: [], ms: 0 } : lookup();
        const warm = empty
          ? { ms: 0, ids: [] }
          : await scan(scorer, false, repeated.events);
        warmMs.push(warm.ms + repeated.ms);
        completed++;
      }
      queries.push({
        id: query.id,
        label: query.label,
        query: queryText(query),
        expectedIds: [...query.expectedIds],
        actualIds: cold.ids,
        ...queryMetrics(query.expectedIds, cold.ids),
        coldMs: selected.ms + stats.ms + cold.ms,
        warmMs,
        candidateCount: selected.events.length,
      });
    }
    check(hooks.signal);
    const positive = queries.filter((query) => query.expectedIds.length),
      negative = queries.filter((query) => !query.expectedIds.length);
    const warmTimes = queries
      .flatMap((query) => query.warmMs)
      .sort((a, b) => a - b);
    const report: BenchmarkReport = {
      version: 1,
      dataset: RECALL_BENCHMARK_DATASET,
      appVersion: manifest.version,
      engine: "keyword-index-1",
      createdAt: new Date().toISOString(),
      options: { ...options },
      environment: {
        userAgent:
          typeof navigator === "undefined" ? "unknown" : navigator.userAgent,
        cores:
          typeof navigator === "undefined"
            ? null
            : navigator.hardwareConcurrency || null,
        segmenter: typeof Intl.Segmenter === "function",
      },
      timings: {
        generateMs,
        indexBuildMs,
        writeMs,
        readMs,
        coldMeanMs: mean(queries.map((query) => query.coldMs)),
        warmMeanMs: mean(warmTimes),
        warmP95Ms:
          warmTimes[Math.max(0, Math.ceil(warmTimes.length * 0.95) - 1)] || 0,
        totalMs: performance.now() - started,
      },
      accuracy: {
        recallAtK: mean(positive.map((query) => query.recall!)),
        top1: mean(positive.map((query) => Number(query.top1))),
        mrr: mean(positive.map((query) => query.reciprocalRank!)),
        rejection: mean(negative.map((query) => Number(query.rejected))),
      },
      dataBytes,
      heapBeforeBytes,
      heapAfterBytes: heapBytes(),
      queries,
    };
    progress("清理临时数据库");
    return report;
  } finally {
    await cleanup();
  }
}

function queryText(query: BenchmarkQuery): string {
  return [
    query.current,
    query.recent && `最近背景：${query.recent}`,
    query.background && `历史背景：${query.background}`,
  ]
    .filter(Boolean)
    .join("\n");
}
