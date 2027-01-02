import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ArrowRightIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { useCompactionHistory } from "../../hooks/useCompactionHistory";
import * as DateTime from "effect/DateTime";
import { T, useGT } from "gt-react";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { ComposerControl } from "./ComposerControl";
import { Popover, PopoverTrigger, PopoverPopup, PopoverTitle } from "../ui/popover";

export function ComposerContextMeter({
  usage,
  onOpenUsage,
  threadRef,
}: {
  onOpenUsage: (() => void) | null;
  usage: ContextWindowSnapshot | null;
  threadRef: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const tokens = (n: number) => formatContextWindowTokens(n, locale);
  const percent = usage?.usedPercentage;
  const max = usage?.maxTokens;
  const used = usage?.usedTokens;
  const input = usage?.inputTokens;
  const output = usage?.outputTokens;
  const cached = usage?.cachedInputTokens;
  const segments =
    input != null && output != null && input + output === used
      ? [
          { label: gt`Input`, value: input, color: "bg-info" },
          { label: gt`Output`, value: output, color: "bg-success" },
        ]
      : [{ label: gt`Used`, value: used ?? 0, color: "bg-info" }];
  const [open, setOpen] = useState(false);
  const { history, isLoading, isError } = useCompactionHistory(threadRef, open);
  const percentText = percent != null ? gt`${{ used: Math.round(percent) }}% used` : null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        type="button"
        aria-label={gt`Context window`}
        aria-description={percentText ?? undefined}
        render={<ComposerControl size="xs" />}
      >
        <span className="flex h-2 w-6 overflow-hidden rounded-full bg-muted-foreground/20">
          {percent != null ? (
            <span
              className={percent >= 90 ? "bg-warning" : "bg-info"}
              style={{ width: percent + "%" }}
            />
          ) : (
            <span className="m-auto text-xs text-muted-foreground">–</span>
          )}
        </span>
      </PopoverTrigger>
      <PopoverPopup side="top" align="end" width="md">
        <div className="space-y-3 text-xs tabular-nums">
          <PopoverTitle>
            <T>Context window</T>
          </PopoverTitle>
          {usage && used != null ? (
            <>
              <div className="space-y-1.5">
                <div className="flex justify-between gap-2">
                  <span className="font-medium">{percentText ?? gt`Used`}</span>
                  <span>
                    {tokens(used)}
                    {max ? " / " + tokens(max) : null} <T>Tokens</T>
                  </span>
                </div>
                {max ? (
                  <div className="flex h-1.5 gap-px overflow-hidden rounded-full bg-muted-foreground/15">
                    {segments.map((s) => (
                      <span
                        key={s.label}
                        className={s.color}
                        style={{ width: (100 * s.value) / max + "%" }}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="space-y-2">
                {[
                  ...segments,
                  ...(max && usage.remainingTokens != null
                    ? [
                        {
                          label: gt`Available`,
                          value: usage.remainingTokens,
                          color: "bg-muted-foreground/25",
                        },
                      ]
                    : []),
                ].map((s) => (
                  <div key={s.label} className="flex items-center gap-2">
                    <span className={"size-2 rounded-xs " + s.color} />
                    <span className="me-auto">{s.label}</span>
                    <span>{s.value.toLocaleString(locale)}</span>
                    {max ? (
                      <span className="w-14 text-end text-muted-foreground">
                        {(s.value / max).toLocaleString(locale, {
                          style: "percent",
                          maximumFractionDigits: 1,
                        })}
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
              {cached != null ? (
                <div className="flex justify-between text-muted-foreground">
                  <T>Cached input</T>
                  <span>{cached.toLocaleString(locale)}</span>
                </div>
              ) : null}
              {usage.autoCompactThreshold != null ? (
                <div className="flex justify-between border-t pt-2">
                  <T>Auto-compaction threshold</T>
                  <span>{usage.autoCompactThreshold.toLocaleString(locale)}</span>
                </div>
              ) : null}
            </>
          ) : (
            <p className="text-muted-foreground">
              <T>No context usage reported yet.</T>
            </p>
          )}
          {isLoading || isError || history.length === 0 ? (
            <div className="flex justify-between gap-2 border-t pt-2" role="status">
              <T>Compaction history</T>
              <span className="text-muted-foreground">
                {isError ? gt`Unavailable` : isLoading ? gt`Loading…` : 0}
              </span>
            </div>
          ) : (
            <details className="border-t pt-2">
              <summary className="cursor-pointer">
                <T>Compaction history</T> · {history.length}
              </summary>
              {history.map((item) => (
                <div
                  key={item.id}
                  className="mt-2 flex justify-between gap-2 text-muted-foreground"
                >
                  <span>
                    {new Date(
                      DateTime.toEpochMillis(item.completedAt ?? item.updatedAt),
                    ).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" })}
                  </span>
                  {item.beforeTokenCount != null && item.afterTokenCount != null ? (
                    <span>
                      {tokens(item.beforeTokenCount)} → {tokens(item.afterTokenCount)}
                    </span>
                  ) : null}
                </div>
              ))}
            </details>
          )}
          {onOpenUsage ? (
            <div className="border-t pt-2">
              <Button
                type="button"
                variant="ghost-muted"
                size="sm"
                className="w-full justify-between"
                onClick={() => {
                  setOpen(false);
                  onOpenUsage();
                }}
              >
                <T>View full project usage</T>
                <ArrowRightIcon aria-hidden />
              </Button>
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
