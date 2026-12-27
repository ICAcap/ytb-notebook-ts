// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ConnectivityMonitor,
	type ConnectivityStatus,
	type ConnectivityTimings,
} from "../connectivityMonitor";

const TEST_TIMINGS: ConnectivityTimings = {
	onlineCheckIntervalMs: 1_000,
	firstFailureRetryMs: 100,
	offlineRetryDelaysMs: [200, 400],
};

async function flushAsyncWork(): Promise<void> {
	// advanceTimersByTimeAsync also flushes promise callbacks queued by timers.
	await vi.advanceTimersByTimeAsync(0);
}

function createMonitor(
	probe: (signal: AbortSignal) => Promise<boolean>,
): {
	monitor: ConnectivityMonitor;
	statuses: ConnectivityStatus[];
} {
	const monitor = new ConnectivityMonitor({
		probe,
		timings: TEST_TIMINGS,
	});
	const statuses: ConnectivityStatus[] = [];

	monitor.subscribe((status) => statuses.push(status));
	monitor.start();

	return { monitor, statuses };
}

function deferred<T>(): {
	promise: Promise<T>;
	resolve: (value: T) => void;
} {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((promiseResolve) => {
		resolve = promiseResolve;
	});

	return { promise, resolve };
}

describe("ConnectivityMonitor", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("waits for a successful probe before becoming online, then checks periodically", async () => {
		const probe = vi.fn(async () => true);
		const { monitor, statuses } = createMonitor(probe);

		monitor.reportOnline();
		expect(monitor.getStatus()).toBe("checking");

		await flushAsyncWork();
		expect(monitor.getStatus()).toBe("online");
		expect(statuses).toEqual(["checking", "online"]);

		await vi.advanceTimersByTimeAsync(TEST_TIMINGS.onlineCheckIntervalMs - 1);
		expect(probe).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1);
		expect(probe).toHaveBeenCalledTimes(2);

		monitor.stop();
	});

	it("needs two consecutive failures before reporting offline", async () => {
		const probe = vi.fn(async () => false);
		const { monitor, statuses } = createMonitor(probe);

		monitor.reportOnline();
		await flushAsyncWork();

		// The first failure is only a warning; keep showing "checking".
		expect(monitor.getStatus()).toBe("checking");
		expect(probe).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(TEST_TIMINGS.firstFailureRetryMs - 1);
		expect(probe).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1);
		expect(monitor.getStatus()).toBe("offline");
		expect(probe).toHaveBeenCalledTimes(2);
		expect(statuses).toEqual(["checking", "offline"]);

		monitor.stop();
	});

	it("treats a rejected probe as a failed check", async () => {
		const probe = vi
			.fn()
			.mockRejectedValueOnce(new Error("probe failed"))
			.mockResolvedValue(false);
		const { monitor } = createMonitor(probe);

		monitor.reportOnline();
		await flushAsyncWork();
		expect(monitor.getStatus()).toBe("checking");

		await vi.advanceTimersByTimeAsync(TEST_TIMINGS.firstFailureRetryMs);
		expect(monitor.getStatus()).toBe("offline");

		monitor.stop();
	});

	it("does not start another probe while one is still pending", async () => {
		const pendingProbe = deferred<boolean>();
		const probe = vi.fn(() => pendingProbe.promise);
		const { monitor } = createMonitor(probe);

		monitor.reportOnline();
		await vi.advanceTimersByTimeAsync(
			TEST_TIMINGS.onlineCheckIntervalMs * 2,
		);

		expect(probe).toHaveBeenCalledTimes(1);
		expect(monitor.getStatus()).toBe("checking");

		pendingProbe.resolve(true);
		await flushAsyncWork();
		expect(monitor.getStatus()).toBe("online");

		monitor.stop();
	});

	it("reacts immediately to browser offline and online signals", async () => {
		const probe = vi.fn(async () => true);
		const { monitor } = createMonitor(probe);

		monitor.reportOnline();
		await flushAsyncWork();
		expect(monitor.getStatus()).toBe("online");

		monitor.reportOffline();
		expect(monitor.getStatus()).toBe("offline");

		monitor.reportOnline();
		expect(monitor.getStatus()).toBe("checking");

		await flushAsyncWork();
		expect(monitor.getStatus()).toBe("online");

		monitor.stop();
	});

	it("does not poll while paused and checks immediately after resuming", async () => {
		const probe = vi.fn(async () => true);
		const { monitor } = createMonitor(probe);

		monitor.reportOnline();
		await flushAsyncWork();
		expect(probe).toHaveBeenCalledTimes(1);

		monitor.setPaused(true);
		await vi.advanceTimersByTimeAsync(
			TEST_TIMINGS.onlineCheckIntervalMs * 3,
		);
		expect(probe).toHaveBeenCalledTimes(1);

		monitor.setPaused(false);
		expect(probe).toHaveBeenCalledTimes(2);

		await flushAsyncWork();
		expect(monitor.getStatus()).toBe("online");

		monitor.stop();
	});

	it("ignores a probe result that arrives after the monitor was paused", async () => {
		const pendingProbe = deferred<boolean>();
		let probeSignal: AbortSignal | undefined;
		const probe = vi.fn((signal: AbortSignal) => {
			probeSignal = signal;
			return pendingProbe.promise;
		});
		const { monitor, statuses } = createMonitor(probe);

		monitor.reportOnline();
		monitor.setPaused(true);

		expect(probeSignal?.aborted).toBe(true);

		pendingProbe.resolve(false);
		await flushAsyncWork();

		// Hiding a tab must not be confused with losing the internet.
		expect(monitor.getStatus()).toBe("checking");
		expect(statuses).not.toContain("offline");

		monitor.stop();
	});

	it("ignores a probe result and stops all timers after stopping", async () => {
		const pendingProbe = deferred<boolean>();
		let probeSignal: AbortSignal | undefined;
		const probe = vi.fn((signal: AbortSignal) => {
			probeSignal = signal;
			return pendingProbe.promise;
		});
		const { monitor, statuses } = createMonitor(probe);

		monitor.reportOnline();
		monitor.stop();

		expect(probeSignal?.aborted).toBe(true);

		pendingProbe.resolve(false);
		await vi.advanceTimersByTimeAsync(
			TEST_TIMINGS.onlineCheckIntervalMs * 2,
		);

		expect(monitor.getStatus()).toBe("checking");
		expect(statuses).not.toContain("offline");
		expect(probe).toHaveBeenCalledTimes(1);
	});

	it("backs off while offline and retries with the configured delays", async () => {
		const probe = vi.fn(async () => false);
		const { monitor } = createMonitor(probe);

		monitor.reportOnline();
		await flushAsyncWork();
		expect(probe).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(TEST_TIMINGS.firstFailureRetryMs);
		expect(monitor.getStatus()).toBe("offline");
		expect(probe).toHaveBeenCalledTimes(2);

		// The first offline retry uses the first configured delay (200ms).
		await vi.advanceTimersByTimeAsync(199);
		expect(probe).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(probe).toHaveBeenCalledTimes(3);

		// The next failed recovery advances to the second delay (400ms).
		await vi.advanceTimersByTimeAsync(399);
		expect(probe).toHaveBeenCalledTimes(3);
		await vi.advanceTimersByTimeAsync(1);
		expect(probe).toHaveBeenCalledTimes(4);

		monitor.stop();
	});
});
