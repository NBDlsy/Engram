import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDbForChat } from "@/data/db";
import { getEventSource } from "@/data/EventIdentity";
import { ChatHistoryHelper } from "@/integrations/tavern/chat/chatHistory";
import { createBenchmarkEvent } from "@/modules/rag/benchmark/RecallBenchmarkFixtures";
import { regexProcessor } from "@/modules/workflow/steps/processing/RegexProcessor";
import type { EntityNode } from "@/data/types/graph";
import {
  deriveStoryState,
  formatStoryClock,
  type StoryMessage,
  type StoryState,
} from "@/modules/memory/StoryContext";
import { storyContextService } from "@/modules/memory/StoryContextService";
import { recallCorpusCache } from "@/modules/rag/retrieval/RecallCorpusCache";

const chatId = "test_story_incremental";
const entities: EntityNode[] = [
  {
    id: "alice",
    name: "艾莉丝",
    type: "char",
    aliases: [],
    profile: {},
    description: "",
    is_archived: true,
    last_updated_at: 1,
  },
];
let tavern: any;
const originalRules = regexProcessor.getRules();
afterEach(() => {
  regexProcessor.setRules(originalRules);
  delete (window.TavernHelper as any)?.formatAsTavernRegexedString;
});
const source = (): StoryMessage[] =>
  tavern.chat.map((message: any, index: number) => ({
    floor: index + 1,
    text: message.mes,
    name: message.name,
    isUser: Boolean(message.is_user),
    isSystem: Boolean(message.is_system),
  }));
function facts(state: StoryState) {
  return {
    throughFloor: state.throughFloor,
    clock: state.clock,
    scene: state.scene,
    obligations: state.obligations,
    transitions: state.transitions,
  };
}
function initial(count = 64) {
  tavern.chat = Array.from({ length: count }, (_, index) => ({
    mes:
      index === 0
        ? "时间：2028年2月28日。艾莉丝说：我答应明天归还怀表。"
        : "队伍整理行装，继续交谈。",
    name: "艾莉丝",
    is_user: false,
  }));
}
function append(text: string) {
  tavern.chat.push({ mes: text, name: "艾莉丝", is_user: false });
}

beforeEach(async () => {
  vi.restoreAllMocks();
  storyContextService.clear();
  recallCorpusCache.invalidate();
  tavern = {
    chatId,
    chat: [],
    extensionSettings: {
      engram: {
        apiSettings: { recallConfig: { storyContext: { enabled: true } } },
      },
    },
  };
  vi.mocked(window.SillyTavern.getContext).mockReturnValue(tavern);
  const db = getDbForChat(chatId);
  await db.events.clear();
  await db.entities.clear();
  await db.meta.clear();
  await db.entities.bulkPut(entities);
});

