import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [react()],
	resolve: {
		// Vite 8 can read the "@/*" aliases straight from tsconfig.json.
		tsconfigPaths: true,
	},
	test: {
		environment: "jsdom",
		// The default forks pool needs child-process pipes, which are not
		// available in every sandboxed development environment. These tests
		// do not need process isolation, so worker threads are sufficient.
		pool: "threads",
		setupFiles: ["./vitest.setup.ts"],
	},
});
