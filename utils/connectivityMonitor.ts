export type ConnectivityStatus = "unknown" | "checking" | "online" | "offline";

export type InternetProbe = (signal: AbortSignal) => Promise<boolean>;

export type ConnectivityTimings = {
	/** How often to recheck while the connection is believed to be healthy. */
	onlineCheckIntervalMs: number;
	/** Delay before retrying after the first failed check. */
	firstFailureRetryMs: number;
	/** Delays between recovery checks while offline; the last entry repeats. */
	offlineRetryDelaysMs: readonly number[];
};

export const DEFAULT_CONNECTIVITY_TIMINGS: ConnectivityTimings = {
	onlineCheckIntervalMs: 15_000,
	firstFailureRetryMs: 2_000,
	offlineRetryDelaysMs: [5_000, 10_000, 20_000, 30_000],
};

export type ConnectivityMonitorOptions = {
	probe: InternetProbe;
	timings?: Partial<ConnectivityTimings>;
};

type ProbeMode =
	// A normal check where a single failure is only a warning. We wait for a
	// second consecutive failure before declaring the connection offline.
	| "confirm"
	// A recovery check started while already offline. Failing it simply keeps
	// us offline and schedules the next backoff retry.
	| "offline";

type ActiveProbe = {
	id: number;
	controller: AbortController;
};

type ConnectivityListener = (status: ConnectivityStatus) => void;

/**
 * Owns the connectivity state machine and its timers.
 *
 * This class deliberately knows nothing about React or the browser. The
 * provider subscribes to it, forwards browser events, and turns transitions
 * into toasts. Keeping those concerns separate lets tests drive the whole
 * scheduling algorithm with fake timers and a stubbed probe.
 */
export class ConnectivityMonitor {
	private readonly probe: InternetProbe;
	private readonly timings: ConnectivityTimings;

	private status: ConnectivityStatus = "unknown";
	private readonly listeners = new Set<ConnectivityListener>();

	private started = false;
	private paused = false;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private activeProbe: ActiveProbe | null = null;
	private nextProbeId = 1;

	// A failed probe is not enough on its own: a dropped packet or a slow
	// request should not start an outage. We mark offline only after two
	// consecutive failures.
	private consecutiveFailures = 0;
	// Advances through offlineRetryDelaysMs each time a recovery attempt fails.
	private offlineRetryStage = 0;

	constructor({ probe, timings = {} }: ConnectivityMonitorOptions) {
		this.probe = probe;
		this.timings = {
			onlineCheckIntervalMs:
				timings.onlineCheckIntervalMs ??
				DEFAULT_CONNECTIVITY_TIMINGS.onlineCheckIntervalMs,
			firstFailureRetryMs:
				timings.firstFailureRetryMs ??
				DEFAULT_CONNECTIVITY_TIMINGS.firstFailureRetryMs,
			offlineRetryDelaysMs:
				timings.offlineRetryDelaysMs ??
				DEFAULT_CONNECTIVITY_TIMINGS.offlineRetryDelaysMs,
		};

		if (this.timings.offlineRetryDelaysMs.length === 0) {
			throw new RangeError("offlineRetryDelaysMs must contain at least one delay");
		}
	}

	getStatus(): ConnectivityStatus {
		return this.status;
	}

