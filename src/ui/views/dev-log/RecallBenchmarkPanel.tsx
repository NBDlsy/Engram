import React, { useLayoutEffect, useRef, useState } from "react";
import { Download, Play, Square, Target } from "lucide-react";
import { ModernButton } from "@/ui/components/core/Button";
import { Switch } from "@/ui/components/core/Switch";
import {
  comparableBenchmarks,
  type BenchmarkOptions,
  type BenchmarkProgress,
  type BenchmarkReport,
} from "@/modules/rag/benchmark/RecallBenchmark";

const ENABLED_KEY = "engram-recall-benchmark-enabled";
const BASELINE_KEY = "engram-recall-benchmark-baseline";
const ms = (value: number) => `${value.toFixed(2)} ms`;
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
const mb = (value: number) => `${(value / 1024 / 1024).toFixed(2)} MB`;

function readEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) === "true";
  } catch {
    return false;
  }
}
function readBaseline(): BenchmarkReport | null {
  try {
    const value = JSON.parse(localStorage.getItem(BASELINE_KEY) || "null");
    if (
      value?.version !== 1 ||
      typeof value.dataset !== "string" ||
      typeof value.appVersion !== "string" ||
      typeof value.createdAt !== "string" ||
      ![1000, 10000].includes(value.options?.count) ||
      ![1, 2, 3, 4, 5].includes(value.options?.repetitions) ||
      !Number.isInteger(value.options?.topK) ||
      value.options.topK < 1 ||
      value.options.topK > 50 ||
      typeof value.environment?.segmenter !== "boolean" ||
      !value.timings ||
      !value.accuracy
    ) {
      return null;
    }
    const fields = [
      value.options.minScore,
      ...[
        "generateMs",
        "writeMs",
        "readMs",
        "coldMeanMs",
        "warmMeanMs",
        "warmP95Ms",
        "totalMs",
      ].map((key) => value.timings[key]),
      ...["recallAtK", "top1", "mrr", "rejection"].map(
        (key) => value.accuracy[key],
      ),
    ];
    return fields.every(
      (item) => typeof item === "number" && Number.isFinite(item) && item >= 0,
    ) && value.options.minScore <= 1
      ? (value as BenchmarkReport)
      : null;
  } catch {
    return null;
  }
}

