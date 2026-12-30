import { metreGrid, type MetreGrid } from '../utils/metreGrid';
import { useUnitSystem } from './useUnitSystem';

/** The drawing and storage steps of Graphic for the active project. */
export const useMetreGrid = (): MetreGrid => metreGrid(useUnitSystem());
