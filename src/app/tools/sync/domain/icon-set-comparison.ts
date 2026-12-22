import { INITIAL_ICON_SET_NAME } from 'src/app/domain/entities/constants';
import { IconSetExportConfiguration } from 'src/app/domain/entities/icon-set-export-configuration';

export interface IconSetComparison {
  /** the icons of the server plus the icons only the browser has */
  merged: IconSetExportConfiguration;
  /** the server knows icons the browser has to load before it can draw the story */
  serverHasUnknownIcons: boolean;
  /** the server's icon set is empty or lacks icons of the browser, so the browser reports its set */
  browserHasUnknownIcons: boolean;
}

/** Compares the icon set of a snapshot with the icon set of the browser, by icon name per kind. */
export function compareIconSets(
  server: Partial<IconSetExportConfiguration> | null | undefined,
  browser: IconSetExportConfiguration | undefined,
): IconSetComparison {
  const serverActors = server?.actors ?? {};
  const serverWorkObjects = server?.workObjects ?? {};
  const browserActors = browser?.actors ?? {};
  const browserWorkObjects = browser?.workObjects ?? {};

  return {
    merged: {
      name: server?.name || browser?.name || INITIAL_ICON_SET_NAME,
      actors: { ...browserActors, ...serverActors },
      workObjects: { ...browserWorkObjects, ...serverWorkObjects },
    },
    serverHasUnknownIcons:
      hasNamesMissingIn(serverActors, browserActors) ||
      hasNamesMissingIn(serverWorkObjects, browserWorkObjects),
    browserHasUnknownIcons:
      hasNamesMissingIn(browserActors, serverActors) ||
      hasNamesMissingIn(browserWorkObjects, serverWorkObjects),
  };
}

function hasNamesMissingIn(
  icons: Record<string, string>,
  others: Record<string, string>,
): boolean {
  return Object.keys(icons).some((name) => !(name in others));
}