	subscribe(listener: ConnectivityListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	start(): void {
		this.started = true;
	}

	stop(): void {
		this.started = false;
		this.clearTimer();
		this.cancelActiveProbe();
	}

	/**
	 * Called for the browser's `online` event and for the initial check when
	 * the browser reports a network connection.
	 *
	 * The state becomes "checking" immediately, but it only becomes "online"
	 * after the probe succeeds. A previous probe is aborted because it may
	 * have been using the network interface that just went away.
	 */
	reportOnline(): void {
		if (!this.started) return;

		this.clearTimer();
		this.cancelActiveProbe();
		this.consecutiveFailures = 0;
		this.setStatus("checking");

		if (!this.paused) {
			this.runProbe("confirm");
		}
	}

	/**
	 * Called for the browser's `offline` event and for the initial state when
	 * `navigator.onLine` is false. Unlike a failed probe, this is an immediate
	 * offline signal, so we do not wait for a second confirmation.
	 */
	reportOffline(): void {
		if (!this.started) return;

		this.clearTimer();
		this.cancelActiveProbe();
		this.consecutiveFailures = 0;

		if (this.status !== "offline") {
			this.offlineRetryStage = 0;
			this.setStatus("offline");
		}

		if (!this.paused) {
			this.scheduleOfflineRetry();
		}
	}

	/**
	 * Hidden tabs do not need to probe the network. Timers and in-flight
	 * requests are suspended until the tab becomes visible again, at which
	 * point an immediate check runs.
	 */
	setPaused(paused: boolean): void {
		if (this.paused === paused) return;

		this.paused = paused;

		if (paused) {
			this.clearTimer();
			this.cancelActiveProbe();
			return;
		}

		if (!this.started || this.status === "unknown") return;

		this.runProbe(this.status === "offline" ? "offline" : "confirm");
	}

	private async probeAndApply(
		id: number,
		signal: AbortSignal,
		mode: ProbeMode,
	): Promise<void> {
		let isOnline = false;

		try {
			isOnline = await this.probe(signal);
		} catch {
			// A rejected probe is still a failed connectivity check. The
			// important part is that it does not bypass the two-failure rule.
			isOnline = false;
		}

		// A probe is stale if it was aborted by a browser event, the tab being
		// hidden, or unmounting. In that case its result must be ignored:
		// otherwise hiding a tab could look like losing the internet.
		if (this.activeProbe?.id !== id) return;

		this.activeProbe = null;

		if (isOnline) {
			this.handleProbeSuccess();
		} else {
			this.handleProbeFailure(mode);
		}
	}

	private handleProbeSuccess(): void {
		this.consecutiveFailures = 0;
		this.offlineRetryStage = 0;
		this.setStatus("online");
		this.schedule(this.timings.onlineCheckIntervalMs, () => {
			this.runProbe("confirm");
		});
	}

	private handleProbeFailure(mode: ProbeMode): void {
		if (mode === "offline") {
			this.advanceOfflineRetry();
			return;
		}

		this.consecutiveFailures += 1;

		if (this.consecutiveFailures >= 2) {
			this.consecutiveFailures = 0;
			this.offlineRetryStage = 0;
			this.setStatus("offline");
			this.scheduleOfflineRetry();
			return;
		}

		// Keep the current UI status as "checking" while we give the connection
		// one quick retry. No offline toast is shown at this point.
		this.setStatus("checking");
		this.schedule(this.timings.firstFailureRetryMs, () => {
			this.runProbe("confirm");
		});
	}

	private advanceOfflineRetry(): void {
		const lastStage = this.timings.offlineRetryDelaysMs.length - 1;
		this.offlineRetryStage = Math.min(this.offlineRetryStage + 1, lastStage);
		this.scheduleOfflineRetry();
	}

	private scheduleOfflineRetry(): void {
		const delays = this.timings.offlineRetryDelaysMs;
		const delay = delays[Math.min(this.offlineRetryStage, delays.length - 1)];
		this.schedule(delay, () => {
			this.runProbe("offline");
		});
	}

	private runProbe(mode: ProbeMode): void {
		if (!this.started || this.paused || this.activeProbe) return;

		this.clearTimer();

		const controller = new AbortController();
		const id = this.nextProbeId++;
		this.activeProbe = { id, controller };

		void this.probeAndApply(id, controller.signal, mode);
	}

	private cancelActiveProbe(): void {
		if (!this.activeProbe) return;

		// Abort the request and clear the reference first. probeAndApply checks
		// the reference before applying a result, so an aborted probe that
		// resolves to false cannot change the state.
		this.activeProbe.controller.abort();
		this.activeProbe = null;
	}

	private schedule(delayMs: number, task: () => void): void {
		this.clearTimer();

		if (!this.started || this.paused) return;

		this.timer = setTimeout(() => {
			this.timer = null;
			task();
		}, delayMs);
	}

	private clearTimer(): void {
		if (this.timer === null) return;

		clearTimeout(this.timer);
		this.timer = null;
	}

	private setStatus(nextStatus: ConnectivityStatus): void {
		if (this.status === nextStatus) return;

		this.status = nextStatus;

		for (const listener of this.listeners) {
			listener(nextStatus);
		}
	}
}
