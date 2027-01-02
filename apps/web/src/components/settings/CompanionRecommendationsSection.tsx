import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import type { CompanionExtrasView } from "./companionMemory.logic";
import {
  fetchCompanionRecommendations,
  type CompanionRecommendationItem,
} from "./companionEval.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type RecommendationsLoadState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | {
      readonly phase: "ready";
      readonly view: CompanionExtrasView<CompanionRecommendationItem[]>;
    };

export function CompanionRecommendationsSection({
  extrasReady,
}: {
  readonly extrasReady: boolean;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const [taskType, setTaskType] = useState("");
  const [load, setLoad] = useState<RecommendationsLoadState>({ phase: "idle" });
  const loadGeneration = useRef(0);

  const unknown = gt({ context: "companion eval field, value not reported" })`Unknown`;
  const yes = gt({ context: "companion eval flag, affirmative" })`Yes`;
  const no = gt({ context: "companion eval flag, negative" })`No`;
  const fieldOrUnknown = (value: string | null) => value ?? unknown;
  const flagOrUnknown = (value: boolean | null) => (value === null ? unknown : value ? yes : no);
  const reworkLabel = (value: string | null) => {
    if (value === "true") return yes;
    if (value === "false") return no;
    return fieldOrUnknown(value);
  };

  const readRecommendations = () => {
    if (!extrasReady) return;
    const generation = ++loadGeneration.current;
    setLoad({ phase: "loading" });
    void fetchCompanionRecommendations(taskType).then((view) => {
      if (loadGeneration.current !== generation) return;
      setLoad({ phase: "ready", view });
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Recommendations live on a local HTTP service outside React
  useEffect(() => {
    if (!extrasReady) return;
    const generation = ++loadGeneration.current;
    void fetchCompanionRecommendations(taskType).then((view) => {
      if (loadGeneration.current === generation) setLoad({ phase: "ready", view });
    });
    return () => {
      loadGeneration.current += 1;
    };
  }, [extrasReady, taskType]);

  const view = load.phase === "ready" ? load.view : null;
  const extrasMissing = view?.state === "missing";
  const items = view?.state === "ready" ? view.data : [];

  return (
    <SettingsSection
      id="companion-recommendations"
      title={gt({ context: "companion recommendations section" })`Recommendations`}
      description={gt`Inspect suggested models, alternatives, reasons, and the model actually used. This page does not change dispatch.`}
    >
      {!extrasReady ? (
        <SettingsRow
          title={gt`Recommendation extras`}
          description={gt`Companion recommendations stay off until the local service is running. Chat still works.`}
          status={gt({ context: "companion process state" })`Unavailable`}
        />
      ) : extrasMissing ? (
        <SettingsRow
          title={gt`Recommendation extras`}
          description={gt`This Companion does not expose recommendation extras yet. Status, management, memory, instructions, skills, benchmarks, and feedback still work. Chat still works.`}
          status={gt({ context: "companion process state" })`Unavailable`}
        />
      ) : (
        <SettingsRow
          {...setting("companion-recommendations")}
          description={gt`Reads do not need a write token. Compare success, rework, duration, and usage by task type. Missing values stay unknown.`}
        >
          <div className="space-y-2 px-3 pb-3 sm:px-4">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                size="sm"
                value={taskType}
                onChange={(event) => setTaskType(event.target.value)}
                placeholder={gt`Task type`}
                aria-label={gt`Task type`}
                className="min-w-40 flex-1"
              />
              <Button
                size="sm"
                variant="outline"
                onClick={readRecommendations}
                disabled={load.phase === "loading"}
              >
                <T>Refresh</T>
              </Button>
            </div>
            {load.phase === "loading" ? (
              <p className="text-xs text-muted-foreground">
                <T>Loading recommendations…</T>
              </p>
            ) : null}
            {view?.state === "unavailable" || view?.state === "error" ? (
              <p className="text-xs text-muted-foreground">
                {view.state === "error" && view.message
                  ? view.message
                  : gt`Companion recommendations could not be read.`}
              </p>
            ) : null}
            {view?.state === "ready" && items.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No model recommendations were reported.</T>
              </p>
            ) : null}
            <div role="list" className="space-y-2">
              {items.map((item) => (
                <div key={item.id} className="flex flex-col items-start gap-1 py-1">
                  <p className="text-sm wrap-anywhere">
                    {gt`Suggested ${{ suggested: fieldOrUnknown(item.suggested) }}`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {gt`Version ${{ version: fieldOrUnknown(item.version) }} · Date ${{ date: fieldOrUnknown(item.date) }} · Completion ${{ completion: flagOrUnknown(item.completion) }} · Rework ${{ rework: reworkLabel(item.rework) }} · Usage ${{ usage: fieldOrUnknown(item.usage) }}`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {gt`Task type ${{ taskType: fieldOrUnknown(item.taskType) }} · Actual ${{ actual: fieldOrUnknown(item.actual) }} · Success ${{ success: fieldOrUnknown(item.successRate) }} · Duration ${{ duration: fieldOrUnknown(item.duration) }}`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {gt`Alternatives ${{ alternatives: item.alternatives.length > 0 ? item.alternatives.join(", ") : unknown }}`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {gt`Reasons ${{ reasons: item.reasons.length > 0 ? item.reasons.join(", ") : unknown }}`}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </SettingsRow>
      )}
    </SettingsSection>
  );
}
