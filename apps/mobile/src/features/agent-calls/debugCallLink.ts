import { voipCalls } from "../../../modules/t3-voip-call";
import { uuidv4 } from "../../lib/uuid";

const RING_MS = 30_000;

/** `debug/incoming-call?callId=…&callerName=…&callerThreadId=…&environmentId=…&expiresAt=…` */
export function debugCallPayload(path: string, nowMs: number): Record<string, unknown> | null {
  const [route = "", query = ""] = path.replace(/^\/+/, "").split("?");
  if (route.replace(/\/+$/, "") !== "debug/incoming-call") return null;
  const params = new Map(
    query
      .split("&")
      .filter((pair) => pair.includes("="))
      .map((pair) => {
        const [key = "", value = ""] = pair.split("=");
        return [decodeURIComponent(key), decodeURIComponent(value.replace(/\+/g, " "))];
      }),
  );
  const expiresAt = params.get("expiresAt");
  return {
    callId: params.get("callId") ?? uuidv4(),
    callerName: params.get("callerName") ?? "Dev call",
    callerThreadId: params.get("callerThreadId") ?? "dev-thread",
    environmentId: params.get("environmentId") ?? "",
    expiresAt:
      expiresAt === undefined
        ? new Date(nowMs + RING_MS).toISOString()
        : /^\d+$/.test(expiresAt)
          ? Number(expiresAt)
          : expiresAt,
  };
}

/** Dev builds ring a simulator, which gets no VoIP pushes, through the real PushKit path. */
export function takeDebugCallLink(path: string): boolean {
  const simulate = voipCalls?.simulateIncoming;
  if (!__DEV__ || simulate === undefined) return false;
  const payload = debugCallPayload(path, Date.now());
  if (payload === null) return false;
  void simulate(payload);
  return true;
}
