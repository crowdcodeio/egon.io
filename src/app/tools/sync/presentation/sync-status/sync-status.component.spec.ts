import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SyncConnectionState } from 'src/app/tools/sync/domain/sync-types';
import { SyncStatusComponent } from 'src/app/tools/sync/presentation/sync-status/sync-status.component';
import { SyncService } from 'src/app/tools/sync/services/sync.service';

describe('SyncStatusComponent', () => {
  let fixture: ComponentFixture<SyncStatusComponent>;
  let state: WritableSignal<SyncConnectionState>;
  let commit: jasmine.Spy;

  function create(enabled: boolean): HTMLElement {
    state = signal<SyncConnectionState>(enabled ? 'connected' : 'off');
    commit = jasmine.createSpy('commit').and.resolveTo();
    TestBed.configureTestingModule({
      imports: [SyncStatusComponent],
      providers: [
        { provide: SyncService, useValue: { enabled, state, commit } },
      ],
    });
    fixture = TestBed.createComponent(SyncStatusComponent);
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  it('should show nothing when the synchronisation is off', () => {
    const element = create(false);

    expect(element.querySelector('#buttonSyncCommit')).toBeNull();
    expect(element.querySelector('#syncState')).toBeNull();
  });

  it('should show the connection state', () => {
    const element = create(true);
    const syncState = element.querySelector('#syncState')!;
    expect(syncState.getAttribute('aria-label')).toEqual(
      'Connected to the skald-service',
    );
    expect(syncState.classList.contains('connected')).toBeTrue();

    state.set('disconnected');
    fixture.detectChanges();

    expect(syncState.getAttribute('aria-label')).toEqual(
      'No connection to the skald-service',
    );
    expect(syncState.classList.contains('connected')).toBeFalse();
    expect(
      element.querySelector<HTMLButtonElement>('#buttonSyncCommit')?.disabled,
    ).toBeTrue();
  });

  it('should commit on click', async () => {
    const element = create(true);

    element.querySelector<HTMLButtonElement>('#buttonSyncCommit')!.click();
    await fixture.whenStable();

    expect(commit).toHaveBeenCalledTimes(1);
  });
});
