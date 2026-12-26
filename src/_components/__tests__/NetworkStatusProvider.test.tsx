import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	NetworkStatusProvider,
	useNetworkStatus,
} from "../NetworkStatusProvider";

const mocks = vi.hoisted(() => ({
	isOnline: vi.fn(),
	toastError: vi.fn(),
	toastSuccess: vi.fn(),
	toastDismiss: vi.fn(),
}));

vi.mock("is-online", () => ({
	default: mocks.isOnline,
}));

vi.mock("react-hot-toast", () => ({
	Toaster: () => null,
	toast: {
		error: mocks.toastError,
		success: mocks.toastSuccess,
		dismiss: mocks.toastDismiss,
	},
}));

const TOAST_ID = "internet-status";

function StatusProbe() {
	const status = useNetworkStatus();

	return <output data-testid="network-status">{status}</output>;
}

function renderProvider() {
	return render(
		<NetworkStatusProvider>
			<StatusProbe />
		</NetworkStatusProvider>,
	);
}

function setNavigatorOnline(value: boolean): void {
	Object.defineProperty(window.navigator, "onLine", {
		configurable: true,
		value,
	});
}

async function flushAsyncWork(): Promise<void> {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(0);
	});
}

function getStatus(): string | null {
	return screen.getByTestId("network-status").textContent;
}

describe("NetworkStatusProvider", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		setNavigatorOnline(true);
		mocks.isOnline.mockReset();
		mocks.isOnline.mockResolvedValue(true);
		mocks.toastError.mockReset();
		mocks.toastSuccess.mockReset();
		mocks.toastDismiss.mockReset();
	});

	afterEach(() => {
		cleanup();
		vi.useRealTimers();
		setNavigatorOnline(true);
	});

	it("checks internet connectivity on mount and becomes online", async () => {
		renderProvider();

		expect(mocks.isOnline).toHaveBeenCalledTimes(1);
		expect(mocks.isOnline).toHaveBeenCalledWith(
			expect.objectContaining({
				timeout: 4_000,
				signal: expect.any(AbortSignal),
			}),
		);
		expect(getStatus()).toBe("checking");

		await flushAsyncWork();

		expect(getStatus()).toBe("online");
		expect(mocks.toastError).not.toHaveBeenCalled();
		expect(mocks.toastSuccess).not.toHaveBeenCalled();
	});

	it("starts offline when the browser reports no network", () => {
		setNavigatorOnline(false);
		renderProvider();

		expect(getStatus()).toBe("offline");
		expect(mocks.isOnline).not.toHaveBeenCalled();
		expect(mocks.toastError).toHaveBeenCalledTimes(1);
		expect(mocks.toastError).toHaveBeenCalledWith(
			expect.stringContaining("No internet connection"),
			expect.objectContaining({ id: TOAST_ID, duration: Infinity }),
		);
	});

	it("shows one persistent error toast when the browser goes offline", async () => {
		renderProvider();
		await flushAsyncWork();

		act(() => {
			window.dispatchEvent(new Event("offline"));
		});
		act(() => {
			window.dispatchEvent(new Event("offline"));
		});

		expect(getStatus()).toBe("offline");
		expect(mocks.toastError).toHaveBeenCalledTimes(1);
		expect(mocks.toastError).toHaveBeenCalledWith(
			expect.stringContaining("No internet connection"),
			expect.objectContaining({ id: TOAST_ID, duration: Infinity }),
		);
	});

	it("replaces the offline toast after a successful online recovery", async () => {
		renderProvider();
		await flushAsyncWork();

		act(() => {
			window.dispatchEvent(new Event("offline"));
		});
		expect(getStatus()).toBe("offline");

		act(() => {
			window.dispatchEvent(new Event("online"));
		});
		expect(getStatus()).toBe("checking");

		await flushAsyncWork();

		expect(getStatus()).toBe("online");
		expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
		expect(mocks.toastSuccess).toHaveBeenCalledWith(
			"Back online",
			expect.objectContaining({ id: TOAST_ID, duration: 3_000 }),
		);
		expect(mocks.toastDismiss).not.toHaveBeenCalled();
	});

	it("does not repeat the offline toast when recovery checks fail", async () => {
		renderProvider();
		await flushAsyncWork();

		act(() => {
			window.dispatchEvent(new Event("offline"));
		});
		expect(mocks.toastError).toHaveBeenCalledTimes(1);

		mocks.isOnline.mockResolvedValue(false);
		act(() => {
			window.dispatchEvent(new Event("online"));
		});

		// First failed recovery check only puts us in "checking".
		await flushAsyncWork();
		expect(getStatus()).toBe("checking");

		// The second failure confirms we are still offline, but it belongs to
		// the same outage, so the persistent toast is not replaced or repeated.
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2_000);
		});
		expect(getStatus()).toBe("offline");
		expect(mocks.toastError).toHaveBeenCalledTimes(1);
	});

	it("does not toast when unmounted while a check is pending", async () => {
		let resolveProbe!: (isOnline: boolean) => void;
		const pendingProbe = new Promise<boolean>((resolve) => {
			resolveProbe = resolve;
		});
		mocks.isOnline.mockReturnValue(pendingProbe);

		const { unmount } = renderProvider();
		expect(getStatus()).toBe("checking");

		unmount();

		await act(async () => {
			resolveProbe(false);
			await vi.advanceTimersByTimeAsync(0);
		});

		expect(mocks.toastError).not.toHaveBeenCalled();
	});
});
