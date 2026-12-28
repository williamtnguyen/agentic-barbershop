/// <reference lib="webworker" />
/** The face tracking worker: tracker.ts does the work. */

import { createTracker, type ToTracker } from "./tracker";

declare const self: DedicatedWorkerGlobalScope;

const onMessage = createTracker((message) => self.postMessage(message));
self.onmessage = (event: MessageEvent<ToTracker>) => onMessage(event.data);
