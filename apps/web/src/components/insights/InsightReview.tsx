import { useAtomValue, RegistryContext } from "@effect/atom-react";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import { createEnvironmentCommand } from "@t3tools/client-runtime/state/runtime";
import type { InsightProps } from "@t3tools/client-runtime/insights";
import {
  REVIEW_BATCH_SIZE,
  loadReviewExcerpt,
  reviewScope,
  reviewKey,
  reviewModels,
  reviewTitle,
  reviewMonths,
  reviewShares,
  reviewLink,
  previewReview,
  reviewCommand,
  reviewAnswer,
  parseReview,
  readableReviews,
  type ReviewVersion,
  type ReviewPreview,
  type ReviewScope,
} from "@t3tools/client-runtime/insight-review";
import { AuthOrchestrationReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Stream from "effect/Stream";
import { useLocale, useGT, T, Var } from "gt-react";
import { useContext, useRef, useState, useEffect } from "react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { usePrimarySettings } from "~/hooks/useSettings";
import { newMessageId, newThreadId } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import { environmentPresentations } from "~/state/presentation";
import { providersByEnvironmentIgnoringCheckedAtAtom } from "~/state/server";
import { useEnvironmentsWithScope } from "~/state/session";
import { threadEnvironment, environmentThreadDetails } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatFullTimestamp } from "~/timestampFormat";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { COLOR_COUNT, insightColor } from "./insightUi";

const readExcerpt = createEnvironmentCommand(connectionAtomRuntime, {
  label: "insights:excerpt",
  execute: loadReviewExcerpt,
});
const storeName = "versions";

