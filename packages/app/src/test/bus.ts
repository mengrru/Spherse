import { act } from "@testing-library/react";
import { busScope, type BusChannelScope } from "@spherse/contracts";
import { useBusStore } from "../stores/bus-store";
import { createMockHostBridge } from "./host-bridge";
import { currentFakeRpc, installFakeRpc } from "./rpc";

export function stubMockBusSocket(): void {
  installFakeRpc({ autoAckSubscriptions: true });
  useBusStore.setState({ status: "idle", resumedAt: null });
}

export async function connectMockBus(): Promise<void> {
  await act(async () => {
    await useBusStore.getState().init(createMockHostBridge() as never);
  });
}

export function emitBusEvent(event: {
  channel: BusChannelScope;
  projectId: string;
  type: string;
  payload?: unknown;
}): void {
  act(() => {
    currentFakeRpc().transport.emit({
      type: "event",
      scope: busScope(event.projectId, event.channel),
      event: event.type,
      payload: event.payload,
      ts: Date.now(),
    });
  });
}

export function bumpBusResumedAt(): void {
  act(() => {
    useBusStore.setState({ resumedAt: (useBusStore.getState().resumedAt ?? 0) + 1 });
  });
}

export function teardownMockBus(): void {
  act(() => {
    useBusStore.getState().teardown();
    useBusStore.setState({ status: "idle", resumedAt: null });
  });
}
