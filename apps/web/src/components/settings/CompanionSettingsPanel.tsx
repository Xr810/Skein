import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { InfoIcon, TriangleAlertIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  COMPANION_INSTALL_COMMAND,
  COMPANION_STATUS_COMMAND,
  companionFrontendKind,
  fetchCompanionView,
  readCompanionFlag,
  restartCompanion,
  type CompanionFlag,
  type CompanionView,
} from "./companionSettings.logic";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type CompanionLoadState =
  | { readonly phase: "checking" }
  | { readonly phase: "ready"; readonly view: CompanionView };

function flagLabel(flag: CompanionFlag, yes: string, no: string): string {
  return flag.kind === "boolean" ? (flag.value ? yes : no) : flag.value;
}

function companionStateLabel(
  load: CompanionLoadState,
  labels: {
    readonly checking: string;
    readonly running: string;
    readonly stopped: string;
    readonly unavailable: string;
    readonly incompatible: string;
  },
): string {
  if (load.phase === "checking") return labels.checking;
  switch (load.view.state) {
    case "running":
      return labels.running;
    case "stopped":
      return labels.stopped;
    case "unavailable":
      return labels.unavailable;
    case "incompatible":
      return labels.incompatible;
  }
}

export function CompanionSettingsPanel() {
  const gt = useGT();
  const messages = useMessages();
  const setting = useSearchableSetting();
  const [load, setLoad] = useState<CompanionLoadState>({ phase: "checking" });
  const [restarting, setRestarting] = useState(false);
  const loadGeneration = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Companion is a local HTTP service outside React, so the page reads it on mount
  useEffect(() => {
    const generation = ++loadGeneration.current;
    void fetchCompanionView()
      .then((view) => {
        if (loadGeneration.current === generation) setLoad({ phase: "ready", view });
      })
      .catch(() => {
        if (loadGeneration.current === generation) {
          setLoad({ phase: "ready", view: { state: "unavailable" } });
        }
      });
    return () => {
      loadGeneration.current += 1;
    };
  }, []);

  const view = load.phase === "ready" ? load.view : null;
  const status = view && view.state !== "unavailable" ? view.status : null;
  const health = view && view.state !== "unavailable" ? view.health : null;
  const frontendKind = companionFrontendKind(status?.frontend);
  const officialFrontend = frontendKind === "official" || frontendKind === "other";
  const reachable = view !== null && view.state !== "unavailable";
  const down =
    view?.state === "unavailable" || view?.state === "stopped" || view?.state === "incompatible";
  const t3App = readCompanionFlag(status?.t3App);
  const t3Service = readCompanionFlag(status?.t3Service);
  const shouldRun = readCompanionFlag(status?.shouldRun);
  const port = readCompanionFlag(status?.port);
  const lastError = readCompanionFlag(status?.lastError);
  const version = health?.version ?? status?.version;
  const api = health?.api ?? status?.api;
  const frontend = readCompanionFlag(status?.frontend);

  const { copyToClipboard: copyInstallCommand, isCopied: installCopied } = useCopyToClipboard({
    target: {
      target: "install command",
      unavailableMessage: msg("Clipboard API is unavailable while copying the install command."),
      failureMessage: msg("Failed to copy the install command to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy the install command`,
          description: thrownErrorMessage(error, messages),
        }),
      );
    },
  });
  const { copyToClipboard: copyStatusCommand, isCopied: statusCopied } = useCopyToClipboard({
    target: {
      target: "status command",
      unavailableMessage: msg("Clipboard API is unavailable while copying the status command."),
      failureMessage: msg("Failed to copy the status command to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy the status command`,
          description: thrownErrorMessage(error, messages),
        }),
      );
    },
  });

  const retry = () => {
    const generation = ++loadGeneration.current;
    setLoad({ phase: "checking" });
    void fetchCompanionView()
      .then((view) => {
        if (loadGeneration.current === generation) setLoad({ phase: "ready", view });
      })
      .catch(() => {
        if (loadGeneration.current === generation) {
          setLoad({ phase: "ready", view: { state: "unavailable" } });
        }
      });
  };

  const restart = () => {
    if (!reachable || restarting) return;
    setRestarting(true);
    const generation = ++loadGeneration.current;
    setLoad({ phase: "checking" });
    void restartCompanion()
      .then(async (result) => {
        if (loadGeneration.current !== generation) return;
        if (!result.ok) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not restart Companion`,
              description:
                result.code === "unavailable"
                  ? gt`Companion is unavailable.`
                  : result.code === "session"
                    ? gt`Companion refused a restart session.`
                    : gt`Companion could not restart.`,
            }),
          );
        }
        // The watcher brings the worker back on its next check, so wait briefly before reading status.
        for (let attempt = 0; attempt < 4; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          if (loadGeneration.current !== generation) return;
          const view = await fetchCompanionView();
          if (loadGeneration.current !== generation) return;
          if (view.state === "running" || attempt === 3) {
            setLoad({ phase: "ready", view });
            return;
          }
        }
      })
      .catch(() => {
        if (loadGeneration.current === generation) {
          setLoad({ phase: "ready", view: { state: "unavailable" } });
        }
      })
      .finally(() => setRestarting(false));
  };

  const yes = gt({ context: "companion flag, affirmative" })`Yes`;
  const no = gt({ context: "companion flag, negative" })`No`;

  return (
    <SettingsPageContainer
      banner={
        <>
          {view?.state === "unavailable" ? (
            <Alert variant="warning" controlAlignment="first-line">
              <TriangleAlertIcon />
              <AlertTitle>
                <T>Companion is unavailable</T>
              </AlertTitle>
              <AlertDescription>
                <T>
                  Chat still works. Companion extras stay off until the local service is running.
                </T>
              </AlertDescription>
            </Alert>
          ) : null}
          {view?.state === "incompatible" ? (
            <Alert variant="warning" controlAlignment="first-line">
              <TriangleAlertIcon />
              <AlertTitle>
                <T>Companion API is incompatible</T>
              </AlertTitle>
              <AlertDescription>
                <T>
                  This Skein frontend expects Companion API 1. Chat still works with the official
                  app.
                </T>
              </AlertDescription>
            </Alert>
          ) : null}
          {officialFrontend ? (
            <Alert variant="info" controlAlignment="first-line">
              <InfoIcon />
              <AlertTitle>
                <T>Official frontend</T>
              </AlertTitle>
              <AlertDescription>
                <T>
                  Companion extras stay off while T3 Code is using the official frontend. Switch
                  back to Skein to use them. Chat still works.
                </T>
              </AlertDescription>
            </Alert>
          ) : null}
        </>
      }
    >
      <SettingsSection
        id="companion-status"
        title={gt`Status`}
        description={gt`Skein Companion is optional. Official chat keeps working when it is down.`}
      >
        <SettingsRow
          {...setting("companion-status")}
          description={gt`Whether the local Companion service is running on this Mac.`}
          status={companionStateLabel(load, {
            checking: gt`Checking Companion…`,
            running: gt({ context: "companion process state" })`Running`,
            stopped: gt({ context: "companion process state" })`Stopped`,
            unavailable: gt({ context: "companion process state" })`Unavailable`,
            incompatible: gt`Incompatible API`,
          })}
        />
        {version ? <SettingsRow title={gt`Version`} status={version} /> : null}
        {api !== undefined ? (
          <SettingsRow
            title={gt({ context: "companion HTTP API version" })`API`}
            status={String(api)}
          />
        ) : null}
        {port ? <SettingsRow title={gt`Port`} status={flagLabel(port, yes, no)} /> : null}
        {t3App ? (
          <SettingsRow
            title={gt`T3 app`}
            description={gt`Whether T3 Code is open, as reported by Companion.`}
            status={flagLabel(t3App, yes, no)}
          />
        ) : null}
        {t3Service ? (
          <SettingsRow
            title={gt`Background service`}
            description={gt`Whether the T3 background service is running, as reported by Companion.`}
            status={flagLabel(t3Service, yes, no)}
          />
        ) : null}
        {shouldRun ? (
          <SettingsRow
            title={gt`Should run`}
            description={gt`Whether Companion currently intends to keep running.`}
            status={flagLabel(shouldRun, yes, no)}
          />
        ) : null}
        {frontend ? (
          <SettingsRow
            title={gt`Frontend`}
            description={gt`The frontend Companion sees for this Mac.`}
            status={flagLabel(frontend, yes, no)}
          />
        ) : null}
        {lastError?.kind === "text" ? (
          <SettingsRow title={gt`Last error`} status={lastError.value} />
        ) : null}
      </SettingsSection>

      <SettingsSection
        id="companion-recovery"
        title={gt`Recovery`}
        description={
          down
            ? gt`Chat still works without Companion. Install or start the local copy with the command below.`
            : gt`Retry the status check, restart Companion, or copy a command to run in Terminal.`
        }
      >
        <SettingsRow
          {...setting("companion-retry")}
          description={gt`Check Companion again without leaving Settings.`}
          control={
            <Button
              size="sm"
              variant="outline"
              onClick={retry}
              disabled={load.phase === "checking"}
            >
              <T>Retry</T>
            </Button>
          }
        />
        <SettingsRow
          {...setting("companion-restart")}
          description={gt`Ask the local Companion service to restart.`}
          control={
            <Button
              size="sm"
              variant="outline"
              onClick={restart}
              disabled={!reachable || restarting}
            >
              <T>Restart Companion</T>
            </Button>
          }
        />
        <SettingsRow
          {...setting("companion-install-command")}
          description={gt`Install or repair the installed Companion copy.`}
          status={
            <code className="break-all text-xs" dir="ltr">
              {COMPANION_INSTALL_COMMAND}
            </code>
          }
          control={
            <Button
              size="sm"
              variant="outline"
              onClick={() => copyInstallCommand(COMPANION_INSTALL_COMMAND, undefined)}
            >
              {installCopied ? <T>Copied</T> : <T>Copy install command</T>}
            </Button>
          }
        />
        <SettingsRow
          {...setting("companion-status-command")}
          description={gt`Print Companion status from Terminal.`}
          status={
            <code className="break-all text-xs" dir="ltr">
              {COMPANION_STATUS_COMMAND}
            </code>
          }
          control={
            <Button
              size="sm"
              variant="outline"
              onClick={() => copyStatusCommand(COMPANION_STATUS_COMMAND, undefined)}
            >
              {statusCopied ? <T>Copied</T> : <T>Copy status command</T>}
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