async function withReviews<A>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => { readonly result: A },
) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("skein:insights:reviews:v1", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise<A>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const request = action(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

type Open = InsightProps["openThread"];
type Devices = ReadonlyMap<EnvironmentId, string>;
type Source = ReviewVersion["source"];

export function InsightReview({ threads, start, end, openThread }: InsightProps) {
  const account = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  const devices = useAtomValue(environmentPresentations.presentationsAtom);
  const enabled = [...devices.values()].filter((d) => d.entry.enabled).map((d) => d.entry.target);
  const allowed = useEnvironmentsWithScope(enabled, AuthOrchestrationReadScope);
  const labels = new Map(
    enabled.filter((t) => allowed.has(t.environmentId)).map((t) => [t.environmentId, t.label]),
  );
  const scope = reviewScope({
    threads: threads.filter((t) => allowed.has(t.environmentId)),
    start,
    end,
  });
  const owner = JSON.stringify(account);
  return (
    <ReviewPanel
      key={JSON.stringify([owner, scope.scope, ...allowed])}
      owner={owner}
      scope={scope}
      labels={labels}
      openThread={openThread}
    />
  );
}

function ReviewPanel({
  scope,
  labels,
  owner,
  openThread,
}: {
  scope: ReviewScope;
  labels: Devices;
  owner: string;
  openThread: Open;
}) {
  const gt = useGT();
  const locale = useLocale();
  const timestamp = usePrimarySettings((settings) => settings.timestampFormat);
  const [versions, setVersions] = useState<readonly ReviewVersion[]>([]);
  const [selected, setSelected] = useState<ThreadId | null>(null);
  const [configure, setConfigure] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const current = versions.find((item) =>
    selected ? item.source.threadId === selected : item.scope === scope.scope,
  );
  const date = (ms: number, timeZone: string) =>
    new Date(ms).toLocaleDateString(locale, { timeZone });
  const period = (v: ReviewVersion) => `${date(v.start, v.zone)} – ${date(v.end - 1, v.zone)}`;
  const created = (v: ReviewVersion) =>
    formatFullTimestamp(new Date(v.created).toISOString(), timestamp);
  const groups = reviewMonths(versions, locale);
  const focus = scope.sources[0];
  const environments = JSON.stringify([...labels.keys()]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read only this account's IndexedDB partition after permission changes.
  useEffect(() => {
    let live = true;
    const readable = new Set<EnvironmentId>(JSON.parse(environments));
    void withReviews("readonly", (s) => s.getAll(IDBKeyRange.bound([owner], [owner, []])))
      .then((rows) => {
        if (live)
          setVersions((previous) => [
            ...previous,
            ...readableReviews(rows, readable).filter(
              (v) => !previous.some((p) => p.source.threadId === v.source.threadId),
            ),
          ]);
      })
      .catch(() => {
        if (live) setStorageError(true);
      });
    return () => {
      live = false;
    };
  }, [owner, environments]);

  async function save(version: ReviewVersion, remove = false) {
    const id = version.source.threadId;
    try {
      await withReviews<IDBValidKey | undefined>("readwrite", (store) =>
        remove ? store.delete([owner, id]) : store.put(version, [owner, id]),
      );
      setStorageError(false);
    } catch {
      setStorageError(true);
      if (remove) return;
    }
    setVersions((previous) =>
      [...(remove ? [] : [version]), ...previous.filter((v) => v.source.threadId !== id)].sort(
        (a, b) => b.created - a.created,
      ),
    );
    setSelected(remove ? null : id);
  }

  return (
    <section
      aria-label={gt`Period review`}
      className="@container space-y-4 rounded-xl border border-border/60 bg-card p-4 text-sm wrap-anywhere sm:px-5"
    >
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-medium">
            <T>Period review</T>
          </h2>
          {current ? (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {period(current)} · {current.model} · {created(current)}
            </p>
          ) : focus ? (
            <p className="mt-0.5 text-xs text-pretty text-muted-foreground">
              {gt`Most active chat: ${{ title: focus.title || gt`Untitled chat` }} · ${{ share: new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(focus.messages.length / scope.total) }} of your messages`}
            </p>
          ) : null}
        </div>
        {!configure && scope.total > 0 && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setSelected(null);
              setConfigure(true);
            }}
          >
            {current?.scope === scope.scope ? gt`Regenerate review` : gt`Prepare AI review`}
          </Button>
        )}
      </div>
      {storageError && (
        <p role="alert">
          <T>Local storage failed. Changes may be lost when you leave.</T>
        </p>
      )}
      {configure && (
        <ReviewForm
          scope={scope}
          labels={labels}
          openThread={openThread}
          close={() => setConfigure(false)}
          finish={(version) => {
            void save(version);
            setConfigure(false);
          }}
        />
      )}
      {current && (
        <article className="space-y-6 border-t border-border/60 pt-5">
          <ReviewContent
            key={current.source.threadId}
            version={current}
            openThread={openThread}
            labels={labels}
            save={save}
          />
        </article>
      )}
      {versions.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            <T>Review history</T> · {versions.length}
          </summary>
          {selected && (
            <Button size="xs" variant="ghost" onClick={() => setSelected(null)}>
              <T>Back to selected period</T>
            </Button>
          )}
          {[...groups].map(([month, items]) => (
            <details key={month} className="mt-2 ps-3">
              <summary className="cursor-pointer">
                {month} · {items.length}
              </summary>
              {items.map((v) => (
                <button
                  key={v.source.threadId}
                  type="button"
                  className="block w-full rounded-md px-2 py-2 text-start hover:bg-accent"
                  onClick={() => setSelected(v.source.threadId)}
                >
                  <span className="block truncate">{v.output.title}</span>
                  <span className="text-muted-foreground">
                    {period(v)} · {created(v)} · {v.model}
                  </span>
                </button>
              ))}
            </details>
          ))}
        </details>
      )}
    </section>
  );
}

