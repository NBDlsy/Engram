import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BenchmarkReport } from '@/modules/rag/benchmark/RecallBenchmark';
import { BENCHMARK_OPTIONS_KEY, BENCHMARK_REPORT_KEY, DEFAULT_BENCHMARK_OPTIONS,
    readBenchmarkOptions, readBenchmarkReport, saveBenchmarkOptions, saveBenchmarkReport } from '@/modules/rag/benchmark/RecallBenchmarkStorage';

const report = (version: string): BenchmarkReport => ({ version: 1, dataset: 'fixed', appVersion: version,
    createdAt: '2026-12-10T12:00:00Z', options: { ...DEFAULT_BENCHMARK_OPTIONS },
    environment: { userAgent: 'test', cores: 1, segmenter: false },
    timings: { generateMs: 1, writeMs: 2, readMs: 3, coldMeanMs: 4, warmMeanMs: 5, warmP95Ms: 6, totalMs: 7 },
    accuracy: { recallAtK: 1, top1: 1, mrr: 1, rejection: 1 }, dataBytes: 10, heapBeforeBytes: null, heapAfterBytes: null,
    queries: [{ id: 'query', label: '问题', query: '查询', expectedIds: ['event'], actualIds: ['event'], recall: 1,
        top1: true, reciprocalRank: 1, rejected: null, coldMs: 1, warmMs: [1] }],
});
let data: Map<string, string>;
let storage: Storage;
beforeEach(() => {
    data = new Map();
    storage = { getItem: vi.fn(key => data.get(key) ?? null), setItem: vi.fn((key, value) => {data.set(key, value);}),
        removeItem: vi.fn(key => {data.delete(key);}), clear: vi.fn(() => data.clear()), key: vi.fn(), length: 0 };
    vi.stubGlobal('localStorage', storage);
});
afterEach(() => {vi.unstubAllGlobals();});

describe('基准测试参数及最近报告', () => {
    it('参数跨页面恢复，缺失或无效参数采用默认值', () => {
        expect(readBenchmarkOptions()).toEqual(DEFAULT_BENCHMARK_OPTIONS);
        const options = { count: 10000 as const, repetitions: 2, topK: 7, minScore: 0.25 };
        expect(saveBenchmarkOptions(options)).toBe(true);
        expect(readBenchmarkOptions()).toEqual(options);
        data.set(BENCHMARK_OPTIONS_KEY, '{bad');
        expect(readBenchmarkOptions()).toEqual(DEFAULT_BENCHMARK_OPTIONS);
        data.set(BENCHMARK_OPTIONS_KEY, JSON.stringify({ ...options, topK: -1 }));
        expect(readBenchmarkOptions()).toEqual(DEFAULT_BENCHMARK_OPTIONS);
    });
    it('仅保留最新成功报告，对比基线独立保留并兼容旧引擎报告', () => {
        const old = report('old'), next = report('new');
        data.set('engram-recall-benchmark-baseline', JSON.stringify(old));
        expect(saveBenchmarkReport(old)).toBe(true);
        expect(saveBenchmarkReport(next)).toBe(true);
        expect(readBenchmarkReport()).toEqual(next);
        expect(readBenchmarkReport('engram-recall-benchmark-baseline')).toEqual(old);
        expect(data.has(BENCHMARK_REPORT_KEY)).toBe(true);
    });
    it('无效报告和存储失败不覆盖上次成功报告', () => {
        const original = report('original');
        saveBenchmarkReport(original);
        expect(saveBenchmarkReport({ ...report('bad'), queries: undefined } as any)).toBe(false);
        vi.mocked(storage.setItem).mockImplementationOnce(() => {throw new Error('quota');});
        expect(saveBenchmarkReport(report('failed'))).toBe(false);
        expect(readBenchmarkReport()).toEqual(original);
    });
    it('损坏或缺失的报告字段不会进入视图，存储不可用时正常回退', () => {
        data.set(BENCHMARK_REPORT_KEY, JSON.stringify({ ...report('bad'), queries: [{ id: 'only-id' }] }));
        expect(readBenchmarkReport()).toBeNull();
        vi.mocked(storage.getItem).mockImplementation(() => {throw new Error('unavailable');});
        expect(readBenchmarkReport()).toBeNull();
        expect(readBenchmarkOptions()).toEqual(DEFAULT_BENCHMARK_OPTIONS);
    });
});
