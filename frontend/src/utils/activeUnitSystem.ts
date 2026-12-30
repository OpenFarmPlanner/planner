import type { UnitSystem } from './measurementConversion';

let activeUnitSystem: UnitSystem = 'metric';

/** Called by the auth provider whenever the active project or its setting changes. */
export function setActiveUnitSystem(system: UnitSystem): void {
  activeUnitSystem = system;
}

/**
 * Unit system of the active project, for texts built outside a component
 * (API error messages). Read at call time; components use `useUnitSystem()`,
 * which also re-renders them.
 */
export function getActiveUnitSystem(): UnitSystem {
  return activeUnitSystem;
}