function Choice({
  label,
  options,
  value,
  change,
}: {
  label: string;
  options: readonly { value: string; label: string }[];
  value: string;
  change: (value: string) => void;
}) {
  return (
    <Select value={value || null} onValueChange={(v) => change(v ?? "")}>
      <SelectTrigger size="sm" aria-label={label}>
        <SelectValue>{options.find((o) => o.value === value)?.label ?? label}</SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ReviewForm({
  scope,
  labels,
  openThread,
  close,
  finish,
}: {
  scope: ReviewScope;
  labels: Devices;
  openThread: Open;
  close: () => void;
  finish: (v: ReviewVersion) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const registry = useContext(RegistryContext);
  const projects = useProjects();
  const providers = useAtomValue(providersByEnvironmentIgnoringCheckedAtAtom);
  const devices = useAtomValue(environmentPresentations.presentationsAtom);
  const canOperate = useEnvironmentsWithScope(
    [...labels.keys()].map((environmentId) => ({ environmentId })),
    AuthOrchestrationOperateScope,
  );
  const targets = projects
    .filter(
      (p) =>
        !p.archivedAt &&
        labels.has(p.environmentId) &&
        canOperate.has(p.environmentId) &&
        devices.get(p.environmentId)?.connection.phase === "connected",
    )
    .map((p) => ({
      project: p,
      label: `${labels.get(p.environmentId)} · ${p.title}`,
      value: JSON.stringify([p.environmentId, p.id]),
    }));
  const [targetId, setTarget] = useState("");
  const [modelId, setModel] = useState("");
  const [batch, setBatch] = useState(0);
  const [excluded, setExcluded] = useState<readonly string[]>([]);
  const [excerpts, setExcerpts] = useState(false);
  const [preview, setPreview] = useState<ReviewPreview | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"reading" | "generating" | "stopping" | null>(null);
  const active = useRef<AbortController | null>(null);
  const target = targets.find((t) => t.value === targetId);
  const models = target ? reviewModels(providers.get(target.project.environmentId) ?? []) : [];
  const model = models.find((m) => m.value === modelId);
  const page = scope.sources.slice(batch * REVIEW_BATCH_SIZE, (batch + 1) * REVIEW_BATCH_SIZE);
  const included = page.filter((t) => !excluded.includes(reviewKey(t)));
  const pages = Math.ceil(scope.sources.length / REVIEW_BATCH_SIZE);
  const read = useAtomCommand(readExcerpt, { reportFailure: false });
  const start = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const stop = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release the snapshot request or live thread subscription on unmount.
  useEffect(() => () => active.current?.abort(), []);

  async function submit() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    if (preview) await generate(controller);
    else await prepare(controller);
    if (active.current === controller) {
      active.current = null;
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  async function prepare(controller: AbortController) {
    setBusy("reading");
    setError("");
    setSource(null);
    try {
      const result = await previewReview(
        scope,
        included,
        locale,
        excerpts
          ? async (t) => {
              controller.signal.throwIfAborted();
              const excerpt = await read(
                { environmentId: t.environmentId, input: t },
                { signal: controller.signal },
              );
              if (excerpt._tag === "Failure") throw new Error("Excerpt unavailable");
              return excerpt.value;
            }
          : undefined,
      );
      if (!controller.signal.aborted) setPreview(result);
    } catch {
      if (!controller.signal.aborted)
        setError(gt`Could not read excerpts. Retry or turn off excerpts.`);
    }
  }

  async function generate(controller: AbortController) {
    if (!target || !model || !preview) return;
    const { environmentId, id: projectId, title: project } = target.project;
    const threadId = ThreadId.make(`insights-${newThreadId()}`);
    const next = {
      environmentId,
      projectId,
      threadId,
      project,
      title: reviewTitle(scope, locale),
    };
    const messageId = newMessageId();
    setSource(next);
    setBusy("generating");
    setError("");
    try {
      const result = await start({
        environmentId,
        input: reviewCommand(next, messageId, model.selection, preview.prompt),
      });
      if (controller.signal.aborted) return;
      if (result._tag === "Failure") {
        setError(gt`Could not confirm launch. Check the source thread before retrying.`);
        return;
      }
      const answer = await Effect.runPromise(
        AtomRegistry.toStream(registry, environmentThreadDetails.stateAtom(next)).pipe(
          Stream.map((state) =>
            state.status === "deleted" || Option.isSome(state.error)
              ? ({ status: "failed" } as const)
              : Option.match(state.data, {
                  onNone: () => null,
                  onSome: (p) => reviewAnswer(p, messageId),
                }),
          ),
          Stream.filter((value) => value !== null),
          Stream.runHead,
          Effect.timeout("10 minutes"),
        ),
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (Option.isNone(answer) || answer.value?.status !== "completed") {
        setError(gt`Generation failed or stopped. Check the source thread.`);
        return;
      }
      const { records, excerpts: excerptCount } = preview;
      const { start: from, end, zone, scope: key, total } = scope;
      try {
        const output = parseReview(answer.value.text, records);
        finish({
          source: next,
          scope: key,
          start: from,
          end,
          zone,
          total,
          model: model.label,
          records,
          excerpts: excerptCount,
          created: Date.now(),
          output,
          ignored: [],
        });
      } catch {
        setError(gt`The response or its references were invalid. Earlier reviews are unchanged.`);
      }
    } catch {
      if (!controller.signal.aborted)
        setError(gt`Lost contact with the review. Check the source thread before retrying.`);
    }
  }

  async function cancel() {
    active.current?.abort();
    active.current = null;
    if (source && busy === "generating") {
      setBusy("stopping");
      const result = await stop({
        environmentId: source.environmentId,
        input: { threadId: source.threadId },
      });
      setError(
        result._tag === "Failure"
          ? gt`Could not confirm cancellation. Check the source thread.`
          : gt`Review cancelled.`,
      );
    }
    setBusy(null);
  }

  return (
    <div className="space-y-3 text-xs">
      {preview ? (
        <div className="space-y-2">
          <p className="font-medium">
            {target?.label} · {model?.label}
          </p>
          <p>
            <T>
              Threads included: <Var>{preview.records.length}</Var> of{" "}
              <Var>{scope.sources.length}</Var> · Excerpts: <Var>{preview.excerpts}</Var>
            </T>
          </p>
          <p className="text-muted-foreground">
            {[...new Set(preview.records.map((t) => labels.get(t.environmentId)))].join(" · ")}
          </p>
          <pre
            tabIndex={0}
            className="max-h-56 overflow-auto rounded-lg bg-muted/60 p-3 whitespace-pre-wrap wrap-anywhere"
          >
            {preview.prompt}
          </pre>
          <p>
            <T>
              This sends the preview to the selected agent in a separate thread. It may use your
              quota. The thread stays in the project. Keep this panel open to save the result.
            </T>
          </p>
        </div>
      ) : (
        <fieldset disabled={!!busy} className="min-w-0 space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Choice
              label={gt`Destination device and project`}
              value={targetId}
              options={targets}
              change={(id) => {
                setTarget(id);
                setModel("");
              }}
            />
            <Choice
              label={gt`Provider and model`}
              options={models}
              value={modelId}
              change={setModel}
            />
          </div>
          {(!targets.length || (target && !models.length)) && (
            <p>
              <T>No available project or model. Check the connection and permissions.</T>
            </p>
          )}
          {pages > 1 && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="xs"
                disabled={!batch}
                onClick={() => setBatch(batch - 1)}
              >
                <T>Previous batch</T>
              </Button>
              <span>
                <T>
                  Batch <Var>{batch + 1}</Var> of <Var>{pages}</Var> · Sorted by message count
                </T>
              </span>
              <Button
                variant="outline"
                size="xs"
                disabled={batch + 1 >= pages}
                onClick={() => setBatch(batch + 1)}
              >
                <T>Next batch</T>
              </Button>
            </div>
          )}
          <details>
            <summary className="cursor-pointer">
              <T>Included threads</T> · {included.length} / {scope.sources.length}
            </summary>
            <div className="mt-2 max-h-48 overflow-auto">
              {page.map((t) => {
                const key = reviewKey(t);
                return (
                  <label key={key} className="flex items-center gap-2 py-1">
                    <Checkbox
                      checked={!excluded.includes(key)}
                      onCheckedChange={(checked) =>
                        setExcluded((prev) =>
                          checked ? prev.filter((k) => k !== key) : [...prev, key],
                        )
                      }
                    />
                    <span className="truncate">
                      {labels.get(t.environmentId)} · {t.project} · <bdi>{t.title}</bdi>
                    </span>
                    <span className="ms-auto tabular-nums">{t.messages.length}</span>
                  </label>
                );
              })}
            </div>
          </details>
          <label className="flex items-center gap-2">
            <Checkbox checked={excerpts} onCheckedChange={setExcerpts} />
            <T>Include excerpts from my messages, up to 8 threads and 240 characters each</T>
          </label>
          <p className="text-muted-foreground">
            <T>
              By default only titles, project names and summary statistics are sent. Preview the
              exact message before sending.
            </T>
          </p>
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {busy ? (
          <>
            <span role="status">
              {busy === "reading"
                ? gt`Preparing preview…`
                : busy === "stopping"
                  ? gt`Stopping…`
                  : gt`Generating review…`}
            </span>
            <Button
              size="xs"
              variant="outline"
              disabled={busy === "stopping"}
              onClick={() => void cancel()}
            >
              <T>Cancel</T>
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              disabled={!target || !model || !included.length}
              onClick={() => void submit()}
            >
              {preview ? gt`Generate review` : gt`Preview message`}
            </Button>
            {preview && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setPreview(null);
                  setError("");
                  setSource(null);
                }}
              >
                <T>Edit selection</T>
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={close}>
              <T>Close</T>
            </Button>
          </>
        )}
        {source && (
          <Button size="xs" variant="link" onClick={() => openThread(reviewLink(source))}>
            <T>Open source thread</T>
          </Button>
        )}
      </div>
    </div>
  );
}

function Draft({
  suggestion,
  ignore,
}: {
  suggestion: ReviewVersion["output"]["suggestions"][number];
  ignore: () => void;
}) {
  const gt = useGT();
  const [text, setText] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const kind =
    suggestion.kind === "skill"
      ? gt`Skill draft`
      : suggestion.kind === "schedule"
        ? gt`Scheduled task draft`
        : gt`Prompt draft`;
  return (
    <div className="space-y-2">
      <p>{suggestion.detail}</p>
      {text !== null && (
        <Textarea
          size="sm"
          aria-label={kind}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setStatus("");
          }}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="xs"
          onClick={() => {
            setText(text === null ? suggestion.draft : null);
            setStatus("");
          }}
        >
          {text === null ? kind : gt`Discard draft`}
        </Button>
        <Button
          variant="ghost"
          size="xs"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text ?? suggestion.draft);
              setStatus(gt`Copied`);
            } catch {
              setStatus(gt`Copy failed`);
            }
          }}
        >
          <T>Copy</T>
        </Button>
        <Button variant="ghost" size="xs" onClick={ignore}>
          <T>Ignore</T>
        </Button>
        <span role="status">{status}</span>
      </div>
    </div>
  );
}

function ReviewContent({
  version,
  openThread,
  labels,
  save,
}: {
  version: ReviewVersion;
  openThread: Open;
  labels: Devices;
  save: (v: ReviewVersion, remove?: boolean) => Promise<void>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { records, output, source, ignored } = version;
  const [deleting, setDeleting] = useState(false);
  const { total, rows } = reviewShares(version);
  const color = (row: (typeof rows)[number], rank: number) =>
    insightColor(row.label ? rank : COLOR_COUNT);
  const evidence = (refs: readonly number[]) => (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">
        <T>Evidence</T> · {refs.length}
      </summary>
      {refs.map((id) => {
        const t = records[id - 1];
        return (
          t && (
            <button
              key={id}
              type="button"
              className="block w-full truncate py-1 text-start hover:underline"
              onClick={() => openThread(reviewLink(t))}
            >
              {labels.get(t.environmentId)} · {t.project} · <bdi>{t.title}</bdi> · {t.count}
            </button>
          )
        );
      })}
    </details>
  );
  return (
    <>
      <div className="max-w-3xl space-y-2">
        <h3 dir="auto" className="text-xl font-semibold tracking-tight text-balance">
          {output.title}
        </h3>
        <p dir="auto" className="leading-relaxed text-pretty">
          {output.summary}
        </p>
        {evidence(output.refs)}
      </div>
      <div className="grid gap-x-10 gap-y-6 @3xl:grid-cols-2">
        <div className="space-y-3">
          <h4 className="text-xs text-muted-foreground">
            <T>AI topics</T>
          </h4>
          <div aria-hidden className="flex h-2 gap-0.5 overflow-hidden rounded-full">
            {rows.map((row, i) => (
              <div
                key={row.refs[0]}
                style={{ flexGrow: row.share * 100, backgroundColor: color(row, i) }}
              />
            ))}
          </div>
          {rows.map((row, i) => (
            <div key={row.refs[0]} className="space-y-1 text-sm">
              <div className="flex items-center gap-2">
                <span
                  className="size-2.5 shrink-0 rounded-xs"
                  style={{ backgroundColor: color(row, i) }}
                />
                <bdi>{row.label ?? gt`Unclassified`}</bdi>
                <span className="ms-auto shrink-0 tabular-nums">
                  {row.count} ·{" "}
                  {row.share.toLocaleString(locale, { style: "percent", maximumFractionDigits: 1 })}
                </span>
              </div>
              {row.detail && (
                <p dir="auto" className="text-xs leading-relaxed text-muted-foreground">
                  {row.detail}
                </p>
              )}
              {evidence(row.refs)}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            <T>
              Messages covered: <Var>{total}</Var> of <Var>{version.total}</Var>. Each thread has
              one main topic. Excerpts: <Var>{version.excerpts}</Var>.
            </T>
          </p>
        </div>
        <div className="space-y-4">
          {output.observations.map((item) => (
            <div key={item.detail} className="space-y-1">
              <span className="text-xs text-muted-foreground">
                {item.kind === "fact" ? gt`Observation` : gt`AI inference`}
              </span>
              <p dir="auto">{item.detail}</p>
              {evidence(item.refs)}
            </div>
          ))}
        </div>
      </div>
      {output.suggestions.map((item, i) =>
        ignored.includes(i) ? null : (
          <div key={item.detail} className="space-y-2 rounded-lg bg-foreground/4 p-4">
            <Draft
              suggestion={item}
              ignore={() => void save({ ...version, ignored: [...ignored, i] })}
            />
            {evidence(item.refs)}
          </div>
        ),
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {ignored.length > 0 && (
          <Button size="xs" variant="ghost" onClick={() => void save({ ...version, ignored: [] })}>
            <T>Restore ignored suggestions</T>
          </Button>
        )}
        <Button size="xs" variant="outline" onClick={() => openThread(reviewLink(source))}>
          <T>Open source thread</T>
        </Button>
        <span className="text-muted-foreground">
          {labels.get(source.environmentId)} · {source.project}
        </span>
        {deleting ? (
          <>
            <span>
              <T>The original thread will remain.</T>
            </span>
            <Button size="xs" variant="destructive" onClick={() => void save(version, true)}>
              <T>Confirm deletion</T>
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setDeleting(false)}>
              <T>Cancel</T>
            </Button>
          </>
        ) : (
          <Button size="xs" variant="ghost" onClick={() => setDeleting(true)}>
            <T>Delete local version</T>
          </Button>
        )}
      </div>
    </>
  );
}
