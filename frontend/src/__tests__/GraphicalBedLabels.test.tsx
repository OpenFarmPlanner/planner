import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Task } from '../api/types';
import { GraphicalBedLabels } from '../pages/GraphicalBedLabels';
import { getBedLabelGeometry } from '../pages/graphicalBedLabelLayout';
import type { BedCultivationEntry } from '../pages/graphicalCultivation';

vi.mock('react-konva', () => ({
  Circle: () => null,
  Text: ({ text, 'data-testid': testId }: { text: string; 'data-testid': string }) => <span data-testid={testId}>{text}</span>,
}));

const crop: BedCultivationEntry = {
  plan: { id: 5, crop: 6, name: 'Mangold', variety: 'Bright Lights', start: '2026-04-01', end: '2026-06-01',
    planted: null, estimatedHarvest: [], recordedHarvest: [], perennial: false },
  phase: 'growth', recordedHarvest: false,
};
const firstTask: Task = {
  id: 1, project: 2, season: 3, title: 'Kontrollieren', description: '', status: 'pending',
  due_date: '2026-05-15', planting_plan: 5, crop: 6, assigned_to: null, origin: 'manual',
  calculated_due_date: null, due_date_overridden: false, source_key: '', occurrence_index: 0, created_at: '', updated_at: '',
};
const tasks = [firstTask, ...['Mulch nachfüllen', 'Erde lockern', 'Gießkanne holen'].map((title, index) => ({
  ...firstTask, id: index + 2, title, due_date: null,
}))];
const bed = { id: 1, name: 'Nordbeet', x: 0, y: 0, width: 190, height: 115, area: 3 };

