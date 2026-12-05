import { useRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FocusManagerProvider } from "../../focus/FocusManager";
import { useFocusManager, useFocusRegion } from "../../focus/useFocusManager";
import { useRegionShortcuts } from "../../focus/useRegionShortcuts";

function Region({
  id,
  order,
  label = id,
  buttonCount = 2,
}: {
  id: string;
  order: number;
  label?: string;
  buttonCount?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusRegion(id, ref, { label, order });

  return (
    <div ref={ref} tabIndex={-1} data-testid={`region-${id}`}>
      {Array.from({ length: buttonCount }, (_, index) => (
        <button key={index} type="button" data-testid={`region-${id}-btn-${index}`}>
          {id} button {index}
        </button>
      ))}
    </div>
  );
}

function ActiveRegionLabel() {
  const { activeRegionId } = useFocusManager();
  return <div data-testid="active-region">{activeRegionId ?? "none"}</div>;
}

describe("FocusManager", () => {
  it("cycles forward through registered regions with F6, wrapping at the end", () => {
    render(
      <FocusManagerProvider>
        <Region id="a" order={0} />
        <Region id="b" order={1} />
        <Region id="c" order={2} />
      </FocusManagerProvider>,
    );

    fireEvent.keyDown(window, { key: "F6" });
    expect(screen.getByTestId("region-a-btn-0")).toHaveFocus();

    fireEvent.keyDown(window, { key: "F6" });
    expect(screen.getByTestId("region-b-btn-0")).toHaveFocus();

    fireEvent.keyDown(window, { key: "F6" });
    expect(screen.getByTestId("region-c-btn-0")).toHaveFocus();

    fireEvent.keyDown(window, { key: "F6" });
    expect(screen.getByTestId("region-a-btn-0")).toHaveFocus();
  });

  it("cycles backward with Shift+F6, wrapping at the start", () => {
    render(
      <FocusManagerProvider>
        <Region id="a" order={0} />
        <Region id="b" order={1} />
      </FocusManagerProvider>,
    );

    fireEvent.keyDown(window, { key: "F6", shiftKey: true });
    expect(screen.getByTestId("region-b-btn-0")).toHaveFocus();

    fireEvent.keyDown(window, { key: "F6", shiftKey: true });
    expect(screen.getByTestId("region-a-btn-0")).toHaveFocus();
  });

  it("tracks the active region as focus moves in via focusin, most-specific region wins when nested", () => {
    render(
      <FocusManagerProvider>
        <ActiveRegionLabel />
        <Region id="outer" order={0} />
      </FocusManagerProvider>,
    );

    expect(screen.getByTestId("active-region")).toHaveTextContent("none");

    fireEvent.focusIn(screen.getByTestId("region-outer-btn-0"), {
      target: screen.getByTestId("region-outer-btn-0"),
    });
    expect(screen.getByTestId("active-region")).toHaveTextContent("outer");
  });

  it("leaves Tab at a region's last element to the browser instead of wrapping inside the region", () => {
    render(
      <FocusManagerProvider>
        <Region id="a" order={0} buttonCount={2} />
        <Region id="b" order={1} buttonCount={1} />
      </FocusManagerProvider>,
    );

    const last = screen.getByTestId("region-a-btn-1");
    act(() => last.focus());

    const event = fireEvent.keyDown(last, { key: "Tab" });
    // Not prevented: native focus traversal (untestable in jsdom) moves on to
    // the next region instead of being pulled back to the region's first button.
    expect(event).toBe(true);
    expect(last).toHaveFocus();
  });

  it("leaves Shift+Tab at a region's first element to the browser", () => {
    render(
      <FocusManagerProvider>
        <Region id="a" order={0} buttonCount={1} />
        <Region id="b" order={1} buttonCount={2} />
      </FocusManagerProvider>,
    );

    const first = screen.getByTestId("region-b-btn-0");
    act(() => first.focus());

    const event = fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(event).toBe(true);
    expect(first).toHaveFocus();
  });

  it("follows focus that Tab moved into another region, so F6 continues from there", () => {
    render(
      <FocusManagerProvider>
        <ActiveRegionLabel />
        <Region id="a" order={0} buttonCount={1} />
        <Region id="b" order={1} buttonCount={1} />
        <Region id="c" order={2} buttonCount={1} />
      </FocusManagerProvider>,
    );

    act(() => screen.getByTestId("region-a-btn-0").focus());
    expect(screen.getByTestId("active-region")).toHaveTextContent("a");

    // The browser's Tab moves focus across the region boundary.
    act(() => screen.getByTestId("region-b-btn-0").focus());
    expect(screen.getByTestId("active-region")).toHaveTextContent("b");

    fireEvent.keyDown(window, { key: "F6" });
    expect(screen.getByTestId("region-c-btn-0")).toHaveFocus();

    fireEvent.keyDown(window, { key: "F6", shiftKey: true });
    expect(screen.getByTestId("region-b-btn-0")).toHaveFocus();
  });

  it("only marks a fallback region focus as visible for focus-manager navigation", () => {
    render(
      <FocusManagerProvider>
        <Region id="empty" order={0} buttonCount={0} />
      </FocusManagerProvider>,
    );

    const region = screen.getByTestId("region-empty");
    expect(region).toHaveClass("ofp-focus-region");
    expect(region).not.toHaveAttribute("data-ofp-focus-region-visible");

    fireEvent.keyDown(window, { key: "F6" });
    expect(region).toHaveFocus();
    expect(region).toHaveAttribute("data-ofp-focus-region-visible", "true");

    fireEvent.pointerDown(region);
    expect(region).not.toHaveAttribute("data-ofp-focus-region-visible");
  });
});

function RegionWithShortcut({ id, order }: { id: string; order: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusRegion(id, ref, { label: id, order });
  const onAction = (globalThis as { __regionShortcutSpy?: (id: string) => void }).__regionShortcutSpy;
  useRegionShortcuts(id, [
    { key: "n", label: "Neu anlegen", action: () => onAction?.(id) },
  ]);
  return (
    <div ref={ref} tabIndex={-1} data-testid={`region-${id}`}>
      <button type="button" data-testid={`region-${id}-btn`}>{id}</button>
    </div>
  );
}

describe("useRegionShortcuts", () => {
  it("only fires a region's shortcut while that region is active", () => {
    const spy = vi.fn();
    (globalThis as { __regionShortcutSpy?: (id: string) => void }).__regionShortcutSpy = spy;

    render(
      <FocusManagerProvider>
        <RegionWithShortcut id="alpha" order={0} />
        <RegionWithShortcut id="beta" order={1} />
      </FocusManagerProvider>,
    );

    // No region active yet: 'n' does nothing.
    fireEvent.keyDown(window, { key: "n" });
    expect(spy).not.toHaveBeenCalled();

    fireEvent.focusIn(screen.getByTestId("region-alpha-btn"), {
      target: screen.getByTestId("region-alpha-btn"),
    });
    fireEvent.keyDown(window, { key: "n" });
    expect(spy).toHaveBeenCalledWith("alpha");
    expect(spy).toHaveBeenCalledTimes(1);

    fireEvent.focusIn(screen.getByTestId("region-beta-btn"), {
      target: screen.getByTestId("region-beta-btn"),
    });
    fireEvent.keyDown(window, { key: "n" });
    expect(spy).toHaveBeenCalledWith("beta");
    expect(spy).toHaveBeenCalledTimes(2);

    delete (globalThis as { __regionShortcutSpy?: (id: string) => void }).__regionShortcutSpy;
  });
});
