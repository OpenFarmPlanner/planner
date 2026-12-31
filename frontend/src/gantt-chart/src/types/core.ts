import type { ReactNode } from "react";

export interface Task {
  id: string;
  name: string;
  startDate: Date;
  endDate: Date;
  /** In a date-column chart, this phase stops at the start of the end date. */
  endDateIsExclusive?: boolean;
  color?: string;
  percent?: number;
  dependencies?: string[];
  readOnly?: boolean;
  positionLocked?: boolean;
  accessibleLabel?: string;
  leadingIcon?: ReactNode;
  /** A standing crop's continuous bar: its exact span, without a minimum width. */
  useCalendarDateScale?: boolean;
  /** Dated highlights along a continuous bar. */
  phaseBands?: { startDate: Date; endDate: Date; color: string }[];
  /**
   * A dated tick drawn on the task's lane, inside or outside the bar (e.g. a
   * plan's original start beside a bar anchored by a recorded date); the label
   * is its accessible name. The look comes from `.rmg-task-marker`.
   */
  marker?: { date: Date; label: string };
  /**
   * Tasks in the same row sharing this id are moved together as one unit
   * (e.g. the phases of one planting plan): dragging any of them shifts all
   * of them by the same number of days, live during the drag.
   */
  linkGroupId?: string;
  /**
   * Share of the bar (0–1), counted back from its end, that is drawn faded
   * (e.g. the part of a harvest phase that a follow-up crop cuts short). The
   * look comes from the host's `.rmg-task-faded-tail` style.
   */
  fadedTailFraction?: number;
}

export interface TaskGroup {
  id: string;
  name: string;
  description?: string;
  /**
   * Optional structured hierarchy metadata for rendering resource trees,
   * e.g. Location -> Field -> Bed.
   */
  hierarchyPath?: string[];
  locationName?: string;
  fieldName?: string;
  bedName?: string;
  tasks: Task[];
  /**
   * Tree-row rendering hints. All optional and purely presentational — the
   * caller (e.g. an app page) is responsible for computing the actual tree
   * structure, flattening it into a visible-row list, and passing depth /
   * isExpandable / isExpanded per group. Without these, a group renders
   * exactly as before (flat row, no chevron/indent).
   */
  depth?: number;
  isExpandable?: boolean;
  isExpanded?: boolean;
  /**
   * Shown in the timeline area instead of bars when `tasks` is empty —
   * e.g. a parent row summarizing its children ("2 fields · 6 beds ·
   * 5 occupied"). Rendered as quiet secondary text pinned to the start of
   * the row, so it stays clear of the sticky left column and adds no row
   * height of its own. Purely a caller-provided string; this library has no
   * opinion on its content.
   */
  emptyRowLabel?: string;
  /**
   * Overrides the computed row height for this group only (e.g. a compact
   * height for a tree parent row that has no bars of its own). Falls back
   * to the normal task-row-count-based height when unset.
   */
  rowHeightOverride?: number;
}

export interface GanttStyles {
  container?: string;
  title?: string;
  header?: string;
  taskList?: string;
  timeline?: string;
  todayMarker?: string;
  taskRow?: string;
  taskItem?: string;
  tooltip?: string;
}
