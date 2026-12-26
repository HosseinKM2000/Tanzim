export type ContextualEntityType = "label" | "category" | "counterparty";

export type ContextualReturnTarget = {
  entityType: ContextualEntityType;
  returnTo: string;
  field: string;
  activeTab?: string;
  prefillName?: string;
  createdEntityId?: number;
  createdEntityName?: string;
  createdAt: number;
};

const STORAGE_KEY = "tanzim:contextual-return:v1";
const MAX_AGE_MS = 60 * 60 * 1000; // 1 hour

function readRaw(): string | null {
  try {
    return window.sessionStorage.getItem(STORAGE_KEY) ?? window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeRaw(value: string | null) {
  try {
    if (value == null) {
      window.sessionStorage.removeItem(STORAGE_KEY);
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(STORAGE_KEY, value);
      window.localStorage.setItem(STORAGE_KEY, value);
    }
  } catch {
    // Storage unavailable in restricted environments
  }
}

export function setContextualReturn(
  target: Omit<ContextualReturnTarget, "createdAt">,
): void {
  const payload: ContextualReturnTarget = {
    ...target,
    createdAt: Date.now(),
  };
  writeRaw(JSON.stringify(payload));
}

export function getContextualReturn(): ContextualReturnTarget | null {
  const raw = readRaw();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ContextualReturnTarget;
    if (
      !parsed ||
      typeof parsed.entityType !== "string" ||
      typeof parsed.returnTo !== "string" ||
      typeof parsed.field !== "string" ||
      typeof parsed.createdAt !== "number"
    ) {
      writeRaw(null);
      return null;
    }
    if (Date.now() - parsed.createdAt > MAX_AGE_MS) {
      writeRaw(null);
      return null;
    }
    return parsed;
  } catch {
    writeRaw(null);
    return null;
  }
}

export function completeContextualReturn(
  createdEntityId: number,
  createdEntityName?: string,
): string | null {
  const current = getContextualReturn();
  if (!current) return null;
  writeRaw(
    JSON.stringify({
      ...current,
      createdEntityId,
      createdEntityName,
    } satisfies ContextualReturnTarget),
  );
  return current.returnTo;
}

export function clearContextualReturn(): void {
  writeRaw(null);
}
