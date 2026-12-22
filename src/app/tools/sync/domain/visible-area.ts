export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What is needed of a diagram element to tell where it lies: a shape has a box, a connection has waypoints. */
export interface PlacedElement {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  waypoints?: { x: number; y: number }[];
}

/** True if at least one element does not lie completely inside the visible area. */
export function isAnyElementOutside(
  elements: PlacedElement[],
  visible: Area,
): boolean {
  return elements.some((element) => {
    if (element.waypoints?.length) {
      return element.waypoints.some(
        (point) => !contains(visible, point.x, point.y),
      );
    }
    if (typeof element.x !== 'number' || typeof element.y !== 'number') {
      return false;
    }
    return (
      !contains(visible, element.x, element.y) ||
      !contains(
        visible,
        element.x + (element.width ?? 0),
        element.y + (element.height ?? 0),
      )
    );
  });
}

function contains(area: Area, x: number, y: number): boolean {
  return (
    x >= area.x &&
    y >= area.y &&
    x <= area.x + area.width &&
    y <= area.y + area.height
  );
}
