import { useCallback, useEffect, useRef, useState } from "react";
import {
  currentDraftScope,
  formDraftService,
  makeDraftKey,
} from "./form-draft-service";
import { notifyToast } from "@/shared/lib/notifications/toast";

type UsePersistentDraftOptions<T> = {
  formType: string;
  recordId?: string;
  schemaVersion?: number;
  enabled?: boolean;
  isMeaningful: (payload: T) => boolean;
  onRestore: (payload: T) => void;
  migrate?: (payload: unknown, fromVersion: number) => T | null;
};

export function usePersistentDraft<T>({
  formType,
  recordId = "new",
  schemaVersion = 1,
  enabled = true,
  isMeaningful,
  onRestore,
  migrate,
}: UsePersistentDraftOptions<T>) {
  const [hasDraft, setHasDraft] = useState(false);
  const [restored, setRestored] = useState(false);
  const [ready, setReady] = useState(false);

  const scope = enabled ? currentDraftScope(formType, recordId) : null;
  const draftKey = scope ? makeDraftKey(scope) : null;

  const timerRef = useRef<number | null>(null);
  const latestPayloadRef = useRef<T | null>(null);
  const lastSavedAtRef = useRef<number | undefined>(undefined);
  const onRestoreRef = useRef(onRestore);
  onRestoreRef.current = onRestore;
  const isMeaningfulRef = useRef(isMeaningful);
  isMeaningfulRef.current = isMeaningful;
  const migrateRef = useRef(migrate);
  migrateRef.current = migrate;

  useEffect(() => {
    if (!enabled || !scope || !draftKey) return;
    let active = true;

    void formDraftService.load<T>(scope)
      .then((record) => {
        if (!active || !record) return;
        if (record.schemaVersion > schemaVersion) {
          // Never silently delete a draft written by a newer app schema.
          return;
        }
        let payload: T | null = record.payload;
        if (record.schemaVersion < schemaVersion && migrateRef.current) {
          payload = migrateRef.current(record.payload, record.schemaVersion);
        }
        if (!payload || !isMeaningfulRef.current(payload)) return;

        lastSavedAtRef.current = record.updatedAt;
        setHasDraft(true);
        setRestored(true);
        onRestoreRef.current(payload);
        notifyToast.info("اطلاعات ثبت‌نشده بازیابی شد");
      })
      .finally(() => {
        if (active) setReady(true);
      });

    const unsubscribe = formDraftService.subscribeCrossTab(draftKey, (ev) => {
      if (ev.type === "cleared") {
        setHasDraft(false);
        lastSavedAtRef.current = ev.updatedAt;
      } else if (ev.type === "saved") {
        lastSavedAtRef.current = ev.updatedAt;
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [draftKey, enabled, schemaVersion]);

  const flushSave = useCallback(
    async (explicitPayload?: T) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const currentScope = enabled ? currentDraftScope(formType, recordId) : null;
      const payload = explicitPayload ?? latestPayloadRef.current;
      if (!currentScope || !payload) return;

      if (!isMeaningfulRef.current(payload)) {
        await formDraftService.clear(currentScope);
        setHasDraft(false);
        return;
      }

      const savedAt = await formDraftService.save(
        currentScope,
        schemaVersion,
        payload,
        lastSavedAtRef.current,
      );
      if (savedAt != null) {
        lastSavedAtRef.current = savedAt;
        setHasDraft(true);
      }
    },
    [enabled, formType, recordId, schemaVersion],
  );

  const scheduleSave = useCallback(
    (payload: T) => {
      if (!enabled) return;
      latestPayloadRef.current = payload;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void flushSave(payload);
      }, 350);
    },
    [enabled, flushSave],
  );

  const clearDraft = useCallback(async () => {
    latestPayloadRef.current = null;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const currentScope = currentDraftScope(formType, recordId);
    if (currentScope) {
      await formDraftService.clear(currentScope);
    }
    setHasDraft(false);
    setRestored(false);
  }, [formType, recordId]);

  useEffect(() => {
    if (!enabled) return;
    const onHide = () => {
      if (document.visibilityState === "hidden") {
        void flushSave();
      }
    };
    const onPageHide = () => {
      void flushSave();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      void flushSave();
    };
  }, [enabled, flushSave]);

  return {
    hasDraft,
    restored,
    ready,
    scheduleSave,
    flushSave,
    clearDraft,
  };
}
