import React from "react";
import type { TodayMarkerProps } from "../../types";

/**
 * TodayMarker Component - Displays a vertical line indicating the current date
 * Updated to handle full height properly and improve visual appearance
 */
const TodayMarker: React.FC<TodayMarkerProps> = ({
  position,
  height,
  label = "Today",
  className = "",
  markerClass = "",
}) => {
  // Ensure minimum height to avoid invisible marker
  const finalHeight = Math.max(100, height);

  return (
    <div
      className={`rmg-today-marker ${className} ${markerClass}`}
      style={{
        left: `${position}px`,
        height: `${finalHeight}px`,
      }}
      data-testid="today-marker"
      data-rmg-component="today-marker"
    >
      <div
        className="rmg-today-marker-label"
        data-rmg-component="today-marker-label"
      >
        {label}
      </div>
    </div>
  );
};

export default TodayMarker;
