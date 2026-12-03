import { useCallback, useEffect, useRef, useState } from 'react';
import Konva from 'konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import { ROW_LONG_PRESS_MS, useLongPressTimer } from '../components/contextMenu/useLongPressTimer';
import { useContextMenuOpenSnapshot } from '../components/contextMenu/contextMenuOpenState';
import type { HierarchyEntityType } from '../components/hierarchy/details/hierarchyDetailRoutes';
import type { Point } from './graphicalFieldsGeometry';
import type { GraphicalDisplayMode } from './graphicalCultivation';
import { isApplePlatform } from '../utils/platform';

type Device = 'desktop' | 'touch';
type StagePressEvent = KonvaEventObject<MouseEvent | TouchEvent>;
type StageClick = (key: string, additive: boolean, touch: boolean) => void;
export const GRAPHICAL_DRAG_DISTANCE = 8;
export function graphicalObjectKey(type: HierarchyEntityType, id: number): string {
  return `${type}:${id}`;
}

// Read the single Konva hit. Decorative paint is non-listening, so nested beds
// and plant controls keep their own target instead of activating a parent.
const OBJECT_ATTR = 'data-graphical-object-key';

/** Shift or the primary modifier (Ctrl, ⌘ on Apple) adds to or removes from a selection (#1779). */
export function isAdditiveClick(event: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): boolean {
  return Boolean(event.shiftKey || (isApplePlatform() ? event.metaKey : event.ctrlKey));
}

export function graphicalObjectAt(event: StagePressEvent): string | null {
  return event.target === event.target.getStage() ? null : event.target.getAttrs()[OBJECT_ATTR] ?? null;
}

function cropLayoutsAt(event: StagePressEvent): number[] | undefined {
  const hit = event.target.getAttrs()['data-crop-layout-plan'];
  if (typeof hit !== 'number') return;
  const stage = event.target.getStage();
  const point = stage?.getPointerPosition();
  if (!stage || !point) return [hit];
  const key = graphicalObjectAt(event);
  const ids = new Set([hit]);
  for (const node of stage.find('Rect')) {
    const id = node.getAttr('data-crop-layout-plan');
    if (typeof id !== 'number' || ids.has(id) || node.getAttr(OBJECT_ATTR) !== key || !node.isVisible()) continue;
    const { x, y, width, height } = node.getClientRect({ skipStroke: true });
    if (point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height) ids.add(id);
  }
  return [...ids];
}

function eventPoint(event: MouseEvent | TouchEvent): Point | undefined {
  const pointer = 'touches' in event ? event.changedTouches?.[0] : event;
  return pointer && { x: pointer.clientX, y: pointer.clientY };
}

/**
 * Adds an object to a multi-selection instead of opening its preview. Receives the object
 * that is currently previewed, so the first additive click can include it; returns whether
 * the click was handled as a toggle.
 */
export type GraphicalObjectToggle = (key: string, additive: boolean, previewed: string | null, touch: boolean) => boolean;