export const RecallBenchmarkPanel: React.FC = () => {
  const [enabled, setEnabled] = useState(readEnabled);
  const [options, setOptions] = useState<BenchmarkOptions>({
    count: 1000,
    repetitions: 3,
    topK: 10,
    minScore: 0.3,
  });
  const [report, setReport] = useState<BenchmarkReport | null>(null);
  const [baseline, setBaseline] = useState(readBaseline);
  const [progress, setProgress] = useState<BenchmarkProgress | null>(null);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState("");
  const taskRef = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      taskRef.current?.abort();
      taskRef.current = null;
    },
    [],
  );

  const toggle = (next: boolean) => {
    setEnabled(next);
    if (!next) {
      taskRef.current?.abort();
      setReport(null);
      setProgress(null);
    }
    try {
      localStorage.setItem(ENABLED_KEY, String(next));
      setMessage("");
    } catch {
      setMessage("浏览器无法保存开关，本次选择仅在当前页面有效。");
    }
  };
  const start = async () => {
    if (!enabled || taskRef.current) {
      return;
    }
    const task = new AbortController();
    taskRef.current = task;
    setRunning(true);
    setReport(null);
    setMessage("");
    setProgress({ completed: 0, total: 1, label: "准备测试" });
    try {
      const { runRecallBenchmark } =
        await import("@/modules/rag/benchmark/RecallBenchmark");
      const result = await runRecallBenchmark(options, {
        signal: task.signal,
        onProgress: (value) => {
          if (taskRef.current === task && !task.signal.aborted) {
            setProgress(value);
          }
        },
      });
      if (taskRef.current === task && !task.signal.aborted) {
        setReport(result);
        setMessage("测试完成，临时数据已清理。");
      }
    } catch (error) {
      if (taskRef.current === task) {
        setMessage(
          error instanceof Error && error.name === "AbortError"
            ? "测试已停止，临时数据已清理。"
            : `测试失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      if (taskRef.current === task) {
        taskRef.current = null;
        setRunning(false);
        setProgress(null);
      }
    }
  };
  const saveBaseline = () => {
    if (!report) {
      return;
    }
    try {
      localStorage.setItem(BASELINE_KEY, JSON.stringify(report));
      setBaseline(report);
      setMessage("已保存为当前浏览器的对比基线。");
    } catch {
      setMessage("浏览器无法保存基线，可以导出 JSON 留存。");
    }
  };
  const exportReport = () => {
    if (!report) {
      return;
    }
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `engram-recall-benchmark-${report.options.count}-${report.createdAt.replace(/[:.]/g, "-")}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const comparable = Boolean(
    report && baseline && comparableBenchmarks(report, baseline),
  );
  const measurements = report
    ? [
        ...(report.timings.indexBuildMs === undefined
          ? []
          : [
              {
                label: "倒排索引构建耗时",
                value: report.timings.indexBuildMs,
                previous: baseline?.timings.indexBuildMs,
                format: ms,
              },
            ]),
        {
          label: "首次查询平均耗时",
          value: report.timings.coldMeanMs,
          previous: baseline?.timings.coldMeanMs,
          format: ms,
        },
        {
          label: "重复查询平均耗时",
          value: report.timings.warmMeanMs,
          previous: baseline?.timings.warmMeanMs,
          format: ms,
        },
        {
          label: "重复查询 P95 耗时",
          value: report.timings.warmP95Ms,
          previous: baseline?.timings.warmP95Ms,
          format: ms,
        },
        {
          label: `应召回记忆找回率 Recall@${report.options.topK}`,
          value: report.accuracy.recallAtK,
          previous: baseline?.accuracy.recallAtK,
          format: percent,
        },
        {
          label: "首位命中率",
          value: report.accuracy.top1,
          previous: baseline?.accuracy.top1,
          format: percent,
        },
        {
          label: "平均倒数排名 MRR",
          value: report.accuracy.mrr,
          previous: baseline?.accuracy.mrr,
          format: (value: number) => value.toFixed(3),
        },
        {
          label: "无关及空问题正确拒绝率",
          value: report.accuracy.rejection,
          previous: baseline?.accuracy.rejection,
          format: percent,
        },
      ]
    : [];

  return (
    <div
      className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden custom-scrollbar py-4 space-y-5"
      data-testid="recall-benchmark-panel"
    >
      <div className="flex items-center justify-between gap-3 border-b border-border pb-4">
        <div className="min-w-0">
          <label
            htmlFor="engram-recall-benchmark-toggle"
            className="text-sm font-medium"
          >
            启用本地基准测试
          </label>
          <p className="text-xs text-muted-foreground mt-2">
            开关仅保存在当前浏览器，默认关闭。启用后手动开始；关闭或离开此页会停止当前测试。
          </p>
        </div>
        <Switch
          id="engram-recall-benchmark-toggle"
          checked={enabled}
          onChange={toggle}
        />
      </div>
      <p className="text-sm text-muted-foreground">
        使用固定合成记忆和标注问题，测试本地关键词召回的性能与准确率。测试在当前浏览器运行，使用独立临时数据，不调用模型
        API，也不修改聊天记忆。
      </p>
      {!enabled ? (
        <p
          className="text-sm text-muted-foreground py-6"
          data-testid="recall-benchmark-disabled"
        >
          测试已关闭，不生成测试数据或执行测试任务。
        </p>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="text-xs text-muted-foreground space-y-2">
              记忆规模
              <select
                aria-label="测试记忆规模"
                className="block w-full min-w-0 bg-background border border-border rounded p-2 text-sm text-foreground"
                value={options.count}
                disabled={running}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    count: Number(event.target.value) as 1000 | 10000,
                  })
                }
              >
                <option value={1000}>千条（1,000 条）</option>
                <option value={10000}>万条（10,000 条）</option>
              </select>
            </label>
            <label className="text-xs text-muted-foreground space-y-2">
              每个问题重复查询次数
              <select
                aria-label="重复查询次数"
                className="block w-full min-w-0 bg-background border border-border rounded p-2 text-sm text-foreground"
                value={options.repetitions}
                disabled={running}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    repetitions: Number(event.target.value),
                  })
                }
              >
                {[1, 2, 3, 4, 5].map((value) => (
                  <option key={value} value={value}>
                    {value} 次
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-muted-foreground space-y-2">
              候选 TopK
              <input
                aria-label="测试 TopK"
                type="number"
                min={1}
                max={50}
                className="block w-full min-w-0 bg-background border border-border rounded p-2 text-sm text-foreground"
                value={options.topK}
                disabled={running}
                onChange={(event) =>
                  setOptions({ ...options, topK: Number(event.target.value) })
                }
              />
            </label>
            <label className="text-xs text-muted-foreground space-y-2">
              相关性阈值
              <input
                aria-label="测试相关性阈值"
                type="number"
                min={0}
                max={1}
                step={0.05}
                className="block w-full min-w-0 bg-background border border-border rounded p-2 text-sm text-foreground"
                value={options.minScore}
                disabled={running}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    minScore: Number(event.target.value),
                  })
                }
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <ModernButton
              label="开始基准测试"
              icon={Play}
              size="sm"
              primary
              disabled={running}
              onClick={() => void start()}
            />
            {running && (
              <ModernButton
                label="停止测试"
                icon={Square}
                size="sm"
                onClick={() => taskRef.current?.abort()}
              />
            )}
            {report && (
              <>
                <ModernButton
                  label="设为对比基线"
                  icon={Target}
                  size="sm"
                  onClick={saveBaseline}
                />
                <ModernButton
                  label="导出测试结果"
                  icon={Download}
                  size="sm"
                  onClick={exportReport}
                />
              </>
            )}
          </div>
        </>
      )}
      {progress && (
        <div
          aria-live="polite"
          className="space-y-2 text-xs text-muted-foreground"
        >
          <p>
            {progress.label}（{progress.completed}/{progress.total}）
          </p>
          <progress
            aria-label="基准测试进度"
            className="w-full"
            value={progress.completed}
            max={progress.total}
          />
        </div>
      )}
      {message && (
        <p role="status" className="text-sm break-words">
          {message}
        </p>
      )}
      {enabled && report && (
        <div className="space-y-4" data-testid="recall-benchmark-result">
          <p className="text-xs text-muted-foreground break-words">
            {report.options.count.toLocaleString()} 条记忆 ·{" "}
            {report.queries.length} 个标注问题 · 数据集 {report.dataset} ·
            Engram {report.appVersion}
          </p>
          {baseline && (
            <p className="text-xs text-muted-foreground">
              {comparable
                ? `对比已保存基线（Engram ${baseline.appVersion}，${baseline.engine === "keyword-index-1" ? "倒排索引" : "完整扫描"}）。耗时越低越好，准确率越高越好；请在同一设备、相近负载下比较。`
                : "已保存的基线与本次规模、参数或分词方式不同，暂不进行数值对比。"}
            </p>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-border">
                  <th className="py-2 pr-3">指标</th>
                  <th className="py-2 pr-3">本次</th>
                  {comparable && <th className="py-2">基线</th>}
                </tr>
              </thead>
              <tbody>
                {measurements.map((item) => (
                  <tr key={item.label} className="border-b border-border/30">
                    <td className="py-2 pr-3">{item.label}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {item.format(item.value)}
                    </td>
                    {comparable && (
                      <td className="py-2 whitespace-nowrap">
                        {item.previous === undefined
                          ? "—"
                          : item.format(item.previous)}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            数据生成 {ms(report.timings.generateMs)} · 临时库写入{" "}
            {ms(report.timings.writeMs)} · 读取 {ms(report.timings.readMs)} ·
            测试数据 {mb(report.dataBytes)} · 全程{" "}
            {(report.timings.totalMs / 1000).toFixed(2)}{" "}
            秒。查询耗时排除主动让出界面的等待时间；首次查询包含词频统计，重复查询复用该统计。
          </p>
          <p className="text-xs text-muted-foreground">
            {report.heapAfterBytes === null
              ? "当前浏览器未提供内存读数。"
              : `浏览器已用 JS 堆：测试前 ${report.heapBeforeBytes === null ? "未知" : mb(report.heapBeforeBytes)}，测试后 ${mb(report.heapAfterBytes)}。这是参考值，包含页面其他内容，并非测试峰值。`}
          </p>
          <details className="text-xs">
            <summary className="cursor-pointer py-2">
              查看逐问题召回结果
            </summary>
            <div className="space-y-3 pt-2">
              {report.queries.map((query) => (
                <div
                  key={query.id}
                  className="border-b border-border/30 pb-3 break-words"
                >
                  <p className="font-medium">
                    {query.label} ·{" "}
                    {query.recall === null
                      ? query.rejected
                        ? "正确返回空结果"
                        : "误召回"
                      : `找回率 ${percent(query.recall)}`}
                  </p>
                  <p className="text-muted-foreground mt-1 whitespace-pre-wrap">
                    {query.query || "（空问题）"}
                  </p>
                  <p className="mt-1">
                    {query.candidateCount !== undefined &&
                      `评分候选：${query.candidateCount}；`}
                    应召回：{query.expectedIds.join("、") || "无"}；实际：
                    {query.actualIds.join("、") || "无"}
                  </p>
                </div>
              ))}
            </div>
          </details>
          <p className="text-xs text-muted-foreground">
            本结果衡量固定数据上的关键词候选排序，真实聊天、实体联想及 Agentic
            模型效果需结合实际使用判断。
          </p>
        </div>
      )}
    </div>
  );
};
