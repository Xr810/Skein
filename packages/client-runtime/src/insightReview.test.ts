import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { v2Now, v2Projection, v2ThreadId } from "./state/orchestrationV2TestFixtures.ts";
import {
  parseReview,
  previewReview,
  readableReviews,
  reviewAnswer,
  reviewCommand,
  reviewExcerpt,
  reviewScope,
  reviewShares,
  reviewTitle,
} from "./insightReview.ts";
import type { InsightThread } from "./insights.ts";

const environmentId = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const message = { id: "selected", at: 1, provider: "provider", model: "model" };
const thread: InsightThread = {
  environmentId,
  threadId: v2ThreadId,
  projectId: v2Projection.thread.projectId,
  project: "Work",
  title: "UI",
  created: 0,
  messages: [message, message, { ...message, at: 2, id: "outside" }],
  tasks: [],
  runs: [],
};
const scope = reviewScope({
  threads: [
    thread,
    { ...thread, environmentId: remote, title: "Private" },
    { ...thread, title: "[Insights] Report", threadId: ThreadId.make("different") },
  ],
  start: 0,
  end: 2,
});
const output = {
  title: "Report",
  summary: "Work",
  refs: [1],
  categories: [
    { label: "UI", detail: "Topics", refs: [1, 1] },
    { label: "Other", detail: "Duplicate", refs: [1] },
  ],
  observations: [],
  suggestions: [],
};

describe("Insights review privacy and attribution", () => {
  it("launches only the preview in a fresh approval-required thread and accepts only its completed run", async () => {
    const { prompt } = await previewReview(scope, scope.sources, "en");
    const source = {
      ...thread,
      threadId: ThreadId.make("insights-separate"),
      title: reviewTitle(scope, "en"),
    };
    const userMessageId = MessageId.make("review");
    const { modelSelection, providerInstanceId } = v2Projection.thread;
    const command = reviewCommand(source, userMessageId, modelSelection, prompt);
    expect(command.bootstrap?.createThread?.title).toMatch(/^\[Insights\]/);
    expect(command.runtimeMode).toBe("approval-required");
    expect(command.message.text).toBe(prompt);
    expect(command.threadId).toBe(source.threadId);
    const run = {
      id: RunId.make("review-run"),
      threadId: source.threadId,
      ordinal: 1,
      modelSelection,
      providerInstanceId,
      providerThreadId: null,
      userMessageId,
      rootNodeId: null,
      activeAttemptId: null,
      status: "completed",
      requestedAt: v2Now,
      startedAt: v2Now,
      completedAt: v2Now,
      checkpointId: null,
      contextHandoffId: null,
    } as const;
    const answer = {
      id: MessageId.make("answer"),
      threadId: source.threadId,
      runId: run.id,
      nodeId: null,
      role: "assistant",
      createdBy: "agent",
      creationSource: "provider",
      text: "review",
      attachments: [],
      streaming: false,
      createdAt: v2Now,
      updatedAt: v2Now,
    } as const;
    const projection = {
      ...v2Projection,
      thread: { ...v2Projection.thread, id: source.threadId },
      runs: [run],
      messages: [answer, { ...answer, runId: RunId.make("another"), text: "unrelated" }],
    };
    expect(reviewAnswer(projection, userMessageId)).toEqual({
      status: "completed",
      text: "review",
    });
    expect(
      reviewAnswer({ ...projection, runs: [{ ...run, status: "cancelled" }] }, userMessageId),
    ).toEqual({ status: "failed" });
    expect(
      reviewAnswer({ ...projection, runs: [{ ...run, status: "running" }] }, userMessageId),
    ).toBeNull();
  });
  it("only previews selected data and never stores the prompt or excerpts in references", async () => {
    expect(scope.total).toBe(2);
    const batch = scope.sources.filter((t) => t.environmentId === environmentId);
    const plain = await previewReview(scope, batch, "en");
    expect(plain.prompt).not.toContain("Private");
    expect(plain.records).toHaveLength(1);
    const row = {
      threadId: v2ThreadId,
      id: MessageId.make(message.id),
      createdBy: "user",
      role: "user",
      text: "chosen body",
      streaming: false,
      creationSource: "web",
      runId: null,
      nodeId: null,
      attachments: [],
      createdAt: v2Now,
      updatedAt: v2Now,
    } as const;
    const projection = {
      ...v2Projection,
      messages: [
        row,
        { ...row, id: MessageId.make("outside"), text: "outside period" },
        { ...row, senderThreadId: v2ThreadId, text: "automated" },
      ],
    };
    const preview = await previewReview(scope, batch, "en", async (t) =>
      reviewExcerpt(t, projection),
    );
    expect(plain.prompt).not.toContain("chosen body");
    expect(preview.prompt).toContain("chosen body");
    expect(preview.prompt).not.toContain("outside period");
    expect(preview.records).toEqual(plain.records);
    expect(JSON.stringify(preview.records)).not.toContain("chosen body");
  });
  it("rejects unsupported claims and counts each message just once including unclassified ones", async () => {
    const { records } = await previewReview(scope, scope.sources, "en");
    expect(() =>
      parseReview(
        JSON.stringify({ ...output, observations: [{ kind: "fact", detail: "X", refs: [3] }] }),
        records,
      ),
    ).toThrow();
    const answer = parseReview(JSON.stringify({ ...output, percent: 99 }), records);
    expect(answer).not.toHaveProperty("percent");
    expect(
      reviewShares({ records, output: answer }).rows.map((row) => [row.label, row.share]),
    ).toEqual([
      ["UI", 0.5],
      [null, 0.5],
    ]);
    const saved = {
      ...scope,
      output: answer,
      records,
      source: thread,
      created: 5,
      model: "model",
      ignored: [],
      excerpts: 0,
    };
    expect(readableReviews([saved], new Set([environmentId, remote]))).toHaveLength(1);
    expect(readableReviews([saved], new Set([environmentId]))).toHaveLength(0);
  });
});
