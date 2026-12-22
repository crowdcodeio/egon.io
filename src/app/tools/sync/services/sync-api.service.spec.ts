import { TestBed } from '@angular/core/testing';
import {
  StoryChangedError,
  SyncApiService,
  SyncHttpError,
} from 'src/app/tools/sync/services/sync-api.service';
import { SyncConfigService } from 'src/app/tools/sync/services/sync-config.service';

describe('SyncApiService', () => {
  let service: SyncApiService;
  let fetchSpy: jasmine.Spy<typeof fetch>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: SyncConfigService,
          useValue: {
            baseUrl: 'http://skald.test',
            clientId: 'me',
            enabled: true,
          },
        },
      ],
    });
    service = TestBed.inject(SyncApiService);
    fetchSpy = spyOn(window, 'fetch');
  });

  function answer(status: number, body?: unknown): void {
    fetchSpy.and.resolveTo(
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
      }),
    );
  }

  it('should post changes as JSON and return the answer', async () => {
    const response = { revision: 2, accepted: [], rejected: [] };
    answer(200, response);
    const request = {
      clientId: 'me',
      storyId: 's',
      upserts: [],
      deletes: [],
    };

    expect(await service.postChanges(request)).toEqual(response);

    const [url, init] = fetchSpy.calls.mostRecent().args;
    expect(url).toEqual('http://skald.test/api/v1/story/changes');
    expect(init?.method).toEqual('POST');
    expect(init?.body).toEqual(JSON.stringify(request));
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('should tell a changed story (409) from other errors', async () => {
    const request = { clientId: 'me', storyId: 's', upserts: [], deletes: [] };

    answer(409);
    await expectAsync(service.postChanges(request)).toBeRejectedWith(
      new StoryChangedError(),
    );

    answer(500);
    await expectAsync(service.postChanges(request)).toBeRejectedWith(
      new SyncHttpError(500),
    );
  });

  it('should deliver a rendering as image/png', async () => {
    answer(204);
    const png = new Blob(['png'], { type: 'image/png' });

    await service.postRendering('r 1', png);

    const [url, init] = fetchSpy.calls.mostRecent().args;
    expect(url).toEqual('http://skald.test/api/v1/story/renderings/r%201');
    expect(init?.headers).toEqual({ 'Content-Type': 'image/png' });
    expect(init?.body).toBe(png);
  });

  it('should put the icon set, get the snapshot and commit', async () => {
    answer(204);
    await service.putIconSet({ name: 'default', actors: {}, workObjects: {} });
    expect(fetchSpy.calls.mostRecent().args[0]).toEqual(
      'http://skald.test/api/v1/story/icon-set',
    );
    expect(fetchSpy.calls.mostRecent().args[1]?.method).toEqual('PUT');

    answer(200, { storyId: 's' });
    expect((await service.getSnapshot()).storyId).toEqual('s');
    expect(fetchSpy.calls.mostRecent().args[0]).toEqual(
      'http://skald.test/api/v1/story',
    );

    answer(200, { committed: true, commitId: 'abc123' });
    expect(await service.commit()).toEqual({
      committed: true,
      commitId: 'abc123',
    });
    expect(fetchSpy.calls.mostRecent().args[0]).toEqual(
      'http://skald.test/api/v1/story/commit',
    );
  });
});
