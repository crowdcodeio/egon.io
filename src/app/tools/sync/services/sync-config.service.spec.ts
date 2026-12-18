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
    it('should use the configured URL without a query parameter', () => {
      expect(resolveSkaldUrl('http://localhost:8080', '')).toEqual(
        'http://localhost:8080',
      );
      expect(resolveSkaldUrl('http://localhost:8080', '?storyUrl=x')).toEqual(
        'http://localhost:8080',
      );
    });

    it('should let the query parameter override the configured URL', () => {
      expect(
        resolveSkaldUrl(
          'http://localhost:8080',
          '?skald=http%3A%2F%2Fmeeting-room%3A9090%2F',
        ),
      ).toEqual('http://meeting-room:9090');
    });

    it('should switch off with an empty configuration or an empty query parameter', () => {
      expect(resolveSkaldUrl('', '')).toEqual('');
      expect(resolveSkaldUrl('http://localhost:8080', '?skald=')).toEqual('');
    });
  });
});
