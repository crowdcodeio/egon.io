import { Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { SyncService } from 'src/app/tools/sync/services/sync.service';

/** Connection state of the synchronisation with the skald-service and the button for a commit on demand. */
@Component({
  selector: 'app-sync-status',
  templateUrl: './sync-status.component.html',
  styleUrls: ['./sync-status.component.scss'],
  imports: [MatButtonModule],
})
export class SyncStatusComponent {
  private readonly syncService = inject(SyncService);

  readonly enabled = this.syncService.enabled;
  readonly connected = computed(() => this.syncService.state() === 'connected');
  readonly stateDescription = computed(() =>
    this.connected()
      ? 'Connected to the skald-service'
      : 'No connection to the skald-service',
  );
  readonly committing = signal(false);

  async commit(): Promise<void> {
    this.committing.set(true);
    try {
      await this.syncService.commit();
    } finally {
      this.committing.set(false);
    }
  }
}
