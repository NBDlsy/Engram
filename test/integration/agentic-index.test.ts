import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { getDbForChat } from "@/data/db";
import type { EventNode } from "@/data/types/graph";
import { useMemoryStore } from "@/state/memoryStore";

const chatId = "test_agentic_time_anchor";

function eventNode(
  id: string,
  timeAnchor = "",
  archived = false,
  timestamp = 1,
): EventNode {
  return {
    id,
    summary: "已保存的事件内容",
    timestamp,
    level: 0,
    is_embedded: false,
    is_archived: archived,
    significance_score: 0.6,
    source_range: { start_index: 1, end_index: 2 },
    structured_kv: {
      time_anchor: timeAnchor,
      role: ["艾莉丝"],
      location: ["旧钟楼"],
      event: "记忆事件",
      logic: [],
      causality: "",
    },
  };
}

describe("Agentic 目录的事件时间锚点", () => {
  beforeEach(async () => {
    vi.mocked(window.SillyTavern.getContext).mockReturnValue({
      chatId,
      chat: [],
      characters: [],
    } as any);
    await useMemoryStore.getState().initChat();
    await getDbForChat(chatId).events.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("活跃和归档事件都传递已有时间，保留原有 ID 与重要性属性", async () => {
    await getDbForChat(chatId).events.bulkPut([
      eventNode("active", "星辉历302年10月5日 傍晚"),
      eventNode("archived", "星辉历302年10月6日 清晨", true, 2),
    ]);

    const index = await useMemoryStore.getState().getAgenticIndex();
    const activeSection = index
      .split("<active_memory>")[1]
      .split("</active_memory>")[0];
    const archivedSection = index
      .split("<archived_summary>")[1]
      .split("</archived_summary>")[0];
    expect(activeSection).toContain('id="active"');
    expect(activeSection).toContain('time_anchor="星辉历302年10月5日 傍晚"');
    expect(activeSection).toContain('score_status="0.60"');
    expect(archivedSection).toContain('id="archived"');
    expect(archivedSection).toContain('time_anchor="星辉历302年10月6日 清晨"');
  });

  it("旧记录缺失、空白或非字符串时间不会导致整个目录失效", async () => {
    const legacy = eventNode("legacy");
    delete (legacy.structured_kv as Partial<EventNode["structured_kv"]>)
      .time_anchor;
    const malformed = eventNode("malformed");
    malformed.structured_kv.time_anchor = 123 as unknown as string;
    await getDbForChat(chatId).events.bulkPut([
      legacy,
      eventNode("empty"),
      eventNode("whitespace", "   "),
      malformed,
    ]);

    const index = await useMemoryStore.getState().getAgenticIndex();
    expect(index.match(/<record /g)).toHaveLength(4);
    expect(index).not.toContain("time_anchor=");
    expect(index).toContain('id="legacy"');
    expect(index).toContain('id="malformed"');
  });

  it("时间参照中的引号和 XML 特殊字符被正确转义", async () => {
    await getDbForChat(chatId).events.put(
      eventNode("escaped", '约定后第1天（"旧钟楼" & <初见>）'),
    );

    const index = await useMemoryStore.getState().getAgenticIndex();
    expect(index).toContain(
      'time_anchor="约定后第1天（&quot;旧钟楼&quot; &amp; &lt;初见&gt;）"',
    );
    expect(index).not.toContain('time_anchor="约定后第1天（"旧钟楼"');
  });

  it("固定参照不随现实日期或数据库排列顺序重新起算", async () => {
    await getDbForChat(chatId).events.bulkPut([
      eventNode("day1", "旧钟楼约定后第1天 清晨", false, 20),
      eventNode("day2", "旧钟楼约定后第2天", true, 10),
    ]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
    const first = await useMemoryStore.getState().getAgenticIndex();
    vi.setSystemTime(new Date("2030-02-01T00:00:00Z"));
    const later = await useMemoryStore.getState().getAgenticIndex();

    expect(later).toBe(first);
    expect(later).toContain('time_anchor="旧钟楼约定后第1天 清晨"');
    expect(later).toContain('time_anchor="旧钟楼约定后第2天"');
  });
});
