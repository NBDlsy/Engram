import Dexie from "dexie";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  comparableBenchmarks,
  queryMetrics,
  runRecallBenchmark,
  type BenchmarkOptions,
} from "@/modules/rag/benchmark/RecallBenchmark";
import {
  BENCHMARK_QUERIES,
  createBenchmarkEvent,
} from "@/modules/rag/benchmark/RecallBenchmarkFixtures";

const options: BenchmarkOptions = {
  count: 1000,
  repetitions: 1,
  topK: 10,
  minScore: 0.3,
};
afterEach(() => vi.restoreAllMocks());

describe("独立召回基准测试", () => {
  it("找回率按所有期望记忆计算，并准确区分漏召回、排名和无关问题", () => {
    expect(queryMetrics(["original", "done"], ["noise", "done"])).toEqual({
      recall: 0.5,
      top1: false,
      reciprocalRank: 0.5,
      rejected: null,
    });
    expect(queryMetrics(["original"], [])).toEqual({
      recall: 0,
      top1: false,
      reciprocalRank: 0,
      rejected: null,
    });
    expect(queryMetrics([], [])).toEqual({
      recall: null,
      top1: null,
      reciprocalRank: null,
      rejected: true,
    });
    expect(queryMetrics([], ["noise"]).rejected).toBe(false);
  });

  it("千条、万条固定数据都包含完整标注目标和较早、较晚事件", () => {
    const expected = new Set(
      BENCHMARK_QUERIES.flatMap((query) => query.expectedIds),
    );
    for (const count of [1000, 10000]) {
      const data = Array.from({ length: count }, (_, index) =>
        createBenchmarkEvent(index, count),
      );
      const ids = new Set(data.map((event) => event.id));
      expect(ids.size).toBe(count);
      expect([...expected].every((id) => ids.has(id))).toBe(true);
      expect(data[0].id).toBe("old-promise");
      expect(data.at(-1)?.id).toBe("winter-ferry");
      expect(createBenchmarkEvent(100, count)).toEqual(
        createBenchmarkEvent(100, count),
      );
    }
  });

  it("完成千条实测，保留已有库且不调用网络，结果可跨版本比较", async () => {
    const existing = new Dexie("Engram_benchmark_preserve_test");
    existing.version(1).stores({ events: "id", meta: "key" });
    try {
      await existing
        .table("events")
        .put({ id: "keep", summary: "用户已有记忆" });
      await existing
        .table("meta")
        .put({ key: "syncRevision", value: "unchanged" });
      const before = await Dexie.getDatabaseNames();
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("基准测试不得请求网络"));
      const report = await runRecallBenchmark(options);
      expect(report.queries.length).toBe(BENCHMARK_QUERIES.length);
      expect(report.accuracy.recallAtK).toBeGreaterThan(0.8);
      expect(report.accuracy.rejection).toBe(1);
      expect(
        report.queries.find((query) => query.id === "multi")?.actualIds,
      ).toEqual(expect.arrayContaining(["old-promise", "promise-done"]));
      expect(
        report.queries.find((query) => query.id === "name")?.actualIds[0],
      ).toBe("alice-investigation");
      expect(
        Object.values(report.timings).every(
          (value) => Number.isFinite(value) && value >= 0,
        ),
      ).toBe(true);
      expect(report.dataBytes).toBeGreaterThan(0);
      expect(await existing.table("events").toArray()).toEqual([
        { id: "keep", summary: "用户已有记忆" },
      ]);
      expect(await existing.table("meta").get("syncRevision")).toEqual({
        key: "syncRevision",
        value: "unchanged",
      });
      expect((await Dexie.getDatabaseNames()).sort()).toEqual(before.sort());
      expect(fetch).not.toHaveBeenCalled();
      expect(
        comparableBenchmarks(report, { ...report, appVersion: "future" }),
      ).toBe(true);
      expect(
        comparableBenchmarks(report, {
          ...report,
          options: { ...options, count: 10000 },
        }),
      ).toBe(false);
      expect(
        comparableBenchmarks(report, {
          ...report,
          environment: {
            ...report.environment,
            segmenter: !report.environment.segmenter,
          },
        }),
      ).toBe(false);
    } finally {
      existing.close();
      await Dexie.delete(existing.name);
    }
  }, 30000);

  it("万条实测返回有效指标并清理临时数据库", async () => {
    const before = await Dexie.getDatabaseNames();
    const report = await runRecallBenchmark({ ...options, count: 10000 });
    expect(report.options.count).toBe(10000);
    expect(report.engine).toBe("keyword-index-1");
    expect(report.timings.indexBuildMs).toBeGreaterThan(0);
    expect(
      report.queries.find((query) => query.id === "summary")!.candidateCount,
    ).toBeLessThan(100);
    expect(report.accuracy.recallAtK).toBeGreaterThan(0.8);
    expect(report.accuracy.rejection).toBe(1);
    expect(report.timings.warmP95Ms).toBeGreaterThan(0);
    expect((await Dexie.getDatabaseNames()).sort()).toEqual(before.sort());
  }, 60000);

  it("停止已写入的测试会清理临时库，不返回不完整报告", async () => {
    const before = await Dexie.getDatabaseNames(),
      controller = new AbortController();
    await expect(
      runRecallBenchmark(options, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (progress.label === "读取临时数据库") {
            controller.abort();
          }
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect((await Dexie.getDatabaseNames()).sort()).toEqual(before.sort());
  });

  it("已停止或参数无效时不会创建数据库", async () => {
    const before = await Dexie.getDatabaseNames(),
      controller = new AbortController();
    controller.abort();
    await expect(
      runRecallBenchmark(options, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(runRecallBenchmark({ ...options, topK: 0 })).rejects.toThrow(
      "测试参数无效",
    );
    expect((await Dexie.getDatabaseNames()).sort()).toEqual(before.sort());
  });
  it("查询期间停止会终止计算，临时数据库已提前释放", async () => {
    const before = await Dexie.getDatabaseNames(),
      controller = new AbortController();
    await expect(
      runRecallBenchmark(options, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (progress.label.includes("首次查询")) {
            controller.abort();
          }
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect((await Dexie.getDatabaseNames()).sort()).toEqual(before.sort());
  });
});
