"use client";

import { useEffect } from "react";

/**
 * After a save, the rows that are new or changed get a yellow background that fades away, so the
 * reader can see what just happened without losing their place on the page.
 *
 * Items opt in with `data-hl="<kind>:<id>"`. A snapshot is taken when a form is submitted and
 * compared with the page once it has settled after the save. Typed-but-unsaved text is ignored:
 * form fields are compared by their saved (default) value, not by what the reader is typing.
 */
const maxWaitMs = 90_000;
const settleMs = 350;
const fadeMs = 4_500;
const classNew = "tx-highlight-new";

type Pending = { at: number; step: string; items: Map<string, string> };
let pending: Pending | null = null;

function signature(element: Element) {
  const fields = Array.from(element.querySelectorAll("input, textarea, select")).map((field) => {
    if (field instanceof HTMLInputElement) {
      if (field.type === "hidden" || field.type === "file") return "";
      return field.type === "checkbox" || field.type === "radio" ? String(field.defaultChecked) : field.defaultValue;
    }
    if (field instanceof HTMLTextAreaElement) return field.defaultValue;
    if (field instanceof HTMLSelectElement)
      return Array.from(field.options).find((o) => o.defaultSelected)?.value ?? "";
    return "";
  });
  return `${(element.textContent ?? "").replace(/\s+/g, " ").trim()}|${fields.join("|")}`;
}

function collect(page: Element) {
  const items = new Map<string, Element>();
  page.querySelectorAll("[data-hl]").forEach((element) => {
    const key = element.getAttribute("data-hl");
    if (key) items.set(key, element);
  });
  return items;
}

const stepIdentity = () => document.getElementById("transaction-step-title")?.textContent?.trim() ?? "";

function insideViewport(element: Element) {
  const box = element.getBoundingClientRect();
  return box.top >= 0 && box.bottom <= window.innerHeight;
}

export function TransactionChangeHighlight() {
  useEffect(() => {
    const page = () => document.querySelector(".transaction-flow-page");
    let settleTimer: number | undefined;

    const capture = (event: Event) => {
      const form = event.target;
      const root = page();
      if (!(form instanceof HTMLFormElement) || !root || !form.closest(".transaction-flow-page")) return;
      if (form.method.toLowerCase() === "get") return;
      const items = new Map<string, string>();
      collect(root).forEach((element, key) => items.set(key, signature(element)));
      pending = { at: Date.now(), step: stepIdentity(), items };
    };

    const evaluate = () => {
      const root = page();
      if (!pending || !root) return;
      if (Date.now() - pending.at > maxWaitMs) {
        pending = null;
        return;
      }
      // Moving to another step shows a different set of items; nothing there is "new" to the reader.
      if (stepIdentity() !== pending.step) {
        pending = null;
        return;
      }
      const before = pending.items;
      const changed: Element[] = [];
      collect(root).forEach((element, key) => {
        if (before.get(key) !== signature(element)) changed.push(element);
      });
      // Nothing changed yet: the save may still be in flight, or it failed. Keep waiting.
      if (!changed.length) return;
      pending = null;
      changed.forEach((element) => {
        element.classList.remove(classNew);
        void (element as HTMLElement).offsetWidth; // restart the animation if it is already running
        element.classList.add(classNew);
        window.setTimeout(() => element.classList.remove(classNew), fadeMs);
      });
      // Bring the first changed item into view only when it is off screen, after scroll restoration is done.
      window.setTimeout(() => {
        const first = changed.find((element) => element.isConnected);
        if (first && !insideViewport(first)) first.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }, 1_100);
    };

    const schedule = () => {
      if (!pending) return;
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(evaluate, settleMs);
    };

    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["value"],
    });
    document.addEventListener("submit", capture, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("submit", capture, true);
      window.clearTimeout(settleTimer);
    };
  }, []);

  return null;
}