describe("剧情状态检查点与完整重放一致", () => {
  it("新增消息只处理新增部分，编辑和换回复不保留旧兑现状态", async () => {
    initial();
    await storyContextService.refresh();
    append("次日，艾莉丝已经归还了怀表。");
    const added = await storyContextService.refresh();
    expect(added.stats).toEqual({
      mode: "incremental",
      resumedFromFloor: 64,
      replayedMessages: 1,
    });
    expect(added.state.obligations[0].status).toBe("fulfilled");
    expect(facts(added.state)).toEqual(
      facts(deriveStoryState(chatId, source(), entities)),
    );
    tavern.chat[64].mes = "次日，艾莉丝取消归还怀表的约定。";
    const edited = await storyContextService.refresh();
    expect(edited.stats.resumedFromFloor).toBe(64);
    expect(edited.state.obligations[0].status).toBe("cancelled");
    expect(facts(edited.state)).toEqual(
      facts(deriveStoryState(chatId, source(), entities)),
    );
    tavern.chat[64].mes = "又过了两天，艾莉丝尚未归还怀表。";
    const swiped = await storyContextService.refresh();
    expect(swiped.state.obligations[0].status).toBe("pending");
    expect(formatStoryClock(swiped.state.clock)).toBe("2028-03-01");
    expect(facts(swiped.state)).toEqual(
      facts(deriveStoryState(chatId, source(), entities)),
    );
  });
  it("删除尾部消息回到前一检查点，不重复跨日或保留完成状态", async () => {
    initial();
    await storyContextService.refresh();
    append("次日，艾莉丝已经归还了怀表。");
    await storyContextService.refresh();
    tavern.chat.pop();
    const removed = await storyContextService.refresh();
    expect(removed.stats).toEqual({
      mode: "incremental",
      resumedFromFloor: 64,
      replayedMessages: 0,
    });
    expect(removed.state.obligations[0].status).toBe("pending");
    expect(formatStoryClock(removed.state.clock)).toBe("2028-02-28");
    expect(facts(removed.state)).toEqual(
      facts(deriveStoryState(chatId, source(), entities)),
    );
    expect((await storyContextService.refresh()).cacheHit).toBe(true);
  });
  it("中间编辑与删除从变化之前恢复，后续楼层与证据重新计算", async () => {
    initial(96);
    tavern.chat[65].mes = "次日，艾莉丝已经归还了怀表。";
    await storyContextService.refresh();
    tavern.chat[39].mes = "又过了两天，艾莉丝来到城堡。";
    const edited = await storyContextService.refresh();
    expect(edited.stats.resumedFromFloor).toBe(32);
    expect(facts(edited.state)).toEqual(
      facts(deriveStoryState(chatId, source(), entities)),
    );
    tavern.chat.splice(39, 1);
    const deleted = await storyContextService.refresh();
    expect(deleted.stats.resumedFromFloor).toBe(32);
    expect(facts(deleted.state)).toEqual(
      facts(deriveStoryState(chatId, source(), entities)),
    );
  });
  it("重新生成的前缀预览不覆盖完整聊天缓存或元数据", async () => {
    initial();
    await storyContextService.refresh();
    append("次日，艾莉丝已经归还了怀表。");
    const full = await storyContextService.refresh();
    const saved = (await getDbForChat(chatId).meta.get("story_context"))!.value;
    const preview = await storyContextService.refresh({
      throughFloor: 64,
      persist: false,
    });
    expect(preview.state.obligations[0].status).toBe("pending");
    expect(
      (await getDbForChat(chatId).meta.get("story_context"))!.value,
    ).toEqual(saved);
    const restored = await storyContextService.refresh();
    expect(restored.cacheHit).toBe(true);
    expect(restored.state).toBe(full.state);
  });
  it("实体设定变化或编辑超出有限检查点范围时，完整重放兜底", async () => {
    initial(400);
    await storyContextService.refresh();
    tavern.chat[9].mes = "又过了两天，我们出发。";
    const early = await storyContextService.refresh();
    expect(early.stats.mode).toBe("full");
    expect(facts(early.state)).toEqual(
      facts(deriveStoryState(chatId, source(), entities)),
    );
    await getDbForChat(chatId).entities.put({
      ...entities[0],
      aliases: ["艾莉"],
    });
    const changed = await storyContextService.refresh();
    expect(changed.stats.mode).toBe("full");
    expect(facts(changed.state)).toEqual(
      facts(
        deriveStoryState(chatId, source(), [
          { ...entities[0], aliases: ["艾莉"] },
        ]),
      ),
    );
  });
  it("新消息使跨越旧前缀的摘要来源首次可信时，完整重放以补齐旧消息证据", async () => {
    initial();
    append("次日，艾莉丝已经归还了怀表。");
    const event = {
      ...createBenchmarkEvent(0, 1000),
      id: "spanning",
      source_range: { start_index: 1, end_index: 65 },
      source: getEventSource(
        "chat",
        [1, 65],
        ChatHistoryHelper.getChatHistory([1, 65]),
      ),
    };
    await getDbForChat(chatId).events.put(event);
    tavern.chat.pop();
    await storyContextService.refresh();
    append("次日，艾莉丝已经归还了怀表。");
    const current = await storyContextService.refresh();
    expect(current.stats.mode).toBe("full");
    expect(facts(current.state)).toEqual(
      facts(
        deriveStoryState(
          chatId,
          source(),
          entities,
          [event],
          new Set(["spanning"]),
        ),
      ),
    );
  });
  it("历史导入种子增量回放不会重复创建事项或移动相对期限", async () => {
    const event = {
      ...createBenchmarkEvent(0, 1000),
      id: "imported",
      source: { kind: "import" as const, fingerprint: "imported" },
    };
    await getDbForChat(chatId).events.put(event);
    initial();
    await storyContextService.refresh();
    append("次日，艾莉丝已经归还了怀表。");
    const current = await storyContextService.refresh();
    expect(current.stats.mode).toBe("incremental");
    expect(facts(current.state)).toEqual(
      facts(deriveStoryState(chatId, source(), entities, [event])),
    );
  });
  it("同一楼层的说话人和系统标识改变，也会重新处理消息", async () => {
    initial();
    await storyContextService.refresh();
    append("次日，艾莉丝已经归还了怀表。");
    await storyContextService.refresh();
    tavern.chat[64].is_system = true;
    tavern.chat[64].name = "旁白";
    const current = await storyContextService.refresh();
    expect(current.stats.resumedFromFloor).toBe(64);
    expect(current.state.obligations[0].status).toBe("pending");
    expect(facts(current.state)).toEqual(
      facts(deriveStoryState(chatId, source(), entities)),
    );
  });
  it("未变化来源范围复用校验，编辑范围或清洗规则变化后重新校验", async () => {
    initial();
    const event = {
      ...createBenchmarkEvent(0, 1000),
      id: "trusted",
      source_range: { start_index: 1, end_index: 1 },
      source: getEventSource(
        "chat",
        [1, 1],
        ChatHistoryHelper.getChatHistory([1, 1]),
      ),
    };
    await getDbForChat(chatId).events.put(event);
    const read = vi.spyOn(ChatHistoryHelper, "getChatHistory");
    await storyContextService.refresh();
    read.mockClear();
    append("队伍继续交谈。");
    await storyContextService.refresh();
    expect(read).not.toHaveBeenCalled();
    tavern.chat[0].mes = "时间：2028年2月28日。今天讨论银戒指。";
    const edited = await storyContextService.refresh();
    expect(read).toHaveBeenCalled();
    expect(edited.state.staleEventIds).toContain("trusted");
    read.mockClear();
    regexProcessor.setRules([]);
    await storyContextService.refresh();
    expect(read).toHaveBeenCalled();
  });
  it("宿主外部格式器变化时重新核对来源，移除格式器后重新计算", async () => {
    initial();
    const event = {
      ...createBenchmarkEvent(0, 1000),
      id: "trusted",
      source_range: { start_index: 1, end_index: 1 },
      source: getEventSource(
        "chat",
        [1, 1],
        ChatHistoryHelper.getChatHistory([1, 1]),
      ),
    };
    await getDbForChat(chatId).events.put(event);
    await storyContextService.refresh();
    let suffix = "";
    (window.TavernHelper as any).formatAsTavernRegexedString = (text: string) =>
      text + suffix;
    const first = await storyContextService.refresh();
    expect(first.state.staleEventIds).toEqual([]);
    suffix = " 内容发生变化";
    const changed = await storyContextService.refresh();
    expect(changed.state.staleEventIds).toContain("trusted");
    expect(
      (await getDbForChat(chatId).meta.get("story_context"))!.value,
    ).toEqual(changed.state);
    delete (window.TavernHelper as any).formatAsTavernRegexedString;
    expect((await storyContextService.refresh()).state.staleEventIds).toEqual(
      [],
    );
  });
  it("连续追加保留周期检查点，恢复原文后来源签名也恢复一致", async () => {
    initial();
    await storyContextService.refresh();
    for (let i = 0; i < 40; i++) {
      append("队伍继续交谈。");
      await storyContextService.refresh();
    }
    const original = await storyContextService.refresh();
    tavern.chat[69].mes = "又过了两天，我们出发。";
    const edited = await storyContextService.refresh();
    expect(edited.stats.resumedFromFloor).toBe(64);
    expect(facts(edited.state)).toEqual(
      facts(deriveStoryState(chatId, source(), entities)),
    );
    tavern.chat[69].mes = "队伍继续交谈。";
    expect((await storyContextService.refresh()).state.signature).toBe(
      original.state.signature,
    );
  });
});
