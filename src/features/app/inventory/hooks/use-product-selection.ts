import { useCallback, useEffect, useRef, useState } from "react";
import { accessState } from "@/shared/access/access-state";

function selectionOwner() {
  const user = accessState.user();
  return user ? `${user.id}:${user.store_id ?? user.id}` : null;
}

export function useProductSelection(onAccountChange?: () => void) {
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const owner = useRef(selectionOwner());
  const accountChangeHandler = useRef(onAccountChange);

  useEffect(() => {
    accountChangeHandler.current = onAccountChange;
  }, [onAccountChange]);

  useEffect(() => accessState.subscribe(() => {
    const nextOwner = selectionOwner();
    if (owner.current !== nextOwner) {
      owner.current = nextOwner;
      setSelectedIds(new Set());
      accountChangeHandler.current?.();
    }
  }), []);

  const enter = useCallback((id: number) => setSelectedIds(new Set([id])), []);
  const clear = useCallback(() => setSelectedIds(new Set()), []);
  const toggle = useCallback((id: number) => setSelectedIds((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  const selectMany = useCallback((ids: Iterable<number>) => setSelectedIds((current) => {
    const next = new Set(current);
    for (const id of ids) next.add(id);
    return next.size === current.size ? current : next;
  }), []);
  const retainAvailable = useCallback((available: ReadonlySet<number>) => {
    setSelectedIds((current) => {
      const next = new Set([...current].filter((id) => available.has(id)));
      return next.size === current.size ? current : next;
    });
  }, []);
  const remove = useCallback((ids: Iterable<number>) => setSelectedIds((current) => {
    const next = new Set(current);
    for (const id of ids) next.delete(id);
    return next;
  }), []);

  return { selectedIds, selectionMode: selectedIds.size > 0, enter, toggle, selectMany, clear, retainAvailable, remove };
}
