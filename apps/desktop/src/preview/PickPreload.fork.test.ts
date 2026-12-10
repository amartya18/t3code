import { expect, it, vi } from "vite-plus/test";

import { START_PICK_CHANNEL } from "./GuestProtocol.ts";
import "./PickPreload.ts";

const ipcListeners = vi.hoisted(() => new Map<string, Array<(...args: unknown[]) => void>>());

vi.mock("electron", () => ({
  ipcRenderer: {
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      ipcListeners.set(channel, [...(ipcListeners.get(channel) ?? []), listener]);
    },
    off: () => {},
    send: () => {},
    sendToHost: () => {},
    invoke: async () => undefined,
  },
}));

vi.mock("./PageWorldBridge.ts", () => ({ pageWorld: { elementContext: async () => null } }));

const startAnnotation = (): ShadowRoot => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  for (const target of [Document.prototype, ShadowRoot.prototype]) {
    if (!("adoptedStyleSheets" in target)) {
      Object.defineProperty(target, "adoptedStyleSheets", { value: [], writable: true });
    }
  }
  using attachShadow = vi.spyOn(Element.prototype, "attachShadow");
  for (const listener of ipcListeners.get(START_PICK_CHANNEL) ?? []) listener({}, undefined, false);
  const shadowRoot = attachShadow.mock.results[0]?.value;
  if (!(shadowRoot instanceof ShadowRoot)) throw new Error("annotation overlay did not start");
  return shadowRoot;
};

const pageListener = (pageSaw: string[], type: string, capture: boolean) => {
  const listener = () => pageSaw.push(type);
  (capture ? window : document).addEventListener(type, listener, capture);
  return {
    [Symbol.dispose]: () =>
      (capture ? window : document).removeEventListener(type, listener, capture),
  };
};

it("keeps presses on the annotation toolbar from dismissing the page's open menus", () => {
  const shadowRoot = startAnnotation();
  const draw = Array.from(shadowRoot.querySelectorAll("button")).find(
    (button) => button.textContent === "Draw",
  );
  if (!draw) throw new Error("Draw button not found");
  // jsdom has no hit testing.
  shadowRoot.elementFromPoint = () => draw;
  const pageSaw: string[] = [];
  using _pointerdown = pageListener(pageSaw, "pointerdown", true);
  using _mousedown = pageListener(pageSaw, "mousedown", true);
  using _click = pageListener(pageSaw, "click", false);
  const overlaySaw = vi.fn();
  draw.addEventListener("pointerdown", overlaySaw);

  const press = { bubbles: true, cancelable: true, composed: true, button: 0 };
  draw.dispatchEvent(new PointerEvent("pointerdown", press));
  draw.dispatchEvent(new MouseEvent("mousedown", press));
  draw.dispatchEvent(new MouseEvent("click", press));

  expect(pageSaw).toEqual([]);
  expect(overlaySaw).toHaveBeenCalledOnce();
  expect(document.documentElement.getAttribute("data-t3code-annotation-tool")).toBe("draw");
});

it("keeps a paste into the annotation comment from reaching the page's paste handler", () => {
  const shadowRoot = startAnnotation();
  const comment = shadowRoot.querySelector("textarea");
  if (!comment) throw new Error("comment textarea not found");
  const pageSaw: string[] = [];
  using _paste = pageListener(pageSaw, "paste", true);

  comment.dispatchEvent(new Event("paste", { bubbles: true, cancelable: true, composed: true }));

  expect(pageSaw).toEqual([]);
});
