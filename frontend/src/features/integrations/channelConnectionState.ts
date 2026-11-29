import type { YCloudStatus } from "../../api/ycloud";

export function channelConnectionState(channel?: { status: string }) {
  if (!channel) return { key: "aiAgents.status.notConnected", tone: "neutral" } as const;
  switch (channel.status) {
    case "active": return { key: "aiAgents.status.connected", tone: "success" } as const;
    case "paused": return { key: "aiAgents.channel.paused", tone: "neutral" } as const;
    case "error": return { key: "aiAgents.status.error", tone: "warning" } as const;
    default: return { key: "aiAgents.status.setup", tone: "progress" } as const;
  }
}

export function ycloudConnectionState(data: YCloudStatus) {
  if (data.status === "connected") return channelConnectionState({ status: data.channel_status });
  if (!data.available) return { key: "integrations.ycloud.setupRequired", tone: "warning" } as const;
  if (data.status === "expired" && !data.pending_binding_events) return { key: "integrations.ycloud.expired", tone: "warning" } as const;
  if (data.status === "cancelled") return { key: "integrations.ycloud.cancelled", tone: "neutral" } as const;
  if (data.status === "pending" || data.pending_binding_events) {
    return data.error_code || data.failed_binding_events
      ? { key: "integrations.ycloud.bindingAttention", tone: "warning" } as const
      : { key: "integrations.ycloud.pending", tone: "progress" } as const;
  }
  return channelConnectionState();
}
