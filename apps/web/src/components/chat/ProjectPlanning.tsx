import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { useGT, T } from "gt-react";
import { useState } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import {
  useProjectModels,
  recommendProjectModel,
  summarizeProjectFeedback,
} from "~/hooks/useProjectModels";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectTrigger, SelectPopup, SelectItem } from "../ui/select";
import { initialProjectPlan, ProjectPlanDraft } from "@t3tools/client-runtime/project-plan";

const difficultySchema = Schema.Literals(["easy", "normal", "hard"]);
const benchmarkSchema = Schema.Array(
  Schema.Struct({
    key: Schema.String,
    category: Schema.String,
    source: Schema.String,
    version: Schema.String,
    date: Schema.String,
    conditions: Schema.String,
    score: Schema.Finite,
    priceUsd: Schema.optionalKey(Schema.Finite),
  }),
);
const historySchema = Schema.Array(
  Schema.Struct({
    key: Schema.String,
    category: Schema.String,
    success: Schema.Boolean,
    rework: Schema.Boolean,
    costUsd: Schema.optionalKey(Schema.Finite),
  }),
);

function Picker({
  label,
  value,
  items,
  onPick,
}: {
  label: string;
  value: string;
  items: readonly (readonly [string, string])[];
  onPick: (s: string) => void;
}) {
  const gt = useGT();
  return (
    <div className="min-w-0 space-y-1">
      <div className="text-muted-foreground">{label}</div>
      <Select
        value={value}
        onValueChange={(v) => {
          if (v !== null) onPick(v);
        }}
      >
        <SelectTrigger size="compact" aria-label={label}>
          <span className="truncate">
            {items.find(([k]) => k === value)?.[1] ?? gt`Unavailable`}
          </span>
        </SelectTrigger>
        <SelectPopup>
          {items.map(([key, name]) => (
            <SelectItem key={key} value={key}>
              {name}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

export function ProjectPlanning({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const prefix = "skein:models:v1:" + scopedThreadKey(threadRef);
  const models = useProjectModels(threadRef);
  const [category, setCategory] = useLocalStorage(prefix + ":category", "code", Schema.String);
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const [difficulty, setDifficulty] = useLocalStorage(
    prefix + ":difficulty",
    "normal",
    difficultySchema,
  );
  const [strategy, setStrategy] = useLocalStorage(prefix + ":strategy", "roles", Schema.String);
  const [fixed, setFixed] = useLocalStorage(prefix + ":fixed:" + category, "", Schema.String);
  const [manual, setManual] = useLocalStorage(prefix + ":manual", "", Schema.String);
  const [benchmarks, setBenchmarks] = useLocalStorage(prefix + ":benchmarks", [], benchmarkSchema);
  const [feedback, setFeedback] = useLocalStorage(prefix + ":feedback", [], historySchema);
  const [inspect, setInspect] = useState("");
  const options = models.map((m) => [m.key, m.label] as const);
  const result = recommendProjectModel({
    models,
    category,
    difficulty,
    fixedKey: fixed,
    ...(strategy === "manual" ? { manualKey: manual } : {}),
    benchmarks,
    feedback,
  });
  const choice =
    strategy === "roles" ? null : strategy === "manual" && !manual ? null : result.choice;
  const target = models.find((m) => m.key === inspect) ?? choice ?? models[0];
  const reasons = {
    manual: gt`Manual selection`,
    unavailable: gt`Unavailable`,
    insufficient: gt`Insufficient comparable data. Using your fallback.`,
    benchmark: gt`Benchmark`,
    quota: gt`Available quota`,
    price: gt`Input price`,
    load: gt`Active tasks`,
    history: gt`Past results`,
    unknownQuota: gt`Quota unknown`,
  };
  const record = benchmarks.find((b) => b.key === target?.key && b.category === category);
  const past = feedback.filter((f) => f.key === target?.key && f.category === category);
  const stats = summarizeProjectFeedback(past);
  const usage = target?.usage;
  return (
    <div className="space-y-3">
      <ProjectRoles threadRef={threadRef} />
      <div className="space-y-2 rounded-lg border border-border/70 p-2.5 text-xs">
        <Picker
          label={gt`Worker model`}
          items={[
            ["roles", gt`Follow role preferences`],
            ["recommend", gt`Recommend a model`],
            ["manual", gt`Choose manually`],
          ]}
          value={strategy}
          onPick={setStrategy}
        />
        {strategy !== "roles" && (
          <>
            <div className="grid gap-2">
              <Picker
                label={gt`Task category`}
                items={[
                  ["code", gt`Coding`],
                  ["ui", gt`Interface design`],
                  ["review", gt`Review`],
                  ["reasoning", gt`Reasoning`],
                  ["tests", gt`Testing`],
                ]}
                value={category}
                onPick={setCategory}
              />
              {strategy === "recommend" ? (
                <>
                  <Picker
                    label={gt`Difficulty`}
                    items={[
                      ["easy", gt`Easy`],
                      ["normal", gt`Normal`],
                      ["hard", gt`Hard`],
                    ]}
                    value={difficulty}
                    onPick={(v) => {
                      if (v === "easy" || v === "normal" || v === "hard") setDifficulty(v);
                    }}
                  />
                  <Picker
                    label={gt`Fallback model`}
                    items={[["", gt`Choose a model`], ...options]}
                    value={fixed}
                    onPick={setFixed}
                  />
                </>
              ) : (
                <Picker
                  label={gt`Model`}
                  items={[["", gt`Choose a model`], ...options]}
                  value={manual}
                  onPick={setManual}
                />
              )}
            </div>
            {choice ? (
              <div className="space-y-1 rounded-md bg-muted/50 p-2">
                <strong>
                  {choice.label} · {choice.instanceId}
                </strong>
                <p className="text-muted-foreground">
                  {result.reasons.map((r) => reasons[r]).join(" · ")}
                </p>
                {strategy === "recommend" &&
                  result.alternatives.slice(0, 2).map((alt) => (
                    <div key={alt.key}>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setManual(alt.key);
                          setStrategy("manual");
                        }}
                      >
                        {gt`Use instead`} · {alt.label}
                      </Button>
                    </div>
                  ))}
              </div>
            ) : (
              <p role="status" className="text-muted-foreground">
                <T>Choose an available worker before confirming.</T>
              </p>
            )}
            {target ? (
              <details className="space-y-2">
                <summary className="cursor-pointer font-medium">
                  <T>Usage, benchmarks & results</T>
                </summary>
                <Picker
                  label={gt`Inspect model`}
                  items={options}
                  value={target.key}
                  onPick={setInspect}
                />
                <p className="break-words text-muted-foreground">
                  {usage ? [usage.source, usage.account].filter(Boolean).join(" · ") + " · " : null}
                  {usage && !usage.stale && usage.remainingPercent !== null
                    ? usage.remainingPercent + "%"
                    : reasons.unknownQuota}{" "}
                  · {reasons.load} {target.load}
                </p>
                {usage?.updatedAt ? (
                  <p>
                    {gt`Updated`} {new Date(usage.updatedAt).toLocaleString()}
                  </p>
                ) : null}
                {usage?.resetsAt ? (
                  <p>
                    {gt`Resets`} {new Date(usage.resetsAt).toLocaleString()}
                  </p>
                ) : null}
                <p>
                  {gt`API balance`} · {usage?.balance ?? gt`Unknown`}
                </p>
                <form
                  key={JSON.stringify([target.key, category, record])}
                  className="space-y-1.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    const read = (k: string) => String(data.get(k) ?? "").trim();
                    if (!["source", "version", "date", "conditions", "score"].every((k) => read(k)))
                      return;
                    const entry = {
                      key: target.key,
                      category,
                      source: read("source"),
                      version: read("version"),
                      date: read("date"),
                      conditions: read("conditions"),
                      score: Number(read("score")),
                      ...(read("price") ? { priceUsd: Number(read("price")) } : {}),
                    };
                    setBenchmarks((prev) => [
                      entry,
                      ...prev.filter((b) => b.key !== target.key || b.category !== category),
                    ]);
                  }}
                >
                  {(
                    [
                      ["source", gt`Benchmark source`],
                      ["version", gt`Version`],
                      ["conditions", gt`Evaluation conditions`],
                    ] as const
                  ).map(([key, label]) => (
                    <Input
                      key={key}
                      required
                      size="compact"
                      name={key}
                      placeholder={label}
                      aria-label={label}
                      defaultValue={record?.[key]}
                    />
                  ))}
                  <Input
                    type="date"
                    required
                    size="compact"
                    name="date"
                    aria-label={gt`Evaluation date`}
                    max={today}
                    defaultValue={record?.date}
                  />
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    step="any"
                    required
                    size="compact"
                    name="score"
                    aria-label={gt`Score (0–100)`}
                    placeholder={gt`Score (0–100)`}
                    defaultValue={record?.score}
                  />
                  <Input
                    type="number"
                    min={0}
                    step="any"
                    size="compact"
                    name="price"
                    placeholder={gt`USD per million input tokens`}
                    aria-label={gt`USD per million input tokens`}
                    defaultValue={record?.priceUsd}
                  />
                  <Button size="xs" type="submit">{gt`Save benchmark`}</Button>
                  {record ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        setBenchmarks((prev) =>
                          prev.filter((b) => b.key !== target.key || b.category !== category),
                        )
                      }
                    >{gt`Remove`}</Button>
                  ) : null}
                </form>
                <p className="text-muted-foreground">
                  {gt`Past results`} · {stats.successes}/{stats.count} · {gt`Rework`} {stats.rework}{" "}
                  · {stats.costUsd === null ? gt`Unknown` : "$" + stats.costUsd.toFixed(3)}
                </p>
                <form
                  key={JSON.stringify([target.key, category, past.length])}
                  className="flex flex-wrap gap-1"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const cost = String(new FormData(event.currentTarget).get("cost") ?? "").trim();
                    const submit = (event.nativeEvent as SubmitEvent).submitter;
                    if (!(submit instanceof HTMLButtonElement)) return;
                    setFeedback((prev) =>
                      [
                        ...prev,
                        {
                          key: target.key,
                          category,
                          success: submit.value === "pass",
                          rework: submit.value === "rework",
                          ...(cost ? { costUsd: Number(cost) } : {}),
                        },
                      ].slice(-500),
                    );
                  }}
                >
                  <Input
                    size="compact"
                    name="cost"
                    type="number"
                    step="any"
                    min={0}
                    placeholder={gt`Actual cost (USD, optional)`}
                    aria-label={gt`Actual cost (USD, optional)`}
                  />
                  <Button size="xs" type="submit" value="pass">{gt`Passed`}</Button>
                  <Button
                    size="xs"
                    variant="outline"
                    type="submit"
                    value="rework"
                  >{gt`Rework`}</Button>
                  <Button
                    size="xs"
                    variant="outline"
                    type="submit"
                    value="fail"
                  >{gt`Failed`}</Button>
                  {past.length > 0 ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      type="button"
                      onClick={() =>
                        setFeedback((prev) =>
                          prev.filter(
                            (_, i) =>
                              i !==
                              prev.findLastIndex(
                                (f) => f.key === target.key && f.category === category,
                              ),
                          ),
                        )
                      }
                    >{gt`Undo`}</Button>
                  ) : null}
                </form>
                <p className="text-muted-foreground">
                  <T>Manual records stay on this device.</T>
                </p>
              </details>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function useProjectPlan(threadRef: ScopedThreadRef) {
  return useLocalStorage(
    `skein:project-plan:v1:${scopedThreadKey(threadRef)}`,
    initialProjectPlan,
    ProjectPlanDraft,
  );
}

function ProjectRoles({ threadRef }: { threadRef: ScopedThreadRef }) {
  const [plan, setPlan] = useProjectPlan(threadRef);
  function update(patch: Pick<typeof plan, "design"> | Pick<typeof plan, "engineering">) {
    setPlan((current) => ({ ...current, ...patch }));
  }
  return (
    <div className="mt-2 grid gap-2">
      <label className="grid gap-1">
        <T>Design and review</T>
        <Input
          size="compact"
          value={plan.design}
          onChange={(event) => update({ design: event.currentTarget.value })}
        />
      </label>
      <label className="grid gap-1">
        <T>Engineering and testing</T>
        <Input
          size="compact"
          value={plan.engineering}
          onChange={(event) => update({ engineering: event.currentTarget.value })}
        />
      </label>
    </div>
  );
}
