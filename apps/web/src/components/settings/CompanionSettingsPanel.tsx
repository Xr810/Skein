import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { Link } from "@tanstack/react-router";
import { InfoIcon, TriangleAlertIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Input } from "../ui/input";
import { WorkerRoutingSettings } from "./WorkerRoutingSettings";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  COMPANION_INSTALL_COMMAND,
  COMPANION_MCP_COMMAND,
  COMPANION_STATUS_COMMAND,
  checkCompanionWriteAccess,
  companionFrontendKind,
  fetchCompanionPage,
  readCompanionFlag,
  restartCompanion,
  pairCompanion,
  type CompanionFlag,
  type CompanionManageView,
  type CompanionPageView,
  type CompanionView,
  type CompanionWriteCheckResult,
} from "./companionSettings.logic";
import { CompanionBenchmarksSection } from "./CompanionBenchmarksSection";
import { CompanionFeedbackSection } from "./CompanionFeedbackSection";
import { CompanionInstructionsSection } from "./CompanionInstructionsSection";
import { CompanionMemorySection } from "./CompanionMemorySection";
import { CompanionRecommendationsSection } from "./CompanionRecommendationsSection";
import { CompanionSkillsSection } from "./CompanionSkillsSection";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type CompanionLoadState =
  | { readonly phase: "checking" }
  | { readonly phase: "ready"; readonly page: CompanionPageView };

