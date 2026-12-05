export type AnalyticsPayload = Record<string, unknown>;

export type AnalyticsEvent = {
  name: string;
  payload: AnalyticsPayload;
  timestamp: number;
};

type AnalyticsListener = (event: AnalyticsEvent) => void;

const listeners = new Set<AnalyticsListener>();

export function subscribeAnalytics(listener: AnalyticsListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function track(name: string, payload: AnalyticsPayload = {}): AnalyticsEvent {
  const event: AnalyticsEvent = {
    name,
    payload,
    timestamp: Date.now(),
  };

  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Analytics listeners must never break user interaction flows.
    }
  }

  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent<AnalyticsEvent>("tanzim:analytics", { detail: event }));
    } catch {
      // Ignore environments without CustomEvent support.
    }
  }

  return event;
}
