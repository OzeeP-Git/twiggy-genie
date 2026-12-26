import { EventEmitter } from 'node:events';

export type AppEvent =
  | { type: 'cart'; userId: string }
  | { type: 'order'; userId: string; orderId: string; status: string };

/** Tells live streams in this process to look at the database now instead of at their next check. Never the only path: see http/live.ts. */
export class EventBus {
  private readonly emitter = new EventEmitter().setMaxListeners(0);
  publish(event: AppEvent) { this.emitter.emit(event.userId, event); }
  subscribe(userId: string, listener: (event: AppEvent) => void) {
    this.emitter.on(userId, listener);
    return () => { this.emitter.off(userId, listener); };
  }
}
