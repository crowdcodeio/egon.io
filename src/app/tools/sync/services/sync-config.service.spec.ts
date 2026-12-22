import { TestBed } from '@angular/core/testing';
import {
  resolveSkaldUrl,
  SyncConfigService,
} from 'src/app/tools/sync/services/sync-config.service';

describe('SyncConfigService', () => {
  it('should give every instance its own client id', () => {
    const first = TestBed.inject(SyncConfigService);
    TestBed.resetTestingModule();
    const second = TestBed.inject(SyncConfigService);

    expect(first.clientId.length).toBeGreaterThan(8);
    expect(first.clientId).not.toEqual(second.clientId);
  });

  describe('resolveSkaldUrl', () => {
    const ORIGIN = 'https://skald.example';

    it('should use the configured URL without a query parameter', () => {
      expect(resolveSkaldUrl('http://localhost:8080', '', ORIGIN)).toEqual(
        'http://localhost:8080',
      );
      expect(
        resolveSkaldUrl('http://localhost:8080', '?storyUrl=x', ORIGIN),
      ).toEqual('http://localhost:8080');
    });

    it('should let the query parameter name another service on this machine', () => {
      expect(
        resolveSkaldUrl(
          'http://localhost:8080',
          '?skald=http%3A%2F%2F127.0.0.1%3A9090%2F',
          ORIGIN,
        ),
      ).toEqual('http://127.0.0.1:9090');
    });

    it('should ignore a query parameter that names a foreign server', () => {
      [
        '?skald=http%3A%2F%2Fmeeting-room%3A9090%2F',
        '?skald=https%3A%2F%2Flocalhost.evil.example',
        '?skald=javascript%3Aalert(1)',
        '?skald=nonsense',
      ].forEach((search) =>
        expect(
          resolveSkaldUrl('http://localhost:8080', search, ORIGIN),
        ).toEqual('http://localhost:8080'),
      );
    });

    it('should use the address of the page when the build is served next to the service', () => {
      expect(resolveSkaldUrl('/', '', ORIGIN)).toEqual(ORIGIN);
      expect(resolveSkaldUrl('/', '', ORIGIN + '/stories/')).toEqual(
        ORIGIN + '/stories',
      );
      expect(resolveSkaldUrl('/', '?skald=', ORIGIN)).toEqual('');
    });

    it('should leave file name, query and fragment of the page out of the service URL', () => {
      expect(
        resolveSkaldUrl('/', '', ORIGIN + '/stories/index.html?x=/../evil#y'),
      ).toEqual(ORIGIN + '/stories');
      expect(
        resolveSkaldUrl('/', '', ORIGIN + '/?next=//evil.example'),
      ).toEqual(ORIGIN);
      expect(resolveSkaldUrl('/', '', 'nonsense')).toEqual('');
    });

    it('should switch off with an empty configuration or an empty query parameter', () => {
      expect(resolveSkaldUrl('', '', ORIGIN)).toEqual('');
      expect(
        resolveSkaldUrl('http://localhost:8080', '?skald=', ORIGIN),
      ).toEqual('');
    });
  });
});