export function useGraphicalObjectInteraction(
  enabled: boolean, scope: number | null, mode: GraphicalDisplayMode, menuOnly = false,
  toggle?: GraphicalObjectToggle,
) {
  const [selection, setSelection] = useState<{ key: string; scope: number | null; cropLayoutIds?: readonly number[] } | null>(null);
  const [hover, setHover] = useState<{ key: string; point: Point; mode: GraphicalDisplayMode; menuSequence: number } | null>(null);
  const { open: contextMenuOpen, openSequence: menuSequence } = useContextMenuOpenSnapshot();
  const [menu, setMenu] = useState<{ point: Point; key: string; trigger?: HTMLElement; gesture?: Device;
    cropLayoutIds?: readonly number[] } | null>(null);
  const [device, setDevice] = useState<Device | null>(null);
  const press = useRef<{ key: string | null; point: Point; target?: Konva.Node;
    moved?: boolean; cropLayoutIds?: readonly number[] } | null>(null);
  const pendingTap = useRef<{ timer: number; key: string | null } | null>(null);
  const recentLongPress = useRef(0);
  const { start, clear, endTouch } = useLongPressTimer(ROW_LONG_PRESS_MS);

  const cancelTap = useCallback(() => {
    if (pendingTap.current) window.clearTimeout(pendingTap.current.timer);
    pendingTap.current = null;
  }, []);
  const cancelPress = useCallback(() => {
    clear();
    cancelTap();
    press.current = null;
  }, [cancelTap, clear]);
  const close = useCallback(() => {
    setHover(null);
    setSelection(null);
    setMenu(null);
    cancelPress();
  }, [cancelPress]);

  useEffect(() => {
    queueMicrotask(close);
    return cancelPress;
  }, [enabled, scope, menuOnly, close, cancelPress]);

  const select = (key: string, cropLayoutIds?: readonly number[]) => {
    cancelTap();
    setMenu(null);
    setHover(null);
    if (!menuOnly) setSelection({ key, scope, cropLayoutIds });
  };

  const openMenu = (key: string, point: Point, trigger?: HTMLElement, gesture?: Device, cropLayoutIds?: readonly number[]) => {
    setHover(null);
    if (!trigger || !cropLayoutIds?.length) setSelection(null);
    setMenu({ key, point, trigger, gesture, cropLayoutIds });
    cancelPress();
  };

  const begin = (key: string | null, point: Point, input: Device, cropLayoutIds?: readonly number[], target?: Konva.Node) => {
    setDevice(input);
    setHover(null);
    press.current = { key, point, target, cropLayoutIds };
    if (key && input === 'touch') {
      start(() => {
        recentLongPress.current = Date.now();
        openMenu(key, point, undefined, 'touch', cropLayoutIds);
      });
    }
  };

  const moved = (point: Point): boolean => {
    const current = press.current;
    if (!current) return false;
    if (current.moved) return true;
    const origin = current.point;
    if (Math.hypot(point.x - origin.x, point.y - origin.y) <= GRAPHICAL_DRAG_DISTANCE) return false;
    current.moved = true;
    clear();
    cancelTap();
    setHover(null);
    return true;
  };

  const release = (key: string | null, point: Point, additive = false, click?: StageClick, touch = false) => {
    clear();
    const dragged = moved(point);
    const from = press.current;
    press.current = null;
    if (dragged || !from || from.key !== key) return;
    if (menuOnly) {
      if (key) click?.(key, additive, touch);
      return;
    }
    if (key && toggle?.(key, additive, selection?.scope === scope ? selection.key : null, touch)) {
      cancelTap();
      setSelection(null);
      return;
    }
    // Konva delivers the first click before it knows whether a second click
    // will zoom the stage. Wait through its double-click window before selecting.
    const previousTap = pendingTap.current;
    cancelTap();
    if (previousTap?.key === key) return;
    const timer = window.setTimeout(() => {
      pendingTap.current = null;
      if (key) select(key, from.cropLayoutIds);
      else close();
    }, Konva.dblClickWindow);
    pendingTap.current = { timer, key };
  };

  const hoverObject = (key: string | null, point: Point | undefined) => {
    if (menuOnly) return;
    if (key && point) setDevice('desktop');
    setHover(current => key && point && !menu && !selection && !contextMenuOpen
      ? (current?.key === key && current.mode === mode && current.menuSequence === menuSequence
        ? current : { key, point, mode, menuSequence }) : null);
  };

  const beginStage = (event: StagePressEvent) => {
    if (!enabled) return;
    const input = 'touches' in event.evt ? 'touch' : 'desktop';
    if (('button' in event.evt && event.evt.button !== 0)
        || ('touches' in event.evt && event.evt.touches.length !== 1)) {
      cancelPress();
      return;
    }
    const key = graphicalObjectAt(event);
    if (!key && event.target !== event.target.getStage()) {
      close();
      return;
    }
    const point = eventPoint(event.evt);
    if (point) begin(key, point, input, key ? cropLayoutsAt(event) : undefined, event.target);
    return key;
  };

  const claimStageDrag = (event: KonvaEventObject<Event>, key: string) => {
    const origin = press.current;
    if (origin?.key !== key || !origin.target || !(event.currentTarget as Konva.Container).isAncestorOf(origin.target)) return false;
    cancelPress();
    return true;
  };

  return {
    selection: enabled && !menuOnly && selection?.scope === scope ? selection.key : null,
    selectedCropLayoutIds: enabled && !menuOnly && selection?.scope === scope ? selection.cropLayoutIds : undefined,
    menu: enabled ? menu : null,
    hover: enabled && !menuOnly && !contextMenuOpen && hover?.mode === mode && hover.menuSequence === menuSequence ? hover : null,
    device,
    noteDevice: setDevice,
    select,
    openMenu,
    closeMenu: () => setMenu(null),
    close,
    cancelPress,
    clearHover: () => setHover(null),
    hoverObject,
    isObjectTarget: (event: StagePressEvent) => enabled && !menuOnly && graphicalObjectAt(event) !== null,
    beginStage,
    claimStageDrag,
    moveStage: (event: StagePressEvent) => {
      if (!enabled) return;
      const point = eventPoint(event.evt);
      if ('touches' in event.evt) {
        if (event.evt.touches.length > 1) cancelPress();
        else if (point) moved(point);
        return;
      }
      if (point && event.evt.buttons) {
        moved(point);
        return;
      }
      hoverObject(graphicalObjectAt(event), point);
    },
    endTouch: (event: TouchEvent) => endTouch(event),
    releaseStage: (event: StagePressEvent, click?: StageClick) => {
      if (!enabled) return;
      const point = eventPoint(event.evt);
      if (point) release(graphicalObjectAt(event), point, isAdditiveClick(event.evt), click, 'touches' in event.evt);
    },
    contextStage: (event: KonvaEventObject<MouseEvent>) => {
      if (!enabled) return;
      const key = graphicalObjectAt(event);
      if (!key) {
        if (menu) close();
        return;
      }
      const { clientX: x, clientY: y, pointerType } = event.evt as PointerEvent;
      event.evt.preventDefault();
      if (pointerType === 'touch' || (!pointerType && Date.now() - recentLongPress.current < 750)) return;
      setDevice('desktop');
      openMenu(key, { x, y }, undefined, 'desktop', cropLayoutsAt(event));
      return 'desktop' as const;
    },
    begin,
    moved,
    release,
    didLongPress: () => Date.now() - recentLongPress.current < 750,
  };
}

export type GraphicalObjectInteraction = ReturnType<typeof useGraphicalObjectInteraction>;
