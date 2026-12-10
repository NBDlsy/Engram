import type { BenchmarkOptions, BenchmarkReport } from './RecallBenchmark';

export const BENCHMARK_OPTIONS_KEY = 'engram-recall-benchmark-options';
export const BENCHMARK_REPORT_KEY = 'engram-recall-benchmark-last-report';
export const DEFAULT_BENCHMARK_OPTIONS: BenchmarkOptions = { count: 1000, repetitions: 3, topK: 10, minScore: 0.3 };

export function isBenchmarkOptions(value: unknown): value is BenchmarkOptions {
    if (!value || typeof value !== 'object') {return false;}
    const options = value as BenchmarkOptions;
    return [1000, 10000].includes(options.count) && Number.isInteger(options.repetitions)
        && options.repetitions >= 1 && options.repetitions <= 5 && Number.isInteger(options.topK)
        && options.topK >= 1 && options.topK <= 50 && Number.isFinite(options.minScore)
        && options.minScore >= 0 && options.minScore <= 1;
}

export function isBenchmarkReport(value: unknown): value is BenchmarkReport {
    if (!value || typeof value !== 'object') {return false;}
    const report = value as BenchmarkReport;
    const nonnegative = (number: unknown) => typeof number === 'number' && Number.isFinite(number) && number >= 0;
    return report.version === 1 && typeof report.dataset === 'string' && typeof report.appVersion === 'string'
        && typeof report.createdAt === 'string' && Number.isFinite(Date.parse(report.createdAt))
        && isBenchmarkOptions(report.options) && typeof report.environment?.segmenter === 'boolean'
        && !!report.timings && ['generateMs', 'writeMs', 'readMs', 'coldMeanMs', 'warmMeanMs', 'warmP95Ms', 'totalMs']
            .every(key => nonnegative(report.timings[key as keyof typeof report.timings]))
        && (report.timings.indexBuildMs === undefined || nonnegative(report.timings.indexBuildMs))
        && !!report.accuracy && ['recallAtK', 'top1', 'mrr', 'rejection']
            .every(key => nonnegative(report.accuracy[key as keyof typeof report.accuracy]))
        && nonnegative(report.dataBytes) && Array.isArray(report.queries) && report.queries.every(query =>
            query && typeof query.id === 'string' && typeof query.label === 'string' && typeof query.query === 'string'
            && Array.isArray(query.expectedIds) && query.expectedIds.every(id => typeof id === 'string')
            && Array.isArray(query.actualIds) && query.actualIds.every(id => typeof id === 'string')
            && nonnegative(query.coldMs) && Array.isArray(query.warmMs) && query.warmMs.every(nonnegative)
            && (query.recall === null || nonnegative(query.recall))
            && (query.reciprocalRank === null || nonnegative(query.reciprocalRank))
            && (query.top1 === null || typeof query.top1 === 'boolean')
            && (query.rejected === null || typeof query.rejected === 'boolean'));
}

export function readBenchmarkReport(key = BENCHMARK_REPORT_KEY): BenchmarkReport | null {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(key) || 'null');
        return isBenchmarkReport(value) ? value : null;
    } catch {return null;}
}

export function readBenchmarkOptions(): BenchmarkOptions {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(BENCHMARK_OPTIONS_KEY) || 'null');
        return isBenchmarkOptions(value) ? value : { ...DEFAULT_BENCHMARK_OPTIONS };
    } catch {return { ...DEFAULT_BENCHMARK_OPTIONS };}
}

export function saveBenchmarkOptions(options: BenchmarkOptions): boolean {
    if (!isBenchmarkOptions(options)) {return false;}
    try {localStorage.setItem(BENCHMARK_OPTIONS_KEY, JSON.stringify(options)); return true;}
    catch {return false;}
}

export function saveBenchmarkReport(report: BenchmarkReport): boolean {
    if (!isBenchmarkReport(report)) {return false;}
    try {localStorage.setItem(BENCHMARK_REPORT_KEY, JSON.stringify(report)); return true;}
    catch {return false;}
}