type CompanionWriteCheckState =
  | { readonly phase: "idle" }
  | { readonly phase: "checking" }
  | { readonly phase: "done"; readonly result: CompanionWriteCheckResult };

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
  switch (load.page.companion.state) {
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

function writeCheckStatus(
  state: CompanionWriteCheckState,
  labels: {
    readonly checking: string;
    readonly allowed: string;
    readonly refused: string;
    readonly session: string;
    readonly missing: string;
    readonly unavailable: string;
    readonly failed: string;
  },
): string | undefined {
  if (state.phase === "idle") return undefined;
  if (state.phase === "checking") return labels.checking;
  if (state.result.ok) return labels.allowed;
  if (state.result.message) return state.result.message;
  switch (state.result.code) {
    case "forbidden":
      return labels.refused;
    case "session":
      return labels.session;
    case "missing":
      return labels.missing;
    case "unavailable":
      return labels.unavailable;
    case "write":
      return labels.failed;
  }
}

export function CompanionSettingsPanel() {
  const gt = useGT();
  const messages = useMessages();
  const setting = useSearchableSetting();
  const [load, setLoad] = useState<CompanionLoadState>({ phase: "checking" });
  const [code, setCode] = useState("");
  const [pairFailed, setPairFailed] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [writeCheck, setWriteCheck] = useState<CompanionWriteCheckState>({ phase: "idle" });
  const loadGeneration = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Companion is a local HTTP service outside React, so the page reads it on mount
  useEffect(() => {
    const generation = ++loadGeneration.current;
    void fetchCompanionPage()
      .then((page) => {
        if (loadGeneration.current === generation) setLoad({ phase: "ready", page });
      })
      .catch(() => {
        if (loadGeneration.current === generation) {
          setLoad({
            phase: "ready",
            page: { companion: { state: "unavailable" }, manage: { state: "unavailable" } },
          });
        }
      });
    return () => {
      loadGeneration.current += 1;
    };
  }, []);

  const page = load.phase === "ready" ? load.page : null;
  const view: CompanionView | null = page?.companion ?? null;
  const manage: CompanionManageView | null = page?.manage ?? null;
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
  const manageReady = manage?.state === "ready" ? manage : null;
  const mcpCommand = manageReady?.mcpCommand ?? COMPANION_MCP_COMMAND;
  const extrasReady = reachable && !down && !officialFrontend && manageReady !== null;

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
  const { copyToClipboard: copyMcpCommand, isCopied: mcpCopied } = useCopyToClipboard({
    target: {
      target: "MCP command",
      unavailableMessage: msg("Clipboard API is unavailable while copying the MCP command."),
      failureMessage: msg("Failed to copy the MCP command to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy the MCP command`,
          description: thrownErrorMessage(error, messages),
        }),
      );
    },
  });

  const retry = () => {
    const generation = ++loadGeneration.current;
    setLoad({ phase: "checking" });
    setWriteCheck({ phase: "idle" });
    void fetchCompanionPage()
      .then((page) => {
        if (loadGeneration.current === generation) setLoad({ phase: "ready", page });
      })
      .catch(() => {
        if (loadGeneration.current === generation) {
          setLoad({
            phase: "ready",
            page: { companion: { state: "unavailable" }, manage: { state: "unavailable" } },
          });
        }
      });
  };

  const restart = () => {
    if (!reachable || restarting) return;
    setRestarting(true);
    const generation = ++loadGeneration.current;
    setLoad({ phase: "checking" });
    setWriteCheck({ phase: "idle" });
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
          const page = await fetchCompanionPage();
          if (loadGeneration.current !== generation) return;
          if (page.companion.state === "running" || attempt === 3) {
            setLoad({ phase: "ready", page });
            return;
          }
        }
      })
      .catch(() => {
        if (loadGeneration.current === generation) {
          setLoad({
            phase: "ready",
            page: { companion: { state: "unavailable" }, manage: { state: "unavailable" } },
          });
        }
      })
      .finally(() => setRestarting(false));
  };

  const runWriteCheck = () => {
    if (!extrasReady || writeCheck.phase === "checking") return;
    const generation = loadGeneration.current;
    setWriteCheck({ phase: "checking" });
    void checkCompanionWriteAccess()
      .then((result) => {
        if (loadGeneration.current !== generation) return;
        setWriteCheck({ phase: "done", result });
        if (result.ok) return;
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Companion refused write access`,
            description:
              result.message ??
              (result.code === "unavailable"
                ? gt`Companion is unavailable.`
                : result.code === "session"
                  ? gt`Companion refused a write session.`
                  : result.code === "missing"
                    ? gt`Companion management extras are unavailable.`
                    : result.code === "forbidden"
                      ? gt`Companion refused the write token.`
                      : gt`Companion could not complete the write check.`),
          }),
        );
      })
      .catch(() => {
        if (loadGeneration.current !== generation) return;
        setWriteCheck({ phase: "done", result: { ok: false, code: "unavailable" } });
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Companion refused write access`,
            description: gt`Companion is unavailable.`,
          }),
        );
      });
  };

  const yes = gt({ context: "companion flag, affirmative" })`Yes`;
  const no = gt({ context: "companion flag, negative" })`No`;
  const allowed = gt({ context: "companion permission, granted" })`Allowed`;
  const denied = gt({ context: "companion permission, refused" })`Not granted`;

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
        {!extrasReady && !officialFrontend ? (
          <SettingsRow title={gt`Pair Companion`} description={COMPANION_INSTALL_COMMAND + " pair"}>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="password"
                autoComplete="off"
                aria-label={gt`Pairing code`}
                placeholder={gt`Pairing code`}
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
              <Button
                size="sm"
                disabled={!code.trim()}
                onClick={async () => {
                  const ok = await pairCompanion(code);
                  setCode("");
                  setPairFailed(!ok);
                  if (ok) retry();
                }}
              >
                <T>Pair</T>
              </Button>
              {pairFailed ? (
                <span role="alert">
                  <T>Pairing failed</T>
                </span>
              ) : null}
            </div>
          </SettingsRow>
        ) : null}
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
        id="companion-management"
        title={gt`Management`}
        description={
          <T>
            Read Companion extras from this page. Write actions need a local session token. Provider
            login, MCP configuration, and OAuth stay on{" "}
            <Link to="/settings/providers" className="underline underline-offset-2">
              Providers
            </Link>{" "}
            and{" "}
            <Link to="/settings/tools" className="underline underline-offset-2">
              Tools
            </Link>
            .
          </T>
        }
      >
        {load.phase === "ready" && extrasReady && manageReady === null ? (
          <SettingsRow
            title={gt`Management extras`}
            description={gt`This Companion does not expose management extras yet. Status and recovery still work. Chat still works.`}
            status={gt({ context: "companion process state" })`Unavailable`}
          />
        ) : null}
        {manageReady ? (
          <>
            <SettingsRow
              title={gt`Read access`}
              description={gt`Read-only checks run without a write token.`}
              status={manageReady.read ? allowed : denied}
            />
            <SettingsRow
              title={gt`Write access`}
              description={gt`Write actions request a session token and send it as a Bearer token.`}
              status={manageReady.write ? allowed : denied}
            />
            {manageReady.lastError ? (
              <SettingsRow title={gt`Management last error`} status={manageReady.lastError} />
            ) : null}
          </>
        ) : null}
        <SettingsRow
          {...setting("companion-mcp-command")}
          description={gt`Run this in Terminal, or add it in T3 Tools. This page does not change MCP settings.`}
          status={
            <code className="break-all text-xs" dir="ltr">
              {mcpCommand}
            </code>
          }
          control={
            <Button
              size="sm"
              variant="outline"
              onClick={() => copyMcpCommand(mcpCommand, undefined)}
            >
              {mcpCopied ? <T>Copied</T> : <T>Copy MCP command</T>}
            </Button>
          }
        />
        <SettingsRow
          {...setting("companion-write-check")}
          description={gt`Ask Companion to confirm write access. A refused write stays refused.`}
          status={writeCheckStatus(writeCheck, {
            checking: gt`Checking write access…`,
            allowed: gt`Write allowed`,
            refused: gt`Write refused`,
            session: gt`Write session refused`,
            missing: gt`Management extras unavailable`,
            unavailable: gt`Companion unavailable`,
            failed: gt`Write check failed`,
          })}
          control={
            <Button
              size="sm"
              variant="outline"
              onClick={runWriteCheck}
              disabled={!extrasReady || writeCheck.phase === "checking"}
            >
              <T>Check write access</T>
            </Button>
          }
        />
      </SettingsSection>

      <WorkerRoutingSettings ready={extrasReady} />
      <CompanionMemorySection extrasReady={extrasReady} />
      <CompanionInstructionsSection extrasReady={extrasReady} />
      <CompanionSkillsSection extrasReady={extrasReady} />
      <CompanionBenchmarksSection extrasReady={extrasReady} />
      <CompanionFeedbackSection extrasReady={extrasReady} />
      <CompanionRecommendationsSection extrasReady={extrasReady} />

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