describe('graphical bed labels', () => {
  it('fits the crop name alongside a few task titles, individual dates and an overflow count without phase text', () => {
    render(<GraphicalBedLabels bed={bed} scale={1} mode="cropsAndTasks" detailedArea
      crops={[crop]} tasks={tasks} urgency="upcoming" />);
    expect(screen.getByTestId('bed-crop-label-1-0')).toHaveTextContent('Mangold (Bright Lights)');
    expect(screen.getByTestId('bed-task-label-1-1')).toHaveTextContent('Kontrollieren');
    expect(screen.getByTestId('bed-task-due-1-1')).toHaveTextContent(/15\.0?5\.2026/);
    expect(screen.getByTestId('bed-task-label-1-2')).toHaveTextContent('Mulch nachfüllen');
    expect(screen.getByTestId('bed-task-due-1-2')).toHaveTextContent('Ohne Termin');
    expect(screen.getByTestId('bed-more-tasks-label-1-3')).toHaveTextContent('+2 weitere Aufgaben');
    expect(screen.queryByText(/Geplantes Wachstum|Geplante Ernte|Geplante Belegung/)).not.toBeInTheDocument();
  });

  it('shows only the crop identity for each phase and date reference in Crops mode', () => {
    const { rerender } = render(<GraphicalBedLabels bed={bed} scale={1} mode="crops" detailedArea
      crops={[crop]} tasks={[]} urgency={null} />);
    for (const phase of ['growth', 'harvest', 'occupancy', null] as const) {
      for (const recordedHarvest of [false, true]) {
        rerender(<GraphicalBedLabels bed={bed} scale={4} mode="crops" detailedArea
          crops={[{ ...crop, phase, recordedHarvest }]} tasks={[]} urgency={null} />);
        expect(screen.getByTestId('bed-crop-label-1-0')).toHaveTextContent('Mangold (Bright Lights)');
        expect(screen.queryByTestId('bed-crop-label-1-1')).not.toBeInTheDocument();
        expect(screen.queryByTestId(/bed-phase-label/)).not.toBeInTheDocument();
      }
    }
  });

  it('uses the symbol and count on a small bed and lists mixed or whole-season crops by name', () => {
    const labels = (geometry: typeof bed, crops: BedCultivationEntry[]) => <GraphicalBedLabels bed={geometry} scale={1}
      mode="cropsAndTasks" detailedArea crops={crops} tasks={tasks} urgency="upcoming" />;
    const { rerender } = render(labels({ ...bed, width: 90, height: 24 }, [crop]));
    expect(screen.getByTestId('bed-task-icon-1')).toHaveTextContent('◷ 4');
    expect(screen.queryByText('Kontrollieren')).not.toBeInTheDocument();
    rerender(labels(bed, [crop, { ...crop, plan: { ...crop.plan, id: 7, name: 'Salat' } }]));
    expect(screen.getByTestId('bed-crop-label-1-0')).toHaveTextContent(/Mangold.*Salat/);
    expect(screen.queryByTestId('bed-phase-label-1-1')).not.toBeInTheDocument();
    rerender(labels(bed, [{ ...crop, phase: null }]));
    expect(screen.getByTestId('bed-crop-label-1-0')).toHaveTextContent('Mangold');
    expect(screen.queryByTestId('bed-phase-label-1-1')).not.toBeInTheDocument();
  });

  it('reserves the drawn name, task badge and rows that crop labels must leave free (#2347, #2562)', () => {
    const geometry = getBedLabelGeometry(bed, 1, { cropCount: 1, taskCount: 4, urgency: 'upcoming', tasksShown: true });
    expect(geometry).toMatchObject({ cropRow: true, taskRows: 2, moreTasksRow: true });
    expect(geometry.badgeWidth).toBeGreaterThan(0);
    expect(geometry.reserved).toEqual([
      { x: 190 - geometry.badgeWidth, y: 3, width: geometry.badgeWidth, height: 16 },
      { x: 4, y: 4, width: 190 - geometry.badgeWidth - 8, height: 12 },
      { x: 4, y: 19, width: 182, height: 3 * 15 + 12 },
    ]);
    const twoDigit = getBedLabelGeometry(bed, 1, { cropCount: 1, taskCount: 12, urgency: 'upcoming', tasksShown: true });
    const threeDigit = getBedLabelGeometry(bed, 1, { cropCount: 1, taskCount: 120, urgency: 'upcoming', tasksShown: true });
    expect(twoDigit.badgeText).toBe('◷ 12');
    expect(threeDigit.badgeText).toBe('◷ 120');
    expect(twoDigit.badgeWidth).toBeGreaterThan(geometry.badgeWidth);
    expect(threeDigit.badgeWidth).toBeGreaterThan(twoDigit.badgeWidth);
    // Without rows the name sits in the middle of the bed.
    const plain = getBedLabelGeometry(bed, 1, { cropCount: 0, taskCount: 0, urgency: null, tasksShown: false });
    expect(plain.reserved).toEqual([{ x: 4, y: (115 - 12) / 2, width: 182, height: 12 }]);
    // A bed too small for its name reserves nothing.
    expect(getBedLabelGeometry({ width: 12, height: 6 }, 1, { cropCount: 0, taskCount: 0, tasksShown: false }).reserved)
      .toEqual([]);
  });

  describe('with task-count markers of individual plantings in the way (#2665)', () => {
    const content = { cropCount: 1, taskCount: 4, urgency: 'upcoming' as const, tasksShown: true };
    const marker = (x: number, y: number) => ({ x, y, width: 42, height: 21 });
    const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
      a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

    it('keeps the full label when no marker touches it', () => {
      const free = getBedLabelGeometry(bed, 1, content);
      expect(getBedLabelGeometry(bed, 1, content, undefined, [marker(60, 90)])).toEqual(free);
    });

    it('drops the detail rows, then moves the name, so no drawn part is covered', () => {
      const full = getBedLabelGeometry(bed, 1, content);
      // A marker below the crop row costs only the task rows.
      expect(getBedLabelGeometry(bed, 1, content, undefined, [marker(40, 60)]))
        .toMatchObject({ cropRow: true, taskRows: 0, moreTasksRow: false, badgeWidth: full.badgeWidth });
      // A marker on the crop row costs all rows; the name sits where a bed without rows has it, and the badge stays.
      const onRows = getBedLabelGeometry(bed, 1, content, undefined, [marker(40, 22)]);
      expect(onRows).toMatchObject({ cropRow: false, taskRows: 0, moreTasksRow: false, badgeWidth: full.badgeWidth });
      expect(onRows.name?.top).toBe((115 - 12) / 2);
      // A marker on the middle of the bed, where a name without rows sits, moves the name to the top.
      const onCentre = getBedLabelGeometry(bed, 1, { ...content, taskCount: 0, urgency: null }, undefined, [marker(40, 40)]);
      expect(onCentre.name?.top).toBe(4);
      // A marker on the top of the bed moves it to the bottom.
      const onTop = getBedLabelGeometry(bed, 1, { ...content, taskCount: 0, urgency: null, cropCount: 0 }, undefined,
        [{ x: 0, y: 0, width: 190, height: 40 }, marker(40, 40)]);
      expect(onTop.name?.top).toBe(115 - 4 - 12);
      for (const [geometry, covering] of [[onRows, marker(40, 22)], [onCentre, marker(40, 40)]] as const) {
        expect(geometry.reserved.some(area => overlaps(area, covering))).toBe(false);
      }
    });

    it('shows the symbol alone, then a dot, then nothing as the badge is covered', () => {
      const full = getBedLabelGeometry(bed, 1, content);
      const symbol = getBedLabelGeometry(bed, 1, content, undefined, [{ x: 190 - full.badgeWidth - 20, y: 0, width: 30, height: 22 }]);
      expect(symbol.badgeText).toBe('◷');
      expect(symbol.badgeWidth).toBeGreaterThan(0);
      expect(symbol.badgeWidth).toBeLessThan(full.badgeWidth);
      const dot = getBedLabelGeometry(bed, 1, content, undefined, [{ x: 140, y: 11, width: 50, height: 20 }]);
      expect(dot).toMatchObject({ badgeWidth: 0, badgeDot: true });
      expect(dot.reserved).toContainEqual({ x: 182, y: 0, width: 8, height: 8 });
      const covered = getBedLabelGeometry(bed, 1, content, undefined, [{ x: 140, y: 0, width: 50, height: 31 }]);
      expect(covered).toMatchObject({ badgeWidth: 0, badgeDot: false });
    });

    it('hides everything a marker covers on every side', () => {
      const everything = getBedLabelGeometry(bed, 1, content, undefined, [{ x: 0, y: 0, width: 190, height: 115 }]);
      expect(everything).toMatchObject({ badgeWidth: 0, badgeDot: false, name: null, cropRow: false, taskRows: 0, reserved: [] });
    });

    it('never rotates a bed label, so the horizontal strips tested against markers are what is drawn', () => {
      const beds = [{ width: 10, height: 120 }, { width: 120, height: 10 }, { width: 30, height: 200 }, bed];
      for (const size of beds) for (const scale of [0.5, 1, 3]) {
        for (const obstacles of [[], [marker(0, 0)], [{ x: 0, y: 0, width: 1000, height: 1000 }]]) {
          const name = getBedLabelGeometry(size, scale, { ...content, cropCount: 0 }, undefined, obstacles).name;
          expect(name === null || name.rotation === 0).toBe(true);
        }
      }
    });

    it('renders the shorter label from the obstacles it receives', () => {
      const { rerender } = render(<GraphicalBedLabels bed={bed} scale={1} mode="cropsAndTasks" detailedArea
        crops={[crop]} tasks={tasks} urgency="upcoming" />);
      expect(screen.getByTestId('bed-crop-label-1-0')).toBeInTheDocument();
      rerender(<GraphicalBedLabels bed={bed} scale={1} mode="cropsAndTasks" detailedArea
        crops={[crop]} tasks={tasks} urgency="upcoming" obstacles={[marker(40, 22)]} />);
      expect(screen.queryByTestId('bed-crop-label-1-0')).not.toBeInTheDocument();
      expect(screen.queryByTestId('bed-more-tasks-label-1-3')).not.toBeInTheDocument();
      expect(screen.getByTestId('bed-label-1')).toHaveTextContent('Nordbeet');
    });
  });
});
