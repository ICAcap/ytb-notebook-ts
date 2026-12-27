"use client";

import isOnline from "is-online";
import {
	createContext,
	useContext,
	useEffect,
	useRef,
	useState,
	type ReactNode,
} from "react";
import { Toaster, toast } from "react-hot-toast";
import {
	ConnectivityMonitor,
	type ConnectivityStatus,
} from "../../utils/connectivityMonitor";

const PROBE_TIMEOUT_MS = 4_000;
const CONNECTIVITY_TOAST_ID = "internet-status";

// custom context for network status
const NetworkStatusContext = createContext<ConnectivityStatus | undefined>(
	undefined,
);

// custom hook to check network status
export function useNetworkStatus(): ConnectivityStatus {
	const status = useContext(NetworkStatusContext);

	if (status === undefined) {
		throw new Error(
			"useNetworkStatus must be used inside NetworkStatusProvider",
		);
	}

	return status;
}

/**
 * Checks general internet connectivity for the whole app and owns the
 * connectivity toast.
 *
 * This is intentionally independent of the video player: losing the internet
 * does not pause or resume playback. Buffered video can keep playing, and the
 * YouTube player handles its own stalls and recovery.
 */
export function NetworkStatusProvider({ children }: { children: ReactNode }) {
	const [status, setStatus] = useState<ConnectivityStatus>("unknown");
	const offlineToastShown = useRef(false);

	useEffect(() => {
		const monitor = new ConnectivityMonitor({
			probe: (signal) => isOnline({ timeout: PROBE_TIMEOUT_MS, signal }),
		});

		const unsubscribe = monitor.subscribe(setStatus);
		const handleOffline = () => monitor.reportOffline();
		const handleOnline = () => monitor.reportOnline();
		const handleVisibilityChange = () => monitor.setPaused(document.hidden);

		window.addEventListener("offline", handleOffline);
		window.addEventListener("online", handleOnline);
		document.addEventListener("visibilitychange", handleVisibilityChange);

		monitor.start();

		// Establish visibility before the initial check so a background tab
		// does not start probing immediately.
		monitor.setPaused(document.hidden);
		if (navigator.onLine) {
			monitor.reportOnline();
		} else {
			monitor.reportOffline();
		}

		return () => {
			window.removeEventListener("offline", handleOffline);
			window.removeEventListener("online", handleOnline);
			document.removeEventListener("visibilitychange", handleVisibilityChange);
			unsubscribe();
			monitor.stop();
			toast.dismiss(CONNECTIVITY_TOAST_ID);
		};
	}, []);

	useEffect(() => {
		if (status === "offline") {
			// The monitor may pass through "checking" while retrying a recovery.
			// Keep this guard so one outage produces one persistent toast rather
			// than a new toast on every failed retry.
			if (offlineToastShown.current) return;

			offlineToastShown.current = true;
			toast.error(
				"No internet connection. Some features may not work until you're back online.",
				{
					id: CONNECTIVITY_TOAST_ID,
					duration: Infinity,
				},
			);
			return;
		}

		if (status === "online" && offlineToastShown.current) {
			offlineToastShown.current = false;
			toast.success("Back online", {
				id: CONNECTIVITY_TOAST_ID,
				duration: 3_000,
			});
		}
	}, [status]);

	return (
		<NetworkStatusContext.Provider value={status}>
			{children}
			<Toaster />
		</NetworkStatusContext.Provider>
	);
}
