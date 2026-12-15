import { useEffect } from "react";
import { notifyToast } from "@/shared/lib/notifications/toast";

const ERROR_SELECTOR = [
  '[role="alert"]',
  '[data-error-notice="true"]',
  '.rt-CalloutRoot[data-accent-color="red"]',
].join(",");

function errorElements(node: Node): HTMLElement[] {
  const elements: HTMLElement[] = [];
  if (node instanceof HTMLElement && node.matches(ERROR_SELECTOR)) elements.push(node);
  if (node instanceof Element) elements.push(...node.querySelectorAll<HTMLElement>(ERROR_SELECTOR));
  return elements.filter((element, index, all) => all.indexOf(element) === index);
}

function errorMessage(element: HTMLElement) {
  return element.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

function isOutsideViewport(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  const safeTop = 72;
  const safeBottom = Math.max(safeTop, window.innerHeight - 96);
  return rect.top < safeTop || rect.bottom > safeBottom;
}

/**
 * Gives every rendered error the same product-wide behavior: a timed toast and,
 * only when necessary, movement into the visible viewport.
 */
export function ErrorExperience() {
  useEffect(() => {
    const announced = new WeakMap<HTMLElement, string>();

    const announce = (elements: HTMLElement[]) => {
      let scrolled = false;
      for (const element of elements) {
        if (!element.isConnected || element.hidden || element.getAttribute("aria-hidden") === "true") continue;
        const message = errorMessage(element);
        if (!message || announced.get(element) === message) continue;
        announced.set(element, message);
        notifyToast.error(message);

        if (!scrolled && isOutsideViewport(element)) {
          scrolled = true;
          const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
          element.scrollIntoView({ block: "center", behavior: reducedMotion ? "auto" : "smooth" });
        }
      }
    };

    announce(errorElements(document.body));
    const observer = new MutationObserver((mutations) => {
      const changed: HTMLElement[] = [];
      for (const mutation of mutations) {
        if (mutation.type === "characterData") {
          const parent = mutation.target.parentElement?.closest<HTMLElement>(ERROR_SELECTOR);
          if (parent) changed.push(parent);
          continue;
        }
        for (const node of mutation.addedNodes) changed.push(...errorElements(node));
        if (mutation.target instanceof HTMLElement) {
          const parent = mutation.target.closest<HTMLElement>(ERROR_SELECTOR);
          if (parent) changed.push(parent);
        }
      }
      announce([...new Set(changed)]);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);

  return null;
}
