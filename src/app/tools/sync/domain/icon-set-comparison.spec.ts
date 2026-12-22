import { compareIconSets } from 'src/app/tools/sync/domain/icon-set-comparison';

const browser = {
  name: 'default',
  actors: { Person: '<svg p/>' },
  workObjects: { Document: '<svg d/>' },
};

describe('compareIconSets', () => {
  it('should let the browser report its set when the snapshot has none', () => {
    [null, undefined, {}, { name: '', actors: {}, workObjects: {} }].forEach(
      (server) => {
        const comparison = compareIconSets(server, browser);

        expect(comparison.browserHasUnknownIcons).toBeTrue();
        expect(comparison.serverHasUnknownIcons).toBeFalse();
        expect(comparison.merged).toEqual(browser);
      },
    );
  });

  it('should do nothing when both know the same icons', () => {
    const comparison = compareIconSets({ ...browser }, browser);

    expect(comparison.browserHasUnknownIcons).toBeFalse();
    expect(comparison.serverHasUnknownIcons).toBeFalse();
  });

  it('should let the browser report its set when the snapshot lacks one of its icons', () => {
    const comparison = compareIconSets(
      { ...browser, workObjects: {} },
      browser,
    );

    expect(comparison.browserHasUnknownIcons).toBeTrue();
    expect(comparison.serverHasUnknownIcons).toBeFalse();
  });

  it('should merge when the snapshot has icons the browser lacks', () => {
    const comparison = compareIconSets(
      { name: 'meeting', actors: { Robot: '<svg r/>' }, workObjects: {} },
      browser,
    );

    expect(comparison.serverHasUnknownIcons).toBeTrue();
    expect(comparison.browserHasUnknownIcons).toBeTrue();
    expect(comparison.merged).toEqual({
      name: 'meeting',
      actors: { Person: '<svg p/>', Robot: '<svg r/>' },
      workObjects: { Document: '<svg d/>' },
    });
  });

  it('should work without an icon set in the browser', () => {
    const comparison = compareIconSets(null, undefined);

    expect(comparison.browserHasUnknownIcons).toBeFalse();
    expect(comparison.serverHasUnknownIcons).toBeFalse();
  });
});
