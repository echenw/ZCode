// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SubagentSessionControls } from "@/app-shell/SubagentSessionSidePane.js";
import type { SubagentSessionSidePaneTab } from "@/lib/workspaceSidePane.js";

const fixture = vi.hoisted(() => ({
  send: vi.fn(), release: vi.fn(),
  projection: { status: "live", snapshot: { subagents: { running: [{ childSessionId: "grandchild" }] } } },
}));
const layer = { acquire: vi.fn(() => ({ release: fixture.release })) };
vi.mock("@/v4/SessionPane.js", () => ({ SessionPane: () => null }));
vi.mock("@/v4/V4ConversationContext.js", () => ({
  V4PaneConversationProvider: ({ children }: { children: unknown }) => children,
  useV4Conversation: () => ({ layer, sendCommand: fixture.send }),
}));
vi.mock("@/v4/useConversationProjection.js", () => ({ useConversationProjection: () => fixture.projection }));
vi.mock("@/i18n/IntlProvider.js", () => ({ useZCodeIntl: () => ({ intl: { formatMessage: ({ id }: { id: string }) => id } }) }));
const tab: SubagentSessionSidePaneTab = { id: "child-pane", type: "subagent-session", workspaceKey: "workspace", workspacePath: "/workspace",
  rootSessionId: "root", parentSessionId: "actual-parent", childSessionId: "grandchild", subagentType: "general-purpose", title: "worker" };
beforeEach(() => {
  fixture.send.mockReset().mockResolvedValue({ status: "accepted" });
  fixture.release.mockClear(); layer.acquire.mockClear();
  fixture.projection.status = "live";
  fixture.projection.snapshot.subagents.running = [{ childSessionId: "grandchild" }];
});
afterEach(cleanup);

it("pauses the exact child through its root owner and releases the shared projection lease", async () => {
  const view = render(createElement(SubagentSessionControls, { tab }));
  fireEvent.click(view.getByTestId("subagent-user-stop"));
  await waitFor(() => expect(fixture.send).toHaveBeenCalledOnce());
  expect(fixture.send.mock.calls[0]![0]).toMatchObject({ type: "controlSubagent", sessionId: "root", payload: { action: "stop", childSessionId: "grandchild" } });
  expect(layer.acquire).toHaveBeenCalledWith("root");
  view.unmount(); expect(fixture.release).toHaveBeenCalledOnce();
});

it("submits Enter to the original child, then clears only the accepted draft", async () => {
  const view = render(createElement(SubagentSessionControls, { tab }));
  const input = view.getByTestId("subagent-user-input") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "continue the same agent" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(input.value).toBe(""));
  expect(fixture.send).toHaveBeenCalledOnce();
  expect(fixture.send.mock.calls[0]![0]).toMatchObject({ type: "controlSubagent", sessionId: "root", payload: { action: "send", childSessionId: "grandchild", text: "continue the same agent" } });
});

it("preserves a rejected draft and exposes the error for retry", async () => {
  fixture.send.mockResolvedValue({ status: "rejected", message: "Owner is unavailable" });
  const view = render(createElement(SubagentSessionControls, { tab }));
  const input = view.getByTestId("subagent-user-input") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "kept draft" } });
  fireEvent.click(view.getByTestId("subagent-user-send"));
  await waitFor(() => expect(view.getByRole("alert").textContent).toContain("Owner is unavailable"));
  expect(input.value).toBe("kept draft");
});

it("reuses the original command id after a transport failure with an unknown outcome", async () => {
  fixture.send.mockRejectedValueOnce(new Error("connection lost")).mockResolvedValue({ status: "accepted" });
  const view = render(createElement(SubagentSessionControls, { tab }));
  fireEvent.change(view.getByTestId("subagent-user-input"), { target: { value: "same task" } });
  fireEvent.click(view.getByTestId("subagent-user-send"));
  await waitFor(() => expect(view.getByRole("alert").textContent).toContain("connection lost"));
  fireEvent.click(view.getByTestId("subagent-user-send"));
  await waitFor(() => expect(fixture.send).toHaveBeenCalledTimes(2));
  expect(fixture.send.mock.calls[1]![0].commandId).toBe(fixture.send.mock.calls[0]![0].commandId);
});

it("does not submit IME or multiline Enter and blocks duplicate input while one command is pending", async () => {
  const response = Promise.withResolvers<{ status: string }>(); fixture.send.mockReturnValue(response.promise);
  const view = render(createElement(SubagentSessionControls, { tab }));
  const input = view.getByTestId("subagent-user-input");
  fireEvent.change(input, { target: { value: "one request" } });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(fixture.send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(fixture.send).toHaveBeenCalledOnce();
  await act(async () => response.resolve({ status: "accepted" }));
});

it("allows continuing an idle child but disables pause and all offline actions", () => {
  fixture.projection.snapshot.subagents.running = [];
  const view = render(createElement(SubagentSessionControls, { tab }));
  fireEvent.change(view.getByTestId("subagent-user-input"), { target: { value: "resume" } });
  expect((view.getByTestId("subagent-user-stop") as HTMLButtonElement).disabled).toBe(true);
  expect((view.getByTestId("subagent-user-send") as HTMLButtonElement).disabled).toBe(false);
  fixture.projection.status = "error"; view.rerender(createElement(SubagentSessionControls, { tab }));
  expect((view.getByTestId("subagent-user-input") as HTMLTextAreaElement).disabled).toBe(true);
  expect((view.getByTestId("subagent-user-send") as HTMLButtonElement).disabled).toBe(true);
});
