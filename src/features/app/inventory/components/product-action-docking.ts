export type VerticalBounds = { top: number; bottom: number };

export function shouldFloatProductAction(
  mobile: boolean,
  anchor: VerticalBounds,
  viewport: VerticalBounds,
) {
  return mobile || anchor.top < viewport.top || anchor.bottom > viewport.bottom;
}
