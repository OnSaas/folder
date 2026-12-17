import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createHoverGuard,
  findOpenSubmenuTrigger,
  getSubmenuCloseKey,
} from "./menu-submenu-toggle";

type Fake = { closest(selector: string): Fake | null };

function fakeTarget(calls: string[], map: Record<string, Fake> = {}): Fake {
  return {
    closest(selector: string) {
      calls.push(selector);
      return map[selector] ?? null;
    },
  };
}

describe("findOpenSubmenuTrigger", () => {
  it("returns an open submenu trigger inside menu content", () => {
    const calls: string[] = [];
    const content = fakeTarget(calls);
    const trigger = fakeTarget(calls, {
      "[data-reka-menu-content]": content,
    });
    const target = fakeTarget(calls, {
      'button[aria-haspopup="menu"][data-state="open"]': trigger,
    });
    assert.equal(findOpenSubmenuTrigger(target), trigger);
    assert.deepEqual(calls, [
      'button[aria-haspopup="menu"][data-state="open"]',
      "[data-reka-menu-content]",
    ]);
  });

  it("ignores closed triggers and root menu triggers outside menu content", () => {
    const rootTrigger = fakeTarget([], {});
    const target = fakeTarget([], {
      'button[aria-haspopup="menu"][data-state="open"]': rootTrigger,
    });
    assert.equal(findOpenSubmenuTrigger(target), null);

    const closed = fakeTarget([], {
      'button[aria-haspopup="menu"][data-state="open"]': null,
    });
    assert.equal(findOpenSubmenuTrigger(closed), null);
    assert.equal(findOpenSubmenuTrigger(null), null);
  });
});

describe("getSubmenuCloseKey", () => {
  it("uses the Reka submenu close key for the reading direction", () => {
    assert.equal(getSubmenuCloseKey("ltr"), "ArrowLeft");
    assert.equal(getSubmenuCloseKey("rtl"), "ArrowRight");
    assert.equal(getSubmenuCloseKey(null), "ArrowLeft");
    assert.equal(getSubmenuCloseKey(undefined), "ArrowLeft");
  });
});

describe("createHoverGuard", () => {
  const child = { id: "child" };
  const outside = { id: "outside" };
  const trigger = {
    contains: (node: unknown) => node === child,
  };

  it("blocks hover while the pointer is still on the suppressed trigger", () => {
    const guard = createHoverGuard<typeof trigger>();
    assert.equal(guard.element, null);
    assert.equal(guard.shouldSuppressMove(true, child), false);

    guard.suppress(trigger);
    assert.equal(guard.element, trigger);
    assert.equal(guard.shouldSuppressMove(true, child), true);
    assert.equal(guard.shouldSuppressMove(true, trigger), true);
    assert.equal(guard.shouldSuppressMove(true, outside), false);
    assert.equal(guard.shouldSuppressMove(false, child), false);
  });

  it("clears once the pointer moves outside or is explicitly cleared", () => {
    const guard = createHoverGuard<typeof trigger>();
    guard.suppress(trigger);
    guard.clearIfOutside(child);
    assert.equal(guard.element, trigger);

    guard.clearIfOutside(outside);
    assert.equal(guard.element, null);

    guard.suppress(trigger);
    guard.clear();
    assert.equal(guard.element, null);
    assert.equal(guard.isSuppressedTarget(trigger), false);
  });
});
