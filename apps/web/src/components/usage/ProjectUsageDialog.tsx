import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { readProjectUsage } from "@t3tools/client-runtime/state/project-usage";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useProject } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { ProjectUsageDetails } from "./ProjectUsageDetails";

const projectUsageAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "project-usage",
  idleTtlMs: 0,
  staleTimeMs: 0,
  execute: readProjectUsage,
});

export default function ProjectUsageDialog({
  projectRef,
  onOpenThread,
  onClose,
}: {
  projectRef: ScopedProjectRef;
  onOpenThread?: (id: ThreadId) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const project = useProject(projectRef);
  const { environmentId, projectId } = projectRef;
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    allowed ? projectUsageAtom({ environmentId, input: { projectId } }) : null,
  );
  const open = (id: ThreadId) => {
    onClose();
    if (onOpenThread) onOpenThread(id);
    else
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, id)),
      });
  };
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <DialogTitle>{gt`Project usage`}</DialogTitle>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Refresh`}
              disabled={!allowed || query.isPending}
              onClick={query.refresh}
            >
              <RefreshCwIcon aria-hidden />
            </Button>
          </div>
          <DialogDescription>
            <span className="block truncate">{project?.title ?? projectId}</span>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {!allowed || query.error ? (
            <p role="alert" className="text-sm text-muted-foreground">
              {query.error ?? gt`Unavailable`}
            </p>
          ) : !query.data ? (
            <p role="status" className="text-sm text-muted-foreground">{gt`Loading…`}</p>
          ) : (
            <>
              {query.data.partial ? (
                <p role="status" className="text-sm text-muted-foreground">
                  <T>Some records are unavailable. Totals may be incomplete.</T>
                </p>
              ) : null}
              <ProjectUsageDetails usage={query.data} onOpenThread={open} />
              <p className="text-xs leading-relaxed text-muted-foreground">
                <T>
                  Includes archived threads and separately metered subagents. Only finished turns
                  with complete token counts are included. Files are counted once per workspace
                  across recorded checkpoints.
                </T>
                {query.data.additional > 0 ? (
                  <>
                    {" "}
                    <T>Additional usage can include internal subagents and context compaction.</T>
                  </>
                ) : null}
              </p>
            </>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
