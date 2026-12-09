import type { EventNode } from "@/data/types/graph";

export const RECALL_BENCHMARK_DATASET = "recall-keyword-1";

export interface BenchmarkQuery {
  id: string;
  label: string;
  current: string;
  recent?: string;
  background?: string;
  enhanced?: string;
  expectedIds: string[];
}

/** 固定问题与预先标注的答案，不根据检索结果生成期望值。 */
export const BENCHMARK_QUERIES: readonly BenchmarkQuery[] = [
  {
    id: "old",
    label: "较早的原始约定",
    current: "艾莉丝在旧钟楼答应归还怀表的约定",
    expectedIds: ["old-promise"],
  },
  {
    id: "done",
    label: "约定的兑现记录",
    current: "怀表归还完成",
    expectedIds: ["promise-done"],
  },
  {
    id: "item",
    label: "区分不同人物与物品",
    current: "莱昂在城堡的银戒指归还约定",
    expectedIds: ["silver-ring"],
  },
  {
    id: "name",
    label: "相似英文名字",
    current: "Alice 在 Clocktower 的调查",
    expectedIds: ["alice-investigation"],
  },
  {
    id: "title",
    label: "事件标题",
    current: "失踪账本",
    expectedIds: ["missing-ledger"],
  },
  {
    id: "cause",
    label: "因果信息",
    current: "洪水冲毁桥梁",
    expectedIds: ["flood-bridge"],
  },
  {
    id: "summary",
    label: "摘要中的具体物品",
    current: "红宝石胸针",
    expectedIds: ["ruby-brooch"],
  },
  {
    id: "time",
    label: "明确时间锚点",
    current: "2030-04-09 的钟楼会面",
    expectedIds: ["dated-meeting"],
  },
  {
    id: "priority",
    label: "本轮优先于最近背景",
    current: "银戒指归还约定",
    recent: "艾莉丝在旧钟楼归还怀表",
    expectedIds: ["silver-ring"],
  },
  {
    id: "background",
    label: "历史背景补充",
    current: "请继续说明",
    background: "秋季停战协议",
    expectedIds: ["autumn-truce"],
  },
  {
    id: "multi",
    label: "同时找到约定与兑现",
    current: "艾莉丝的怀表归还",
    expectedIds: ["old-promise", "promise-done"],
  },
  {
    id: "late",
    label: "较晚的独立事件",
    current: "冬季渡船停航",
    expectedIds: ["winter-ferry"],
  },
  {
    id: "unknown",
    label: "无关问题应为空",
    current: "空间曲率装置的量子参数",
    expectedIds: [],
  },
  { id: "empty", label: "空问题应为空", current: "", expectedIds: [] },
];

function event(
  id: string,
  summary: string,
  title: string,
  roles: string[] = [],
  locations: string[] = [],
  time = "",
  causality = "",
): EventNode {
  return {
    id,
    summary,
    timestamp: 0,
    level: 0,
    is_embedded: false,
    is_archived: true,
    significance_score: 0.5,
    source_range: { start_index: 1, end_index: 1 },
    structured_kv: {
      event: title,
      role: roles,
      location: locations,
      time_anchor: time,
      logic: [],
      causality,
    },
  };
}

const SEEDS = [
  () =>
    event(
      "old-promise",
      "艾莉丝在旧钟楼答应次日归还怀表，原约定尚未兑现。",
      "怀表归还约定",
      ["艾莉丝"],
      ["旧钟楼"],
    ),
  () =>
    event(
      "promise-done",
      "次日艾莉丝在旧钟楼归还了怀表，约定已经兑现。",
      "怀表归还完成",
      ["艾莉丝"],
      ["旧钟楼"],
    ),
  () =>
    event(
      "silver-ring",
      "莱昂在城堡答应归还银戒指。",
      "银戒指归还约定",
      ["莱昂"],
      ["城堡"],
    ),
  () =>
    event(
      "alice-investigation",
      "Alice 在 Clocktower 调查失窃案件。",
      "钟塔调查",
      ["Alice"],
      ["Clocktower"],
    ),
  () =>
    event(
      "alicia-investigation",
      "Alicia 在 Clocktower 调查另一件案件。",
      "钟塔巡查",
      ["Alicia"],
      ["Clocktower"],
    ),
  () =>
    event(
      "missing-ledger",
      "商人报告失踪账本，守卫开始搜寻。",
      "失踪账本",
      ["商人"],
      ["仓库"],
    ),
  () =>
    event(
      "flood-bridge",
      "边境临时封锁，旅人绕道而行。",
      "边境封锁",
      [],
      ["边境"],
      "",
      "洪水冲毁桥梁，因此边境封锁",
    ),
  () =>
    event(
      "ruby-brooch",
      "她把红宝石胸针藏进木柜，其他首饰仍放在桌上。",
      "私人物品整理",
    ),
  () =>
    event(
      "dated-meeting",
      "艾莉丝与莱昂在钟楼会面。",
      "钟楼会面",
      ["艾莉丝", "莱昂"],
      ["钟楼"],
      "2030-04-09",
    ),
  () =>
    event(
      "nearby-meeting",
      "艾莉丝与莱昂在钟楼讨论另一件事。",
      "钟楼讨论",
      ["艾莉丝", "莱昂"],
      ["钟楼"],
      "2030-04-08",
    ),
  () =>
    event(
      "autumn-truce",
      "双方签订秋季停战协议，并约定撤离边境。",
      "秋季停战协议",
    ),
  () =>
    event(
      "winter-ferry",
      "大雪封河，冬季渡船停航。",
      "冬季渡船停航",
      [],
      ["渡口"],
    ),
];

/** 合成数据仅用于隔离测试；干扰项含常见词、同人物不同事件及相似名字。 */
export function createBenchmarkEvent(index: number, count: number): EventNode {
  // 最后的目标放在最新位置，其余目标较早；不会只测最近的记忆。
  const seedIndex =
    index < SEEDS.length - 1
      ? index
      : index === count - 1
        ? SEEDS.length - 1
        : -1;
  const node =
    seedIndex >= 0
      ? SEEDS[seedIndex]()
      : event(
          `noise-${index}`,
          `第${index}号旅人在皇家大厅或集市处理日常事务，讨论帝国消息，随后回到驿站。`,
          ["采购补给", "整理行装", "守卫交班", "皇家消息"][index % 4],
          index % 17 === 0 ? ["艾莉丝"] : [`旅人${index % 80}`],
          ["集市", "驿站"],
        );
  node.timestamp = index + 1;
  node.source_range = { start_index: index + 1, end_index: index + 1 };
  return node;
}
