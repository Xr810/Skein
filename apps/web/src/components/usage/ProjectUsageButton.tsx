import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { T } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Button } from "../ui/button";

export const ProjectUsageDialog = lazy(() => import("./ProjectUsageDialog"));

export function ProjectUsageButton({ projectRef }: { projectRef: ScopedProjectRef }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <T>View full project usage</T>
        <ArrowRightIcon aria-hidden />
      </Button>
      {open ? (
        <Suspense fallback={null}>
          <ProjectUsageDialog projectRef={projectRef} onClose={() => setOpen(false)} />
        </Suspense>
      ) : null}
    </>
  );
}
