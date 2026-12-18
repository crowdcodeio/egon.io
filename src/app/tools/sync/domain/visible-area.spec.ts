import { isAnyElementOutside } from 'src/app/tools/sync/domain/visible-area';

const visible = { x: 0, y: 0, width: 1000, height: 600 };

describe('isAnyElementOutside', () => {
  it('should be false for an empty story', () => {
    expect(isAnyElementOutside([], visible)).toBeFalse();
  });

  it('should be false when every shape and line lies inside', () => {
    expect(
      isAnyElementOutside(
        [
          { x: 0, y: 0, width: 75, height: 75 },
          { x: 925, y: 525, width: 75, height: 75 },
          {
            waypoints: [
              { x: 75, y: 37 },
              { x: 925, y: 560 },
            ],
          },
        ],
        visible,
      ),
    ).toBeFalse();
  });

  it('should be true when a shape lies outside', () => {
    expect(
      isAnyElementOutside(
        [
          { x: 100, y: 100, width: 75, height: 75 },
          { x: 1200, y: 100, width: 75, height: 75 },
        ],
        visible,
      ),
    ).toBeTrue();
  });

  it('should be true when a shape is only partly visible', () => {
    expect(
      isAnyElementOutside([{ x: 950, y: 100, width: 75, height: 75 }], visible),
    ).toBeTrue();
    expect(
      isAnyElementOutside([{ x: -10, y: 100, width: 75, height: 75 }], visible),
    ).toBeTrue();
  });

  it('should be true when a waypoint of a line lies outside', () => {
    expect(
      isAnyElementOutside(
        [
          {
            waypoints: [
              { x: 100, y: 100 },
              { x: 100, y: 700 },
            ],
          },
        ],
        visible,
      ),
    ).toBeTrue();
  });

  it('should respect a moved and zoomed visible area', () => {
    const shape = { x: 100, y: 100, width: 75, height: 75 };

    expect(
      isAnyElementOutside([shape], { x: 150, y: 0, width: 500, height: 300 }),
    ).toBeTrue();
    expect(
      isAnyElementOutside([shape], { x: 50, y: 50, width: 500, height: 300 }),
    ).toBeFalse();
  });
});
