export type SseTopic =
  | "ticket"
  | "notification"
  | "approval"
  | "attendance"
  | "session"
  | "stock";

type TopicHandler = (payload: any) => void;

const topicListeners = new Map<SseTopic, Set<TopicHandler>>();
let sharedSource: EventSource | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

function attachEventSource(): void {
  if (typeof window === "undefined" || typeof EventSource === "undefined") return;
  if (sharedSource) return;

  const url = "/api/v1/events/stream";
  const src = new EventSource(url, { withCredentials: true });
  sharedSource = src;

  const topics: SseTopic[] = ["ticket", "notification", "approval", "attendance", "session", "stock"];
  for (const topic of topics) {
    src.addEventListener(topic, (ev: MessageEvent) => {
      let data: any = null;
      try {
        data = ev.data ? JSON.parse(ev.data) : null;
      } catch {
        data = null;
      }
      const handlers = topicListeners.get(topic);
      if (handlers) {
        handlers.forEach((fn) => {
          try {
            fn(data);
          } catch {
            // isolate subscriber errors
          }
        });
      }
    });
  }

  src.onerror = () => {
    try {
      src.close();
    } catch {
      // ignore close errors
    }
    sharedSource = null;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (Array.from(topicListeners.values()).some((set) => set.size > 0)) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        attachEventSource();
      }, 5000);
    }
  };
}

function maybeCloseEventSource(): void {
  const hasAny = Array.from(topicListeners.values()).some((set) => set.size > 0);
  if (!hasAny) {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (sharedSource) {
      try {
        sharedSource.close();
      } catch {
        // ignore
      }
      sharedSource = null;
    }
  }
}

/**
 * Subscribes a UI view to the authenticated `/api/v1/events/stream` SSE multiplex
 * and returns a clean unsubscribe function. Uses one shared connection per browser tab.
 */
export function subscribeSseTopics(
  topics: SseTopic | SseTopic[],
  handler: TopicHandler
): () => void {
  const list = Array.isArray(topics) ? topics : [topics];
  for (const topic of list) {
    let set = topicListeners.get(topic);
    if (!set) {
      set = new Set();
      topicListeners.set(topic, set);
    }
    set.add(handler);
  }
  attachEventSource();

  return () => {
    for (const topic of list) {
      topicListeners.get(topic)?.delete(handler);
    }
    maybeCloseEventSource();
  };
}
