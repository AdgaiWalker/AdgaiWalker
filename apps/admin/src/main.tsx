import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { queryClient } from "./api/session";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { SessionGate } from "./app/SessionGate";
import { installPreloadRecovery } from "@walker/browser/telemetry";
import { AppRoutes } from "./app/router";
import "./styles/tokens.css";

installPreloadRecovery({
  sessionKey: "walker:admin-preload-reloaded",
  getVersion: () => (typeof __ADMIN_BUILD_VERSION__ !== "undefined" ? __ADMIN_BUILD_VERSION__ : "dev"),
});

const router = createBrowserRouter([
  {
    path: "/*",
    element: (
      <AppErrorBoundary scope="root">
        <QueryClientProvider client={queryClient}>
          <SessionGate>
            <AppRoutes />
          </SessionGate>
        </QueryClientProvider>
      </AppErrorBoundary>
    ),
  },
]);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>,
);
