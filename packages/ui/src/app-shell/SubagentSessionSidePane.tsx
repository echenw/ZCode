import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { createCommandEnvelope } from "@/v4/commandFactory.js";
import type { SessionLease } from "@/v4/sessionDataLayer.js";
import { useConversationProjection } from "@/v4/useConversationProjection.js";
import type { CommandEnvelope } from "@zcode/shared/zcode-protocol-v4";
import type { MessageFileLinkTarget } from "@/components/ai-elements/message.js";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
import type {
  OpenScopedSubagentSideTabRequest,
  OpenBackgroundBashSideTabRequest,
  SubagentSessionSidePaneTab,
} from "@/lib/workspaceSidePane.js";
import type { PaneWorkspaceScope } from "@/v4/paneLayoutStore.js";
import { SessionPane } from "@/v4/SessionPane.js";
import { V4PaneConversationProvider, useV4Conversation } from "@/v4/V4ConversationContext.js";

export const SubagentSessionSidePane = memo(function SubagentSessionSidePane({
  tab,
  focused,
  compactForRemoteControl = false,
  onOpenBrowserUrl,
  onOpenCodeViewer,
  onOpenFileLink,
  onOpenSubagentSession,
  onOpenBackgroundBash,
}: {
  tab: SubagentSessionSidePaneTab;
  focused: boolean;
  compactForRemoteControl?: boolean;
  onOpenBrowserUrl?: (url: string) => void;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenBackgroundBash?: (request: OpenBackgroundBashSideTabRequest) => void;
  onOpenSubagentSession: (request: OpenScopedSubagentSideTabRequest) => void;
}) {
  const scope = useMemo<PaneWorkspaceScope>(
    () => ({
      workspacePath: tab.workspacePath,
      ...(tab.workspaceIdentity ? { workspaceIdentity: tab.workspaceIdentity } : {}),
      ...(tab.remoteSessionId ? { remoteSessionId: tab.remoteSessionId } : {}),
    }),
    [tab.remoteSessionId, tab.workspaceIdentity, tab.workspacePath],
  );

  return (
    <V4PaneConversationProvider scope={scope}>
      <div className="flex h-full min-h-0 flex-col">
        <div className="min-h-0 flex-1">
      <SessionPane
        paneId={tab.id}
        sessionId={tab.childSessionId}
        openTrigger="subagent"
        rootSessionId={tab.rootSessionId}
        readOnly
        allowWorkspaceFileRewind
        compactForRemoteControl={compactForRemoteControl}
        focused={focused}
        telemetryVisible={focused}
        workspacePath={tab.workspacePath}
        workspaceIdentity={tab.workspaceIdentity}
        remoteSessionId={tab.remoteSessionId}
        onOpenBrowserUrl={onOpenBrowserUrl}
        onOpenCodeViewer={onOpenCodeViewer}
        onOpenFileLink={onOpenFileLink}
        onOpenSubagentSession={onOpenSubagentSession}
        onOpenBackgroundBash={onOpenBackgroundBash}
      />
        </div>
        <SubagentSessionControls key={tab.childSessionId} tab={tab} />
      </div>
    </V4PaneConversationProvider>
  );
});

export function SubagentSessionControls({ tab }: { tab: SubagentSessionSidePaneTab }) {
  const { intl } = useZCodeIntl();
  const { layer, sendCommand } = useV4Conversation();
  const [lease, setLease] = useState<SessionLease | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const uncertainCommand = useRef<{ action: "send" | "stop"; text: string; envelope: CommandEnvelope } | null>(null);
  useEffect(() => {
    const next = layer.acquire(tab.rootSessionId);
    setLease(next);
    return () => next.release();
  }, [layer, tab.rootSessionId]);
  const state = useConversationProjection(lease);
  const ready = state.status === "live" && Boolean(state.snapshot);
  const running = state.snapshot?.subagents?.running.some((agent) => agent.childSessionId === tab.childSessionId) === true;
  const message = (id: string) => intl.formatMessage({ id: `subagentControl.${id}` });
  const submit = async (action: "send" | "stop") => {
    if (inFlight.current || !ready || (action === "send" && !text.trim())) return;
    const submitted = text;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      // 详情仍只读。控制发给原 Root，由同根 task Owner 准入，不能 sendText 到 child 激活第二个 runtime。
      const previous = uncertainCommand.current;
      const envelope = previous?.action === action && previous.text === submitted ? previous.envelope : createCommandEnvelope({ type: "controlSubagent", sessionId: tab.rootSessionId,
        payload: action === "stop" ? { action, childSessionId: tab.childSessionId }
          : { action, childSessionId: tab.childSessionId, text: submitted } });
      // 传输断开不代表命令未生效；同一草稿重试复用 commandId，由原 Host ledger 去重。
      uncertainCommand.current = { action, text: submitted, envelope };
      const ack = await sendCommand(envelope);
      uncertainCommand.current = null;
      if (ack.status !== "accepted") throw new Error(ack.message || message("error"));
      if (action === "send") setText((current) => current === submitted ? "" : current);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : message("error"));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <form data-testid="subagent-user-controls" data-child-session-id={tab.childSessionId}
      className="shrink-0 space-y-2 border-t border-[var(--color-border)] bg-[var(--color-panel)] p-3"
      aria-busy={busy} onSubmit={(event) => { event.preventDefault(); void submit("send"); }}>
      <Textarea data-testid="subagent-user-input" aria-label={message("inputLabel")} placeholder={message("placeholder")}
        rows={2} value={text} disabled={!ready} onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault(); void submit("send");
          }
        }} />
      {error ? <p role="alert" className="text-ui-caption text-[var(--color-danger)]">{error}</p> : null}
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="outline" size="sm" data-testid="subagent-user-stop"
          disabled={!ready || !running || busy} onClick={() => { void submit("stop"); }}>{message("pause")}</Button>
        <Button type="submit" size="sm" data-testid="subagent-user-send" disabled={!ready || !text.trim() || busy}>{message("send")}</Button>
      </div>
    </form>
  );
}
